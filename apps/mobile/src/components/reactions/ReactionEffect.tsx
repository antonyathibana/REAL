import { memo, useEffect, useMemo, useRef } from 'react';
import { Animated, Easing, StyleSheet, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import type { EffectKind, ReactionDef } from '../../lib/reactions';
import { YELLOW, useTheme } from '../../theme';

/**
 * The visual half of the emotional message engine.
 *
 * Every moment has two acts on one timeline (3 seconds or more):
 *   1. BURST    the reaction's own signature (heart, starburst, rings, wave…),
 *               in roughly the first 40% of the time
 *   2. SPRINKLE a fountain of yellow pieces and black/white specks that shoots
 *               up from the message, spreads across the chat, and drifts back
 *               down while fading
 *
 * One Animated.Value drives everything on the native thread; each particle is
 * an interpolation of it, so a big moment is still a single animation. Native
 * interpolation is piecewise-linear, so curves (ease-out rise, gravity fall)
 * are sampled into several points.
 */

/** Burst artwork is drawn this much larger than its base measurements. */
const BIG = 1.6;
/** The sprinkle of every reaction is drawn this much taller, wider and chunkier than its recipe. */
const SPRINKLE_SCALE = { height: 1.15, width: 1.1, size: 1.35 };
/** The burst act occupies this share of the timeline. */
const BURST_END = 0.4;

type Shape = 'heart' | 'star' | 'sparkle' | 'dot' | 'square' | 'diamond' | 'petal';
type Motion = 'out' | 'up' | 'fall' | 'bounce' | 'swirl' | 'down';
type Tone = 'yellow' | 'mono';
type Driver = Animated.AnimatedInterpolation<number>;

interface ParticleLayer {
  type: 'particles';
  count: number;
  shape: Shape;
  tone: Tone;
  motion: Motion;
  distance: number;
  size: number;
  delay?: number;
  spread?: number;
}
interface GlyphLayer {
  type: 'glyph';
  size: number;
  echo?: boolean;
}
interface RaysLayer {
  type: 'rays';
  count: number;
  length: number;
  tone: Tone;
  curved?: boolean;
  upward?: boolean;
}
interface RingsLayer {
  type: 'rings';
  count: number;
}
interface HaloLayer {
  type: 'halo';
  size: number;
  soft?: boolean;
}
interface WaveLayer {
  type: 'wave';
}
interface ConnectLayer {
  type: 'connect';
}

type BurstLayer = ParticleLayer | GlyphLayer | RaysLayer | RingsLayer | HaloLayer | WaveLayer | ConnectLayer;

/** The long, wide fountain that every moment ends with. */
interface Sprinkle {
  /** Yellow pieces in the reaction's own shape. */
  shape: Shape;
  count: number;
  /** Black/white specks mixed in. */
  specks: number;
  /** Peak height above the message, in points. */
  height: number;
  /** Total horizontal spread, in points. */
  width: number;
  size: number;
}

interface Recipe {
  burst: BurstLayer[];
  sprinkle: Sprinkle;
}

const RECIPES: Record<EffectKind, Recipe> = {
  // The signature: the biggest of all.
  heartSprinkle: {
    burst: [
      { type: 'halo', size: 110, soft: true },
      { type: 'glyph', size: 46 },
      { type: 'particles', count: 8, shape: 'heart', tone: 'yellow', motion: 'out', distance: 78, size: 16, delay: 0.1 },
      { type: 'particles', count: 10, shape: 'dot', tone: 'mono', motion: 'out', distance: 92, size: 4, delay: 0.16 },
    ],
    sprinkle: { shape: 'heart', count: 32, specks: 18, height: 380, width: 380, size: 18 },
  },
  starburst: {
    burst: [
      { type: 'glyph', size: 34 },
      { type: 'rays', count: 10, length: 28, tone: 'yellow' },
      { type: 'particles', count: 8, shape: 'dot', tone: 'mono', motion: 'out', distance: 80, size: 4, delay: 0.15 },
    ],
    sprinkle: { shape: 'star', count: 16, specks: 10, height: 290, width: 320, size: 12 },
  },
  confetti: {
    burst: [
      { type: 'particles', count: 12, shape: 'square', tone: 'yellow', motion: 'fall', distance: 80, size: 8 },
      { type: 'particles', count: 8, shape: 'diamond', tone: 'mono', motion: 'fall', distance: 70, size: 5, delay: 0.05 },
    ],
    sprinkle: { shape: 'square', count: 24, specks: 14, height: 330, width: 360, size: 9 },
  },
  celebrationBurst: {
    burst: [
      { type: 'glyph', size: 34 },
      { type: 'rays', count: 12, length: 24, tone: 'yellow', upward: true },
      { type: 'particles', count: 10, shape: 'dot', tone: 'mono', motion: 'up', distance: 90, size: 4, delay: 0.1 },
    ],
    sprinkle: { shape: 'diamond', count: 20, specks: 12, height: 330, width: 340, size: 8 },
  },
  energyBurst: {
    burst: [
      { type: 'halo', size: 80 },
      { type: 'glyph', size: 32, echo: true },
      { type: 'rays', count: 8, length: 32, tone: 'mono', curved: true },
      { type: 'particles', count: 8, shape: 'dot', tone: 'yellow', motion: 'out', distance: 90, size: 6, delay: 0.1 },
    ],
    sprinkle: { shape: 'dot', count: 20, specks: 12, height: 320, width: 330, size: 8 },
  },
  warmGlow: {
    burst: [
      { type: 'halo', size: 130, soft: true },
      { type: 'particles', count: 6, shape: 'sparkle', tone: 'yellow', motion: 'up', distance: 70, size: 12, delay: 0.15, spread: 0.6 },
    ],
    sprinkle: { shape: 'sparkle', count: 14, specks: 8, height: 240, width: 260, size: 11 },
  },
  sunshine: {
    burst: [
      { type: 'glyph', size: 34 },
      { type: 'rays', count: 14, length: 18, tone: 'yellow' },
      { type: 'particles', count: 8, shape: 'dot', tone: 'mono', motion: 'out', distance: 76, size: 4, delay: 0.15 },
    ],
    sprinkle: { shape: 'dot', count: 18, specks: 10, height: 280, width: 300, size: 8 },
  },
  bouncingEnergy: {
    burst: [
      { type: 'particles', count: 8, shape: 'dot', tone: 'yellow', motion: 'bounce', distance: 72, size: 9, spread: 0.7 },
      { type: 'rings', count: 1 },
      { type: 'rays', count: 5, length: 20, tone: 'mono', upward: true },
    ],
    sprinkle: { shape: 'dot', count: 18, specks: 10, height: 320, width: 300, size: 8 },
  },
  pulseRings: {
    burst: [
      { type: 'rings', count: 3 },
      { type: 'particles', count: 8, shape: 'dot', tone: 'mono', motion: 'out', distance: 76, size: 4, delay: 0.2 },
    ],
    sprinkle: { shape: 'dot', count: 16, specks: 10, height: 280, width: 300, size: 7 },
  },
  sparkleBurst: {
    burst: [
      { type: 'glyph', size: 30 },
      { type: 'particles', count: 8, shape: 'star', tone: 'yellow', motion: 'out', distance: 74, size: 14, delay: 0.08 },
      { type: 'particles', count: 6, shape: 'dot', tone: 'mono', motion: 'out', distance: 88, size: 3, delay: 0.2 },
    ],
    sprinkle: { shape: 'star', count: 18, specks: 10, height: 300, width: 330, size: 12 },
  },
  heartSparkles: {
    burst: [
      { type: 'particles', count: 4, shape: 'heart', tone: 'yellow', motion: 'up', distance: 64, size: 16, spread: 0.5 },
      { type: 'particles', count: 6, shape: 'sparkle', tone: 'mono', motion: 'up', distance: 74, size: 9, delay: 0.1, spread: 0.8 },
    ],
    sprinkle: { shape: 'heart', count: 14, specks: 8, height: 260, width: 280, size: 12 },
  },
  checkBurst: {
    burst: [
      { type: 'glyph', size: 32 },
      { type: 'particles', count: 8, shape: 'dot', tone: 'mono', motion: 'out', distance: 60, size: 4, delay: 0.12 },
    ],
    sprinkle: { shape: 'dot', count: 12, specks: 8, height: 220, width: 240, size: 7 },
  },
  petalSparkle: {
    burst: [
      { type: 'particles', count: 8, shape: 'petal', tone: 'yellow', motion: 'swirl', distance: 66, size: 12 },
      { type: 'particles', count: 6, shape: 'dot', tone: 'mono', motion: 'out', distance: 80, size: 3, delay: 0.2 },
    ],
    sprinkle: { shape: 'petal', count: 18, specks: 8, height: 280, width: 320, size: 11 },
  },
  haloBurst: {
    burst: [
      { type: 'halo', size: 110 },
      { type: 'rays', count: 10, length: 22, tone: 'yellow' },
      { type: 'particles', count: 8, shape: 'dot', tone: 'mono', motion: 'out', distance: 90, size: 3, delay: 0.2 },
    ],
    sprinkle: { shape: 'sparkle', count: 16, specks: 10, height: 280, width: 300, size: 11 },
  },
  starExpansion: {
    burst: [
      { type: 'glyph', size: 44 },
      { type: 'particles', count: 6, shape: 'star', tone: 'yellow', motion: 'out', distance: 76, size: 13, delay: 0.22 },
    ],
    sprinkle: { shape: 'star', count: 18, specks: 10, height: 310, width: 330, size: 13 },
  },
  wave: {
    burst: [{ type: 'wave' }, { type: 'particles', count: 6, shape: 'dot', tone: 'mono', motion: 'out', distance: 76, size: 3, delay: 0.3 }],
    sprinkle: { shape: 'dot', count: 16, specks: 10, height: 240, width: 340, size: 7 },
  },
  heartCluster: {
    burst: [
      { type: 'particles', count: 4, shape: 'heart', tone: 'yellow', motion: 'up', distance: 70, size: 18, spread: 0.3 },
      { type: 'particles', count: 8, shape: 'sparkle', tone: 'mono', motion: 'out', distance: 66, size: 8, delay: 0.15 },
    ],
    sprinkle: { shape: 'heart', count: 16, specks: 8, height: 280, width: 280, size: 13 },
  },
  upwardBurst: {
    burst: [
      { type: 'particles', count: 9, shape: 'dot', tone: 'yellow', motion: 'up', distance: 96, size: 7, spread: 0.55 },
      { type: 'rays', count: 5, length: 26, tone: 'mono', upward: true, curved: true },
    ],
    sprinkle: { shape: 'dot', count: 18, specks: 10, height: 340, width: 260, size: 8 },
  },
  twoHearts: {
    burst: [{ type: 'connect' }, { type: 'particles', count: 8, shape: 'sparkle', tone: 'mono', motion: 'out', distance: 60, size: 8, delay: 0.55 }],
    sprinkle: { shape: 'heart', count: 14, specks: 8, height: 270, width: 300, size: 12 },
  },
  haloSparkle: {
    burst: [
      { type: 'halo', size: 96, soft: true },
      { type: 'particles', count: 5, shape: 'star', tone: 'yellow', motion: 'down', distance: 56, size: 12, delay: 0.15, spread: 0.7 },
    ],
    sprinkle: { shape: 'star', count: 14, specks: 8, height: 260, width: 280, size: 10 },
  },
};

// ------------------------------------------------------------------ helpers --

/** Stable pseudo-random in [0, 1) per particle, identical on every device. */
function rand(i: number, salt: number): number {
  const x = Math.sin(i * 12.9898 + salt * 78.233) * 43758.5453;
  return x - Math.floor(x);
}

/** Sample an eased segment into piecewise-linear points the native driver can run. */
function segment(t0: number, t1: number, v0: number, v1: number, ease: (t: number) => number, steps = 6): [number, number][] {
  const points: [number, number][] = [];
  for (let k = 0; k <= steps; k += 1) {
    const f = k / steps;
    points.push([t0 + (t1 - t0) * f, v0 + (v1 - v0) * ease(f)]);
  }
  return points;
}

/** Join point lists into an interpolation, dropping duplicate inputs. */
function path(driver: Driver, ...parts: [number, number][][]): Driver {
  const inputRange: number[] = [];
  const outputRange: number[] = [];
  for (const part of parts) {
    for (const [t, v] of part) {
      if (inputRange.length && t <= inputRange[inputRange.length - 1]) continue;
      inputRange.push(t);
      outputRange.push(v);
    }
  }
  return driver.interpolate({ inputRange, outputRange, extrapolate: 'clamp' });
}

/** Outline variants of the centre glyphs, for light mode. */
const OUTLINE: Partial<Record<ReactionDef['glyph'], 'heart-outline' | 'star-outline' | 'sparkles-outline' | 'checkmark-outline' | 'sunny-outline' | 'trophy-outline' | 'flash-outline' | 'pulse-outline'>> = {
  heart: 'heart-outline',
  star: 'star-outline',
  sparkles: 'sparkles-outline',
  sunny: 'sunny-outline',
  trophy: 'trophy-outline',
  flash: 'flash-outline',
};

const easeOut = (t: number) => 1 - (1 - t) ** 3;
const easeIn = (t: number) => t * t;

function span(delay = 0): [number, number] {
  return [delay, Math.min(1, delay + 0.85)];
}

/**
 * One piece of a moment. `stroke` outlines it: yellow on white is too faint to
 * see (about 1.4:1), so in light mode every yellow piece gets a dark edge, the
 * same treatment as the like heart. Dark mode needs none.
 */
function shapeView(shape: Shape, size: number, color: string, stroke?: string) {
  const edge = stroke ? { borderWidth: Math.max(1.2, size / 14), borderColor: stroke } : null;
  const icon = (filled: 'heart' | 'star' | 'sparkles', outline: 'heart-outline' | 'star-outline' | 'sparkles-outline') => (
    <View style={{ width: size, height: size, alignItems: 'center', justifyContent: 'center' }}>
      <Ionicons name={filled} size={size} color={color} />
      {stroke ? (
        <View style={[StyleSheet.absoluteFill, styles.overlay]}>
          <Ionicons name={outline} size={size} color={stroke} />
        </View>
      ) : null}
    </View>
  );
  switch (shape) {
    case 'heart':
      return icon('heart', 'heart-outline');
    case 'star':
      return icon('star', 'star-outline');
    case 'sparkle':
      return icon('sparkles', 'sparkles-outline');
    case 'square':
      return <View style={[{ width: size, height: size * 0.6, backgroundColor: color, borderRadius: 1 }, edge]} />;
    case 'diamond':
      return <View style={[{ width: size, height: size, backgroundColor: color, transform: [{ rotate: '45deg' }] }, edge]} />;
    case 'petal':
      return <View style={[{ width: size * 0.6, height: size, backgroundColor: color, borderRadius: size }, edge]} />;
    case 'dot':
    default:
      return <View style={[{ width: size, height: size, borderRadius: size / 2, backgroundColor: color }, edge]} />;
  }
}

// ------------------------------------------------------------ act 1: burst --

function Particles({ layer, p, mono, stroke }: { layer: ParticleLayer; p: Driver; mono: string; stroke?: string }) {
  const color = layer.tone === 'yellow' ? YELLOW : mono;
  const edge = layer.tone === 'yellow' ? stroke : undefined;
  const [start, end] = span(layer.delay);
  const mid = start + (end - start) * 0.35;
  const spread = layer.spread ?? 1;
  const size = layer.size * (layer.shape === 'dot' ? 1.2 : BIG * 0.85);
  return (
    <>
      {Array.from({ length: layer.count }, (_, i) => {
        const radial = layer.motion === 'out' || layer.motion === 'swirl' || layer.motion === 'fall';
        const base = layer.motion === 'up' || layer.motion === 'bounce' ? -Math.PI / 2 : layer.motion === 'down' ? Math.PI / 2 : 0;
        const fan = radial ? Math.PI * 2 * spread : Math.PI * spread;
        const angle = radial ? base + (fan * i) / layer.count + (i % 2 ? 0.2 : -0.1) : base - fan / 2 + (fan * (i + 0.5)) / layer.count;
        const reach = layer.distance * BIG * (0.75 + ((i * 37) % 25) / 100);
        const dx = Math.cos(angle) * reach;
        const dy = Math.sin(angle) * reach;

        let translateX: Driver;
        let translateY: Driver;
        if (layer.motion === 'fall') {
          translateX = p.interpolate({ inputRange: [start, end], outputRange: [0, dx * 0.8], extrapolate: 'clamp' });
          translateY = p.interpolate({ inputRange: [start, mid, end], outputRange: [0, -Math.abs(dy) - 40, Math.abs(dy) * 0.3 + 10], extrapolate: 'clamp' });
        } else if (layer.motion === 'bounce') {
          const t = (f: number) => start + (end - start) * f;
          translateX = p.interpolate({ inputRange: [start, end], outputRange: [0, dx], extrapolate: 'clamp' });
          translateY = p.interpolate({ inputRange: [start, t(0.3), t(0.55), t(0.75), end], outputRange: [0, dy, dy * 0.6, dy * 0.9, dy * 0.75], extrapolate: 'clamp' });
        } else {
          translateX = p.interpolate({ inputRange: [start, end], outputRange: [0, dx], extrapolate: 'clamp' });
          translateY = p.interpolate({ inputRange: [start, end], outputRange: [0, dy], extrapolate: 'clamp' });
        }
        const opacity = p.interpolate({ inputRange: [start, start + 0.05, end - 0.25, end], outputRange: [0, 1, 1, 0], extrapolate: 'clamp' });
        const scale = p.interpolate({ inputRange: [start, mid, end], outputRange: [0.3, 1, 0.7], extrapolate: 'clamp' });
        const rotate =
          layer.motion === 'swirl' || layer.shape === 'square' || layer.shape === 'diamond'
            ? p.interpolate({ inputRange: [start, end], outputRange: ['0deg', `${i % 2 ? 200 : -160}deg`], extrapolate: 'clamp' })
            : '0deg';
        return (
          <Animated.View key={i} style={[styles.centered, { opacity, transform: [{ translateX }, { translateY }, { scale }, { rotate }] }]}>
            {shapeView(layer.shape, size, color, edge)}
          </Animated.View>
        );
      })}
    </>
  );
}

function Glyph({ layer, p, name, stroke }: { layer: GlyphLayer; p: Driver; name: ReactionDef['glyph']; stroke?: string }) {
  const size = layer.size * BIG;
  // On the full timeline: pop 1.0 -> 1.2 -> 0.95 -> 1.0 in the first ~0.4 s (the heart-tap curve),
  // stay while the sprinkle rains, then float up and fade.
  const scale = p.interpolate({ inputRange: [0, 0.06, 0.1, 0.14, 1], outputRange: [0.4, 1.2, 0.95, 1, 1], extrapolate: 'clamp' });
  const opacity = p.interpolate({ inputRange: [0, 0.03, 0.72, 0.95], outputRange: [0, 1, 1, 0], extrapolate: 'clamp' });
  const rise = p.interpolate({ inputRange: [0, 0.6, 1], outputRange: [0, -14, -60], extrapolate: 'clamp' });
  const echoScale = p.interpolate({ inputRange: [0.1, 0.2, 0.4], outputRange: [0.6, 1.5, 2], extrapolate: 'clamp' });
  const echoOpacity = p.interpolate({ inputRange: [0.1, 0.15, 0.4], outputRange: [0, 0.6, 0], extrapolate: 'clamp' });
  return (
    <>
      {layer.echo ? (
        <Animated.View style={[styles.centered, { opacity: echoOpacity, transform: [{ scale: echoScale }] }]}>
          <Ionicons name={name} size={size} color={YELLOW} />
        </Animated.View>
      ) : null}
      <Animated.View style={[styles.centered, { opacity, transform: [{ translateY: rise }, { scale }] }]}>
        <View style={{ width: size, height: size, alignItems: 'center', justifyContent: 'center' }}>
          <Ionicons name={name} size={size} color={YELLOW} />
          {stroke && OUTLINE[name] ? (
            <View style={[StyleSheet.absoluteFill, styles.overlay]}>
              <Ionicons name={OUTLINE[name]} size={size} color={stroke} />
            </View>
          ) : null}
        </View>
      </Animated.View>
    </>
  );
}

function Rays({ layer, p, mono, stroke }: { layer: RaysLayer; p: Driver; mono: string; stroke?: string }) {
  const color = layer.tone === 'yellow' ? YELLOW : mono;
  const edge = layer.tone === 'yellow' && stroke ? { borderWidth: 1, borderColor: stroke } : null;
  const length = layer.length * BIG;
  return (
    <>
      {Array.from({ length: layer.count }, (_, i) => {
        const fan = layer.upward ? Math.PI : Math.PI * 2;
        const angle = layer.upward ? -Math.PI + (fan * (i + 0.5)) / layer.count : (fan * i) / layer.count;
        const deg = (angle * 180) / Math.PI + 90 + (layer.curved ? 18 : 0);
        const inner = 36;
        const translateX = p.interpolate({ inputRange: [0.1, 0.6], outputRange: [Math.cos(angle) * inner, Math.cos(angle) * (inner + length)], extrapolate: 'clamp' });
        const translateY = p.interpolate({ inputRange: [0.1, 0.6], outputRange: [Math.sin(angle) * inner, Math.sin(angle) * (inner + length)], extrapolate: 'clamp' });
        const scaleY = p.interpolate({ inputRange: [0.1, 0.3, 0.7], outputRange: [0.1, 1, 0.2], extrapolate: 'clamp' });
        const opacity = p.interpolate({ inputRange: [0.1, 0.2, 0.65, 0.75], outputRange: [0, 1, 1, 0], extrapolate: 'clamp' });
        return (
          <Animated.View key={i} style={[styles.centered, { opacity, transform: [{ translateX }, { translateY }, { rotate: `${deg}deg` }, { scaleY }] }]}>
            <View style={[{ width: edge ? 5 : 3, height: length * 0.55, borderRadius: 2.5, backgroundColor: color }, edge]} />
          </Animated.View>
        );
      })}
    </>
  );
}

function Rings({ layer, p, stroke }: { layer: RingsLayer; p: Driver; stroke?: string }) {
  return (
    <>
      {Array.from({ length: layer.count }, (_, i) => {
        const start = i * 0.2;
        const scale = p.interpolate({ inputRange: [start, start + 0.6], outputRange: [0.3, 1.6 - i * 0.25], extrapolate: 'clamp' });
        const opacity = p.interpolate({ inputRange: [start, start + 0.1, start + 0.6], outputRange: [0, 0.9, 0], extrapolate: 'clamp' });
        return (
          <Animated.View key={i} style={[styles.centered, { opacity, transform: [{ scale }] }]}>
            <View style={{ width: 140, height: 140, borderRadius: 70, borderWidth: stroke ? 1.5 : 0, borderColor: stroke ?? 'transparent', padding: 0 }}>
              <View style={{ flex: 1, borderRadius: 70, borderWidth: 5, borderColor: YELLOW }} />
            </View>
          </Animated.View>
        );
      })}
    </>
  );
}

function Halo({ layer, p, light }: { layer: HaloLayer; p: Driver; light: boolean }) {
  const size = layer.size * BIG;
  const scale = p.interpolate({ inputRange: [0, 0.4, 1], outputRange: [0.5, 1.1, 1.3], extrapolate: 'clamp' });
  // A yellow glow on white needs more strength to read as a glow at all.
  const peak = (layer.soft ? 0.28 : 0.4) * (light ? 1.9 : 1);
  const opacity = p.interpolate({ inputRange: [0, 0.3, 1], outputRange: [0, peak, 0], extrapolate: 'clamp' });
  return (
    <Animated.View style={[styles.centered, { opacity, transform: [{ scale }] }]}>
      <View style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: YELLOW }} />
    </Animated.View>
  );
}

function Wave({ p, stroke }: { p: Driver; stroke?: string }) {
  const dots = 9;
  return (
    <>
      {Array.from({ length: dots }, (_, i) => {
        const x = (i - (dots - 1) / 2) * 22;
        const amp = 18 * Math.sin((i / (dots - 1)) * Math.PI) + 5;
        const phase = i % 2 ? 1 : -1;
        const translateY = p.interpolate({ inputRange: [0, 0.2, 0.4, 0.6, 0.8, 1], outputRange: [0, -amp * phase, amp * phase, -amp * phase, amp * phase * 0.5, 0] });
        const translateX = p.interpolate({ inputRange: [0, 0.5, 1], outputRange: [x - 10, x + 10, x - 5] });
        const opacity = p.interpolate({ inputRange: [0, 0.1, 0.8, 1], outputRange: [0, 1, 1, 0] });
        return (
          <Animated.View key={i} style={[styles.centered, { opacity, transform: [{ translateX }, { translateY }] }]}>
            {shapeView('dot', 11, YELLOW, stroke)}
          </Animated.View>
        );
      })}
    </>
  );
}

function Connect({ p, stroke }: { p: Driver; stroke?: string }) {
  const left = p.interpolate({ inputRange: [0, 0.5], outputRange: [-70, -14], extrapolate: 'clamp' });
  const right = p.interpolate({ inputRange: [0, 0.5], outputRange: [70, 14], extrapolate: 'clamp' });
  const scale = p.interpolate({ inputRange: [0.45, 0.55, 0.65], outputRange: [1, 1.25, 1], extrapolate: 'clamp' });
  const opacity = p.interpolate({ inputRange: [0, 0.08, 0.8, 1], outputRange: [0, 1, 1, 0], extrapolate: 'clamp' });
  return (
    <>
      <Animated.View style={[styles.centered, { opacity, transform: [{ translateX: left }, { scale }, { rotate: '-12deg' }] }]}>
        {shapeView('heart', 40, YELLOW, stroke)}
      </Animated.View>
      <Animated.View style={[styles.centered, { opacity, transform: [{ translateX: right }, { scale }, { rotate: '12deg' }] }]}>
        {shapeView('heart', 40, YELLOW, stroke)}
      </Animated.View>
    </>
  );
}

// ---------------------------------------------------------- act 2: sprinkle --

/**
 * The fountain. Each piece launches at its own moment, rises fast and slows
 * at its peak (ease-out), then falls back with gravity (ease-in), swaying a
 * little, and fades out as it lands near the message.
 */
function SprinkleRain({ sprinkle, p, mono, drift, stroke }: { sprinkle: Sprinkle; p: Driver; mono: string; drift: number; stroke?: string }) {
  const specks = Math.round(sprinkle.specks * 1.3);
  const total = sprinkle.count + specks;
  return (
    <>
      {Array.from({ length: total }, (_, i) => {
        const speck = i >= sprinkle.count;
        const r1 = rand(i, 1);
        const r2 = rand(i, 2);
        const r3 = rand(i, 3);
        const launch = 0.04 + r1 * 0.3; // staggered launches keep it raining for the whole moment
        const peakAt = launch + 0.16 + r2 * 0.08;
        const land = Math.min(1, peakAt + 0.42 + r3 * 0.12);
        const height = sprinkle.height * SPRINKLE_SCALE.height * (0.55 + r2 * 0.45);
        const endX = (r3 - 0.5) * sprinkle.width * SPRINKLE_SCALE.width + drift * (0.4 + r1 * 0.6);
        const peakX = endX * 0.55;
        const sway = (i % 2 ? 1 : -1) * (8 + r1 * 10);

        const translateY = path(
          p,
          [[0, 0]],
          segment(launch, peakAt, 0, -height, easeOut),
          segment(peakAt, land, -height, -height * 0.12, easeIn),
        );
        const translateX = path(
          p,
          [[0, 0]],
          segment(launch, peakAt, 0, peakX, easeOut, 3),
          [
            [peakAt + (land - peakAt) * 0.35, peakX + (endX - peakX) * 0.35 + sway],
            [peakAt + (land - peakAt) * 0.7, peakX + (endX - peakX) * 0.7 - sway],
            [land, endX],
          ],
        );
        const opacity = path(p, [
          [0, 0],
          [launch, 0],
          [launch + 0.03, 1],
          [land - 0.14, 1],
          [land, 0],
        ]);
        const scale = path(p, [
          [0, 0.3],
          [launch, 0.3],
          [peakAt, 1],
          [land, 0.75],
        ]);
        const rotate = p.interpolate({
          inputRange: [launch, land],
          outputRange: ['0deg', `${(i % 2 ? 1 : -1) * (sprinkle.shape === 'heart' || sprinkle.shape === 'star' ? 40 : 300)}deg`],
          extrapolate: 'clamp',
        });
        const size = speck ? 5 + r2 * 5 : sprinkle.size * SPRINKLE_SCALE.size * (0.7 + r1 * 0.6);
        return (
          <Animated.View key={i} style={[styles.centered, { opacity, transform: [{ translateX }, { translateY }, { scale }, { rotate }] }]}>
            {shapeView(speck ? (r1 > 0.5 ? 'dot' : 'square') : sprinkle.shape, size, speck ? mono : YELLOW, speck ? undefined : stroke)}
          </Animated.View>
        );
      })}
    </>
  );
}

/**
 * Plays one moment once, then calls onDone. Rendered at an anchor point (the
 * top of the message bubble); everything spreads out from there. With Reduce
 * Motion it shows a small yellow heart that fades in, stays, and fades out.
 */
export const ReactionEffect = memo(function ReactionEffect({
  reaction,
  reduceMotion,
  drift = 0,
  onDone,
}: {
  reaction: ReactionDef;
  reduceMotion: boolean;
  /** Horizontal pull of the sprinkle toward the middle of the screen, in points. */
  drift?: number;
  onDone: () => void;
}) {
  const { colors, dark } = useTheme();
  const stroke = dark ? undefined : colors.heartStroke;
  const p = useRef(new Animated.Value(0)).current;
  const done = useRef(onDone);
  done.current = onDone;

  useEffect(() => {
    const animation = Animated.timing(p, {
      toValue: 1,
      duration: reaction.durationMs,
      easing: Easing.linear,
      useNativeDriver: true,
    });
    animation.start(({ finished }) => {
      if (finished) done.current();
    });
    return () => animation.stop();
  }, [p, reaction]);

  const recipe = useMemo(() => RECIPES[reaction.effect], [reaction.effect]);
  // The burst runs, eased, in the first part of the timeline; the sprinkle uses all of it.
  const burst = useMemo(
    () => p.interpolate({ inputRange: segment(0, BURST_END, 0, 1, easeOut, 8).map(([t]) => t), outputRange: segment(0, BURST_END, 0, 1, easeOut, 8).map(([, v]) => v), extrapolate: 'clamp' }),
    [p],
  );
  const full = useMemo(() => p.interpolate({ inputRange: [0, 1], outputRange: [0, 1] }), [p]);

  if (reduceMotion) {
    const opacity = p.interpolate({ inputRange: [0, 0.1, 0.85, 1], outputRange: [0, 1, 1, 0] });
    const scale = p.interpolate({ inputRange: [0, 0.15, 1], outputRange: [0.9, 1.05, 1] });
    return (
      <View pointerEvents="none" style={styles.anchor}>
        <Animated.View style={[styles.centered, { opacity, transform: [{ scale }] }]}>
          {shapeView('heart', 28, YELLOW, stroke)}
        </Animated.View>
      </View>
    );
  }

  return (
    <View pointerEvents="none" style={styles.anchor}>
      <SprinkleRain sprinkle={recipe.sprinkle} p={full} mono={colors.text} drift={drift} stroke={stroke} />
      {recipe.burst.map((layer, i) => {
        switch (layer.type) {
          case 'particles':
            return <Particles key={i} layer={layer} p={burst} mono={colors.text} stroke={stroke} />;
          case 'glyph':
            return <Glyph key={i} layer={layer} p={full} name={reaction.glyph} stroke={stroke} />;
          case 'rays':
            return <Rays key={i} layer={layer} p={burst} mono={colors.text} stroke={stroke} />;
          case 'rings':
            return <Rings key={i} layer={layer} p={burst} stroke={stroke} />;
          case 'halo':
            return <Halo key={i} layer={layer} p={burst} light={!dark} />;
          case 'wave':
            return <Wave key={i} p={burst} stroke={stroke} />;
          case 'connect':
            return <Connect key={i} p={burst} stroke={stroke} />;
          default:
            return null;
        }
      })}
    </View>
  );
});

const styles = StyleSheet.create({
  // Outline drawn exactly over its filled twin.
  overlay: { alignItems: 'center', justifyContent: 'center' },
  // A zero-size anchor: the effect is drawn around this point and never takes up layout space.
  anchor: { width: 0, height: 0, overflow: 'visible' },
  centered: { position: 'absolute', left: 0, top: 0, alignItems: 'center', justifyContent: 'center', width: 0, height: 0, overflow: 'visible' },
});
