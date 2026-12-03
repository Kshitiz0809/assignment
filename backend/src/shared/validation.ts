import { SearchInput, SUPPLIER_BEHAVIORS, SUPPLIERS, SupplierBehavior, SupplierName } from './types';

export const MAX_STAY_NIGHTS = 30;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface ValidationResult {
  ok: boolean;
  errors: Record<string, string>;
  value?: SearchInput;
}

/** Parses YYYY-MM-DD as a UTC date; returns null for malformed or impossible dates (e.g. 2025-02-30). */
export function parseIsoDate(value: unknown): Date | null {
  if (typeof value !== 'string' || !ISO_DATE.test(value)) return null;
  const date = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) return null;
  return date;
}

export function nightsBetween(checkIn: string, checkOut: string): number {
  const a = parseIsoDate(checkIn);
  const b = parseIsoDate(checkOut);
  if (!a || !b) return 0;
  return Math.round((b.getTime() - a.getTime()) / DAY_MS);
}

/**
 * Validates and normalises a search request. Pure and deterministic, so it is safe in workflow code.
 * Pass `today` (YYYY-MM-DD) to also reject check-in dates in the past.
 */
export function validateSearchInput(raw: unknown, options: { today?: string } = {}): ValidationResult {
  const errors: Record<string, string> = {};
  const body = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;

  const city = typeof body.city === 'string' ? body.city.trim().replace(/\s+/g, ' ') : '';
  if (!city) errors.city = 'City is required';
  else if (city.length > 100) errors.city = 'City must be at most 100 characters';

  const checkIn = parseIsoDate(body.checkIn);
  const checkOut = parseIsoDate(body.checkOut);
  if (!checkIn) errors.checkIn = 'Check-in must be a valid date (YYYY-MM-DD)';
  if (!checkOut) errors.checkOut = 'Check-out must be a valid date (YYYY-MM-DD)';

  if (checkIn && checkOut) {
    const nights = Math.round((checkOut.getTime() - checkIn.getTime()) / DAY_MS);
    if (nights < 1) errors.checkOut = 'Check-out must be after check-in';
    else if (nights > MAX_STAY_NIGHTS) errors.checkOut = `Stays are limited to ${MAX_STAY_NIGHTS} nights`;
  }
  if (checkIn && options.today) {
    const today = parseIsoDate(options.today);
    if (today && checkIn.getTime() < today.getTime()) errors.checkIn = 'Check-in cannot be in the past';
  }

  let simulate: SearchInput['simulate'];
  if (body.simulate !== undefined && body.simulate !== null) {
    if (typeof body.simulate !== 'object') {
      errors.simulate = 'simulate must be an object';
    } else {
      simulate = {};
      for (const [key, value] of Object.entries(body.simulate as Record<string, unknown>)) {
        if (!SUPPLIERS.includes(key as SupplierName)) {
          errors.simulate = `Unknown supplier "${key}"`;
        } else if (!SUPPLIER_BEHAVIORS.includes(value as SupplierBehavior)) {
          errors.simulate = `Unknown behavior "${String(value)}" for supplier ${key}`;
        } else {
          simulate[key as SupplierName] = value as SupplierBehavior;
        }
      }
    }
  }

  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return {
    ok: true,
    errors,
    value: {
      city,
      checkIn: body.checkIn as string,
      checkOut: body.checkOut as string,
      ...(simulate && Object.keys(simulate).length > 0 ? { simulate } : {}),
    },
  };
}
