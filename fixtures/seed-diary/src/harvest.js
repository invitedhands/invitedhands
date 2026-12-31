const DAY = 24 * 60 * 60 * 1000;

/** The day on which something can be harvested, as `YYYY-MM-DD`. */
export function harvestDay(sown, days) {
  const start = Date.parse(`${sown}T00:00:00Z`);
  if (Number.isNaN(start)) throw new RangeError(`not a day: ${sown}`);
  return new Date(start + days * DAY).toISOString().slice(0, 10);
}
