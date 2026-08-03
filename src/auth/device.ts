/**
 * Recognising a device from what a refresh token already records.
 *
 * There is no device table and no fingerprint. `RefreshToken` stores the user
 * agent and IP of every session, so "have we seen this before?" is answerable
 * from history the app already keeps — which is a far better trade than a new
 * table for a notification.
 */

/**
 * A coarse device key: browser family and platform, nothing else.
 *
 * Versions are deliberately dropped. A user agent's version string changes
 * every few weeks as the browser updates itself, and keying on it would
 * announce a "new device" every time Chrome patched.
 */
export function deviceKey(userAgent: string | null | undefined): string {
  if (!userAgent) return 'unknown';

  return `${browserOf(userAgent)}|${platformOf(userAgent)}`;
}

/** "Chrome on Windows" — for a human reading a security notice. */
export function describeDevice(userAgent: string | null | undefined): string {
  if (!userAgent) return 'An unrecognised device';

  const browser = browserOf(userAgent);
  const platform = platformOf(userAgent);

  if (browser === 'Unknown' && platform === 'Unknown') {
    return 'An unrecognised device';
  }

  if (platform === 'Unknown') return browser;
  if (browser === 'Unknown') return platform;

  return `${browser} on ${platform}`;
}

function browserOf(userAgent: string): string {
  // Order matters throughout: every Chromium browser also claims "Chrome", and
  // Chrome itself claims "Safari". Testing the most specific first is what
  // stops Edge being reported as Chrome and Chrome as Safari.
  if (/\bEdgA?\//i.test(userAgent)) return 'Edge';
  if (/\bOPR\/|\bOpera\//i.test(userAgent)) return 'Opera';
  if (/\bSamsungBrowser\//i.test(userAgent)) return 'Samsung Internet';
  if (/\bFirefox\/|\bFxiOS\//i.test(userAgent)) return 'Firefox';
  if (/\bChrome\/|\bCriOS\//i.test(userAgent)) return 'Chrome';
  if (/\bSafari\//i.test(userAgent)) return 'Safari';

  return 'Unknown';
}

function platformOf(userAgent: string): string {
  // iPadOS reports itself as Macintosh, so the iPad check has to come first.
  if (/\biPad\b/i.test(userAgent)) return 'iPad';
  if (/\biPhone\b/i.test(userAgent)) return 'iPhone';
  if (/\bAndroid\b/i.test(userAgent)) return 'Android';
  if (/\bWindows\b/i.test(userAgent)) return 'Windows';
  if (/\bMac OS X\b|\bMacintosh\b/i.test(userAgent)) return 'macOS';
  if (/\bLinux\b/i.test(userAgent)) return 'Linux';

  return 'Unknown';
}
