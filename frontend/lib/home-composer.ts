export function homeComposerLayout({
  fieldWidth,
  scrollHeight,
  boxHeight,
  viewportHeight,
}: {
  fieldWidth: number;
  scrollHeight: number;
  boxHeight: number;
  viewportHeight: number;
}): {
  height: number | null;
  maxHeight: number | null;
  short: boolean;
} {
  const short = boxHeight > 0 && boxHeight < 520;
  if (fieldWidth < 80) {
    return { height: null, maxHeight: null, short };
  }
  const availHeight = boxHeight > 0 ? Math.min(viewportHeight || boxHeight, boxHeight) : viewportHeight || 900;
  const maxHeight = Math.max(72, Math.round(availHeight * 0.32));
  return {
    height: Math.min(scrollHeight, maxHeight),
    maxHeight,
    short,
  };
}
