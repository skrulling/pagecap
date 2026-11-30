// A complete MCP server with one paginated tool.
//
//   npm run build && node examples/server.ts
//
// Then point any MCP client at it over stdio and call `list_runs`.
import { McpServer } from '@modelcontextprotocol/server';
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import { z } from 'zod';
import { cap, CURSOR_DESCRIPTION } from 'pagecap';

// Stands in for a database or an API that returns far too much.
async function listRuns(project: string) {
  return Array.from({ length: 2000 }, (_, i) => ({
    id: 1000 + i,
    project,
    status: i % 7 === 0 ? 'failed' : 'passed',
    branch: 'main',
    duration_ms: (i * 7919) % 100_000,
  }));
}

const server = new McpServer({ name: 'runs', version: '1.0.0' });

server.registerTool(
  'list_runs',
  {
    description: 'List CI runs for a project.',
    inputSchema: z.object({
      project: z.string(),
      // Without this the SDK drops the cursor and the model gets page one again.
      cursor: z.string().optional().describe(CURSOR_DESCRIPTION),
    }),
  },
  cap(async ({ project }) => ({
    content: [{ type: 'text', text: JSON.stringify(await listRuns(project)) }],
  })),
);

await server.connect(new StdioServerTransport());
