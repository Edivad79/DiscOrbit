export const appConfig = {
  apiBaseUrl: import.meta.env.VITE_API_BASE_URL ?? "https://apim-discorbit-a.azure-api.net/api",
  functionsKey: (import.meta.env.VITE_FUNCTIONS_KEY as string | undefined)?.trim() ?? "",
};
