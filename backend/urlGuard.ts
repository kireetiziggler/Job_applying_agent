import crypto from 'crypto';

const BLOCKED_HOSTS = new Set([
  'localhost',
  '127.0.0.1',
  '0.0.0.0',
  '::1',
  'metadata.google.internal',
  '169.254.169.254',
]);

function isPrivateIp(hostname: string): boolean {
  const ipv4Match = hostname.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!ipv4Match) return false;
  const [, a, b] = ipv4Match.map(Number);
  if (a === 10) return true;
  if (a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 0) return true;
  return false;
}

export function validateExternalJobUrl(rawUrl: string): { valid: boolean; normalizedUrl?: string; hostname?: string; error?: string } {
  try {
    const trimmed = rawUrl.trim();
    if (!trimmed || trimmed.length > 1000) {
      return { valid: false, error: 'URL must be between 1 and 1000 characters.' };
    }
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return { valid: false, error: 'Only http:// and https:// URLs are permitted.' };
    }
    const host = parsed.hostname.toLowerCase();
    if (BLOCKED_HOSTS.has(host) || isPrivateIp(host) || host.endsWith('.internal') || host.endsWith('.local')) {
      return { valid: false, error: 'Private, loopback, or internal network URLs are not allowed.' };
    }
    // Strip tracking params for canonical deduplication
    const cleanParams = new URLSearchParams();
    parsed.searchParams.forEach((value, key) => {
      const lower = key.toLowerCase();
      if (!lower.startsWith('utm_') && lower !== 'ref' && lower !== 'trk' && lower !== 'fbclid' && lower !== 'gclid') {
        cleanParams.set(key, value);
      }
    });
    parsed.search = cleanParams.toString();
    parsed.hash = '';
    return {
      valid: true,
      normalizedUrl: parsed.toString(),
      hostname: host,
    };
  } catch {
    return { valid: false, error: 'Please provide a valid http(s) job URL.' };
  }
}

export function computeContentHash(text: string): string {
  return crypto.createHash('sha256').update(text.trim().toLowerCase()).digest('hex').slice(0, 32);
}

export function computeIdempotencyKey(uid: string, sourceId: string, canonicalUrl: string): string {
  const hash = crypto
    .createHash('sha256')
    .update(`${uid}|${sourceId}|${canonicalUrl.trim().toLowerCase()}`)
    .digest('hex')
    .slice(0, 40);
  return `idem_${sourceId}_${hash}`;
}

export function timingSafeTokenEqual(provided: string, expected: string): boolean {
  if (!provided || !expected) return false;
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}
