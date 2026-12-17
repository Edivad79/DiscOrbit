export type EnvBContainerName = "items" | "scans" | "users";

export interface EnvBContainerSpec {
  readonly name: EnvBContainerName;
  readonly partitionKey: "/userId";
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
    ] as const satisfies readonly EnvBContainerSpec[],
  },
  openAi: {
    accountName: "oai-discorbit-b",
    deploymentName: "gpt-4-1-mini",
    capabilities: ["structured-extraction", "edition-comparison"] as const,
  },
  search: {
    serviceName: "srch-discorbit-b",
    tier: "free",
    capabilities: ["rag", "source-citations"] as const,
  },
} as const;

export function getEnvBContainerSpec(name: EnvBContainerName): EnvBContainerSpec {
  const spec = envBConfig.cosmos.containers.find((container) => container.name === name);
  if (!spec) {
    throw new Error(`Container sconosciuto per Environment B: ${name}`);
  }
  return spec;
}

export function getEnvBContainerPartitionKey(name: EnvBContainerName): "/userId" {
  return getEnvBContainerSpec(name).partitionKey;
}

export function getEnvBContainerNames(): readonly EnvBContainerName[] {
  return envBConfig.cosmos.containers.map((container) => container.name);
}
