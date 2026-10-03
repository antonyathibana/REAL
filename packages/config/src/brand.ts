/**
 * Central brand configuration.
 *
 * This is the single place to rename the product or change its colours and
 * copy. It is deliberately free of environment access so it can be imported
 * from the browser bundle as well as from the API and worker.
 *
 * Colours are consumed by apps/web/src/app/layout.tsx, which turns them into
 * CSS custom properties, so changing a value here re-themes the whole UI.
 */
export const brand = {
  name: 'REAL',
  /** Short lowercase identifier used in cookie names, queue prefixes, etc. */
  slug: 'real',
  tagline: 'Your Campus. Your Community. Verified.',
  description: 'The verified social network for college life. Join your campus with your college email address.',
  /** Shown in emails and legal pages. Uses a reserved example domain. */
  supportEmail: 'support@real.example',
  legalEntity: 'REAL Networks (placeholder legal entity)',
  locale: 'en-IN',
  timezone: 'Asia/Kolkata',
  /**
   * The official wordmark. It is the only logo: there is no separate icon, and
   * the artwork is never redrawn, recoloured, cropped or stretched. The black
   * one sits on light surfaces, the white one on dark surfaces.
   * (Paths are relative to the web app's public directory.)
   */
  wordmark: {
    /** The files exactly as supplied (2172×724). The source of everything below. */
    source: {
      onLight: '/brand/real-black-wordmark.png',
      onDark: '/brand/real-white-wordmark.png',
      width: 2172,
      height: 724,
    },
    /**
     * What pages load: the same artwork scaled down in proportion by
     * `npm run brand:assets`, a few kilobytes instead of a few hundred.
     * Served as plain static files, so showing the logo depends on nothing
     * but the web server.
     */
    onLight: '/brand/real-black-wordmark-480.png',
    onDark: '/brand/real-white-wordmark-480.png',
    width: 480,
    height: 160,
  },
  /**
   * Colour system. Every text / background pair the UI uses meets WCAG 2.1 AA
   * (4.5:1 for text, 3:1 for large text and non-text marks); the ratios are
   * asserted in src/brand.test.ts, so a change that breaks contrast fails the
   * unit tests rather than shipping.
   *
   * Two kinds of token:
   *   - fills (`primary`, `accent`, `danger`): backgrounds that carry WHITE
   *     text. The same in both themes.
   *   - per-theme tokens (in `light` / `dark`): surfaces, and the variants of
   *     the brand and status colours used AS TEXT on those surfaces. A colour
   *     that is readable on white is not readable on near-black, so text
   *     colours differ by theme while fills do not.
   */
  colors: {
    /** Primary action fill (burnt marigold). White text on it: 5.2:1. */
    primary: '#BF4408',
    primaryHover: '#A83B06',
    /** Secondary fill (peacock teal), used for verified badges. */
    accent: '#0B7A75',
    /** Destructive action fill. */
    danger: '#C62828',
    light: {
      bg: '#FBFAF8',
      surface: '#FFFFFF',
      surfaceMuted: '#F4F2EE',
      border: '#E7E3DC',
      text: '#1B1A17',
      textMuted: '#6B665D',
      primaryText: '#BF4408',
      primarySoft: '#FDEEE4',
      accentText: '#0B7A75',
      accentSoft: '#E2F4F2',
      dangerText: '#C62828',
      success: '#2E7D32',
      warning: '#945800',
    },
    dark: {
      bg: '#11100E',
      surface: '#1A1916',
      surfaceMuted: '#24221E',
      border: '#34312B',
      text: '#F3F1EC',
      textMuted: '#A29C90',
      primaryText: '#FF9A62',
      primarySoft: '#3A2012',
      accentText: '#4FC3BC',
      accentSoft: '#10302E',
      dangerText: '#F2736F',
      success: '#6CC070',
      warning: '#E0A040',
    },
    /**
     * Data-mark colour for charts, per theme. These are validated for
     * lightness, chroma and contrast against each chart surface; if you change
     * them, re-run the palette validator rather than judging by eye.
     */
    chart: { light: '#0A8F86', dark: '#22A59C' },
    /** Backgrounds for initials avatars. White text on each is at least 4.5:1. */
    avatarTints: ['#B3440A', '#0B7A75', '#C2185B', '#5E35B1', '#2E7D32', '#8A5300', '#1565C0'],
  },
  social: {
    /** Minimum age for an account, shown on registration. */
    minimumAge: 18,
  },
} as const;

export type Brand = typeof brand;
