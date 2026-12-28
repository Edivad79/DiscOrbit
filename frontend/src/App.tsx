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

const API_BASE = "https://apim-discorbit-a.azure-api.net/api/lookup";
function normalizeReleases(raw: unknown): AlbumItem[] {
  const obj = (raw ?? {}) as Record<string, unknown>;
  const list: Array<Record<string, unknown>> = [];
  if (Array.isArray(obj.releases)) list.push(...(obj.releases as Array<Record<string, unknown>>));
  else if (Array.isArray(obj.candidates)) list.push(...(obj.candidates as Array<Record<string, unknown>>));
  else if (obj.release && typeof obj.release === "object") list.push(obj.release as Record<string, unknown>);
  return list.map((r, i) => {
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
  const [selectedId, setSelectedId] = useState<string>("");
  const [expandedTracksId, setExpandedTracksId] = useState<string | null>(null);
  const [searching, setSearching] = useState(false);
  const [selected, setSelected] = useState<AlbumItem | null>(null);
  const [notes, setNotes] = useState("");
  const [originalTitle, setOriginalTitle] = useState<string | null>(null);
  const [translatedTitle, setTranslatedTitle] = useState<string | null>(null);
  const [italianText, setItalianText] = useState<string | null>(null);
  const [summaryText, setSummaryText] = useState<string | null>(null);
  const [busy, setBusy] = useState<"translate" | "summary" | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [warning, setWarning] = useState<string | null>(null);

  const lockMessage = () => setWarning("Accesso Microsoft e salvataggio in raccolta sono bloccati in questa fase.");
  const fallbackMessage = (t: string, a: string, b: string) =>
    t && !a && !b ? "Mi servono più informazioni, inserisci anche l'autore." : t && a && !b ? "Inserisci più informazioni, mi serve anche il barcode." : "Nessun disco trovato con questi dati.";

  const runSearch = async (tVal: string, aVal: string, bVal: string) => {
    const t = tVal.trim(), a = aVal.trim(), b = bVal.trim();
    setNotice(null); setWarning(null);
    if (!t && !a && !b) { setWarning("Inserisci almeno il titolo per avviare la ricerca."); return; }
    setSearching(true);
    try {
      const p = new URLSearchParams();
      if (t) p.set("title", t); if (a) p.set("artist", a); if (b) p.set("barcode", b);
      const res = await fetch(`${API_BASE}?${p.toString()}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const parsed = normalizeReleases(await res.json());
      if (parsed.length > 0) { setResults(parsed); setSelectedId(parsed[0].id); setNotice(parsed.length > 1 ? `Trovati ${parsed.length} risultati: scegli quello che vuoi.` : "Risultato trovato."); return; }
      setResults([]); setWarning(fallbackMessage(t, a, b));
    } catch { setResults([]); setWarning(fallbackMessage(t, a, b)); } finally { setSearching(false); }
  };
  const onSearchSubmit = (e: FormEvent) => { e.preventDefault(); void runSearch(titleQuery, artistQuery, barcodeQuery); };
  const goToTranslate = (album: AlbumItem) => {
    setSelected(album); setSelectedId(album.id);
    setNotes(`${album.artist} - ${album.title}${album.year ? ` (${album.year})` : ""} - Brani: ${album.tracks.map((tr) => tr.title).join(", ")}`);
    setOriginalTitle(album.title); setTranslatedTitle(null); setItalianText(null); setSummaryText(null); setNotice(null); setWarning(null); setTab("translate");
  };
  const handleExtract = async (mode: "translate" | "summary") => {
    setBusy(mode); setNotice(null); setWarning(null);
    try {
      const res = await extractTranslateEnvB({ rawText: notes, ocrText: selected ? `${selected.artist} - ${selected.title}` : "" });
      const rawObj = (res ?? {}) as unknown as Record<string, unknown>;
      const data = (rawObj.extraction ?? rawObj.data ?? rawObj) as ExtraExtraction;
      const orig = String((data as Record<string, unknown>).title ?? data.original_title ?? selected?.title ?? "Titolo originale");
      setOriginalTitle(orig);
      if (mode === "translate") {
        const text = data.translatedText || data.translated_text || data.liner_notes_it || data.summary_it || "";
        const trTitle = String((data as Record<string, unknown>).titleTranslated ?? data.translated_title ?? data.tracks?.[0]?.translated ?? orig);
        if (!text && !trTitle) { setWarning("Il backend non ha restituito una traduzione valida."); return; }
        setTranslatedTitle(trTitle); setItalianText(text || `Traduzione del titolo: ${trTitle}`);
      } else {
        const sum = data.summary_it || data.summary || data.liner_notes_it || data.translatedText || "";
        if (!sum) { setWarning("Il backend non ha restituito un riassunto valido."); return; }
        setSummaryText(sum);
      }
    } catch (err) { setWarning(`Backend non ancora allineato (${err instanceof Error ? err.message : "Errore di rete"}).`); } finally { setBusy(null); }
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
            <textarea className="notes-box" rows={5} value={notes} onChange={(e) => setNotes(e.target.value)} aria-label="Testo o brani dell'album" />
            <div className="actions">
              <button type="button" className="btn-primary" disabled={busy !== null} onClick={() => void handleExtract("translate")}>{busy === "translate" ? "Traduco..." : "Traduci"}</button>
              <button type="button" className="btn-secondary" disabled={busy !== null} onClick={() => void handleExtract("summary")}>{busy === "summary" ? "Preparo..." : "Riassumi"}</button>
              <button type="button" className="btn-secondary" onClick={() => setTab("search")}>Torna alla ricerca</button>
            </div>
            {warning && <p className="warn" role="alert">{warning}</p>}
            {notice && <p className="notice">{notice}</p>}
            {(originalTitle || translatedTitle || italianText) && <article className="box-card"><h3>Traduzione</h3>{originalTitle && <p><strong>Titolo originale:</strong> {originalTitle}</p>}{translatedTitle && <p><strong>Titolo tradotto:</strong> {translatedTitle}</p>}{italianText && <p>{italianText}</p>}</article>}
            {summaryText && <article className="box-card"><h3>Riassunto</h3><p>{summaryText}</p></article>}
          </section>
        )}
        {tab === "collection" && <section className="card"><h1>La mia raccolta</h1><p className="warn">La raccolta è bloccata in questa fase: l&apos;accesso Microsoft sarà attivo nella fase successiva.</p></section>}
        {tab === "tips" && <section className="card"><h1>Consigli</h1><ul className="track-list"><li>Cerca per <strong>Titolo</strong>; se serve, aggiungi <strong>Autore</strong> e poi <strong>Barcode</strong>.</li><li>Usa <strong>Visualizza brani</strong> per leggere la tracklist, poi <strong>Vai a traduci e riassumi</strong>.</li><li><strong>Salva</strong> e <strong>Accedi con Microsoft</strong> restano bloccati fino alla fase successiva.</li></ul></section>}
      </main>
    </div>
  );
}
