import { describe, expect, it } from 'vitest';
import { capResult, estimateTokens, type PageInfo, type ToolResult } from '../src/index.js';

const META = 'pagecap/page';

const textResult = (text: string): ToolResult => ({ content: [{ type: 'text', text }] });
const pageOf = (result: ToolResult) => result._meta?.[META] as PageInfo | undefined;
const texts = (result: ToolResult) =>
  (result.content ?? []).filter((b) => b.type === 'text').map((b) => b.text as string);
const tokens = (result: ToolResult) => texts(result).reduce((n, t) => n + estimateTokens(t), 0);

/** Follows cursors to the end and returns every page. */
function walk(result: ToolResult, options: Parameters<typeof capResult>[1] = {}): ToolResult[] {
  const pages: ToolResult[] = [];
  let cursor: string | undefined;
  for (let guard = 0; guard < 10_000; guard++) {
    const page = capResult(result, { ...options, cursor });
    pages.push(page);
    cursor = pageOf(page)?.nextCursor;
    if (!cursor) return pages;
  }
  throw new Error('pagination did not end');
}

const rows = (n: number) =>
  Array.from({ length: n }, (_, id) => ({ id, name: `run-${id}`, status: 'completed', notes: 'x'.repeat(80) }));

describe('estimateTokens', () => {
  it('returns 0 for nothing', () => {
    expect(estimateTokens('')).toBe(0);
  });

  it('counts ids and numbers as far denser than words', () => {
    const words = estimateTokens('the quick brown fox jumps over the lazy dog');
    const hash = estimateTokens('2fd4e1c67a2d28fced849ee1bb76e7391b93eb12abc');
    const digits = estimateTokens('1234567890123456789012345678901234567890123');
    expect(hash).toBeGreaterThan(words * 2);
    expect(digits).toBeGreaterThan(words * 2);
  });

  it('counts each non-ASCII unit as a token', () => {
    expect(estimateTokens('日本語')).toBe(3);
  });
});

describe('capResult', () => {
  it('returns the same object when the result fits', () => {
    const result = textResult(JSON.stringify(rows(3)));
    expect(capResult(result)).toBe(result);
  });

  it('rejects a budget too small to work with', () => {
    expect(() => capResult(textResult('x'), { maxTokens: 50 })).toThrow(RangeError);
  });

  it('pages through a JSON array without losing or repeating items', () => {
    const all = rows(500);
    const pages = walk(textResult(JSON.stringify(all)), { maxTokens: 2000 });

    expect(pages.length).toBeGreaterThan(3);
    const seen = pages.flatMap((page) => JSON.parse(texts(page)[0]!) as unknown[]);
    expect(seen).toEqual(all);
    for (const page of pages) expect(tokens(page)).toBeLessThanOrEqual(2000);
  });

  it('fills each page close to the budget', () => {
    const pages = walk(textResult(JSON.stringify(rows(500))), { maxTokens: 2000 });
    for (const page of pages.slice(0, -1)) expect(tokens(page)).toBeGreaterThan(1900);
  });

  it('describes each page in the note and in _meta', () => {
    const [first, second] = walk(textResult(JSON.stringify(rows(500))), { maxTokens: 2000 });
    const info = pageOf(first!)!;

    expect(info).toMatchObject({ unit: 'items', from: 1, total: 500 });
    expect(pageOf(second!)!.from).toBe(info.to + 1);
    const note = texts(first!).at(-1)!;
    expect(note).toContain(`Showing items 1-${info.to} of 500.`);
    expect(note).toContain(`cursor="${info.nextCursor}"`);
  });

  it('says so on the last page and gives no cursor', () => {
    const last = walk(textResult(JSON.stringify(rows(500))), { maxTokens: 2000 }).at(-1)!;
    expect(pageOf(last)!.nextCursor).toBeUndefined();
    expect(pageOf(last)!.to).toBe(500);
    expect(texts(last).at(-1)).toContain('This is the end of the result.');
  });

  it('keeps the other fields of a JSON object', () => {
    const all = rows(300);
    const result = textResult(JSON.stringify({ total: 300, runs: all, project: 'demo' }));
    const pages = walk(result, { maxTokens: 2000 });

    const bodies = pages.map((page) => JSON.parse(texts(page)[0]!) as { total: number; runs: unknown[]; project: string });
    for (const body of bodies) expect(body).toMatchObject({ total: 300, project: 'demo' });
    expect(bodies.flatMap((body) => body.runs)).toEqual(all);
  });

  it('picks the largest array, one level down if needed', () => {
    const all = rows(300);
    const result = textResult(JSON.stringify({ data: { tags: ['a', 'b'], items: all } }));
    const pages = walk(result, { maxTokens: 2000 });

    const bodies = pages.map((page) => JSON.parse(texts(page)[0]!) as { data: { tags: string[]; items: unknown[] } });
    expect(bodies[0]!.data.tags).toEqual(['a', 'b']);
    expect(bodies.flatMap((body) => body.data.items)).toEqual(all);
  });

  it('paginates the array named by itemsPath', () => {
    const larger = rows(120);
    const smaller = rows(80);
    const result = textResult(JSON.stringify({ larger, smaller }));
    // Big enough to hold `larger` whole, too small for both.
    const maxTokens = Math.round(estimateTokens(JSON.stringify(larger)) * 1.5);
    const page = capResult(result, { maxTokens, itemsPath: 'smaller' });

    const body = JSON.parse(texts(page)[0]!) as { larger: unknown[]; smaller: unknown[] };
    expect(body.larger).toHaveLength(120);
    expect(body.smaller.length).toBeLessThan(80);
    expect(pageOf(page)!.total).toBe(80);
  });

  it('keeps pretty-printed JSON pretty', () => {
    const page = capResult(textResult(JSON.stringify(rows(300), null, 2)), { maxTokens: 2000 });
    expect(texts(page)[0]).toContain('\n  {\n    "id": 0,');
  });

  it('slices structuredContent and regenerates its text', () => {
    const all = rows(300);
    const structured = { runs: all, total: 300 };
    const result: ToolResult = {
      content: [{ type: 'text', text: JSON.stringify(structured) }],
      structuredContent: structured,
    };
    const pages = walk(result, { maxTokens: 2000 });

    for (const page of pages) {
      expect(JSON.parse(texts(page)[0]!)).toEqual(page.structuredContent);
      expect((page.structuredContent as { total: number }).total).toBe(300);
    }
    expect(pages.flatMap((page) => (page.structuredContent as { runs: unknown[] }).runs)).toEqual(all);
    expect(structured.runs).toHaveLength(300);
  });

  it('pages through content blocks when there are several', () => {
    const blocks = Array.from({ length: 200 }, (_, i) => ({ type: 'text', text: `entry ${i}: ${'y'.repeat(120)}` }));
    const pages = walk({ content: blocks }, { maxTokens: 1500 });

    expect(pageOf(pages[0]!)!.unit).toBe('blocks');
    expect(pages.flatMap((page) => page.content!.slice(0, -1))).toEqual(blocks);
    for (const page of pages) expect(tokens(page)).toBeLessThanOrEqual(1500);
  });

  it('pages through plain text at line breaks', () => {
    const original = Array.from({ length: 3000 }, (_, i) => `line ${i} ${'z'.repeat(i % 60)}`).join('\n');
    const pages = walk(textResult(original), { maxTokens: 1000 });

    expect(pageOf(pages[0]!)!.unit).toBe('lines');
    expect(pages.map((page) => texts(page)[0]).join('\n')).toBe(original);
    for (const page of pages) expect(tokens(page)).toBeLessThanOrEqual(1000);
  });

  it('splits a single oversized entry into pieces', () => {
    const original = 'a'.repeat(20_000);
    const pages = walk(textResult(original), { maxTokens: 1000 });

    expect(pages.length).toBeGreaterThan(4);
    expect(pageOf(pages[0]!)).toMatchObject({ unit: 'characters', from: 1, total: 20_000, item: 1, itemCount: 1 });
    expect(texts(pages[0]!).at(-1)).toContain('Line 1 of 1 is too large for one page');
    expect(pages.map((page) => texts(page)[0]).join('')).toBe(original);
    for (const page of pages) expect(tokens(page)).toBeLessThanOrEqual(1000);
  });

  it('splits an oversized array item, then carries on with the rest', () => {
    const all = [{ id: 0 }, { id: 1, blob: 'b'.repeat(12_000) }, { id: 2 }, { id: 3 }];
    const pages = walk(textResult(JSON.stringify(all)), { maxTokens: 1000 });

    expect(JSON.parse(texts(pages[0]!)[0]!)).toEqual([{ id: 0 }]);
    const pieces = pages.filter((page) => pageOf(page)!.unit === 'characters');
    expect(pieces.map((page) => texts(page)[0]).join('')).toBe(JSON.stringify(all[1]));
    expect(JSON.parse(texts(pages.at(-1)!)[0]!)).toEqual([{ id: 2 }, { id: 3 }]);
  });

  it('never cuts an emoji in half', () => {
    const original = '😀'.repeat(3000);
    const pages = walk(textResult(original), { maxTokens: 500 });
    for (const page of pages) expect(texts(page)[0]!.length % 2).toBe(0);
    expect(pages.map((page) => texts(page)[0]).join('')).toBe(original);
  });

  it('sends images and other non-text blocks on the first page only', () => {
    const image = { type: 'image', data: 'AAAA', mimeType: 'image/png' };
    const result: ToolResult = { content: [image, { type: 'text', text: JSON.stringify(rows(300)) }] };
    const pages = walk(result, { maxTokens: 2000 });

    expect(pages[0]!.content![0]).toEqual(image);
    for (const page of pages.slice(1)) expect(page.content!.some((b) => b.type === 'image')).toBe(false);
  });

  it('truncates once with no cursor when pagination is off', () => {
    const page = capResult(textResult(JSON.stringify(rows(300))), { maxTokens: 2000, paginate: false });
    expect(pageOf(page)).toMatchObject({ omitted: true });
    expect(pageOf(page)!.nextCursor).toBeUndefined();
    expect(texts(page).at(-1)).toContain('The rest was omitted to fit the token budget');
  });

  it('truncates error results without offering a cursor', () => {
    const result: ToolResult = { ...textResult('Error: boom\n'.repeat(5000)), isError: true };
    const page = capResult(result, { maxTokens: 500 });
    expect(page.isError).toBe(true);
    expect(pageOf(page)).toMatchObject({ omitted: true });
    expect(tokens(page)).toBeLessThanOrEqual(500);
  });

  it('returns an error for a cursor it did not issue', () => {
    const page = capResult(textResult(JSON.stringify(rows(300))), { maxTokens: 2000, cursor: 'not-a-cursor' });
    expect(page.isError).toBe(true);
    expect(texts(page)[0]).toContain('Invalid cursor');
  });

  it('flags a result that changed between pages', () => {
    const first = capResult(textResult(JSON.stringify(rows(300))), { maxTokens: 2000 });
    const cursor = pageOf(first)!.nextCursor!;
    const second = capResult(textResult(JSON.stringify(rows(250))), { maxTokens: 2000, cursor });
    expect(pageOf(second)!.resultChanged).toBe(true);
    expect(texts(second).at(-1)).toContain('The result changed between pages');
  });

  it('ends cleanly when the result shrank below the cursor', () => {
    const pages = walk(textResult(JSON.stringify(rows(300))), { maxTokens: 2000 });
    const late = pageOf(pages.at(-2)!)!.nextCursor!;
    const page = capResult(textResult(JSON.stringify(rows(250).slice(0, 5).concat(rows(60)))), { maxTokens: 2000, cursor: late });
    expect(pageOf(page)).toMatchObject({ from: 0, to: 0, resultChanged: true });
    expect(pageOf(page)!.nextCursor).toBeUndefined();
  });

  it('rejects a cursor when the result is now a different kind', () => {
    const first = capResult(textResult(JSON.stringify(rows(300))), { maxTokens: 2000 });
    const page = capResult(textResult('plain\n'.repeat(5000)), { maxTokens: 2000, cursor: pageOf(first)!.nextCursor });
    expect(page.isError).toBe(true);
  });

  it('honours a custom token counter', () => {
    const count = (text: string) => text.length;
    const pages = walk(textResult(JSON.stringify(rows(100))), { maxTokens: 1000, countTokens: count });
    for (const page of pages) {
      expect(texts(page).reduce((n, t) => n + count(t), 0)).toBeLessThanOrEqual(1000);
    }
  });

  it('uses a custom note', () => {
    const page = capResult(textResult(JSON.stringify(rows(300))), {
      maxTokens: 2000,
      note: (info) => `next=${info.nextCursor}`,
    });
    expect(texts(page).at(-1)).toBe(`next=${pageOf(page)!.nextCursor}`);
  });

  it('names a custom cursor argument in the note', () => {
    const page = capResult(textResult(JSON.stringify(rows(300))), { maxTokens: 2000, cursorParam: 'page_token' });
    expect(texts(page).at(-1)).toContain('page_token="');
  });

  it('pages a long string inside a JSON object and keeps the JSON valid', () => {
    const stdout = Array.from({ length: 4000 }, (_, i) => `step ${i} ok`).join('\n');
    const pages = walk(textResult(JSON.stringify({ exitCode: 0, stdout })), { maxTokens: 2000 });

    expect(pageOf(pages[0]!)).toMatchObject({ unit: 'lines', total: 4000 });
    const bodies = pages.map((page) => JSON.parse(texts(page)[0]!) as { exitCode: number; stdout: string });
    for (const body of bodies) expect(body.exitCode).toBe(0);
    expect(bodies.map((body) => body.stdout).join('\n')).toBe(stdout);
    for (const page of pages) expect(tokens(page)).toBeLessThanOrEqual(2000);
  });

  it('splits a string with no line breaks inside a JSON object', () => {
    const blob = 'q'.repeat(30_000);
    const pages = walk(textResult(JSON.stringify({ blob, ids: [1, 2, 3] })), { maxTokens: 2000 });

    expect(pageOf(pages[0]!)!.unit).toBe('characters');
    const bodies = pages.map((page) => JSON.parse(texts(page)[0]!) as { blob: string; ids: number[] });
    expect(bodies.map((body) => body.blob).join('')).toBe(blob);
    expect(bodies[0]!.ids).toEqual([1, 2, 3]);
  });

  it('pages structuredContent that mirrors the text as one string', () => {
    // The shape the reference filesystem server returns.
    const listing = Array.from({ length: 5000 }, (_, i) => `/srv/app/src/module-${i}/index.ts`).join('\n');
    const result: ToolResult = {
      content: [{ type: 'text', text: listing }],
      structuredContent: { content: listing },
    };
    const pages = walk(result, { maxTokens: 2000 });

    expect(pages.length).toBeGreaterThan(5);
    for (const page of pages) {
      const structured = page.structuredContent as { content: string };
      expect(Object.keys(structured)).toEqual(['content']);
      expect(texts(page)[0]).toBe(structured.content);
      expect(tokens(page)).toBeLessThanOrEqual(2000);
    }
    expect(pages.map((page) => (page.structuredContent as { content: string }).content).join('\n')).toBe(listing);
  });

  it('pages a JSON array held as a string in structuredContent', () => {
    const tree = Array.from({ length: 800 }, (_, i) => ({ name: `file-${i}.ts`, type: 'file' }));
    const serialised = JSON.stringify(tree, null, 2);
    const result: ToolResult = {
      content: [{ type: 'text', text: serialised }],
      structuredContent: { content: serialised },
    };
    const pages = walk(result, { maxTokens: 2000 });

    expect(pageOf(pages[0]!)).toMatchObject({ unit: 'items', total: 800 });
    const parts = pages.map((page) => JSON.parse((page.structuredContent as { content: string }).content) as unknown[]);
    expect(parts.flat()).toEqual(tree);
    for (const page of pages) expect(texts(page)[0]).toBe((page.structuredContent as { content: string }).content);
  });

  it('pages structuredContent that is itself a long string', () => {
    const log = Array.from({ length: 4000 }, (_, i) => `event ${i}`).join('\n');
    const pages = walk({ content: [{ type: 'text', text: log }], structuredContent: log }, { maxTokens: 2000 });
    expect(pages.map((page) => page.structuredContent as string).join('\n')).toBe(log);
  });

  it('leaves existing _meta in place and does not mutate the input', () => {
    const result: ToolResult = { ...textResult(JSON.stringify(rows(300))), _meta: { 'example.com/trace': 'abc' } };
    const before = JSON.stringify(result);
    const page = capResult(result, { maxTokens: 2000 });
    expect(page._meta!['example.com/trace']).toBe('abc');
    expect(JSON.stringify(result)).toBe(before);
  });

  it('leaves results with nothing to cut alone', () => {
    const result: ToolResult = { content: [{ type: 'image', data: 'A'.repeat(100_000), mimeType: 'image/png' }] };
    expect(capResult(result, { maxTokens: 500 })).toBe(result);
  });

  it('handles a large result quickly', () => {
    const result = textResult(JSON.stringify(rows(50_000)));
    const started = performance.now();
    const page = capResult(result);
    expect(pageOf(page)!.total).toBe(50_000);
    expect(performance.now() - started).toBeLessThan(2000);
  });
});
