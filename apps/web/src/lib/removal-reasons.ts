/** Why someone wants a photo taken down (the "Request removal" form). */
export const REMOVAL_REASONS = {
  me: 'It’s me and I’d like it taken down',
  child: 'It shows my child',
  inappropriate: 'It’s inappropriate',
  copyright: 'It’s my photo (copyright)',
  other: 'Something else',
} as const;
export type RemovalReason = keyof typeof REMOVAL_REASONS;
