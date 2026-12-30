// OpenClaw 98f64c19, extensions/memory-core/src/memory/mmr.ts (MIT, see LICENSE).
// Adapted for local Chinese snippets, bounded results, no plugin-sdk or embeddings.
type PreparedSimilarityText=Set<string>
function prepareSimilarityText(text:string){
  const points=Array.from(text.normalize('NFKC').toLowerCase().replace(/[\p{P}\s]/gu,''))
  const words=new Set<string>()
  for(let i=1;i<points.length;i++)words.add(points[i-1]+points[i])
  return words
}
function preparedTextSimilarity(a:PreparedSimilarityText,b:PreparedSimilarityText){
  let shared=0
  for(const word of a)if(b.has(word))shared++
  return shared/Math.max(1,a.size+b.size-shared)
}

type MMRItem = {
  score: number;
  snippet: string;
};

type PreparedMMRItem<T extends MMRItem> = {
  item: T;
  score: number;
  text: PreparedSimilarityText;
  relevance: number;
  maxSimilarity: number;
};

export function applyMMRToHybridResults<T extends MMRItem>(items: T[], lambda: number, limit = 4): T[] {
  if (limit <= 0) return []
  if (items.length === 0) {
    return items;
  }
  if (items.length === 1) {
    return [...items];
  }
  if (lambda === 1) {
    return items.toSorted((a, b) => b.score - a.score).slice(0, limit);
  }
  const prepared: PreparedMMRItem<T>[] = items.map((item) => ({
    item,
    score: item.score,
    text: prepareSimilarityText(item.snippet),
    relevance: 0,
    maxSimilarity: 0,
  }));
  const maxScore = Math.max(...prepared.map((item) => item.score));
  const minScore = Math.min(...prepared.map((item) => item.score));
  const scoreRange = maxScore - minScore;
  for (const item of prepared) {
    item.relevance = scoreRange === 0 ? 1 : (item.score - minScore) / scoreRange;
  }
  const remaining = new Set(prepared);
  const selected: T[] = [];
  while (remaining.size > 0 && selected.length < limit) {
    let bestItem: PreparedMMRItem<T> | null = null;
    let bestMMRScore = -Infinity;
    for (const candidate of remaining) {
      const mmrScore = lambda * candidate.relevance - (1 - lambda) * candidate.maxSimilarity;
      if (
        mmrScore > bestMMRScore ||
        (mmrScore === bestMMRScore && candidate.score > (bestItem?.score ?? -Infinity))
      ) {
        bestMMRScore = mmrScore;
        bestItem = candidate;
      }
    }
    if (!bestItem) {
      break;
    }
    selected.push(bestItem.item);
    remaining.delete(bestItem);
    for (const candidate of remaining) {
      const similarity = preparedTextSimilarity(candidate.text, bestItem.text);
      if (similarity > candidate.maxSimilarity) {
        candidate.maxSimilarity = similarity;
      }
    }
  }
  return selected;
}
