'use server';
import { refresh } from 'next/cache';
import { requireUser } from '@/lib/auth/session';
import { getDb } from '@/lib/db';
import { savePayoutSettings } from '@/lib/payouts';
import type { FormState } from '@/lib/schemas';

/** Payout schedule and minimum. Acts only on the signed-in photographer's own settings. */
export async function savePayoutSettingsAction(_: FormState, form: FormData): Promise<FormState> {
  const user = await requireUser('/dashboard/payouts');
  const error = await savePayoutSettings(getDb(), user.id, {
    schedule: String(form.get('schedule') ?? ''),
    minimum: String(form.get('minimum') ?? ''),
  });
  if (error) {
    return {
      error,
      values: { schedule: form.get('schedule'), minimum: form.get('minimum') },
    };
  }
  refresh();
  return { ok: 'Saved' };
}
