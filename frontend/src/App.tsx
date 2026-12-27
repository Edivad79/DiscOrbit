import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  createCollectionItemRef,
  createScanRecordRef,
  deleteEnvBItem,
  getEnvBApiBaseUrl,
  listEnvBItems,
  listEnvBScans,
  saveEnvBItem,
  saveEnvBScan,
  extractTranslateEnvB,
  type EnvBExtractionResult,
} from "./services/envBServices";
import {
  lookupRelease,
  LookupError,
  type LookupErrorKind,
  type LookupResponse,
} from "./services/lookupService";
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
  const [lastQuery, setLastQuery] = useState("");
  const [lookupResult, setLookupResult] = useState<LookupResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [slowNotice, setSlowNotice] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [errorKind, setErrorKind] = useState<LookupErrorKind | null>(null);

  const [activeTab, setActiveTab] = useState<"lookup" | "ocr" | "archive">("lookup");
  const [translateIt, setTranslateIt] = useState(false);
  const [translationData, setTranslationData] = useState<EnvBExtractionResult | null>(null);
  const [translationLoading, setTranslationLoading] = useState(false);
  const [translationError, setTranslationError] = useState<string | null>(null);
  const [ocrTextInput, setOcrTextInput] = useState("");

  const abortRef = useRef<AbortController | null>(null);

  const [envBUserId, setEnvBUserId] = useState("demo-user");
  const [envBItems, setEnvBItems] = useState<Array<Record<string, unknown>>>([]);
  const [envBScans, setEnvBScans] = useState<Array<Record<string, unknown>>>([]);
  const [envBStatus, setEnvBStatus] = useState<string | null>(null);
  const [envBError, setEnvBError] = useState<string | null>(null);
  const [envBBusy, setEnvBBusy] = useState(false);

    const runExtractTranslate = async (customText?: string) => {
    const candidate = (customText ?? ocrTextInput).trim();
    const fallbackFromLookup = lookupResult
      ? [
          (lookupResult as Record<string, unknown>).title,
          (lookupResult as Record<string, unknown>).artist,
          (lookupResult as Record<string, unknown>).year,
          (lookupResult as Record<string, unknown>).country,
        ]
          .filter(Boolean)
          .join(" - ")
      : "";
    const rawText = candidate || fallbackFromLookup;
    if (!rawText) {
      setTranslationError("Inserisci del testo o esegui prima una ricerca.");
      return;
    }
    setTranslationLoading(true);
    setTranslationError(null);
    try {
      const res = await extractTranslateEnvB({ rawText });
      const extraction = res.extraction ?? (res as unknown as EnvBExtractionResult);
      setTranslationData(extraction);
    } catch (err) {
      setTranslationError(err instanceof Error ? err.message : "Errore traduzione Ambiente B.");
    } finally {
      setTranslationLoading(false);
    }
  };
  const envBApiConfigured = Boolean(getEnvBApiBaseUrl());
  const activeUserId = envBUserId.trim();

  useEffect(() => {
    if (!loading) {
      setSlowNotice(false);
      return;
    }
    const timerId = window.setTimeout(() => {
      setSlowNotice(true);
    }, 2500);
    return () => window.clearTimeout(timerId);
  }, [loading]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const executeLookup = async (rawQuery: string) => {
    const trimmed = rawQuery.trim();
    if (!trimmed) {
      setErrorKind(null);
      setError("Inserisci un barcode o un titolo da cercare.");
      return;
    }

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setLastQuery(trimmed);
    setLoading(true);
    setSlowNotice(false);
    setError(null);
    setErrorKind(null);

    try {
      const isBarcode = /^[0-9 -]{6,}$/.test(trimmed);
      const data = await lookupRelease(
        isBarcode ? { barcode: trimmed } : { title: trimmed },
        { timeoutMs: 35000, signal: controller.signal },
      );
      setLookupResult(data);
      if (!data?.found && !data?.release) {
        setErrorKind("not_found");
        setError("Nessuna release trovata per i criteri inseriti.");
      }
    } catch (err) {
      if (err instanceof LookupError) {
        setErrorKind(err.kind);
        setError(err.message);
      } else {
        setErrorKind("network");
        setError(err instanceof Error ? err.message : "Errore durante il lookup.");
      }
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
      }
      setLoading(false);
    }
  };

  const handleLookup = async (e: FormEvent) => {
    e.preventDefault();
    await executeLookup(query);
  };

  const handleCancelLookup = () => {
    abortRef.current?.abort();
  };

  const handleRetryLookup = async () => {
    if (!lastQuery) return;
    setQuery(lastQuery);
    await executeLookup(lastQuery);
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
  const [coverFailed, setCoverFailed] = useState(false);
  useEffect(() => { setCoverFailed(false); }, [coverSrc]);
  const canRetry = Boolean(lastQuery) && errorKind !== "not_found";

  return (
    <main className="app">
      <header className="app-header">
        <h1>DiscOrbit</h1>
        <nav className="phase-slots" aria-label="Sezioni e predisposizioni">
          <button
            type="button"
            className={activeTab === "lookup" ? "active" : ""}
            onClick={() => setActiveTab("lookup")}
          >
            Lookup
          </button>
          <button
            type="button"
            className={activeTab === "ocr" ? "active" : ""}
            onClick={() => setActiveTab("ocr")}
          >
            OCR &amp; Traduzione IT
          </button>
          <button
            type="button"
            className={activeTab === "archive" ? "active" : ""}
            onClick={() => setActiveTab("archive")}
          >
            Archivio
          </button>
          <label className="toggle-it">
            <input
              type="checkbox"
              checked={translateIt}
              onChange={(e) => {
                const checked = e.target.checked;
                setTranslateIt(checked);
                if (checked) void runExtractTranslate();
              }}
            />
            Traduzione IT (anteprima)
          </label>
          <button
            type="button"
            disabled
            title="Integrazione Microsoft Entra ID prevista in Fase 6"
          >
            Accedi con Microsoft
          </button>
        </nav>
      </header>

      {activeTab === "lookup" && (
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
      )}

      {activeTab === "ocr" && (
        <section aria-label="Predisposizione OCR e Traduzione IT" className="slot-card">
          <h2>OCR &amp; Traduzione IT</h2>
          <textarea
            rows={4}
            value={ocrTextInput}
            onChange={(e) => setOcrTextInput(e.target.value)}
            placeholder="Incolla testo OCR, note di copertina o tracklist..."
          />
          <button
            type="button"
            disabled={translationLoading || !envBApiConfigured}
            onClick={() => void runExtractTranslate()}
          >
            {translationLoading ? "Elaborazione..." : "Traduci e riassumi"}
          </button>
          {translationError && (
            <p role="alert" className="error-text">{translationError}</p>
          )}
          {translationData?.summary_it && (
            <div className="translation-result">
              <h3>Riassunto IT</h3>
              <p>{translationData.summary_it}</p>
              {translationData.liner_notes_it && <p>{translationData.liner_notes_it}</p>}
            </div>
          )}
        </section>
      )}

      {loading && (
        <div className="status-card" role="status" data-slow={slowNotice ? "1" : "0"}>
          <p className="status">Ricerca in corso...</p>
          {slowNotice && (
            <p className="status-hint">
              Attesa prolungata: cold start o fonti esterne possono richiedere diversi secondi.
            </p>
          )}
          <button type="button" onClick={handleCancelLookup}>
            Annulla
          </button>
        </div>
      )}

      {error && (
        <div className="error-banner" role="alert" data-kind={errorKind ?? "unknown"}>
          <span>{error}</span>
          {canRetry && (
            <button type="button" onClick={handleRetryLookup} disabled={loading}>
              Riprova
            </button>
          )}
        </div>
      )}

      {activeTab === "lookup" && release && (
        <>
          <article className="release-card">
            <div className="cover-frame">{coverSrc && !coverFailed ? (<img src={coverSrc} alt={release.title ?? "Cover"} onError={() => setCoverFailed(true)} />) : (<div className="cover-placeholder">Nessuna copertina</div>)}</div>
            <h2>{release.title || "Titolo non disponibile"}</h2>
            <p>{release.artist || "Non disponibile"}</p>
            {release.year && <p>{release.year}</p>}
            {translateIt && (
              <p className="translation-note">
                Anteprima IT: metadati originali preservati ({release.country || "paese N/D"}).
              </p>
            )}
          </article>
        </>
      )}

      {(activeTab === "archive" || release) && (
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
              disabled={envBBusy || !envBApiConfigured || !activeUserId || !release}
              onClick={handleSaveEnvBItem}
            >
              Salva in collezione
            </button>
            <button
              type="button"
              disabled={envBBusy || !envBApiConfigured || !activeUserId || !release}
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

          {release && (
            <details className="json-details"><summary>Payload JSON (anteprima)</summary><pre>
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
            </pre></details>
          )}
        </section>
      )}
    </main>
  );
}

export default App;
