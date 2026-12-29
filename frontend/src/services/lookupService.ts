import { appConfig } from "../config/env";

export interface LookupParams {
  barcode?: string;
  title?: string;
  artist?: string;
}

export interface TrackItem {
  position?: string | number;
  title?: string;
  duration?: string;
}

export interface ReleaseData {
  id?: string;
  mbid?: string;
  release_group_id?: string;
  title?: string;
  artist?: string;
  date?: string;
  year?: string | number;
  country?: string;
  barcode?: string;
  labels?: string[];
  catalog_numbers?: string[];
  formats?: string[];
  tracklist?: TrackItem[];
  tracks?: Array<TrackItem | string>;
  coverUrl?: string | null;
  cover_url?: string | null;
  cover_blob?: string | null;
}

export interface LookupResponse {
  found?: boolean;
  match_mode?: string;
  message?: string | null;
  error?: string | null;
  suggestion_message?: string | null;
  suggested_artist?: string | null;
  release?: ReleaseData | null;
  versions?: ReleaseData[];
  candidates?: ReleaseData[];
  releases?: ReleaseData[];
}

export type LookupErrorKind = "not_found" | "rate_limit" | "server" | "timeout" | "network" | "http";

export class LookupError extends Error {
  readonly kind: LookupErrorKind;
  readonly status?: number;
  readonly payload?: LookupResponse;

  constructor(kind: LookupErrorKind, message: string, status?: number, payload?: LookupResponse) {
    super(message);
    this.name = "LookupError";
    this.kind = kind;
    this.status = status;
    this.payload = payload;
  }
}

export interface LookupOptions {
  timeoutMs?: number;
  signal?: AbortSignal;
}

export async function lookupRelease(
  params: LookupParams,
  options: LookupOptions = {}
): Promise<LookupResponse> {
  const url = new URL(`${appConfig.apiBaseUrl.replace(/\/+$/, "")}/lookup`);

  if (params.barcode?.trim()) {
    url.searchParams.set("barcode", params.barcode.trim());
  }
  if (params.title?.trim()) {
    url.searchParams.set("title", params.title.trim());
  }
  if (params.artist?.trim()) {
    url.searchParams.set("artist", params.artist.trim());
  }

  const timeoutMs = options.timeoutMs ?? 35000;
  const controller = new AbortController();
  let timedOut = false;

  const timeoutId = window.setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  const onExternalAbort = () => controller.abort();
  options.signal?.addEventListener("abort", onExternalAbort, { once: true });

  try {
    const response = await fetch(url.toString(), {
      method: "GET",
      headers: {
        Accept: "application/json",
        ...(appConfig.functionsKey ? { "x-functions-key": appConfig.functionsKey } : {}),
      },
      signal: controller.signal,
    });

    let parsedBody: LookupResponse | undefined;
    try {
      parsedBody = (await response.json()) as LookupResponse;
    } catch {
      parsedBody = undefined;
    }

    if (!response.ok) {
      const serverMsg = parsedBody?.error || parsedBody?.message;
      if (response.status === 404) {
        throw new LookupError(
          "not_found",
          serverMsg || "Nessuna release trovata per i criteri inseriti.",
          404,
          parsedBody
        );
      }
      if (response.status === 429) {
        throw new LookupError(
          "rate_limit",
          serverMsg || "Troppe richieste in questo momento. Riprova tra qualche secondo.",
          429,
          parsedBody
        );
      }
      if (response.status === 503) {
        throw new LookupError(
          "server",
          serverMsg || "Ricerca temporaneamente lenta o non disponibile. Riprova tra poco.",
          503,
          parsedBody
        );
      }
      if (response.status >= 500) {
        throw new LookupError(
          "server",
          serverMsg || `Il servizio di ricerca ha risposto con errore (${response.status}). Riprova tra poco.`,
          response.status,
          parsedBody
        );
      }
      throw new LookupError(
        "http",
        serverMsg || `Richiesta non riuscita (HTTP ${response.status}).`,
        response.status,
        parsedBody
      );
    }

    return parsedBody ?? {};
  } catch (err) {
    if (err instanceof LookupError) {
      throw err;
    }
    if (timedOut) {
      throw new LookupError(
        "timeout",
        `La ricerca ha superato il limite di ${Math.round(timeoutMs / 1000)}s. Riprova o riduci i filtri.`
      );
    }
    if (err instanceof DOMException && err.name === "AbortError") {
      throw new LookupError("network", "Ricerca annullata.");
    }
    throw new LookupError("network", "Errore di rete durante la ricerca. Controlla la connessione e riprova.");
  } finally {
    window.clearTimeout(timeoutId);
    options.signal?.removeEventListener("abort", onExternalAbort);
  }
}
