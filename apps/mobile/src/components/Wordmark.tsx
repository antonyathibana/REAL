import { Image } from 'expo-image';
import { useTheme } from '../theme';

const BLACK = require('../../assets/brand/real-black-wordmark.png');
const WHITE = require('../../assets/brand/real-white-wordmark.png');

/** Supplied artwork is 2172×724; it is only ever scaled in proportion. */
const ASPECT = 2172 / 724;

/**
 * The official REAL wordmark, the only logo: black on light surfaces, white on
 * dark ones. Never redrawn as text, recoloured or cropped.
 */
export function Wordmark({ height = 36 }: { height?: number }) {
  const { dark } = useTheme();
  return (
    <Image
      source={dark ? WHITE : BLACK}
      style={{ height, width: height * ASPECT }}
      contentFit="contain"
      accessibilityRole="image"
      accessibilityLabel="REAL"
    />
  );
}
