import 'server-only';
import { cookies } from 'next/headers';
import { cookieOptions } from './auth/session';
import { DEFAULT_PROVINCE, isProvince, type Province } from './checkout';
import { visitorRegion } from './region';

/** The cart is a cookie of photo ids; prices are always worked out again on the server. */
export const CART_COOKIE = 'lapsnap_cart';
export const CART_MAX_PHOTOS = 100;
const CART_MAX_AGE_S = 60 * 60 * 24 * 30;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** "a,b,c" → unique, valid photo ids, oldest first, at most CART_MAX_PHOTOS. */
export function parseCart(value: string | undefined): string[] {
  const ids = (value ?? '').split(',').filter((id) => UUID.test(id));
  return [...new Set(ids)].slice(0, CART_MAX_PHOTOS);
}

export async function readCart(): Promise<string[]> {
  return parseCart((await cookies()).get(CART_COOKIE)?.value);
}

/** Only in server actions and route handlers. */
export async function writeCart(ids: readonly string[]): Promise<void> {
  const jar = await cookies();
  const cart = parseCart(ids.join(','));
  if (cart.length === 0) jar.delete(CART_COOKIE);
  else jar.set(CART_COOKIE, cart.join(','), cookieOptions(CART_MAX_AGE_S));
}

/**
 * The province an order is taxed in: the region in the nav when it's Canadian, else Ontario.
 * One setting for both, so the cart and the nav never disagree.
 */
export async function visitorProvince(): Promise<Province> {
  const { region } = await visitorRegion();
  return region?.country === 'CA' && isProvince(region.code) ? region.code : DEFAULT_PROVINCE;
}
