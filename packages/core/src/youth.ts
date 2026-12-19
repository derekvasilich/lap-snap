/**
 * Youth races (minors). Galleries with youth riders don't get kit matching (appearance
 * fingerprints), so we need to know which races are youth from their names alone, as
 * results sites publish them: "U17 Boys", "Junior Men 15-16", "Kids", "Minime filles".
 * Leans towards youth when unsure: a false "youth" only turns off look-alike suggestions.
 */

const WORDS =
  /\b(youth|juniors?|jrs?|kids?|boys|girls|cadet(te)?s?|minimes?|benjamins?|juv[eé]niles?|high school|nica)\b/i;
/** "U17", "U-15", "Under 13", "moins de 15": up to under-20, which can include 15–17-year-olds. */
const UNDER = /\b(?:u\s?-?|under\s+|moins de\s+)(\d{1,2})\b/i;
/** Age bands like "15-16" or "10–14" (both ends 5–18), not categories like "Cat 1-2". */
const AGE_BAND = /\b(\d{1,2})\s?[-–]\s?(\d{1,2})\b/;

export function isYouthRace(name: string): boolean {
  if (WORDS.test(name)) return true;
  const under = UNDER.exec(name);
  if (under && Number(under[1]) <= 20) return true;
  const band = AGE_BAND.exec(name);
  if (band) {
    const [lo, hi] = [Number(band[1]), Number(band[2])];
    if (lo >= 5 && hi <= 18 && lo <= hi) return true;
  }
  return false;
}
