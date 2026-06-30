import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { config } from '../config';

/**
 * Custody boundary for agent signing keys. The rest of the app holds only a
 * SEALED (encrypted) blob; the raw wallet seed exists in cleartext only inside
 * `open()`, transiently, at signing time — never in the database.
 *
 * Production: a KmsKeyVault implements this same interface where the master key
 * lives in a KMS/HSM and `open()` calls KMS to unwrap — the app never holds the
 * master key. The LocalKeyVault below is the dev/POC implementation and protects
 * against DB-only exposure (stolen backups, replicas, SQL-injection dumps).
 */
export interface KeyVault {
  seal(plaintext: string): string;
  open(sealed: string): string;
}

/** AES-256-GCM. Serialized as `v1:<iv_b64>:<tag_b64>:<ciphertext_b64>`. */
export class LocalKeyVault implements KeyVault {
  constructor(private masterKey: Buffer) {
    if (masterKey.length !== 32) throw new Error('master key must be 32 bytes');
  }

  seal(plaintext: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.masterKey, iv);
    const ct = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return `v1:${iv.toString('base64')}:${tag.toString('base64')}:${ct.toString('base64')}`;
  }

  open(sealed: string): string {
    const [version, ivB64, tagB64, ctB64] = sealed.split(':');
    if (version !== 'v1' || !ivB64 || !tagB64 || !ctB64) {
      throw new Error('malformed sealed key');
    }
    const decipher = createDecipheriv('aes-256-gcm', this.masterKey, Buffer.from(ivB64, 'base64'));
    decipher.setAuthTag(Buffer.from(tagB64, 'base64')); // auth tag → tampering throws
    return Buffer.concat([decipher.update(Buffer.from(ctB64, 'base64')), decipher.final()]).toString('utf8');
  }
}

export const keyVault: KeyVault = new LocalKeyVault(config.masterKey);
