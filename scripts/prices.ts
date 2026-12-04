import { RefreshError } from './config.ts';
import type { Settings } from './config.ts';

// Preserve the API's decimal tokens instead of rounding them through JS Number.
export function parsePriceJson(raw: string): any {
  return JSON.parse(raw.replace(/("(?:[^"\\]|\\.)*")|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/g,
    (match, quoted, number) => quoted ?? JSON.stringify(number)));
}

export function encodePrice(value: string, decimals: number): string {
  if (typeof value !== 'string' || value.length > 128) throw new RefreshError('provider: invalid USD price');
  const match = /^(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(value);
  if (!match || !Number.isInteger(decimals) || decimals < 0 || decimals > 18) throw new RefreshError('provider: invalid USD price');
  const exponent = Number(match[3] ?? 0);
  if (!Number.isInteger(exponent) || Math.abs(exponent) > 200) throw new RefreshError('provider: price exponent out of range');
  const fraction = match[2] ?? '';
  let scaled = BigInt(match[1] + fraction);
  const shift = decimals + exponent - fraction.length;
  if (shift >= 0) scaled *= 10n ** BigInt(shift);
  else {
    const divisor = 10n ** BigInt(-shift);
    scaled = (scaled + divisor / 2n) / divisor; // Round half up, exactly.
  }
  if (scaled <= 0n || scaled > (1n << 127n) - 1n) throw new RefreshError('provider: price is zero or outside i128 range');
  return scaled.toString();
}

export function observation(data: any, coinId: string, decimals: number, now: number, maxAge: number) {
  const quote = data?.[coinId];
  const updatedAt = Number(quote?.last_updated_at);
  if (!Number.isSafeInteger(updatedAt) || updatedAt <= 0 || updatedAt > now + 30 || now - updatedAt > maxAge) {
    throw new RefreshError('provider: missing, stale, or future quote timestamp');
  }
  return { raw: encodePrice(quote?.usd, decimals), updatedAt };
}

export async function fetchPrices(settings: Settings, timeoutSeconds: number, request = fetch): Promise<any> {
  const url = new URL(`${settings.cgBase}/simple/price`);
  url.search = new URLSearchParams({ ids: [...new Set(settings.assets.map(a => a.coinId))].join(','),
    vs_currencies: 'usd', include_last_updated_at: 'true', precision: 'full' }).toString();
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (settings.cgKey) headers[settings.cgHeader] = settings.cgKey;
  try {
    const response = await request(url, { headers, redirect: 'error', signal: AbortSignal.timeout(timeoutSeconds * 1000) });
    if (!response.ok) throw new RefreshError(`provider: CoinGecko HTTP ${response.status}`);
    if (!response.body) throw new RefreshError('provider: empty response');
    const reader = response.body.getReader();
    let raw = '';
    let size = 0;
    const decoder = new TextDecoder();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > 2 * 1024 * 1024) { await reader.cancel(); throw new RefreshError('provider: response too large'); }
      raw += decoder.decode(value, { stream: true });
    }
    raw += decoder.decode();
    return parsePriceJson(raw);
  } catch (error) {
    if (error instanceof RefreshError) throw error;
    throw new RefreshError('provider: CoinGecko request failed, timed out, or returned invalid JSON');
  }
}
