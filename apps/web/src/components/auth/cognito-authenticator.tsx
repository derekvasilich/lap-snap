'use client';

import { Amplify } from 'aws-amplify';
import { fetchAuthSession, signOut } from 'aws-amplify/auth';
import { Authenticator } from '@aws-amplify/ui-react';
import { useEffect, useRef, useState } from 'react';

interface CognitoAuthenticatorProps {
  userPoolId: string;
  userPoolClientId: string;
  next: string;
}

export function CognitoAuthenticator({
  userPoolId,
  userPoolClientId,
  next,
}: CognitoAuthenticatorProps) {
  const [configured, setConfigured] = useState(false);

  useEffect(() => {
    Amplify.configure({
      Auth: { Cognito: { userPoolId, userPoolClientId } },
    });
    setConfigured(true);
  }, [userPoolId, userPoolClientId]);

  if (!configured) {
    return <p className="py-8 text-center text-sm text-zinc-500">Preparing secure sign-in…</p>;
  }

  return (
    <div className="lapsnap-authenticator">
      <Authenticator initialState="signIn" loginMechanisms={['email']} signUpAttributes={['email']}>
        {({ user }) => <SessionHandoff next={next} userId={user?.userId} />}
      </Authenticator>
    </div>
  );
}

function SessionHandoff({ next, userId }: { next: string; userId?: string }) {
  const started = useRef(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!userId || started.current) return;
    started.current = true;

    void (async () => {
      try {
        const { tokens } = await fetchAuthSession();
        const idToken = tokens?.idToken?.toString();
        if (!idToken) throw new Error('Cognito did not return an ID token. Please sign in again.');

        const response = await fetch('/auth/session', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ idToken }),
        });
        const result = (await response.json()) as { error?: string };
        if (!response.ok) {
          throw new Error(result.error ?? 'Could not start your LapSnap session.');
        }

        await signOut();
        window.location.assign(next);
      } catch (reason) {
        started.current = false;
        setError(
          reason instanceof Error ? reason.message : 'Could not start your LapSnap session.',
        );
      }
    })();
  }, [next, signOut, userId]);

  return (
    <div className="space-y-3 p-6 text-center">
      {error ? (
        <>
          <p role="alert" className="text-sm text-red-700">
            {error}
          </p>
          <button
            type="button"
            className="text-sm font-semibold text-brand underline underline-offset-4"
            onClick={() => {
              void signOut().catch((reason: unknown) => {
                setError(
                  reason instanceof Error ? reason.message : 'Could not sign out. Please retry.',
                );
              });
            }}
          >
            Sign out and try again
          </button>
        </>
      ) : (
        <>
          <span
            aria-hidden="true"
            className="mx-auto block h-8 w-8 animate-spin rounded-full border-2 border-zinc-200 border-t-brand"
          />
          <p className="text-sm text-zinc-600">Signing you in to LapSnap…</p>
        </>
      )}
    </div>
  );
}
