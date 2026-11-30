/** How a result was divided: JSON array items, content blocks, or lines of text. */
export type Mode = 'j' | 'b' | 'l';

export interface CursorState {
  v: 1;
  m: Mode;
  /** Index of the next entry. */
  i: number;
  /** Character offset inside entry `i`, when that entry is being split. */
  c?: number;
  /** How many entries the result had when the cursor was issued. */
  n: number;
  /** Fingerprint of the arguments the cursor was issued for. */
  a?: string;
  /** Snapshot id. */
  s?: string;
}

const isIndex = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

export function encodeCursor(state: CursorState): string {
  return btoa(JSON.stringify(state)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Returns undefined for anything that is not a cursor pagecap issued. */
export function decodeCursor(text: string): CursorState | undefined {
  let value: unknown;
  try {
    value = JSON.parse(atob(text.replace(/-/g, '+').replace(/_/g, '/')));
  } catch {
    return undefined;
  }
  if (typeof value !== 'object' || value === null) return undefined;
  const s = value as Record<string, unknown>;
  if (s.v !== 1 || (s.m !== 'j' && s.m !== 'b' && s.m !== 'l')) return undefined;
  if (!isIndex(s.i) || !isIndex(s.n)) return undefined;
  if (s.c !== undefined && !isIndex(s.c)) return undefined;
  if (s.a !== undefined && typeof s.a !== 'string') return undefined;
  if (s.s !== undefined && typeof s.s !== 'string') return undefined;
  return { v: 1, m: s.m, i: s.i, n: s.n, c: s.c, a: s.a, s: s.s };
}
