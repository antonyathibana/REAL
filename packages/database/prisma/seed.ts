/**
 * Development seed data.
 *
 *   npm run db:seed              # seed an empty database
 *   npm run db:seed -- --reset   # remove previous seed accounts first
 *
 * EVERYTHING HERE IS FICTIONAL. Names are invented, every email address uses
 * the reserved `seed.real.example` domain, and "verified" accounts are
 * marked verified by this script, not by any identity provider. The script
 * refuses to run with NODE_ENV=production.
 *
 * Produces: 100 users (personal, creator, business, organisation; public and
 * private; some identity-verified), 500 posts (text, image, poll, quote,
 * link), short-video reels (when ffmpeg is installed), comments, replies,
 * likes, reactions, reposts, bookmarks, follows,
 * hashtags, stories, direct and group conversations, notifications, reports
 * with moderation cases, moderation rules, staff accounts and analytics.
 */
import { createHmac, randomBytes } from 'node:crypto';
import { hash } from '@node-rs/argon2';
import { getEnv } from '@app/config';
import { DEFAULT_RULES } from '@app/moderation';
import { extractHashtags } from '@app/types';
import { Prisma, disconnectPrisma, getPrisma } from '../src/index';

const SEED_DOMAIN = 'seed.real.example';
const prisma = getPrisma();

// ----------------------------------------------------------------- helpers --

/** Deterministic PRNG, so every seed run produces the same world. */
function mulberry32(seed: number) {
  let a = seed;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rand = mulberry32(20261002);
const int = (min: number, max: number) => Math.floor(rand() * (max - min + 1)) + min;
const pick = <T>(list: readonly T[]): T => list[Math.floor(rand() * list.length)]!;
const chance = (p: number) => rand() < p;
function sample<T>(list: readonly T[], n: number): T[] {
  const copy = [...list];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rand() * (i + 1));
    [copy[i], copy[j]] = [copy[j]!, copy[i]!];
  }
  return copy.slice(0, Math.min(n, copy.length));
}

/** UUIDv7 for a given instant, so seeded ids sort like their timestamps. */
function uuidv7(at: Date): string {
  const ms = BigInt(at.getTime());
  const bytes = Buffer.alloc(16);
  bytes.writeUIntBE(Number(ms >> 16n), 0, 4);
  bytes.writeUIntBE(Number(ms & 0xffffn), 4, 2);
  for (let i = 6; i < 16; i += 1) bytes[i] = Math.floor(rand() * 256);
  bytes[6] = (bytes[6]! & 0x0f) | 0x70;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

const HOUR = 3600_000;
const DAY = 24 * HOUR;
const NOW = Date.now();
/** A time within the last `days`, biased towards the present. */
const recent = (days: number) => new Date(NOW - Math.floor(Math.pow(rand(), 1.8) * days * DAY) - int(1, 50) * 60_000);
const after = (date: Date, maxHours: number) => new Date(Math.min(NOW - 30_000, date.getTime() + int(1, Math.max(2, maxHours * 60)) * 60_000));

async function inChunks<T>(rows: T[], size: number, write: (chunk: T[]) => Promise<unknown>): Promise<void> {
  for (let i = 0; i < rows.length; i += size) await write(rows.slice(i, i + size));
}

// ------------------------------------------------------------------- data --

const FIRST = ['Aarav', 'Diya', 'Kabir', 'Meera', 'Rohan', 'Ananya', 'Vikram', 'Sana', 'Arjun', 'Priya', 'Dev', 'Ishita', 'Nikhil', 'Tara', 'Imran', 'Kavya', 'Rahul', 'Zoya', 'Aditya', 'Nandini', 'Farhan', 'Lakshmi', 'Siddharth', 'Pooja', 'Manav', 'Riya', 'Karthik', 'Simran', 'Yusuf', 'Aditi'];
const LAST = ['Demo', 'Sample', 'Testwala', 'Fictional', 'Placeholder', 'Example', 'Mockson', 'Seedkar', 'Kalpanik', 'Namoona'];
const CITIES = ['Mumbai', 'Bengaluru', 'Delhi', 'Chennai', 'Kolkata', 'Hyderabad', 'Pune', 'Jaipur', 'Kochi', 'Lucknow', 'Ahmedabad', 'Guwahati'];

const TOPICS: { tags: string[]; lines: string[] }[] = [
  { tags: ['cricket', 'ipl'], lines: ['That last over was pure theatre.', 'Gully cricket rules: one tip one hand counts.', 'Whoever invented the super over deserves a medal.', 'Net practice at 6am hits different.'] },
  { tags: ['monsoon', 'chai'], lines: ['First rain of the season and the whole street smells like wet earth.', 'Chai, pakoras and a window seat. That is the post.', 'Umbrella forgot me again.', 'Cutting chai tastes better when it is pouring.'] },
  { tags: ['streetfood', 'foodie'], lines: ['Found a vada pav stall that deserves its own pin code.', 'Pani puri is a competitive sport and I am training.', 'Ranking dosas: the crispy ones win, no debate.', 'Momos at midnight were a good decision.'] },
  { tags: ['startups', 'buildinpublic'], lines: ['Shipped a tiny feature today. Small wins add up.', 'Talked to five users before writing a single line of code.', 'Bootstrapping teaches you to count every rupee twice.', 'Our first paying customer. Framing the invoice.'] },
  { tags: ['coding', 'opensource'], lines: ['Finally fixed the bug. It was a missing await. It is always a missing await.', 'Wrote docs before code for once. Would recommend.', 'Reviewing pull requests with chai is self care.', 'Refactored 400 lines into 60. Feeling powerful.'] },
  { tags: ['travel', 'trains'], lines: ['Side lower berth, window open, hills going past.', 'Overnight train journeys are the best way to see the country.', 'Packed for two days, carried snacks for a week.', 'The station chai test: if it is good, the city is good.'] },
  { tags: ['photography', 'goldenhour'], lines: ['Golden hour on the terrace never misses.', 'Shot this on a phone and a lot of patience.', 'Street portraits teach you to say namaste first.', 'Monochrome makes the old city look timeless.'] },
  { tags: ['books', 'reading'], lines: ['Finished a book in one sitting. Regret nothing, slept nowhere.', 'Second-hand bookshops smell like possibility.', 'Currently reading three books and committing to none.', 'A good library card is the best subscription.'] },
  { tags: ['fitness', 'yoga'], lines: ['Sunrise yoga, day 30. The mat finally feels like home.', 'Rest days are part of the plan, apparently.', 'Ran 5k without stopping for the first time.', 'Stretching is free and I still avoid it.'] },
  { tags: ['music', 'indie'], lines: ['This indie playlist has been on loop all week.', 'Learning the tabla one stubborn finger at a time.', 'Live gigs in small rooms beat stadiums.', 'Old film songs on a rainy evening. Perfect.'] },
  { tags: ['diwali', 'festivals'], lines: ['Rangoli attempt number three finally looks intentional.', 'The whole building smells of ghee and good decisions.', 'Lights up, sweets ready, family loud.', 'Handmade diyas this year. Lopsided but ours.'] },
  { tags: ['bengaluru', 'traffic'], lines: ['Bengaluru weather is undefeated today.', 'Silk Board, we meet again.', 'Filter coffee before any meeting. Non-negotiable.', 'Walked instead of taking a cab and arrived earlier.'] },
  { tags: ['नमस्ते', 'हिंदी'], lines: ['आज का दिन बहुत अच्छा रहा। सबको नमस्ते!', 'चाय के बिना सुबह अधूरी है।', 'बारिश और गरमा-गरम पकौड़े, और क्या चाहिए।'] },
  { tags: ['தமிழ்', 'சென்னை'], lines: ['இன்று மெரினா கடற்கரையில் அருமையான மாலை.', 'ஃபில்டர் காபி இல்லாமல் நாள் தொடங்காது.'] },
];

const COMMENTS = ['Love this!', 'So true.', 'Saving this for later.', 'This made my day.', 'Hard agree.', 'Where is this? Need to visit.', 'Haha, same here.', 'Beautifully put.', 'Adding this to my list.', 'Could not have said it better.', 'बहुत बढ़िया!', 'Wow, great shot.', 'Tell me more!', 'Underrated opinion.', 'Okay this is the content I signed up for.'];
const DM_LINES = ['Hey! Long time.', 'Did you see that post about the train trip?', 'Coffee this weekend?', 'Sending you the playlist now.', 'Haha yes, exactly that.', 'Let me check and get back to you.', 'That is brilliant news!', 'Running ten minutes late, sorry.', 'Thanks for the recommendation, loved it.', 'Call later?'];
const POLLS = [
  { q: 'The correct way to drink chai?', o: ['Cutting, in a glass', 'Kulhad', 'Big mug at home', 'Coffee person, sorry'] },
  { q: 'Best time to write code?', o: ['Early morning', 'Late night', 'After lunch (brave)'] },
  { q: 'Weekend plan?', o: ['Trek', 'Movie marathon', 'Sleep', 'Finish side project'] },
  { q: 'Which format do you actually watch?', o: ['T20', 'ODI', 'Test'] },
];

interface SeedUser {
  id: string;
  username: string;
  displayName: string;
  accountType: 'PERSONAL' | 'CREATOR' | 'BUSINESS' | 'ORGANIZATION';
  isPrivate: boolean;
  identityVerified: boolean;
  official: boolean;
  creatorVerified: boolean;
  createdAt: Date;
  interests: number[];
  /** Popularity weight: how likely others are to follow / engage. */
  weight: number;
}

/** Named accounts that make the demo easy to explore. */
const NAMED: Partial<SeedUser>[] = [
  { username: 'demo', displayName: 'Demo User', accountType: 'PERSONAL', identityVerified: true, weight: 6 },
  { username: 'asha_creates', displayName: 'Asha Creates (demo)', accountType: 'CREATOR', identityVerified: true, creatorVerified: true, weight: 14 },
  { username: 'chaipoint_demo', displayName: 'Chai Point Demo Café', accountType: 'BUSINESS', identityVerified: true, official: true, weight: 10 },
  { username: 'greenearth_demo', displayName: 'Green Earth Demo Trust', accountType: 'ORGANIZATION', identityVerified: true, official: true, weight: 8 },
  { username: 'admin_demo', displayName: 'Admin (demo staff)', accountType: 'PERSONAL', identityVerified: true, weight: 1 },
  { username: 'moderator_demo', displayName: 'Moderator (demo staff)', accountType: 'PERSONAL', weight: 1 },
  { username: 'private_demo', displayName: 'Private Demo', accountType: 'PERSONAL', isPrivate: true, weight: 2 },
];

function buildUsers(): SeedUser[] {
  const users: SeedUser[] = [];
  for (let i = 0; i < 100; i += 1) {
    const named = NAMED[i];
    const first = FIRST[i % FIRST.length]!;
    const last = LAST[Math.floor(i / FIRST.length) % LAST.length]!;
    const createdAt = new Date(NOW - int(20, 400) * DAY);
    const type: SeedUser['accountType'] = named?.accountType ?? (i % 12 === 0 ? 'CREATOR' : i % 19 === 0 ? 'BUSINESS' : 'PERSONAL');
    users.push({
      id: uuidv7(createdAt),
      username: named?.username ?? `${first.toLowerCase()}_${last.toLowerCase()}${i}`,
      displayName: named?.displayName ?? `${first} ${last}`,
      accountType: type,
      isPrivate: named?.isPrivate ?? (!named && i % 23 === 0),
      identityVerified: named?.identityVerified ?? (!named && i % 9 === 0),
      official: named?.official ?? false,
      creatorVerified: named?.creatorVerified ?? (type === 'CREATOR' && i % 24 === 0),
      createdAt,
      interests: sample([...TOPICS.keys()], int(2, 4)),
      weight: named?.weight ?? (type === 'CREATOR' ? int(4, 9) : type === 'BUSINESS' ? int(3, 6) : int(1, 4)),
    });
  }
  return users;
}

function weightedPick(users: SeedUser[], total: number): SeedUser {
  let roll = rand() * total;
  for (const user of users) {
    roll -= user.weight;
    if (roll <= 0) return user;
  }
  return users[users.length - 1]!;
}

// ------------------------------------------------------------------ images --

interface SeedImage {
  variants: Record<string, { key: string; width: number; height: number; mimeType: string; bytes: number }>;
  width: number;
  height: number;
  bytes: number;
}

const PALETTES = [
  ['#f6a623', '#e2570f'], ['#0b7a75', '#1565c0'], ['#c2185b', '#5e35b1'], ['#2e7d32', '#f6a623'],
  ['#37474f', '#0b7a75'], ['#e2570f', '#c2185b'], ['#1565c0', '#5e35b1'], ['#f6a623', '#2e7d32'],
  ['#5e35b1', '#0b7a75'], ['#c62828', '#f6a623'], ['#00838f', '#e2570f'], ['#4e342e', '#f6a623'],
];

/**
 * Generate abstract gradient images and store real renditions in the media
 * bucket, so image posts and avatars render exactly like processed uploads.
 * Returns [] when object storage is unreachable (the seed continues without).
 */
async function generateImages(count: number, prefix: string, square: boolean): Promise<SeedImage[]> {
  try {
    const [{ default: sharp }, { getStorage }] = await Promise.all([import('sharp'), import('@app/storage')]);
    const storage = getStorage();
    await storage.ping();
    const images: SeedImage[] = [];
    for (let i = 0; i < count; i += 1) {
      const [a, b] = PALETTES[i % PALETTES.length]!;
      const width = square ? 640 : [1600, 1200, 1400][i % 3]!;
      const height = square ? 640 : [1000, 1500, 1050][i % 3]!;
      const circles = Array.from({ length: 5 }, (_, c) => {
        const r = 60 + ((i * 37 + c * 91) % 260);
        return `<circle cx="${((i * 131 + c * 277) % width)}" cy="${((i * 71 + c * 193) % height)}" r="${r}" fill="#fff" fill-opacity="${0.05 + c * 0.03}"/>`;
      }).join('');
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient></defs><rect width="100%" height="100%" fill="url(#g)"/>${circles}</svg>`;
      const sizes = square ? [['thumb', 96], ['medium', 320]] as const : [['thumb', 320], ['medium', 960]] as const;
      const variants: SeedImage['variants'] = {};
      let bytes = 0;
      for (const [name, w] of sizes) {
        const { data, info } = await sharp(Buffer.from(svg)).resize({ width: w }).webp({ quality: 80 }).toBuffer({ resolveWithObject: true });
        const key = `seed/${prefix}/${i}/${name}.webp`;
        await storage.put('media', key, data, { contentType: 'image/webp', immutable: true });
        variants[name] = { key, width: info.width, height: info.height, mimeType: 'image/webp', bytes: data.length };
        bytes += data.length;
      }
      images.push({ variants, width, height, bytes });
    }
    return images;
  } catch (err) {
    console.warn(`[seed] object storage unavailable — continuing without ${prefix} images (${(err as Error).message})`);
    return [];
  }
}

// ------------------------------------------------------------------- videos --

interface SeedVideo {
  variants: Record<string, { key: string; width: number; height: number; mimeType: string; bytes: number }>;
  posterKey: string;
  width: number;
  height: number;
  durationMs: number;
  bytes: number;
}

const REEL_CAPTIONS = [
  'Colours for a slow evening.',
  'Looped this for ten minutes straight.',
  'Monsoon light, more or less.',
  'Made with a gradient and a lot of patience.',
  'Soft focus Sunday.',
  'A calm one for your feed.',
];

/**
 * Generate short vertical clips (animated colour gradients with a quiet tone)
 * and store them like processed uploads: an H.264 "480p" rendition with the
 * index up front for streaming, plus a WebP poster. Needs ffmpeg and object
 * storage; returns [] when either is missing, and the seed simply has no reels.
 */
async function generateVideos(count: number): Promise<SeedVideo[]> {
  const [{ execFile }, { promisify }, fs, os, nodePath] = await Promise.all([
    import('node:child_process'),
    import('node:util'),
    import('node:fs/promises'),
    import('node:os'),
    import('node:path'),
  ]);
  const run = promisify(execFile);
  const ffmpeg = process.env.FFMPEG_PATH ?? 'ffmpeg';
  const workDir = await fs.mkdtemp(nodePath.join(os.tmpdir(), 'real-seed-video-'));
  try {
    await run(ffmpeg, ['-version']);
    const [{ default: sharp }, { getStorage }] = await Promise.all([import('sharp'), import('@app/storage')]);
    const storage = getStorage();
    await storage.ping();
    const videos: SeedVideo[] = [];
    const width = 480;
    const height = 854;
    for (let i = 0; i < count; i += 1) {
      const [a, b] = PALETTES[(i * 5 + 2) % PALETTES.length]!;
      const seconds = 5 + (i % 3);
      const file = nodePath.join(workDir, `reel-${i}.mp4`);
      const poster = nodePath.join(workDir, `reel-${i}.jpg`);
      await run(ffmpeg, [
        '-y', '-loglevel', 'error',
        '-f', 'lavfi', '-i', `gradients=s=${width}x${height}:c0=${a.replace('#', '0x')}:c1=${b.replace('#', '0x')}:x0=0:y0=0:x1=${width}:y1=${height}:nb_colors=2:speed=0.06:rate=24:duration=${seconds}`,
        '-f', 'lavfi', '-i', `sine=frequency=${220 + i * 30}:duration=${seconds}`,
        '-filter:a', 'volume=0.08',
        '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '30', '-pix_fmt', 'yuv420p',
        '-c:a', 'aac', '-b:a', '64k', '-movflags', '+faststart', '-shortest', file,
      ]);
      await run(ffmpeg, ['-y', '-loglevel', 'error', '-ss', '1', '-i', file, '-frames:v', '1', poster]);
      const videoBytes = await fs.readFile(file);
      const posterBytes = await sharp(poster).webp({ quality: 80 }).toBuffer();
      const key = `seed/reels/${i}/480p.mp4`;
      const posterKey = `seed/reels/${i}/poster.webp`;
      await storage.put('media', key, videoBytes, { contentType: 'video/mp4', immutable: true });
      await storage.put('media', posterKey, posterBytes, { contentType: 'image/webp', immutable: true });
      videos.push({
        variants: { '480p': { key, width, height, mimeType: 'video/mp4', bytes: videoBytes.length } },
        posterKey,
        width,
        height,
        durationMs: seconds * 1000,
        bytes: videoBytes.length,
      });
    }
    return videos;
  } catch (err) {
    console.warn(`[seed] ffmpeg or object storage unavailable — continuing without reels (${(err as Error).message.split('\n')[0]})`);
    return [];
  } finally {
    await fs.rm(workDir, { recursive: true, force: true });
  }
}

// -------------------------------------------------------------------- main --

async function main() {
  const env = getEnv();
  if (env.isProduction) throw new Error('Refusing to seed: NODE_ENV=production.');

  const reset = process.argv.includes('--reset');
  const existing = await prisma.user.count({ where: { email: { endsWith: `@${SEED_DOMAIN}` } } });
  if (existing > 0) {
    if (!reset) {
      console.log(`[seed] ${existing} seed accounts already exist. Run with --reset to replace them.`);
      return;
    }
    console.log(`[seed] removing ${existing} previous seed accounts…`);
    await prisma.report.deleteMany({ where: { reporter: { email: { endsWith: `@${SEED_DOMAIN}` } } } });
    await prisma.moderationCase.deleteMany({ where: { targetUser: { email: { endsWith: `@${SEED_DOMAIN}` } } } });
    await prisma.conversation.deleteMany({ where: { createdBy: { email: { endsWith: `@${SEED_DOMAIN}` } } } });
    await prisma.user.deleteMany({ where: { email: { endsWith: `@${SEED_DOMAIN}` } } });
    await prisma.hashtag.deleteMany({ where: { posts: { none: {} } } });
    await prisma.analyticsEvent.deleteMany({});
    await prisma.analyticsDaily.deleteMany({});
  }

  // One password for every seed account: taken from SEED_PASSWORD, or
  // generated and printed. Never a value baked into the source.
  const password = process.env.SEED_PASSWORD ?? `Seed-${randomBytes(9).toString('base64url')}`;
  const passwordHash = await hash(password, { algorithm: 2, memoryCost: 19_456, timeCost: 2, parallelism: 1 });

  const users = buildUsers();
  const totalWeight = users.reduce((sum, u) => sum + u.weight, 0);
  console.log('[seed] generating images…');
  const [avatars, photos] = await Promise.all([generateImages(24, 'avatars', true), generateImages(12, 'photos', false)]);
  console.log('[seed] generating short videos…');
  const videos = await generateVideos(8);
  const mediaBucket = env.buckets.media;

  // ---- users -----------------------------------------------------------------
  console.log('[seed] users…');
  await prisma.user.createMany({
    data: users.map((u, i) => ({
      id: u.id,
      email: `${u.username}@${SEED_DOMAIN}`,
      username: u.username,
      passwordHash,
      accountType: u.accountType,
      emailVerifiedAt: u.createdAt,
      createdAt: u.createdAt,
      lastLoginAt: recent(10),
      lastActiveAt: chance(0.7) ? recent(i < 40 ? 1.5 : 9) : recent(40),
    })),
  });

  const avatarMedia = avatars.length
    ? users.filter((_, i) => i < 7 || chance(0.6)).map((u, i) => {
        const image = avatars[i % avatars.length]!;
        return { id: uuidv7(u.createdAt), ownerId: u.id, image };
      })
    : [];
  if (avatarMedia.length) {
    await prisma.mediaAsset.createMany({
      data: avatarMedia.map((m) => ({
        id: m.id,
        ownerId: m.ownerId,
        kind: 'IMAGE' as const,
        purpose: 'AVATAR' as const,
        status: 'READY' as const,
        scanStatus: 'SKIPPED' as const,
        uploadKey: `seed/raw/${m.id}`,
        bucket: mediaBucket,
        mimeType: 'image/webp',
        sizeBytes: BigInt(m.image.bytes),
        width: 640,
        height: 640,
        variants: m.image.variants as unknown as Prisma.InputJsonValue,
      })),
    });
  }
  const avatarOf = new Map(avatarMedia.map((m) => [m.ownerId, m.id]));

  await prisma.userProfile.createMany({
    data: users.map((u) => ({
      userId: u.id,
      displayName: u.displayName,
      bio: `${u.interests.map((t) => `#${TOPICS[t]!.tags[0]}`).join(' ')} · Fictional demo account for local development.`,
      location: `${pick(CITIES)}, India`,
      website: u.accountType === 'BUSINESS' || u.accountType === 'ORGANIZATION' ? `https://${u.username.replace(/_/g, '-')}.example` : null,
      category: u.accountType === 'CREATOR' ? pick(['Photographer', 'Writer', 'Musician', 'Food blogger']) : u.accountType === 'BUSINESS' ? pick(['Café', 'Bookshop', 'Studio']) : u.accountType === 'ORGANIZATION' ? 'Non-profit' : null,
      contactEmail: u.accountType === 'BUSINESS' || u.accountType === 'ORGANIZATION' ? `hello@${u.username.replace(/_/g, '-')}.example` : null,
      avatarMediaId: avatarOf.get(u.id) ?? null,
      isIdentityVerified: u.identityVerified,
      isOfficial: u.official,
      isCreatorVerified: u.creatorVerified,
      createdAt: u.createdAt,
    })),
  });
  await prisma.userSetting.createMany({ data: users.map((u) => ({ userId: u.id })) });
  await prisma.userPrivacy.createMany({ data: users.map((u) => ({ userId: u.id, isPrivate: u.isPrivate })) });
  await prisma.consentRecord.createMany({
    data: users.flatMap((u) => [
      { userId: u.id, purpose: 'TERMS_OF_SERVICE' as const, version: 'seed', grantedAt: u.createdAt },
      { userId: u.id, purpose: 'PRIVACY_POLICY' as const, version: 'seed', grantedAt: u.createdAt },
    ]),
  });

  // Verification records for the "verified" demo accounts. These are written
  // by the seed, clearly attributed to it, and involve no real identity data.
  const verifications = users.flatMap((u) => {
    const rows: Prisma.UserVerificationCreateManyInput[] = [];
    const verifiedAt = after(u.createdAt, 72);
    if (u.identityVerified) rows.push({ userId: u.id, type: 'IDENTITY', status: 'VERIFIED', provider: 'seed', method: 'SEED_DATA', referenceId: `seed-${u.username}`, verifiedAt });
    if (u.official) rows.push({ userId: u.id, type: 'BUSINESS', status: 'VERIFIED', provider: 'manual-review', method: 'MANUAL_REVIEW', verifiedAt });
    if (u.creatorVerified) rows.push({ userId: u.id, type: 'CREATOR', status: 'VERIFIED', provider: 'manual-review', method: 'MANUAL_REVIEW', verifiedAt });
    return rows;
  });
  await prisma.userVerification.createMany({ data: verifications });
  await prisma.verificationIdentityLink.createMany({
    data: users
      .filter((u) => u.identityVerified)
      .map((u) => ({
        userId: u.id,
        provider: 'seed',
        fingerprint: createHmac('sha256', env.IDENTITY_FINGERPRINT_PEPPER).update(`seed\u0000seed-identity:${u.username}`).digest('hex'),
      })),
  });
  // A pending business application, so the admin verification queue has work.
  const applicant = users.find((u) => u.accountType === 'BUSINESS' && !u.official && u.identityVerified) ?? users.find((u) => u.accountType === 'BUSINESS' && !u.official);
  if (applicant) {
    await prisma.userVerification.create({ data: { userId: applicant.id, type: 'BUSINESS', status: 'PENDING', provider: 'manual-review', method: 'MANUAL_REVIEW' } });
    await prisma.verificationAttempt.create({
      data: {
        userId: applicant.id,
        type: 'BUSINESS',
        provider: 'manual-review',
        status: 'REDIRECTED',
        stateHash: 'seed',
        applicantNote: 'Fictional application: neighbourhood café, listed at our example website.',
        expiresAt: new Date(NOW + 60 * DAY),
      },
    });
  }

  // Staff. Roles live in admin_users, never on the user row.
  const admin = users.find((u) => u.username === 'admin_demo')!;
  const moderator = users.find((u) => u.username === 'moderator_demo')!;
  await prisma.adminUser.createMany({
    data: [
      { userId: admin.id, role: 'SUPER_ADMIN' },
      { userId: moderator.id, role: 'MODERATOR', createdById: admin.id },
    ],
  });
  const moderatorStaff = await prisma.adminUser.findUniqueOrThrow({ where: { userId: moderator.id } });

  // ---- follows ---------------------------------------------------------------
  console.log('[seed] social graph…');
  const followPairs = new Set<string>();
  const follows: Prisma.FollowCreateManyInput[] = [];
  const requests: Prisma.FollowRequestCreateManyInput[] = [];
  for (const follower of users) {
    const wanted = follower.username === 'demo' ? 30 : int(8, 24);
    let guard = 0;
    let made = 0;
    while (made < wanted && guard < 400) {
      guard += 1;
      const target = weightedPick(users, totalWeight);
      const key = `${follower.id}:${target.id}`;
      if (target.id === follower.id || followPairs.has(key)) continue;
      followPairs.add(key);
      if (target.isPrivate && chance(0.4)) {
        requests.push({ requesterId: follower.id, targetId: target.id, createdAt: recent(6) });
        continue;
      }
      follows.push({ followerId: follower.id, followingId: target.id, createdAt: recent(120) });
      made += 1;
    }
  }
  await inChunks(follows, 1000, (chunk) => prisma.follow.createMany({ data: chunk, skipDuplicates: true }));
  await prisma.followRequest.createMany({ data: requests, skipDuplicates: true });
  const followersOf = new Map<string, string[]>();
  for (const f of follows) followersOf.set(f.followingId, [...(followersOf.get(f.followingId) ?? []), f.followerId]);

  // ---- posts -----------------------------------------------------------------
  console.log('[seed] posts…');
  interface SeedPost { id: string; authorId: string; createdAt: Date; content: string; tags: string[]; type: 'TEXT' | 'IMAGE' | 'POLL' | 'LINK' | 'REEL'; visibility: 'PUBLIC' | 'FOLLOWERS'; quotedPostId: string | null; poll?: (typeof POLLS)[number]; photo?: SeedImage; video?: SeedVideo }
  const posts: SeedPost[] = [];
  // Reels: one per generated clip, posted by creators and other public accounts.
  const reelAuthors = [...users.filter((u) => u.accountType === 'CREATOR' && !u.isPrivate), ...users.filter((u) => !u.isPrivate)];
  videos.forEach((video, i) => {
    const author = reelAuthors[i % reelAuthors.length]!;
    const topic = TOPICS[author.interests[0] ?? 0]!;
    const createdAt = recent(6);
    const tags = ['reels', topic.tags[0]!];
    posts.push({
      id: uuidv7(createdAt),
      authorId: author.id,
      createdAt,
      content: `${REEL_CAPTIONS[i % REEL_CAPTIONS.length]} ${tags.map((t) => `#${t}`).join(' ')}`,
      tags,
      type: 'REEL',
      visibility: 'PUBLIC',
      quotedPostId: null,
      video,
    });
  });
  for (let i = 0; i < 500; i += 1) {
    const author = weightedPick(users, totalWeight);
    const topic = TOPICS[chance(0.7) ? pick(author.interests) : int(0, TOPICS.length - 1)]!;
    const createdAt = recent(14);
    const tags = chance(0.85) ? sample(topic.tags, int(1, topic.tags.length)) : [];
    let content = `${pick(topic.lines)}${tags.length ? ` ${tags.map((t) => `#${t}`).join(' ')}` : ''}`;
    if (chance(0.08)) content += ` @${pick(users).username}`;

    let type: SeedPost['type'] = 'TEXT';
    let poll: SeedPost['poll'];
    let photo: SeedPost['photo'];
    const roll = rand();
    if (photos.length && roll < 0.18) {
      type = 'IMAGE';
      photo = pick(photos);
    } else if (roll < 0.23) {
      type = 'POLL';
      poll = pick(POLLS);
      content = `${poll.q}${tags.length ? ` #${tags[0]}` : ''}`;
    } else if (roll < 0.27) {
      type = 'LINK';
      content += ` https://blog.example/${topic.tags[0]}-${i}`;
    }
    const quotable = posts.length > 30 && type === 'TEXT' && chance(0.07) ? pick(posts.filter((p) => p.visibility === 'PUBLIC' && p.createdAt < createdAt).slice(-200)) : undefined;
    posts.push({
      id: uuidv7(createdAt),
      authorId: author.id,
      createdAt,
      content,
      tags,
      type,
      visibility: chance(0.06) ? 'FOLLOWERS' : 'PUBLIC',
      quotedPostId: quotable?.id ?? null,
      poll,
      photo,
    });
  }
  posts.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  // A quote must not predate what it quotes.
  const postTime = new Map(posts.map((p) => [p.id, p.createdAt]));
  for (const p of posts) if (p.quotedPostId && postTime.get(p.quotedPostId)! >= p.createdAt) p.quotedPostId = null;

  await inChunks(posts, 250, (chunk) =>
    prisma.post.createMany({
      data: chunk.map((p) => ({
        id: p.id,
        authorId: p.authorId,
        type: p.type,
        content: p.content,
        visibility: p.visibility,
        quotedPostId: p.quotedPostId,
        linkUrl: p.type === 'LINK' ? p.content.match(/https:\/\/\S+/)?.[0] ?? null : null,
        audioTitle: p.type === 'REEL' ? 'Original audio (generated demo tone)' : null,
        createdAt: p.createdAt,
      })),
    }),
  );

  // media for image posts
  const postMedia = posts.filter((p) => p.photo).map((p) => ({ mediaId: uuidv7(p.createdAt), post: p }));
  if (postMedia.length) {
    await prisma.mediaAsset.createMany({
      data: postMedia.map(({ mediaId, post }) => ({
        id: mediaId,
        ownerId: post.authorId,
        kind: 'IMAGE' as const,
        purpose: 'POST' as const,
        status: 'READY' as const,
        scanStatus: 'SKIPPED' as const,
        uploadKey: `seed/raw/${mediaId}`,
        bucket: mediaBucket,
        mimeType: 'image/webp',
        sizeBytes: BigInt(post.photo!.bytes),
        width: post.photo!.width,
        height: post.photo!.height,
        altText: 'Abstract colour gradient (generated demo image)',
        variants: post.photo!.variants as unknown as Prisma.InputJsonValue,
        createdAt: post.createdAt,
      })),
    });
    await prisma.postMedia.createMany({ data: postMedia.map(({ mediaId, post }) => ({ postId: post.id, mediaId })) });
  }

  // media for reels
  const reelMedia = posts.filter((p) => p.video).map((p) => ({ mediaId: uuidv7(p.createdAt), post: p }));
  if (reelMedia.length) {
    await prisma.mediaAsset.createMany({
      data: reelMedia.map(({ mediaId, post }) => ({
        id: mediaId,
        ownerId: post.authorId,
        kind: 'VIDEO' as const,
        purpose: 'POST' as const,
        status: 'READY' as const,
        scanStatus: 'SKIPPED' as const,
        uploadKey: `seed/raw/${mediaId}`,
        bucket: mediaBucket,
        mimeType: 'video/mp4',
        sizeBytes: BigInt(post.video!.bytes),
        width: post.video!.width,
        height: post.video!.height,
        durationMs: post.video!.durationMs,
        posterKey: post.video!.posterKey,
        altText: 'Animated colour gradient (generated demo video)',
        variants: post.video!.variants as unknown as Prisma.InputJsonValue,
        createdAt: post.createdAt,
      })),
    });
    await prisma.postMedia.createMany({ data: reelMedia.map(({ mediaId, post }) => ({ postId: post.id, mediaId })) });
  }

  // hashtags
  const allTags = [...new Set(posts.flatMap((p) => extractHashtags(p.content)))];
  await prisma.hashtag.createMany({ data: allTags.map((tag) => ({ tag })), skipDuplicates: true });
  const hashtagRows = await prisma.hashtag.findMany({ where: { tag: { in: allTags } }, select: { id: true, tag: true } });
  const hashtagId = new Map(hashtagRows.map((h) => [h.tag, h.id]));
  await inChunks(
    posts.flatMap((p) => extractHashtags(p.content).map((tag) => ({ postId: p.id, hashtagId: hashtagId.get(tag)!, createdAt: p.createdAt }))),
    1000,
    (chunk) => prisma.postHashtag.createMany({ data: chunk, skipDuplicates: true }),
  );
  await prisma.hashtagFollow.createMany({
    data: users.flatMap((u) => u.interests.map((t) => ({ userId: u.id, hashtagId: hashtagId.get(TOPICS[t]!.tags[0]!)! })).filter((r) => r.hashtagId)),
    skipDuplicates: true,
  });

  // mentions
  const byUsername = new Map(users.map((u) => [u.username, u]));
  const mentionRows = posts.flatMap((p) => {
    const m = /@([a-z0-9_]+)/.exec(p.content);
    const target = m ? byUsername.get(m[1]!) : undefined;
    return target && target.id !== p.authorId ? [{ postId: p.id, userId: target.id, createdAt: p.createdAt }] : [];
  });
  await prisma.postMention.createMany({ data: mentionRows, skipDuplicates: true });

  // polls
  for (const p of posts.filter((x) => x.poll)) {
    const poll = await prisma.poll.create({
      data: {
        postId: p.id,
        expiresAt: new Date(p.createdAt.getTime() + int(1, 5) * DAY),
        createdAt: p.createdAt,
        options: { create: p.poll!.o.map((text, position) => ({ text, position })) },
      },
      select: { id: true, options: { select: { id: true } } },
    });
    const voters = sample(users, int(6, 30)).filter((u) => u.id !== p.authorId);
    await prisma.pollVote.createMany({
      data: voters.map((v) => ({ pollId: poll.id, userId: v.id, optionId: pick(poll.options).id, createdAt: after(p.createdAt, 20) })),
      skipDuplicates: true,
    });
  }

  // ---- engagement ------------------------------------------------------------
  console.log('[seed] engagement…');
  const likes: Prisma.PostLikeCreateManyInput[] = [];
  const reactions: Prisma.PostReactionCreateManyInput[] = [];
  const reposts: Prisma.RepostCreateManyInput[] = [];
  const bookmarks: Prisma.BookmarkCreateManyInput[] = [];
  const comments: { id: string; postId: string; authorId: string; parentId: string | null; content: string; createdAt: Date }[] = [];
  const authorOf = new Map(posts.map((p) => [p.id, p.authorId]));
  const userById = new Map(users.map((u) => [u.id, u]));

  for (const p of posts) {
    const author = userById.get(p.authorId)!;
    // Engagement comes mostly from followers, scaled by the author's reach.
    const audience = [...(followersOf.get(p.authorId) ?? []), ...sample(users, 6).map((u) => u.id)].filter((id) => id !== p.authorId);
    const heat = Math.min(1, (author.weight / 14) * (0.35 + rand()));
    const likers = sample([...new Set(audience)], Math.round(audience.length * heat * 0.6));
    for (const userId of likers) likes.push({ postId: p.id, userId, createdAt: after(p.createdAt, 30) });
    for (const userId of sample(likers, Math.round(likers.length * 0.12))) reactions.push({ postId: p.id, userId, type: pick(['LOVE', 'LAUGH', 'WOW', 'CLAP'] as const), createdAt: after(p.createdAt, 30) });
    if (p.visibility === 'PUBLIC' && !author.isPrivate) {
      for (const userId of sample(likers, Math.round(likers.length * 0.1))) reposts.push({ userId, postId: p.id, createdAt: after(p.createdAt, 40) });
    }
    for (const userId of sample(likers, Math.round(likers.length * 0.08))) bookmarks.push({ userId, postId: p.id, createdAt: after(p.createdAt, 60) });

    const commenters = sample([...new Set(audience)], Math.round(Math.min(8, audience.length * heat * 0.12)));
    for (const userId of commenters) {
      const createdAt = after(p.createdAt, 30);
      const id = uuidv7(createdAt);
      comments.push({ id, postId: p.id, authorId: userId, parentId: null, content: pick(COMMENTS), createdAt });
      if (chance(0.25)) {
        const replyAt = after(createdAt, 10);
        comments.push({ id: uuidv7(replyAt), postId: p.id, authorId: chance(0.6) ? p.authorId : pick(audience), parentId: id, content: pick(COMMENTS), createdAt: replyAt });
      }
    }
  }
  await inChunks(likes, 2000, (chunk) => prisma.postLike.createMany({ data: chunk, skipDuplicates: true }));
  await inChunks(reactions, 2000, (chunk) => prisma.postReaction.createMany({ data: chunk, skipDuplicates: true }));
  await inChunks(reposts, 2000, (chunk) => prisma.repost.createMany({ data: chunk, skipDuplicates: true }));
  await inChunks(comments, 1000, (chunk) => prisma.comment.createMany({ data: chunk }));
  await prisma.commentLike.createMany({
    data: comments.filter(() => chance(0.3)).flatMap((c) => sample(users, int(1, 4)).map((u) => ({ commentId: c.id, userId: u.id }))),
    skipDuplicates: true,
  });

  // bookmark collections for the demo user
  const demo = users.find((u) => u.username === 'demo')!;
  const collection = await prisma.bookmarkCollection.create({ data: { userId: demo.id, name: 'Read later' } });
  await inChunks(bookmarks, 2000, (chunk) => prisma.bookmark.createMany({ data: chunk, skipDuplicates: true }));
  await prisma.bookmark.updateMany({ where: { userId: demo.id, post: { type: 'LINK' } }, data: { collectionId: collection.id } });

  // ---- stories ---------------------------------------------------------------
  const storyAuthors = sample(users.filter((u) => !u.isPrivate), 16);
  await prisma.story.createMany({
    data: storyAuthors.map((u) => {
      const createdAt = new Date(NOW - int(1, 20) * HOUR);
      return {
        id: uuidv7(createdAt),
        authorId: u.id,
        type: 'TEXT' as const,
        text: pick(TOPICS[pick(u.interests)]!.lines),
        background: pick(['marigold', 'peacock', 'dusk', 'monsoon', 'charcoal']),
        visibility: 'FOLLOWERS' as const,
        createdAt,
        expiresAt: new Date(createdAt.getTime() + DAY),
      };
    }),
  });

  // ---- messaging -------------------------------------------------------------
  console.log('[seed] conversations…');
  const dmPartners = sample(users.filter((u) => u.id !== demo.id), 12);
  const otherPairs = Array.from({ length: 14 }, () => sample(users, 2) as [SeedUser, SeedUser]);
  const pairs: [SeedUser, SeedUser][] = [...dmPartners.map((p) => [demo, p] as [SeedUser, SeedUser]), ...otherPairs];
  const seenKeys = new Set<string>();
  for (const [a, b] of pairs) {
    const directKey = a.id < b.id ? `${a.id}:${b.id}` : `${b.id}:${a.id}`;
    if (a.id === b.id || seenKeys.has(directKey)) continue;
    seenKeys.add(directKey);
    const start = recent(10);
    const count = int(4, 14);
    const messages = Array.from({ length: count }, (_, i) => {
      const createdAt = new Date(start.getTime() + i * int(1, 40) * 60_000);
      return { id: uuidv7(createdAt), senderId: i % 2 === 0 ? a.id : b.id, content: pick(DM_LINES), createdAt };
    }).filter((m) => m.createdAt.getTime() < NOW);
    if (messages.length === 0) continue;
    const last = messages[messages.length - 1]!;
    const unreadForA = messages.slice(-int(0, 3)).filter((m) => m.senderId !== a.id).length;
    await prisma.conversation.create({
      data: {
        type: 'DIRECT',
        directKey,
        createdById: a.id,
        createdAt: start,
        lastMessageAt: last.createdAt,
        members: {
          create: [
            { userId: a.id, unreadCount: unreadForA, lastReadAt: unreadForA ? messages[messages.length - 1 - unreadForA]?.createdAt ?? start : last.createdAt, lastDeliveredAt: last.createdAt, joinedAt: start },
            { userId: b.id, unreadCount: 0, lastReadAt: last.createdAt, lastDeliveredAt: last.createdAt, joinedAt: start },
          ],
        },
        messages: { create: messages },
      },
    });
  }
  for (const title of ['Weekend trek plans', 'Book club (demo)', 'Office chai gang']) {
    const members = [demo, ...sample(users.filter((u) => u.id !== demo.id), int(4, 7))];
    const start = recent(8);
    const messages = Array.from({ length: int(8, 16) }, (_, i) => {
      const createdAt = new Date(start.getTime() + (i + 1) * int(2, 50) * 60_000);
      return { id: uuidv7(createdAt), senderId: pick(members).id, content: pick(DM_LINES), createdAt };
    }).filter((m) => m.createdAt.getTime() < NOW);
    await prisma.conversation.create({
      data: {
        type: 'GROUP',
        title,
        createdById: members[1]!.id,
        createdAt: start,
        lastMessageAt: messages[messages.length - 1]?.createdAt ?? start,
        members: { create: members.map((m, i) => ({ userId: m.id, role: i === 1 ? ('OWNER' as const) : ('MEMBER' as const), joinedAt: start, unreadCount: m.id === demo.id ? Math.min(3, messages.length) : 0 })) },
        messages: { create: messages },
      },
    });
  }
  // One pending message request for the demo user, from someone they do not follow.
  const stranger = users.find((u) => !followPairs.has(`${demo.id}:${u.id}`) && u.id !== demo.id && !seenKeys.has(demo.id < u.id ? `${demo.id}:${u.id}` : `${u.id}:${demo.id}`));
  if (stranger) {
    const at = new Date(NOW - 3 * HOUR);
    await prisma.conversation.create({
      data: {
        type: 'DIRECT',
        directKey: demo.id < stranger.id ? `${demo.id}:${stranger.id}` : `${stranger.id}:${demo.id}`,
        createdById: stranger.id,
        createdAt: at,
        lastMessageAt: at,
        members: { create: [{ userId: stranger.id, joinedAt: at }, { userId: demo.id, status: 'REQUEST', unreadCount: 1, joinedAt: at }] },
        messages: { create: [{ id: uuidv7(at), senderId: stranger.id, content: 'Hi! Loved your post about the monsoon. Mind if I ask where that was?', createdAt: at }] },
      },
    });
  }

  // ---- derived counters and signals (kept exact by SQL, not by guesswork) -----
  console.log('[seed] counters and ranking signals…');
  await prisma.$executeRaw`UPDATE user_profiles p SET followers_count = (SELECT count(*) FROM follows f WHERE f.following_id = p.user_id), following_count = (SELECT count(*) FROM follows f WHERE f.follower_id = p.user_id), post_count = (SELECT count(*) FROM posts x WHERE x.author_id = p.user_id AND x.deleted_at IS NULL)`;
  await prisma.$executeRaw`UPDATE posts p SET like_count = (SELECT count(*) FROM post_likes l WHERE l.post_id = p.id), reaction_count = (SELECT count(*) FROM post_reactions r WHERE r.post_id = p.id), comment_count = (SELECT count(*) FROM comments c WHERE c.post_id = p.id AND c.deleted_at IS NULL), repost_count = (SELECT count(*) FROM reposts r WHERE r.post_id = p.id), quote_count = (SELECT count(*) FROM posts q WHERE q.quoted_post_id = p.id), bookmark_count = (SELECT count(*) FROM bookmarks b WHERE b.post_id = p.id)`;
  await prisma.$executeRaw`UPDATE posts SET view_count = (like_count * 9 + comment_count * 14 + repost_count * 25 + 12 + (random() * 60)::int)`;
  await prisma.$executeRaw`UPDATE comments c SET like_count = (SELECT count(*) FROM comment_likes l WHERE l.comment_id = c.id), reply_count = (SELECT count(*) FROM comments r WHERE r.parent_id = c.id)`;
  await prisma.$executeRaw`UPDATE hashtags h SET post_count = (SELECT count(*) FROM post_hashtags ph JOIN posts p ON p.id = ph.post_id WHERE ph.hashtag_id = h.id AND p.deleted_at IS NULL)`;
  await prisma.$executeRaw`UPDATE polls pl SET vote_count = (SELECT count(*) FROM poll_votes v WHERE v.poll_id = pl.id)`;
  await prisma.$executeRaw`UPDATE poll_options o SET vote_count = (SELECT count(*) FROM poll_votes v WHERE v.option_id = o.id)`;
  await prisma.$executeRaw`UPDATE posts SET trending_score = GREATEST(0, (like_count + reaction_count + 2 * comment_count + 3 * repost_count + 3 * quote_count + 2 * bookmark_count + 0.02 * view_count) / power(extract(epoch FROM ((now() AT TIME ZONE 'UTC') - created_at)) / 3600.0 + 2, 1.5))`;
  // Relationship strength and topic interest, learned from the engagement above.
  await prisma.$executeRaw`
    INSERT INTO user_affinity (viewer_id, author_id, score, updated_at)
    SELECT viewer_id, author_id, LEAST(100, sum(w)), (now() AT TIME ZONE 'UTC') FROM (
      SELECT l.user_id AS viewer_id, p.author_id, 1.0 AS w FROM post_likes l JOIN posts p ON p.id = l.post_id
      UNION ALL SELECT c.author_id, p.author_id, 2.0 FROM comments c JOIN posts p ON p.id = c.post_id
      UNION ALL SELECT r.user_id, p.author_id, 3.0 FROM reposts r JOIN posts p ON p.id = r.post_id
    ) e WHERE viewer_id <> author_id GROUP BY viewer_id, author_id
    ON CONFLICT DO NOTHING`;
  await prisma.$executeRaw`
    INSERT INTO user_interests (user_id, hashtag_id, score, updated_at)
    SELECT l.user_id, ph.hashtag_id, LEAST(100, count(*)::float8), (now() AT TIME ZONE 'UTC')
    FROM post_likes l JOIN post_hashtags ph ON ph.post_id = l.post_id
    GROUP BY l.user_id, ph.hashtag_id
    ON CONFLICT DO NOTHING`;

  // ---- notifications for the demo user ---------------------------------------
  const demoPosts = posts.filter((p) => p.authorId === demo.id).map((p) => p.id);
  const [recentLikes, recentComments, recentFollows] = await Promise.all([
    prisma.postLike.findMany({ where: { postId: { in: demoPosts } }, orderBy: { createdAt: 'desc' }, take: 18 }),
    prisma.comment.findMany({ where: { postId: { in: demoPosts }, authorId: { not: demo.id } }, orderBy: { createdAt: 'desc' }, take: 12 }),
    prisma.follow.findMany({ where: { followingId: demo.id }, orderBy: { createdAt: 'desc' }, take: 10 }),
  ]);
  await prisma.notification.createMany({
    data: [
      ...recentLikes.map((l, i) => ({ recipientId: demo.id, actorId: l.userId, type: 'LIKE' as const, entityType: 'POST', entityId: l.postId, createdAt: l.createdAt, readAt: i > 5 ? l.createdAt : null, dedupeKey: `like:${l.postId}:${l.userId}` })),
      ...recentComments.map((c, i) => ({ recipientId: demo.id, actorId: c.authorId, type: 'COMMENT' as const, entityType: 'COMMENT', entityId: c.id, data: { excerpt: c.content, postId: c.postId }, createdAt: c.createdAt, readAt: i > 3 ? c.createdAt : null })),
      ...recentFollows.map((f, i) => ({ recipientId: demo.id, actorId: f.followerId, type: 'FOLLOW' as const, entityType: 'USER', entityId: f.followerId, createdAt: f.createdAt, readAt: i > 2 ? f.createdAt : null, dedupeKey: `follow:${demo.id}:${f.followerId}` })),
      { recipientId: demo.id, type: 'SYSTEM' as const, data: { message: 'Welcome to the demo. Everything you see here is fictional seed data.' }, createdAt: new Date(NOW - 5 * 60_000) },
    ],
    skipDuplicates: true,
  });

  // ---- moderation ------------------------------------------------------------
  console.log('[seed] moderation…');
  await prisma.moderationRule.createMany({ data: DEFAULT_RULES.map((r) => ({ ...r, config: r.config as Prisma.InputJsonValue, appliesTo: [...r.appliesTo] })), skipDuplicates: true });

  const reportable = sample(posts.filter((p) => p.visibility === 'PUBLIC' && authorOf.get(p.id) !== demo.id), 8);
  const reasons = ['SPAM', 'HARASSMENT', 'MISINFORMATION', 'FRAUD', 'OTHER', 'HATE'] as const;
  let caseIndex = 0;
  for (const target of reportable) {
    const reporters = sample(users.filter((u) => u.id !== target.authorId), caseIndex === 0 ? 4 : int(1, 2));
    const closed = caseIndex >= 6;
    const opened = after(target.createdAt, 30);
    const moderationCase = await prisma.moderationCase.create({
      data: {
        targetType: 'POST',
        targetId: target.id,
        targetUserId: target.authorId,
        source: 'USER_REPORT',
        status: closed ? (caseIndex === 6 ? 'RESOLVED' : 'DISMISSED') : 'QUEUED',
        priority: 20 + reporters.length * 9 + int(0, 20),
        reportCount: reporters.length,
        snapshot: { content: target.content, postType: target.type },
        openKey: closed ? null : `POST:${target.id}`,
        autoCheckedAt: opened,
        decision: closed ? (caseIndex === 6 ? 'VIOLATION' : 'NO_VIOLATION') : null,
        decisionReason: closed ? (caseIndex === 6 ? 'Fictional example: repeated promotional posting.' : 'Fictional example: reviewed, within the rules.') : null,
        decidedById: closed ? moderatorStaff.id : null,
        decidedAt: closed ? after(opened, 12) : null,
        createdAt: opened,
        reports: {
          create: reporters.map((r) => ({
            reporterId: r.id,
            targetType: 'POST' as const,
            targetId: target.id,
            targetUserId: target.authorId,
            reason: reasons[caseIndex % reasons.length]!,
            details: chance(0.5) ? 'Fictional report filed by the seed script.' : null,
            status: closed ? (caseIndex === 6 ? ('RESOLVED' as const) : ('DISMISSED' as const)) : ('OPEN' as const),
            createdAt: opened,
          })),
        },
      },
    });
    if (caseIndex === 6) {
      await prisma.moderationAction.create({
        data: { caseId: moderationCase.id, targetUserId: target.authorId, type: 'WARNING', reason: 'Fictional example: repeated promotional posting.', performedById: moderatorStaff.id },
      });
    }
    caseIndex += 1;
  }
  await prisma.auditLog.createMany({
    data: [
      { actorType: 'SYSTEM', action: 'seed.completed', metadata: { users: users.length, posts: posts.length } },
      { actorType: 'ADMIN', actorId: admin.id, action: 'admin.staff.add', entityType: 'USER', entityId: moderator.id, metadata: { role: 'MODERATOR', note: 'seed data' } },
    ],
  });

  // ---- analytics -------------------------------------------------------------
  const events: Prisma.AnalyticsEventCreateManyInput[] = [];
  for (const p of posts) events.push({ name: 'post_created', userId: p.authorId, properties: { postType: p.type }, createdAt: p.createdAt });
  for (const l of likes.slice(0, 2500)) events.push({ name: 'like', userId: l.userId, properties: {}, createdAt: l.createdAt as Date });
  for (const c of comments) events.push({ name: 'comment', userId: c.authorId, properties: {}, createdAt: c.createdAt });
  for (const u of users) for (let d = 0; d < 14; d += 1) if (chance(0.45)) events.push({ name: 'login', userId: u.id, properties: { method: 'password' }, createdAt: new Date(NOW - d * DAY - int(0, 20) * HOUR) });
  await inChunks(events, 2000, (chunk) => prisma.analyticsEvent.createMany({ data: chunk }));
  await prisma.$executeRaw`
    INSERT INTO analytics_daily (date, metric, value)
    SELECT date_trunc('day', created_at)::date, 'dau', count(DISTINCT user_id) FROM analytics_events WHERE user_id IS NOT NULL GROUP BY 1
    ON CONFLICT (date, metric) DO UPDATE SET value = EXCLUDED.value`;

  const counts = await Promise.all([prisma.user.count(), prisma.post.count(), prisma.comment.count(), prisma.postLike.count(), prisma.follow.count(), prisma.hashtag.count(), prisma.conversation.count(), prisma.notification.count(), prisma.report.count()]);
  console.log(
    `\n[seed] done — ${counts[0]} users, ${counts[1]} posts, ${counts[2]} comments, ${counts[3]} likes, ${counts[4]} follows, ${counts[5]} hashtags, ${counts[6]} conversations, ${counts[7]} notifications, ${counts[8]} reports.`,
  );
  console.log('[seed] All of it is fictional. Sign in with any of these (same password for every seed account):');
  console.log('         demo            a regular member with a busy feed, messages and notifications');
  console.log('         asha_creates    a verified creator      chaipoint_demo   an official business');
  console.log('         admin_demo      SUPER_ADMIN staff       moderator_demo   MODERATOR staff');
  console.log(`[seed] password: ${process.env.SEED_PASSWORD ? '(the value of SEED_PASSWORD)' : password}`);
}

main()
  .catch((err) => {
    console.error('[seed] failed:', err);
    process.exitCode = 1;
  })
  .finally(() => disconnectPrisma());
