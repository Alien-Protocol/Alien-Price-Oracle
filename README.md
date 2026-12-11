# Stellar CoinGecko Oracle Updater

A deployable Node.js/TypeScript service that fetches USD prices from CoinGecko,
then updates Stellar **Testnet** oracles using `@stellar/stellar-sdk`. It signs
transactions directly with your private key. **No Stellar CLI, local identity
files, Python, Rust, curl, flock, or hardcoded prices are used.**

Use Node.js 22.18+ and deploy this as a long-running service:

```sh
npm ci
npm start
```

The included Dockerfile is an alternative; it installs only runtime dependencies
and excludes `.env` and local files from the image. Supply secrets through your
hosting platform. The server listens on `0.0.0.0:$PORT` (default 3000), with
`GET /health` for health checks. Public traffic must use your host's HTTPS URL.

Configure these four required environment variables:

| Variable | Value |
| --- | --- |
| `STELLAR_SECRET_KEY` | Secret seed (`S...`) of a funded, oracle-authorized Testnet account |
| `ORACLE_ADDRESS` | Default oracle contract address |
| `ASSETS` | JSON array of asset mappings, shown below |
| `API_TOKEN` | Random bearer token, at least 32 characters, required for `POST /refresh` |

`STELLAR_SECRET_KEY` is deliberately blank in the local `.env`. Set it securely
in your deployment's secret manager; don't send it in chat or commit it. The
caller/public address is derived from that key, so no separate caller or CLI
identity configuration is needed. The existing local HTTP token was preserved.

Deployment environment variables override an optional repository `.env`. The
local `.env` is git-ignored and owner-readable only; `.env.example` is a safe
template. No private key is embedded in source, passed to a subprocess, logged,
or returned by the HTTP API. The Docker image does not contain `.env`.

**Add coins by editing the asset array—no code changes:**

```json
[
  {
    "symbol": "USTRY",
    "address": "CCUGMX7HX6CH6T4XNPALQ7HCVU37RLUNHAYNSAIALTPFHFQVIRIHALBC",
    "coingeckoId": "etherfuse-ustry-2",
    "decimals": 7
  },
  {
    "symbol": "BTC",
    "address": "YOUR_STELLAR_TESTNET_BTC_CONTRACT",
    "coingeckoId": "bitcoin",
    "decimals": 7
  }
]
```

Set `ASSETS` to that JSON string in your host's environment settings. Replace the
BTC placeholder with your actual token contract before enabling it. Only USTRY
is configured in the provided `.env` and template. For a dotenv file, wrap the
JSON string in single quotes as shown in `.env.example`; do not include those
outer quotes in a deployment dashboard's variable value.

- `symbol` is a unique label for logs/results, not a price lookup key.
- `address` is the Stellar Testnet token whose oracle price you want to update.
- `coingeckoId` is the exact CoinGecko API ID of its underlying asset. Symbols
  can be ambiguous, and Testnet addresses are not CoinGecko listings, so this
  explicit mapping avoids updating a token with the wrong coin's price.
- `decimals` means oracle **price decimals**, default 7; valid range 0–18.
- Optional `oracle` overrides `ORACLE_ADDRESS` for that individual asset.

All oracles must support `set_price`, `get_price_or_fail`, and
`get_staleness_threshold`, authorize the signing account, and report a positive
threshold. The updater verifies quotes against the shorter of the oracle's
threshold and its own 3600-second limit. The SDK fetches the deployed contract
specification and encodes arguments by name, so argument order is not guessed.
Up to 100 assets are accepted. Edits are loaded per batch; hosting platforms may require a restart
to apply changed environment variables.

Optional configuration is intentionally small:

| Variable | Default |
| --- | --- |
| `PORT` | `3000` |
| `COINGECKO_PLAN` | `public` (no key); also supports `demo` or `pro` |
| `COINGECKO_API_KEY` | Empty in public mode; required for demo/pro |
| `STELLAR_RPC_URL` | `https://soroban-testnet.stellar.org` |
| `COINGECKO_MAX_AGE_SECONDS` | `900` |
| `RUN_TIMEOUT_SECONDS` | `1500` (25 minutes) |
| `MAX_TX_FEE_XLM` | `10` (integer, 1–100; per transaction) |

CoinGecko endpoint and authentication header are selected from the plan. API
keys go in headers, not URLs. If you set an API key, select `demo` or `pro`
according to that key; `public` mode requires an empty key. Provider redirects
are rejected. Stellar network passphrase is pinned to Testnet and checked before
any writes; mainnet is not supported. [CoinGecko simple price API](https://docs.coingecko.com/demo/reference/simple-price)
provides the prices and source timestamps. Data provided by
[CoinGecko](https://www.coingecko.com/en/api).

Each batch deduplicates the CoinGecko IDs into one request. It rejects missing,
nonpositive, future, or stale observations—there is no static-price fallback.
Prices are parsed without floating-point loss and scaled with BigInt, rounding
half up and checking the contract's i128 range. Provider age is rechecked for
each asset. The on-chain timestamp uses Testnet's latest ledger `closeTime`;
results retain CoinGecko's separate source update timestamp.

For each valid quote, the SDK loads the source account, simulates/prepares the
transaction, signs with the private key, submits, waits for confirmation, then
verifies the stored price and timestamp using `get_price_or_fail`. Transactions
have 120-second timebounds and a configurable 10 XLM maximum simulated fee. RPC/provider
requests time out after 25 seconds; confirmation polling lasts up to 120 seconds.
The total budget stops new work when exhausted, while an in-flight RPC can take
up to its own timeout to finish. A timed-out submission may still land; inspect
the returned hash before retrying. There are no automatic submission retries.

Assets update sequentially, with one result and hash per asset. Batches are
**not atomic**: successful writes remain even if another asset fails. Any asset
failure makes the overall result fail, while remaining valid assets are attempted.
Global configuration/network/provider errors stop the batch before submissions.

**Manually refresh all configured assets** with one authenticated request:

```sh
curl -X POST https://YOUR_HOST/refresh \
  -H "Authorization: Bearer YOUR_API_TOKEN"
```

The request body must be empty. It refreshes every asset in `ASSETS`; no
scheduler is required. `200` means all assets verified; `401` means
the token is invalid; `409` means another batch is running; `502` means refresh
failure. Response example:

```json
{"ok":true,"results":[{"asset":"USTRY","ok":true,"tx":"<hash>","raw":"<live scaled price>","providerUpdatedAt":1796299909}]}
```

Deploy **one replica/worker for this signing account**. An in-process guard blocks
overlapping HTTP batches; it is not a distributed lock. Multiple replicas,
separate manual processes, or overlapping deployments require an external shared
lock/queue before sharing the account. Use a persistent Node service with enough
request runtime, not a short-lived static/serverless handler. If the caller
disconnects, the batch continues while the service remains alive. Monitor logs
and hashes before retrying.

Tests use generated throwaway keys and mocked RPC, never real credentials:

```sh
npm test
```

The SDK dependency is pinned in `package-lock.json`. Read-only live SDK checks
confirmed the deployed Testnet interface and threshold. A live SDK-signed refresh
requires you to supply the authorized `STELLAR_SECRET_KEY`.
