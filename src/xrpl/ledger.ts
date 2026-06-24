import { Client, Wallet, Payment, convertStringToHex } from 'xrpl';
import { config } from '../config';

export interface AuditRecord {
  agent_id: string;
  vendor: string;
  amount: number;
  category: string;
  task_context?: string;
}

export interface LedgerResult {
  tx_hash?: string;
  ledger: 'xrpl-testnet' | 'simulated' | 'none';
}

/**
 * On-chain audit trail on the XRPL testnet.
 *
 * Design: each agent gets its own keypair (identity). The immutable audit
 * record is written by a single funded "audit" wallet sending 1 drop to a
 * "sink" wallet, with the payment details encoded in a memo. This yields a
 * real, explorer-verifiable tx hash per approved payment without funding a
 * separate faucet wallet for every agent.
 *
 * Fallback-first: if XRPL is disabled or unreachable, the trail degrades to
 * a simulated record so the product never fails to respond.
 */
class XrplLedger {
  private client?: Client;
  private audit?: Wallet;
  private sink?: Wallet;
  private ready = false;

  auditAddress(): string | undefined {
    return this.audit?.address;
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
      this.audit = config.xrpl.auditSeed
        ? Wallet.fromSeed(config.xrpl.auditSeed)
        : (await this.client.fundWallet()).wallet;
      this.sink = config.xrpl.sinkSeed
        ? Wallet.fromSeed(config.xrpl.sinkSeed)
        : (await this.client.fundWallet()).wallet;
      this.ready = true;
      console.log(`[xrpl] connected — audit=${this.audit.address} sink=${this.sink.address}`);
    } catch (err) {
      console.warn('[xrpl] connect failed, falling back to simulated audit trail:', (err as Error).message);
      this.ready = false;
    }
  }

  /** Generate a fresh agent identity wallet (address + seed). Not funded in the POC. */
  newAgentWallet(): { address: string; seed: string } {
    const w = Wallet.generate();
    return { address: w.address, seed: w.seed! };
  }

  /** Write one immutable on-chain audit record. Returns a real tx hash when live. */
  async record(rec: AuditRecord): Promise<LedgerResult> {
    if (!config.xrpl.enabled || !this.ready || !this.client || !this.audit || !this.sink) {
      return { ledger: 'simulated' };
    }
    try {
      const payment: Payment = {
        TransactionType: 'Payment',
        Account: this.audit.address,
        Destination: this.sink.address,
        Amount: '1', // 1 drop — the record is the memo, not the value
        Memos: [{ Memo: { MemoData: convertStringToHex(JSON.stringify(rec)) } }],
      };
      const prepared = await this.client.autofill(payment);
      const signed = this.audit.sign(prepared);
      const res = await this.client.submitAndWait(signed.tx_blob);
      const hash = (res.result as { hash?: string }).hash ?? signed.hash;
      return { tx_hash: hash, ledger: 'xrpl-testnet' };
    } catch (err) {
      console.warn('[xrpl] record failed, simulating:', (err as Error).message);
      return { ledger: 'simulated' };
    }
  }

  async disconnect(): Promise<void> {
    if (this.client?.isConnected()) await this.client.disconnect();
  }
}

export const ledger = new XrplLedger();
