import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { countTokens } from 'gpt-tokenizer/encoding/o200k_base';
import { describe, expect, it } from 'vitest';
import { estimateTokens } from '../src/index.js';

const repeat = (n: number, line: (i: number) => string) => Array.from({ length: n }, (_, i) => line(i)).join('\n');
const sha = (i: number) => createHash('sha1').update(String(i)).digest('hex');
const rows = Array.from({ length: 400 }, (_, i) => ({
  id: sha(i).slice(0, 32),
  number: 4100 + i,
  status: ['queued', 'completed', 'failed'][i % 3],
  created_at: new Date(1.7e12 + i * 86_400_000).toISOString(),
  url: `https://api.example.com/repos/acme/widgets/actions/runs/${9e9 + i * 7919}`,
  title: 'Fix flaky test in checkout flow and bump deps',
}));

/** The kinds of text MCP tools return. */
const samples: Record<string, string> = {
  'compact JSON': JSON.stringify(rows),
  'pretty JSON': JSON.stringify(rows, null, 2),
  'numeric JSON': JSON.stringify(Array.from({ length: 3000 }, (_, i) => [i, Math.sin(i), (i * 31337) % 9973])),
  'JSON with prose': JSON.stringify(
    Array.from({ length: 200 }, (_, i) => ({
      title: `Issue ${i}: login page does not redirect after password reset`,
      body: 'When a user resets their password and follows the link in the email, the page shows a blank screen instead of redirecting to the dashboard.',
    })),
  ),
  logs: repeat(2000, (i) => `2026-11-30T12:${String(i % 60).padStart(2, '0')}:07.${String(i % 1000).padStart(3, '0')}Z INFO  [worker-${i % 8}] request_id=${((i * 2654435761) >>> 0).toString(16)} GET /api/v1/items/${i} 200 ${(i * 13) % 900}ms`),
  'git log': repeat(1500, (i) => `${sha(i)} Fix handling of empty responses in the retry path (#${1000 + i})`),
  hashes: repeat(2000, sha),
  CSV: repeat(3000, (i) => `${i},2026-${String((i % 12) + 1).padStart(2, '0')}-${String((i % 28) + 1).padStart(2, '0')},${((i * 37.31) % 5000).toFixed(2)},EUR,Customer ${i % 400},DE`),
  'file paths': repeat(3000, (i) => `/srv/app/node_modules/@scope-${i % 40}/package-${i % 300}/dist/esm/internal/module-${i}.js`),
  'stack traces': repeat(300, (i) => `TypeError: Cannot read properties of undefined (reading 'id')\n    at handleRequest (/srv/app/dist/server/handlers/items.js:${i + 10}:${i % 80})\n    at async Layer.handle (/srv/app/node_modules/express/lib/router/layer.js:95:5)`),
  'page snapshot': repeat(2000, (i) => `${'  '.repeat(i % 6)}- ${['link', 'button', 'heading', 'listitem'][i % 4]} "${['Sign in', 'Pricing', 'Read the documentation'][i % 3]}" [ref=e${i}]`),
  'markdown table': repeat(2000, (i) => `| ${i} | service-${i % 90} | ${i % 4 ? 'healthy' : 'degraded'} | team-${i % 12} |`),
  SQL: repeat(200, (i) => `CREATE TABLE public.table_${i} (\n  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),\n  created_at timestamptz NOT NULL DEFAULT now(),\n  payload jsonb\n);`),
  prose: repeat(300, () => 'The quick brown fox jumps over the lazy dog, and then explains at some length why it chose to do so on this particular afternoon.'),
  camelCase: JSON.stringify(
    Array.from({ length: 400 }, (_, i) => ({ userId: i, displayName: 'Ada Lovelace', isActive: true, lastLoginAt: null, featureFlags: { betaAccess: false } })),
  ),
  base64: repeat(400, () => randomBytes(96).toString('base64')),
  'short ids': repeat(2000, () => randomBytes(12).toString('base64url')),
  UUIDs: repeat(2000, () => randomUUID()),
  'lockfile entries': repeat(400, (i) => `    "node_modules/pkg-${i}": {\n      "version": "${i % 9}.${i % 13}.${i % 7}",\n      "resolved": "https://registry.npmjs.org/pkg-${i}/-/pkg-${i}-${i % 9}.${i % 13}.${i % 7}.tgz",\n      "integrity": "sha512-${randomBytes(64).toString('base64')}"\n    },`),
  HTML: repeat(600, (i) => `<div class="card card--product" data-id="${i}"><a href="/products/${i}" class="card__link"><img src="/img/p/${i}.webp" alt="Product ${i}" loading="lazy"><h3 class="card__title">Wireless headphones</h3></a></div>`),
  URLs: repeat(1500, (i) => `https://example.com/search?q=wireless+headphones&page=${i}&sort=price_asc&utm_source=newsletter&session=${sha(i).slice(0, 16)}`),
  Chinese: '模型上下文协议是一个开放标准，用于连接人工智能助手与外部数据源和工具。'.repeat(300),
};

describe('estimateTokens against a real tokenizer (o200k_base)', () => {
  it.each(Object.entries(samples))('does not undercount %s, and stays within 1.6x', (_name, text) => {
    const ratio = estimateTokens(text) / countTokens(text);
    expect(ratio).toBeGreaterThanOrEqual(1);
    expect(ratio).toBeLessThanOrEqual(1.6);
  });
});
