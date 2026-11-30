/** One block of a tool result's `content` array. */
export type ContentBlock = { type: string; [key: string]: unknown };

/**
 * The shape of an MCP tool result. Declared structurally so pagecap needs no
 * SDK dependency and accepts results from any SDK version or framework.
 */
export interface ToolResult {
  content?: ContentBlock[];
  structuredContent?: unknown;
  isError?: boolean;
  _meta?: Record<string, unknown>;
  [key: string]: unknown;
}

/** What one page of a capped result covers. Also stored in `_meta["pagecap/page"]`. */
export interface PageInfo {
  /**
   * What `from`, `to` and `total` count. `characters` means a single entry was
   * too large for one page and is being sent in pieces.
   */
  unit: 'items' | 'blocks' | 'lines' | 'characters';
  /** First entry on this page, counting from 1. 0 when the page is empty. */
  from: number;
  /** Last entry on this page, counting from 1. */
  to: number;
  /** Entries in the whole result. */
  total: number;
  /** With `unit: 'characters'`: which entry is being split, counting from 1. */
  item?: number;
  /** With `unit: 'characters'`: how many entries the whole result has. */
  itemCount?: number;
  /** With `unit: 'characters'`: what kind of entry is being split. */
  itemUnit?: 'items' | 'blocks' | 'lines';
  /** Pass this back as the cursor to get the next page. Absent on the last page. */
  nextCursor?: string;
  /** True when the rest was dropped and cannot be fetched (pagination is off). */
  omitted?: boolean;
  /** True when the result differs from the one the cursor was issued for. */
  resultChanged?: boolean;
}

export interface CapOptions {
  /**
   * Token budget for the text of one result, including the note pagecap adds.
   * Default 10,000. Must be at least 200.
   */
  maxTokens?: number;
  /**
   * Counts the tokens in a string. The default is a fast estimate (see
   * `estimateTokens`). Pass a real tokenizer for exact budgets.
   */
  countTokens?: (text: string) => number;
  /**
   * Set to false to cut the result once and say the rest was omitted, with no
   * cursor. Default true.
   */
  paginate?: boolean;
  /**
   * Name of the tool argument that carries the cursor. Only used in the note
   * shown to the model. Default "cursor".
   */
  cursorParam?: string;
  /**
   * Dot path to the array or long string to paginate inside a JSON result,
   * e.g. "data.items". Use "" for the root. By default pagecap picks the
   * largest array or string at the root or up to two levels deep.
   */
  itemsPath?: string;
  /**
   * Builds the note appended to a capped result. It may be called several
   * times per result, so keep it pure.
   */
  note?: (page: PageInfo) => string;
}

export interface CapResultOptions extends CapOptions {
  /** The cursor the caller sent, if any. */
  cursor?: string;
}

export interface SnapshotOptions {
  /** How long a result is kept for follow-up pages. Default 5 minutes. */
  ttlMs?: number;
  /** How many results are kept at once. Default 20. */
  maxEntries?: number;
}

export interface CapHandlerOptions extends Omit<CapOptions, 'cursorParam'> {
  /**
   * Name of the tool argument that carries the cursor, or false to turn
   * pagination off. Default "cursor". The tool's input schema must declare it.
   */
  cursorParam?: string | false;
  /**
   * Keep the full result in memory between pages so the handler runs once per
   * result instead of once per page. Off by default.
   */
  snapshot?: boolean | SnapshotOptions;
}
