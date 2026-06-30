import { strict as assert } from 'node:assert';
import { createHash } from 'node:crypto';
import { Wallet } from 'xrpl';
import { LocalKeyVault } from '../src/util/keyvault';

/**
 * Key-custody tests. Proves wallet seeds are encrypted at rest: the sealed blob
 * never contains the seed, tampering/wrong-key is rejected, and the seed is
 * recoverable to the SAME XRPL signing identity. No network needed.
 */
const key = createHash('sha256').update('test-master-key').digest();
const vault = new LocalKeyVault(key);

let passed = 0;
function ok(cond: boolean, msg: string) {
  assert.ok(cond, msg);
  passed++;
  console.log(`  ✓ ${msg}`);
}

function main() {
  // round-trip
  const secret = 'sEdAVERYsecretSEEDvalue123456789';
  const sealed = vault.seal(secret);
  ok(vault.open(sealed) === secret, 'seal → open round-trips');
  ok(sealed.startsWith('v1:') && !sealed.includes(secret), 'sealed blob is ciphertext (does not contain the seed)');

  // non-determinism (random IV) — same input seals differently
  ok(vault.seal(secret) !== vault.seal(secret), 'sealing is non-deterministic (fresh IV each time)');

  // tampering is rejected by the GCM auth tag
  const tampered = sealed.slice(0, -4) + (sealed.endsWith('A') ? 'B==' : 'A==');
  assert.throws(() => vault.open(tampered), 'tampered ciphertext must throw');
  passed++;
  console.log('  ✓ tampered ciphertext is rejected');

  // a different master key cannot open it
  const otherVault = new LocalKeyVault(createHash('sha256').update('other-key').digest());
  assert.throws(() => otherVault.open(sealed), 'wrong key must throw');
  passed++;
  console.log('  ✓ a different master key cannot open the seal');

  // end-to-end custody: seal a real wallet seed, recover it, same signing identity
  const w = Wallet.generate();
  const recovered = Wallet.fromSeed(vault.open(vault.seal(w.seed!)));
  ok(recovered.address === w.address, 'sealed seed recovers the SAME XRPL address (signing key intact)');

  console.log(`\nAll ${passed} key-custody checks passed.`);
}

main();
