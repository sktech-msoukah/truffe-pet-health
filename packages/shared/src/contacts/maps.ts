// "Open in maps" hrefs (CL-16, OQ-8) [FR-175]. No map is embedded and no third-party script is loaded.

export type MapsPlatform = 'ios' | 'android' | 'other';

/** Platform from a user agent string (iOS and iPadOS, Android, everything else). */
export function detectMapsPlatform(userAgent: string, maxTouchPoints = 0): MapsPlatform {
  if (/iPhone|iPad|iPod/i.test(userAgent)) return 'ios';
  // iPadOS 13+ presents itself as a Mac with touch.
  if (/Macintosh/i.test(userAgent) && maxTouchPoints > 1) return 'ios';
  if (/Android/i.test(userAgent)) return 'android';
  return 'other';
}

/** Line breaks of a multi-line address become ", " so the query stays on one line. */
function oneLine(address: string): string {
  return address
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0)
    .join(', ');
}

/**
 * iOS/iPadOS `maps://?q=<address>`, Android `geo:0,0?q=<address>`, other platforms the OpenStreetMap search
 * (to open in a new tab with `rel="noopener noreferrer"`). The address is URL-encoded.
 */
export function mapsHref(address: string, platform: MapsPlatform): string {
  const q = encodeURIComponent(oneLine(address));
  switch (platform) {
    case 'ios':
      return `maps://?q=${q}`;
    case 'android':
      return `geo:0,0?q=${q}`;
    default:
      return `https://www.openstreetmap.org/search?query=${q}`;
  }
}

/** Only the web fallback opens in a new tab. */
export function mapsOpensInNewTab(platform: MapsPlatform): boolean {
  return platform === 'other';
}
