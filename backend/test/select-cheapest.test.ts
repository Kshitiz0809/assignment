import { selectCheapest } from '../src/shared/select-cheapest';
import { SupplierOutcome } from '../src/shared/types';
import { hotel } from './helpers';

const outcome = (supplier: 'A' | 'B', hotels = [hotel('x', 100)]): SupplierOutcome => ({
  supplier,
  status: hotels.length ? 'ok' : 'empty',
  hotels,
});

describe('selectCheapest', () => {
  it('returns Supplier A when A is cheaper', () => {
    expect(selectCheapest([outcome('A', [hotel('a1', 90)]), outcome('B', [hotel('b1', 120)])])).toEqual({
      hotelId: 'a1',
      name: 'Hotel a1',
      price: 90,
      supplier: 'A',
    });
  });

  it('returns Supplier B when B is cheaper', () => {
    expect(selectCheapest([outcome('A', [hotel('a1', 150)]), outcome('B', [hotel('b1', 120)])])?.supplier).toBe('B');
  });

  it('picks Supplier A deterministically when both have the same rate', () => {
    const result = selectCheapest([outcome('A', [hotel('same', 100)]), outcome('B', [hotel('same', 100)])]);
    expect(result).toMatchObject({ supplier: 'A', hotelId: 'same', price: 100 });
  });

  it('treats prices equal to the cent as a tie (float noise does not flip the winner)', () => {
    const result = selectCheapest([outcome('A', [hotel('a', 0.1 + 0.2)]), outcome('B', [hotel('b', 0.3)])]);
    expect(result?.supplier).toBe('A');
  });

  it('on a tie within one supplier keeps the hotel listed first', () => {
    expect(selectCheapest([outcome('A', [hotel('first', 80), hotel('second', 80)])])?.hotelId).toBe('first');
  });

  it('finds the cheapest hotel anywhere in either list', () => {
    const result = selectCheapest([
      outcome('A', [hotel('a1', 300), hotel('a2', 210), hotel('a3', 250)]),
      outcome('B', [hotel('b1', 280), hotel('b2', 205.5), hotel('b3', 400)]),
    ]);
    expect(result).toMatchObject({ hotelId: 'b2', price: 205.5, supplier: 'B' });
  });

  it('uses the available result when one supplier is empty', () => {
    expect(selectCheapest([outcome('A', []), outcome('B', [hotel('b1', 99)])])?.supplier).toBe('B');
    expect(selectCheapest([outcome('A', [hotel('a1', 99)]), outcome('B', [])])?.supplier).toBe('A');
  });

  it('returns null when every supplier is empty', () => {
    expect(selectCheapest([outcome('A', []), outcome('B', [])])).toBeNull();
    expect(selectCheapest([])).toBeNull();
  });

  it('ignores hotels with invalid prices', () => {
    const result = selectCheapest([
      outcome('A', [hotel('neg', -5), hotel('nan', NaN), hotel('inf', Infinity), hotel('ok', 50)]),
    ]);
    expect(result?.hotelId).toBe('ok');
  });
});
