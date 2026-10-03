import { z } from 'zod';
import { brand, rateLimits } from '@app/config';
import { ERROR_CODES } from '@app/types';
import { routeRegistry, type RouteRecord } from './http';

/**
 * OpenAPI 3.1 document generated from the route registry, so the docs are a
 * by-product of the same declarations that validate and authorise requests
 * and can never drift from the implementation.
 */

function jsonSchema(schema: z.ZodType | undefined): Record<string, unknown> | undefined {
  if (!schema) return undefined;
  try {
    // `io: 'input'` documents what the client sends (before transforms / defaults).
    return z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' }) as Record<string, unknown>;
  } catch {
    return {};
  }
}

function parameters(route: RouteRecord): unknown[] {
  const out: unknown[] = [];
  const pathSchema = jsonSchema(route.params) as { properties?: Record<string, unknown> } | undefined;
  for (const name of [...route.path.matchAll(/:([A-Za-z]+)/g)].map((m) => m[1]!)) {
    out.push({ name, in: 'path', required: true, schema: pathSchema?.properties?.[name] ?? { type: 'string' } });
  }
  const querySchema = jsonSchema(route.query) as { properties?: Record<string, unknown>; required?: string[] } | undefined;
  for (const [name, schema] of Object.entries(querySchema?.properties ?? {})) {
    out.push({ name, in: 'query', required: querySchema?.required?.includes(name) ?? false, schema });
  }
  return out;
}

function describe(route: RouteRecord): string {
  const notes: string[] = [];
  if (route.description) notes.push(route.description);
  if (route.auth === 'user') notes.push('**Auth:** signed-in user.');
  if (route.auth === 'optional') notes.push('**Auth:** optional (results are personalised when signed in).');
  if (route.auth === 'public') notes.push('**Auth:** none.');
  if (route.verified) notes.push('Requires a verified email address or mobile number.');
  if (route.permission) notes.push(`**Staff permission:** \`${route.permission}\`.`);
  if (route.rateLimit) {
    const limit = rateLimits[route.rateLimit];
    notes.push(`**Rate limit:** ${limit.limit} per ${limit.windowSec}s (\`${route.rateLimit}\`).`);
  }
  return notes.join('\n\n');
}

export function buildOpenApiDocument(serverUrl: string): Record<string, unknown> {
  const paths: Record<string, Record<string, unknown>> = {};
  for (const route of routeRegistry) {
    const path = `/api/v1${route.path}`.replace(/:([A-Za-z]+)/g, '{$1}');
    const body = jsonSchema(route.body);
    const errors: Record<string, unknown> = { '400': { $ref: '#/components/responses/Error' } };
    if (route.auth === 'user') errors['401'] = { $ref: '#/components/responses/Error' };
    if (route.permission || route.verified) errors['403'] = { $ref: '#/components/responses/Error' };
    if (route.rateLimit) errors['429'] = { $ref: '#/components/responses/Error' };

    (paths[path] ??= {})[route.method.toLowerCase()] = {
      tags: [route.tag],
      summary: route.summary,
      description: describe(route),
      operationId: `${route.method.toLowerCase()}${route.path.replace(/[^A-Za-z0-9]+(\w)?/g, (_m, c: string | undefined) => (c ? c.toUpperCase() : ''))}`,
      security: route.auth === 'user' ? [{ cookieAuth: [] }, { bearerAuth: [] }] : [],
      parameters: parameters(route),
      ...(body ? { requestBody: { required: true, content: { 'application/json': { schema: body } } } } : {}),
      responses: {
        [String(route.status)]: {
          description: 'Success',
          content: { 'application/json': { schema: { $ref: '#/components/schemas/Success' } } },
        },
        ...errors,
      },
    };
  }

  return {
    openapi: '3.1.0',
    info: {
      title: `${brand.name} API`,
      version: '1.0.0',
      description:
        `REST API for ${brand.name}. All endpoints live under \`/api/v1\`.\n\n` +
        'Every response uses one envelope: `{ ok: true, data }` on success, ' +
        '`{ ok: false, error: { code, message, details?, requestId } }` on failure. ' +
        'Lists are cursor-paginated: pass `nextCursor` back as `cursor`.\n\n' +
        'Browser clients authenticate with HttpOnly cookies and must echo the CSRF cookie in `X-CSRF-Token` ' +
        'on state-changing requests. Non-browser clients send `Authorization: Bearer <access token>`.',
    },
    servers: [{ url: serverUrl }],
    tags: [...new Set(routeRegistry.map((r) => r.tag))].map((name) => ({ name })),
    paths,
    components: {
      securitySchemes: {
        cookieAuth: { type: 'apiKey', in: 'cookie', name: `${brand.slug}_at` },
        bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' },
      },
      schemas: {
        Success: {
          type: 'object',
          required: ['ok', 'data'],
          properties: { ok: { const: true }, data: {} },
        },
        Error: {
          type: 'object',
          required: ['ok', 'error'],
          properties: {
            ok: { const: false },
            error: {
              type: 'object',
              required: ['code', 'message', 'requestId'],
              properties: {
                code: { type: 'string', enum: ERROR_CODES },
                message: { type: 'string' },
                details: { type: 'object', additionalProperties: { type: 'array', items: { type: 'string' } } },
                requestId: { type: 'string' },
              },
            },
          },
        },
      },
      responses: {
        Error: { description: 'Error', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } },
      },
    },
  };
}

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** A dependency-free HTML index of the API (no scripts, so it works under a strict CSP). */
export function renderDocsHtml(): string {
  const byTag = new Map<string, RouteRecord[]>();
  for (const route of routeRegistry) byTag.set(route.tag, [...(byTag.get(route.tag) ?? []), route]);
  const sections = [...byTag.entries()]
    .map(([tag, routes]) => {
      const rows = routes
        .map((r) => {
          const badges = [
            r.auth === 'public' ? 'public' : r.auth === 'optional' ? 'optional auth' : 'auth',
            r.verified ? 'verified contact' : '',
            r.permission ? `staff: ${r.permission}` : '',
            r.rateLimit ? `limit: ${r.rateLimit}` : '',
          ].filter(Boolean);
          return `<tr><td><span class="m m-${r.method.toLowerCase()}">${r.method}</span></td><td><code>/api/v1${escapeHtml(r.path)}</code></td><td>${escapeHtml(r.summary)}<div class="b">${badges.map((b) => `<span>${escapeHtml(b)}</span>`).join('')}</div></td></tr>`;
        })
        .join('');
      return `<h2 id="${escapeHtml(tag)}">${escapeHtml(tag)}</h2><table>${rows}</table>`;
    })
    .join('');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(brand.name)} API</title><style>
body{font:15px/1.5 system-ui,sans-serif;margin:0;padding:24px 16px;color:#1b1a17;background:#fbfaf8}main{max-width:980px;margin:0 auto}
h1{margin:0 0 4px}h2{margin:32px 0 8px;text-transform:capitalize;border-bottom:1px solid #e7e3dc;padding-bottom:4px}
table{width:100%;border-collapse:collapse}td{padding:8px 6px;border-bottom:1px solid #f0ede7;vertical-align:top}
code{font:13px ui-monospace,monospace;overflow-wrap:anywhere}.m{font:700 11px ui-monospace,monospace;padding:2px 6px;border-radius:4px;color:#fff;background:#6b665d}
.m-get{background:#0b7a75}.m-post{background:#e2570f}.m-put,.m-patch{background:#b26a00}.m-delete{background:#c62828}
.b span{display:inline-block;font-size:11px;color:#6b665d;border:1px solid #e7e3dc;border-radius:10px;padding:0 7px;margin:4px 4px 0 0}
p{color:#6b665d}a{color:#0b7a75}
@media (prefers-color-scheme:dark){body{background:#11100e;color:#f3f1ec}h2,td{border-color:#34312b}.b span{border-color:#34312b;color:#a29c90}p{color:#a29c90}}
</style></head><body><main><h1>${escapeHtml(brand.name)} API</h1><p>${routeRegistry.length} endpoints under <code>/api/v1</code>. Machine-readable spec: <a href="/api/v1/openapi.json">openapi.json</a>.</p>${sections}</main></body></html>`;
}
