/** Numbers the refund policy and photographer terms promise, kept in one place. */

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
