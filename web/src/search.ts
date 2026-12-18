import MiniSearch, { type Query, type SearchResult } from "minisearch";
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

/** A query's phrases, in quotes ("Monimenta Runica"; an unclosed quote runs
 * to the end), each as its folded words, and the words outside them. */
export function parseQuery(q: string): { words: string; phrases: string[][] } {
  const phrases: string[][] = [];
  const words = q.replace(/["”“„]([^"”“„]*)(?:["”“„]|$)/g, (_, p: string) => {
    const ws = tokenize(p).map(fold).filter(Boolean);
    if (ws.length) phrases.push(ws);
    return " ";
  });
  return { words: words.trim(), phrases };
}

/** Do the words of a phrase stand together, in order, in one of the texts? */
function hasPhrase(texts: string[], phrase: string[]): boolean {
  return texts.some((t) => {
    const ws = tokenize(t).map(fold);
    for (let i = 0; i + phrase.length <= ws.length; i++) if (phrase.every((p, j) => ws[i + j] === p)) return true;
    return false;
  });
}

/** Exact spellings and prefixes first, then (with fuzzy) near spellings, so
 * "Bureus" lists Bureus before Burens. Each leaf appears once. A phrase in
 * quotes matches its words exactly, together and in that order, in one field
 * of the leaf (`texts` gives a leaf's fields). */
export function search(
  ms: MiniSearch<SearchDoc>, q: string, fuzzy: boolean, keep: (r: SearchResult) => boolean, texts: (id: string) => string[],
): Hit[] {
  const { words, phrases } = parseQuery(q);
  if (!words && !phrases.length) return [];
  const query: Query = phrases.length
    ? {
        combineWith: "AND",
        queries: [
          ...(words ? [words] : []),
          { combineWith: "AND", fuzzy: false, prefix: false, queries: phrases.flat() },
        ],
      }
    : words;
  const inOrder = (id: string) => !phrases.length || phrases.every((p) => hasPhrase(texts(id), p));
  const seen = new Set<string>();
  const out: Hit[] = [];
  // a phrase alone has no near spellings: one pass
  for (const pass of fuzzy && words ? [false, true] : [false])
    for (const r of ms.search(query, { ...(pass ? {} : { fuzzy: false }), filter: (r) => keep(r) && !seen.has(r.id) && inOrder(r.id) })) {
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
