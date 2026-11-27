const OBVIOUS = /^(close|dismiss|cancel|back)\b/i;

export function tipWorthShowing(tip: string, text: string, truncated: boolean, hasKeys: boolean): boolean {
  if (hasKeys) return true;
  if (text.length >= 2) return truncated;
  return !OBVIOUS.test(tip.trim());
}
