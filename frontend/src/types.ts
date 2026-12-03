// Mirrors the API contract in backend/src/shared/types.ts.

export type SupplierName = 'A' | 'B';
export const SUPPLIER_BEHAVIORS = ['normal', 'delay', 'timeout', 'empty', 'error', 'flaky', 'random'] as const;
export type SupplierBehavior = (typeof SUPPLIER_BEHAVIORS)[number];

export interface SearchRequest {
  city: string;
  checkIn: string;
  checkOut: string;
  simulate?: Partial<Record<SupplierName, SupplierBehavior>>;
}

export interface HotelOffer {
  hotelId: string;
  name: string;
  price: number;
  supplier: SupplierName;
}

export interface SupplierSummary {
  supplier: SupplierName;
  status: 'ok' | 'empty' | 'error' | 'timeout';
  hotelCount: number;
  error?: string;
}

export type SearchResponse =
  | { searchId: string; status: 'found'; bestOffer: HotelOffer; suppliers: SupplierSummary[] }
  | { searchId: string; status: 'no_results'; message: string; suppliers: SupplierSummary[] };
