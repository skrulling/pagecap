# pagecap

Keep MCP tool results under a token budget. When a result is too big, pagecap cuts it at whole items and tells the model how to fetch the next page.

- **One wrapper.** Your handler stays as it is.
- **Whole items, not a blunt cut.** JSON stays valid JSON; text breaks at line ends.
- **Nothing lost.** The model gets a cursor and can read the rest.
- **Stateless by default.** Works with the 2026-07-28 MCP revision, where every request stands alone.
- **Zero dependencies**, about 13 kB packed.

```ts
import { cap, CURSOR_DESCRIPTION } from 'pagecap';

server.registerTool(
  'list_runs',
  {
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

## Why

A tool that returns 200 rows, a long log or a page snapshot can fill the model's context in one call. Clients cap or reject oversized results, and whatever does get through is paid for again on every later turn. Most servers end up hand-rolling a `slice(0, N)` and a "results truncated" string for each tool. pagecap does that once, for every tool, and keeps the rest reachable.

## Install

```sh
npm install pagecap
```

ESM only, for Node 22 or later (`require('pagecap')` works too). It uses nothing beyond `btoa`, `atob` and `crypto.randomUUID`, so it should also run on Bun, Deno and Workers, though only Node is tested.

## What the model sees

With a 200-token budget, a 200-row result becomes:

```
[{"id":1000,"status":"failed","branch":"main"}, … ,{"id":1013,"status":"passed","branch":"main"}]
[Showing items 1-14 of 200. More is available: call this tool again with the same arguments and cursor="eyJ2IjoxLCJtIjoiaiIsImkiOjE0LCJuIjoyMDB9".]
```

The first block is still valid JSON. The note is a second text block. When the model calls again with that cursor, `cap` removes the cursor from the arguments, runs your handler, and returns items 15 onward.

The same details are in `_meta["pagecap/page"]` for clients that want them:

```json
{ "unit": "items", "from": 1, "to": 14, "total": 200, "nextCursor": "eyJ2…" }
```

## How results are cut

| The result is | pagecap pages by |
|---|---|
| One text block holding a JSON array | array items |
| One text block holding a JSON object | items of its largest array (root, or up to two levels down); other fields are kept on every page |
| `structuredContent` with an array | the same, and the text block is regenerated to match |
| Several text blocks | whole blocks |
| Plain text | lines |
| A single entry bigger than the budget | pieces of that entry, cut at a line break where possible |

Results that already fit are returned untouched: the very same object. Images, audio and other non-text blocks are sent on the first page and are not counted.

Error results (`isError: true`) are truncated once and never paginated.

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
| `countTokens` | `estimateTokens` | How to count tokens. The default is an estimate: 4 ASCII characters per token, 1 token per non-ASCII character. |
| `cursorParam` | `'cursor'` | Name of the tool argument that carries the cursor. `false` turns pagination off. |
| `paginate` | `true` | `false` cuts once and says the rest was omitted. |
| `itemsPath` | largest array | Dot path to the array to paginate, e.g. `'data.items'`. `''` means the root. |
| `snapshot` | off | Keep the full result in memory between pages. See below. |
| `note` | built in | Builds the note from a `PageInfo`. May be called more than once per result. |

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

Tested end to end against `@modelcontextprotocol/sdk` 1.x and `@modelcontextprotocol/server` 2.x, including the stateless 2026-07-28 protocol. pagecap does not import either: it works on the plain `{ content, structuredContent, isError }` shape, so any framework that takes a handler returning that shape should work. Handlers that return a plain string get a plain string back.

Argument types flow through `cap`, so an inline handler is typed exactly as it would be without it.

## Things to know

- **Declare the cursor argument.** If the tool's input schema has no `cursor`, both official SDKs silently drop it before your handler runs, and the model gets page one again. A tool with no input schema at all is truncated instead of paginated.
- **The default token count is an estimate.** It is deliberately a little high for non-English text. For exact budgets pass your model's tokenizer as `countTokens`.
- **Only text is measured.** Base64 images and audio pass through uncounted.
- **`structuredContent` without an array cannot be cut.** Its text is capped; the structured value is left whole.
- **A cursor is tied to its arguments.** Reusing it with different arguments returns an error that tells the model to start over.

## Licence

MIT
