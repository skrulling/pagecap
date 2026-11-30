/**
 * Estimates the tokens in a string without a tokenizer: four ASCII characters
 * per token, one token per non-ASCII UTF-16 unit. That is close for English
 * and code, and overcounts other scripts, which is the safe direction for a
 * budget.
 */
export function estimateTokens(text: string): number {
  let ascii = 0;
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) < 128) ascii++;
  }
  return Math.ceil(ascii / 4 + (text.length - ascii));
}
