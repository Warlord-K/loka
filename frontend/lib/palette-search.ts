export const TELL = "tell:main";

const TALK = /^(talk( to)?|chat( with)?|message|dm|open)\s+/;

export function words(text: string): string[] {
  return text.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
}

export function subsequence(hay: string, needle: string): boolean {
  let i = 0;
  for (const ch of hay) if (ch === needle[i]) i += 1;
  return i === needle.length;
}

export function damerauLevenshtein(a: string, b: string, maxDist: number): number {
  const m = a.length;
  const n = b.length;
  if (Math.abs(m - n) > maxDist) return maxDist + 1;
  if (a === b) return 0;
  if (m === 0) return n;
  if (n === 0) return m;
  let prevPrev = new Array<number>(n + 1);
  let prev = new Array<number>(n + 1);
  let curr = new Array<number>(n + 1);
  for (let j = 0; j <= n; j += 1) prev[j] = j;
  for (let i = 1; i <= m; i += 1) {
    curr[0] = i;
    let rowMin = i;
    const ai = a.charCodeAt(i - 1);
    for (let j = 1; j <= n; j += 1) {
      const cost = ai === b.charCodeAt(j - 1) ? 0 : 1;
      let val = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
      if (i > 1 && j > 1 && ai === b.charCodeAt(j - 2) && a.charCodeAt(i - 2) === b.charCodeAt(j - 1)) {
        val = Math.min(val, prevPrev[j - 2] + 1);
      }
      curr[j] = val;
      if (val < rowMin) rowMin = val;
    }
    if (rowMin > maxDist) return maxDist + 1;
    const tmp = prevPrev;
    prevPrev = prev;
    prev = curr;
    curr = tmp;
  }
  return prev[n];
}

function isAdjacentTransposition(a: string, b: string): boolean {
  if (a.length !== b.length || a.length < 2) return false;
  let first = -1;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] === b[i]) continue;
    if (first !== -1) return false;
    if (i + 1 >= a.length || a[i] !== b[i + 1] || a[i + 1] !== b[i]) return false;
    first = i;
    i += 1;
  }
  return first !== -1;
}

function maxEditsFor(len: number): number {
  if (len >= 6) return 2;
  if (len >= 4) return 1;
  return 0;
}

export function wordMatchScore(term: string, word: string): number {
  if (!term || !word) return 0;
  if (word === term) return 1;
  if (word.startsWith(term)) return 0.85;
  if (term.length >= 2 && word.includes(term)) return 0.65;
  const limit = maxEditsFor(term.length);
  if (limit > 0) {
    const full = damerauLevenshtein(term, word, limit);
    if (full <= limit) {
      if (full === 1) return 0.48;
      if (full === 2) return 0.34;
    }
    if (term.length >= 4 && word.length > term.length) {
      const sameLen = damerauLevenshtein(term, word.slice(0, term.length), limit);
      const plusOne = damerauLevenshtein(term, word.slice(0, term.length + 1), limit);
      const best = Math.min(sameLen, plusOne);
      if (best <= limit) {
        if (best === 1) return 0.42;
        if (best === 2 && term.length >= 6) return 0.3;
      }
    }
  } else if (term.length === 3 && word.length === 3 && isAdjacentTransposition(term, word)) {
    return 0.44;
  }
  return 0;
}

export function termsScore(terms: string[], hay: Iterable<string>): number {
  if (!terms.length) return 0;
  const list = Array.isArray(hay) ? hay : [...hay];
  if (!list.length) return 0;
  let min = 1;
  let sum = 0;
  for (const term of terms) {
    let best = 0;
    for (const word of list) {
      const score = wordMatchScore(term, word);
      if (score > best) {
        best = score;
        if (best === 1) break;
      }
    }
    if (best === 0) return 0;
    if (best < min) min = best;
    sum += best;
  }
  return min * 0.7 + (sum / terms.length) * 0.3;
}

export function paletteScore(value: string, search: string, keywords?: string[]): number {
  const typed = search.trim().toLowerCase();
  const query = value.startsWith("agent:") ? typed.replace(TALK, "") || typed : typed;
  if (!query) return 1;
  if (value === TELL) return 0.01;
  if (value.startsWith("hit:")) return 0.3;
  if (value.startsWith("give:")) return 0.55;
  if (value.startsWith("doc:")) return 0.28;
  if (value.startsWith("log:")) return 0.2;
  const isAgent = value.startsWith("agent:");
  const primary = (keywords?.[0] ?? "").toLowerCase();
  const slug = isAgent ? (keywords?.[1] ?? "").toLowerCase() : "";
  const primaryWords = words(primary);
  const all = words(`${keywords?.join(" ") ?? ""} ${isAgent ? "" : value.slice(value.indexOf(":") + 1)}`);
  const terms = words(query);
  if (!terms.length) return 0;
  if (isAgent) {
    if (primary === query || (slug && slug === query)) return 1;
    if (primary.startsWith(query) || (slug && slug.startsWith(query))) return 0.95;
    if (primaryWords.some((w) => w.startsWith(query))) return 0.9;
    const score = termsScore(terms, all);
    if (score >= 0.85) return 0.8 + (score - 0.85) * 0.5;
    if (score >= 0.65) return 0.62;
    if (all.join(" ").includes(query)) return 0.6;
    if (score > 0) return score;
    const compactPrimary = primary.replace(/\s+/g, "");
    const compactQuery = query.replace(/\s+/g, "");
    return compactQuery.length >= 2 && subsequence(compactPrimary, compactQuery) ? 0.2 : 0;
  }
  if (primary === query) return 1;
  if (primaryWords[0] === query) return 0.96;
  if (primary.startsWith(query)) return 0.92;
  const labelScore = termsScore(terms, primaryWords);
  if (labelScore >= 0.85) return 0.85 + (labelScore - 0.85) * 0.4;
  const allScore = termsScore(terms, all);
  if (allScore >= 0.85) return 0.72 + (allScore - 0.85) * 0.5;
  if (labelScore >= 0.65) return 0.66;
  if (allScore >= 0.65 || all.join(" ").includes(query)) return 0.58;
  if (labelScore > 0) return 0.35 + labelScore * 0.3;
  if (allScore > 0) return 0.28 + allScore * 0.3;
  const compactPrimary = primary.replace(/[^a-z0-9]+/g, "");
  const compactQuery = query.replace(/[^a-z0-9]+/g, "");
  return compactQuery.length >= 3 && subsequence(compactPrimary, compactQuery) ? 0.2 : 0;
}
