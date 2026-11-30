import type { SnapshotOptions } from './types.js';

interface Entry {
  value: unknown;
  argsKey: string | undefined;
  expires: number;
}

/**
 * A small in-memory store of full results, so follow-up pages do not run the
 * handler again. Entries expire, and the oldest is dropped when the store is
 * full. Nothing here keeps the process alive.
 */
export class SnapshotStore {
  readonly #entries = new Map<string, Entry>();
  readonly #ttlMs: number;
  readonly #maxEntries: number;

  constructor(options: SnapshotOptions = {}) {
    this.#ttlMs = options.ttlMs ?? 5 * 60_000;
    this.#maxEntries = Math.max(1, options.maxEntries ?? 20);
  }

  /** The stored result, only if it is fresh and was made with the same arguments. */
  get(id: string, argsKey: string | undefined): { value: unknown } | undefined {
    const entry = this.#entries.get(id);
    if (!entry) return undefined;
    if (entry.expires <= Date.now()) {
      this.#entries.delete(id);
      return undefined;
    }
    return entry.argsKey === argsKey ? { value: entry.value } : undefined;
  }

  set(id: string, argsKey: string | undefined, value: unknown): void {
    const now = Date.now();
    this.#entries.delete(id);
    for (const [key, entry] of this.#entries) {
      if (entry.expires <= now) this.#entries.delete(key);
    }
    this.#entries.set(id, { value, argsKey, expires: now + this.#ttlMs });
    while (this.#entries.size > this.#maxEntries) {
      const oldest = this.#entries.keys().next().value;
      if (oldest === undefined) break;
      this.#entries.delete(oldest);
    }
  }

  delete(id: string): void {
    this.#entries.delete(id);
  }

  get size(): number {
    return this.#entries.size;
  }
}
