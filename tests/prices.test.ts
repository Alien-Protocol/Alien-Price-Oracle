import { test } from 'node:test';
import assert from 'node:assert/strict';
import { environment, settingsFromValues } from '../scripts/config.ts';
import { encodePrice, fetchPrices, observation, parsePriceJson } from '../scripts/prices.ts';
import { Refresh } from '../scripts/refresh-ustry-testnet.ts';
import { StellarOracle } from '../scripts/stellar.ts';
import { settings, values, asset, second } from './helpers.ts';

test('JSON asset array replaces machine-specific config and rejects invalid entries', () => {
  const config = settings();
  assert.equal(config.assets.length, 2);
  assert.equal(config.assets[1].coinId, 'bitcoin');
  assert.equal(config.assets[1].decimals, 8);
  assert.equal(config.maxTxFeeXlm, 10);
  assert.equal(settings({ MAX_TX_FEE_XLM: '20' }).maxTxFeeXlm, 20);
  assert.throws(() => settings({ MAX_TX_FEE_XLM: '0' }), /numeric setting/);
  assert.throws(() => settings({ MAX_TX_FEE_XLM: '101' }), /numeric setting/);
  assert.throws(() => settings({ STELLAR_SECRET_KEY: '' }), /STELLAR_SECRET_KEY/);
  assert.throws(() => settings({ STELLAR_CLI: '/path' }), /unsupported/);
  assert.throws(() => settings({ ASSETS: JSON.stringify([asset, asset]) }), /unique/);
  assert.throws(() => settings({ ASSETS: '[]' }), /1–100/);
  assert.throws(() => settings({ ASSETS: JSON.stringify([{ ...asset, address: 'invalid' }]) }), /address/);
  assert.throws(() => settings({ COINGECKO_PLAN: 'pro' }), /key/);
});

test('deployment secrets override local dotenv without loading unrelated host variables', () => {
  const oldKey = process.env.STELLAR_SECRET_KEY;
  const oldOther = process.env.TEST_UNRELATED_HOST_SETTING;
  const oldCgKey = process.env.COINGECKO_API_KEY;
  const oldCgPlan = process.env.COINGECKO_PLAN;
  try {
    process.env.STELLAR_SECRET_KEY = values().STELLAR_SECRET_KEY;
    process.env.COINGECKO_API_KEY = '';
    process.env.COINGECKO_PLAN = 'public';
    process.env.TEST_UNRELATED_HOST_SETTING = 'not-app-config';
    const config = environment();
    assert.equal(config.STELLAR_SECRET_KEY, values().STELLAR_SECRET_KEY);
    assert.equal(config.TEST_UNRELATED_HOST_SETTING, undefined);
    settingsFromValues(config);
  } finally {
    if (oldKey === undefined) delete process.env.STELLAR_SECRET_KEY;
    else process.env.STELLAR_SECRET_KEY = oldKey;
    if (oldCgKey === undefined) delete process.env.COINGECKO_API_KEY;
    else process.env.COINGECKO_API_KEY = oldCgKey;
    if (oldCgPlan === undefined) delete process.env.COINGECKO_PLAN;
    else process.env.COINGECKO_PLAN = oldCgPlan;
    if (oldOther === undefined) delete process.env.TEST_UNRELATED_HOST_SETTING;
    else process.env.TEST_UNRELATED_HOST_SETTING = oldOther;
  }
});

test('decimal conversion preserves precision, rounds half up, and bounds i128', () => {
  const data = parsePriceJson('{"bitcoin":{"usd":51553.695147249666,"last_updated_at":1234}}');
  assert.equal(data.bitcoin.usd, '51553.695147249666');
  assert.equal(encodePrice(data.bitcoin.usd, 7), '515536951472');
  assert.equal(encodePrice('1.082307', 7), '10823070');
  assert.equal(encodePrice('1.00000005', 7), '10000001');
  assert.equal(encodePrice('1.25e-6', 9), '1250');
  assert.equal(encodePrice('9007199254740993', 0), '9007199254740993');
  for (const bad of ['0', '-1', 'NaN', 'Infinity', '1e-30', '1e100']) {
    assert.throws(() => encodePrice(bad, 7));
  }
});

test('missing, stale, future, and invalid provider values fail without a fallback', () => {
  const data = { coin: { usd: '2.5', last_updated_at: '1000' } };
  assert.equal(observation(data, 'coin', 7, 1100, 900).raw, '25000000');
  assert.throws(() => observation(data, 'missing', 7, 1100, 900));
  assert.throws(() => observation(data, 'coin', 7, 2000, 900));
  assert.throws(() => observation(data, 'coin', 7, 900, 900));
  assert.throws(() => observation({ coin: { usd: null, last_updated_at: '1000' } }, 'coin', 7, 1100, 900));
});

test('CoinGecko batches IDs, uses secret headers, and surfaces rate-limit failure safely', async () => {
  const config = settings({ COINGECKO_PLAN: 'demo', COINGECKO_API_KEY: 'test-secret' });
  const request = async (url: any, options: any) => {
    assert.equal(url.searchParams.get('ids'), 'etherfuse-ustry-2,bitcoin');
    assert.equal(url.searchParams.get('include_last_updated_at'), 'true');
    assert(!url.toString().includes('test-secret'));
    assert.equal(options.headers['x-cg-demo-api-key'], 'test-secret');
    assert.equal(options.redirect, 'error');
    return new Response('{"bitcoin":{"usd":123.45678901234567,"last_updated_at":1000}}');
  };
  const data = await fetchPrices(config, 2, request as typeof fetch);
  assert.equal(data.bitcoin.usd, '123.45678901234567');
  await assert.rejects(() => fetchPrices(config, 2, (async () => new Response('secret details', { status: 429 })) as typeof fetch), /HTTP 429/);
});

function fakeRefresh(prices: any) {
  const config = settings();
  const sdk = new StellarOracle(config);
  const writes: { token: string; price: string; timestamp: string }[] = [];
  sdk.checkNetwork = async () => {};
  sdk.latestTime = async () => Math.floor(Date.now() / 1000);
  sdk.write = async (asset, price, timestamp, _deadline, onHash) => {
    writes.push({ token: asset.token, price, timestamp: String(timestamp) });
    onHash(String(writes.length).repeat(64));
  };
  sdk.read = async (asset, name) => {
    if (name === 'get_staleness_threshold') return 43200n;
    const write = writes.find(w => w.token === asset.token)!;
    return { price: BigInt(write.price), timestamp: BigInt(write.timestamp) };
  };
  const refresh = new Refresh(config, sdk);
  refresh.prices = async () => prices;
  return { refresh, writes };
}

test('publishes independent live quotes for multiple assets and verifies every result', async () => {
  const last_updated_at = String(Math.floor(Date.now() / 1000));
  const { refresh, writes } = fakeRefresh({
    'etherfuse-ustry-2': { usd: '1.2345678', last_updated_at },
    bitcoin: { usd: '50000.12345678', last_updated_at },
  });
  const result = await refresh.run();
  assert.equal(result.ok, true);
  assert.deepEqual(writes.map(w => w.price), ['12345678', '5000012345678']);
  assert.equal(result.results.length, 2);
  assert.notEqual(result.results[0].tx, result.results[1].tx);
});

test('one unavailable asset is skipped; valid assets update and batch reports partial failure', async () => {
  const last_updated_at = String(Math.floor(Date.now() / 1000));
  const { refresh, writes } = fakeRefresh({ bitcoin: { usd: '50000', last_updated_at } });
  const result = await refresh.run();
  assert.equal(result.ok, false);
  assert.equal(writes.length, 1);
  assert.equal(result.results[0].ok, false);
  assert.equal(result.results[0].tx, null);
  assert.equal(result.results[1].ok, true);
});
