import { HotelOffer, SupplierOutcome } from './types';

const toCents = (price: number) => Math.round(price * 100);

/**
 * Picks the cheapest offer across all supplier outcomes.
 *
 * Deterministic tie-breaking: when prices are equal (to the cent), the supplier that appears
 * first in `outcomes` wins (the workflow passes Supplier A first), then the hotel listed first
 * by that supplier. Hotels with a missing, negative or non-finite price are ignored.
 *
 * Returns `null` when no supplier produced a usable hotel.
 */
export function selectCheapest(outcomes: readonly SupplierOutcome[]): HotelOffer | null {
  let best: HotelOffer | null = null;
  for (const outcome of outcomes) {
    for (const hotel of outcome.hotels) {
      if (typeof hotel.price !== 'number' || !Number.isFinite(hotel.price) || hotel.price < 0) continue;
      // Strictly-less-than keeps the earlier offer on a tie.
      if (best === null || toCents(hotel.price) < toCents(best.price)) {
        best = { hotelId: hotel.hotelId, name: hotel.name, price: hotel.price, supplier: outcome.supplier };
      }
    }
  }
  return best;
}
