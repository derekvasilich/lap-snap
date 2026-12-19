/** URL builders, so every link to a page is written one way. */
const seg = encodeURIComponent;

/** Anchors on the tips page, so a note can link to the tip that fixes it. */
export const TIPS = { captureTimes: 'capture-times', youth: 'youth-waves' } as const;
type Tip = (typeof TIPS)[keyof typeof TIPS];

export const routes = {
  home: () => '/',
  events: (q?: string) => (q ? `/events?q=${seg(q)}` : '/events'),
  event: (event: string) => `/events/${seg(event)}`,
  race: (event: string, race: string) => `/events/${seg(event)}/${seg(race)}`,
  rider: (event: string, race: string, bib: string) =>
    `/events/${seg(event)}/${seg(race)}/${seg(bib)}`,
  /** One team's riders across every race of an event. */
  team: (event: string, team: string) => `/events/${seg(event)}/teams/${seg(team)}`,
  refunds: () => '/refunds',
  downloads: () => '/downloads',
  photographers: () => '/photographers',
  photographerTerms: () => '/terms/photographers',
  privacy: () => '/privacy',
  /** A rider confirming their "That's me" from the email link. */
  confirmClaim: (token: string) => `/claims/confirm?t=${encodeURIComponent(token)}`,
  /** Tips for photographers, optionally at one tip (TIPS). */
  photographerTips: (tip?: Tip) => `/photographers/tips${tip ? `#${tip}` : ''}`,
  photo: (id: string) => `/photos/${seg(id)}`,
  /** Make a share card for a photo: for one rider, and clean when a download token is given. */
  share: (photoId: string, rider?: { race: string; bib: string } | null, token?: string | null) => {
    const q = new URLSearchParams();
    if (rider) {
      q.set('race', rider.race);
      q.set('bib', rider.bib);
    }
    if (token) q.set('token', token);
    const query = q.toString();
    return `/photos/${seg(photoId)}/share${query ? `?${query}` : ''}`;
  },
  photographer: (slug: string) => `/p/${seg(slug)}`,
  /** One of a photographer's galleries (by its slug): only their photos. */
  gallery: (photographer: string, gallery: string, q?: string) =>
    `/p/${seg(photographer)}/${seg(gallery)}${q ? `?q=${seg(q)}` : ''}`,
  search: (q: string, event?: string) =>
    `/search?q=${seg(q)}${event ? `&event=${seg(event)}` : ''}`,
};
