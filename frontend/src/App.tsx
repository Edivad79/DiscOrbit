import { useState, type FormEvent } from "react";
import {
  createCollectionItemRef,
  createScanRecordRef,
  deleteEnvBItem,
  getEnvBApiBaseUrl,
  listEnvBItems,
  listEnvBScans,
  saveEnvBItem,
  saveEnvBScan,
} from "./services/envBServices";
import { lookupRelease, type LookupResponse } from "./services/lookupService";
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
    trimmed.startsWith("data:image/")
  ) {
    return trimmed;
  }
  return `data:image/jpeg;base64,${trimmed}`;
}

function App() {
  const [query, setQuery] = useState("");
  const [lookupResult, setLookupResult] = useState<LookupResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [envBUserId, setEnvBUserId] = useState("demo-user");
  const [envBItems, setEnvBItems] = useState<Array<Record<string, unknown>>>([]);
  const [envBScans, setEnvBScans] = useState<Array<Record<string, unknown>>>([]);
  const [envBStatus, setEnvBStatus] = useState<string | null>(null);
  const [envBError, setEnvBError] = useState<string | null>(null);
  const [envBBusy, setEnvBBusy] = useState(false);

  const envBApiConfigured = Boolean(getEnvBApiBaseUrl());
  const activeUserId = envBUserId.trim();

  const handleLookup = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = query.trim();
    if (!trimmed) {
      setError("Inserisci un barcode o un titolo da cercare.");
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const isBarcode = /^[0-9 -]{6,}$/.test(trimmed); const data = await lookupRelease(isBarcode ? { barcode: trimmed } : { title: trimmed });
      setLookupResult(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Errore durante il lookup.");
    } finally {
      setLoading(false);
    }
  };

  const handleRefreshEnvB = async () => {
    if (!activeUserId) {
      setEnvBError("Inserisci un userId obbligatorio.");
      return;
    }
    setEnvBBusy(true);
    setEnvBError(null);
    try {
      const [itemsRes, scansRes] = await Promise.all([
        listEnvBItems(activeUserId),
        listEnvBScans(activeUserId),
      ]);
      setEnvBItems((itemsRes as Array<Record<string, unknown>>) ?? []);
      setEnvBScans((scansRes as Array<Record<string, unknown>>) ?? []);
      setEnvBStatus(
        `Caricati ${itemsRes.length} item e ${scansRes.length} scan per ${activeUserId}.`,
      );
    } catch (err) {
      setEnvBError(err instanceof Error ? err.message : "Errore caricamento Ambiente B.");
    } finally {
      setEnvBBusy(false);
    }
  };

  const handleSaveEnvBItem = async () => {
    const release = lookupResult?.release;
    if (!release || !activeUserId) {
      setEnvBError("Serve un risultato di lookup e un userId valido.");
      return;
    }
    setEnvBBusy(true);
    setEnvBError(null);
    try {
      const ref = createCollectionItemRef(activeUserId, {
        releaseMbid: release.mbid ?? undefined,
        title: release.title || "Titolo non disponibile",
        artist: release.artist || "Non disponibile",
        listType: "collection",
        year: release.year ? String(release.year) : undefined,
      });
      await saveEnvBItem(ref);
      setEnvBStatus(`Salvato in items per ${activeUserId}.`);
      await handleRefreshEnvB();
    } catch (err) {
      setEnvBError(err instanceof Error ? err.message : "Errore salvataggio item.");
    } finally {
      setEnvBBusy(false);
    }
  };

  const handleSaveEnvBScan = async () => {
    const release = lookupResult?.release;
    if (!release || !activeUserId) {
      setEnvBError("Serve un risultato di lookup e un userId valido.");
      return;
    }
    setEnvBBusy(true);
    setEnvBError(null);
    try {
      const ref = createScanRecordRef(activeUserId, {
        sourceType: release.barcode ? "barcode" : "manual",
        rawQueryOrText: release.barcode || release.title || undefined,
        matchedReleaseMbid: release.mbid ?? undefined,
      });
      await saveEnvBScan(ref);
      setEnvBStatus(`Registrata scansione per ${activeUserId}.`);
      await handleRefreshEnvB();
    } catch (err) {
      setEnvBError(err instanceof Error ? err.message : "Errore salvataggio scan.");
    } finally {
      setEnvBBusy(false);
    }
  };

  const handleDeleteEnvBItem = async (id: string) => {
    if (!activeUserId || !id) return;
    setEnvBBusy(true);
    setEnvBError(null);
    try {
      await deleteEnvBItem(activeUserId, id);
      setEnvBStatus(`Eliminato item ${id}.`);
      await handleRefreshEnvB();
    } catch (err) {
      setEnvBError(err instanceof Error ? err.message : "Errore eliminazione item.");
    } finally {
      setEnvBBusy(false);
    }
  };

  const release = lookupResult?.release;
  const coverSrc = resolveCoverSrc(release?.cover_blob);

  return (
    <main className="app">
      <h1>DiscOrbit</h1>

      <form onSubmit={handleLookup} className="lookup-form">
        <input
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Barcode o titolo release..."
        />
        <button type="submit" disabled={loading}>
          {loading ? "Ricerca..." : "Cerca"}
        </button>
      </form>

      {error && <p role="alert">{error}</p>}

      {release && (
        <>
          <article className="release-card">
            {coverSrc && <img src={coverSrc} alt={release.title ?? "Cover"} />}
            <h2>{release.title || "Titolo non disponibile"}</h2>
            <p>{release.artist || "Non disponibile"}</p>
            {release.year && <p>{release.year}</p>}
          </article>

          <section aria-label="Anteprima Ambiente B" className="env-b-preview">
            <h3>Ambiente B (/userId)</h3>

            <label>
              userId (partition key)
              <input
                type="text"
                value={envBUserId}
                onChange={(e) => setEnvBUserId(e.target.value)}
                placeholder="es. user-123"
              />
            </label>

            {!envBApiConfigured && (
              <p role="status">
                VITE_ENV_B_API_BASE_URL non configurato: le chiamate live sono disabilitate.
              </p>
            )}

            <div className="env-b-actions">
              <button
                type="button"
                disabled={envBBusy || !envBApiConfigured || !activeUserId}
                onClick={handleSaveEnvBItem}
              >
                Salva in collezione
              </button>
              <button
                type="button"
                disabled={envBBusy || !envBApiConfigured || !activeUserId}
                onClick={handleSaveEnvBScan}
              >
                Registra scansione
              </button>
              <button
                type="button"
                disabled={envBBusy || !envBApiConfigured || !activeUserId}
                onClick={handleRefreshEnvB}
              >
                Carica elenco
              </button>
            </div>

            {envBStatus && <p role="status">{envBStatus}</p>}
            {envBError && <p role="alert">{envBError}</p>}

            <ul>
              {envBItems.map((entry, idx) => {
                const id = String(entry.id ?? idx);
                return (
                  <li key={id}>
                    <span>{String(entry.title ?? id)}</span>
                    {typeof entry.id === "string" && (
                      <button
                        type="button"
                        disabled={envBBusy}
                        onClick={() => handleDeleteEnvBItem(entry.id as string)}
                      >
                        Elimina
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>

            <pre>
              {JSON.stringify(
                {
                  scan: createScanRecordRef(activeUserId || "demo-user", {
                    sourceType: release.barcode ? "barcode" : "manual",
                    rawQueryOrText: release.barcode || release.title || undefined,
                    matchedReleaseMbid: release.mbid ?? undefined,
                  }),
                  item: createCollectionItemRef(activeUserId || "demo-user", {
                    releaseMbid: release.mbid ?? undefined,
                    title: release.title || "Titolo non disponibile",
                    artist: release.artist || "Non disponibile",
                    listType: "collection",
                    year: release.year ? String(release.year) : undefined,
                  }),
                  scansCount: envBScans.length,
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


