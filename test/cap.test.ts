import { describe, expect, it, vi } from 'vitest';
import { cap, type PageInfo, type ToolResult } from '../src/index.js';

const META = 'pagecap/page';
const pageOf = (result: ToolResult) => result._meta?.[META] as PageInfo | undefined;
const firstText = (result: ToolResult) => result.content![0]!.text as string;

const rows = (n: number) => Array.from({ length: n }, (_, id) => ({ id, notes: 'x'.repeat(100) }));
const asResult = (value: unknown): ToolResult => ({ content: [{ type: 'text', text: JSON.stringify(value) }] });

type Args = { project: string; limit?: number; cursor?: string };

describe('cap', () => {
  it('passes small results through untouched', async () => {
    const result = asResult(rows(2));
    const handler = cap(async (_args: Args) => result);
    expect(await handler({ project: 'a' })).toBe(result);
  });

  it('reads the cursor from the arguments and hides it from the handler', async () => {
    const all = rows(300);
    const inner = vi.fn(async (_args: Args, _ctx: unknown) => asResult(all));
    const handler = cap(inner, { maxTokens: 2000 });

    const seen: unknown[] = [];
    let cursor: string | undefined;
    do {
      const page = await handler({ project: 'a', ...(cursor ? { cursor } : {}) }, { some: 'context' });
      seen.push(...(JSON.parse(firstText(page)) as unknown[]));
      cursor = pageOf(page)?.nextCursor;
    } while (cursor);

    expect(seen).toEqual(all);
    for (const call of inner.mock.calls) {
      expect(call[0]).toEqual({ project: 'a' });
      expect(call[1]).toEqual({ some: 'context' });
    }
  });

  it('rejects a cursor issued for different arguments', async () => {
    const handler = cap(async (_args: Args) => asResult(rows(300)), { maxTokens: 2000 });
    const cursor = pageOf(await handler({ project: 'a' }))!.nextCursor!;

    const wrong = await handler({ project: 'b', cursor });
    expect(wrong.isError).toBe(true);
    expect(firstText(wrong)).toContain('different arguments');
  });

  it('accepts the same arguments in a different key order', async () => {
    const handler = cap(async (_args: Args) => asResult(rows(300)), { maxTokens: 2000 });
    const cursor = pageOf(await handler({ project: 'a', limit: 5 }))!.nextCursor!;
    const next = await handler({ cursor, limit: 5, project: 'a' });
    expect(next.isError).toBeUndefined();
    expect(pageOf(next)!.from).toBeGreaterThan(1);
  });

  it('rejects a cursor it did not issue', async () => {
    const inner = vi.fn(async (_args: Args) => asResult(rows(300)));
    const result = await cap(inner, { maxTokens: 2000 })({ project: 'a', cursor: 'garbage' });
    expect(result.isError).toBe(true);
    expect(inner).not.toHaveBeenCalled();
  });

  it('supports a custom cursor argument', async () => {
    const inner = vi.fn(async (_args: { page_token?: string }) => asResult(rows(300)));
    const handler = cap(inner, { maxTokens: 2000, cursorParam: 'page_token' });
    const first = await handler({});
    expect(firstText({ content: [first.content!.at(-1)!] })).toContain('page_token="');
    const second = await handler({ page_token: pageOf(first)!.nextCursor! });
    expect(pageOf(second)!.from).toBe(pageOf(first)!.to + 1);
    expect(inner.mock.calls[1]![0]).toEqual({});
  });

  it('truncates without a cursor when cursorParam is false', async () => {
    const handler = cap(async (_args: Args) => asResult(rows(300)), { maxTokens: 2000, cursorParam: false });
    const page = await handler({ project: 'a' });
    expect(pageOf(page)).toMatchObject({ omitted: true });
    expect(pageOf(page)!.nextCursor).toBeUndefined();
  });

  it('truncates without a cursor for a tool that takes no arguments', async () => {
    const v2Context = { mcpReq: { id: 1, method: 'tools/call' } };
    const v1Extra = { signal: new AbortController().signal, requestId: 1 };
    const handler = cap(async (_ctx: object) => asResult(rows(300)), { maxTokens: 2000 });
    for (const context of [v2Context, v1Extra]) {
      const page = await handler(context);
      expect(pageOf(page)).toMatchObject({ omitted: true });
      expect(pageOf(page)!.nextCursor).toBeUndefined();
    }
  });

  it('still works when the arguments cannot be fingerprinted', async () => {
    const loop: Record<string, unknown> = { project: 'a' };
    loop.self = loop;
    const handler = cap(async (_args: Record<string, unknown>) => asResult(rows(300)), { maxTokens: 2000 });
    const first = await handler(loop);
    const second = await handler({ ...loop, cursor: pageOf(first)!.nextCursor });
    expect(pageOf(second)!.from).toBe(pageOf(first)!.to + 1);
  });

  it('wraps synchronous handlers and keeps `this`', async () => {
    const tool = {
      size: 300,
      run: cap(function (this: { size: number }, _args: Args) {
        return asResult(rows(this.size));
      }, { maxTokens: 2000 }),
    };
    expect(pageOf(await tool.run({ project: 'a' }))!.total).toBe(300);
  });

  it('lets handler errors through', async () => {
    const handler = cap(async (_args: Args): Promise<ToolResult> => {
      throw new Error('upstream down');
    });
    await expect(handler({ project: 'a' })).rejects.toThrow('upstream down');
  });

  it('passes through values that are not tool results', async () => {
    const pending = { resultType: 'input_required', inputRequests: {} };
    const handler = cap(async (_args: Args) => pending);
    expect(await handler({ project: 'a' })).toBe(pending);
  });

  it('caps plain-text results and returns plain text', async () => {
    const original = Array.from({ length: 2000 }, (_, i) => `row ${i}`).join('\n');
    const handler = cap(async (_args: Args) => original, { maxTokens: 500 });

    const first = await handler({ project: 'a' });
    expect(typeof first).toBe('string');
    expect(first).toContain('Showing lines 1-');
    const cursor = /cursor="([^"]+)"/.exec(first)![1]!;
    const second = await handler({ project: 'a', cursor });
    expect(second).toContain('Showing lines ');
    expect(second.startsWith('row 0\n')).toBe(false);
  });

  describe('snapshot', () => {
    it('runs the handler once for all pages', async () => {
      const all = rows(300);
      const inner = vi.fn(async (_args: Args) => asResult(all));
      const handler = cap(inner, { maxTokens: 2000, snapshot: true });

      const seen: unknown[] = [];
      let cursor: string | undefined;
      do {
        const page = await handler({ project: 'a', ...(cursor ? { cursor } : {}) });
        seen.push(...(JSON.parse(firstText(page)) as unknown[]));
        cursor = pageOf(page)?.nextCursor;
      } while (cursor);

      expect(seen).toEqual(all);
      expect(inner).toHaveBeenCalledTimes(1);
    });

    it('serves consistent pages even if the data changes underneath', async () => {
      let size = 300;
      const handler = cap(async (_args: Args) => asResult(rows(size)), { maxTokens: 2000, snapshot: true });
      const first = await handler({ project: 'a' });
      size = 10;
      const second = await handler({ project: 'a', cursor: pageOf(first)!.nextCursor! });
      expect(pageOf(second)).toMatchObject({ total: 300, from: pageOf(first)!.to + 1 });
      expect(pageOf(second)!.resultChanged).toBeUndefined();
    });

    it('runs the handler again once the snapshot has expired', async () => {
      vi.useFakeTimers();
      try {
        const inner = vi.fn(async (_args: Args) => asResult(rows(300)));
        const handler = cap(inner, { maxTokens: 2000, snapshot: { ttlMs: 1000 } });
        const first = await handler({ project: 'a' });
        vi.advanceTimersByTime(1001);
        const second = await handler({ project: 'a', cursor: pageOf(first)!.nextCursor! });
        expect(pageOf(second)!.from).toBe(pageOf(first)!.to + 1);
        expect(inner).toHaveBeenCalledTimes(2);
      } finally {
        vi.useRealTimers();
      }
    });

    it('drops the oldest snapshot when full', async () => {
      const inner = vi.fn(async (_args: Args) => asResult(rows(300)));
      const handler = cap(inner, { maxTokens: 2000, snapshot: { maxEntries: 1 } });
      const a = await handler({ project: 'a' });
      await handler({ project: 'b' });
      await handler({ project: 'a', cursor: pageOf(a)!.nextCursor! });
      expect(inner).toHaveBeenCalledTimes(3);
    });

    it('does not keep results that fit on one page', async () => {
      const inner = vi.fn(async (_args: Args) => asResult(rows(2)));
      const handler = cap(inner, { snapshot: true });
      const result = await handler({ project: 'a' });
      expect(result._meta).toBeUndefined();
    });
  });
});
