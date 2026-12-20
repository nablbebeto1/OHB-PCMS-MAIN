let inMemoryAccessToken: string | null = null;
let refreshPromise: Promise<string | null> | null = null;
let onUnauthorizedHandler: (() => void) | null = null;

export function setOnUnauthorizedHandler(handler: (() => void) | null): void {
  onUnauthorizedHandler = handler;
}

export function resolveApiBase(): string {
  const configured = (import.meta.env.VITE_API_BASE_URL || '').trim().replace(/\/+$/, '');
  if (!configured) {
    return '/api/v1';
  }
  // Prefer same-origin /api/v1 when VITE_API_BASE_URL is a relative path or points to localhost backend
  // (Vite dev/preview proxy and Apache/Express reverse proxy route /api seamlessly with zero CORS issues).
  if (configured.startsWith('/')) {
    return configured === '/api' ? '/api/v1' : configured;
  }
  if (typeof window !== 'undefined') {
    try {
      const parsed = new URL(configured);
      const isLoopbackConfig = parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost';
      const isLoopbackWindow = window.location.hostname === '127.0.0.1' || window.location.hostname === 'localhost';
      const isSameOrigin = parsed.origin === window.location.origin;
      if (
        isSameOrigin ||
        (isLoopbackConfig && !isLoopbackWindow) ||
        (isLoopbackConfig && parsed.port === '4949' && (window.location.port === '1119' || window.location.port === '3000' || window.location.port === ''))
      ) {
        return '/api/v1';
      }
      if (!parsed.pathname || parsed.pathname === '/') {
        return `${parsed.origin}/api/v1`;
      }
    } catch {
      return '/api/v1';
    }
  }
  return configured.endsWith('/api') ? `${configured}/v1` : configured;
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

export interface ApiRequestOptions extends RequestInit {
  timeoutMs?: number;
  skipAuthRefresh?: boolean;
  retryOnNetworkError?: boolean;
}

function buildHeaders(options: RequestInit, token: string | null): Headers {
  const headers = new Headers(options.headers || {});
  headers.set('X-Requested-With', 'OHB-PCMS');
  if (token) {
    headers.set('Authorization', `Bearer ${token}`);
  }
  if (options.body && !(options.body instanceof FormData) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  return headers;
}

async function fetchWithTimeout(
  url: string,
  options: RequestInit,
  timeoutMs: number
): Promise<Response> {
  const controller = new AbortController();
  const externalSignal = options.signal;
  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort(externalSignal.reason);
    } else {
      externalSignal.addEventListener('abort', () => controller.abort(externalSignal.reason), { once: true });
    }
  }
  const timer = setTimeout(() => controller.abort(new DOMException('Request timed out', 'TimeoutError')), timeoutMs);
  try {
    return await fetch(url, {
      ...options,
      signal: controller.signal,
      credentials: 'include',
    });
  } finally {
    clearTimeout(timer);
  }
}

async function refreshAccessTokenSingleFlight(): Promise<string | null> {
  if (refreshPromise) return refreshPromise;
  refreshPromise = (async () => {
    try {
      const res = await fetchWithTimeout(
        `${resolveApiBase()}/auth/refresh`,
        {
          method: 'POST',
          headers: { 'X-Requested-With': 'OHB-PCMS' },
        },
        15000
      );
      if (!res.ok) {
        setAccessToken(null);
        return null;
      }
      const data = (await res.json()) as { accessToken?: string };
      if (typeof data.accessToken === 'string' && data.accessToken.length > 0) {
        setAccessToken(data.accessToken);
        return data.accessToken;
      }
      return null;
    } catch {
      return null;
    } finally {
      refreshPromise = null;
    }
  })();
  return refreshPromise;
}

async function parseErrorResponse(res: Response): Promise<ApiError> {
  let errData: Record<string, unknown> = {};
  const contentType = res.headers.get('content-type') || '';
  if (contentType.includes('application/json')) {
    try {
      errData = (await res.json()) as Record<string, unknown>;
    } catch {
      // ignore invalid JSON body
    }
  } else {
    try {
      const txt = (await res.text()).trim();
      if (txt && txt.length < 300 && !txt.startsWith('<')) {
        errData = { detail: txt };
      }
    } catch {
      // ignore text read error
    }
  }
  const msg =
    (typeof errData.detail === 'string' && errData.detail) ||
    (typeof errData.message === 'string' && errData.message) ||
    (res.status === 404
      ? 'API endpoint not found (HTTP 404). Verify the backend service is running and /api requests are proxied to it.'
      : res.status === 413
      ? 'Uploaded file exceeds the maximum allowed server size.'
      : res.status === 502 || res.status === 503 || res.status === 504
      ? 'Backend service is temporarily unavailable. Please retry in a moment.'
      : `Request failed (HTTP ${res.status})`);
  return new ApiError(res.status, msg, errData);
}

function normalizeNetworkError(err: unknown): ApiError {
  if (err instanceof ApiError) return err;
  if (err instanceof DOMException && err.name === 'TimeoutError') {
    return new ApiError(408, 'Request timed out while waiting for the OHB-PCMS server.');
  }
  if (err instanceof DOMException && err.name === 'AbortError') {
    return new ApiError(499, 'Request was cancelled.');
  }
  return new ApiError(
    0,
    'Unable to reach the OHB-PCMS server. Verify the backend service is running and your connection is active.'
  );
}

function isAuthBypassPath(path: string): boolean {
  return (
    path.startsWith('/auth/login') ||
    path.startsWith('/auth/refresh') ||
    path.startsWith('/auth/logout') ||
    path.startsWith('/auth/bootstrap') ||
    path.startsWith('/auth/activate-account') ||
    path.startsWith('/auth/request-password-reset') ||
    path.startsWith('/auth/reset-password-with-token')
  );
}

export async function apiRequest<T = unknown>(
  path: string,
  options: ApiRequestOptions = {}
): Promise<T> {
  const { timeoutMs = 30000, skipAuthRefresh = false, retryOnNetworkError, ...fetchOpts } = options;
  const method = String(fetchOpts.method || 'GET').toUpperCase();
  const isIdempotentGet = method === 'GET' || method === 'HEAD';
  const shouldRetry = retryOnNetworkError ?? isIdempotentGet;
  const url = `${resolveApiBase()}${path}`;

  const perform = async (token: string | null): Promise<Response> => {
    const reqInit: RequestInit = {
      ...fetchOpts,
      headers: buildHeaders(fetchOpts, token),
    };
    try {
      return await fetchWithTimeout(url, reqInit, timeoutMs);
    } catch (err) {
      if (shouldRetry && !(err instanceof DOMException && err.name === 'AbortError')) {
        await new Promise((r) => setTimeout(r, 350));
        try {
          return await fetchWithTimeout(url, reqInit, timeoutMs);
        } catch (retryErr) {
          throw normalizeNetworkError(retryErr);
        }
      }
      throw normalizeNetworkError(err);
    }
  };

  let res = await perform(inMemoryAccessToken);

  if (res.status === 401 && !skipAuthRefresh && !isAuthBypassPath(path)) {
    const refreshedToken = await refreshAccessTokenSingleFlight();
    if (refreshedToken) {
      res = await perform(refreshedToken);
    } else if (onUnauthorizedHandler && inMemoryAccessToken === null) {
      onUnauthorizedHandler();
    }
  }

  if (!res.ok) {
    throw await parseErrorResponse(res);
  }

  if (res.status === 204) return undefined as T;
  const ct = (res.headers.get('content-type') || '').toLowerCase();
  if (!ct.includes('application/json')) {
    const txt = await res.text();
    const trimmed = txt.trim();
    if (!trimmed) return undefined as T;
    if (trimmed.startsWith('<') || ct.includes('text/html')) {
      throw new ApiError(
        res.status,
        `API endpoint "${path}" returned HTML instead of JSON (HTTP ${res.status}). Verify the backend server is up to date and /api requests are proxied to Node.js rather than falling back to index.html.`
      );
    }
    try {
      return JSON.parse(trimmed) as T;
    } catch {
      throw new ApiError(
        res.status,
        `Server returned an unexpected non-JSON response for "${path}" (HTTP ${res.status}, content-type: ${ct || 'unknown'}).`
      );
    }
  }
  return (await res.json()) as T;
}

export async function apiFormUpload<T = unknown>(
  path: string,
  formData: FormData,
  options: Omit<ApiRequestOptions, 'body'> = {}
): Promise<T> {
  return apiRequest<T>(path, {
    method: 'POST',
    timeoutMs: 120000,
    retryOnNetworkError: false,
    ...options,
    body: formData,
  });
}

export async function downloadProtectedFile(path: string, filename: string): Promise<void> {
  const url = `${resolveApiBase()}${path}`;
  const perform = async (token: string | null): Promise<Response> => {
    try {
      return await fetchWithTimeout(
        url,
        {
          method: 'GET',
          headers: buildHeaders({ method: 'GET' }, token),
        },
        120000
      );
    } catch (err) {
      throw normalizeNetworkError(err);
    }
  };

  let res = await perform(inMemoryAccessToken);
  if (res.status === 401) {
    const refreshed = await refreshAccessTokenSingleFlight();
    if (refreshed) {
      res = await perform(refreshed);
    }
  }
  if (!res.ok) {
    throw await parseErrorResponse(res);
  }
  const blob = await res.blob();
  const objUrl = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = objUrl;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(objUrl);
}
