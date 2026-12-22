// Fuzzy filter for the pickers: the query's characters must appear in order. Matches at word starts and
// runs of consecutive characters rank higher. Pure.
export function fuzzyScore(query, text) {
  const q = query.toLowerCase();
  const s = text.toLowerCase();
  let score = 0;
  let at = -1;
  for (const ch of q) {
    const next = s.indexOf(ch, at + 1);
    if (next < 0) return null;
    score += next === at + 1 ? 3 : 1; // consecutive
    if (next === 0 || /[\s\-_./]/.test(s[next - 1])) score += 2; // word start
    at = next;
  }
  return score - s.length / 100; // shorter texts first among equals
}

// Items whose text matches, best first; an empty query keeps every item in its order.
export function fuzzyFilter(query, items, text = (x) => x) {
  if (!query) return items;
  return items
    .map((item, i) => ({ item, i, score: fuzzyScore(query, text(item)) }))
    .filter((x) => x.score !== null)
    .sort((a, b) => b.score - a.score || a.i - b.i)
    .map((x) => x.item);
}
