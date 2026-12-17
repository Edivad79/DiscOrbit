import {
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
