/** URL builders, so every link to a page is written one way. */
const seg = encodeURIComponent;

export const routes = {
  home: () => '/',
  events: (q?: string) => (q ? `/events?q=${seg(q)}` : '/events'),
  event: (event: string) => `/events/${seg(event)}`,
  race: (event: string, race: string) => `/events/${seg(event)}/${seg(race)}`,
  rider: (event: string, race: string, bib: string) =>
    `/events/${seg(event)}/${seg(race)}/${seg(bib)}`,
  photo: (id: string) => `/photos/${seg(id)}`,
  photographer: (slug: string) => `/p/${seg(slug)}`,
  search: (q: string, event?: string) =>
    `/search?q=${seg(q)}${event ? `&event=${seg(event)}` : ''}`,
};
