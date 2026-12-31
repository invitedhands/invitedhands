/**
 * Node.js before 24.15 prints a warning on every start, because we keep our locks in its own small database. Nobody who
 * reads it can do anything about it. Every other warning still appears. This has to run before the program is loaded.
 */
const listeners = process.listeners('warning');
process.removeAllListeners('warning');
process.on('warning', (warning) => {
  if (warning.name === 'ExperimentalWarning' && warning.message.startsWith('SQLite ')) return;
  for (const show of listeners) show.call(process, warning);
});
