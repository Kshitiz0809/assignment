import { Request, Response, Router } from 'express';
import { SUPPLIER_BEHAVIORS, SupplierBehavior, SupplierName } from '../shared/types';
import { supplierHotels } from './catalog';

export interface SupplierRouterOptions {
  defaults: Record<SupplierName, SupplierBehavior>;
  /** Overridable for tests. */
  delays?: { normalMs?: [number, number]; delayMs?: [number, number]; timeoutMs?: number };
  /** Number of failures before a `flaky` supplier succeeds. */
  flakyFailures?: number;
  random?: () => number;
}

const RANDOM_WEIGHTS: Array<[Exclude<SupplierBehavior, 'random'>, number]> = [
  ['normal', 0.45],
  ['delay', 0.2],
  ['timeout', 0.1],
  ['empty', 0.1],
  ['error', 0.1],
  ['flaky', 0.05],
];

/**
 * Mock supplier APIs: GET /supplierA/hotels and GET /supplierB/hotels.
 *
 * Query: city, checkIn, checkOut, optional behavior (see SUPPLIER_BEHAVIORS).
 * Header: x-request-id groups the retries of one search (used by the `flaky` behaviour).
 * Response: 200 { supplier, hotels: [{ hotelId, name, price }] } | 400 | 500.
 */
export function createSupplierRouter(options: SupplierRouterOptions): Router {
  const random = options.random ?? Math.random;
  const [normalMin, normalMax] = options.delays?.normalMs ?? [50, 300];
  const [delayMin, delayMax] = options.delays?.delayMs ?? [1500, 3000];
  const timeoutMs = options.delays?.timeoutMs ?? 10_000;
  const flakyFailures = options.flakyFailures ?? 2;
  const flakyAttempts = new Map<string, number>();

  const between = (min: number, max: number) => Math.round(min + random() * (max - min));

  const pickRandom = (): Exclude<SupplierBehavior, 'random'> => {
    let roll = random();
    for (const [behavior, weight] of RANDOM_WEIGHTS) {
      if ((roll -= weight) < 0) return behavior;
    }
    return 'normal';
  };

  const router = Router();

  for (const supplier of ['A', 'B'] as const) {
    router.get(`/supplier${supplier}/hotels`, async (req: Request, res: Response) => {
      const { city, checkIn, checkOut } = req.query;
      if (typeof city !== 'string' || typeof checkIn !== 'string' || typeof checkOut !== 'string') {
        res.status(400).json({ error: 'city, checkIn and checkOut query parameters are required' });
        return;
      }
      const requested = typeof req.query.behavior === 'string' ? req.query.behavior : options.defaults[supplier];
      if (!(SUPPLIER_BEHAVIORS as readonly string[]).includes(requested)) {
        res.status(400).json({ error: `Unknown behavior "${requested}"` });
        return;
      }
      const behavior = requested === 'random' ? pickRandom() : (requested as Exclude<SupplierBehavior, 'random'>);
      res.setHeader('x-mock-behavior', behavior);

      // Stop waiting if the caller goes away (e.g. the activity was cancelled).
      let closed = false;
      res.on('close', () => (closed = true));
      const wait = (ms: number) =>
        new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, ms);
          res.on('close', () => {
            clearTimeout(timer);
            resolve();
          });
        });

      switch (behavior) {
        case 'error':
          await wait(between(normalMin, normalMax));
          if (!closed) res.status(500).json({ error: `Supplier ${supplier} internal error` });
          return;
        case 'flaky': {
          const key = `${supplier}:${req.header('x-request-id') ?? 'anonymous'}`;
          const attempt = (flakyAttempts.get(key) ?? 0) + 1;
          flakyAttempts.set(key, attempt);
          if (flakyAttempts.size > 10_000) flakyAttempts.delete(flakyAttempts.keys().next().value as string);
          await wait(between(normalMin, normalMax));
          if (closed) return;
          if (attempt <= flakyFailures) {
            res.status(500).json({ error: `Supplier ${supplier} transient error (attempt ${attempt})` });
            return;
          }
          flakyAttempts.delete(key);
          break;
        }
        case 'empty':
          await wait(between(normalMin, normalMax));
          if (!closed) res.json({ supplier, hotels: [] });
          return;
        case 'delay':
          await wait(between(delayMin, delayMax));
          break;
        case 'timeout':
          await wait(timeoutMs);
          break;
        case 'normal':
          await wait(between(normalMin, normalMax));
          break;
      }
      if (closed) return;
      res.json({ supplier, hotels: supplierHotels(supplier, city, checkIn, checkOut) });
    });
  }

  return router;
}
