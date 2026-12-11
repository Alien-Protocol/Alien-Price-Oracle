import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Account, contract, scValToNative } from '@stellar/stellar-sdk';
import { StellarOracle } from '../scripts/stellar.ts';
import { settings, signer, oracle } from './helpers.ts';

function sdkFixture() {
  const sdk = new StellarOracle(settings());
  const entries = JSON.parse(readFileSync(new URL('./fixtures/oracle-spec.json', import.meta.url), 'utf8'));
  sdk.specs.set(oracle, new contract.Spec(entries));
  sdk.server.getAccount = async () => new Account(signer.publicKey(), '123');
  return sdk;
}

test('SDK encodes deployed argument order, signs with the private key, and confirms submission', async () => {
  const sdk = sdkFixture();
  let hash: string | undefined;
  sdk.server.prepareTransaction = async tx => {
    Object.defineProperty(tx, 'fee', { value: '20000000' }); // Simulate a 2 XLM resource fee.
    return tx as any;
  }; // RPC simulated; real SDK envelope/signing.
  sdk.server.sendTransaction = async (tx: any) => {
    assert.equal(tx.source, signer.publicKey());
    assert.equal(tx.sequence, '124');
    const args = tx.operations[0].func.invokeContract.args.map(scValToNative);
    assert.deepEqual(args, [signer.publicKey(), settings().assets[0].token, 10823070n, 1234n]);
    assert.equal(tx.signatures.length, 1);
    assert(signer.verify(tx.hash(), tx.signatures[0].signature.toXdrObject()));
    assert.equal(hash, Buffer.from(tx.hash()).toString('hex'));
    return { status: 'PENDING', hash } as any;
  };
  sdk.server.getTransaction = async () => ({ status: 'SUCCESS' }) as any;
  await sdk.write(settings().assets[0], '10823070', 1234, Date.now() + 10000, value => { hash = value; });
  assert.match(hash!, /^[a-f0-9]{64}$/);
});

test('SDK rejects failed transactions and preserves the computed hash', async () => {
  const sdk = sdkFixture();
  sdk.server.prepareTransaction = async tx => tx as any;
  sdk.server.sendTransaction = async () => ({ status: 'PENDING' }) as any;
  sdk.server.getTransaction = async () => ({ status: 'FAILED' }) as any;
  let hash: string | undefined;
  await assert.rejects(() => sdk.write(settings().assets[0], '100', 1234, Date.now() + 10000, value => { hash = value; }), /failed on chain/);
  assert.match(hash!, /^[a-f0-9]{64}$/);
});

test('expired batch cannot sign or send another transaction', async () => {
  const sdk = sdkFixture();
  sdk.server.prepareTransaction = async tx => tx as any;
  sdk.server.sendTransaction = async () => assert.fail('must not submit');
  await assert.rejects(() => sdk.write(settings().assets[0], '100', 1234, 0, () => assert.fail('must not sign')), /deadline/);
});

test('fee cap rejects an expensive simulation and reports its fee', async () => {
  const sdk = sdkFixture();
  sdk.server.prepareTransaction = async () => ({ fee: '100000001' }) as any;
  sdk.server.sendTransaction = async () => assert.fail('must not submit');
  await assert.rejects(
    () => sdk.write(settings().assets[0], '100', 1234, Date.now() + 10000, () => assert.fail('must not sign')),
    /10\.0000001 XLM exceeds 10 XLM limit/,
  );
});
