import firebaseConfig from '../firebase-applet-config.json';

export interface VerifiedFirebaseUser {
  uid: string;
  email: string;
  name: string;
  emailVerified: boolean;
}

interface GoogleJwk extends JsonWebKey {
  kid?: string;
  alg?: string;
  use?: string;
}

const FIREBASE_JWKS_URL =
  'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';

let cachedJwks: { keys: GoogleJwk[]; expiresAtMs: number } | null = null;

function base64UrlToUint8Array(input: string): Uint8Array {
  const padded = input.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (input.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function decodeJwtJson<T>(segment: string): T {
  const bytes = base64UrlToUint8Array(segment);
  const text = new TextDecoder().decode(bytes);
  return JSON.parse(text) as T;
}

async function fetchFirebaseJwks(forceRefresh = false): Promise<GoogleJwk[]> {
  const now = Date.now();
  if (!forceRefresh && cachedJwks && cachedJwks.expiresAtMs > now) {
    return cachedJwks.keys;
  }

  const resp = await fetch(FIREBASE_JWKS_URL, {
    headers: { Accept: 'application/json' },
  });
  if (!resp.ok) {
    throw new Error(`Failed to fetch Firebase public keys (HTTP ${resp.status}).`);
  }

  const cacheControl = resp.headers.get('cache-control') || '';
  const maxAgeMatch = cacheControl.match(/max-age=(\d+)/i);
  const ttlSec = maxAgeMatch ? Math.max(60, Math.min(86400, Number(maxAgeMatch[1]))) : 3600;

  const data = (await resp.json()) as { keys?: GoogleJwk[] };
  const keys = Array.isArray(data.keys) ? data.keys : [];
  if (keys.length === 0) {
    throw new Error('Firebase JWKS endpoint returned no public signing keys.');
  }

  cachedJwks = {
    keys,
    expiresAtMs: now + ttlSec * 1000,
  };
  return keys;
}

function isEmailAllowedByInviteList(email: string, allowedEmailsCsv?: string): boolean {
  const raw = (allowedEmailsCsv || '').trim();
  if (!raw) return true;
  const allowed = raw
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
  if (allowed.length === 0) return true;
  return allowed.includes(email.toLowerCase());
}

/**
 * Cryptographically verifies a Firebase Auth ID Token (RS256 JWT) using the
 * Web Crypto API and Google's published Firebase JWKS — zero firebase-admin dependency,
 * fully compatible with Cloudflare Workers and Edge runtimes.
 */
export async function verifyFirebaseIdTokenWebCrypto(
  idToken: string,
  options?: { projectId?: string; allowedUserEmails?: string }
): Promise<VerifiedFirebaseUser> {
  if (!idToken || idToken.length > 8192) {
    throw new Error('Invalid authentication token format.');
  }

  const segments = idToken.split('.');
  if (segments.length !== 3) {
    throw new Error('Malformed Firebase ID token.');
  }

  const [headerSeg, payloadSeg, sigSeg] = segments;
  const header = decodeJwtJson<{ alg?: string; kid?: string }>(headerSeg);
  if (header.alg !== 'RS256' || !header.kid) {
    throw new Error('Unsupported JWT algorithm or missing key ID.');
  }

  const payload = decodeJwtJson<{
    aud?: string;
    iss?: string;
    sub?: string;
    exp?: number;
    iat?: number;
    email?: string;
    email_verified?: boolean;
    name?: string;
  }>(payloadSeg);

  const projectId = (options?.projectId || firebaseConfig.projectId || '').trim();
  if (!projectId) {
    throw new Error('Firebase project ID is not configured.');
  }

  const expectedIssuer = `https://securetoken.google.com/${projectId}`;
  const nowSec = Math.floor(Date.now() / 1000);

  if (payload.aud !== projectId) {
    throw new Error('Firebase token audience mismatch.');
  }
  if (payload.iss !== expectedIssuer) {
    throw new Error('Firebase token issuer mismatch.');
  }
  if (!payload.sub || typeof payload.sub !== 'string' || payload.sub.length > 128) {
    throw new Error('Firebase token missing subject claim.');
  }
  if (typeof payload.exp !== 'number' || payload.exp <= nowSec) {
    throw new Error('Firebase ID token has expired. Please sign in again.');
  }
  if (typeof payload.iat !== 'number' || payload.iat > nowSec + 300) {
    throw new Error('Firebase ID token issued-at timestamp is invalid.');
  }

  // Locate JWK by kid (refreshing cache once on miss in case Google rotated keys)
  let keys = await fetchFirebaseJwks(false);
  let jwk = keys.find((k) => k.kid === header.kid);
  if (!jwk) {
    keys = await fetchFirebaseJwks(true);
    jwk = keys.find((k) => k.kid === header.kid);
  }
  if (!jwk) {
    throw new Error('Matching Firebase public signing key not found.');
  }

  const cryptoKey = await crypto.subtle.importKey(
    'jwk',
    jwk,
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['verify']
  );

  const signedBytes = new TextEncoder().encode(`${headerSeg}.${payloadSeg}`);
  const signatureBytes = base64UrlToUint8Array(sigSeg);
  const validSignature = await crypto.subtle.verify(
    'RSASSA-PKCS1-v1_5',
    cryptoKey,
    signatureBytes as BufferSource,
    signedBytes as BufferSource
  );

  if (!validSignature) {
    throw new Error('Firebase ID token signature verification failed.');
  }

  if (!payload.email) {
    throw new Error('Token is missing required email claim.');
  }
  if (!payload.email_verified) {
    throw new Error('Verified Google account email is required.');
  }
  if (!isEmailAllowedByInviteList(payload.email, options?.allowedUserEmails)) {
    throw new Error('This ApplyPilot AI instance is currently invite-only.');
  }

  return {
    uid: payload.sub,
    email: payload.email,
    name: typeof payload.name === 'string' && payload.name.trim() ? payload.name : payload.email.split('@')[0],
    emailVerified: true,
  };
}
