import { create } from 'zustand';
import type { PostView, ReportTargetType } from '@app/types';

/**
 * Client-only UI state (Zustand): toasts, the confirmation dialog, and the
 * global composer / report dialogs. Server state lives in React Query.
 */

export interface Toast {
  id: number;
  kind: 'success' | 'error' | 'info';
  message: string;
}

export interface ConfirmRequest {
  title: string;
  description?: string;
  confirmLabel?: string;
  destructive?: boolean;
  resolve: (confirmed: boolean) => void;
}

export interface ReportTarget {
  targetType: ReportTargetType;
  targetId: string;
  label: string;
}

interface UiState {
  toasts: Toast[];
  toast: (kind: Toast['kind'], message: string) => void;
  dismissToast: (id: number) => void;

  confirmRequest: ConfirmRequest | null;
  confirm: (options: Omit<ConfirmRequest, 'resolve'>) => Promise<boolean>;
  settleConfirm: (confirmed: boolean) => void;

  composer: { open: boolean; quote: PostView | null };
  openComposer: (quote?: PostView | null) => void;
  closeComposer: () => void;

  reportTarget: ReportTarget | null;
  openReport: (target: ReportTarget) => void;
  closeReport: () => void;
}

let nextToastId = 1;

export const useUi = create<UiState>((set, get) => ({
  toasts: [],
  toast: (kind, message) => {
    const id = nextToastId++;
    set((s) => ({ toasts: [...s.toasts.slice(-3), { id, kind, message }] }));
    setTimeout(() => get().dismissToast(id), kind === 'error' ? 6000 : 3500);
  },
  dismissToast: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),

  confirmRequest: null,
  confirm: (options) =>
    new Promise<boolean>((resolve) => {
      // Only one confirmation at a time: a pending one is treated as cancelled.
      get().confirmRequest?.resolve(false);
      set({ confirmRequest: { ...options, resolve } });
    }),
  settleConfirm: (confirmed) => {
    get().confirmRequest?.resolve(confirmed);
    set({ confirmRequest: null });
  },

  composer: { open: false, quote: null },
  openComposer: (quote = null) => set({ composer: { open: true, quote } }),
  closeComposer: () => set({ composer: { open: false, quote: null } }),

  reportTarget: null,
  openReport: (target) => set({ reportTarget: target }),
  closeReport: () => set({ reportTarget: null }),
}));

/** Convenience accessors usable outside React components. */
export const toast = {
  success: (message: string) => useUi.getState().toast('success', message),
  error: (message: string) => useUi.getState().toast('error', message),
  info: (message: string) => useUi.getState().toast('info', message),
};
export const confirmDialog = (options: Omit<ConfirmRequest, 'resolve'>) => useUi.getState().confirm(options);
