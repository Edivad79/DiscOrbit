import { getEntraBearerHeader, isEntraAuthenticated } from "../auth/entraAuth";
import { appConfig } from "../config/env";
﻿import {
  envBConfig,
  getEnvBContainerPartitionKey,
  type EnvBContainerName,
} from "./envBConfig";

export interface CosmosDocumentRef<T = Record<string, unknown>> {
  container: EnvBContainerName;
  partitionKeyPath: "/userId";
  userId: string;
  id?: string;
  payload: T;
}

export interface OcrMetadataRequest {
  rawOcrText: string;
  sourceScanId?: string;
  candidateEditions?: string[];
}

export interface SearchRetrievalRequest {
  query: string;
  topK?: number;
  requireCitations?: boolean;
}

export function buildCosmosDocumentRef<T extends Record<string, unknown>>(
  container: EnvBContainerName,
  userId: string,
  payload: T,
  id?: string,
): CosmosDocumentRef<T> {
  return {
    container,
    partitionKeyPath: getEnvBContainerPartitionKey(container),
    userId,
    id,
    payload,
  };
}

export function buildOcrStructuringPlan(request: OcrMetadataRequest) {
  return {
    authMode: envBConfig.authMode,
    accountName: envBConfig.openAi.accountName,
    deploymentName: envBConfig.openAi.deploymentName,
    capabilities: envBConfig.openAi.capabilities,
    input: {
      rawOcrText: request.rawOcrText.trim(),
      sourceScanId: request.sourceScanId,
      candidateEditions: request.candidateEditions ?? [],
    },
  };
}

export function buildSearchRetrievalPlan(request: SearchRetrievalRequest) {
  return {
    authMode: envBConfig.authMode,
    serviceName: envBConfig.search.serviceName,
    tier: envBConfig.search.tier,
    capabilities: envBConfig.search.capabilities,
    query: {
      text: request.query.trim(),
      topK: request.topK ?? 5,
      requireCitations: request.requireCitations ?? true,
    },
  };
}

export interface EnvBUserProfilePayload {
  displayName: string;
  email?: string;
  preferredCurrency?: string;
}

export interface EnvBScanRecordPayload {
  sourceType: "barcode" | "cover-ocr" | "manual";
  rawQueryOrText?: string;
  matchedReleaseMbid?: string;
  scannedAt?: string;
}

export interface EnvBCollectionItemPayload {
  releaseMbid?: string;
  title: string;
  artist: string;
  listType: "collection" | "wishlist";
  format?: string;
  year?: string;
  notes?: string;
}

function requireNonEmptyUserId(userId: string): string {
  const normalized = userId.trim();
  if (!normalized) {
    throw new Error("userId obbligatorio per il partition key /userId in Environment B.");
  }
  return normalized;
}

export function createUserProfileRef(userId: string, payload: EnvBUserProfilePayload) {
  const uid = requireNonEmptyUserId(userId);
  return buildCosmosDocumentRef(
    "users",
    uid,
    {
      userId: uid,
      displayName: payload.displayName.trim(),
      email: payload.email?.trim() || undefined,
      preferredCurrency: payload.preferredCurrency?.trim() || "EUR",
    },
    `user-${uid}`,
  );
}

export function createScanRecordRef(
  userId: string,
  payload: EnvBScanRecordPayload,
  scanId?: string,
) {
  const uid = requireNonEmptyUserId(userId);
  return buildCosmosDocumentRef(
    "scans",
    uid,
    {
      userId: uid,
      sourceType: payload.sourceType,
      rawQueryOrText: payload.rawQueryOrText?.trim() || undefined,
      matchedReleaseMbid: payload.matchedReleaseMbid?.trim() || undefined,
      scannedAt: payload.scannedAt ?? new Date().toISOString(),
    },
    scanId,
  );
}

export function createCollectionItemRef(
  userId: string,
  payload: EnvBCollectionItemPayload,
  itemId?: string,
) {
  const uid = requireNonEmptyUserId(userId);
  if (!payload.title.trim() || !payload.artist.trim()) {
    throw new Error("Titolo e artista sono obbligatori per un elemento in items.");
  }
  return buildCosmosDocumentRef(
    "items",
    uid,
    {
      userId: uid,
      releaseMbid: payload.releaseMbid?.trim() || undefined,
      title: payload.title.trim(),
      artist: payload.artist.trim(),
      listType: payload.listType,
      format: payload.format?.trim() || undefined,
      year: payload.year?.trim() || undefined,
      notes: payload.notes?.trim() || undefined,
    },
    itemId,
  );
}

export function getEnvBApiBaseUrl(): string {
  const raw = (import.meta.env.VITE_ENV_B_API_BASE_URL as string | undefined) ?? "";
  return raw.trim().replace(/\/+$/, "");
}

async function envBRequest<T>(path: string, init?: RequestInit): Promise<T> {
  const baseUrl = getEnvBApiBaseUrl();
  if (!baseUrl) {
    throw new Error("VITE_ENV_B_API_BASE_URL non configurato.");
  }
  if (!isEntraAuthenticated()) {
    throw new Error("AUTH_REQUIRED: Accedi con Microsoft UNISA per usare la raccolta cloud.");
  }
  const res = await fetch(`${baseUrl}${path}`, {
    headers: {
      "Content-Type": "application/json",
      ...getEntraBearerHeader(),
      ...(appConfig.functionsKey ? { "x-functions-key": appConfig.functionsKey } : {}),
      ...(init?.headers ?? {}),
    },
    ...init,
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`Environment B HTTP ${res.status}${text ? `: ${text}` : ""}`);
  }
  if (res.status === 204) {
    return undefined as T;
  }
  return (await res.json()) as T;
}

export function listEnvBItems(userId: string) {
  const uid = encodeURIComponent(requireNonEmptyUserId(userId));
  return envBRequest<unknown[]>(`/env-b/items?userId=${uid}`);
}

export function saveEnvBItem(ref: CosmosDocumentRef<EnvBCollectionItemPayload>) {
  requireNonEmptyUserId(ref.userId);
  return envBRequest<unknown>(`/env-b/items`, {
    method: "POST",
    body: JSON.stringify({ id: ref.id, ...ref.payload }),
  });
}

export function deleteEnvBItem(userId: string, id: string) {
  const uid = encodeURIComponent(requireNonEmptyUserId(userId));
  const itemId = encodeURIComponent(id.trim());
  return envBRequest<void>(`/env-b/items/${itemId}?userId=${uid}`, {
    method: "DELETE",
  });
}

export function listEnvBScans(userId: string) {
  const uid = encodeURIComponent(requireNonEmptyUserId(userId));
  return envBRequest<unknown[]>(`/env-b/scans?userId=${uid}`);
}

export function saveEnvBScan(ref: CosmosDocumentRef<EnvBScanRecordPayload>) {
  requireNonEmptyUserId(ref.userId);
  return envBRequest<unknown>(`/env-b/scans`, {
    method: "POST",
    body: JSON.stringify({ id: ref.id, ...ref.payload }),
  });
}

export function deleteEnvBScan(userId: string, id: string) {
  const uid = encodeURIComponent(requireNonEmptyUserId(userId));
  const scanId = encodeURIComponent(id.trim());
  return envBRequest<void>(`/env-b/scans/${scanId}?userId=${uid}`, {
    method: "DELETE",
  });
}

export function getEnvBUser(userId: string) {
  const uid = encodeURIComponent(requireNonEmptyUserId(userId));
  return envBRequest<unknown>(`/env-b/users/${uid}`);
}

export function upsertEnvBUser(ref: CosmosDocumentRef<EnvBUserProfilePayload>) {
  const uid = encodeURIComponent(requireNonEmptyUserId(ref.userId));
  return envBRequest<unknown>(`/env-b/users/${uid}`, {
    method: "PUT",
    body: JSON.stringify({ id: ref.id, ...ref.payload }),
  });
}
export interface EnvBExtractionResult {
  artist?: string | null;
  title?: string | null;
  year?: string | number | null;
  format?: string | null;
  edition?: string | null;
  tracklist?: string[];
  liner_notes_it?: string;
  summary_it?: string;
}

export interface EnvBAlbumTranslationFields {
  artist?: string;
  title?: string;
  tracks?: string[];
}

export interface EnvBTrackTranslationDetail {
  original: string;
  translated: string;
  already_italian?: boolean;
}

export interface EnvBExtractTranslateResponse {
  mode?: "translate" | "summary";
  already_italian?: boolean;
  message?: string;
  original?: EnvBAlbumTranslationFields;
  translated?: EnvBAlbumTranslationFields;
  tracks_detail?: EnvBTrackTranslationDetail[];
  summary_it?: string;
  extraction?: EnvBExtractionResult;
}

export function extractTranslateEnvB(input: {
  mode?: "translate" | "summary";
  rawText?: string;
  ocrText?: string;
  artist?: string;
  title?: string;
}) {
  const rawText = input.rawText?.trim();
  const ocrText = input.ocrText?.trim();
  const artist = input.artist?.trim();
  const title = input.title?.trim();
  if (!rawText && !ocrText && !artist && !title) {
    throw new Error("rawText o ocrText obbligatorio.");
  }
  return envBRequest<EnvBExtractTranslateResponse>(`/extract-translate`, {
    method: "POST",
    body: JSON.stringify({
      mode: input.mode ?? "translate",
      ...(rawText ? { rawText } : {}),
      ...(ocrText ? { ocrText } : {}),
      ...(artist ? { artist } : {}),
      ...(title ? { title } : {}),
    }),
  });
}
