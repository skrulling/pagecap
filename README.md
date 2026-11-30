# pagecap

**Stop MCP tool results blowing the context window, without losing the data.**

[![npm](https://img.shields.io/npm/v/pagecap)](https://www.npmjs.com/package/pagecap)
[![CI](https://github.com/skrulling/pagecap/actions/workflows/ci.yml/badge.svg)](https://github.com/skrulling/pagecap/actions/workflows/ci.yml)
![dependencies: 0](https://img.shields.io/badge/dependencies-0-brightgreen)
[![licence](https://img.shields.io/npm/l/pagecap)](./LICENSE)

If your users have seen this, pagecap is for you:

```
Error: MCP tool "list_runs" response (36464 tokens) exceeds maximum allowed tokens (25000).
Please use pagination, filtering, or limit parameters to reduce the response size.
```

Wrap the handler. Oversized results are cut at whole items, and the model gets a cursor to fetch the rest.

```ts
// Before: a guess, and whatever is past it is gone
async ({ project }) => {
  const runs = await listRuns(project);
  let text = JSON.stringify(runs.slice(0, 50));
  if (runs.length > 50) text += `\n(${runs.length - 50} more not shown)`;
  return { content: [{ type: 'text', text }] };
}

// After
cap(async ({ project }) => ({
  content: [{ type: 'text', text: JSON.stringify(await listRuns(project)) }],
}))
```

- **One wrapper.** Your handler stays as it is.
- **Whole items.** JSON stays valid JSON; text breaks at line ends.
- **Nothing lost.** The model pages through the rest with a cursor.
- **Stateless by default.** Works with the 2026-07-28 MCP revision, where every request stands alone.
- **Zero dependencies**, about 16 kB packed.

## Install

```sh
npm install pagecap
```

## Use

The tool's input schema must declare the cursor argument. If it does not, both official SDKs silently drop the cursor and the model gets page one again.

**MCP SDK v2** (`@modelcontextprotocol/server`)

```ts
import { McpServer } from '@modelcontextprotocol/server';
import { cap, CURSOR_DESCRIPTION } from 'pagecap';
import { z } from 'zod';

server.registerTool(
  'list_runs',
  {
    description: 'List CI runs for a project.',
    inputSchema: z.object({
      project: z.string(),
      cursor: z.string().optional().describe(CURSOR_DESCRIPTION),
    }),
  },
  cap(async ({ project }) => ({
    content: [{ type: 'text', text: JSON.stringify(await listRuns(project)) }],
  })),
);
```

**MCP SDK v1** (`@modelcontextprotocol/sdk`)

```ts
server.registerTool(
  'list_runs',
  {
    inputSchema: {
      project: z.string(),
      cursor: z.string().optional().describe(CURSOR_DESCRIPTION),
    },
  },
  cap(async ({ project }) => ({
    content: [{ type: 'text', text: JSON.stringify(await listRuns(project)) }],
  })),
);
```

**fastmcp**

```ts
server.addTool({
  name: 'list_runs',
  description: 'List CI runs for a project.',
  parameters: z.object({
    project: z.string(),
    cursor: z.string().optional().describe(CURSOR_DESCRIPTION),
  }),
  execute: cap(async ({ project }) => JSON.stringify(await listRuns(project))),
});
```

A complete server you can run is in [`examples/server.ts`](./examples/server.ts).

## What the model sees

With a 500-token budget, a 200-row result becomes:

```
[{"id":1000,"status":"failed","branch":"main"}, … ,{"id":1021,"status":"failed","branch":"main"}]
[Showing items 1-22 of 200. More is available: call this tool again with the same arguments and cursor="eyJ2IjoxLCJtIjoiaiIsImkiOjIyLCJuIjoyMDB9".]
```

The first block is still valid JSON. The note is a second text block. When the model calls again with that cursor, `cap` removes the cursor from the arguments, runs your handler, and returns items 23 onward.

The same details are in `_meta["pagecap/page"]` for clients that want them:

```json
{ "unit": "items", "from": 1, "to": 22, "total": 200, "nextCursor": "eyJ2…" }
```

## Measured on a real server

The reference filesystem server (`@modelcontextprotocol/server-filesystem`), pointed at this repository with `node_modules` installed. Tokens are counted with a real tokenizer (`o200k_base`), and pagecap runs with its defaults.

| Tool | One result, before | With pagecap | Largest page |
|---|---|---|---|
| `directory_tree` | 191,483 tokens | 31 pages | 7,961 tokens |
| `search_files` (`**/*.js`) | 45,528 tokens | 6 pages | 9,012 tokens |
| `read_text_file` (`package-lock.json`) | 48,414 tokens | 6 pages | 9,249 tokens |

Run it yourself with `npm run bench`. The numbers depend on the directory you point it at.

## Why 10,000 tokens

Claude Code [warns when a tool result passes 10,000 tokens](https://code.claude.com/docs/en/mcp) and caps results at 25,000 by default (`MAX_MCP_OUTPUT_TOKENS`). Other clients have their own limits, or none, in which case the result simply eats the context. pagecap's default budget is the lower of the two Claude Code numbers. Change it with `maxTokens`.

Raising the client's limit is not a fix you control: it is a setting each of your users would have to change, and a 100,000-token result is still 100,000 tokens of context.

## How results are cut

| The result is | pagecap pages by |
|---|---|
| A JSON array | array items |
| A JSON object | items of its largest array (at the root or up to two levels down); other fields are kept on every page |
| A JSON object whose bulk is one long string, such as `{ "stdout": "…" }` | lines of that string; the JSON stays valid |
| `structuredContent` | the same rules, and the text block is regenerated to match |
| Several text blocks | whole blocks |
| Plain text | lines |
| A single entry bigger than the budget | pieces of that entry, cut at a line break where possible |

Results that already fit are returned untouched: the very same object. Images, audio and other non-text blocks are sent on the first page and are not counted. Error results (`isError: true`) are truncated once and never paginated.

## Options

```ts
cap(handler, {
  maxTokens: 10_000,
  countTokens: (text) => myTokenizer.encode(text).length,
  cursorParam: 'cursor',
  itemsPath: 'data.items',
  snapshot: true,
  note: (page) => `…`,
});
```

| Option | Default | What it does |
|---|---|---|
| `maxTokens` | `10000` | Budget for the text of one result, including pagecap's note. At least 200. |
| `countTokens` | `estimateTokens` | How to count tokens. See below. |
| `cursorParam` | `'cursor'` | Name of the tool argument that carries the cursor. `false` turns pagination off. |
| `paginate` | `true` | `false` cuts once and says the rest was omitted. |
| `itemsPath` | largest array or string | Dot path to the array or long string to paginate, e.g. `'data.items'`. `''` means the root. |
| `snapshot` | off | Keep the full result in memory between pages. See below. |
| `note` | built in | Builds the note from a `PageInfo`. May be called more than once per result. |

## Token counting

"Four characters per token" is a rule for prose. Tool output is not prose: measured against `o200k_base`, that rule undercounts JSON and logs by about half, and base64 or hashes by more.

`estimateTokens`, the default, weights characters by kind (words, numbers, id-like runs, punctuation, whitespace) and is deliberately a little high. Across 27 kinds of tool output it came out between 1.0 and 1.45 times the real `o200k_base` count, never under. The test suite checks this against a real tokenizer on every run.

Other tokenizers differ. When you need an exact budget, pass your own counter:

```ts
import { countTokens } from 'gpt-tokenizer';

cap(handler, { countTokens });
```

## Snapshots

By default pagecap keeps no state: each page runs your handler again and skips ahead. That is simple and survives restarts and load balancers, but it means one upstream call per page, and pages can drift if the data changes in between. pagecap notices when the item count changes and says so in the note.

Turn on `snapshot` to run the handler once and serve later pages from memory:

```ts
cap(handler, { snapshot: { ttlMs: 5 * 60_000, maxEntries: 20 } });
```

If the snapshot has expired, or the request lands on another instance, pagecap falls back to running the handler. A snapshot is served to whoever presents its cursor with the same arguments, so on a multi-user server treat cursors like any other per-user token.

## Without the wrapper

`capResult` is the pure function underneath. Use it when you cannot wrap the handler:

```ts
import { capResult } from 'pagecap';

const page = capResult(result, { maxTokens: 8000, cursor: args.cursor });
```

## Compatibility

Every release is tested end to end against:

| | Version tested |
|---|---|
| `@modelcontextprotocol/sdk` | 1.x |
| `@modelcontextprotocol/server` | 2.x, including the stateless 2026-07-28 protocol |
| `fastmcp` | 4.x |

pagecap imports none of them. It works on the plain `{ content, structuredContent, isError }` shape, so any framework whose handlers return that shape, or a plain string, should work. Argument types flow through `cap`, so an inline handler is typed exactly as it would be without it.

ESM only, for Node 22 or later (`require('pagecap')` works too). It uses nothing beyond `btoa`, `atob` and `crypto.randomUUID`, so it should also run on Bun, Deno and Workers, though only Node is tested.

## Things to know

- **A tool with no input schema cannot receive a cursor.** Its results are truncated instead of paginated.
- **The note lives in the text content.** A client that shows the model only `structuredContent` will not see the cursor, though it is also in `_meta`.
- **Only text is measured.** Base64 images and audio pass through uncounted.
- **`structuredContent` with no array or long string cannot be cut.** Its text is capped; the structured value is left whole.
- **A cursor is tied to its arguments.** Reusing it with different arguments returns an error that tells the model to start over.

## Licence

MIT
