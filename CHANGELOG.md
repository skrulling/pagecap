# Changelog

## 0.1.0

First release.

- `cap(handler, options)`: wraps a tool handler and keeps its results under a token budget, with cursor pagination.
- `capResult(result, options)`: the same for a single result.
- Pages by JSON array items, content blocks or lines, and splits a single oversized entry.
- Optional in-memory snapshots so the handler runs once per result.
