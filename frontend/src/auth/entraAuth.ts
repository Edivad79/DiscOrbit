export interface EntraSession {
  accessToken: string;
  userId: string;
  email?: string;
  displayName?: string;
}

let currentSession: EntraSession | null = null;

export function getEntraSession(): EntraSession | null {
  return currentSession;
}

export function setEntraSession(session: EntraSession | null): void {
  currentSession = session;
}

export function isEntraAuthenticated(): boolean {
  return Boolean(currentSession?.accessToken && currentSession?.userId);
}

export function getEntraBearerHeader(): Record<string, string> {
  if (!currentSession?.accessToken) return {};
  return { Authorization: `Bearer ${currentSession.accessToken}` };
}
