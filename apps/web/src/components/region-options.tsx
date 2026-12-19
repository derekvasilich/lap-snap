import { CANADA, regionKey, UNITED_STATES } from '@lapsnap/core';

/** `<option>`s for every province, territory and state, grouped by country. */
export function RegionOptions() {
  return (
    <>
      <optgroup label="Canada">
        {CANADA.map((r) => (
          <option key={r.code} value={regionKey(r)}>
            {r.name}
          </option>
        ))}
      </optgroup>
      <optgroup label="United States">
        {UNITED_STATES.map((r) => (
          <option key={r.code} value={regionKey(r)}>
            {r.name}
          </option>
        ))}
      </optgroup>
    </>
  );
}
