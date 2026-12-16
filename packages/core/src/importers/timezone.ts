/**
 * Convert a local wall-clock time in an IANA time zone to epoch milliseconds, DST-aware.
 * e.g. ("2024-09-15", 9 * 3600, "America/Toronto") → 2024-09-15T13:00:00Z
 */
export function localTimeToEpochMs(date: string, secondsOfDay: number, timeZone: string): number {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!match) throw new RangeError(`Invalid date (expected YYYY-MM-DD): ${date}`);
  const [, y, m, d] = match;
  const naiveUtc = Date.UTC(Number(y), Number(m) - 1, Number(d)) + Math.round(secondsOfDay * 1000);
  // Two passes handle times near a DST change.
  let result = naiveUtc - zoneOffsetMs(naiveUtc, timeZone);
  result = naiveUtc - zoneOffsetMs(result, timeZone);
  return result;
}

/** Offset of `timeZone` from UTC at instant `epochMs`, in ms (Toronto in summer → -4h). */
export function zoneOffsetMs(epochMs: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(new Date(epochMs));
  const get = (type: string) => Number(parts.find((p) => p.type === type)!.value);
  const asUtc = Date.UTC(
    get('year'),
    get('month') - 1,
    get('day'),
    get('hour'),
    get('minute'),
    get('second'),
  );
  return asUtc - (epochMs - (epochMs % 1000));
}
