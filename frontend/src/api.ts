import { SearchRequest, SearchResponse } from './types';

export class ApiError extends Error {
  constructor(
    message: string,
    public readonly code: string,
    public readonly status?: number,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export function newSearchId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  return `s-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

const FRIENDLY: Record<string, string> = {
  ALL_SUPPLIERS_FAILED: 'None of our hotel suppliers responded. Please try again in a moment.',
  UNAVAILABLE: 'The search service is temporarily unavailable. Please try again shortly.',
  TIMEOUT: 'The search took too long. Please try again.',
  CANCELLED: 'The search was cancelled.',
};

export async function searchHotels(request: SearchRequest, searchId: string, signal?: AbortSignal): Promise<SearchResponse> {
  let response: Response;
  try {
    response = await fetch('/api/search-hotels', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...request, searchId }),
      signal,
    });
  } catch (err) {
    if ((err as Error).name === 'AbortError') throw err;
    throw new ApiError('Could not reach the server. Check that the backend is running.', 'NETWORK');
  }

  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    // non-JSON body (e.g. proxy error page)
  }

  if (!response.ok) {
    const error = (body as { error?: { code?: string; message?: string; details?: unknown } } | null)?.error;
    const code = error?.code ?? 'HTTP_ERROR';
    const message = FRIENDLY[code] ?? error?.message ?? `Search failed (HTTP ${response.status}).`;
    throw new ApiError(message, code, response.status, error?.details);
  }
  if (!body || typeof body !== 'object' || !('status' in body)) {
    throw new ApiError('The server returned an unexpected response.', 'BAD_RESPONSE', response.status);
  }
  return body as SearchResponse;
}

/** Best effort: the UI has already stopped waiting, this stops the workflow on the server. */
export async function cancelSearch(searchId: string): Promise<void> {
  try {
    await fetch(`/api/search-hotels/${encodeURIComponent(searchId)}/cancel`, { method: 'POST' });
  } catch {
    // ignore: closing the request also cancels the search on the server
  }
}
