/** Numbers the refund policy, privacy policy and photographer terms promise, in one place. */

/** Where buyers send refund requests and photographers send questions. */
export const SUPPORT_EMAIL = 'support@lapsnap.ca';

/** Buyers can ask for a refund this many days after buying. */
export const REFUND_WINDOW_DAYS = 30;

/**
 * A refund or chargeback can come off a photographer's balance this long after the sale.
 * Card networks allow disputes for about 120 days.
 */
export const CLAWBACK_WINDOW_DAYS = 180;

/** A negative balance this old (or a closed account) may be recovered from the photographer. */
export const NEGATIVE_BALANCE_DAYS = 90;

/**
 * Kit fingerprints (look-alike suggestions) are deleted this many days after a gallery is
 * first published. The tagger's KIT_RETENTION_DAYS (services/tagging pipeline.py) matches.
 */
export const KIT_RETENTION_DAYS = 30;

/**
 * The photographer terms in force: the date they were last changed. Photographers agree to a
 * version; when this changes, they're asked to agree again before using their dashboard.
 */
export const PHOTOGRAPHER_TERMS_VERSION = '2026-12-18';

/** "2026-12-18" → "December 18, 2026". */
export function formatPolicyDate(isoDate: string): string {
  return new Date(`${isoDate}T12:00:00Z`).toLocaleDateString('en-CA', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    timeZone: 'UTC',
  });
}
