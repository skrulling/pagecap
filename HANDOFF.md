# Handoff notes

State of the project at 0.1.0, for whoever picks it up next.

## Done

- Library, 57 tests, build. `npm run typecheck && npm test && npm run build` all pass.
- Tested end to end against MCP SDK 1.x and 2.x, including the stateless 2026-07-28 protocol.
- The packed tarball was installed in a clean project and loaded with both `import` and `require`.

## Before publishing

Done on 2026-11-30: `git init` (no commits yet), `package.json` points at `github.com/skrulling/pagecap`, CI moved to `.github/workflows/ci.yml`, and `npm view pagecap` still returns a 404.

1. Create the `skrulling/pagecap` GitHub repo, make the first commit and push it.
2. Put your name in `LICENSE` if you want it there instead of "pagecap contributors".
3. Publish with npm trusted publishing (OIDC from GitHub Actions) rather than a long-lived token.

## Not verified

- The CI workflow has not run on GitHub. Everything was run locally on Node 22 only; vitest 5 needs Node 22.12 or later, which is why `engines` says 22.
- No framework other than the official SDKs has been tried. FastMCP-style string results are covered by unit tests only.
- The default token estimate has not been compared against a real tokenizer.

## Ideas for later

- A proxy mode that caps any MCP server without changing it.
- `pagecap/tiktoken`-style optional counters.
- A dev-mode warning when a cursor is issued but never comes back (usually a missing `cursor` in the input schema).

## Getting it used

Downloads will come from servers depending on it, not from stars. The plan from the research:

1. Find popular TypeScript MCP servers that hand-roll truncation and open pull requests replacing it.
2. Propose it as a recipe or optional integration in the TypeScript frameworks (fastmcp, xmcp, mcp-use).
3. Launch post: "Show HN" with the before/after of one real server.
