import json
import logging
import os
import re
import threading
import time
from typing import Any, Dict, List, Optional

import azure.functions as func
import requests
from azure.identity import DefaultAzureCredential
from azure.cosmos import CosmosClient
from azure.cosmos.exceptions import CosmosResourceNotFoundError
from azure.storage.blob import BlobServiceClient, ContentSettings

app = func.FunctionApp(http_auth_level=func.AuthLevel.FUNCTION)

MUSICBRAINZ_BASE_URL = "https://musicbrainz.org/ws/2"
COVERART_BASE_URL = "https://coverartarchive.org"
USER_AGENT = "DiscOrbit/1.0 ( giuseppe@discorbit.app )"

STORAGE_ACCOUNT_NAME = os.getenv("STORAGE_ACCOUNT_NAME", "stdiscorbita")
COVERS_CONTAINER_NAME = os.getenv("COVERS_CONTAINER_NAME", "covers")

_mb_rate_lock = threading.Lock()
_last_mb_request_ts = 0.0

COSMOS_ENDPOINT = os.getenv("COSMOS_ENDPOINT", "").strip()
COSMOS_DB_NAME = os.getenv("COSMOS_DB_NAME", "discorbit").strip()
COSMOS_CONTAINER_NAME = os.getenv("COSMOS_CONTAINER_NAME", "releases").strip()
_cosmos_container = None


def _get_releases_container():
    global _cosmos_container
    if not COSMOS_ENDPOINT:
        return None
    if _cosmos_container is None:
        client = CosmosClient(url=COSMOS_ENDPOINT, credential=DefaultAzureCredential())
        _cosmos_container = client.get_database_client(COSMOS_DB_NAME).get_container_client(
            COSMOS_CONTAINER_NAME
        )
    return _cosmos_container


def _read_release_from_cosmos(doc_id: str) -> Optional[Dict[str, Any]]:
    container = _get_releases_container()
    if container is None or not doc_id:
        return None
    try:
        item = container.read_item(item=doc_id, partition_key=doc_id)
        return {k: v for k, v in item.items() if not k.startswith("_")}
    except CosmosResourceNotFoundError:
        return None
    except Exception as exc:
        logging.warning("Lettura Cosmos DB non riuscita per %s: %s", doc_id, exc)
        return None


def _save_release_to_cosmos(doc_id: str, release_payload: Dict[str, Any]) -> None:
    container = _get_releases_container()
    if container is None or not doc_id:
        return
    try:
        doc = {**release_payload, "id": doc_id}
        container.upsert_item(body=doc)
    except Exception as exc:
        logging.warning("Salvataggio Cosmos DB non riuscito per %s: %s", doc_id, exc)




_LOOKUP_CACHE: Dict[str, tuple[float, Dict[str, Any]]] = {}
_LOOKUP_CACHE_TTL_SEC = 600.0

def _cache_get(key: str) -> Optional[Dict[str, Any]]:
    item = _LOOKUP_CACHE.get(key)
    if not item:
        return None
    ts, payload = item
    if time.monotonic() - ts > _LOOKUP_CACHE_TTL_SEC:
        _LOOKUP_CACHE.pop(key, None)
        return None
    return payload

def _cache_set(key: str, payload: Dict[str, Any]) -> None:
    if len(_LOOKUP_CACHE) > 512:
        oldest_key = next(iter(_LOOKUP_CACHE))
        _LOOKUP_CACHE.pop(oldest_key, None)
    _LOOKUP_CACHE[key] = (time.monotonic(), payload)


def _itunes_album_tracks(collection_id: Any) -> List[Dict[str, Any]]:
    cid = str(collection_id or "").strip()
    if not cid.isdigit():
        return []
    cache_key = f"itunes_tracks:{cid}"
    cached = _cache_get(cache_key)
    if isinstance(cached, list):
        return cached
    try:
        resp = requests.get(
            "https://itunes.apple.com/lookup",
            params={"id": cid, "entity": "song", "limit": 200},
            headers={"User-Agent": "DiscOrbit/1.0"},
            timeout=10,
        )
        resp.raise_for_status()
        data = resp.json() if resp.content else {}
        results = data.get("results") if isinstance(data, dict) else []
        tracks: List[Dict[str, Any]] = []
        for idx, item in enumerate(results or []):
            if not isinstance(item, dict) or item.get("wrapperType") != "track":
                continue
            title = str(item.get("trackName") or "").strip()
            if not title:
                continue
            pos = item.get("trackNumber") or (idx + 1)
            tracks.append({
                "position": str(pos),
                "title": title,
                "duration_ms": item.get("trackTimeMillis"),
            })
        _cache_set(cache_key, tracks)
        return tracks
    except Exception as exc:
        logging.warning("Recupero tracce iTunes fallito per %s: %s", cid, exc)
        return []

def _itunes_fallback_lookup(title: str, artist: str) -> Optional[Dict[str, Any]]:
    term = " ".join(p for p in (artist, title) if p).strip()
    if not term:
        return None
    try:
        resp = requests.get(
            "https://itunes.apple.com/search",
            params={"term": term, "entity": "album", "limit": 5},
            timeout=5,
        )
        resp.raise_for_status()
        results = resp.json().get("results") or []
        if not results:
            return None
        top = results[0]
        cover = (top.get("artworkUrl100") or "").replace("100x100bb", "600x600bb") or None
        return {
            "id": str(top.get("collectionId") or ""),
            "title": top.get("collectionName") or title,
            "artist": top.get("artistName") or artist,
            "year": (top.get("releaseDate") or "")[:4] or None,
            "coverUrl": cover,
            "source": "itunes",
            "tracks": _itunes_album_tracks(top.get("collectionId") or top.get("id")),
        }
    except Exception as exc:
        logging.warning("Fallback iTunes fallito: %s", exc)
        return None

def _itunes_search_candidates(title: str, artist: str, limit: int = 6):
    term = " ".join(p for p in (artist, title) if p).strip()
    if not term:
        return []
    try:
        resp = requests.get(
            "https://itunes.apple.com/search",
            params={"term": term, "entity": "album", "limit": max(limit, 6)},
            timeout=5,
        )
        resp.raise_for_status()
        results = resp.json().get("results") or []
        out = []
        for item in results:
            cover = (item.get("artworkUrl100") or "").replace("100x100bb", "600x600bb") or None
            out.append({
                "id": str(item.get("collectionId") or ""),
                "title": item.get("collectionName") or title,
                "artist": item.get("artistName") or artist,
                "year": (item.get("releaseDate") or "")[:4] or None,
                "coverUrl": cover,
                "source": "itunes",
                "tracks": _itunes_album_tracks(item.get("collectionId") or item.get("id")),
            })
        return _dedupe_candidates(out)[:limit]
    except Exception as exc:
        logging.warning("Ricerca multipla iTunes fallita: %s", exc)
        return []


def _itunes_barcode_lookup(barcode: str) -> Optional[Dict[str, Any]]:
    clean = "".join(ch for ch in barcode if ch.isdigit())
    if not clean:
        return None
    try:
        resp = requests.get(
            "https://itunes.apple.com/lookup",
            params={"upc": clean, "entity": "album"},
            timeout=5,
        )
        resp.raise_for_status()
        results = resp.json().get("results") or []
        albums = [r for r in results if r.get("wrapperType") == "collection" or r.get("collectionType") == "Album"]
        top = albums[0] if albums else (results[0] if results else None)
        if not top:
            return None
        cover = (top.get("artworkUrl100") or "").replace("100x100bb", "600x600bb") or None
        return {
            "id": str(top.get("collectionId") or ""),
            "title": top.get("collectionName") or "",
            "artist": top.get("artistName") or "",
            "year": (top.get("releaseDate") or "")[:4] or None,
            "barcode": clean,
            "coverUrl": cover,
            "source": "itunes_upc",
            "tracks": _itunes_album_tracks(best.get("collectionId") or best.get("trackId")),
        }
    except Exception as exc:
        logging.warning("Fallback iTunes barcode fallito per %s: %s", clean, exc)
        return None


def _extract_release_versions(obj):
    if not isinstance(obj, dict):
        return []
    out = []
    for k in ("versions", "editions", "releases", "alternate_releases", "other_versions"):
        val = obj.get(k)
        if isinstance(val, list):
            for item in val:
                if isinstance(item, dict):
                    out.append(item)
    return _dedupe_candidates(out)[:15]


def _dedupe_candidates(items):
    seen = set()
    out = []
    for item in items or []:
        if not isinstance(item, dict):
            continue
        title = str(item.get("title") or "").strip()
        artist = str(item.get("artist") or "").strip()
        year = str(item.get("year") or "").strip()
        key = f"{title.lower()}|{artist.lower()}|{year}"
        if not title or key in seen:
            continue
        seen.add(key)
        out.append({
            "id": str(item.get("id") or item.get("mbid") or key),
            "title": title,
            "artist": artist or "Autore non disponibile",
            "year": year,
            "barcode": str(item.get("barcode") or ""),
            "coverUrl": item.get("coverUrl") or item.get("cover_url"),
            "tracks": item.get("tracks") if isinstance(item.get("tracks"), list) else [],
        })
    return out[:8]

def _musicbrainz_get(endpoint: str, params: Dict[str, Any]) -> Dict[str, Any]:
    """Esegue una GET verso MusicBrainz rispettando User-Agent, rate limit (1 req/s) e retry su 503/429."""
    global _last_mb_request_ts
    url = f"{MUSICBRAINZ_BASE_URL}/{endpoint.lstrip('/')}"
    query_params = {**params, "fmt": "json"}
    headers = {
        "User-Agent": USER_AGENT,
        "Accept": "application/json",
    }

    last_resp = None
    for attempt in range(2):
        with _mb_rate_lock:
            elapsed = time.monotonic() - _last_mb_request_ts
            if elapsed < 1.2:
                time.sleep(1.2 - elapsed)
            response = requests.get(url, params=query_params, headers=headers, timeout=3.5)
            _last_mb_request_ts = time.monotonic()

        last_resp = response
        if response.status_code in (429, 503):
            wait_sec = 1.5 * (attempt + 1)
            logging.warning("MusicBrainz %s al tentativo %d, attendo %.1fs", response.status_code, attempt + 1, wait_sec)
            time.sleep(wait_sec)
            continue

        response.raise_for_status()
        return response.json()

    last_resp.raise_for_status()
    return {}


def _fetch_and_store_cover(mbid: str) -> Optional[str]:
    """Scarica la copertina da Cover Art Archive e la salva su Blob Storage tramite Managed Identity."""
    caa_url = f"{COVERART_BASE_URL}/release/{mbid}/front-500"
    headers = {"User-Agent": USER_AGENT}

    try:
        img_resp = requests.get(caa_url, headers=headers, timeout=3.5, allow_redirects=True)
        if img_resp.status_code == 404:
            return None
        img_resp.raise_for_status()

        content_type = img_resp.headers.get("Content-Type", "image/jpeg")
        ext = "png" if "png" in content_type.lower() else "jpg"
        blob_name = f"{mbid}/front.{ext}"

        account_url = f"https://{STORAGE_ACCOUNT_NAME}.blob.core.windows.net"
        credential = DefaultAzureCredential()
        blob_service = BlobServiceClient(account_url=account_url, credential=credential)
        blob_client = blob_service.get_blob_client(
            container=COVERS_CONTAINER_NAME, blob=blob_name
        )

        blob_client.upload_blob(
            img_resp.content,
            overwrite=True,
            content_settings=ContentSettings(content_type=content_type),
        )
        return blob_name
    except Exception as exc:
        logging.warning("Impossibile recuperare/salvare copertina per %s: %s", mbid, exc)
        return None


def _parse_release_details(release_data: Dict[str, Any], cover_blob: Optional[str]) -> Dict[str, Any]:
    """Normalizza i metadati MusicBrainz nello schema JSON di DiscOrbit."""
    artist_credits = release_data.get("artist-credit", [])
    artist_name = "".join(
        f"{c.get('name', '')}{c.get('joinphrase', '')}" for c in artist_credits
    ).strip() or "Artista sconosciuto"

    labels = []
    catalog_numbers = []
    for li in release_data.get("label-info", []):
        label_obj = li.get("label") or {}
        if label_obj.get("name"):
            labels.append(label_obj["name"])
        if li.get("catalog-number"):
            catalog_numbers.append(li["catalog-number"])

    tracks: List[Dict[str, Any]] = []
    formats: List[str] = []
    for medium in release_data.get("media", []):
        if medium.get("format"):
            formats.append(medium["format"])
        for tr in medium.get("tracks", []):
            tracks.append(
                {
                    "position": tr.get("number"),
                    "title": tr.get("title"),
                    "duration_ms": tr.get("length"),
                }
            )

    date_str = release_data.get("date", "")
    year = date_str[:4] if len(date_str) >= 4 else None

    return {
        "mbid": release_data.get("id"),
        "title": release_data.get("title"),
        "artist": artist_name,
        "date": date_str or None,
        "year": year,
        "country": release_data.get("country"),
        "barcode": release_data.get("barcode"),
        "labels": list(dict.fromkeys(labels)),
        "catalog_numbers": list(dict.fromkeys(catalog_numbers)),
        "formats": list(dict.fromkeys(formats)),
        "disambiguation": release_data.get("disambiguation") or None,
        "tracklist": tracks,
        "cover_blob": cover_blob,
        "source": "musicbrainz",
    }


@app.route(route="lookup", methods=["GET"])
def lookup_release(req: func.HttpRequest) -> func.HttpResponse:
    """
    Cerca un disco su MusicBrainz tramite:
    - ?barcode=0724349691520
    oppure
    - ?title=The+Dark+Side+of+the+Moon&artist=Pink+Floyd
    """
    barcode = (req.params.get("barcode") or "").strip()
    _bc_digits = "".join(ch for ch in barcode if ch.isdigit())
    if barcode and (len(_bc_digits) not in (8, 12, 13, 14) or len(set(_bc_digits)) <= 1):
        return func.HttpResponse(
            json.dumps(
                {"found": False, "match_mode": "not_found", "message": "Barcode non valido o inesistente."},
                ensure_ascii=False,
            ),
            status_code=404,
            mimetype="application/json",
        )
    title = (req.params.get("title") or "").strip()
    artist = (req.params.get("artist") or "").strip()
    q = (req.params.get("q") or "").strip()
    if q and not title and not artist and not barcode:
        title = q

    if not barcode and not title and not artist:
        return func.HttpResponse(
            json.dumps(
                {
                    "found": False,
                    "error": "Specifica almeno 'barcode', 'title' oppure 'artist'.",
                },
                ensure_ascii=False,
            ),
            status_code=400,
            mimetype="application/json",
        )

    if not barcode and not title and artist:
        try:
            mb_art = _musicbrainz_get("release", {"query": f'artist:"{artist}"', "limit": 8})
            cands = []
            for r in mb_art.get("releases") or []:
                art_name = ""
                ac = r.get("artist-credit") or []
                if ac and isinstance(ac, list):
                    art_name = ac[0].get("name") or ""
                cands.append({
                    "id": r.get("id") or "",
                    "title": r.get("title") or "",
                    "artist": art_name or artist,
                    "year": (r.get("date") or "")[:4],
                    "barcode": r.get("barcode") or "",
                    "source": "musicbrainz",
                })
            cands = _dedupe_candidates(cands)[:8]
        except Exception:
            cands = []
        if not cands:
            try:
                fb = _itunes_fallback_lookup("", artist)
                if fb:
                    cands = [fb]
            except Exception:
                pass
        return func.HttpResponse(
            json.dumps(
                {
                    "found": False,
                    "match_mode": "artist_candidates",
                    "needs_title": True,
                    "message": "Non basta solo l'autore: inserisci anche un titolo oppure scegli uno dei candidati.",
                    "release": None,
                    "versions": [],
                    "candidates": cands,
                    "suggestions": cands,
                },
                ensure_ascii=False,
            ),
            status_code=200 if cands else 404,
            mimetype="application/json",
        )

    try:
        if barcode:
            query = f"barcode:{barcode}"
        else:
            query_parts = [f'release:"{title}"']
            if artist:
                query_parts.append(f'artist:"{artist}"')
            query = " AND ".join(query_parts)

        cache_key = f"{barcode.lower()}|{title.lower()}|{artist.lower()}"
        cached_query = _cache_get(cache_key)
        if cached_query is not None:
            return func.HttpResponse(
                json.dumps({**cached_query, "cache": "memory"}, ensure_ascii=False),
                status_code=200,
                mimetype="application/json",
            )
        try:
            search_res = _musicbrainz_get("release", {"query": query, "limit": 5})
        except Exception as mb_err:
            logging.warning("MusicBrainz lookup fallito, provo fallback iTunes: %s", mb_err)
            fallback = _itunes_fallback_lookup(title, artist)
            if fallback:
                cands_q = _itunes_search_candidates(q or title, artist, limit=6) if (q and not artist and not title) else []
                extra_title_cands = _itunes_search_candidates(title, "", limit=6) if (title and not artist and not barcode) else []
                merged_cands = _dedupe_candidates((cands_q or []) + extra_title_cands)[:6]
                is_dym = bool(cands_q)
                payload = {
                    "found": True if not is_dym else False,
                    "match_mode": "did_you_mean" if is_dym else "fallback_itunes",
                    "message": "Forse cercavi uno di questi titoli?" if is_dym else None,
                    "release": None if is_dym else fallback,
                    "versions": [],
                    "candidates": merged_cands,
                    "suggestions": merged_cands,
                }
                _cache_set(cache_key, payload)
                return func.HttpResponse(json.dumps(payload, ensure_ascii=False), status_code=200, mimetype="application/json")
            if barcode and barcode.isdigit() and len(barcode) in (8, 12, 13, 14) and len(set(barcode)) > 1:
                fb_upc = _itunes_barcode_lookup(barcode)
                if fb_upc:
                    payload = {
                        "found": True,
                        "match_mode": "fallback_itunes",
                        "release": fb_upc,
                        "versions": [],
                        "candidates": [fb_upc],
                    }
                    _cache_set(cache_key, payload)
                    return func.HttpResponse(json.dumps(payload, ensure_ascii=False), status_code=200, mimetype="application/json")
            if barcode:
                return func.HttpResponse(
                    json.dumps(
                        {
                            "found": False,
                            "match_mode": "barcode_not_found",
                            "release": None,
                            "versions": [],
                            "candidates": [],
                            "error": "Barcode non trovato su MusicBrainz o iTunes.",
                            "detail": str(mb_err)[:200],
                        },
                        ensure_ascii=False,
                    ),
                    status_code=404,
                    mimetype="application/json",
                )
            return func.HttpResponse(
                json.dumps({"found": False, "error": "Ricerca temporaneamente lenta o non disponibile.", "detail": str(mb_err)[:200]}, ensure_ascii=False),
                status_code=503,
                mimetype="application/json",
            )
        releases = search_res.get("releases", [])

        if not releases:
            suggestions = []
            try:
                suggestions = _itunes_search_candidates(title, artist, limit=6)
                if not suggestions:
                    fb = _itunes_fallback_lookup(title, artist)
                    if fb:
                        suggestions.append(fb)
            except Exception:
                pass
            if suggestions:
                return func.HttpResponse(
                    json.dumps(
                        {
                            "found": False,
                            "match_mode": "did_you_mean",
                            "message": "Forse cercavi uno di questi titoli?",
                            "release": None,
                            "versions": [],
                            "candidates": suggestions,
                            "suggestions": suggestions,
                        },
                        ensure_ascii=False,
                    ),
                    status_code=200,
                    mimetype="application/json",
                )
            return func.HttpResponse(
                json.dumps({"found": False, "match_mode": "not_found", "message": "Nessun disco trovato."}),
                status_code=404,
                mimetype="application/json",
            )

        best_match_id = releases[0]["id"]
        cached_release = _read_release_from_cosmos(best_match_id)
        if cached_release is not None:
            extra_cands = _itunes_search_candidates(title, artist, limit=6) if (title and not artist and not barcode) else []
            versions = _extract_release_versions(cached_release)
            return func.HttpResponse(
                json.dumps(
                    {
                        "found": True,
                        "release": cached_release,
                        "versions": versions,
                        "candidates": extra_cands,
                        "suggestions": extra_cands,
                        "cache": "cosmos",
                    },
                    ensure_ascii=False,
                ),
                status_code=200,
                mimetype="application/json",
            )

        try:
            full_release = _musicbrainz_get(
                f"release/{best_match_id}",
                {"inc": "artists+labels+recordings+release-groups"},
            )
        except Exception as detail_err:
            logging.warning("Dettaglio MusicBrainz fallito per %s, uso fallback: %s", best_match_id, detail_err)
            fb = _itunes_fallback_lookup(title or releases[0].get("title", ""), artist)
            if fb:
                payload = {"found": True, "match_mode": "fallback_itunes", "release": fb, "versions": [], "candidates": []}
                _cache_set(cache_key, payload)
                return func.HttpResponse(json.dumps(payload, ensure_ascii=False), status_code=200, mimetype="application/json")
            return func.HttpResponse(
                json.dumps({"found": False, "match_mode": "not_found", "message": "Nessun disco trovato."}, ensure_ascii=False),
                status_code=404,
                mimetype="application/json",
            )

        cover_blob = _fetch_and_store_cover(best_match_id)
        normalized = _parse_release_details(full_release, cover_blob)
        _save_release_to_cosmos(best_match_id, normalized)

        return func.HttpResponse(
            json.dumps({"found": True, "release": normalized, "cache": "miss"}, ensure_ascii=False),
            status_code=200,
            mimetype="application/json",
        )

    except requests.HTTPError as http_err:
        status = http_err.response.status_code if http_err.response is not None else 502
        detail = http_err.response.text[:300] if http_err.response is not None else str(http_err)
        logging.error("Errore HTTP %s da MusicBrainz: %s", status, detail)
        return func.HttpResponse(
            json.dumps({"error": "Errore nella comunicazione con MusicBrainz.", "upstream_status": status, "detail": detail}),
            status_code=502,
            mimetype="application/json",
        )
    except Exception as exc:
        logging.exception("Errore imprevisto in lookup_release")
        return func.HttpResponse(
            json.dumps({"error": str(exc)}),
            status_code=500,
            mimetype="application/json",
        )

from urllib.parse import urlparse
from azure.ai.formrecognizer import DocumentAnalysisClient


BOOK_SCHEMA = {
    "type": "json_schema",
    "json_schema": {
        "name": "book_cover_metadata",
        "strict": True,
        "schema": {
            "type": "object",
            "additionalProperties": False,
            "properties": {
                "title": {"type": ["string", "null"]},
                "subtitle": {"type": ["string", "null"]},
                "authors": {"type": "array", "items": {"type": "string"}},
                "barcode": {"type": ["string", "null"]},
                "isbn13": {"type": ["string", "null"]},
                "isbn10": {"type": ["string", "null"]},
                "publisher": {"type": ["string", "null"]},
                "edition": {"type": ["string", "null"]},
                "language": {"type": ["string", "null"]},
                "confidence": {"type": "number"},
                "needs_review": {"type": "boolean"},
            },
            "required": [
                "title",
                "subtitle",
                "authors",
                "barcode",
                "isbn13",
                "isbn10",
                "publisher",
                "edition",
                "language",
                "confidence",
                "needs_review",
            ],
        },
    },
}


def _parse_book_metadata_with_openai(
    ocr_text: str,
    image_bytes: bytes | None = None,
    content_type: str = "image/jpeg",
) -> dict:
    endpoint = os.getenv("AZURE_OPENAI_ENDPOINT", "").strip()
    deployment = os.getenv("AZURE_OPENAI_DEPLOYMENT", "").strip()
    if not endpoint or not deployment:
        return {
            "title": None,
            "subtitle": None,
            "authors": [],
            "barcode": None,
            "isbn13": None,
            "isbn10": None,
            "publisher": None,
            "edition": None,
            "language": None,
            "confidence": 0.0,
            "needs_review": True,
        }

    import base64
    from azure.identity import get_bearer_token_provider
    from openai import AzureOpenAI

    token_provider = get_bearer_token_provider(
        DefaultAzureCredential(), "https://cognitiveservices.azure.com/.default"
    )
    client = AzureOpenAI(
        azure_endpoint=endpoint,
        azure_ad_token_provider=token_provider,
        api_version=os.getenv("AZURE_OPENAI_API_VERSION", "2024-10-21"),
    )

    system_prompt = (
        "Estrai i metadati di una copertina (libro o album/disco) dal testo OCR e/o dall'immagine. "
        "Non copiare mai l'intero testo o piu campi insieme dentro title. "
        "Separa title (titolo libro o album), subtitle e authors (autori o artisti). "
        "Se un campo non e chiaramente leggibile, usa null ([] per authors) e imposta needs_review: true. "
        "Normalizza isbn13 e isbn10 solo con cifre (e eventuale X per ISBN-10); barcode deve contenere il barcode/EAN/UPC se presente."
    )

    user_content = [{"type": "text", "text": f"Testo OCR:\n{ocr_text}"}]
    if image_bytes:
        b64 = base64.b64encode(image_bytes).decode("ascii")
        user_content.append(
            {"type": "image_url", "image_url": {"url": f"data:{content_type};base64,{b64}"}}
        )

    resp = client.chat.completions.create(
        model=deployment,
        messages=[
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": user_content},
        ],
        response_format=BOOK_SCHEMA,
        temperature=0,
    )
    return json.loads(resp.choices[0].message.content)


@app.queue_trigger(
    arg_name="msg",
    queue_name="ocr-queue",
    connection="DiscorbitStorage",
)
def process_cover_ocr(msg: func.QueueMessage) -> None:
    """Legge un evento Event Grid o un messaggio diretto dalla coda, esegue OCR + AI parsing e salva il JSON."""
    raw_body = msg.get_body().decode("utf-8")
    logging.info("Messaggio ricevuto su ocr-queue: %s", raw_body)

    payload = json.loads(raw_body)
    if isinstance(payload, list):
        payload = payload[0]

    container_name = None
    blob_name = None

    if isinstance(payload, dict):
        if payload.get("blobName"):
            blob_name = payload["blobName"].lstrip("/")
            container_name = (payload.get("container") or "covers").strip("/")
        else:
            blob_url = (payload.get("data") or {}).get("url") or payload.get("url")
            if blob_url:
                parsed = urlparse(blob_url)
                path_parts = parsed.path.lstrip("/").split("/", 1)
                if len(path_parts) == 2:
                    container_name, blob_name = path_parts

    if not container_name or not blob_name:
        logging.warning("Messaggio privo di riferimenti blob validi, ignorato.")
        return

    credential = DefaultAzureCredential()
    blob_service = BlobServiceClient(
        account_url=f"https://{STORAGE_ACCOUNT_NAME}.blob.core.windows.net",
        credential=credential,
    )
    out_container = os.getenv("OCR_RESULTS_CONTAINER_NAME", "ocr-results")

    try:
        blob_client = blob_service.get_blob_client(container=container_name, blob=blob_name)
        image_bytes = blob_client.download_blob().readall()

        doc_endpoint = os.environ["DOC_INTEL_ENDPOINT"]
        doc_client = DocumentAnalysisClient(endpoint=doc_endpoint, credential=credential)
        poller = doc_client.begin_analyze_document("prebuilt-read", document=image_bytes)
        result = poller.result()

        lines = [line.content for page in result.pages for line in page.lines]
        full_text = result.content or ""

        try:
            parsed_meta = _parse_book_metadata_with_openai(full_text, image_bytes=image_bytes)
            ai_status = "succeeded"
        except Exception as ai_exc:
            logging.warning("Parsing AI fallito per %s/%s: %r", container_name, blob_name, ai_exc)
            parsed_meta = {
                "title": None,
                "subtitle": None,
                "authors": [],
                "barcode": None,
                "isbn13": None,
                "isbn10": None,
                "publisher": None,
                "edition": None,
                "language": None,
                "confidence": 0.0,
                "needs_review": True,
            }
            ai_status = "fallback"

        ocr_payload = {
            "status": "needs_review" if parsed_meta.get("needs_review") else "succeeded",
            "ai_status": ai_status,
            "source_blob": f"{container_name}/{blob_name}",
            "full_text": full_text,
            "lines": lines,
            "line_count": len(lines),
            "metadata": parsed_meta,
        }
        blob_service.get_blob_client(container=out_container, blob=f"{blob_name}.json").upload_blob(
            json.dumps(ocr_payload, ensure_ascii=False, indent=2),
            overwrite=True,
            content_settings=ContentSettings(content_type="application/json"),
        )
        logging.info("OCR + AI completato e salvato in %s/%s.json", out_container, blob_name)
    except Exception as exc:
        logging.exception("Errore durante OCR per %s/%s", container_name, blob_name)
        err_payload = {"status": "error", "source_blob": f"{container_name}/{blob_name}", "error": repr(exc)}
        blob_service.get_blob_client(container=out_container, blob=f"{blob_name}.error.json").upload_blob(
            json.dumps(err_payload, ensure_ascii=False, indent=2),
            overwrite=True,
            content_settings=ContentSettings(content_type="application/json"),
        )

import uuid

ENV_B_CONTAINERS = {"items", "scans", "users"}
_env_b_containers_cache: Dict[str, Any] = {}


def _get_env_b_container(container_name: str):
    if container_name not in ENV_B_CONTAINERS:
        raise ValueError(f"Container Environment B non valido: {container_name}")
    if not COSMOS_ENDPOINT:
        raise RuntimeError("COSMOS_ENDPOINT non configurato.")
    if container_name not in _env_b_containers_cache:
        client = CosmosClient(url=COSMOS_ENDPOINT, credential=DefaultAzureCredential())
        _env_b_containers_cache[container_name] = client.get_database_client(
            COSMOS_DB_NAME
        ).get_container_client(container_name)
    return _env_b_containers_cache[container_name]


def _require_user_id(raw_user_id: Optional[str]) -> str:
    uid = (raw_user_id or "").strip()
    if not uid:
        raise ValueError("userId obbligatorio per il partition key /userId in Environment B.")
    return uid


def _json_resp(payload: Dict[str, Any], status_code: int = 200) -> func.HttpResponse:
    return func.HttpResponse(
        json.dumps(payload, ensure_ascii=False),
        status_code=status_code,
        mimetype="application/json",
    )


@app.route(route="env-b/users/{user_id}", methods=["GET", "PUT", "DELETE"])
def env_b_user_profile(req: func.HttpRequest) -> func.HttpResponse:
    try:
        uid = _require_user_id(req.route_params.get("user_id"))
        container = _get_env_b_container("users")
        doc_id = f"user-{uid}"

        if req.method == "DELETE":
            try:
                container.delete_item(item=doc_id, partition_key=uid)
                return _json_resp({"deleted": True, "id": doc_id, "userId": uid})
            except CosmosResourceNotFoundError:
                return _json_resp({"error": "Utente non trovato."}, status_code=404)

        if req.method == "GET":
            try:
                item = container.read_item(item=doc_id, partition_key=uid)
                clean = {k: v for k, v in item.items() if not k.startswith("_")}
                return _json_resp({"user": clean})
            except CosmosResourceNotFoundError:
                return _json_resp({"error": "Profilo utente non trovato."}, status_code=404)

        body = req.get_json()
        display_name = (body.get("displayName") or "").strip()
        if not display_name:
            return _json_resp({"error": "displayName obbligatorio."}, status_code=400)

        doc = {
            "id": doc_id,
            "userId": uid,
            "displayName": display_name,
            "email": (body.get("email") or "").strip() or None,
            "preferredCurrency": (body.get("preferredCurrency") or "EUR").strip() or "EUR",
        }
        saved = container.upsert_item(body=doc)
        clean = {k: v for k, v in saved.items() if not k.startswith("_")}
        return _json_resp({"user": clean}, status_code=200)
    except ValueError as exc:
        return _json_resp({"error": str(exc)}, status_code=400)
    except Exception as exc:
        logging.exception("Errore in env_b_user_profile")
        return _json_resp({"error": str(exc)}, status_code=500)


@app.route(route="env-b/scans", methods=["GET", "POST", "DELETE"])
def env_b_scans(req: func.HttpRequest) -> func.HttpResponse:
    try:
        container = _get_env_b_container("scans")

        if req.method == "DELETE":
            uid = _require_user_id(req.params.get("userId"))
            scan_id = (req.params.get("id") or "").strip()
            if not scan_id:
                raise ValueError("id obbligatorio per cancellare una scansione.")
            try:
                container.delete_item(item=scan_id, partition_key=uid)
                return _json_resp({"deleted": True, "id": scan_id, "userId": uid})
            except CosmosResourceNotFoundError:
                return _json_resp({"error": "Scansione non trovata."}, status_code=404)

        if req.method == "GET":
            uid = _require_user_id(req.params.get("userId"))
            query = "SELECT * FROM c WHERE c.userId = @userId ORDER BY c.scannedAt DESC"
            items = list(
                container.query_items(
                    query=query,
                    parameters=[{"name": "@userId", "value": uid}],
                    partition_key=uid,
                )
            )
            clean = [{k: v for k, v in it.items() if not k.startswith("_")} for it in items]
            return _json_resp({"userId": uid, "scans": clean})

        body = req.get_json()
        uid = _require_user_id(body.get("userId"))
        source_type = (body.get("sourceType") or "").strip()
        if source_type not in {"barcode", "cover-ocr", "manual"}:
            return _json_resp(
                {"error": "sourceType deve essere uno tra: barcode, cover-ocr, manual."},
                status_code=400,
            )

        doc_id = (body.get("id") or "").strip() or str(uuid.uuid4())
        doc = {
            "id": doc_id,
            "userId": uid,
            "sourceType": source_type,
            "rawQueryOrText": (body.get("rawQueryOrText") or "").strip() or None,
            "matchedReleaseMbid": (body.get("matchedReleaseMbid") or "").strip() or None,
            "scannedAt": (body.get("scannedAt") or "").strip() or time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        }
        saved = container.upsert_item(body=doc)
        clean = {k: v for k, v in saved.items() if not k.startswith("_")}
        return _json_resp({"scan": clean}, status_code=201)
    except ValueError as exc:
        return _json_resp({"error": str(exc)}, status_code=400)
    except Exception as exc:
        logging.exception("Errore in env_b_scans")
        return _json_resp({"error": str(exc)}, status_code=500)


@app.route(route="env-b/items", methods=["GET", "POST", "DELETE"])
def env_b_items(req: func.HttpRequest) -> func.HttpResponse:
    try:
        container = _get_env_b_container("items")

        if req.method == "DELETE":
            uid = _require_user_id(req.params.get("userId"))
            item_id = (req.params.get("id") or "").strip()
            if not item_id:
                raise ValueError("id obbligatorio per cancellare un elemento.")
            try:
                container.delete_item(item=item_id, partition_key=uid)
                return _json_resp({"deleted": True, "id": item_id, "userId": uid})
            except CosmosResourceNotFoundError:
                return _json_resp({"error": "Elemento non trovato."}, status_code=404)

        if req.method == "GET":
            uid = _require_user_id(req.params.get("userId"))
            query = "SELECT * FROM c WHERE c.userId = @userId"
            items = list(
                container.query_items(
                    query=query,
                    parameters=[{"name": "@userId", "value": uid}],
                    partition_key=uid,
                )
            )
            clean = [{k: v for k, v in it.items() if not k.startswith("_")} for it in items]
            return _json_resp({"userId": uid, "items": clean})

        body = req.get_json()
        uid = _require_user_id(body.get("userId"))
        title = (body.get("title") or "").strip()
        artist = (body.get("artist") or "").strip()
        list_type = (body.get("listType") or "collection").strip()
        if not title or not artist:
            return _json_resp({"error": "title e artist sono obbligatori."}, status_code=400)
        if list_type not in {"collection", "wishlist"}:
            return _json_resp(
                {"error": "listType deve essere 'collection' oppure 'wishlist'."},
                status_code=400,
            )

        doc_id = (body.get("id") or "").strip() or str(uuid.uuid4())
        doc = {
            "id": doc_id,
            "userId": uid,
            "releaseMbid": (body.get("releaseMbid") or "").strip() or None,
            "title": title,
            "artist": artist,
            "listType": list_type,
            "format": (body.get("format") or "").strip() or None,
            "year": (body.get("year") or "").strip() or None,
            "notes": (body.get("notes") or "").strip() or None,
        }
        saved = container.upsert_item(body=doc)
        clean = {k: v for k, v in saved.items() if not k.startswith("_")}
        return _json_resp({"item": clean}, status_code=201)
    except ValueError as exc:
        return _json_resp({"error": str(exc)}, status_code=400)
    except Exception as exc:
        logging.exception("Errore in env_b_items")
        return _json_resp({"error": str(exc)}, status_code=500)

def _extract_and_translate_with_openai(raw_text: str, artist_hint: str = "", title_hint: str = "") -> Dict[str, Any]:
    endpoint = (os.environ.get("AZURE_OPENAI_ENDPOINT") or "").strip().rstrip("/")
    deployment = (os.environ.get("AZURE_OPENAI_DEPLOYMENT") or "gpt-4-1-mini").strip()
    api_version = (os.environ.get("AZURE_OPENAI_API_VERSION") or "2024-12-01-preview").strip()
    if not endpoint:
        raise RuntimeError("AZURE_OPENAI_ENDPOINT non configurato.")
    credential = DefaultAzureCredential()
    token = credential.get_token("https://cognitiveservices.azure.com/.default").token
    url = f"{endpoint}/openai/deployments/{deployment}/chat/completions?api-version={api_version}"
    system_prompt = (
        "Sei un assistente discografico. Dato un testo OCR o note di copertina, "
        "restituisci ESCLUSIVAMENTE un JSON valido con: artist, title, year, format, "
        "edition, tracklist (lista stringhe), liner_notes_it, summary_it."
    )
    payload = {
        "messages": [
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": json.dumps({"artist_hint": artist_hint or None, "title_hint": title_hint or None, "ocr_or_notes": raw_text}, ensure_ascii=False)},
        ],
        "temperature": 0.2,
        "response_format": {"type": "json_object"},
    }
    resp = requests.post(url, headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"}, json=payload, timeout=45)
    resp.raise_for_status()
    return json.loads(resp.json()["choices"][0]["message"]["content"])


def _parse_album_fields_from_text(raw_text: str, artist_hint: str = "", title_hint: str = ""):
    artist = artist_hint.strip()
    title = title_hint.strip()
    tracks = []

    tracks_match = re.search(r"Brani:\s*(.+)$", raw_text, flags=re.IGNORECASE)
    prefix = raw_text
    if tracks_match:
        prefix = raw_text[:tracks_match.start()].strip(" -–—")
        raw_tracks = [t.strip() for t in tracks_match.group(1).split(",") if t.strip()]
        tracks = raw_tracks

    prefix_clean = re.sub(r"\(\d{4}\)", "", prefix).strip(" -–—")
    if (not artist or not title) and " - " in prefix_clean:
        left, right = prefix_clean.split(" - ", 1)
        if not artist:
            artist = left.strip()
        if not title:
            title = right.strip()

    return artist or prefix_clean, title or prefix_clean, tracks


def _translator_translate_batch(texts):
    if not texts:
        return []
    key = (os.environ.get("AZURE_TRANSLATOR_KEY") or "").strip()
    region = (os.environ.get("AZURE_TRANSLATOR_REGION") or "").strip()
    endpoint = (os.environ.get("AZURE_TRANSLATOR_ENDPOINT") or "https://api.cognitive.microsofttranslator.com").strip().rstrip("/")
    if not key:
        raise RuntimeError("AZURE_TRANSLATOR_KEY non configurato.")

    url = f"{endpoint}/translate?api-version=3.0&to=it"
    headers = {
        "Ocp-Apim-Subscription-Key": key,
        "Content-Type": "application/json",
    }
    if region:
        headers["Ocp-Apim-Subscription-Region"] = region

    body = [{"text": t} for t in texts]
    resp = requests.post(url, headers=headers, json=body, timeout=20)
    resp.raise_for_status()
    data = resp.json()

    results = []
    for item in data:
        detected = ((item.get("detectedLanguage") or {}).get("language") or "").lower()
        tr = ((item.get("translations") or [{}])[0])
        translated = (tr.get("text") or "").strip()
        results.append({
            "lang": detected,
            "translated": translated,
        })
    return results


def _build_album_summary_fallback(artist: str, title: str, raw_text: str, tracks):
    artist_clean = (artist or "").strip()
    title_clean = (title or "").strip()
    raw_clean = (raw_text or "").strip()
    tracks_clean = [t.strip() for t in (tracks or []) if str(t).strip()]

    artist_it = artist_clean
    title_it = title_clean
    raw_it = raw_clean
    tracks_it = tracks_clean

    try:
        to_tr = []
        idx_map = {}
        if artist_clean:
            idx_map["artist"] = len(to_tr)
            to_tr.append(artist_clean)
        if title_clean:
            idx_map["title"] = len(to_tr)
            to_tr.append(title_clean)
        if raw_clean and not tracks_clean:
            idx_map["raw"] = len(to_tr)
            to_tr.append(raw_clean[:600])
        track_start = len(to_tr)
        if tracks_clean:
            to_tr.extend(tracks_clean[:8])

        if to_tr:
            tr_res = _translator_translate_batch(to_tr)
            if "artist" in idx_map and tr_res[idx_map["artist"]].get("translated"):
                artist_it = tr_res[idx_map["artist"]]["translated"]
            if "title" in idx_map and tr_res[idx_map["title"]].get("translated"):
                title_it = tr_res[idx_map["title"]]["translated"]
            if "raw" in idx_map and tr_res[idx_map["raw"]].get("translated"):
                raw_it = tr_res[idx_map["raw"]]["translated"]
            if tracks_clean:
                translated_slice = tr_res[track_start:]
                tracks_it = [
                    (translated_slice[i].get("translated") or tracks_clean[i])
                    for i in range(min(len(tracks_clean), 8))
                ]
    except Exception:
        logging.warning("Fallback summary: traduzione Translator non disponibile, uso testo originale.")

    parts = []
    if title_it and artist_it and title_it.lower() != artist_it.lower():
        orig_note = f" (originale: {title_clean} — {artist_clean})" if (title_clean != title_it or artist_clean != artist_it) else ""
        parts.append(f"Scheda sintetica: «{title_it}» di {artist_it}{orig_note}.")
    elif title_it or artist_it:
        main = title_it or artist_it
        orig_main = title_clean or artist_clean
        orig_note = f" (originale: {orig_main})" if orig_main and orig_main != main else ""
        parts.append(f"Scheda sintetica: {main}{orig_note}.")

    if tracks_it:
        preview = ", ".join(tracks_it[:6])
        parts.append(f"Tracklist in sintesi: {preview}.")
    elif raw_it:
        snippet = raw_it[:320].rstrip()
        if len(raw_it) > 320:
            snippet += "…"
        parts.append(f"Contenuto tradotto/estratto: {snippet}")

    return " ".join(parts).strip()

@app.route(route="env-b/extract-translate", methods=["POST"])
def env_b_extract_translate(req: func.HttpRequest) -> func.HttpResponse:
    try:
        body = req.get_json()
        mode = (body.get("mode") or "translate").strip().lower()
        raw_text = (body.get("rawText") or body.get("ocrText") or "").strip()
        artist_hint = (body.get("artist") or "").strip()
        title_hint = (body.get("title") or "").strip()

        if not raw_text and not title_hint and not artist_hint:
            return _json_resp({"error": "rawText, ocrText, title o artist obbligatorio."}, status_code=400)

        artist_orig, title_orig, tracks_orig = _parse_album_fields_from_text(
            raw_text or f"{artist_hint} - {title_hint}".strip(" -"),
            artist_hint=artist_hint,
            title_hint=title_hint,
        )

        if mode == "summary":
            endpoint = (os.environ.get("AZURE_OPENAI_ENDPOINT") or "").strip().rstrip("/")
            if endpoint:
                extracted = _extract_and_translate_with_openai(
                    raw_text or f"{artist_orig} - {title_orig}",
                    artist_hint=artist_orig,
                    title_hint=title_orig,
                )
                return _json_resp({
                    "mode": "summary",
                    "summary_it": extracted.get("summary_it") or "",
                    "extraction": extracted,
                }, status_code=200)

            summary_it = _build_album_summary_fallback(artist_orig, title_orig, raw_text, tracks_orig)
            return _json_resp({
                "mode": "summary",
                "already_italian": False,
                "summary_it": summary_it,
                "extraction": {
                    "artist": artist_orig,
                    "title": title_orig,
                    "tracklist": tracks_orig,
                    "summary_it": summary_it,
                },
            }, status_code=200)

        # Modalità translate (default)
        items_to_translate = [artist_orig, title_orig, *tracks_orig]
        tr_results = _translator_translate_batch(items_to_translate)

        artist_tr = tr_results[0] if len(tr_results) > 0 else {"lang": "", "translated": artist_orig}
        title_tr = tr_results[1] if len(tr_results) > 1 else {"lang": "", "translated": title_orig}
        tracks_tr = tr_results[2:] if len(tr_results) > 2 else []

        langs = {r["lang"] for r in tr_results if r.get("lang")}
        already_italian = (
            len(langs) > 0
            and langs.issubset({"it"})
            and artist_tr["translated"].strip().lower() == artist_orig.lower()
            and title_tr["translated"].strip().lower() == title_orig.lower()
        )

        mapped_tracks = []
        for idx, orig_track in enumerate(tracks_orig):
            t_item = tracks_tr[idx] if idx < len(tracks_tr) else {"lang": "", "translated": orig_track}
            mapped_tracks.append({
                "original": orig_track,
                "translated": t_item["translated"],
                "already_italian": t_item["lang"] == "it" and t_item["translated"].strip().lower() == orig_track.lower(),
            })

        return _json_resp({
            "mode": "translate",
            "already_italian": already_italian,
            "message": "È già in italiano." if already_italian else "Traduzione in italiano completata.",
            "original": {
                "artist": artist_orig,
                "title": title_orig,
                "tracks": tracks_orig,
            },
            "translated": {
                "artist": artist_tr["translated"],
                "title": title_tr["translated"],
                "tracks": [x["translated"] for x in mapped_tracks],
            },
            "tracks_detail": mapped_tracks,
        }, status_code=200)

    except ValueError as exc:
        return _json_resp({"error": f"JSON non valido: {exc}"}, status_code=400)
    except requests.HTTPError as exc:
        status = exc.response.status_code if exc.response is not None else 502
        detail = exc.response.text[:400] if exc.response is not None else str(exc)
        logging.exception("Errore HTTP in env_b_extract_translate")
        return _json_resp({"error": f"Translator/OpenAI HTTP {status}: {detail}"}, status_code=502)
    except Exception as exc:
        logging.exception("Errore in env_b_extract_translate")
        return _json_resp({"error": str(exc)}, status_code=500)
@app.route(route="covers/{*path}", methods=["GET"])
def get_cover_blob(req: func.HttpRequest) -> func.HttpResponse:
    raw_path = (req.route_params.get("path") or "").strip().lstrip("/")
    if not raw_path or ".." in raw_path.split("/"):
        return func.HttpResponse("Percorso copertina non valido.", status_code=400)

    conn_str = (
        os.getenv("BLOB_CONNECTION_STRING")
        or os.getenv("AzureWebJobsStorage")
        or ""
    ).strip()

    try:
        if conn_str:
            service = BlobServiceClient.from_connection_string(conn_str)
        else:
            account_url = f"https://{STORAGE_ACCOUNT_NAME}.blob.core.windows.net"
            service = BlobServiceClient(account_url=account_url, credential=DefaultAzureCredential())

        blob_client = service.get_blob_client(container=COVERS_CONTAINER_NAME, blob=raw_path)
        props = blob_client.get_blob_properties()
        data = blob_client.download_blob().readall()
        content_type = (
            (props.content_settings.content_type if props.content_settings else None)
            or ("image/png" if raw_path.lower().endswith(".png") else "image/jpeg")
        )
        return func.HttpResponse(
            body=data,
            status_code=200,
            mimetype=content_type,
            headers={"Cache-Control": "public, max-age=86400"},
        )
    except Exception as exc:
        logging.warning("Errore lettura copertina %s: %s", raw_path, exc)
        return func.HttpResponse("Copertina non trovata.", status_code=404)
