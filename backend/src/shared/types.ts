/**
 * Types shared by the API, the workflow, the activities and the mock suppliers.
 * This file must stay free of Node.js imports: it is bundled into the workflow sandbox.
 */

export const SUPPLIERS = ['A', 'B'] as const;
export type SupplierName = (typeof SUPPLIERS)[number];

/** Behaviours the mock supplier endpoints can simulate. */
export const SUPPLIER_BEHAVIORS = [
  'normal', // responds quickly with hotels
  'delay', // responds after 1.5–3s (still inside the 5s budget)
  'timeout', // responds after ~10s (exceeds the 5s budget)
  'empty', // responds with an empty hotel list
  'error', // responds with HTTP 500
  'flaky', // HTTP 500 for the first 2 attempts of a search, then succeeds
  'random', // picks one of the behaviours above at random
] as const;
export type SupplierBehavior = (typeof SUPPLIER_BEHAVIORS)[number];

export interface Hotel {
  hotelId: string;
  name: string;
  /** Total price for the stay, in USD. */
  price: number;
}

export interface HotelOffer extends Hotel {
  supplier: SupplierName;
}

export interface SearchInput {
  city: string;
  /** ISO date, YYYY-MM-DD */
  checkIn: string;
  /** ISO date, YYYY-MM-DD */
  checkOut: string;
  /** Development aid: force a behaviour on the mock suppliers. Ignored unless enabled on the server. */
  simulate?: Partial<Record<SupplierName, SupplierBehavior>>;
}

export interface SupplierRequest {
  supplier: SupplierName;
  city: string;
  checkIn: string;
  checkOut: string;
  behavior?: SupplierBehavior;
}

export type SupplierStatus = 'ok' | 'empty' | 'error' | 'timeout';

export interface SupplierOutcome {
  supplier: SupplierName;
  status: SupplierStatus;
  hotels: Hotel[];
  error?: string;
}

export interface SupplierSummary {
  supplier: SupplierName;
  status: SupplierStatus;
  hotelCount: number;
  error?: string;
}

export type SearchResult =
  | { status: 'found'; bestOffer: HotelOffer; suppliers: SupplierSummary[] }
  | { status: 'no_results'; message: string; suppliers: SupplierSummary[] };

export const NO_HOTELS_FOUND = 'No hotels found';

/** Temporal ApplicationFailure types raised by the workflow. */
export const ERROR_TYPES = {
  allSuppliersFailed: 'AllSuppliersFailed',
  invalidInput: 'InvalidSearchInput',
} as const;
