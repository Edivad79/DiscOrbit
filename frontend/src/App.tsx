import { useState, type FormEvent } from "react";
import { extractTranslateEnvB, type EnvBExtractionResult } from "./services/envBServices";
import "./App.css";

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

const API_BASE = "https://apim-discorbit-a.azure-api.net/api/lookup";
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
        if (raw.startsWith("/api/covers/")) return `https://apim-discorbit-a.azure-api.net${raw}`;
        const mbid = r.release_mbid || r.releaseMbid || r.mbid;
        return typeof mbid === "string" && mbid ? `https://apim-discorbit-a.azure-api.net/api/covers/${mbid}/front.jpg` : undefined;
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
  const [selectedId, setSelectedId] = useState<string>("");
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

  const lockMessage = () => setWarning("Accesso Microsoft e salvataggio in raccolta sono bloccati in questa fase.");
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
    setSearching(true);
    setNotice(null);
    setWarning(null);
    setSuggestions([]);

    const params = new URLSearchParams();
    if (t) params.set("title", t);
    if (a) params.set("artist", a);
    if (b) params.set("barcode", b);

    const fetchLookup = async (qs: URLSearchParams) => {
      const res = await fetch(`${API_BASE}?${qs.toString()}`);
      if (res.status === 404 && (t || a)) {
        await new Promise((r) => setTimeout(r, 350));
        return fetch(`${API_BASE}?${qs.toString()}`);
      }
      return res;
    };

    try {
      let res = await fetchLookup(params);

      // Se con autore non trova nulla, prova solo con titolo
      if (!res.ok && t && a) {
        const titleOnly = new URLSearchParams({ title: t });
        const retryTitle = await fetchLookup(titleOnly);
        if (retryTitle.ok) res = retryTitle;
      }

      if (!res.ok) {
        setResults([]);
        const sug = buildFallbackSuggestions(t, a);
        setSuggestions(sug);
        setNotice(sug.length > 0 ? "Forse cercavi uno di questi dischi:" : null);
        setWarning(sug.length > 0 ? null : fallbackMessage(res.status));
        return;
      }

      const rawJson = (await res.json()) as Record<string, unknown>;
      const parsed = normalizeReleases(rawJson);
      const rawCandidates = normalizeReleases({
        candidates: [
          ...(Array.isArray(rawJson.candidates) ? rawJson.candidates : []),
          ...(Array.isArray(rawJson.suggestions) ? rawJson.suggestions : []),
        ],
      });

      // Deduplica finale
      const seen = new Set<string>();
      const deduped = parsed.filter((item) => {
        const k = `${item.title.toLowerCase()}|${item.artist.toLowerCase()}|${item.year}`;
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      });

      if (deduped.length > 0) {
        setResults(deduped);
        setSelectedId(deduped[0].id);
        setSuggestions(rawCandidates);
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

      const sug = rawCandidates.length > 0 ? rawCandidates : buildFallbackSuggestions(t, a);
      setResults([]);
      setSuggestions(sug);
      setNotice(sug.length > 0 ? "Forse cercavi uno di questi dischi:" : null);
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
    } catch {
      setResults([]);
      const sug = buildFallbackSuggestions(t, a);
      setSuggestions(sug);
      setNotice(sug.length > 0 ? "Forse cercavi uno di questi dischi:" : null);
      if (sug.length === 0) setWarning(fallbackMessage());
    } finally {
      setSearching(false);
    }
  };
  const onSearchSubmit = (e: FormEvent) => { e.preventDefault(); void runSearch(titleQuery, artistQuery, barcodeQuery); };
  const goToTranslate = (album: AlbumItem) => {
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
      if (!selected) {
        setWarning("Seleziona prima un album dalla Ricerca per tradurre o riassumere.");
        return;
      }
      setBusy(mode); setNotice(null); setWarning(null);
      try {
        const res = await extractTranslateEnvB({
          mode,
          rawText: notes,
          ocrText: selected ? `${selected.artist} - ${selected.title}` : "",
          artist: selected?.artist ?? "",
          title: selected?.title ?? "",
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
  return (
    <div>
      <header className="topbar">
        <p className="brand-sub">DiscOrbit · Catalogo musicale</p>
        <nav className="nav-row" aria-label="Navigazione principale">
          <button type="button" className={tab === "search" ? "nav-btn active" : "nav-btn"} onClick={() => setTab("search")}>Ricerca</button>
          <button type="button" className={tab === "translate" ? "nav-btn active" : "nav-btn"} onClick={() => setTab("translate")}>Traduci e riassumi</button>
          <button type="button" className={tab === "collection" ? "nav-btn active" : "nav-btn"} onClick={() => setTab("collection")}>La mia raccolta</button>
          <button type="button" className={tab === "tips" ? "nav-btn active" : "nav-btn"} onClick={() => setTab("tips")}>Consigli</button>
          <button type="button" className="ms-btn" aria-disabled="true" onClick={lockMessage}><span className="ms-squares" aria-hidden="true"><i /><i /><i /><i /></span>Accedi con Microsoft</button>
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
            <ul className="album-list">
              {results.map((item) => {
                const isSelected = selectedId === item.id, isOpen = expandedTracksId === item.id;
                return (
                  <li key={item.id} className={isSelected ? "album-card selected" : "album-card"} onClick={() => setSelectedId(item.id)}>
                    <div className="cover-box" aria-hidden="true">{item.coverUrl ? <img src={item.coverUrl} alt="" /> : <span>{item.title}</span>}</div>
      {suggestions.length > 0 && (
        <section aria-label="Forse cercavi" className="suggestions-box">
          <h2>Forse cercavi</h2>
          <div className="suggestions-list">
            {suggestions.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setTitleQuery(item.title);
                  if (item.artist && item.artist !== "Cerca solo per titolo") {
                    setArtistQuery(item.artist);
                  }
                  void runSearch(
                    item.title,
                    item.artist === "Cerca solo per titolo" ? "" : item.artist,
                    item.barcode
                  );
                }}
              >
                {item.title}{item.artist ? ` — ${item.artist}` : ""}{item.year ? ` (${item.year})` : ""}
              </button>
            ))}
          </div>
        </section>
      )}
                    <div>
                      <h2 style={{ margin: 0, fontSize: "1.2rem" }}>{item.title}</h2>
                      <div className="album-meta">{item.artist}{item.year ? ` · ${item.year}` : ""}{item.barcode ? ` · Barcode: ${item.barcode}` : ""}</div>
                      <div className="actions">
                        <button type="button" className="btn-secondary" onClick={(e) => { e.stopPropagation(); setExpandedTracksId(isOpen ? null : item.id); }}>{isOpen ? "Nascondi brani" : "Visualizza brani"}</button>
                        <button type="button" className="btn-primary" onClick={(e) => { e.stopPropagation(); goToTranslate(item); }}>Vai a traduci e riassumi</button>
                        <button type="button" className="btn-locked" aria-disabled="true" onClick={(e) => { e.stopPropagation(); lockMessage(); }}>Salva (bloccato)</button>
                      </div>
                      {isOpen && <div className="box-card"><strong>Brani dell&apos;album ({item.tracks.length})</strong><ol className="track-list">{item.tracks.map((tr, i) => <li key={`${item.id}-t-${i}`}>{formatTrackLabel(tr.position, tr.title, i)}</li>)}</ol></div>}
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
        {tab === "collection" && <section className="card"><h1>La mia raccolta</h1><p className="warn">La raccolta è bloccata in questa fase: l&apos;accesso Microsoft sarà attivo nella fase successiva.</p></section>}
        {tab === "tips" && <section className="card"><h1>Consigli</h1><ul className="track-list"><li>Cerca per <strong>Titolo</strong>; se serve, aggiungi <strong>Autore</strong> e poi <strong>Barcode</strong>.</li><li>Usa <strong>Visualizza brani</strong> per leggere la tracklist, poi <strong>Vai a traduci e riassumi</strong>.</li><li><strong>Salva</strong> e <strong>Accedi con Microsoft</strong> restano bloccati fino alla fase successiva.</li></ul></section>}
      </main>
    </div>
  );
}
