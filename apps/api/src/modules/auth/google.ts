import { createRemoteJWKSet, jwtVerify } from 'jose';
import { deps } from '../../core/deps';
import { Errors } from '../../core/errors';
import type { GoogleProfile } from './auth.service';

/**
 * Google sign-in (optional).
 *
 * The browser obtains an ID token from Google Identity Services and posts it
 * here. We verify it ourselves against Google's published signing keys —
 * signature, issuer, audience (our client id) and expiry — and never trust
 * any profile data sent alongside it. Disabled unless GOOGLE_CLIENT_ID is set.
 */

const GOOGLE_ISSUERS = ['https://accounts.google.com', 'accounts.google.com'];
let jwks: ReturnType<typeof createRemoteJWKSet> | undefined;

export function isGoogleSignInEnabled(): boolean {
  return Boolean(deps.env.GOOGLE_CLIENT_ID);
}

export async function verifyGoogleIdToken(idToken: string): Promise<GoogleProfile> {
  const clientId = deps.env.GOOGLE_CLIENT_ID;
  if (!clientId) throw Errors.featureDisabled('Google sign-in is not enabled on this server.');
  jwks ??= createRemoteJWKSet(new URL('https://www.googleapis.com/oauth2/v3/certs'));

  try {
    const { payload } = await jwtVerify(idToken, jwks, { issuer: GOOGLE_ISSUERS, audience: clientId });
    if (typeof payload.sub !== 'string' || typeof payload.email !== 'string') {
      throw new Error('token is missing required claims');
    }
    return {
      sub: payload.sub,
      email: payload.email,
      emailVerified: payload.email_verified === true,
      name: typeof payload.name === 'string' ? payload.name : null,
    };
  } catch (err) {
    deps.logger.info({ err }, 'google id token rejected');
    throw Errors.unauthenticated('Google sign-in failed. Please try again.');
  }
}
