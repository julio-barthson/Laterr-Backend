import { describeDevice, deviceKey } from './device';

const CHROME_WIN =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36';
const CHROME_WIN_NEWER =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.7000.1 Safari/537.36';
const EDGE_WIN =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36 Edg/141.0.0.0';
const SAFARI_MAC =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15';
const SAFARI_IPAD =
  'Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';
const FIREFOX_LINUX =
  'Mozilla/5.0 (X11; Linux x86_64; rv:130.0) Gecko/20100101 Firefox/130.0';

describe('deviceKey', () => {
  it('ignores the browser version', () => {
    // Browsers self-update every few weeks. Keying on the version would send a
    // "new sign-in" email after every one of those.
    expect(deviceKey(CHROME_WIN)).toBe(deviceKey(CHROME_WIN_NEWER));
  });

  it('separates different browsers on the same platform', () => {
    expect(deviceKey(CHROME_WIN)).not.toBe(deviceKey(EDGE_WIN));
  });

  it('separates the same browser on different platforms', () => {
    expect(deviceKey(SAFARI_MAC)).not.toBe(deviceKey(SAFARI_IPAD));
  });

  it('is stable for a missing user agent', () => {
    expect(deviceKey(undefined)).toBe('unknown');
    expect(deviceKey(null)).toBe('unknown');
    expect(deviceKey('')).toBe('unknown');
  });
});

describe('describeDevice', () => {
  it('names mainstream browsers', () => {
    expect(describeDevice(CHROME_WIN)).toBe('Chrome on Windows');
    expect(describeDevice(FIREFOX_LINUX)).toBe('Firefox on Linux');
  });

  it('does not report Edge as Chrome', () => {
    // Every Chromium browser also claims "Chrome" in its user agent.
    expect(describeDevice(EDGE_WIN)).toBe('Edge on Windows');
  });

  it('does not report Chrome as Safari', () => {
    // Chrome claims "Safari" too, for historical WebKit reasons.
    expect(describeDevice(CHROME_WIN)).toBe('Chrome on Windows');
  });

  it('reports an iPad as an iPad, not a Mac', () => {
    // iPadOS deliberately reports itself as Macintosh in desktop mode.
    expect(describeDevice(SAFARI_IPAD)).toBe('Safari on iPad');
  });

  it('falls back to something readable when nothing matches', () => {
    expect(describeDevice('curl/8.4.0')).toBe('An unrecognised device');
    expect(describeDevice(undefined)).toBe('An unrecognised device');
  });
});
