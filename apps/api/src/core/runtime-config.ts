import { z } from 'zod';
import type { ConfigEntryView } from '@app/types';
import { deps } from './deps';
import { Errors } from './errors';

/**
 * Runtime configuration: a small set of operational switches that staff can
 * change from Admin -> Configuration without a deploy. Each key has a schema
 * and a default, so a missing or malformed row can never break the app, and
 * arbitrary keys cannot be written.
 *
 * Secrets and infrastructure settings do NOT belong here — those are
 * environment variables.
 */
const DEFINITIONS = {
  'registration.open': {
    schema: z.boolean(),
    default: true,
    description: 'Allow new accounts to be created.',
  },
  'uploads.video.enabled': {
    schema: z.boolean(),
    default: true,
    description: 'Allow video uploads (turn off to shed transcoding load).',
  },
  'maintenance.banner': {
    schema: z.string().max(200),
    default: '',
    description: 'Message shown at the top of the app. Empty = no banner.',
  },
  'feed.forYou.enabled': {
    schema: z.boolean(),
    default: true,
    description: 'Serve the ranked For You feed. When off, For You falls back to Following.',
  },
} as const;

export type ConfigKey = keyof typeof DEFINITIONS;
type ConfigValue<K extends ConfigKey> = z.infer<(typeof DEFINITIONS)[K]['schema']>;

const CACHE_KEY = 'runtime-config';
const CACHE_TTL_SEC = 30;

async function loadAll(): Promise<Record<string, unknown>> {
  const cached = await deps.redis.get(CACHE_KEY);
  if (cached) return JSON.parse(cached) as Record<string, unknown>;
  const rows = await deps.prisma.systemConfig.findMany({ select: { key: true, value: true } });
  const values = Object.fromEntries(rows.map((r) => [r.key, r.value]));
  await deps.redis.set(CACHE_KEY, JSON.stringify(values), 'EX', CACHE_TTL_SEC);
  return values;
}

export async function getConfig<K extends ConfigKey>(key: K): Promise<ConfigValue<K>> {
  const definition = DEFINITIONS[key];
  const stored = (await loadAll())[key];
  const parsed = definition.schema.safeParse(stored);
  return (parsed.success ? parsed.data : definition.default) as ConfigValue<K>;
}

export function isConfigKey(key: string): key is ConfigKey {
  return key in DEFINITIONS;
}

export async function listConfig(): Promise<ConfigEntryView[]> {
  const rows = await deps.prisma.systemConfig.findMany();
  const byKey = new Map(rows.map((r) => [r.key, r]));
  return (Object.keys(DEFINITIONS) as ConfigKey[]).map((key) => {
    const row = byKey.get(key);
    const parsed = DEFINITIONS[key].schema.safeParse(row?.value);
    return {
      key,
      value: parsed.success ? parsed.data : DEFINITIONS[key].default,
      description: DEFINITIONS[key].description,
      updatedAt: row?.updatedAt.toISOString() ?? null,
    };
  });
}

export async function setConfig(key: string, value: unknown, updatedById: string): Promise<ConfigEntryView> {
  if (!isConfigKey(key)) throw Errors.notFound('Configuration key');
  const parsed = DEFINITIONS[key].schema.safeParse(value);
  if (!parsed.success) throw Errors.field('value', 'That value is not valid for this setting.');
  const row = await deps.prisma.systemConfig.upsert({
    where: { key },
    create: { key, value: parsed.data, description: DEFINITIONS[key].description, updatedById },
    update: { value: parsed.data, updatedById },
  });
  await deps.redis.del(CACHE_KEY);
  return { key, value: parsed.data, description: DEFINITIONS[key].description, updatedAt: row.updatedAt.toISOString() };
}
