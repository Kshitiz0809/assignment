import { Hotel, SupplierName } from '../shared/types';
import { nightsBetween } from '../shared/validation';

interface CatalogHotel {
  hotelId: string;
  name: string;
  /** Reference nightly rate in USD before supplier markup. */
  nightlyRate: number;
}

const CITY_HOTELS: Record<string, Array<[name: string, nightlyRate: number]>> = {
  delhi: [['The Imperial Residency', 210], ['Connaught Place Suites', 145], ['Lodhi Garden Inn', 120], ['Qutub View Hotel', 95]],
  mumbai: [['Marine Drive Palace', 260], ['Bandra Bay Hotel', 175], ['Colaba Heritage Stay', 130], ['Juhu Beach Resort', 190]],
  goa: [['Baga Sands Resort', 140], ['Panjim Riverside Hotel', 90], ['Palolem Palms', 115]],
  bangalore: [['Garden City Grand', 160], ['Indiranagar Lofts', 110], ['MG Road Business Hotel', 125]],
  paris: [['Hôtel Rive Gauche', 320], ['Le Petit Montmartre', 190], ['Marais Boutique Hotel', 240], ['Gare du Nord Inn', 150]],
  london: [['Thames Riverside Hotel', 300], ['Kensington Gardens Inn', 230], ['Shoreditch Lofts', 180]],
  'new york': [['Midtown Skyline Hotel', 350], ['Brooklyn Bridge Inn', 240], ['SoHo Loft Suites', 290]],
  tokyo: [['Shinjuku Sky Hotel', 220], ['Asakusa Ryokan', 160], ['Ginza Capsule Plus', 70]],
  dubai: [['Marina Tower Hotel', 280], ['Deira Creek Inn', 120], ['Jumeirah Sands Resort', 340]],
  singapore: [['Marina Bay Vista', 310], ['Little India Boutique', 140], ['Sentosa Cove Resort', 260]],
};

export const KNOWN_CITIES = Object.keys(CITY_HOTELS);

const slug = (s: string) => s.toLowerCase().normalize('NFD').replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');

/** Small deterministic string hash (FNV-1a), so prices are stable between calls. */
function hash(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

export function catalogFor(city: string): CatalogHotel[] {
  const key = city.trim().toLowerCase().replace(/\s+/g, ' ');
  return (CITY_HOTELS[key] ?? []).map(([name, nightlyRate]) => ({
    hotelId: `${slug(key)}-${slug(name)}`,
    name,
    nightlyRate,
  }));
}

/**
 * Each supplier prices the same hotels differently: a per-supplier, per-hotel adjustment
 * of -12%..+12%, applied to the nightly rate and multiplied by the number of nights.
 */
export function supplierHotels(supplier: SupplierName, city: string, checkIn: string, checkOut: string): Hotel[] {
  const nights = Math.max(1, nightsBetween(checkIn, checkOut));
  return catalogFor(city).map((h) => {
    const adjustment = ((hash(`${supplier}:${h.hotelId}`) % 2401) - 1200) / 10000; // -0.12 .. +0.12
    const price = Math.round(h.nightlyRate * (1 + adjustment) * nights * 100) / 100;
    return { hotelId: h.hotelId, name: h.name, price };
  });
}
