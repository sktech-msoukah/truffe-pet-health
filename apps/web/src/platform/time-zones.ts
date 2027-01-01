/** Sorted IANA zones for a time zone select, always including UTC and `current`. */
export function allTimeZones(current: string): string[] {
  let zones: string[] = [];
  try {
    zones = Intl.supportedValuesOf('timeZone');
  } catch {
    zones = [];
  }
  const set = new Set(zones);
  set.add('UTC');
  set.add(current);
  return [...set].sort();
}
