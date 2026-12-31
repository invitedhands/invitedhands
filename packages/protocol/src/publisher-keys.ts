/**
 * The two public keys of whoever publishes, and null as long as there are none. Nobody edits this file:
 * `node tools/publisher.mjs keys` writes it.
 */
export const PUBLISHER_KEYS: { daily: string; paper: string } | null = {
  daily: 'z1ZsGmqGFG7+JOLKuZn0pqWQZuzdxnIV7n02XaY81uk=',
  paper: 'Eo34HvUO5jCv+YEULxJEIZRpnPTF12PDi7D5e4EXa4Q=',
};
