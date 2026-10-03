import Constants from 'expo-constants';

/**
 * Where the app finds the REAL API.
 *
 *  - EXPO_PUBLIC_API_URL, when set, wins (a deployed API, or a fixed address).
 *  - Otherwise, in development, the API is reached through the Metro server the
 *    app was loaded from (see metro.config.js). That works on a physical phone
 *    over LAN and over `--tunnel`, where localhost:4000 would not.
 */

function devServerOrigin(): string | null {
  const hostUri = Constants.expoConfig?.hostUri;
  if (!hostUri) return null;
  const host = hostUri.split('/')[0];
  // Expo tunnels are served over HTTPS; a LAN address is plain HTTP.
  const secure = host.endsWith('.exp.direct');
  return `${secure ? 'https' : 'http'}://${host}`;
}

export const DEV_ORIGIN = __DEV__ ? devServerOrigin() : null;

export const API_URL = (
  process.env.EXPO_PUBLIC_API_URL || (DEV_ORIGIN ? `${DEV_ORIGIN}/api/v1` : 'http://localhost:4000/api/v1')
).replace(/\/+$/, '');

const LOCAL_STORAGE = /^https?:\/\/(localhost|127\.0\.0\.1):9000/;

/** Media URLs from a development API point at localhost object storage; route them through Metro. */
export function mediaUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  if (DEV_ORIGIN && LOCAL_STORAGE.test(url)) return url.replace(LOCAL_STORAGE, `${DEV_ORIGIN}/__storage`);
  return url;
}
