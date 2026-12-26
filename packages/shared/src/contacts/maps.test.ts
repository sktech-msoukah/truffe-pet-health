import { describe, expect, it } from 'vitest';
import { detectMapsPlatform, mapsHref, mapsOpensInNewTab } from './maps.ts';

const ADDRESS = '12 avenue du Parc\n69006 Lyon';

describe('mapsHref', () => {
  it('[FR-175] iOS uses maps://', () => {
    expect(mapsHref(ADDRESS, 'ios')).toBe('maps://?q=12%20avenue%20du%20Parc%2C%2069006%20Lyon');
  });
  it('[FR-175] Android uses geo:0,0', () => {
    expect(mapsHref(ADDRESS, 'android')).toBe(
      'geo:0,0?q=12%20avenue%20du%20Parc%2C%2069006%20Lyon',
    );
  });
  it('[FR-175] other platforms use OpenStreetMap in a new tab', () => {
    expect(mapsHref(ADDRESS, 'other')).toBe(
      'https://www.openstreetmap.org/search?query=12%20avenue%20du%20Parc%2C%2069006%20Lyon',
    );
    expect(mapsOpensInNewTab('other')).toBe(true);
    expect(mapsOpensInNewTab('ios')).toBe(false);
  });
  it('[FR-175] encodes characters that could break the URL', () => {
    expect(mapsHref('A&B=C #1 é', 'other')).toBe(
      'https://www.openstreetmap.org/search?query=A%26B%3DC%20%231%20%C3%A9',
    );
  });
  it('[FR-175] detects the platform', () => {
    expect(detectMapsPlatform('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)')).toBe(
      'ios',
    );
    expect(detectMapsPlatform('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15)', 5)).toBe('ios');
    expect(detectMapsPlatform('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15)', 0)).toBe('other');
    expect(detectMapsPlatform('Mozilla/5.0 (Linux; Android 14; Pixel 8)')).toBe('android');
    expect(detectMapsPlatform('Mozilla/5.0 (Windows NT 10.0; Win64; x64)')).toBe('other');
  });
});
