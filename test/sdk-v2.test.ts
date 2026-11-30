import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { createMcpHandler, InMemoryTransport, McpServer } from '@modelcontextprotocol/server';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { cap, CURSOR_DESCRIPTION, type PageInfo } from '../src/index.js';

const runs = Array.from({ length: 400 }, (_, id) => ({ id, project: 'demo', log: 'x'.repeat(90) }));

async function connect(server: McpServer) {
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test', version: '0.0.0' });
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  return client;
}

describe('with @modelcontextprotocol/server v2', () => {
  it('pages a tool result end to end', async () => {
    const listRuns = vi.fn(async (project: string) => runs.map((run) => ({ ...run, project })));
    const server = new McpServer({ name: 'runs', version: '0.0.0' });
    server.registerTool(
      'list_runs',
      {
        description: 'List runs',
        inputSchema: z.object({
          project: z.string(),
          cursor: z.string().optional().describe(CURSOR_DESCRIPTION),
        }),
      },
      cap(
        async (args) => {
          // @ts-expect-error the handler's arguments stay typed through cap()
          void args.nope;
          return { content: [{ type: 'text', text: JSON.stringify(await listRuns(args.project.trim())) }] };
        },
        { maxTokens: 3000, snapshot: true },
      ),
    );
    const client = await connect(server);

    const seen: unknown[] = [];
    let cursor: string | undefined;
    let pages = 0;
    do {
      const result = await client.callTool({
        name: 'list_runs',
        arguments: { project: 'demo', ...(cursor ? { cursor } : {}) },
      });
      const content = result.content as Array<{ type: string; text: string }>;
      seen.push(...(JSON.parse(content[0]!.text) as unknown[]));
      cursor = (result._meta?.['pagecap/page'] as PageInfo).nextCursor;
      pages++;
    } while (cursor);

    expect(pages).toBeGreaterThan(3);
    expect(seen).toEqual(runs);
    expect(listRuns).toHaveBeenCalledTimes(1);
  });

  it('keeps structured results valid against the output schema', async () => {
    const server = new McpServer({ name: 'runs', version: '0.0.0' });
    server.registerTool(
      'list_runs',
      {
        inputSchema: z.object({ cursor: z.string().optional() }),
        outputSchema: z.object({ total: z.number(), runs: z.array(z.looseObject({ id: z.number() })) }),
      },
      cap(
        async () => {
          const output = { total: runs.length, runs };
          return { content: [{ type: 'text', text: JSON.stringify(output) }], structuredContent: output };
        },
        { maxTokens: 3000 },
      ),
    );
    const client = await connect(server);

    const result = await client.callTool({ name: 'list_runs', arguments: {} });
    const structured = result.structuredContent as { total: number; runs: unknown[] };
    expect(result.isError).toBeFalsy();
    expect(structured.total).toBe(400);
    expect(structured.runs.length).toBeLessThan(400);
    expect((result._meta?.['pagecap/page'] as PageInfo).nextCursor).toBeTypeOf('string');
  });

  it('truncates a tool that takes no arguments', async () => {
    const server = new McpServer({ name: 'runs', version: '0.0.0' });
    server.registerTool(
      'dump',
      { description: 'Dump everything' },
      cap(async () => ({ content: [{ type: 'text' as const, text: JSON.stringify(runs) }] }), { maxTokens: 3000 }),
    );
    const client = await connect(server);

    const result = await client.callTool({ name: 'dump', arguments: {} });
    const info = result._meta?.['pagecap/page'] as PageInfo;
    expect(info.omitted).toBe(true);
    expect(info.nextCursor).toBeUndefined();
  });

  it('pages over the stateless 2026-07-28 protocol, with a fresh server per request', async () => {
    const paged = cap(
      async (args: { project: string }) => ({
        content: [{ type: 'text' as const, text: JSON.stringify(runs.map((run) => ({ ...run, project: args.project }))) }],
      }),
      { maxTokens: 3000 },
    );
    let servers = 0;
    const handler = createMcpHandler(() => {
      servers++;
      const server = new McpServer({ name: 'runs', version: '0.0.0' });
      server.registerTool(
        'list_runs',
        { inputSchema: z.object({ project: z.string(), cursor: z.string().optional() }) },
        paged,
      );
      return server;
    });
    const client = new Client(
      { name: 'test', version: '0.0.0' },
      { versionNegotiation: { mode: { pin: '2026-07-28' } } },
    );
    await client.connect(
      new StreamableHTTPClientTransport(new URL('http://localhost/mcp'), {
        fetch: (url, init) => handler.fetch(new Request(url, init)),
      }),
    );
    expect(client.getNegotiatedProtocolVersion()).toBe('2026-07-28');

    const seen: unknown[] = [];
    let cursor: string | undefined;
    do {
      const result = await client.callTool({
        name: 'list_runs',
        arguments: { project: 'demo', ...(cursor ? { cursor } : {}) },
      });
      const content = result.content as Array<{ type: string; text: string }>;
      seen.push(...(JSON.parse(content[0]!.text) as unknown[]));
      cursor = (result._meta?.['pagecap/page'] as PageInfo).nextCursor;
    } while (cursor);

    expect(seen).toEqual(runs);
    expect(servers).toBeGreaterThan(3);
  });
});
