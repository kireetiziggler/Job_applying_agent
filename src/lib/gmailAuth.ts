// Client-side Gmail OAuth helper strictly using minimum gmail.send scope.
// CRITICAL SECURITY RULE:
// - Access token is held ONLY in module-level JavaScript memory.
// - NEVER written to localStorage, sessionStorage, cookies, or Firestore.
// - Cleared immediately on disconnect or Firebase signOut.

import { GoogleAuthProvider, signInWithPopup } from 'firebase/auth';
import { auth } from './firebase.ts';

export const GMAIL_SEND_SCOPE = 'https://www.googleapis.com/auth/gmail.send';

interface InMemoryGmailSession {
  accessToken: string;
  gmailAddress: string;
  grantedAtMs: number;
  // Standard Google OAuth access tokens expire after ~3600s; treat 50 min as safe local freshness window
  expiresAtMs: number;
}

let activeGmailSession: InMemoryGmailSession | null = null;

export function getInMemoryGmailToken(): string | null {
  if (!activeGmailSession) return null;
  if (Date.now() >= activeGmailSession.expiresAtMs) {
    activeGmailSession = null;
    return null;
  }
  return activeGmailSession.accessToken;
}

export function getInMemoryGmailSession(): {
  connected: boolean;
  gmailAddress: string;
  expiresInMinutes: number;
} {
  if (!activeGmailSession || Date.now() >= activeGmailSession.expiresAtMs) {
    activeGmailSession = null;
    return { connected: false, gmailAddress: '', expiresInMinutes: 0 };
  }
  return {
    connected: true,
    gmailAddress: activeGmailSession.gmailAddress,
    expiresInMinutes: Math.max(1, Math.round((activeGmailSession.expiresAtMs - Date.now()) / 60_000)),
  };
}

export function clearInMemoryGmailSession(): void {
  activeGmailSession = null;
}

export async function connectGmailSendWithPopup(): Promise<{
  gmailAddress: string;
  scopeGranted: string;
  connectedAt: string;
}> {
  const provider = new GoogleAuthProvider();
  provider.addScope(GMAIL_SEND_SCOPE);
  const currentEmail = auth.currentUser?.email || '';
  provider.setCustomParameters({
    prompt: 'consent',
    ...(currentEmail ? { login_hint: currentEmail } : {}),
  });

  const result = await signInWithPopup(auth, provider);
  const credential = GoogleAuthProvider.credentialFromResult(result);
  const accessToken = credential?.accessToken;

  if (!accessToken) {
    throw new Error(
      'Google sign-in completed, but Gmail send permission was not granted. Please approve the "Send email on your behalf" permission and try again.'
    );
  }

  const gmailAddress = result.user?.email || currentEmail;
  const nowMs = Date.now();
  activeGmailSession = {
    accessToken,
    gmailAddress,
    grantedAtMs: nowMs,
    expiresAtMs: nowMs + 50 * 60 * 1000,
  };

  return {
    gmailAddress,
    scopeGranted: GMAIL_SEND_SCOPE,
    connectedAt: new Date(nowMs).toISOString(),
  };
}
