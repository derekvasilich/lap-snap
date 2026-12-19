import type { ReactNode } from 'react';

/** A plain-language policy page: title, short summary, numbered sections. */
export function PolicyPage({
  title,
  updated,
  summary,
  children,
}: {
  title: string;
  /** e.g. "December 17, 2026" */
  updated: string;
  summary: ReactNode;
  children: ReactNode;
}) {
  return (
    <article className="mx-auto max-w-2xl space-y-8">
      <header>
        <h1 className="text-3xl font-black">{title}</h1>
        <p className="mt-1 text-sm text-zinc-500">Last updated {updated}</p>
        <div className="mt-4 rounded-xl border border-zinc-200 bg-white p-4 text-zinc-700">
          {summary}
        </div>
      </header>
      {children}
    </article>
  );
}

export function PolicySection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-3 text-zinc-700 [&_a]:underline [&_a:hover]:text-brand [&_li]:ml-5 [&_ul]:list-disc [&_ul]:space-y-1">
      <h2 className="text-xl font-bold text-ink">{title}</h2>
      {children}
    </section>
  );
}
