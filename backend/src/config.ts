import { SUPPLIER_BEHAVIORS, SupplierBehavior } from './shared/types';

function int(name: string, fallback: number): number {
  const raw = process.env[name];
  const parsed = raw === undefined ? NaN : Number.parseInt(raw, 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function behavior(name: string, fallback: SupplierBehavior): SupplierBehavior {
  const raw = process.env[name];
  return raw && (SUPPLIER_BEHAVIORS as readonly string[]).includes(raw) ? (raw as SupplierBehavior) : fallback;
}

const port = int('PORT', 3001);

export const config = {
  port,
  temporal: {
    address: process.env.TEMPORAL_ADDRESS ?? 'localhost:7233',
    namespace: process.env.TEMPORAL_NAMESPACE ?? 'default',
    taskQueue: process.env.TEMPORAL_TASK_QUEUE ?? 'hotel-search',
  },
  /** Base URL the worker's activities use to reach the supplier APIs. */
  supplierBaseUrl: process.env.SUPPLIER_BASE_URL ?? `http://localhost:${port}`,
  /** Default behaviour of each mock supplier when the request does not ask for one. */
  supplierDefaults: {
    A: behavior('SUPPLIER_A_BEHAVIOR', 'normal'),
    B: behavior('SUPPLIER_B_BEHAVIOR', 'normal'),
  },
  /** Lets API callers force supplier behaviours (`simulate`). Off in production. */
  allowSimulation: (process.env.ALLOW_SIMULATION ?? (process.env.NODE_ENV === 'production' ? 'false' : 'true')) === 'true',
};
