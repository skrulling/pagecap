# Changelog

## 0.1.1

No code changes. First release published from GitHub Actions with npm trusted publishing, so it carries provenance.

## 0.1.0

First release.

- `cap(handler, options)`: wraps a tool handler and keeps its results under a token budget, with cursor pagination.
- `capResult(result, options)`: the same for a single result.
- Pages by JSON array items, content blocks or lines, including a long string inside a JSON object or `structuredContent`, and splits a single oversized entry.
- `estimateTokens`: a tokenizer-free estimate fitted against `o200k_base` on 27 kinds of tool output.
- Optional in-memory snapshots so the handler runs once per result.
