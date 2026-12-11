import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Refresh, verifyQuote, safeError } from '../scripts/refresh-ustry-testnet.ts';
import { StellarOracle } from '../scripts/stellar.ts';
import { settings } from './helpers.ts';

test('verifies SDK bigint price, timestamp and freshness', () => {
  const quote = { price: 10823070n, timestamp: 100n };
  assert.equal(verifyQuote(quote, 100, 110, '10823070', 3600), 10);
  for (const [timestamp, latest] of [[101, 110], [100, 99], [100, 3700]]) {
    assert.throws(() => verifyQuote(quote, timestamp, latest, '10823070', 3600));
  }
});

test('raw SDK errors never expose signing credentials', () => {
  assert.equal(safeError(new Error('secret signing material')), 'provider or Stellar request failed; raw details suppressed');
});

test('rejects non-Testnet RPC before contract reads or writes', async () => {
  const sdk = new StellarOracle(settings());
  sdk.server.getNetwork = async () => ({ passphrase: 'Public Global Stellar Network ; September 2015' }) as any;
  sdk.read = async () => assert.fail('must not read the oracle');
  await assert.rejects(() => new Refresh(settings(), sdk).run(), /not Testnet/);
});

test('rejects an invalid oracle threshold before fetching prices', async () => {
  const config = settings();
  const sdk = new StellarOracle(config);
  sdk.checkNetwork = async () => {};
  sdk.read = async () => 0n;
  const refresh = new Refresh(config, sdk);
  refresh.prices = async () => assert.fail('must not fetch prices');
  await assert.rejects(() => refresh.run(), /positive integer/);
});
