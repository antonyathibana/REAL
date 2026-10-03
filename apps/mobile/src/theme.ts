import { useColorScheme } from 'react-native';

/**
 * REAL mobile colour system.
 *
 *   BLACK + WHITE = REAL     the interface is monochrome; greys are black or
 *                            white at reduced strength
 *   YELLOW = EMOTION         #FFD60A, and only for hearts, likes and the
 *                            emotional reactions in chat
 *
 * There is no red, blue, green or any other hue in the mobile UI. Destructive
 * and error states are carried by wording and icons, never by colour alone.
 * Every text pair below is at least WCAG AA (4.5:1).
 */
export interface Palette {
  /** Screen background. */
  bg: string;
  /** Cards and inputs (raised a step in dark mode). */
  surface: string;
  /** Pressed rows, chips, search fields, the other person's chat bubble. */
  surfaceMuted: string;
  /** Hairlines and outlines. */
  border: string;
  /** Primary text and icons. */
  text: string;
  /** Secondary text: 4.5:1 or better on bg. */
  textMuted: string;
  /** Primary action fill: black in light mode, white in dark mode. */
  fill: string;
  /** Text and icons on `fill`. */
  onFill: string;
  /** Background of a selected option. */
  selected: string;
  /** The one accent. Hearts, likes, emotional reactions. Nothing else. */
  heart: string;
  /** Outline that keeps a yellow heart visible on a light surface. */
  heartStroke: string;
  /** Behind sheets and dialogs. */
  scrim: string;
}

export interface Theme {
  dark: boolean;
  colors: Palette;
}

export const YELLOW = '#FFD60A';

export const lightTheme: Theme = {
  dark: false,
  colors: {
    bg: '#FFFFFF',
    surface: '#FFFFFF',
    surfaceMuted: '#F2F2F2',
    border: '#E3E3E3',
    text: '#0A0A0A',
    textMuted: '#6B6B6B',
    fill: '#0A0A0A',
    onFill: '#FFFFFF',
    selected: '#EDEDED',
    heart: YELLOW,
    heartStroke: '#0A0A0A',
    scrim: 'rgba(0,0,0,0.45)',
  },
};

export const darkTheme: Theme = {
  dark: true,
  colors: {
    bg: '#0A0A0A',
    surface: '#161616',
    surfaceMuted: '#1F1F1F',
    border: '#2B2B2B',
    text: '#FFFFFF',
    textMuted: '#A3A3A3',
    fill: '#FFFFFF',
    onFill: '#0A0A0A',
    selected: '#262626',
    heart: YELLOW,
    heartStroke: YELLOW,
    scrim: 'rgba(0,0,0,0.6)',
  },
};

export function useTheme(): Theme {
  return useColorScheme() === 'dark' ? darkTheme : lightTheme;
}

/** Initials avatars: monochrome steps, picked per person so neighbours differ. */
export const avatarShades = {
  light: ['#0A0A0A', '#2E2E2E', '#4A4A4A', '#5E5E5E'],
  dark: ['#F5F5F5', '#D6D6D6', '#BDBDBD', '#A8A8A8'],
};

export const space = { xs: 4, sm: 8, md: 12, lg: 16, xl: 24, xxl: 32 } as const;
export const radius = { sm: 8, md: 12, lg: 18, xl: 24, pill: 999 } as const;
export const type = {
  display: { fontSize: 30, fontWeight: '800' as const, letterSpacing: -0.6 },
  title: { fontSize: 22, fontWeight: '800' as const, letterSpacing: -0.4 },
  heading: { fontSize: 17, fontWeight: '700' as const, letterSpacing: -0.2 },
  body: { fontSize: 15, lineHeight: 21 },
  small: { fontSize: 13, lineHeight: 18 },
  tiny: { fontSize: 11, fontWeight: '600' as const, letterSpacing: 0.4 },
};
