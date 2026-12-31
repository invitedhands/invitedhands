import { requireOrigin } from './config.ts';
import { readKeyFile } from './node.ts';
import { askAsOperator, requestFrom } from './operate.ts';

/**
 * Sends one operator request, signed with the operator's own key. There is no admin password.
 * Usage: node src/admin.ts <origin> <operator key file> metrics
 */

const [origin, keyFile, ...words] = process.argv.slice(2);
try {
  if (!origin || !keyFile || words.length === 0)
    throw new Error('Usage: node src/admin.ts <origin> <operator key file> <action> [name=value ...]');
  const { ok, text } = await askAsOperator(
    requireOrigin(origin),
    await readKeyFile(keyFile),
    requestFrom(words),
  );
  console.log(text);
  if (!ok) process.exitCode = 1;
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
