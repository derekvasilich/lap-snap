/** Plain GET form: works without JavaScript and keeps the query in the URL. */
export function SearchBox({
  placeholder = 'Search by plate number or name',
  defaultValue,
  event,
  compact = false,
}: {
  placeholder?: string;
  defaultValue?: string;
  /** Limit the search to one event. */
  event?: string;
  compact?: boolean;
}) {
  return (
    <form action="/search" method="get" role="search" className="flex w-full gap-2">
      {event && <input type="hidden" name="event" value={event} />}
      <input
        type="search"
        name="q"
        required
        defaultValue={defaultValue}
        placeholder={placeholder}
        aria-label={placeholder}
        className={`w-full rounded-lg border border-zinc-300 bg-white px-3 text-ink outline-none placeholder:text-zinc-400 focus:border-brand focus:ring-2 focus:ring-brand/20 ${compact ? 'py-1.5 text-sm' : 'py-3 text-lg'}`}
      />
      {!compact && (
        <button
          type="submit"
          className="rounded-lg bg-brand px-5 font-semibold text-white hover:bg-brand-dark"
        >
          Search
        </button>
      )}
    </form>
  );
}
