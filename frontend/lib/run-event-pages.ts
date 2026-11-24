export const RUN_EVENT_PAGE = 2000;

export async function collectRunEventPages<T extends { id: number }>(fetchPage: (after?: number) => Promise<T[]>, after?: number, complete = false): Promise<T[]> {
  const rows: T[] = [];
  const seen = new Set<number>();
  let cursor = after;
  while (true) {
    const page = await fetchPage(cursor);
    const ordered = page
      .filter((row) => Number.isSafeInteger(row.id) && (cursor === undefined || row.id > cursor))
      .sort((a, b) => a.id - b.id);
    for (const row of ordered) {
      if (seen.has(row.id)) continue;
      seen.add(row.id);
      rows.push(row);
    }
    if (!complete || page.length < RUN_EVENT_PAGE) return rows;
    const next = ordered[ordered.length - 1]?.id;
    if (next === undefined || (cursor !== undefined && next <= cursor)) return rows;
    cursor = next;
  }
}
