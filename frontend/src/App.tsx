import { useState, type FormEvent } from "react";
import { createCollectionItemRef, createScanRecordRef } from "./services/envBServices";
import { lookupRelease, type LookupResponse, type ReleaseData } from "./services/lookupService";
import "./App.css";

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
    setError("Inserisci almeno uno dei 3 campi (barcode, titolo o artista) per effettuare la ricerca.");
    return;
  }

  setLoading(true);

  try {
    const data = await lookupRelease({ barcode, title, artist });
    setLookupResult(data);
  } catch (err) {
    if (err instanceof Error && err.message.includes("400")) {
      setError("Richiesta non valida (400): inserisci un barcode oppure titolo e/o artista.");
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
        <>
          <ReleaseCard
            key={lookupResult.release.mbid ?? `${lookupResult.release.title ?? ""}-${lookupResult.release.artist ?? ""}`}
            release={lookupResult.release}
          />
          <section aria-label="Anteprima Ambiente B" className="env-b-preview">
            <h3>Anteprima salvataggio Ambiente B (/userId)</h3>
            <pre>
              {JSON.stringify(
                {
                  scan: createScanRecordRef("demo-user", {
                    sourceType: lookupResult.release.barcode ? "barcode" : "manual",
                    rawQueryOrText: lookupResult.release.barcode || lookupResult.release.title || undefined,
                    matchedReleaseMbid: lookupResult.release.mbid ?? undefined,
                  }),
                  item: createCollectionItemRef("demo-user", {
                    releaseMbid: lookupResult.release.mbid ?? undefined,
                    title: lookupResult.release.title || "Titolo non disponibile",
                    artist: lookupResult.release.artist || "Non disponibile",
                    listType: "collection",
                    year: lookupResult.release.year ? String(lookupResult.release.year) : undefined,
                  }),
                },
                null,
                2,
              )}
            </pre>
          </section>
        </>
      )}
    </main>
  );
}

export default App;

