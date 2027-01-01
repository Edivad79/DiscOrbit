import {
  PublicClientApplication,
  type AccountInfo,
  type Configuration,
} from "@azure/msal-browser";
import { setEntraSession, type EntraSession } from "./entraAuth";

let msalInstance: PublicClientApplication | null = null;

export function getMsalClient(
  clientId: string,
  authority = "https://login.microsoftonline.com/organizations",
): PublicClientApplication {
  if (!clientId) throw new Error("VITE_ENTRA_CLIENT_ID mancante.");
  if (!msalInstance) {
    const config: Configuration = {
      auth: { clientId, authority, redirectUri: window.location.origin },
      cache: { cacheLocation: "sessionStorage" },
    };
    msalInstance = new PublicClientApplication(config);
  }
  return msalInstance;
}

function toSession(account: AccountInfo, accessToken: string): EntraSession {
  const claims = (account.idTokenClaims ?? {}) as Record<string, unknown>;
  const userId = String(claims["oid"] ?? claims["sub"] ?? account.localAccountId);
  return {
    accessToken,
    userId,
    email: account.username,
    displayName: account.name ?? account.username,
  };
}

export async function loginMicrosoftUnisa(
  clientId: string,
  authority: string,
  scopes: string[],
): Promise<EntraSession> {
  const pca = getMsalClient(clientId, authority);
  await pca.initialize();
  const loginRes = await pca.loginPopup({ scopes });
  const account = loginRes.account;
  const tokenRes = await pca.acquireTokenSilent({ scopes, account });
  const session = toSession(account, tokenRes.accessToken);
  setEntraSession(session);
  return session;
}

export async function logoutMicrosoftUnisa(
  clientId: string,
  authority: string,
): Promise<void> {
  const pca = getMsalClient(clientId, authority);
  await pca.initialize();
  const account = pca.getAllAccounts()[0];
  setEntraSession(null);
  if (account) await pca.logoutPopup({ account });
}
