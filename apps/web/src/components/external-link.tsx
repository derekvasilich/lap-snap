import type { ReactNode } from 'react';

/** The "opens elsewhere" arrow, sized to the text. */
export function ExternalIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="ml-0.5 inline-block h-[0.8em] w-[0.8em] align-baseline"
    >
      <path d="M9 2.5h4.5V7M13.5 2.5 7 9M11.5 9.5v3a1 1 0 0 1-1 1h-7a1 1 0 0 1-1-1v-7a1 1 0 0 1 1-1h3" />
    </svg>
  );
}

/**
 * A link that leaves LapSnap (or opens a new tab): opens in a new tab, with an icon and a
 * screen-reader note saying so. `nofollow` for addresses people typed in themselves.
 */
export function ExternalLink({
  href,
  children,
  className,
  nofollow = false,
}: {
  href: string;
  children: ReactNode;
  className?: string;
  nofollow?: boolean;
}) {
  return (
    <a
      href={href}
      target="_blank"
      rel={nofollow ? 'noopener noreferrer nofollow' : 'noopener noreferrer'}
      className={className}
    >
      {children}
      <ExternalIcon />
      <span className="sr-only"> (opens in a new tab)</span>
    </a>
  );
}
