import { writeFileSync } from 'node:fs';
import { generateKey } from '@invitedhands/protocol';

/** Creates a key file that only its owner can read. Usage: node src/keygen.ts <new file> */

const path = process.argv[2];
if (!path) {
  console.error('Usage: node src/keygen.ts <new file>');
  process.exitCode = 1;
} else {
  const { exported, key } = await generateKey();
  // `wx` refuses to replace an existing key.
  writeFileSync(path, `${JSON.stringify(exported, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
  console.log(`Private key written to ${path}. Keep it secret.`);
  console.log(`Public key: ${exported.publicKey}`);
  console.log(`Id:         ${key.deviceId}`);
}
