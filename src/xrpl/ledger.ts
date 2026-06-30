import { createHash } from 'node:crypto';
import { Client, Wallet, Payment, convertStringToHex } from 'xrpl';
import { config } from '../config';
import { keyVault } from '../util/keyvault';

export interface AuditRecord {
  tx_id: string;
  agent_id: string;
  vendor: string;
  amount: number;
  category: string;
  task_context?: string;
  timestamp: string;
}

export interface LedgerResult {
  tx_hash?: string;
  audit_hash: string;           // sha256 of the record — the only thing put on-chain
  ledger: 'xrpl-testnet' | 'simulated' | 'failed' | 'none';
  signer: 'agent' | 'platform' | 'none';
}

/** Canonical, stable hash of an audit record — the on-chain fingerprint. */
export function auditHash(rec: AuditRecord): string {
  const canonical = JSON.stringify([
    rec.tx_id, rec.agent_id, rec.vendor, rec.amount, rec.category, rec.task_context ?? '', rec.timestamp,
  ]);
  return createHash('sha256').update(canonical).digest('hex');
}

export interface ProvisionedWallet {
  address: string;
  seal: string;       // SEALED wallet seed (never the raw seed)
  funded: boolean;
}

/** Who signs an audit entry: the agent's own funded wallet, or the platform fallback. */
export interface Signer {
  address: string;
  seal?: string;      // SEALED wallet seed; opened only here, at signing time
  funded: boolean;
}

/**
 * On-chain audit trail on the XRPL testnet.
 *
 * Each agent gets its OWN funded wallet and signs its OWN audit entries — so the
 * record is cryptographically attributable to the agent that spent. Each approved
 * payment writes a 1-drop payment (agent → platform sink) with the details in a
 * memo, returning a real, explorer-verifiable tx hash.
 *
 * Fallback-first: if an agent's wallet couldn't be funded, the platform wallet
 * signs the entry instead (still on-chain). If XRPL is disabled or unreachable,
 * the entry degrades to a simulated record so the API never fails.
 */
class XrplLedger {
  private client?: Client;
  private platform?: Wallet; // platform fallback signer
  private sink?: Wallet; // shared destination for audit memos
  private ready = false;

  platformAddress(): string | undefined {
    return this.platform?.address;
  }

  sinkAddress(): string | undefined {
    return this.sink?.address;
  }

  async connect(): Promise<void> {
    if (!config.xrpl.enabled) {
      console.log('[xrpl] disabled — audit trail will be simulated');
      return;
    }
    try {
      this.client = new Client(config.xrpl.endpoint);
      await this.client.connect();
      this.platform = config.xrpl.auditSeed
        ? Wallet.fromSeed(config.xrpl.auditSeed)
        : (await this.client.fundWallet()).wallet;
      this.sink = config.xrpl.sinkSeed
        ? Wallet.fromSeed(config.xrpl.sinkSeed)
        : (await this.client.fundWallet()).wallet;
      this.ready = true;
      console.log(`[xrpl] connected — platform=${this.platform.address} sink=${this.sink.address}`);
    } catch (err) {
      console.warn('[xrpl] connect failed, falling back to simulated audit trail:', (err as Error).message);
      this.ready = false;
    }
  }

  /**
   * Provision an agent identity wallet and fund it on the testnet so it can sign
   * its own audit entries. Funding failures degrade gracefully (funded=false).
   */
  async provisionAgentWallet(): Promise<ProvisionedWallet> {
    const wallet = Wallet.generate();
    let funded = false;
    if (config.xrpl.enabled && this.ready && this.client) {
      try {
        await this.client.fundWallet(wallet);
        funded = true;
      } catch (err) {
        console.warn('[xrpl] agent wallet funding failed, will use platform signer:', (err as Error).message);
      }
    }
    // Seal the seed immediately — the raw seed never leaves this function.
    return { address: wallet.address, seal: keyVault.seal(wallet.seed!), funded };
  }

  /**
   * Write one audit record on-chain. Only a sha256 HASH of the record goes into
   * the memo — vendor/task context (potential PII) stay off the public ledger.
   * The full record lives in our database; anyone can later recompute the hash
   * to prove it matches the immutable on-chain fingerprint.
   *
   * Audit failure is first-class: 'simulated' means XRPL was intentionally off;
   * 'failed' means we tried and couldn't, so the row is flagged for reconciliation
   * rather than silently looking confirmed.
   */
  async record(signer: Signer, rec: AuditRecord): Promise<LedgerResult> {
    const hash = auditHash(rec);
    if (!config.xrpl.enabled) {
      return { audit_hash: hash, ledger: 'simulated', signer: 'none' };
    }
    if (!this.ready || !this.client || !this.sink) {
      return { audit_hash: hash, ledger: 'failed', signer: 'none' };
    }

    const useAgent = signer.funded && !!signer.seal;
    const wallet = useAgent ? Wallet.fromSeed(keyVault.open(signer.seal!)) : this.platform;
    if (!wallet) return { audit_hash: hash, ledger: 'failed', signer: 'none' };

    try {
      const payment: Payment = {
        TransactionType: 'Payment',
        Account: wallet.address,
        Destination: this.sink.address,
        Amount: '1', // 1 drop — the record is the memo hash, not the value
        Memos: [{ Memo: { MemoData: convertStringToHex(`agentpay:v1:${hash}`) } }],
      };
      const prepared = await this.client.autofill(payment);
      const signed = wallet.sign(prepared);
      const res = await this.client.submitAndWait(signed.tx_blob);
      const txHash = (res.result as { hash?: string }).hash ?? signed.hash;
      return { tx_hash: txHash, audit_hash: hash, ledger: 'xrpl-testnet', signer: useAgent ? 'agent' : 'platform' };
    } catch (err) {
      console.warn('[xrpl] record failed (flagged for reconciliation):', (err as Error).message);
      return { audit_hash: hash, ledger: 'failed', signer: 'none' };
    }
  }

  async disconnect(): Promise<void> {
    if (this.client?.isConnected()) await this.client.disconnect();
  }
}

export const ledger = new XrplLedger();
