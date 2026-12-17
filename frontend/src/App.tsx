import { useState, type FormEvent } from "react";
import { lookupRelease, type LookupResponse, type ReleaseData } from "./services/lookupService";
import "./App.css";
import { envBConfig } from "./services/envBConfig";
import { buildOcrStructuringPlan, buildSearchRetrievalPlan, createCollectionItemRef, createScanRecordRef, createUserProfileRef } from "./services/envBServices";

function resolveCoverSrc(coverBlob?: unknown): string | null {
  if (typeof coverBlob !== "string") {
    return null;
  }
  const trimmed = coverBlob.trim();
  if (!trimmed) {
    return null;
  }
  if (
    trimmed.startsWith("http://") ||
    trimmed.startsWith("https://") ||
    trimmed.startsWith("data:image/") ||
    trimmed.startsWith("blob:")
  ) {
    return trimmed;
  }
  if (/^[A-Za-z0-9+/=\s]+$/.test(trimmed) && trimmed.length > 100) {
    return `data:image/jpeg;base64,${trimmed.replace(/\s+/g, "")}`;
  }
  return null;
}

function formatTrackTitle(rawTitle?: string): string {
  if (!rawTitle) {
    return "Brano senza titolo";
  }
  return rawTitle.replace(/^\d+\.\s*/, "").trim() || "Brano senza titolo";
}

function ReleaseCard({ release }: { release: ReleaseData }) {
  const [imgFailed, setImgFailed] = useState(false);

  const labels = release.labels ?? [];
  const catalogNumbers = release.catalog_numbers ?? [];
  const formats = release.formats ?? [];
  const tracklist = release.tracklist ?? [];
  const coverSrc = !imgFailed ? resolveCoverSrc(release.cover_blob) : null;

  return (
    <section aria-label="Dettagli release" className="release-card">
      <div>
        {coverSrc ? (
          <img
            src={coverSrc}
            alt={`Copertina di ${release.title ?? "release"}`}
            style={{ maxWidth: "240px", height: "auto", display: "block" }}
            onError={() => setImgFailed(true)}
          />
        ) : (
          <p>Copertina non disponibile</p>
        )}
      </div>

      <h2>{release.title || "Titolo non disponibile"}</h2>
      <p>
        <strong>Artista:</strong> {release.artist || "Non disponibile"}
      </p>
      <p>
        <strong>Anno:</strong> {release.year ?? "N/D"}
      </p>
      <p>
        <strong>Paese:</strong> {release.country || "N/D"}
      </p>
      <p>
        <strong>Barcode:</strong> {release.barcode || "N/D"}
      </p>

      <div>
        <strong>Etichette:</strong>
        {labels.length > 0 ? (
          <ul>
            {labels.map((label, index) => (
              <li key={`${label}-${index}`}>{label || "Etichetta N/D"}</li>
            ))}
          </ul>
        ) : (
          <span> Nessuna etichetta disponibile</span>
        )}
      </div>

      <div>
        <strong>Numeri di catalogo:</strong>
        {catalogNumbers.length > 0 ? (
          <ul>
            {catalogNumbers.map((cat, index) => (
              <li key={`${cat}-${index}`}>{cat || "Catalogo N/D"}</li>
            ))}
          </ul>
        ) : (
          <span> Nessun numero di catalogo disponibile</span>
        )}
      </div>

      <div>
        <strong>Formati:</strong>
        {formats.length > 0 ? (
          <ul>
            {formats.map((fmt, index) => (
              <li key={`${fmt}-${index}`}>{fmt || "Formato N/D"}</li>
            ))}
          </ul>
        ) : (
          <span> Nessun formato disponibile</span>
        )}
      </div>

      <div>
        <strong>Tracklist:</strong>
        {tracklist.length > 0 ? (
          <ol>
            {tracklist.map((track, index) => (
              <li key={`${track.position ?? index}-${track.title ?? "track"}`}>
                <span>{formatTrackTitle(track.title)}</span>
                {track.duration ? <span> ({track.duration})</span> : null}
              </li>
            ))}
          </ol>
        ) : (
          <p>Nessun brano presente nella tracklist.</p>
        )}
      </div>
    </section>
  );
}

export function App() {
  const [barcode, setBarcode] = useState("");
  const [title, setTitle] = useState("");
  const [artist, setArtist] = useState("");
  const [lookupResult, setLookupResult] = useState<LookupResponse | null>(null);
  const [error, setError] = useState<string>("");
  const [loading, setLoading] = useState(false);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setLookupResult(null);

    const hasBarcode = Boolean(barcode.trim());
    const hasTitle = Boolean(title.trim());
    const hasArtist = Boolean(artist.trim());

    if (!hasBarcode && !hasTitle && !hasArtist) {
      setError("Inserisci un barcode oppure titolo e/o artista prima di cercare.");
      return;
    }

    setLoading(true);

    try {
      const data = await lookupRelease({ barcode, title, artist });
      setLookupResult(data);
    } catch (err) {
      if (err instanceof Error && err.message.includes("400")) {
        setError("Richiesta non valida (400): controlla i campi di ricerca inseriti.");
      } else {
        setError(err instanceof Error ? err.message : "Errore durante la ricerca");
      }
    } finally {
      setLoading(false);
    }
  }

  return (
    <main className="app">
      <h1>DiscOrbit</h1>
      <p>Ricerca disco tramite barcode oppure titolo e artista.</p>

      <form onSubmit={handleSubmit} className="lookup-form">
        <label>
          Barcode
          <input
            type="text"
            value={barcode}
            onChange={(e) => setBarcode(e.target.value)}
            placeholder="es. 0724349691520"
          />
        </label>

        <label>
          Titolo
          <input
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="es. OK Computer"
          />
        </label>

        <label>
          Artista
          <input
            type="text"
            value={artist}
            onChange={(e) => setArtist(e.target.value)}
            placeholder="es. Radiohead"
          />
        </label>

        <button type="submit" disabled={loading}>
          {loading ? "Ricerca in corso..." : "Cerca disco"}
        </button>
      </form>

      {error && <p role="alert">{error}</p>}

      {lookupResult && !lookupResult.found && (
        <p>Nessuna release trovata per i criteri inseriti.</p>
      )}

      {lookupResult?.found && lookupResult.release && (
        <ReleaseCard
          key={lookupResult.release.mbid ?? `${lookupResult.release.title ?? ""}-${lookupResult.release.artist ?? ""}`}
          release={lookupResult.release}
        />
      )}
          <EnvBOrbitalConsole />
    </main>
  );
}

export default App;

type EnvBConsoleTab = "users" | "scans" | "items" | "ai-search"; function EnvBOrbitalConsole() { const [tab, setTab] = useState<EnvBConsoleTab>("items"); const [userId, setUserId] = useState("crew-member-01"); const [displayName, setDisplayName] = useState("Davide & Giuseppe"); const [scanSource, setScanSource] = useState<"barcode" | "cover-ocr" | "manual">("cover-ocr"); const [rawQueryOrText, setRawQueryOrText] = useState("OK Computer - XLCD782"); const [itemTitle, setItemTitle] = useState("Kid A"); const [itemArtist, setItemArtist] = useState("Radiohead"); const [listType, setListType] = useState<"collection" | "wishlist">("collection"); let previewData: unknown = null; let consoleError = ""; try { if (tab === "users") { previewData = createUserProfileRef(userId, { displayName, preferredCurrency: "EUR" }); } else if (tab === "scans") { previewData = createScanRecordRef(userId, { sourceType: scanSource, rawQueryOrText }, "scan-preview-01"); } else if (tab === "items") { previewData = createCollectionItemRef(userId, { title: itemTitle, artist: itemArtist, listType, format: "Vinyl / CD" }, "item-preview-01"); } else { previewData = { ocrPlan: buildOcrStructuringPlan({ rawOcrText: rawQueryOrText, sourceScanId: "scan-preview-01" }), searchPlan: buildSearchRetrievalPlan({ query: `${itemArtist} ${itemTitle}`.trim() || rawQueryOrText, topK: 5 }) }; } } catch (err) { consoleError = err instanceof Error ? err.message : "Errore nella generazione del payload."; } return (<section className="envb-console" aria-label="Console Orbitale Ambiente B"><div className="envb-header"><div><h2>Console Orbitale // Ambiente B</h2><p className="envb-subtitle">Telemetria payload su <strong>{envBConfig.cosmos.accountName}</strong> ({envBConfig.region}) · Partition Key <code>/userId</code></p></div><span className="envb-badge">ENV-B · {envBConfig.region}</span></div><div className="envb-tabs" role="group" aria-label="Sezioni Ambiente B"><button type="button" className="envb-tab" aria-pressed={tab === "users"} onClick={() => setTab("users")}>users</button><button type="button" className="envb-tab" aria-pressed={tab === "scans"} onClick={() => setTab("scans")}>scans</button><button type="button" className="envb-tab" aria-pressed={tab === "items"} onClick={() => setTab("items")}>items</button><button type="button" className="envb-tab" aria-pressed={tab === "ai-search"} onClick={() => setTab("ai-search")}>OpenAI + Search</button></div><div className="envb-grid"><label>User ID (/userId)<input type="text" value={userId} onChange={(e) => setUserId(e.target.value)} placeholder="es. user-01" /></label>{tab === "users" && (<label>Display Name<input type="text" value={displayName} onChange={(e) => setDisplayName(e.target.value)} /></label>)}{(tab === "scans" || tab === "ai-search") && (<><label>Sorgente Scan<select value={scanSource} onChange={(e) => setScanSource(e.target.value as "barcode" | "cover-ocr" | "manual")}><option value="cover-ocr">cover-ocr</option><option value="barcode">barcode</option><option value="manual">manual</option></select></label><label>Testo / Query OCR<input type="text" value={rawQueryOrText} onChange={(e) => setRawQueryOrText(e.target.value)} /></label></>)}{(tab === "items" || tab === "ai-search") && (<><label>Titolo Release<input type="text" value={itemTitle} onChange={(e) => setItemTitle(e.target.value)} /></label><label>Artista Release<input type="text" value={itemArtist} onChange={(e) => setItemArtist(e.target.value)} /></label>{tab === "items" && (<label>Lista<select value={listType} onChange={(e) => setListType(e.target.value as "collection" | "wishlist")}><option value="collection">collection</option><option value="wishlist">wishlist</option></select></label>)}</>)}</div>{consoleError && <p role="alert">{consoleError}</p>}<pre>{JSON.stringify(previewData, null, 2)}</pre></section>); }