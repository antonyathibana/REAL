import type { ReactNode } from 'react';
import type { Metadata, Viewport } from 'next';
import { headers } from 'next/headers';
import { brand } from '@app/config/brand';
import { siteUrl } from '@/lib/site';
import './globals.css';

import { Providers } from './providers';

const defaultTitle = `${brand.name} | ${brand.tagline}`;

export const metadata: Metadata = {
  metadataBase: new URL(siteUrl),
  applicationName: brand.name,
  title: { default: defaultTitle, template: `%s | ${brand.name}` },
  description: brand.description,
  alternates: { canonical: '/' },
  manifest: '/manifest.webmanifest',
  icons: {
    icon: [
      { url: '/icons/favicon-32.png', sizes: '32x32', type: 'image/png' },
      { url: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
    ],
    apple: [{ url: '/icons/apple-touch-icon.png', sizes: '180x180' }],
  },
  appleWebApp: { capable: true, title: brand.name, statusBarStyle: 'default' },
  formatDetection: { telephone: false, email: false, address: false },
  openGraph: {
    type: 'website',
    siteName: brand.name,
    title: defaultTitle,
    description: brand.description,
    url: '/',
    locale: brand.locale.replace('-', '_'),
  },
  twitter: { card: 'summary_large_image', title: defaultTitle, description: brand.description },
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
  themeColor: [
    { media: '(prefers-color-scheme: light)', color: brand.colors.light.bg },
    { media: '(prefers-color-scheme: dark)', color: brand.colors.dark.bg },
  ],
};

type ThemePalette = (typeof brand.colors)['light'] | (typeof brand.colors)['dark'];

const themeVariables = (palette: ThemePalette, chart: string) => ({
  '--bg': palette.bg,
  '--surface': palette.surface,
  '--surface-muted': palette.surfaceMuted,
  '--border': palette.border,
  '--text': palette.text,
  '--text-muted': palette.textMuted,
  // Fills carry white text and are the same in both themes…
  '--primary': brand.colors.primary,
  '--primary-hover': brand.colors.primaryHover,
  '--accent': brand.colors.accent,
  '--danger': brand.colors.danger,
  // …while the same hues used as text, and the soft tints, follow the theme.
  '--primary-text': palette.primaryText,
  '--primary-soft': palette.primarySoft,
  '--accent-text': palette.accentText,
  '--accent-soft': palette.accentSoft,
  '--danger-text': palette.dangerText,
  '--danger-soft': `color-mix(in srgb, ${brand.colors.danger} 14%, ${palette.bg})`,
  '--success': palette.success,
  '--warning': palette.warning,
  '--chart-1': chart,
  '--font-ui': "'Avenir Next', 'Segoe UI', sans-serif",
  '--font-editorial': "'Iowan Old Style', 'Palatino Linotype', Georgia, serif",
});

const toCssText = (variables: Record<string, string>) => Object.entries(variables).map(([key, value]) => `${key}:${value}`).join(';');
const colorStyles = `:root{${toCssText(themeVariables(brand.colors.light, brand.colors.chart.light))}}:root[data-theme='dark']{${toCssText(themeVariables(brand.colors.dark, brand.colors.chart.dark))}}`;

/**
 * Applies the saved (or system) theme before first paint, so a dark-mode user
 * never sees a flash of the light theme. Kept tiny and dependency-free: it
 * runs before the app's own scripts.
 */
const themeScript = `(function(){try{var t=localStorage.getItem('theme');var d=t==='dark'||(t!=='light'&&window.matchMedia('(prefers-color-scheme: dark)').matches);document.documentElement.dataset.theme=d?'dark':'light';}catch(e){}})();`;

export default async function RootLayout({ children }: { children: ReactNode }) {
  // The Content-Security-Policy (src/middleware.ts) only allows scripts that
  // carry this request's nonce. Reading it here does two jobs: it lets the
  // inline theme script run, and it opts every page into per-request
  // rendering — a statically prerendered page cannot carry a per-request
  // nonce, so its scripts would be blocked by the policy in production.
  const nonce = (await headers()).get('x-nonce') ?? undefined;
  return (
    <html lang="en-IN" suppressHydrationWarning>
      <head>
        <style>{colorStyles}</style>
        {/* Browsers blank the nonce attribute once a script has run (so it cannot be read back out of the DOM), which React would otherwise report as a mismatch. */}
        <script nonce={nonce} suppressHydrationWarning dangerouslySetInnerHTML={{ __html: themeScript }} />
      </head>
      <body>
        <a href="#main" className="skip-link">
          Skip to content
        </a>
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
