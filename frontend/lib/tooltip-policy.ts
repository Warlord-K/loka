const OBVIOUS = /^(close|dismiss|cancel|back|hide|remove|delete|copy|send|search|refresh|more|more options|options|menu|next|previous|play|pause|mute|unmute|zoom in|zoom out|expand|collapse|full screen|exit full screen|minimi[sz]e|maximi[sz]e|scroll (tabs )?(left|right)|edit|new tab|add)\b/i;

export function tipWorthShowing(tip: string, text: string, truncated: boolean, hasKeys: boolean, quiet = false): boolean {
  if (hasKeys) return true;
  if (quiet) return truncated;
  if (text.length >= 2) return truncated;
  const clean = tip.trim();
  return !OBVIOUS.test(clean);
}
