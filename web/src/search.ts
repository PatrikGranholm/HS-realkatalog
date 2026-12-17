import MiniSearch, { type SearchResult } from "minisearch";
import type { SearchDoc } from "./data";

/** Fold case and diacritics so "Bure" finds "Buré" and "Gothicae" "Gothicæ". */
export function fold(s: string): string {
  return s
    .toLowerCase()
    .replace(/æ/g, "ae")
    .replace(/ø/g, "o")
    .replace(/œ/g, "oe")
    .replace(/ß/g, "ss")
    .replace(/ſ/g, "s")
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "");
}

// Split on anything that is not a letter or digit: "Fa 5" -> fa, 5.
export const tokenize = (s: string) => s.split(/[^\p{L}\p{N}]+/u).filter(Boolean);

export function buildIndex(docs: SearchDoc[]): MiniSearch<SearchDoc> {
  const ms = new MiniSearch<SearchDoc>({
    fields: ["s", "a", "h", "t"],
    storeFields: ["id", "x", "r"],
    tokenize,
    processTerm: (t) => fold(t) || null,
    searchOptions: {
      boost: { s: 3, a: 2, h: 2 },
      combineWith: "AND",
      prefix: (term) => term.length >= 3,
      // the HTR misreads letters often, so near spellings are allowed early
      fuzzy: (term) => (term.length >= 4 ? 0.25 : false),
    },
  });
  ms.addAll(docs);
  return ms;
}

export interface Hit {
  id: string;
  terms: string[]; // the words of the leaf that matched, folded
}

/** Exact spellings and prefixes first, then (with fuzzy) near spellings, so
 * "Bureus" lists Bureus before Burens. Each leaf appears once. */
export function search(ms: MiniSearch<SearchDoc>, q: string, fuzzy: boolean, keep: (r: SearchResult) => boolean): Hit[] {
  const qt = q.trim();
  if (!qt) return [];
  const seen = new Set<string>();
  const out: Hit[] = [];
  for (const pass of fuzzy ? [false, true] : [false])
    for (const r of ms.search(qt, { ...(pass ? {} : { fuzzy: false }), filter: (r) => keep(r) && !seen.has(r.id) })) {
      seen.add(r.id);
      out.push({ id: r.id as string, terms: r.terms });
    }
  return out;
}

/** Query terms (folded), for highlighting when no hit terms are known. */
export const queryTerms = (q: string) => tokenize(q).map(fold);

/** Does a word match: one of the leaf's hit terms, or a query term or its prefix. */
export function matcher(hitTerms: string[], query: string[]): (word: string) => boolean {
  const exact = new Set(hitTerms);
  return (word) => {
    const w = fold(word);
    return exact.has(w) || query.some((t) => w === t || (t.length >= 3 && w.startsWith(t)));
  };
}
