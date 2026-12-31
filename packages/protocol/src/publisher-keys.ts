/**
 * The two public keys of whoever publishes, and null as long as there are none. Nobody edits this file:
 * `node tools/publisher.mjs keys` writes it.
 */
export const PUBLISHER_KEYS: { daily: string; paper: string } | null = null;
