#!/usr/bin/env node
import './quiet.ts';

const [{ main }, { systemDeps }] = await Promise.all([import('./main.ts'), import('./system-deps.ts')]);

// Closing the reader of a pipe, as in `history | head`, is not an error.
process.stdout.on('error', (error: NodeJS.ErrnoException) => process.exit(error.code === 'EPIPE' ? 0 : 1));

process.exitCode = await main(process.argv.slice(2), systemDeps());
