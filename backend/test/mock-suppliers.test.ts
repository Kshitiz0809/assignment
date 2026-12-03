import express from 'express';
import request from 'supertest';
import { catalogFor, supplierHotels } from '../src/suppliers/catalog';
import { createSupplierRouter, SupplierRouterOptions } from '../src/suppliers/router';

function app(overrides: Partial<SupplierRouterOptions> = {}) {
  const a = express();
  a.use(
    createSupplierRouter({
      defaults: { A: 'normal', B: 'normal' },
      delays: { normalMs: [0, 0], delayMs: [30, 30], timeoutMs: 200 },
      ...overrides,
    }),
  );
  return a;
}

const query = { city: 'Paris', checkIn: '2030-05-01', checkOut: '2030-05-03' };

describe('mock supplier APIs', () => {
  it.each(['A', 'B'])('/supplier%s/hotels returns hotels with hotelId, name and price', async (s) => {
    const res = await request(app()).get(`/supplier${s}/hotels`).query(query).expect(200);
    expect(res.body.supplier).toBe(s);
    expect(res.body.hotels.length).toBeGreaterThan(0);
    for (const h of res.body.hotels) {
      expect(h).toEqual({ hotelId: expect.any(String), name: expect.any(String), price: expect.any(Number) });
    }
  });

  it('prices the same hotels differently per supplier, and stably', async () => {
    const a = supplierHotels('A', 'Paris', '2030-05-01', '2030-05-03');
    const b = supplierHotels('B', 'Paris', '2030-05-01', '2030-05-03');
    expect(a.map((h) => h.hotelId)).toEqual(b.map((h) => h.hotelId));
    expect(a.map((h) => h.price)).not.toEqual(b.map((h) => h.price));
    expect(supplierHotels('A', 'paris', '2030-05-01', '2030-05-03')).toEqual(a);
  });

  it('prices scale with the number of nights', () => {
    const one = supplierHotels('A', 'Goa', '2030-05-01', '2030-05-02')[0].price;
    const three = supplierHotels('A', 'Goa', '2030-05-01', '2030-05-04')[0].price;
    expect(three).toBeCloseTo(one * 3, 1);
  });

  it('returns an empty list for an unknown city', async () => {
    const res = await request(app()).get('/supplierA/hotels').query({ ...query, city: 'Atlantis' }).expect(200);
    expect(res.body.hotels).toEqual([]);
    expect(catalogFor('Atlantis')).toEqual([]);
  });

  it('simulates an empty response', async () => {
    const res = await request(app()).get('/supplierB/hotels').query({ ...query, behavior: 'empty' }).expect(200);
    expect(res.body.hotels).toEqual([]);
  });

  it('simulates a server error', async () => {
    await request(app()).get('/supplierA/hotels').query({ ...query, behavior: 'error' }).expect(500);
  });

  it('simulates delays', async () => {
    const start = Date.now();
    await request(app()).get('/supplierA/hotels').query({ ...query, behavior: 'delay' }).expect(200);
    expect(Date.now() - start).toBeGreaterThanOrEqual(25);
  });

  it('simulates a timeout (very slow response)', async () => {
    const start = Date.now();
    const res = await request(app()).get('/supplierA/hotels').query({ ...query, behavior: 'timeout' }).expect(200);
    expect(Date.now() - start).toBeGreaterThanOrEqual(190);
    expect(res.headers['x-mock-behavior']).toBe('timeout');
  });

  it('flaky: fails twice per request id, then succeeds', async () => {
    const a = app();
    const call = (id: string) =>
      request(a).get('/supplierA/hotels').query({ ...query, behavior: 'flaky' }).set('x-request-id', id);
    expect((await call('search-1')).status).toBe(500);
    expect((await call('search-1')).status).toBe(500);
    expect((await call('other-search')).status).toBe(500); // independent counter
    expect((await call('search-1')).status).toBe(200);
  });

  it('uses the configured default behaviour', async () => {
    await request(app({ defaults: { A: 'error', B: 'normal' } })).get('/supplierA/hotels').query(query).expect(500);
    await request(app({ defaults: { A: 'error', B: 'normal' } })).get('/supplierB/hotels').query(query).expect(200);
  });

  it('random picks a behaviour from the weighted list', async () => {
    const rolls = [0.99]; // weights: normal .45, delay .2, timeout .1, empty .1, error .1, flaky .05 -> 0.99 = flaky
    const res = await request(app({ random: () => rolls.shift() ?? 0 }))
      .get('/supplierA/hotels')
      .query({ ...query, behavior: 'random' });
    expect(res.headers['x-mock-behavior']).toBe('flaky');
  });

  it('rejects bad requests', async () => {
    await request(app()).get('/supplierA/hotels').query({ city: 'Paris' }).expect(400);
    await request(app()).get('/supplierA/hotels').query({ ...query, behavior: 'explode' }).expect(400);
  });
});
