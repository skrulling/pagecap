import { createServer } from 'node:net';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { FastMCP } from 'fastmcp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { cap, CURSOR_DESCRIPTION } from '../src/index.js';

const rows = Array.from({ length: 400 }, (_, id) => ({ id, log: 'x'.repeat(90) }));
const parameters = z.object({
  project: z.string(),
  cursor: z.string().optional().describe(CURSOR_DESCRIPTION),
});

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, () => {
      const address = probe.address();
      probe.close(() => (typeof address === 'object' && address ? resolve(address.port) : reject(new Error('no port'))));
    });
  });

describe('with fastmcp', () => {
  const server = new FastMCP({ name: 'runs', version: '1.0.0' });
  const client = new Client({ name: 'test', version: '0.0.0' });

  beforeAll(async () => {
    server.addTool({
      name: 'as_text',
      description: 'Returns a plain string',
      parameters,
      execute: cap(async () => JSON.stringify(rows), { maxTokens: 3000 }),
    });
    server.addTool({
      name: 'as_content',
      description: 'Returns content blocks',
      parameters,
      execute: cap(async () => ({ content: [{ type: 'text' as const, text: JSON.stringify(rows) }] }), { maxTokens: 3000 }),
    });
    const port = await freePort();
    await server.start({ transportType: 'httpStream', httpStream: { port } });
    await client.connect(new StreamableHTTPClientTransport(new URL(`http://localhost:${port}/mcp`)));
  });

  afterAll(async () => {
    await client.close();
    await server.stop();
  });

  it.each(['as_text', 'as_content'])('pages %s results end to end', async (name) => {
    const seen: unknown[] = [];
    let cursor: string | undefined;
    let pages = 0;
    do {
      const result = await client.callTool({ name, arguments: { project: 'demo', ...(cursor ? { cursor } : {}) } });
      const text = (result.content as Array<{ text: string }>).map((block) => block.text).join('\n\n');
      // The note is the last paragraph; everything before it is the page.
      seen.push(...(JSON.parse(text.slice(0, text.lastIndexOf('\n\n['))) as unknown[]));
      cursor = /cursor="([^"]+)"/.exec(text)?.[1];
      pages++;
    } while (cursor);

    expect(pages).toBeGreaterThan(3);
    expect(seen).toEqual(rows);
  });
});
