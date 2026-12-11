import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';
import { Keypair, Networks, StrKey } from '@stellar/stellar-sdk';

export const PASSPHRASE = Networks.TESTNET;
export class RefreshError extends Error {}
export type Asset = { name: string; token: string; coinId: string; decimals: number; oracle: string };
export type Settings = {
  secretKey: string; rpc: string; freshness: number; httpTimeout: number; runTimeout: number; maxTxFeeXlm: number;
  cgBase: string; cgKey: string; cgHeader: string; maxAge: number; assets: Asset[];
};
const KEYS = ['STELLAR_SECRET_KEY', 'ORACLE_ADDRESS', 'ASSETS', 'API_TOKEN', 'PORT',
  'STELLAR_RPC_URL', 'COINGECKO_PLAN', 'COINGECKO_API_KEY', 'COINGECKO_MAX_AGE_SECONDS', 'RUN_TIMEOUT_SECONDS', 'MAX_TX_FEE_XLM'];

export function environment(): Record<string, string> {
  const path = fileURLToPath(new URL('../.env', import.meta.url));
  const local = existsSync(path) ? parseEnv(readFileSync(path, 'utf8')) : {};
  // Deployment secrets take precedence; unrelated host environment is ignored.
  for (const key of KEYS) if (process.env[key] !== undefined) local[key] = process.env[key]!;
  return local;
}

function positive(value: string | undefined, fallback: number, max: number): number {
  const n = value === undefined ? fallback : Number(value);
  if (!Number.isSafeInteger(n) || n < 1 || n > max) throw new RefreshError('config: invalid numeric setting');
  return n;
}

export function settingsFromValues(v: Record<string, string>): Settings {
  if (Object.keys(v).some(key => !KEYS.includes(key))) throw new RefreshError('config: unsupported .env key; see .env.example');
  const secretKey = v.STELLAR_SECRET_KEY ?? '';
  try { Keypair.fromSecret(secretKey); }
  catch { throw new RefreshError('config: set STELLAR_SECRET_KEY to the authorized Testnet account secret in deployment secrets'); }
  const oracle = v.ORACLE_ADDRESS ?? '';
  if (!StrKey.isValidContract(oracle)) throw new RefreshError('config: invalid ORACLE_ADDRESS');
  let raw: any;
  try { raw = JSON.parse(v.ASSETS ?? ''); }
  catch { throw new RefreshError('config: ASSETS must be a JSON array'); }
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 100) throw new RefreshError('config: ASSETS must contain 1–100 entries');
  const seen = new Set<string>();
  const names = new Set<string>();
  const assets = raw.map((a: any): Asset => {
    if (!a || typeof a !== 'object' || Array.isArray(a) || Object.keys(a).some(k => !['symbol', 'address', 'coingeckoId', 'decimals', 'oracle'].includes(k))) {
      throw new RefreshError('config: invalid asset entry');
    }
    const name = a.symbol;
    const token = a.address;
    const coinId = a.coingeckoId;
    const decimals = a.decimals ?? 7;
    const assetOracle = a.oracle ?? oracle;
    if (typeof name !== 'string' || !/^[A-Za-z0-9_-]{1,32}$/.test(name) || names.has(name)) throw new RefreshError('config: symbols must be unique short labels');
    if (typeof token !== 'string' || !StrKey.isValidContract(token) || !StrKey.isValidContract(assetOracle)) throw new RefreshError('config: invalid asset/oracle contract address');
    if (typeof coinId !== 'string' || !/^[a-z0-9][a-z0-9-]{0,127}$/.test(coinId)) throw new RefreshError('config: each asset needs an exact CoinGecko ID');
    if (!Number.isInteger(decimals) || decimals < 0 || decimals > 18) throw new RefreshError('config: decimals must be 0–18');
    const key = `${assetOracle}:${token}`;
    if (seen.has(key)) throw new RefreshError('config: duplicate oracle/token mapping');
    names.add(name); seen.add(key);
    return { name, token, coinId, decimals, oracle: assetOracle };
  });
  const rpc = v.STELLAR_RPC_URL || 'https://soroban-testnet.stellar.org';
  try {
    const url = new URL(rpc);
    if (url.protocol !== 'https:' || url.username || url.password || url.hash || url.search) throw new Error();
  } catch { throw new RefreshError('config: RPC must be HTTPS without embedded credentials'); }
  const plan = v.COINGECKO_PLAN || 'public';
  if (!['public', 'demo', 'pro'].includes(plan)) throw new RefreshError('config: CoinGecko plan must be public, demo, or pro');
  const cgKey = v.COINGECKO_API_KEY ?? '';
  if ((plan !== 'public' && !cgKey) || (plan === 'public' && cgKey) || /[\r\n]/.test(cgKey)) throw new RefreshError('config: demo/pro require a key; public requires an empty key');
  return {
    secretKey, rpc, assets, freshness: 3600, httpTimeout: 25,
    runTimeout: positive(v.RUN_TIMEOUT_SECONDS, 1500, 86400),
    maxTxFeeXlm: positive(v.MAX_TX_FEE_XLM, 10, 100),
    maxAge: positive(v.COINGECKO_MAX_AGE_SECONDS, 900, 86400),
    cgBase: plan === 'pro' ? 'https://pro-api.coingecko.com/api/v3' : 'https://api.coingecko.com/api/v3',
    cgKey, cgHeader: plan === 'pro' ? 'x-cg-pro-api-key' : 'x-cg-demo-api-key',
  };
}

export function settingsFromText(text: string): Settings { return settingsFromValues(parseEnv(text)); }
export function loadSettings(): Settings { return settingsFromValues(environment()); }
