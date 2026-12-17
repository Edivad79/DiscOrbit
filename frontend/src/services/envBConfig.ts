export type EnvBContainerName = "items" | "scans" | "users";

export interface EnvBContainerDefinition {
  name: EnvBContainerName;
  partitionKey: "/userId";
}

export const envBConfig = {
  resourceGroup: "rg-discorbit-b",
  region: "italynorth",
  authMode: "DefaultAzureCredential",
  cosmos: {
    accountName: "cosmos-discorbit-b",
    databaseName: "discorbit",
    containers: [
      { name: "items", partitionKey: "/userId" },
      { name: "scans", partitionKey: "/userId" },
      { name: "users", partitionKey: "/userId" },
    ] satisfies readonly EnvBContainerDefinition[],
  },
  openAi: {
    accountName: "oai-discorbit-b",
    deploymentName: "gpt-4-1-mini",
    capabilities: ["ocr-metadata-structuring", "edition-comparison"] as const,
  },
  search: {
    serviceName: "srch-discorbit-b",
    tier: "free",
    capabilities: ["source-cited-retrieval"] as const,
  },
} as const;

export function getEnvBContainerPartitionKey(containerName: EnvBContainerName): "/userId" {
  const found = envBConfig.cosmos.containers.find((c) => c.name === containerName);
  return found ? found.partitionKey : "/userId";
}
