import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeServer } from '../scripts/server.ts';
import type { BatchResult } from '../scripts/refresh-ustry-testnet.ts';

test('HTTP authentication, fixed request shape, overlap, and results', async () => {
  const token = 'test-only-'.repeat(8);
  let calls = 0;
  let finish: (value: BatchResult) => void = () => {};
  const server = makeServer(token, () => {
    calls++;
    return new Promise(resolve => { finish = resolve; });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  assert(address && typeof address !== 'string');
  const url = `http://127.0.0.1:${address.port}/refresh`;
  const options = { method: 'POST', headers: { Authorization: `Bearer ${token}` } };
  try {
    assert.equal((await fetch(url, { method: 'POST' })).status, 401);
    assert.equal((await fetch(url)).status, 405);
    assert.equal((await fetch(url, { ...options, body: '{}' })).status, 400);
    assert.equal(calls, 0);
    const first = fetch(url, options);
    for (let i = 0; i < 100 && calls === 0; i++) await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(calls, 1);
    assert.equal((await fetch(url, options)).status, 409);
    finish({ ok: true, results: [{ asset: 'BTC', ok: true, tx: 'a'.repeat(64) }] });
    const response = await first;
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true, results: [{ asset: 'BTC', ok: true, tx: 'a'.repeat(64) }] });
  } finally {
    finish({ ok: false, results: [] });
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

test('rejects placeholder cron tokens with a safe configuration error', () => {
  assert.throws(() => makeServer('short'), /CRON_TOKEN/);
  assert.throws(() => makeServer('replace-'.padEnd(40, 'x')), /CRON_TOKEN/);
});
