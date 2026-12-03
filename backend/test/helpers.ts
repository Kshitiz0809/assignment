import { AddressInfo } from 'node:net';
import { Server } from 'node:http';
import express from 'express';
import { createSupplierRouter, SupplierRouterOptions } from '../src/suppliers/router';
import { Hotel, SearchInput } from '../src/shared/types';

export const SEARCH: SearchInput = { city: 'Paris', checkIn: '2030-05-01', checkOut: '2030-05-03' };

export const hotel = (hotelId: string, price: number, name = `Hotel ${hotelId}`): Hotel => ({ hotelId, name, price });

/** Starts the mock suppliers on a random port with short delays, for fast tests. */
export async function startSupplierServer(
  overrides: Partial<SupplierRouterOptions> = {},
): Promise<{ baseUrl: string; server: Server; close: () => Promise<void> }> {
  const app = express();
  app.use(
    createSupplierRouter({
      defaults: { A: 'normal', B: 'normal' },
      delays: { normalMs: [0, 5], delayMs: [50, 60], timeoutMs: 10_000 },
      ...overrides,
    }),
  );
  const server = await new Promise<Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const { port } = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    server,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

export async function waitFor(predicate: () => boolean, timeoutMs = 10_000, label = 'condition'): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) throw new Error(`Timed out waiting for ${label}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}
