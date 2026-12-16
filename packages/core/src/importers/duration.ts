/**
 * Parse a displayed race duration into milliseconds.
 * Accepts "ss", "ss.d", "m:ss", "mm:ss.d", "h:mm:ss", "h:mm:ss.ddd", with an optional
 * trailing rank like "8:20(3)" or "8:20 (3)". Returns null for blanks or non-times.
 */
export function parseDurationMs(text: string | null | undefined): number | null {
  if (!text) return null;
  const match = /^\s*(?:(\d+):)?(?:(\d+):)?(\d+(?:\.\d+)?)\s*(?:\(\s*\d+\s*\))?\s*$/.exec(text);
  if (!match) return null;
  const [, a, b, secondsText] = match;
  // With two colons, a = hours and b = minutes; with one colon, a = minutes.
  const hours = b !== undefined ? Number(a) : 0;
  const minutes = b !== undefined ? Number(b) : a !== undefined ? Number(a) : 0;
  const seconds = Number(secondsText);
  return Math.round(((hours * 60 + minutes) * 60 + seconds) * 1000);
}
