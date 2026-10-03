/**
 * Minimal user-agent description for the "devices & sessions" screen.
 * Deliberately coarse: we want "Chrome on Android", not a fingerprint.
 */
export interface DeviceInfo {
  name: string;
  platform: string | null;
  browser: string | null;
}

const PLATFORMS: [RegExp, string][] = [
  [/iPhone|iPod/i, 'iOS'],
  [/iPad/i, 'iPadOS'],
  [/Android/i, 'Android'],
  [/Windows NT/i, 'Windows'],
  [/Mac OS X|Macintosh/i, 'macOS'],
  [/CrOS/i, 'ChromeOS'],
  [/Linux/i, 'Linux'],
];

const BROWSERS: [RegExp, string][] = [
  [/Edg(e|A|iOS)?\//i, 'Edge'],
  [/OPR\/|Opera/i, 'Opera'],
  [/SamsungBrowser\//i, 'Samsung Internet'],
  [/UCBrowser\//i, 'UC Browser'],
  [/Firefox\/|FxiOS\//i, 'Firefox'],
  [/Chrome\/|CriOS\//i, 'Chrome'],
  [/Safari\//i, 'Safari'],
];

export function describeUserAgent(userAgent: string | null | undefined): DeviceInfo {
  if (!userAgent) return { name: 'Unknown device', platform: null, browser: null };
  const platform = PLATFORMS.find(([re]) => re.test(userAgent))?.[1] ?? null;
  const browser = BROWSERS.find(([re]) => re.test(userAgent))?.[1] ?? null;
  if (browser && platform) return { name: `${browser} on ${platform}`, platform, browser };
  if (browser || platform) return { name: (browser ?? platform)!, platform, browser };
  return { name: userAgent.slice(0, 40), platform: null, browser: null };
}

/**
 * Coarse network identity used to decide whether a login comes from a
 * familiar place: the /24 for IPv4, the /48 for IPv6.
 */
export function networkPrefix(ip: string | null | undefined): string | null {
  if (!ip) return null;
  const v4 = /^(?:::ffff:)?(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.\d{1,3}$/.exec(ip);
  if (v4) return `${v4[1]}.${v4[2]}.${v4[3]}.0/24`;
  if (ip.includes(':')) return `${ip.split(':').slice(0, 3).join(':')}::/48`;
  return ip;
}
