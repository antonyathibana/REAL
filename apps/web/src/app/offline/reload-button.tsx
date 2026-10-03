'use client';

import { RotateCcw } from 'lucide-react';

export function ReloadButton() {
  return (
    <button
      type="button"
      onClick={() => window.location.reload()}
      className="mt-6 inline-flex h-11 items-center gap-2 rounded-full bg-primary px-5 font-semibold text-white hover:bg-primary-hover"
    >
      <RotateCcw className="size-4" aria-hidden /> Try again
    </button>
  );
}
