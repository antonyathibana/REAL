'use client';

import { useQuery } from '@tanstack/react-query';
import type {
  CampusView,
  MeView,
  OnboardingInput,
  OnboardingOptionsView,
  SignupCompleteInput,
  SignupStartView,
  SignupVerifyView,
} from '@app/types';
import { AUTH_MARKER_COOKIE, ApiError, api, readCookie } from './api';

/**
 * Every call the web app makes for college sign-up and campus membership, in
 * one place.
 *
 * The web app never decides anything here. It sends an email address, a code
 * and the student's choices; which college an address belongs to, whether a
 * code is right, and whether a department or course is one the student may
 * pick are all answered by the server.
 */
export const campusApi = {
  /** Step 1: email a one-time code to a college address. */
  startSignup: (email: string) => api.post<SignupStartView>('/auth/signup/start', { email }),
  /** Step 2: confirm the code; returns the single-use sign-up token. */
  verifySignup: (email: string, code: string) => api.post<SignupVerifyView>('/auth/signup/verify', { email, code }),
  /** Step 3: create the account for the confirmed address. */
  completeSignup: (input: SignupCompleteInput) => api.post<{ user: MeView }>('/auth/signup/complete', input),
  membership: () => api.get<CampusView | null>('/campus/me'),
  onboardingOptions: () => api.get<OnboardingOptionsView>('/campus/onboarding'),
  completeOnboarding: (input: OnboardingInput) => api.post<CampusView>('/campus/onboarding', input),
};

export const campusKeys = {
  membership: ['campus', 'membership'] as const,
  onboarding: ['campus', 'onboarding'] as const,
};

/**
 * The signed-in student's membership, or null for a visitor and for accounts
 * that are not students (staff). No request is made without a session.
 */
export function useCampus() {
  return useQuery({
    queryKey: campusKeys.membership,
    queryFn: async (): Promise<CampusView | null> => {
      if (readCookie(AUTH_MARKER_COOKIE) === null) return null;
      try {
        return await campusApi.membership();
      } catch (err) {
        // Signed out, or not a student: there is no campus to show.
        if (err instanceof ApiError && (err.status === 401 || err.status === 403 || err.status === 404)) return null;
        throw err;
      }
    },
    staleTime: 5 * 60_000,
    retry: false,
  });
}
