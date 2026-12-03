import { randomUUID } from 'node:crypto';
import express, { NextFunction, Request, Response, Router } from 'express';
import { SearchError, SearchErrorCode } from '../search/errors';
import { HotelSearchService } from '../search/service';
import { validateSearchInput } from '../shared/validation';

export interface AppOptions {
  searchService: HotelSearchService;
  allowSimulation: boolean;
  /** Extra routers mounted at the root (the mock suppliers in dev). */
  extraRouters?: Router[];
  now?: () => Date;
}

const HTTP_STATUS: Record<SearchErrorCode, number> = {
  VALIDATION_ERROR: 400,
  DUPLICATE_SEARCH: 409,
  CANCELLED: 499, // "client closed request"
  ALL_SUPPLIERS_FAILED: 502,
  UNAVAILABLE: 503,
  TIMEOUT: 504,
  INTERNAL: 500,
};

const SEARCH_ID = /^[A-Za-z0-9_-]{8,64}$/;

function sendError(res: Response, code: SearchErrorCode, message: string, details?: unknown) {
  res.status(HTTP_STATUS[code]).json({ error: { code, message, ...(details !== undefined ? { details } : {}) } });
}

export function createApp(options: AppOptions) {
  const now = options.now ?? (() => new Date());
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '10kb' }));

  for (const router of options.extraRouters ?? []) app.use(router);

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true });
  });

  /**
   * POST /api/search-hotels
   * Body: { city, checkIn, checkOut, searchId?, simulate? }
   * 200: { searchId, status: 'found', bestOffer, suppliers } | { searchId, status: 'no_results', message, suppliers }
   * 4xx/5xx: { error: { code, message, details? } }
   */
  app.post('/api/search-hotels', async (req: Request, res: Response) => {
    const body = (req.body ?? {}) as Record<string, unknown>;

    const searchId = body.searchId === undefined ? randomUUID() : body.searchId;
    if (typeof searchId !== 'string' || !SEARCH_ID.test(searchId)) {
      sendError(res, 'VALIDATION_ERROR', 'Invalid search input', { searchId: 'searchId must be 8-64 characters of [A-Za-z0-9_-]' });
      return;
    }

    // Allow one day of slack so users west of UTC can still search for "today".
    const today = new Date(now().getTime() - 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    const validation = validateSearchInput(body, { today });
    if (!validation.ok || !validation.value) {
      sendError(res, 'VALIDATION_ERROR', 'Invalid search input', validation.errors);
      return;
    }
    const input = validation.value;
    if (input.simulate && !options.allowSimulation) delete input.simulate;

    // If the client disconnects before we answer, stop the workflow instead of letting it run on.
    res.on('close', () => {
      if (!res.writableFinished) {
        options.searchService.cancel(searchId).catch(() => undefined);
      }
    });

    try {
      const result = await options.searchService.search(input, searchId);
      if (!res.writableEnded) res.json({ searchId, ...result });
    } catch (err) {
      if (res.writableEnded) return;
      const error = err instanceof SearchError ? err : new SearchError('INTERNAL', 'Search failed unexpectedly');
      if (error.code === 'INTERNAL') console.error('[api] search failed', err);
      sendError(res, error.code, error.message, error.details);
    }
  });

  /** POST /api/search-hotels/:searchId/cancel → 202 { cancelled: true } | 404 when not running. */
  app.post('/api/search-hotels/:searchId/cancel', async (req: Request, res: Response) => {
    const searchId = String(req.params.searchId);
    if (!SEARCH_ID.test(searchId)) {
      sendError(res, 'VALIDATION_ERROR', 'Invalid searchId');
      return;
    }
    try {
      const cancelled = await options.searchService.cancel(searchId);
      if (cancelled) res.status(202).json({ searchId, cancelled: true });
      else res.status(404).json({ error: { code: 'NOT_FOUND', message: 'No running search with this id' } });
    } catch (err) {
      console.error('[api] cancel failed', err);
      sendError(res, 'UNAVAILABLE', 'Could not cancel the search');
    }
  });

  // Malformed JSON and other errors.
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if ((err as { type?: string }).type === 'entity.parse.failed') {
      sendError(res, 'VALIDATION_ERROR', 'Request body must be valid JSON');
      return;
    }
    console.error('[api] unhandled error', err);
    sendError(res, 'INTERNAL', 'Internal server error');
  });

  return app;
}
