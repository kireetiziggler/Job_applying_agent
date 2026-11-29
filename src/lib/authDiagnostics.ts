export interface AuthErrorDiagnosis {
  code: string;
  title: string;
  message: string;
  isUnauthorizedDomain: boolean;
  suggestRedirectFallback: boolean;
  currentHostname: string;
  firebaseConsoleUrl: string;
}

function extractFirebaseAuthCode(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === 'string' && code.trim()) {
      return code.trim();
    }
  }
  const raw = error instanceof Error ? error.message : String(error || '');
  const match = raw.match(/\((auth\/[a-z0-9-]+)\)/i);
  if (match) {
    return match[1].toLowerCase();
  }
  return 'auth/unknown';
}

export function formatFirebaseAuthError(
  error: unknown,
  hostname?: string,
  projectId = 'gen-lang-client-0223909419'
): AuthErrorDiagnosis {
  const code = extractFirebaseAuthCode(error);
  const currentHostname =
    hostname ?? (typeof window !== 'undefined' ? window.location.hostname : 'localhost');
  const firebaseConsoleUrl = `https://console.firebase.google.com/project/${projectId}/authentication/settings`;

  switch (code) {
    case 'auth/unauthorized-domain':
      return {
        code,
        title: 'This domain is not yet authorized in Firebase Authentication',
        message: `Google Sign-In blocked "${currentHostname}" because it is not listed under Firebase Authorized Domains. Add this domain in Firebase Console (Authentication → Settings → Authorized domains) and reload.`,
        isUnauthorizedDomain: true,
        suggestRedirectFallback: false,
        currentHostname,
        firebaseConsoleUrl,
      };
    case 'auth/popup-blocked':
      return {
        code,
        title: 'Sign-in popup was blocked by your browser',
        message:
          'Allow popups for this site or use the Redirect Sign-In option below to continue with your Google account.',
        isUnauthorizedDomain: false,
        suggestRedirectFallback: true,
        currentHostname,
        firebaseConsoleUrl,
      };
    case 'auth/operation-not-supported-in-this-environment':
      return {
        code,
        title: 'Popup sign-in is not supported in this browser context',
        message:
          'Third-party cookies or popup windows are restricted here. Use Redirect Sign-In below instead.',
        isUnauthorizedDomain: false,
        suggestRedirectFallback: true,
        currentHostname,
        firebaseConsoleUrl,
      };
    case 'auth/popup-closed-by-user':
    case 'auth/cancelled-popup-request':
      return {
        code,
        title: 'Sign-in window closed before completing',
        message:
          'The Google sign-in window was closed early. Click Sign in with Google again, or use Redirect Sign-In if your browser closes popups automatically.',
        isUnauthorizedDomain: false,
        suggestRedirectFallback: true,
        currentHostname,
        firebaseConsoleUrl,
      };
    case 'auth/network-request-failed':
      return {
        code,
        title: 'Network error while contacting Google Authentication',
        message:
          'Check your internet connection or disable strict privacy extensions/ad-blockers blocking identitytoolkit.googleapis.com, then try again.',
        isUnauthorizedDomain: false,
        suggestRedirectFallback: false,
        currentHostname,
        firebaseConsoleUrl,
      };
    case 'auth/email-not-verified':
      return {
        code,
        title: 'Verified Google email required',
        message:
          'Your Google account email must be verified to access your private ApplyPilot AI workspace.',
        isUnauthorizedDomain: false,
        suggestRedirectFallback: false,
        currentHostname,
        firebaseConsoleUrl,
      };
    default: {
      const raw = error instanceof Error ? error.message : String(error || 'Google Sign-In failed.');
      return {
        code,
        title: 'Google Sign-In failed',
        message: raw.replace(/^Firebase:\s*/i, '').trim() || 'Could not complete Google Sign-In.',
        isUnauthorizedDomain: false,
        suggestRedirectFallback: false,
        currentHostname,
        firebaseConsoleUrl,
      };
    }
  }
}
