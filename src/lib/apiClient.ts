import { auth } from './firebase.ts';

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

export async function apiJson<T>(url: string, options: { method?: string; body?: unknown } = {}): Promise<T> {
  const authHeaders = await getBearerHeaders();
  const resp = await fetch(url, {
    method: options.method || 'GET',
    headers: {
      ...authHeaders,
      ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });

  const payload = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    const msg =
      (payload as { error?: string; blockReasons?: string[] }).error ||
      `Request failed (${resp.status})`;
    const reasons = (payload as { blockReasons?: string[] }).blockReasons;
    throw new Error(reasons?.length ? `${msg} ${reasons.join(' ')}` : msg);
  }
  return payload as T;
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

  const resp = await fetch('/api/resume/parse', {
    method: 'POST',
    headers: authHeaders,
    body: formData,
  });

  const payload = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    throw new Error((payload as { error?: string }).error || 'Resume parsing failed.');
  }
  return payload as T;
}
