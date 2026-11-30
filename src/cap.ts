import { decodeCursor, type CursorState } from './cursor.js';
import { resolve } from './options.js';
import { errorResult, paginate } from './paginate.js';
import { SnapshotStore } from './snapshot.js';
import type { CapHandlerOptions, CapResultOptions, ToolResult } from './types.js';

/**
 * Suggested description for the cursor argument in a tool's input schema.
 *
 * @example
 * inputSchema: z.object({
 *   query: z.string(),
 *   cursor: z.string().optional().describe(CURSOR_DESCRIPTION),
 * })
 */
export const CURSOR_DESCRIPTION =
  'Pagination cursor. Leave it out on the first call. When a result says more is available, call again with the same arguments plus the cursor it gives.';

const INVALID_CURSOR =
  'Invalid cursor. Call this tool again without a cursor to start from the first page.';
const FOREIGN_CURSOR =
  'This cursor belongs to a call with different arguments. Call this tool again without a cursor to start from the first page.';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isToolResult = (value: unknown): value is ToolResult =>
  isRecord(value) && (Array.isArray(value.content) || value.structuredContent !== undefined);

/**
 * Caps one tool result. Returns the same object when it already fits;
 * otherwise a copy holding one page, a note for the model, and page details in
 * `_meta["pagecap/page"]`.
 *
 * Use this when you cannot wrap the handler with `cap`. You are then
 * responsible for passing the caller's cursor in `options.cursor`.
 */
export function capResult<T extends ToolResult>(result: T, options: CapResultOptions = {}): T {
  const resolved = resolve(options);
  let cursor: CursorState | undefined;
  if (options.cursor !== undefined && options.cursor !== '') {
    cursor = decodeCursor(options.cursor);
    if (!cursor) return errorResult(INVALID_CURSOR) as T;
  }
  return paginate(result, resolved, cursor).result as T;
}

/** JSON with object keys sorted, so equal arguments always give equal text. */
function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  if (isRecord(value)) {
    const parts: string[] = [];
    for (const key of Object.keys(value).sort()) {
      if (value[key] !== undefined) parts.push(`${JSON.stringify(key)}:${stableStringify(value[key])}`);
    }
    return `{${parts.join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

/** A short fingerprint (FNV-1a). Catches mix-ups; it is not a security measure. */
function fingerprint(value: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36);
}

/**
 * True when a handler was called with only the SDK's context object, which is
 * what happens for a tool that declares no input schema. Such a tool cannot
 * receive a cursor.
 */
function calledWithoutArgs(args: unknown[]): boolean {
  const [only] = args;
  if (args.length !== 1 || !isRecord(only)) return false;
  return 'mcpReq' in only || ('signal' in only && ('requestId' in only || 'sendNotification' in only));
}

/**
 * Wraps a tool handler so its results stay under a token budget.
 *
 * An oversized result is cut at whole items (JSON array elements, content
 * blocks or lines) and ends with a note telling the model how to fetch the
 * next page: the same call again, plus a cursor. The wrapper reads that cursor
 * from the tool's arguments and removes it before calling your handler, so the
 * handler needs no changes. Add the cursor argument to the tool's input
 * schema, or the model has no way to send it.
 *
 * @example
 * server.registerTool(
 *   'list_runs',
 *   {
 *     inputSchema: z.object({
 *       project: z.string(),
 *       cursor: z.string().optional().describe(CURSOR_DESCRIPTION),
 *     }),
 *   },
 *   cap(async ({ project }) => ({
 *     content: [{ type: 'text', text: JSON.stringify(await listRuns(project)) }],
 *   })),
 * );
 */
export function cap<A extends unknown[], R>(
  handler: (...args: A) => R | Promise<R>,
  options: CapHandlerOptions = {},
): (...args: A) => Promise<R> {
  const { cursorParam = 'cursor', snapshot, ...rest } = options;
  const resolved = resolve({ ...rest, ...(cursorParam === false ? {} : { cursorParam }) });
  const store = snapshot ? new SnapshotStore(snapshot === true ? {} : snapshot) : undefined;

  return async function capped(this: unknown, ...args: A): Promise<R> {
    const input = args[0];
    const canPaginate =
      resolved.paginate && cursorParam !== false && isRecord(input) && !calledWithoutArgs(args);

    let callArgs = args;
    let cursor: CursorState | undefined;
    let argsKey: string | undefined;
    if (canPaginate) {
      const { [cursorParam]: sent, ...own } = input;
      if (cursorParam in input) callArgs = [own, ...args.slice(1)] as A;
      try {
        argsKey = fingerprint(stableStringify(own));
      } catch {
        // Arguments that cannot be serialised: skip the cursor-to-arguments check.
      }
      if (typeof sent === 'string' && sent !== '') {
        cursor = decodeCursor(sent);
        if (!cursor) return errorResult(INVALID_CURSOR) as R;
        if (cursor.a !== argsKey) return errorResult(FOREIGN_CURSOR) as R;
      }
    }

    const saved = store && cursor?.s ? store.get(cursor.s, argsKey) : undefined;
    const full: unknown = saved ? saved.value : await handler.apply(this, callArgs);

    // Frameworks such as FastMCP let a handler return plain text.
    const fromString = typeof full === 'string';
    const result = fromString ? { content: [{ type: 'text', text: full }] } : full;
    if (!isToolResult(result)) return full as R;

    const snapshotId = store && canPaginate ? (cursor?.s ?? crypto.randomUUID()) : undefined;
    const page = paginate(result, { ...resolved, paginate: canPaginate }, cursor, {
      ...(argsKey === undefined ? {} : { a: argsKey }),
      ...(snapshotId === undefined ? {} : { s: snapshotId }),
    });

    if (store && snapshotId) {
      if (page.info?.nextCursor) store.set(snapshotId, argsKey, full);
      else store.delete(snapshotId);
    }
    if (page.result === result) return full as R;
    if (fromString && page.result.isError !== true) {
      return (page.result.content ?? []).map((block) => block.text).join('\n\n') as R;
    }
    return page.result as R;
  };
}
