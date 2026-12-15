let inMemoryAccessToken: string | null = null;

export function resolveApiBase(): string {
  const configured = (import.meta.env.VITE_API_BASE_URL || '').trim().replace(/\/+$/, '');
  const isLocalHost =
    typeof window !== 'undefined' &&
    (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1');
  if (configured && isLocalHost && window.location.port !== '3000') {
    return configured;
  }
  return '/api/v1';
}

export function setAccessToken(token: string | null): void {
  inMemoryAccessToken = token;
}

export function getAccessToken(): string | null {
  return inMemoryAccessToken;
}

export class ApiError extends Error {
  public status: number;
  public data?: unknown;

  constructor(status: number, message: string, data?: unknown) {
    super(message);
    this.status = status;
    this.data = data;
  }
}

export async function apiRequest<T = unknown>(
  path: string,
  options: RequestInit = {}
): Promise<T> {
  const headers = new Headers(options.headers || {});
  headers.set('X-Requested-With', 'OHB-PCMS');
  if (inMemoryAccessToken) {
    headers.set('Authorization', `Bearer ${inMemoryAccessToken}`);
  }
  if (options.body && !(options.body instanceof FormData) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const res = await fetch(`${resolveApiBase()}${path}`, {
    ...options,
    headers,
    credentials: 'include',
  });

  if (!res.ok) {
    let errData: Record<string, unknown> = {};
    try {
      errData = (await res.json()) as Record<string, unknown>;
    } catch {
      // ignore non-json error response
    }
    const msg =
      (typeof errData.detail === 'string' && errData.detail) ||
      (typeof errData.message === 'string' && errData.message) ||
      `Request failed (${res.status})`;
    throw new ApiError(res.status, msg, errData);
  }

  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

export async function downloadProtectedFile(path: string, filename: string): Promise<void> {
  const headers = new Headers({ 'X-Requested-With': 'OHB-PCMS' });
  if (inMemoryAccessToken) {
    headers.set('Authorization', `Bearer ${inMemoryAccessToken}`);
  }
  const res = await fetch(`${resolveApiBase()}${path}`, {
    method: 'GET',
    headers,
    credentials: 'include',
  });
  if (!res.ok) {
    throw new ApiError(res.status, 'Failed to download export file.');
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
