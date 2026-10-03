import { create } from 'zustand';
import type { CollegeSummary } from '@app/types';

/**
 * The three sign-up steps in progress. Kept in memory only: the sign-up token
 * is single-use and short-lived, so it is never written to storage.
 */
interface SignupDraft {
  email: string;
  /** Epoch ms after which another code may be requested. */
  resendAt: number;
  signupToken: string | null;
  college: CollegeSummary | null;
  codeSent: (email: string, resendInSec: number) => void;
  verified: (signupToken: string, college: CollegeSummary) => void;
  reset: () => void;
}

export const useSignup = create<SignupDraft>((set) => ({
  email: '',
  resendAt: 0,
  signupToken: null,
  college: null,
  codeSent: (email, resendInSec) => set({ email, resendAt: Date.now() + resendInSec * 1000, signupToken: null, college: null }),
  verified: (signupToken, college) => set({ signupToken, college }),
  reset: () => set({ email: '', resendAt: 0, signupToken: null, college: null }),
}));
