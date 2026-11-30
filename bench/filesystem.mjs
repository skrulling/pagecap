// Measures real tool results from the reference filesystem MCP server, before
// and after pagecap, with a real tokenizer (o200k_base).
//
//   npm run build && node bench/filesystem.mjs [directory]
//
// The server is fetched with npx on first run. The numbers depend on the
// directory you point it at; the default is this repository, node_modules
// included.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { countTokens } from 'gpt-tokenizer/encoding/o200k_base';
import { join, resolve } from 'node:path';
import { capResult } from '../dist/index.js';

const root = resolve(process.argv[2] ?? join(import.meta.dirname, '..'));
const client = new Client({ name: 'pagecap-bench', version: '0.0.0' });
await client.connect(
  new StdioClientTransport({
    command: 'npx',
    args: ['-y', '@modelcontextprotocol/server-filesystem', root],
    env: process.env,
    stderr: 'ignore',
  }),
);

const calls = [
  ['directory_tree', { path: root }],
  ['search_files', { path: root, pattern: '**/*.js' }],
  ['read_text_file', { path: join(root, 'package-lock.json') }],
];
const textOf = (result) =>
  (result.content ?? [])
    .filter((block) => block.type === 'text')
    .map((block) => block.text)
    .join('\n');

const rows = [];
for (const [name, args] of calls) {
  const result = await client.callTool({ name, arguments: args }, undefined, { timeout: 120_000 });
  const before = countTokens(textOf(result));
  let pages = 0;
  let largest = 0;
  let cursor;
  do {
    const page = capResult(result, { cursor });
    pages++;
    largest = Math.max(largest, countTokens(textOf(page)));
    cursor = page._meta?.['pagecap/page']?.nextCursor;
  } while (cursor);
  rows.push({ tool: name, 'tokens before': before, pages, 'largest page': largest });
}
await client.close();
console.table(rows);
