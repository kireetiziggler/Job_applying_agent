import { auth } from './firebase.ts';
import { parseJsonApiResponse, resolveApiUrl } from './apiHelpers.ts';

const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL as string | undefined) || '';

async function getBearerHeaders(): Promise<Record<string, string>> {
  const user = auth.currentUser;
  if (!user) {
    throw new Error('You must be signed in with Google to perform this action.');
  }
  const token = await user.getIdToken();
  return {
    Authorization: `Bearer ${token}`,
  };
}

export async function apiJson<T>(
  url: string,
  options: { method?: string; body?: unknown; headers?: Record<string, string> } = {}
): Promise<T> {
  const authHeaders = await getBearerHeaders();
  const targetUrl = resolveApiUrl(url, API_BASE_URL);

  let resp: Response;
  try {
    resp = await fetch(targetUrl, {
      method: options.method || 'GET',
      headers: {
        ...authHeaders,
        ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(options.headers || {}),
      },
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    });
  } catch {
    throw new Error(
      `Could not reach ApplyPilot AI backend (${targetUrl}). Check your network connection or VITE_API_BASE_URL configuration.`
    );
  }

  return parseJsonApiResponse<T>(resp, url, 'Request failed');
}

export async function apiUploadResume<T>(file?: File, rawText?: string): Promise<T> {
  const authHeaders = await getBearerHeaders();
  const formData = new FormData();
  if (file) {
    formData.append('resume', file);
  }
  if (rawText) {
    formData.append('rawText', rawText);
  }

  const targetUrl = resolveApiUrl('/api/resume/parse', API_BASE_URL);
  let resp: Response;
  try {
    resp = await fetch(targetUrl, {
      method: 'POST',
      headers: authHeaders,
      body: formData,
    });
  } catch {
    throw new Error(
      `Could not reach ApplyPilot AI resume parser (${targetUrl}). Check your network connection or VITE_API_BASE_URL configuration.`
    );
  }

  return parseJsonApiResponse<T>(resp, '/api/resume/parse', 'Resume parsing failed.');
}
