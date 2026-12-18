'use server';
import { refresh } from 'next/cache';
import { cookies } from 'next/headers';
import { regionByKey } from '@lapsnap/core';
import { cookieOptions } from '@/lib/auth/session';
import { ALL_REGIONS, REGION_COOKIE } from '@/lib/visitor-region';

const ONE_YEAR_S = 60 * 60 * 24 * 365;

/** Remember which region's events the visitor wants first ("CA-BC"), or every region. */
export async function setRegionAction(key: string): Promise<void> {
  if (key !== ALL_REGIONS && !regionByKey(key)) return;
  (await cookies()).set(REGION_COOKIE, key, cookieOptions(ONE_YEAR_S));
  refresh();
}
