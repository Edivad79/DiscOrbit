import json
import logging
import os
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
    for attempt in range(4):
        with _mb_rate_lock:
            elapsed = time.monotonic() - _last_mb_request_ts
            if elapsed < 1.2:
                time.sleep(1.2 - elapsed)
            response = requests.get(url, params=query_params, headers=headers, timeout=15)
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
        img_resp = requests.get(caa_url, headers=headers, timeout=15, allow_redirects=True)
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
    title = (req.params.get("title") or "").strip()
    artist = (req.params.get("artist") or "").strip()

    if not barcode and not title:
        return func.HttpResponse(
            json.dumps(
                {
                    "error": "Specifica almeno il parametro 'barcode' oppure 'title' (con opzionale 'artist')."
                }
            ),
            status_code=400,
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

        search_res = _musicbrainz_get("release", {"query": query, "limit": 5})
        releases = search_res.get("releases", [])

        if not releases:
            return func.HttpResponse(
                json.dumps({"found": False, "message": "Nessun disco trovato su MusicBrainz."}),
                status_code=404,
                mimetype="application/json",
            )

        best_match_id = releases[0]["id"]
        cached_release = _read_release_from_cosmos(best_match_id)
        if cached_release is not None:
            return func.HttpResponse(
                json.dumps({"found": True, "release": cached_release, "cache": "cosmos"}, ensure_ascii=False),
                status_code=200,
                mimetype="application/json",
            )

        full_release = _musicbrainz_get(
            f"release/{best_match_id}",
            {"inc": "artists+labels+recordings+release-groups"},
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


@app.queue_trigger(
    arg_name="msg",
    queue_name="ocr-queue",
    connection="DiscorbitStorage",
)
def process_cover_ocr(msg: func.QueueMessage) -> None:
    """Legge l'evento Event Grid dalla coda, esegue OCR via Document Intelligence e salva il risultato JSON."""
    raw_body = msg.get_body().decode("utf-8")
    logging.info("Messaggio ricevuto su ocr-queue: %s", raw_body)

    event_data = json.loads(raw_body)
    if isinstance(event_data, list):
        event_data = event_data[0]

    blob_url = (event_data.get("data") or {}).get("url")
    if not blob_url:
        logging.warning("Evento privo di data.url, ignorato.")
        return

    parsed = urlparse(blob_url)
    path_parts = parsed.path.lstrip("/").split("/", 1)
    if len(path_parts) != 2:
        logging.warning("Path blob non valido: %s", parsed.path)
        return

    container_name, blob_name = path_parts
    credential = DefaultAzureCredential()
    blob_service = BlobServiceClient(
        account_url=f"https://{STORAGE_ACCOUNT_NAME}.blob.core.windows.net",
        credential=credential,
    )
    out_container = os.getenv("OCR_RESULTS_CONTAINER_NAME", "ocr-results")

    try:
        image_bytes = (
            blob_service.get_blob_client(container=container_name, blob=blob_name)
            .download_blob()
            .readall()
        )
        doc_endpoint = os.environ["DOC_INTEL_ENDPOINT"]
        doc_client = DocumentAnalysisClient(endpoint=doc_endpoint, credential=credential)
        poller = doc_client.begin_analyze_document("prebuilt-read", document=image_bytes)
        result = poller.result()

        lines = [line.content for page in result.pages for line in page.lines]
        ocr_payload = {
            "status": "succeeded",
            "source_blob": f"{container_name}/{blob_name}",
            "full_text": result.content,
            "lines": lines,
            "line_count": len(lines),
        }
        blob_service.get_blob_client(container=out_container, blob=f"{blob_name}.json").upload_blob(
            json.dumps(ocr_payload, ensure_ascii=False, indent=2),
            overwrite=True,
            content_settings=ContentSettings(content_type="application/json"),
        )
        logging.info("OCR completato e salvato in %s/%s.json", out_container, blob_name)
    except Exception as exc:
        logging.exception("Errore durante OCR per %s/%s", container_name, blob_name)
        err_payload = {"status": "error", "source_blob": f"{container_name}/{blob_name}", "error": repr(exc)}
        blob_service.get_blob_client(container=out_container, blob=f"{blob_name}.error.json").upload_blob(
            json.dumps(err_payload, ensure_ascii=False, indent=2),
            overwrite=True,
            content_settings=ContentSettings(content_type="application/json"),
        )
