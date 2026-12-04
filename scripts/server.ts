import { createHash, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { environment, RefreshError, settingsFromValues } from './config.ts';
import { isRunning, log, runBatch } from './refresh-ustry-testnet.ts';
import type { BatchResult } from './refresh-ustry-testnet.ts';

type Runner = () => Promise<BatchResult>;
export function makeServer(token: string, runner: Runner = runBatch) {
  if (token.length < 32 || token.startsWith('replace-')) {
    throw new RefreshError('config: CRON_TOKEN must be at least 32 characters and must not start with replace-');
  }
  const expected = createHash('sha256').update(`Bearer ${token}`).digest();
  let busy = false;
  const server = createServer(async (req, res) => {
    const reply = (status: number, body: object) => {
      res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', Connection: 'close' });
      res.end(JSON.stringify(body));
    };
    if (req.url === '/health' && req.method === 'GET') return reply(200, { ok: true });
    if (req.url !== '/refresh') return reply(404, { error: 'not_found' });
    if (req.method !== 'POST') return reply(405, { error: 'use_POST' });
    const supplied = createHash('sha256').update(req.headers.authorization ?? '').digest();
    if (!timingSafeEqual(expected, supplied)) return reply(401, { error: 'unauthorized' });
    if (req.headers['transfer-encoding'] || (req.headers['content-length'] && req.headers['content-length'] !== '0')) {
      return reply(400, { error: 'body_not_allowed' });
    }
    if (busy || isRunning()) return reply(409, { error: 'refresh_in_progress' });
    busy = true;
    try {
      const result = await runner();
      reply(result.ok ? 200 : 502, result);
    } catch { reply(502, { ok: false, results: [], error: 'refresh_failed' }); }
    finally { busy = false; }
  });
  server.headersTimeout = 10000;
  server.requestTimeout = 15000;
  server.keepAliveTimeout = 5000;
  return server;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const config = environment();
    settingsFromValues(config);
    const port = Number(config.PORT ?? 3000);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new RefreshError('config: PORT must be an integer from 1 to 65535');
    }
    const server = makeServer(config.CRON_TOKEN ?? '');
    server.on('error', () => { log('FAIL HTTP server could not listen'); process.exitCode = 1; });
    server.listen(port, '0.0.0.0', () => log('READY authenticated POST /refresh'));
  } catch (error) {
    log(error instanceof RefreshError ? `FAIL ${error.message}` : 'FAIL server initialization failed');
    process.exitCode = 1;
  }
}
