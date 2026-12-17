export const envBConfig = {
  resourceGroup: "rg-discorbit-b",
  region: "italynorth",
  cosmos: {
    accountName: "cosmos-discorbit-b",
    databaseName: "discorbit",
    containers: [
      { name: "items", partitionKey: "/userId" },
      { name: "scans", partitionKey: "/userId" },
      { name: "users", partitionKey: "/userId" },
    ],
  },
  openAi: {
    accountName: "oai-discorbit-b",
    deploymentName: "gpt-4-1-mini",
  },
  search: {
    serviceName: "srch-discorbit-b",
    tier: "free",
  },
} as const;
