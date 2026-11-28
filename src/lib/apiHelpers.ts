/**
 * Resolves relative `/api/...` paths against an optional VITE_API_BASE_URL
 * (used when the frontend is hosted statically on Cloudflare Pages and connects
 * to the Express/Cloud Run backend separately).
 */
export function resolveApiUrl(path: string, apiBaseUrl?: string): string {
  const cleanBase = (apiBaseUrl || '').trim().replace(/\/+$/, '');
  if (!cleanBase || /^https?:\/\//i.test(path)) {
    return path;
  }
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  return `${cleanBase}${normalizedPath}`;
}

export interface MinimalFetchResponse {
  ok: boolean;
  status: number;
  headers: {
    get(name: string): string | null;
  };
  json(): Promise<unknown>;
}

/**
 * Safely parses JSON from an API response and raises an actionable error if a
 * static host (such as Cloudflare Pages without VITE_API_BASE_URL) returned an
 * HTML fallback page instead of JSON from the Express backend.
 */
export async function parseJsonApiResponse<T>(
  resp: MinimalFetchResponse,
  path: string,
  fallbackError: string
): Promise<T> {
  const contentType = (resp.headers.get('content-type') || '').toLowerCase();
  const isJson = contentType.includes('application/json');

  if (!isJson) {
    if (contentType.includes('text/html') || resp.status === 404 || resp.status === 405) {
      throw new Error(
        `Backend API route (${path}) is unavailable on this host (received ${contentType || `HTTP ${resp.status}`} instead of JSON). ` +
          'Cloudflare Pages serves static frontend files only — deploy the Node/Express backend to Cloud Run and set VITE_API_BASE_URL in Cloudflare Pages environment variables.'
      );
    }
    if (!resp.ok) {
      throw new Error(`${fallbackError} (HTTP ${resp.status})`);
    }
  }

  let payload: unknown = {};
  try {
    payload = await resp.json();
  } catch {
    if (!resp.ok) {
      throw new Error(`${fallbackError} (HTTP ${resp.status})`);
    }
    throw new Error(`Invalid JSON response received from ${path}.`);
  }

  if (!resp.ok) {
    const typed = payload as { error?: string; blockReasons?: string[] };
    const msg = typed.error || `${fallbackError} (${resp.status})`;
    const reasons = typed.blockReasons;
    throw new Error(reasons?.length ? `${msg} ${reasons.join(' ')}` : msg);
  }

  return payload as T;
}
