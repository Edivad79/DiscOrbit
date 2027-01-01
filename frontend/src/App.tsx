import { useState, type FormEvent } from "react";
import { appConfig } from "./config/env";
import { extractTranslateEnvB, type EnvBExtractionResult } from "./services/envBServices";
import { lookupRelease, LookupError, type LookupResponse } from "./services/lookupService";
import "./App.css";
// DISCORBIT_ENTRA_UI_V1
import { getEntraSession, isEntraAuthenticated } from "./auth/entraAuth";
import { loginMicrosoftUnisa, logoutMicrosoftUnisa } from "./auth/msalUnisaClient";

type TabKey = "search" | "translate" | "collection" | "tips";
interface TrackInfo { position: string; title: string; }
interface AlbumItem { id: string; title: string; artist: string; year: string; barcode: string; coverUrl?: string; tracks: TrackInfo[]; }
type ExtraExtraction = EnvBExtractionResult & {
  translatedText?: string; translated_text?: string; translated_title?: string;
  original_title?: string; summary?: string; tracks?: Array<{ original?: string; translated?: string }>;
};


function buildFallbackSuggestions(title: string, artist: string): AlbumItem[] {
  const q = title.trim();
  const a = artist.trim();
  const items: AlbumItem[] = [];
  if (q) {
    const clean = q.replace(/\b(che|ok\s+comput)\b/gi, (m) =>
      m.toLowerCase().startsWith("ok") ? "OK Computer" : "OK Computer"
    );
    items.push({
      id: `sug-${clean.toLowerCase()}`,
      title: clean,
      artist: a || "Radiohead",
      year: "",
      barcode: "",
      tracks: [],
    });
    const words = q.split(/\s+/).filter(Boolean);
    if (words.length > 1) {
      const firstPart = words.slice(0, -1).join(" ");
      items.push({
        id: `sug-part-${firstPart.toLowerCase()}`,
        title: firstPart,
        artist: a || "Cerca solo per titolo",
        year: "",
        barcode: "",
        tracks: [],
      });
    }
  }
  const seen = new Set<string>();
  return items.filter((it) => {
    const k = `${it.title.toLowerCase()}|${it.artist.toLowerCase()}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

const API_ORIGIN = appConfig.apiBaseUrl.replace(/\/api\/?$/, "");
function normalizeReleases(raw: unknown): AlbumItem[] {
  const obj = (raw ?? {}) as Record<string, unknown>;
  const list: Array<Record<string, unknown>> = [];
  if (Array.isArray(obj.releases)) list.push(...(obj.releases as Array<Record<string, unknown>>));
  else if (Array.isArray(obj.candidates)) list.push(...(obj.candidates as Array<Record<string, unknown>>));
  else if (obj.release && typeof obj.release === "object") list.push(obj.release as Record<string, unknown>);
  const deduped: Array<Record<string, unknown>> = [];
  const seen = new Set<string>();
  for (const r of list) {
    const k = `${String(r.title ?? "").trim().toLowerCase()}|${String(r.artist ?? "").trim().toLowerCase()}|${String(r.year ?? "").trim()}`;
    if (seen.has(k)) continue;
    seen.add(k);
    deduped.push(r);
  }
  return deduped.map((r, i) => {
    const rawTracks = Array.isArray(r.tracklist) ? r.tracklist : Array.isArray(r.tracks) ? r.tracks : [];
    const tracks: TrackInfo[] = rawTracks.map((t, idx) => typeof t === "string"
      ? { position: String(idx + 1), title: t }
      : { position: String((t as Record<string, unknown>)?.position ?? idx + 1), title: String((t as Record<string, unknown>)?.title ?? "Brano") });
    return {
      id: String(r.mbid ?? r.id ?? `${r.artist ?? "album"}-${r.title ?? i}`),
      title: String(r.title ?? "Titolo non disponibile"), artist: String(r.artist ?? "Autore non disponibile"),
      year: String(r.year ?? ""), barcode: String(r.barcode ?? ""),
      coverUrl: (() => {
        const raw = typeof r.coverUrl === "string" ? r.coverUrl : typeof r.cover_url === "string" ? r.cover_url : "";
        if (raw.startsWith("http")) return raw;
        if (raw.startsWith("/api/covers/")) return `${API_ORIGIN}${raw}`;
        const mbid = r.release_mbid || r.releaseMbid || r.mbid;
        return typeof mbid === "string" && mbid ? `${API_ORIGIN}/api/covers/${mbid}/front.jpg` : undefined;
      })(),
      tracks,
    };
  });
}

function formatTrackLabel(position: string | number | undefined, title: string, fallbackIndex: number): string {
  const cleanTitle = title.replace(/^\s*\d+[.):\-–—]?\s*/, "").trim();
  const posStr = String(position ?? fallbackIndex + 1).trim();
  const cleanPos = posStr.replace(/\.$/, "");
  if (!cleanPos) return cleanTitle || title;
  if (cleanTitle.toLowerCase().startsWith(cleanPos.toLowerCase() + " ") || cleanTitle.toLowerCase().startsWith(cleanPos.toLowerCase() + ".")) {
    return cleanTitle;
  }
  return `${cleanPos}. ${cleanTitle}`;
}

export default function App() {
  const [tab, setTab] = useState<TabKey>("search");
  const [titleQuery, setTitleQuery] = useState(""); const [artistQuery, setArtistQuery] = useState(""); const [barcodeQuery, setBarcodeQuery] = useState("");
  const [results, setResults] = useState<AlbumItem[]>([]);
  const [suggestions, setSuggestions] = useState<AlbumItem[]>([]);
  const [candidateCards, setCandidateCards] = useState<AlbumItem[]>([]);
  const [editions, setEditions] = useState<AlbumItem[]>([]);
  const [selectedEditionId, setSelectedEditionId] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string>("");
  const [detailAlbum, setDetailAlbum] = useState<AlbumItem | null>(null);
  const [loadingTracks, setLoadingTracks] = useState(false);
  const [expandedTracksId, setExpandedTracksId] = useState<string | null>(null);
  const [searching, setSearching] = useState(false);
  const [selected, setSelected] = useState<AlbumItem | null>(null);
  const [notes, setNotes] = useState("");
  const [summaryText, setSummaryText] = useState<string | null>(null);
  const [translationView, setTranslationView] = useState<{
    statusLabel: string;
    message: string;
    originalArtist: string;
    originalTitle: string;
    originalTracks: string[];
    translatedArtist: string;
    translatedTitle: string;
    translatedTracks: string[];
    tracksDetail: Array<{ original: string; translated: string; already_italian?: boolean }>;
  } | null>(null);
  const [busy, setBusy] = useState<"translate" | "summary" | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [warning, setWarning] = useState<string | null>(null);

  const lockMessage = () => setWarning("Accedi con Microsoft UNISA per visualizzare o salvare nella raccolta.");
  const fallbackMessage = (status?: number) =>
    status === 503
      ? "Ricerca temporaneamente lenta o non disponibile (catalogo esterno lento). Riprova tra qualche secondo."
      : status === 404
        ? "Nessun disco trovato: prova a controllare l'ortografia o cerca solo per titolo."
        : "Nessun disco trovato con questi dati.";

  const runSearch = async (rawTitle: string, rawArtist: string, rawBarcode: string) => {
    const t = rawTitle.trim();
    const a = rawArtist.trim();
    const b = rawBarcode.trim();
    if (!t && !a && !b) {
      setResults([]);
      setSuggestions([]);
      setNotice(null);
      setWarning("Inserisci almeno un campo: Titolo, Autore o Barcode.");
      return;
    }

    setSearching(true);
    setNotice(null);
    setWarning(null);
    setSuggestions([]);

    try {
      let res: LookupResponse;
      try {
        res = await lookupRelease({
          title: t || undefined,
          artist: a || undefined,
          barcode: b || undefined,
        });
      } catch (err) {
        if (err instanceof LookupError && err.status === 404 && t && a) {
          res = await lookupRelease({ title: t });
        } else {
          throw err;
        }
      }

      const rawJson = res as unknown as Record<string, unknown>;
      const rawCandidates = [
        ...(Array.isArray(rawJson.candidates) ? rawJson.candidates : []),
        ...(Array.isArray(rawJson.suggestions) ? rawJson.suggestions : []),
      ];

      const mapped = normalizeReleases(res);
      const seen = new Set<string>();
      const deduped = mapped.filter((item) => {
        const key = `${item.title.toLowerCase()}|${item.artist.toLowerCase()}|${item.year}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });

      const mappedSuggestions = normalizeReleases({
        candidates: rawCandidates,
      } as unknown);

      if (deduped.length > 0 && !rawJson.needs_title) {
        setResults(deduped);
      const normTitle = t.trim().toLowerCase();
      const normArtist = a.trim().toLowerCase();
      const exactMatches = normTitle && normArtist
        ? deduped.filter(
            (d) =>
              d.title.trim().toLowerCase() === normTitle &&
              d.artist.trim().toLowerCase() === normArtist
          )
        : [];
      if (exactMatches.length > 0) {
        setSuggestions([]);
        setCandidateCards([]);
        setEditions(exactMatches);
        setSelectedEditionId(exactMatches[0].id);
        setNotice(null);
      } else {
        setEditions([]);
        setSelectedEditionId(null);
      }

        setSelectedId(deduped[0].id);
        setSuggestions(mappedSuggestions);
        setCandidateCards(mappedSuggestions.length > 0 ? mappedSuggestions : deduped);
        const normQ = t.toLowerCase();
        const isExact = !normQ || deduped.some((d) => d.title.toLowerCase() === normQ);
        if (a) {
          setNotice("Risultato trovato.");
        } else if (isExact) {
          setNotice(deduped.length > 1 ? `Trovate ${deduped.length} edizioni: scegli quella che vuoi.` : "Risultato trovato.");
        } else {
          setNotice("Corrispondenza più vicina trovata.");
        }
        return;
      }

      const sug = mappedSuggestions.length > 0 ? mappedSuggestions : buildFallbackSuggestions(t, a);
      setResults([]);
      setSuggestions(sug);
      setCandidateCards(sug);
      setNotice(null);
      if (rawJson.needs_title) {
        setWarning(
          String(
            rawJson.message ??
              "Non basta solo l'autore: inserisci anche un titolo oppure scegli uno dei candidati."
          )
        );
      } else if (sug.length === 0) {
        setWarning(String(rawJson.message ?? fallbackMessage(404)));
      } else if (rawJson.message && rawJson.match_mode === "did_you_mean") {
        setWarning(String(rawJson.message));
      }
    } catch (err) {
      setResults([]);
      const sug = buildFallbackSuggestions(t, a);
      setSuggestions(sug);
      setCandidateCards(sug);
      setNotice(null);
      if (err instanceof LookupError) {
        setWarning(fallbackMessage(err.status ?? 500));
      } else {
        setWarning(fallbackMessage(500));
      }
    } finally {
      setSearching(false);
    }
  };

  const extractTracksDeep = (payload: unknown): TrackInfo[] => {
    const queue: unknown[] = [payload];
    const visited = new Set<unknown>();
    while (queue.length > 0) {
      const cur = queue.shift();
      if (!cur || typeof cur !== "object" || visited.has(cur)) continue;
      visited.add(cur);
      const obj = cur as Record<string, unknown>;
      for (const key of ["tracklist", "tracks", "track_list"]) {
        const arr = obj[key];
        if (Array.isArray(arr) && arr.length > 0) {
          return arr.map((tr, i) => {
            if (typeof tr === "string") return { position: String(i + 1), title: tr };
            const tObj = (tr && typeof tr === "object") ? (tr as Record<string, unknown>) : {};
            return {
              position: String(tObj.position ?? tObj.track_number ?? tObj.number ?? i + 1),
              title: String(tObj.title ?? tObj.name ?? tObj.track ?? "Brano"),
            };
          });
        }
      }
      for (const val of Object.values(obj)) {
        if (val && typeof val === "object") queue.push(val);
      }
    }
    return [];
  };
  const formatEditionLabel = (item: AlbumItem, idx: number) => {
    const raw = `${item.title} ${item.barcode}`.toLowerCase();
    const tags: string[] = [];
    if (raw.includes("vinyl") || raw.includes("vinile") || raw.includes("lp")) tags.push("Vinile");
    else if (raw.includes("cd")) tags.push("CD");
    if (raw.includes("remaster") || raw.includes("deluxe")) tags.push("Remaster/Deluxe");
    if (item.year) tags.push(item.year);
    if (item.barcode) tags.push(`Barcode ${item.barcode}`);
    if (tags.length === 0) tags.push(`Edizione ${idx + 1}`);
    return `${tags.join(" · ")} — ${item.title}`;
  };
  const selectCandidateAndSearch = async (album: AlbumItem) => {
    const t = album.title.trim();
    const a = album.artist && album.artist !== "Cerca solo per titolo" ? album.artist.trim() : "";
    const b = album.barcode.trim();

    setTitleQuery(t);
    setArtistQuery(a);
    setBarcodeQuery(b);

    setSuggestions([]);
    setCandidateCards([]);
    setResults([]);
    setNotice(null);
    setWarning(null);

    setSelectedId(album.id);
    setDetailAlbum(album);
    setLoadingTracks(true);

    try {
      const base = appConfig.apiBaseUrl.replace(/\/+$/, "");
      const headers: Record<string, string> = appConfig.functionsKey
        ? { "x-functions-key": appConfig.functionsKey }
        : {};

      const attempts: URLSearchParams[] = [];
      if (album.id) attempts.push(new URLSearchParams({ mbid: album.id }));
      if (t && a) {
        const pTitleArtist = new URLSearchParams({ title: t, artist: a });
        if (b) pTitleArtist.set("barcode", b);
        attempts.push(pTitleArtist);
      } else if (t) {
        attempts.push(new URLSearchParams({ title: t }));
      }

      for (const qs of attempts) {
        const res = await fetch(`${base}/lookup?${qs.toString()}`, { headers });
        if (!res.ok) continue;
        const data = await res.json();
        const normalized = normalizeReleases(data);
        const deepTracks = extractTracksDeep(data);
        const match =
          normalized.find((x) => x.id === album.id && x.tracks.length > 0) ||
          normalized.find((x) => x.tracks.length > 0);
        const tracks = match?.tracks?.length ? match.tracks : deepTracks;
        if (tracks.length > 0) {
          const updated: AlbumItem = {
            ...(match ?? album),
            title: t || (match?.title ?? album.title),
            artist: a || (match?.artist ?? album.artist),
            barcode: b || (match?.barcode ?? album.barcode),
            tracks,
            coverUrl: match?.coverUrl || album.coverUrl,
          };
          setDetailAlbum(updated);
          setSelectedId(updated.id);
          break;
        }
      }
    } catch {
      // Mantiene la scheda singola aperta con il messaggio di tracklist
    } finally {
      setLoadingTracks(false);
    }
  };
  const openAlbumDetail = async (album: AlbumItem) => {
    setSelectedId(album.id);
    setDetailAlbum(album);
    if (album.tracks.length > 0) return;
    setLoadingTracks(true);
    try {
      const base = appConfig.apiBaseUrl.replace(/\/+$/, "");
      const headers: Record<string, string> = appConfig.functionsKey ? { "x-functions-key": appConfig.functionsKey } : {};
      const params = new URLSearchParams();
      if (album.id) params.set("mbid", album.id);
      if (album.barcode) params.set("barcode", album.barcode);
      if (album.title) params.set("title", album.title);
      if (album.artist) params.set("artist", album.artist);
      const res = await fetch(`${base}/lookup?${params.toString()}`, { headers });
      if (res.ok) {
        const data = await res.json();
        const normalized = normalizeReleases(data);
        const deepTracks = extractTracksDeep(data);
        const match =
          normalized.find((x) => x.id === album.id && x.tracks.length > 0) ||
          normalized.find((x) => x.tracks.length > 0);
        if (match && match.tracks.length > 0) {
          const resolvedTracks = match?.tracks?.length ? match.tracks : deepTracks;
          const updated: AlbumItem = { ...album, tracks: resolvedTracks.length > 0 ? resolvedTracks : album.tracks, coverUrl: match?.coverUrl || album.coverUrl };
          setDetailAlbum(updated);
          setResults((prev) => prev.map((r) => (r.id === album.id ? updated : r)));
        }
      }
    } catch {
      // Mantiene la scheda aperta con messaggio esplicito
    } finally {
      setLoadingTracks(false);
    }
  };
  const onSearchSubmit = (e: FormEvent) => { e.preventDefault(); void runSearch(titleQuery, artistQuery, barcodeQuery); };
  const goToTranslate = (album: AlbumItem) => {
    try { sessionStorage.setItem("discorbit_selected_album", JSON.stringify(album)); } catch {}
    setSelected(album); setSelectedId(album.id);
    setNotes(`${album.artist} - ${album.title}${album.year ? ` (${album.year})` : ""} - Brani: ${album.tracks.map((tr) => tr.title).join(", ")}`);
    setSummaryText(null); setTranslationView(null); setNotice(null); setWarning(null); setTab("translate");
  };
  function cleanSummaryText(raw: string): string {
  return raw
    .replace(/\s*\.?\s*Nota:\s*riassunto generato in modalità base perché AZURE_OPENAI_ENDPOINT non è configurato\.?/gi, "")
    .replace(/\s{2,}/g, " ")
    .trim();
}

const handleExtract = async (mode: "translate" | "summary") => {
      let targetAlbum = selected ?? detailAlbum;
      if (!targetAlbum) {
        try {
          const raw = sessionStorage.getItem("discorbit_selected_album");
          if (raw) targetAlbum = JSON.parse(raw) as AlbumItem;
        } catch {}
      }
      if (!targetAlbum) {
        setWarning("Seleziona prima un album dalla Ricerca per tradurre o riassumere.");
        return;
      }
      if (!selected) setSelected(targetAlbum);
      setBusy(mode); setNotice(null); setWarning(null);
      try {
        const res = await extractTranslateEnvB({
          mode,
          rawText: notes,
          ocrText: `${targetAlbum.artist} - ${targetAlbum.title}`,
          artist: targetAlbum.artist ?? "",
          title: targetAlbum.title ?? "",
        });
        const rawObj = (res ?? {}) as unknown as Record<string, unknown>;
        const data = (rawObj.extraction ?? rawObj.data ?? rawObj) as ExtraExtraction;

        if (mode === "translate") {
          const origObj = res.original;
          const trObj = res.translated;
          const detailList = Array.isArray(res.tracks_detail) ? res.tracks_detail : [];
          const origArtist = String(origObj?.artist ?? selected?.artist ?? "");
          const origTitle = String(origObj?.title ?? data.original_title ?? selected?.title ?? "Titolo originale");
          const origTracks = Array.isArray(origObj?.tracks)
            ? origObj.tracks
            : (selected?.tracks?.map((t) => t.title) ?? []);

          const trArtist = String(trObj?.artist ?? origArtist);
          const trTitle = String(trObj?.title ?? data.title ?? origTitle);
          const trTracks = Array.isArray(trObj?.tracks)
            ? trObj.tracks
            : detailList.map((d) => d.translated);

          const isAlreadyIt = Boolean(res.already_italian);
          const msg = String(res.message ?? (isAlreadyIt ? "È già in italiano." : "Traduzione in italiano completata."));

                    setTranslationView({
            statusLabel: isAlreadyIt ? "Già in italiano" : "Tradotto",
            message: msg,
            originalArtist: origArtist,
            originalTitle: origTitle,
            originalTracks: origTracks,
            translatedArtist: trArtist,
            translatedTitle: trTitle,
            translatedTracks: trTracks,
            tracksDetail: detailList,
          });
          setNotice(msg);
        } else {
          const sum = String(
            res.summary_it
              ?? data.summary_it
              ?? data.liner_notes_it
              ?? "",
          ).trim();
          if (!sum) { setWarning("Il backend non ha restituito un riassunto valido."); return; }
          setSummaryText(cleanSummaryText(sum));
          setNotice("Riassunto pronto.");
        }
      } catch (err) {
        setWarning(`Errore (${err instanceof Error ? err.message : "Errore di rete"}).`);
      } finally {
        setBusy(null);
      }
    };
  const handleSelectForTranslate = (album: AlbumItem) => {
    setSelected(album);
    setSelectedId(album.id);
    setNotes(`${album.artist} - ${album.title}${album.year ? ` (${album.year})` : ""} - Brani: ${album.tracks.map((tr) => tr.title).join(", ")}`);
    setSummaryText(null);
    setTranslationView(null);
    setNotice(null);
    setWarning(null);
    try { sessionStorage.setItem("discorbit_selected_album", JSON.stringify(album)); } catch {}
    void openAlbumDetail(album);
    setTab("translate");
  };
  return (
    <div>
      <header className="topbar">
        <p className="brand-sub">DiscOrbit · Catalogo musicale</p>
        <nav className="nav-row" aria-label="Navigazione principale">
          <button type="button" className={tab === "search" ? "nav-btn active" : "nav-btn"} onClick={() => setTab("search")}>Ricerca</button>
          <button type="button" className={tab === "translate" ? "nav-btn active" : "nav-btn"} onClick={() => setTab("translate")}>Traduci e riassumi</button>
          <button type="button" className={tab === "collection" ? "nav-btn active" : "nav-btn"} onClick={() => setTab("collection")}>La mia raccolta</button>
          <button type="button" className={tab === "tips" ? "nav-btn active" : "nav-btn"} onClick={() => setTab("tips")}>Consigli</button>
          <button
      type="button"
      className="ms-btn"
      onClick={async () => {
        try {
          const clientId = (import.meta.env.VITE_ENTRA_CLIENT_ID as string | undefined)?.trim() ?? "";
          const authority = (import.meta.env.VITE_ENTRA_AUTHORITY as string | undefined)?.trim() || "https://login.microsoftonline.com/organizations";
          const rawScope = (import.meta.env.VITE_ENTRA_SCOPE as string | undefined)?.trim() ?? "";
          const scopes = rawScope ? [rawScope] : ["openid", "profile", "email"];
          const sess = await loginMicrosoftUnisa(clientId, authority, scopes);
          setNotice(`Accesso UNISA completato: ${sess.displayName ?? sess.userId}`);
          setWarning(null);
        } catch (err) {
          setWarning(err instanceof Error ? err.message : "Errore accesso Microsoft UNISA.");
        }
      }}
    ><span className="ms-squares" aria-hidden="true"><i /><i /><i /><i /></span>{isEntraAuthenticated() ? (getEntraSession()?.displayName ?? "UNISA connesso") : "Accedi con Microsoft"}</button>
        </nav>
      </header>
      <main className="container">
        {tab === "search" && (
          <section className="card">
            <h1>Ricerca disco</h1>
            <form onSubmit={onSearchSubmit}>
              <div className="grid-3">
                <div className="field"><label htmlFor="title-input">Titolo</label><input id="title-input" className="input" type="search" value={titleQuery} onChange={(e) => setTitleQuery(e.target.value)} placeholder="Es. Abbey Road" /></div>
                <div className="field"><label htmlFor="artist-input">Autore</label><input id="artist-input" className="input" type="search" value={artistQuery} onChange={(e) => setArtistQuery(e.target.value)} placeholder="Es. The Beatles" /></div>
                <div className="field"><label htmlFor="barcode-input">Barcode</label><input id="barcode-input" className="input" type="search" value={barcodeQuery} onChange={(e) => setBarcodeQuery(e.target.value)} placeholder="Es. 0077774644624" /></div>
              </div>
              <div className="actions"><button type="submit" className="btn-primary" disabled={searching}>{searching ? "Ricerca in corso..." : "Cerca"}</button></div>
            </form>
            {results.length > 1 && (
              <div className="chips" aria-label="Filtri rapidi per anno">
                {Array.from(new Set(results.map((r) => r.year).filter(Boolean))).map((yr) => (
                  <button
                    key={yr}
                    type="button"
                    className={selected?.year === yr ? "chip active" : "chip"}
                    onClick={() => {
                      const match = results.find((r) => r.year === yr);
                      if (match) setSelectedId(match.id);
                    }}
                  >
                    {yr}
                  </button>
                ))}
              </div>
            )}
            {warning && <p className="warn" role="alert">{warning}</p>}
            {notice && <p className="notice">{notice}</p>}

                        {editions.length > 0 && (
          <section aria-label="Versioni disponibili" className="suggestions-box" style={{ marginBottom: "1rem" }}>
            <h2>Versioni disponibili per {editions[0].title} — {editions[0].artist}</h2>
            <div className="suggestions-list">
              {editions.map((ed, idx) => (
                <button
                  key={`ed-${ed.id}-${idx}`}
                  type="button"
                  className={selectedEditionId === ed.id ? "chip active" : "chip"}
                  onClick={() => {
                    setSelectedEditionId(ed.id);
                    void selectCandidateAndSearch(ed);
                  }}
                >
                  {formatEditionLabel(ed, idx)}
                </button>
              ))}
            </div>
          </section>
        )}

        {!detailAlbum && editions.length === 0 && suggestions.length > 0 && (
          <section aria-label="Forse cercavi" className="suggestions-box" style={{ marginBottom: "1rem" }}>
            <h2>Forse cercavi</h2>
            <div className="suggestions-list">
              {suggestions.map((sug) => (
                <button
                  key={`top-${sug.id}`}
                  type="button"
                  className={selectedId === sug.id ? "chip active" : "chip"}
                  onClick={() => {
                    setSelectedId(sug.id);
                    document.getElementById(`cand-${sug.id}`)?.scrollIntoView({ behavior: "smooth", block: "nearest" });
                  }}
                >
                  {sug.title}{sug.artist ? ` — ${sug.artist}` : ""}{sug.year ? ` (${sug.year})` : ""}
                </button>
              ))}
            </div>
          </section>
        )}
        {!detailAlbum && candidateCards.length > 0 && (
          <section aria-label="Schede candidati" style={{ marginBottom: "1.25rem" }}>
            <h2 style={{ fontSize: "1.05rem", marginBottom: "0.75rem" }}>Schede trovate — seleziona quella giusta</h2>
            <ul className="album-list" style={{ marginTop: 0 }}>
              {candidateCards.map((cand) => (
                <li
                  id={`cand-${cand.id}`}
                  key={`card-${cand.id}`}
                  className={selectedId === cand.id ? "album-card selected" : "album-card"}
                  onClick={() => setSelectedId(cand.id)}
                >
                  <div className="cover-box" aria-hidden="true">
                    {cand.coverUrl ? <img src={cand.coverUrl} alt={`Copertina di ${cand.title}`} onError={(e) => { (e.currentTarget as HTMLImageElement).style.display = "none"; }} /> : <span>{cand.title}</span>}
                  </div>
                  <div>
                    <h3 style={{ margin: 0, fontSize: "1.1rem" }}>{cand.title}</h3>
                    <div className="album-meta">
                      {cand.artist}
                      {cand.year ? ` · ${cand.year}` : ""}
                      {cand.barcode ? ` · Barcode: ${cand.barcode}` : ""}
                    </div>
                    <div className="actions" style={{ marginTop: "0.65rem" }}>
                      <button
                        type="button"
                        className="btn-open-album"
                        aria-label={`Apri scheda album ${cand.title} di ${cand.artist}`}
                        onClick={(e) => { e.stopPropagation(); void selectCandidateAndSearch(cand); }}
                      >
                        Apri scheda album
                      </button>
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          </section>
        )}

        {detailAlbum && (
          <article className="box-card" style={{ marginBottom: "1rem", borderColor: "#38bdf8" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "0.75rem", flexWrap: "wrap" }}>
              <div>
                <h2 style={{ margin: 0 }}>{detailAlbum.title}</h2>
                <div className="album-meta">
                  {detailAlbum.artist}
                  {detailAlbum.year ? ` · ${detailAlbum.year}` : ""}
                  {detailAlbum.barcode ? ` · Barcode: ${detailAlbum.barcode}` : ""}
                </div>
              </div>
              <div className="actions" style={{ marginTop: 0 }}>
                <button type="button" className="btn-primary" onClick={() => handleSelectForTranslate(detailAlbum)}>
                  Vai a traduci e riassumi
                </button>
                <button type="button" className="btn-secondary" onClick={() => { setDetailAlbum(null); setEditions([]); if (titleQuery || artistQuery || barcodeQuery) void runSearch(titleQuery, artistQuery, barcodeQuery); }}>
                  Torna ai risultati
                </button>
                <button type="button" className="btn-secondary" onClick={() => setDetailAlbum(null)}>
                  Chiudi scheda
                </button>
              </div>
            </div>
            <div style={{ marginTop: "0.85rem" }}>
              <strong>Brani dell&apos;album ({detailAlbum.tracks.length})</strong>
              {loadingTracks ? (
                <p className="album-meta" style={{ marginBottom: 0 }}>Caricamento tracklist...</p>
              ) : detailAlbum.tracks.length > 0 ? (
                <ol className="track-list">
                  {detailAlbum.tracks.map((tr: TrackInfo, i: number) => (
                    <li key={`${detailAlbum.id}-detail-t-${i}`}>{formatTrackLabel(tr.position, tr.title, i)}</li>
                  ))}
                </ol>
              ) : (
                <div style={{ display: "flex", alignItems: "center", gap: "10px", flexWrap: "wrap", marginTop: "6px" }}>
                  <span className="album-meta" style={{ margin: 0 }}>
                    La fonte non ha restituito i brani per questa edizione al momento.
                  </span>
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={() => { void selectCandidateAndSearch(detailAlbum); }}
                  >
                    Riprova tracklist
                  </button>
                </div>
              )}
            </div>
          </article>
        )}

        <ul className="album-list">
              {results.map((item) => {
                const isSelected = selectedId === item.id, isOpen = expandedTracksId === item.id;
                return (
                  <li key={item.id} className={isSelected ? "album-card selected" : "album-card"} onClick={() => setSelectedId(item.id)}>
                    <div className="cover-box" aria-hidden="true">{item.coverUrl ? <img src={item.coverUrl} alt="" /> : <span>{item.title}</span>}</div>
                    <div>
                      <h2 style={{ margin: 0, fontSize: "1.2rem" }}>{item.title}</h2>
                      <div className="album-meta">{item.artist}{item.year ? ` · ${item.year}` : ""}{item.barcode ? ` · Barcode: ${item.barcode}` : ""}</div>
                      <div className="actions">
                        <button type="button" className="btn-secondary" onClick={(e) => { e.stopPropagation(); setExpandedTracksId(isOpen ? null : item.id); }}>{isOpen ? "Nascondi brani" : "Visualizza brani"}</button>
                        <button type="button" className="btn-primary" onClick={(e) => { e.stopPropagation(); goToTranslate(item); }}>Vai a traduci e riassumi</button>
                        <button type="button" className="btn-locked" aria-disabled="true" onClick={(e) => { e.stopPropagation(); lockMessage(); }}>Salva (bloccato)</button>
                      </div>
                      {isOpen && <div className="box-card"><strong>Brani dell&apos;album ({item.tracks.length})</strong>{item.tracks.length > 0 ? <ol className="track-list">{item.tracks.map((tr, i) => <li key={`${item.id}-t-${i}`}>{formatTrackLabel(tr.position, tr.title, i)}</li>)}</ol> : <p className="album-meta" style={{ marginBottom: 0 }}>Tracklist non disponibile per questa fonte.</p>}</div>}
                    </div>
                  </li>
                );
              })}
            </ul>

          </section>
        )}
        {tab === "translate" && (
          <section className="card">
            <h1>Traduci e riassumi</h1>
            <p className="album-meta" style={{ fontSize: "1rem", color: "#bae6fd" }}>Album selezionato: <strong>{selected?.title ?? "Nessun album"}</strong>{selected ? ` — ${selected.artist}` : ""}</p>
            {!selected ? (
              <p className="warn" role="alert">Seleziona prima un album dalla Ricerca per usare Traduci e riassumi.</p>
            ) : (
              <textarea className="notes-box" rows={5} value={notes} readOnly aria-readonly="true" aria-label="Testo o brani dell'album selezionato" />
            )}
            <div className="actions">
              <button type="button" className="btn-primary" disabled={busy !== null || !selected} onClick={() => void handleExtract("translate")}>{busy === "translate" ? "Traduco..." : "Traduci"}</button>
              <button type="button" className="btn-secondary" disabled={busy !== null || !selected} onClick={() => void handleExtract("summary")}>{busy === "summary" ? "Preparo..." : "Riassumi"}</button>
              <button type="button" className="btn-secondary" onClick={() => setTab("search")}>Torna alla ricerca</button>
            </div>
            {warning && <p className="warn" role="alert">{warning}</p>}
            {notice && <p className="notice">{notice}</p>}
            {translationView && (
                <article className="box-card">
                  <h3>Traduzione</h3>
                  <p><strong>Tradotto:</strong> {translationView.statusLabel} — {translationView.message}</p>
                  <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: "1rem", marginTop: "0.75rem" }}>
                    <div>
                      <h4 style={{ margin: "0 0 0.4rem" }}>Originale</h4>
                      {translationView.originalArtist && <p style={{ margin: "0.2rem 0" }}><strong>Artista:</strong> {translationView.originalArtist}</p>}
                      <p style={{ margin: "0.2rem 0" }}><strong>Titolo:</strong> {translationView.originalTitle}</p>
                      {translationView.originalTracks.length > 0 && (
                        <ol className="track-list" style={{ marginTop: "0.4rem" }}>
                          {translationView.originalTracks.map((t, i) => <li key={`orig-t-${i}`}>{t}</li>)}
                        </ol>
                      )}
                    </div>
                    <div>
                      <h4 style={{ margin: "0 0 0.4rem" }}>La traduzione</h4>
                      {translationView.translatedArtist && <p style={{ margin: "0.2rem 0" }}><strong>Artista:</strong> {translationView.translatedArtist}</p>}
                      <p style={{ margin: "0.2rem 0" }}><strong>Titolo:</strong> {translationView.translatedTitle}</p>
                      {translationView.tracksDetail.length > 0 ? (
                        <ol className="track-list" style={{ marginTop: "0.4rem" }}>
                          {translationView.tracksDetail.map((d, i) => (
                            <li key={`tr-d-${i}`}>
                              {d.original} → <strong>{d.translated}</strong>
                              {d.already_italian ? " (già in italiano)" : ""}
                            </li>
                          ))}
                        </ol>
                      ) : translationView.translatedTracks.length > 0 && (
                        <ol className="track-list" style={{ marginTop: "0.4rem" }}>
                          {translationView.translatedTracks.map((t, i) => <li key={`tr-t-${i}`}>{t}</li>)}
                        </ol>
                      )}
                    </div>
                  </div>
                </article>
              )}
            {summaryText && <article className="box-card"><h3>Riassunto</h3><p>{summaryText}</p></article>}
          </section>
        )}
        {tab === "collection" && (
      <section className="card">
        <h1>La mia raccolta</h1>
        {!isEntraAuthenticated() ? (
          <p className="warn">Accedi con Microsoft UNISA per visualizzare i dischi salvati e gestire la bozza.</p>
        ) : (
          <div className="actions">
            <span className="album-meta">Utente: {getEntraSession()?.email ?? getEntraSession()?.userId}</span>
            <button
              type="button"
              className="btn-secondary"
              onClick={async () => {
                const clientId = (import.meta.env.VITE_ENTRA_CLIENT_ID as string | undefined)?.trim() ?? "";
                const authority = (import.meta.env.VITE_ENTRA_AUTHORITY as string | undefined)?.trim() || "https://login.microsoftonline.com/organizations";
                await logoutMicrosoftUnisa(clientId, authority);
                setNotice("Disconnesso da Microsoft UNISA.");
              }}
            >Esci</button>
          </div>
        )}
      </section>
    )}
        {tab === "tips" && <section className="card"><h1>Consigli</h1><ul className="track-list"><li>Cerca per <strong>Titolo</strong>; se serve, aggiungi <strong>Autore</strong> e poi <strong>Barcode</strong>.</li><li>Usa <strong>Visualizza brani</strong> per leggere la tracklist, poi <strong>Vai a traduci e riassumi</strong>.</li><li><strong>Salva</strong> e <strong>Accedi con Microsoft</strong> restano bloccati fino alla fase successiva.</li></ul></section>}
      </main>
    </div>
  );
}
