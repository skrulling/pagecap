/**
 * Estimates the tokens in a string without a tokenizer.
 *
 * A flat "four characters per token" is fine for prose and badly wrong for
 * what tools return: it undercounts logs and JSON by half, and base64 or ids
 * by more. This estimate weights each kind of character instead:
 *
 * - 0.28 per letter in an ordinary word
 * - 0.85 per character of an id-like run: letters mixed with digits (hashes,
 *   UUIDs), or long runs that keep switching case (base64)
 * - 0.7 per digit in a number
 * - 0.55 per punctuation character, 0.2 per whitespace character
 * - 1 per non-ASCII UTF-16 unit
 *
 * The weights were fitted so the estimate lands between 1.0 and 1.45 times the
 * o200k_base count across 27 kinds of tool output. It overcounts on purpose.
 * Other tokenizers differ, so pass a real one as `countTokens` when you need
 * exact budgets.
 */
export function estimateTokens(text: string): number {
  let word = 0;
  let opaque = 0;
  let digit = 0;
  let punctuation = 0;
  let space = 0;
  let other = 0;

  // The alphanumeric run being read: letters, digits, lower/upper case switches.
  let letters = 0;
  let digits = 0;
  let flips = 0;
  let previous = 0; // 1 lower, 2 upper, 3 digit

  for (let i = 0; i <= text.length; i++) {
    const code = i < text.length ? text.charCodeAt(i) : 32;
    const kind = code >= 97 && code <= 122 ? 1 : code >= 65 && code <= 90 ? 2 : code >= 48 && code <= 57 ? 3 : 0;
    if (kind !== 0) {
      if (kind === 3) {
        digits++;
      } else {
        letters++;
        if (previous !== 0 && previous !== 3 && previous !== kind) flips++;
      }
      previous = kind;
      continue;
    }

    const length = letters + digits;
    if (length > 0) {
      if (letters === 0) digit += digits;
      else if ((digits > 0 && length >= 8) || (length >= 12 && flips * 4 > length)) opaque += length;
      else {
        word += letters;
        digit += digits;
      }
      letters = digits = flips = previous = 0;
    }
    if (i === text.length) break;
    if (code >= 128) other++;
    else if (code === 32 || code === 10 || code === 13 || code === 9) space++;
    else punctuation++;
  }

  return Math.ceil(word * 0.28 + opaque * 0.85 + digit * 0.7 + punctuation * 0.55 + space * 0.2 + other);
}
