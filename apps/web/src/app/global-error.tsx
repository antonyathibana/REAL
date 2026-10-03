'use client';

import { useEffect } from 'react';
import { brand } from '@app/config/brand';

export default function GlobalError({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    document.title = `Error | ${brand.name}`;
  }, []);

  return (
    <html lang="en-IN">
      <body style={{ minHeight: '100vh', margin: 0, display: 'grid', placeItems: 'center', background: brand.colors.light.bg, color: brand.colors.light.text, fontFamily: 'Avenir Next, Segoe UI, sans-serif' }}>
        <main style={{ maxWidth: 480, padding: 24, textAlign: 'center' }}>
          <p style={{ color: brand.colors.primary, fontWeight: 700, letterSpacing: '0.08em' }}>{brand.name}</p>
          <h1 style={{ fontFamily: 'Georgia, serif', fontSize: 36 }}>{brand.name} hit a problem</h1>
          <p style={{ color: brand.colors.light.textMuted, lineHeight: 1.6 }}>The page could not be loaded. Try again in a moment.</p>
          <button type="button" onClick={reset} style={{ marginTop: 12, border: 0, borderRadius: 999, padding: '12px 22px', background: brand.colors.primary, color: '#fff', font: 'inherit', fontWeight: 700 }}>
            Try again
          </button>
        </main>
      </body>
    </html>
  );
}