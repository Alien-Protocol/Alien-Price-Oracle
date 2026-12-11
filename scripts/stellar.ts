import { Contract, Keypair, TransactionBuilder, contract, rpc, scValToNative } from '@stellar/stellar-sdk';
import { setTimeout as sleep } from 'node:timers/promises';
import { PASSPHRASE, RefreshError } from './config.ts';
import type { Asset, Settings } from './config.ts';

export class StellarOracle {
  server: rpc.Server;
  signer: Keypair;
  maxTxFeeXlm: number;
  specs = new Map<string, contract.Spec>();
  constructor(settings: Settings) {
    this.server = new rpc.Server(settings.rpc, { timeout: settings.httpTimeout * 1000 });
    this.signer = Keypair.fromSecret(settings.secretKey);
    this.maxTxFeeXlm = settings.maxTxFeeXlm;
  }
  async checkNetwork(): Promise<void> {
    if ((await this.server.getNetwork()).passphrase !== PASSPHRASE) throw new RefreshError('network: RPC is not Testnet');
  }
  async latestTime(): Promise<number> {
    const timestamp = Number((await this.server.getLatestLedger()).closeTime);
    if (!Number.isSafeInteger(timestamp) || timestamp <= 0) throw new RefreshError('RPC: invalid ledger closeTime');
    return timestamp;
  }
  async spec(oracle: string): Promise<contract.Spec> {
    let spec = this.specs.get(oracle);
    if (!spec) {
      spec = contract.Spec.fromWasm(await this.server.getContractWasmByContractId(oracle));
      this.specs.set(oracle, spec);
    }
    return spec;
  }
  async build(asset: Asset, method: string, args: Record<string, unknown>) {
    // Use named arguments and the deployed spec so parameter order is never guessed.
    const spec = await this.spec(asset.oracle);
    const account = await this.server.getAccount(this.signer.publicKey());
    return new TransactionBuilder(account, { fee: '100', networkPassphrase: PASSPHRASE })
      .addOperation(new Contract(asset.oracle).call(method, ...spec.funcArgsToScVals(method, args)))
      .setTimeout(120).build();
  }
  async read(asset: Asset, method: string, args: Record<string, unknown> = {}): Promise<any> {
    const result = await this.server.simulateTransaction(await this.build(asset, method, args));
    if (!rpc.Api.isSimulationSuccess(result) || !result.result) throw new RefreshError(`oracle: ${method} simulation failed`);
    return scValToNative(result.result.retval);
  }
  async write(asset: Asset, price: string, timestamp: number, deadline: number, onHash: (hash: string) => void): Promise<void> {
    const raw = await this.build(asset, 'set_price', {
      asset: asset.token, caller: this.signer.publicKey(), price: BigInt(price), timestamp: BigInt(timestamp),
    });
    const tx = await this.server.prepareTransaction(raw);
    const fee = BigInt(tx.fee);
    if (fee > BigInt(this.maxTxFeeXlm) * 10_000_000n) {
      const xlm = `${fee / 10_000_000n}.${String(fee % 10_000_000n).padStart(7, '0')}`;
      throw new RefreshError(`transaction: simulated fee ${xlm} XLM exceeds ${this.maxTxFeeXlm} XLM limit`);
    }
    if (Date.now() >= deadline) throw new RefreshError('batch: deadline reached before signing');
    tx.sign(this.signer);
    const hash = Buffer.from(tx.hash()).toString('hex');
    onHash(hash); // Available even when submission times out or response is lost.
    const sent = await this.server.sendTransaction(tx);
    if (!['PENDING', 'DUPLICATE'].includes(sent.status)) throw new RefreshError(`transaction: submission status ${sent.status}`);
    const expires = Math.min(deadline, Date.now() + 120_000);
    while (Date.now() < expires) {
      const result = await this.server.getTransaction(hash);
      if (result.status === rpc.Api.GetTransactionStatus.SUCCESS) return;
      if (result.status === rpc.Api.GetTransactionStatus.FAILED) throw new RefreshError('transaction: failed on chain');
      await sleep(Math.min(2000, Math.max(1, expires - Date.now())));
    }
    throw new RefreshError('transaction: confirmation timeout; inspect hash before retrying');
  }
}
