import { Keypair, StrKey } from '@stellar/stellar-sdk';
import { settingsFromValues } from '../scripts/config.ts';
// Random throwaway key generated in memory; never funded, saved, or printed.
export const signer = Keypair.random();
export const oracle = 'CBTU75D5CP5QMUNEFNWMELOSK5XEFAG7JQT3OUTUTCBQCDIPJPCCYWMS';
export const asset = { symbol: 'USTRY', address: 'CCUGMX7HX6CH6T4XNPALQ7HCVU37RLUNHAYNSAIALTPFHFQVIRIHALBC', coingeckoId: 'etherfuse-ustry-2', decimals: 7 };
export const second = { symbol: 'BTC', address: StrKey.encodeContract(new Uint8Array(32).fill(1)), coingeckoId: 'bitcoin', decimals: 8 };
export function values(extra: Record<string,string> = {}) {
  return { STELLAR_SECRET_KEY: signer.secret(), ORACLE_ADDRESS: oracle, ASSETS: JSON.stringify([asset, second]), ...extra };
}
export const settings = (extra: Record<string,string> = {}) => settingsFromValues(values(extra));
