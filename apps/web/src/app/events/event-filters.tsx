'use client';
import type { ReactNode } from 'react';

/** The events page filters: a plain GET form that applies itself on every change. */
export function EventFilters({ children }: { children: ReactNode }) {
  return (
    <form
      action="/events"
      method="get"
      onChange={(e) => {
        if (!(e.target instanceof HTMLInputElement && e.target.type === 'search')) {
          e.currentTarget.requestSubmit();
        }
      }}
      className="flex flex-wrap items-center gap-2"
    >
      {children}
    </form>
  );
}
