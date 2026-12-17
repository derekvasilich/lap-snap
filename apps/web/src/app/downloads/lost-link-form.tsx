'use client';
import { useActionState } from 'react';
import { Field, FormMessage, inputClass, SubmitButton, valueOf } from '@/components/form';
import type { FormState } from '@/lib/schemas';
import { resendLinksAction } from './actions';

export function LostLinkForm() {
  const [state, action] = useActionState<FormState, FormData>(resendLinksAction, {});
  return (
    <form action={action} className="space-y-4 rounded-xl border border-zinc-200 bg-white p-6">
      <FormMessage state={state} />
      <Field label="Email you used at checkout" name="email" state={state}>
        <input
          id="email"
          name="email"
          type="email"
          required
          autoComplete="email"
          defaultValue={valueOf(state, 'email', '')}
          className={inputClass}
        />
      </Field>
      <SubmitButton pendingText="Sending…">Email my download links</SubmitButton>
    </form>
  );
}
