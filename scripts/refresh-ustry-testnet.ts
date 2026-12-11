import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RefreshError, loadSettings } from './config.ts';
import type { Settings } from './config.ts';
import { fetchPrices, observation } from './prices.ts';
import { StellarOracle } from './stellar.ts';
export type AssetResult = {
  asset: string; ok: boolean; tx: string | null; raw?: string; providerUpdatedAt?: number; error?: string;
};
export type BatchResult = { ok: boolean; results: AssetResult[]; error?: string };
export const log = (message: string): void => console.log(`${new Date().toISOString()} ${message}`);
export const safeError = (error: unknown): string => error instanceof RefreshError
  ? error.message : 'provider or Stellar request failed; raw details suppressed';

export function verifyQuote(quote: any, timestamp: number, latest: number, price: string, freshness: number): number {
  if (String(quote?.price) !== price || String(quote?.timestamp) !== String(timestamp)) {
    throw new RefreshError('verification: returned price/timestamp mismatch');
  }
  const age = latest - timestamp;
  if (!Number.isSafeInteger(age) || age < 0 || age >= freshness) throw new RefreshError('verification: outside freshness window');
  return age;
}

export class Refresh {
  settings: Settings;
  oracle: StellarOracle;
  deadline: number;
  constructor(settings: Settings, oracle = new StellarOracle(settings)) {
    this.settings = settings;
    this.oracle = oracle;
    this.deadline = Date.now() + settings.runTimeout * 1000;
  }
  remaining(): number {
    const seconds = Math.floor((this.deadline - Date.now()) / 1000);
    if (seconds < 1) throw new RefreshError('batch: run timeout reached');
    return seconds;
  }
  async prices(): Promise<any> {
    return fetchPrices(this.settings, Math.min(this.settings.httpTimeout, this.remaining()));
  }
  async run(): Promise<BatchResult> {
    await this.oracle.checkNetwork();
    const thresholds = new Map<string, number>();
    for (const asset of this.settings.assets) {
      this.remaining();
      if (!thresholds.has(asset.oracle)) {
        const threshold = Number(await this.oracle.read(asset, 'get_staleness_threshold'));
        if (!Number.isSafeInteger(threshold) || threshold < 1) {
          throw new RefreshError('freshness: oracle threshold must be a positive integer');
        }
        thresholds.set(asset.oracle, threshold);
      }
    }
    const prices = await this.prices();
    const results: AssetResult[] = [];
    for (const asset of this.settings.assets) {
      let tx: string | null = null;
      try {
        this.remaining();
        const price = observation(prices, asset.coinId, asset.decimals, Math.floor(Date.now() / 1000), this.settings.maxAge);
        const timestamp = await this.oracle.latestTime();
        observation(prices, asset.coinId, asset.decimals, timestamp, this.settings.maxAge);
        await this.oracle.write(asset, price.raw, timestamp, this.deadline, hash => {
          tx = hash;
          log(`SIGNING testnet asset=${asset.name} source=coingecko raw=${price.raw} decimals=${asset.decimals} provider_updated_at=${price.updatedAt} timestamp=${timestamp} tx=${tx}`);
        });
        const quote = await this.oracle.read(asset, 'get_price_or_fail', { asset: asset.token });
        const freshness = Math.min(this.settings.freshness, thresholds.get(asset.oracle)!);
        const age = verifyQuote(quote, timestamp, await this.oracle.latestTime(), price.raw, freshness);
        if (!tx) throw new RefreshError('verification: missing transaction hash');
        results.push({ asset: asset.name, ok: true, tx, raw: price.raw, providerUpdatedAt: price.updatedAt });
        log(`OK testnet asset=${asset.name} source=coingecko raw=${price.raw} age=${age}s tx=${tx}`);
      } catch (error) {
        const message = safeError(error);
        results.push({ asset: asset.name, ok: false, tx, error: message });
        log(`FAIL testnet asset=${asset.name} ${message} tx=${tx ?? 'unavailable'}`);
      }
    }
    return { ok: results.every(r => r.ok), results };
  }
}

// One deployed instance owns this signer. No subprocesses, CLI, or filesystem locks.
let running = false;
export function isRunning(): boolean { return running; }
export async function runBatch(): Promise<BatchResult> {
  if (running) throw new RefreshError('overlap: another refresh is running');
  running = true;
  try { return await new Refresh(loadSettings()).run(); }
  catch (error) {
    const message = safeError(error);
    log(`FAIL ${message}`);
    return { ok: false, results: [], error: message };
  } finally { running = false; }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = await runBatch();
  log(`RESULT ${JSON.stringify(result)}`);
  process.exitCode = result.ok ? 0 : 1;
}
