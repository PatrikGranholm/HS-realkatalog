import "./style.css";
import type MiniSearch from "minisearch";
import {
  type Catalog, type Leaf, type Script, type SearchDoc, type Series, type Span, type Volume,
  htrUrl, imageUrl, loadCatalog, loadLeaf, loadLeaves, loadSearchDocs, seriesOf, thumbUrl,
} from "./data";
import { type Hit, buildIndex, fold, matcher, queryTerms, search } from "./search";
import { type Counts, type Suggestion, type Without, initPanel, pillsFor, renderPills, suggest } from "./qualifiers";
import { LeafViewer } from "./viewer";

const SITE = "Handskriftssamlingens realkatalog";
const PAGE = 50;
const $ = <T extends HTMLElement>(sel: string) => document.querySelector<T>(sel)!;
const resultsEl = $<HTMLElement>("#results");
const facetsEl = $<HTMLElement>("#facets");
const leafEl = $<HTMLElement>("#leaf-view");
const mainEl = $<HTMLElement>("#main");
const qInput = $<HTMLInputElement>("#q");
const pillsEl = $<HTMLElement>("#pills");
const fuzzySwitch = $<HTMLButtonElement>("#fuzzy");

let catalog: Catalog = { series: [], volumes: [] };
let index: MiniSearch<SearchDoc> | null = null;
let docs: SearchDoc[] = [];
const docById = new Map<string, SearchDoc>();
let viewer: LeafViewer | null = null;
let showOutlines = false;
try {
  showOutlines = localStorage.getItem("outlines") === "1";
} catch {
  /* storage unavailable */
}

const SCRIPTS: Record<Script, string> = { hw: "Handskrivet", typed: "Maskinskrivet" };

// ---------- utilities ----------

const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

type Match = ((w: string) => boolean) | null;
type Range = [number, number]; // characters of a text

/** Escape text and wrap in <mark> the words that match and the ranges given. */
function highlight(text: string, match: Match, ranges: Range[] = []): string {
  const all = [...ranges];
  if (match) for (const m of text.matchAll(/[\p{L}\p{N}]+/gu)) if (match(m[0])) all.push([m.index, m.index + m[0].length]);
  all.sort((a, b) => a[0] - b[0]);
  let out = "";
  let done = 0;
  for (let i = 0; i < all.length; i++) {
    const from = all[i][0];
    let to = all[i][1];
    // a word found both ways, or within a name, is marked once
    while (i + 1 < all.length && all[i + 1][0] <= to) to = Math.max(to, all[++i][1]);
    out += `${esc(text.slice(done, from))}<mark>${esc(text.slice(from, to))}</mark>`;
    done = to;
  }
  return out + esc(text.slice(done));
}

const seriesById = (id: string) => catalog.series.find((s) => s.id === id);
const seriesBySignum = (signum: string) => catalog.series.find((s) => s.signum === signum);
const volumeById = (id: string | null) => (id ? catalog.volumes.find((v) => v.id === id) : undefined);
const plural = (n: number, one: string, many: string) => `${n.toLocaleString("sv")} ${n === 1 ? one : many}`;
const fuzzyOn = () => fuzzySwitch.getAttribute("aria-checked") === "true";

interface Route {
  q: string;
  exact: boolean; // no near spellings
  signum: string[]; // chosen Signum values: "k:F", "s:Fa", "v:Fa 3"
  person: string[]; // chosen persons: "Rudbeck, Olof"
  place: string[]; // chosen places: "Uppsala"
  century: string[]; // chosen centuries: "1600"
  from: number | null; // years the material is from
  to: number | null;
  link: string[]; // chosen Länkar values: "manuscripta", "ingen"
  script: Script | null;
  sort: Sort | null; // null: the default, relevance for a search, otherwise shelfmark
  page: number;
  leaf: string | null;
  volume?: string | null; // the volume a shared leaf is seen in (Fe 13 for Fe 12–13's leaf)
}

function parseHash(): Route {
  const p = new URLSearchParams(location.hash.slice(1));
  const script = p.get("skrift");
  return {
    q: p.get("q") ?? "",
    exact: p.get("exakt") === "1",
    signum: [
      ...(p.get("signum") ?? "").split(",").filter(Boolean),
      // the old address of a series, "serie=fa"
      ...[p.get("serie")].map((id) => id && seriesById(id)).filter((x): x is Series => Boolean(x)).map(seriesValue),
    ],
    // names have commas of their own ("Rudbeck, Olof"), so ";" between them
    person: (p.get("person") ?? "").split(";").filter(Boolean),
    place: (p.get("ort") ?? "").split(";").filter(Boolean),
    century: (p.get("sekel") ?? "").split(",").filter((v) => /^\d{3,4}$/.test(v)),
    from: Number(p.get("från")) || null,
    to: Number(p.get("till")) || null,
    link: (p.get("lank") ?? "").split(",").filter((v) => v in LINK_VALUES),
    script: script === "hw" || script === "typed" ? script : null,
    sort: SORTS.some(([v]) => v === p.get("sort")) ? (p.get("sort") as Sort) : null,
    page: Math.max(1, Number(p.get("sida")) || 1),
    leaf: p.get("blad"),
    volume: p.get("volym"),
  };
}

function hashFor(r: Partial<Route>): string {
  const p = new URLSearchParams();
  if (r.q) p.set("q", r.q);
  if (r.exact) p.set("exakt", "1");
  if (r.signum?.length) p.set("signum", r.signum.join(","));
  if (r.person?.length) p.set("person", r.person.join(";"));
  if (r.place?.length) p.set("ort", r.place.join(";"));
  if (r.century?.length) p.set("sekel", r.century.join(","));
  if (r.from) p.set("från", String(r.from));
  if (r.to) p.set("till", String(r.to));
  if (r.link?.length) p.set("lank", r.link.join(","));
  if (r.script) p.set("skrift", r.script);
  if (r.sort) p.set("sort", r.sort);
  if (r.page && r.page > 1) p.set("sida", String(r.page));
  if (r.leaf) p.set("blad", r.leaf);
  if (r.leaf && r.volume) p.set("volym", r.volume);
  const s = p.toString();
  return s ? `#${s}` : "#";
}

/** Is there a search or a filter other than Signum? */
const narrowed = (r: Route) =>
  Boolean(r.q.trim() || r.script || r.person.length || r.place.length || r.century.length || r.from || r.to || r.link.length);
/** The series browsed volume by volume: chosen alone, with no search or other filter. */
function browsedSeries(r: Route): Series | null {
  if (narrowed(r) || r.signum.length !== 1) return null;
  return catalog.series.find((s) => seriesValue(s) === r.signum[0]) ?? null;
}
const isSearch = (r: Route) => narrowed(r) || Boolean(r.signum.length && !browsedSeries(r));

// ---------- Signum, as in HS-nominalkatalog ----------

/** A series' Signum value: "s:Fa"; a series that is just its letter ("A")
 * is the letter's value, "k:A", and its volumes sit on the letter. */
const seriesValue = (s: Series) => (s.signum.length === 1 ? `k:${s.signum}` : `s:${s.signum}`);
const signumLabel = (v: string) => v.slice(2);
/** Each leaf's Signum values: its letter, its series, and the volumes it is
 * about (a leaf about Fe 12–13 is also among Fe 13's). */
const leafSignum = new Map<string, string[]>();
function indexSignum(): void {
  leafSignum.clear();
  const add = (id: string, vs: string[]) => leafSignum.set(id, [...new Set([...(leafSignum.get(id) ?? []), ...vs])]);
  for (const s of catalog.series) {
    const own = [`k:${s.signum[0].toUpperCase()}`, seriesValue(s)];
    for (const h of s.headers) add(h, own);
    for (const v of catalog.volumes) if (v.series === s.id) for (const l of v.leaves) add(l, [...own, `v:${v.signum}`]);
  }
  // the sites a leaf links to: its volume's descriptions (or a volume's it is shared with)
  leafLinks.clear();
  for (const v of catalog.volumes) if (v.manuscripta?.length) for (const l of v.leaves) leafLinks.set(l, ["manuscripta"]);
}
/** Values of the Länkar filter, as HS-nominalkatalog's: the sites a leaf links to, or none. */
const LINK_VALUES: Record<string, string> = { manuscripta: "manuscripta.se", ingen: "Inga länkar" };
const leafLinks = new Map<string, string[]>();
const linksOf = (id: string) => leafLinks.get(id) ?? ["ingen"];

type Keep = (x: { id: string; x?: string }) => boolean;
/** A leaf's searched fields, for phrases: shelfmark, title, author, text. */
const leafTexts = (id: string) => {
  const d = docById.get(id);
  return d ? [d.s, d.h, d.a, d.t] : [];
};

/** The leaves found for a query (or all leaves), kept by a filter: in rank
 * order, or catalogue order when there is no query. */
function find(r: Route, keep: Keep): Hit[] | null {
  if (!index) return null;
  if (r.q.trim()) return search(index, r.q, !r.exact, (h) => keep(h as { id: string; x?: string }), leafTexts);
  return docs.filter((d) => keep(d)).map((d) => ({ id: d.id, terms: [] }));
}

const bySignum = (r: Route): Keep => (x) => !r.signum.length || r.signum.some((v) => leafSignum.get(x.id)?.includes(v));
const byLink = (r: Route): Keep => (x) => !r.link.length || linksOf(x.id).some((v) => r.link.includes(v));
const byScript = (r: Route): Keep => (x) => !r.script || x.x === r.script;
// each leaf's persons and places, from the search documents
const leafPersons = new Map<string, string[]>();
const leafPlaces = new Map<string, string[]>();
const byPerson = (r: Route): Keep => (x) => !r.person.length || r.person.some((v) => leafPersons.get(x.id)?.includes(v));
const byPlace = (r: Route): Keep => (x) => !r.place.length || r.place.some((v) => leafPlaces.get(x.id)?.includes(v));
// each leaf's years (the material's, out of the text) and their centuries
const leafYears = new Map<string, [number, number][]>();
const centuriesOf = (id: string) => [
  ...new Set((leafYears.get(id) ?? []).flatMap(([a, b]) => Array.from({ length: Math.floor(b / 100) - Math.floor(a / 100) + 1 }, (_, i) => String((Math.floor(a / 100) + i) * 100)))),
];
const byCentury = (r: Route): Keep => (x) => !r.century.length || centuriesOf(x.id).some((c) => r.century.includes(c));
/** Does the leaf have material from the route's year range? */
const byYears = (r: Route): Keep => (x) => {
  if (!r.from && !r.to) return true;
  const from = r.from ?? 0, to = r.to ?? 9999;
  return (leafYears.get(x.id) ?? []).some(([a, b]) => a <= to && b >= from);
};
const yearLabel = (r: Route) =>
  r.from && r.to ? ` · ${r.from}–${r.to}` : r.from ? ` · från ${r.from}` : r.to ? ` · till och med ${r.to}` : "";
/** Where the leaf names the persons, places and years filtered by: ranges by line. */
function filterMarks(leaf: Leaf, r: Route): Map<number, Range[]> {
  const { persons, places, years } = leaf.marks;
  const inTime = (a: number, b: number) =>
    r.century.some((c) => a <= Number(c) + 99 && b >= Number(c)) ||
    (Boolean(r.from || r.to) && a <= (r.to ?? 9999) && b >= (r.from ?? 0));
  const spans: Span[] = [
    ...r.person.flatMap((v) => persons[v] ?? []),
    ...r.place.flatMap((v) => places[v] ?? []),
    ...years.flatMap(([a, b, at]) => (inTime(a, b) ? at : [])),
  ];
  const out = new Map<number, Range[]>();
  for (const [i, from, to] of spans) out.set(i, [...(out.get(i) ?? []), [from, to]]);
  return out;
}
/** The same names and years in a title or author, which are put together from the lines. */
function rangesIn(text: string, leaf: Leaf, marks: Map<number, Range[]>): Range[] {
  const written = new Set([...marks].flatMap(([i, rs]) => rs.map(([from, to]) => leaf.lines[i][4].slice(from, to))));
  return [...written].flatMap((w) => {
    const word = new RegExp(`(?<![\\p{L}\\p{N}])${w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}])`, "gu");
    return [...text.matchAll(word)].map((m): Range => [m.index, m.index + w.length]);
  });
}
type Filter = "signum" | "person" | "place" | "century" | "years" | "link" | "script";
const FILTERS: Record<Filter, (r: Route) => Keep> = {
  signum: bySignum, person: byPerson, place: byPlace, century: byCentury, years: byYears, link: byLink, script: byScript,
};
/** Keep a leaf that passes the filters, all or all but one. */
const passes = (r: Route, except?: Filter): Keep => {
  const keeps = (Object.keys(FILTERS) as Filter[]).filter((f) => f !== except).map((f) => FILTERS[f](r));
  return (x) => keeps.every((k) => k(x));
};

// ---------- sort order of the hits ----------

// as Libris's sort-select (lxlviewer, SearchResultSort.svelte), with Signum, the catalogue's own order
type Sort = "relevans" | "signum" | "az" | "za" | "nyast" | "aldst";
const SORTS: [Sort, string][] = [
  ["relevans", "Relevans"],
  ["signum", "Signum"],
  ["az", "A–Ö"],
  ["za", "Ö–A"],
  ["nyast", "Nyast (årtal)"],
  ["aldst", "Äldst (årtal)"],
];
/** The order in use: relevance only for a search with words. */
const sortOf = (r: Route): Sort => (r.sort === "relevans" && !r.q.trim() ? "signum" : r.sort ?? (r.q.trim() ? "relevans" : "signum"));
const catalogueOrder = new Map<string, number>(); // docs are in shelfmark order
const titleKey = (t: string | null | undefined) => (t ?? "").replace(/^[^\p{L}\p{N}]+/u, "");

/** What an item (a leaf, a volume) is sorted by. */
interface SortKeys<T> {
  pos: (x: T) => number; // its place in the catalogue
  title: (x: T) => string | null | undefined;
  span: (x: T) => [number, number] | null; // its first and last year
}
/** The first and last of some years. */
const spanOf = (ys: [number, number][]): [number, number] | null =>
  ys.length ? [Math.min(...ys.map((y) => y[0])), Math.max(...ys.map((y) => y[1]))] : null;
/** Items in an order other than relevance. */
function sortBy<T>(items: T[], sort: Exclude<Sort, "relevans">, k: SortKeys<T>): T[] {
  const first = (x: T) => k.span(x)?.[0];
  const last = (x: T) => k.span(x)?.[1];
  // those without a year come last, in shelfmark order
  const by = (key: (x: T) => number | undefined, dir: 1 | -1) => (a: T, b: T) => {
    const [x, y] = [key(a), key(b)];
    return x === undefined || y === undefined ? Number(x === undefined) - Number(y === undefined) || k.pos(a) - k.pos(b) : (x - y) * dir || k.pos(a) - k.pos(b);
  };
  // by title; after them titles starting with a digit, mostly the volume's
  // description read as a title ("1 portfölj, in 4:0."), and last those without one
  const group = (t: string) => (!t ? 2 : /^\p{N}/u.test(t) ? 1 : 0);
  const byTitle = (dir: 1 | -1) => (a: T, b: T) => {
    const [x, y] = [titleKey(k.title(a)), titleKey(k.title(b))];
    return group(x) - group(y) || x.localeCompare(y, "sv") * dir || k.pos(a) - k.pos(b);
  };
  const cmp: Record<Exclude<Sort, "relevans">, (a: T, b: T) => number> = {
    signum: (a, b) => k.pos(a) - k.pos(b),
    aldst: by(first, 1),
    nyast: by(last, -1),
    az: byTitle(1),
    za: byTitle(-1),
  };
  return [...items].sort(cmp[sort]);
}
function sortHits(hits: Hit[], r: Route): Hit[] {
  const sort = sortOf(r);
  if (sort === "relevans") return hits;
  return sortBy(hits, sort, {
    pos: (h) => catalogueOrder.get(h.id) ?? 0,
    title: (h) => docById.get(h.id)?.h,
    span: (h) => spanOf(leafYears.get(h.id) ?? []),
  });
}
/** A series' volumes in the route's order; a volume's years are those of its leaves. */
function sortVolumes(volumes: Volume[], leaves: Map<string, Leaf>, r: Route): Volume[] {
  const sort = sortOf(r);
  if (sort === "relevans" || sort === "signum") return volumes;
  const pos = new Map(volumes.map((v, i) => [v, i]));
  return sortBy(volumes, sort, {
    pos: (v) => pos.get(v)!,
    title: (v) => v.title,
    span: (v) => spanOf(v.leaves.flatMap((id) => leaves.get(id)?.years ?? [])),
  });
}
/** The sort menu beside the number of hits, as Libris's: a native select
 * looking like a button, its label shown when there is room. */
const SORT_ICON = `<svg class="size-3.5" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.5 2.5v11M1.5 11.5l2 2 2-2M7.5 4h7M7.5 7.5h5M7.5 11h3"/></svg>`;
const sortSelect = (r: Route) => `<div class="sort-select flex items-center gap-2">
    <label for="search-sort" class="sr-only text-xs text-subtle sm:not-sr-only">Sortering:</label>
    <div class="relative">
      <span class="pointer-events-none absolute inset-y-0 left-2 flex items-center text-subtle">${SORT_ICON}</span>
      <select id="search-sort" data-sort class="h-8 cursor-pointer appearance-none rounded border border-line-strong bg-page bg-none py-0 pr-7 pl-7 text-xs font-medium text-body transition-colors hover:bg-hover focus:border-accent focus:ring-accent">${SORTS.filter(
        ([v]) => v !== "relevans" || r.q.trim(),
      )
        .map(([v, label]) => `<option value="${v}"${sortOf(r) === v ? " selected" : ""}>${label}</option>`)
        .join("")}</select>
      <span class="pointer-events-none absolute inset-y-0 right-1.5 flex items-center text-subtle">${CHEVRON}</span>
    </div>
  </div>`;

/** Hits for the route: the leaves found, each with the words that matched, in the chosen order. */
const hitsFor = (r: Route) => {
  const hits = find(r, passes(r));
  return hits && sortHits(hits, r);
};

// ---------- the look: class lists shared by the views, as in HS-nominalkatalog ----------

const RESULTS = "max-w-5xl divide-y divide-line border-b border-line";
// 48px high, as the Filter row beside it, so their lines meet
// the same with a sort menu at its end
const STATUS_ROW = "flex min-h-12 flex-wrap items-center gap-x-4 gap-y-1 border-b border-line px-4 py-2 text-sm leading-5 lg:px-6";
const STATUS = "m-0 min-h-12 border-b border-line px-4 pt-3.5 pb-3.25 text-sm leading-5 lg:px-6";
const BADGE = "min-w-4.5 rounded-full bg-accent px-1.5 text-center text-2xs text-on-accent";
const EMPTY = "m-0 px-4 py-8 text-subtle lg:px-6";
const NOTE = "text-2xs text-subtle";
const BTN = "inline-flex min-h-8 items-center justify-center gap-1 rounded border border-line-strong bg-page px-2.5 py-1.5 text-xs font-medium text-body no-underline transition-colors hover:bg-hover hover:no-underline";
const BTN_OFF = "inline-flex min-h-8 items-center justify-center gap-1 rounded border border-line bg-paper px-2.5 py-1.5 text-xs font-medium text-subtle";
const PILL = "inline-flex items-center gap-1.5 rounded-full border border-line-strong px-3 py-1 text-xs font-medium text-body no-underline transition-colors hover:bg-hover hover:no-underline";
const H3 = "mt-8 mb-2 text-sm font-medium";
const NEW_TAB = `target="_blank" rel="noopener"`;
const EXT = `<svg class="size-3 text-subtle" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" aria-hidden="true"><path d="M7 1.5h3.5V5M10.5 1.5 5.5 6.5M9 7.5V10a.5.5 0 0 1-.5.5h-6.5a.5.5 0 0 1-.5-.5V3.5a.5.5 0 0 1 .5-.5H4.5"/></svg>`;
const CHEVRON = `<svg class="size-4 shrink-0 text-subtle transition-transform [[open]>summary>&]:rotate-180" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m4 6 4 4 4-4"/></svg>`;

const filterCount = (r: Route) =>
  r.signum.length + r.person.length + r.place.length + r.century.length + Number(Boolean(r.from || r.to)) + r.link.length + Number(Boolean(r.script));

/** Brings the filter column back on large screens, where folding it hides it:
 * a row of its own over the results. Shown only while the column is folded. */
const filtersButton = (r: Route) => {
  const n = filterCount(r);
  const label = `Visa filter${n ? ` (${n} valda)` : ""}`;
  return `<div class="hidden h-12 items-center border-b border-line px-3 lg:group-has-[details[data-id=panel]:not([open])]/layout:flex">
    <button type="button" data-show-filters aria-controls="facets" aria-label="${label}" title="${label}"
      class="relative flex size-8 items-center justify-center rounded border border-line-strong text-subtle transition-colors hover:bg-hover hover:text-body">
      <svg class="size-4" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="3" width="12" height="10" rx="1.5"/><path d="M6 3v10"/></svg>
      ${n ? `<span class="absolute -top-1.5 -right-1.5 ${BADGE} leading-4" aria-hidden="true">${n}</span>` : ""}
    </button>
  </div>`;
};

const thumbImg = (l: { id: string; series: string; width: number; height: number }) =>
  `<span class="w-28 flex-none self-start rounded-sm bg-paper p-1.5 max-lg:w-20 group-data-leaf/layout:w-20">
    <img class="h-auto w-full rounded-xs" loading="lazy" src="${thumbUrl(l)}" alt="" width="150" height="${Math.round((150 * l.height) / l.width)}" />
  </span>`;

const ROW = "group/result flex gap-4 px-4 py-4 text-body no-underline transition-colors hover:bg-aside hover:no-underline lg:px-6 aria-[current=true]:bg-hover aria-[current=true]:shadow-[inset_3px_0_0_var(--color-appbar-line)]";
const current = (on: unknown) => (on ? ` aria-current="true"` : "");

// ---------- filter panel ----------

// Which <details> in the facet panel are open, kept across re-renders.
const openFacets = new Set<string>(["panel", "signum", "tid", "lank", "skrift"]);
try {
  if (localStorage.getItem("facets-closed") === "1" || matchMedia("(width < 64rem)").matches) openFacets.delete("panel");
} catch {
  /* storage unavailable: defaults */
}
// Volume lists are long, so a closed one is left empty and built when opened;
// its search box only redraws the rows under it.
const lazyBodies = new Map<string, () => string>();
const volumeRows = new Map<string, (q: string) => string>();
const volumeQuery = new Map<string, string>();
const VOLUMES_SHOWN = 20;
const SEARCHABLE_SHOWN = 15;
// a letter's series are shown at first when it is the only letter
let lettersSeeded = false;

facetsEl.addEventListener(
  "toggle",
  (e) => {
    const d = e.target as HTMLDetailsElement;
    if (!d.dataset.id) return;
    if (d.open && d.dataset.lazy) {
      d.insertAdjacentHTML("beforeend", lazyBodies.get(d.dataset.id)?.() ?? "");
      delete d.dataset.lazy;
    }
    if (d.open) openFacets.add(d.dataset.id);
    else openFacets.delete(d.dataset.id);
    // folding hides the column on large screens: keep focus on the way back
    if (d.dataset.id === "panel" && !d.open && facetsEl.contains(document.activeElement) && matchMedia("(width >= 64rem)").matches)
      resultsEl.querySelector<HTMLElement>("[data-show-filters]")?.focus();
    try {
      localStorage.setItem("facets-closed", openFacets.has("panel") ? "0" : "1");
    } catch {
      /* ignore */
    }
  },
  true,
);

// a volume list's search box
facetsEl.addEventListener("input", (e) => {
  const el = e.target as HTMLInputElement;
  const d = el.closest<HTMLElement>("details");
  if (!el.dataset.for || !d) return;
  volumeQuery.set(el.dataset.for, el.value);
  const rows = d.querySelector("[data-rows]");
  if (rows) rows.innerHTML = volumeRows.get(el.dataset.for)?.(el.value) ?? "";
});

// the years in the Tid section, taken on Enter or when leaving the two fields
// (not when going from one to the other, which would redraw the panel)
const takeYears = () => {
  const val = (w: string) => Number(facetsEl.querySelector<HTMLInputElement>(`[data-year=${w}]`)?.value) || null;
  const r = parseHash();
  let [from, to] = [val("from"), val("to")];
  if (from && to && from > to) [from, to] = [to, from];
  if (from === r.from && to === r.to) return;
  history.pushState(null, "", hashFor({ ...r, from, to, leaf: null, page: 1 }));
  void route();
};
facetsEl.addEventListener("focusout", (e) => {
  if ((e.target as HTMLElement).dataset.year && !(e.relatedTarget as HTMLElement | null)?.dataset?.year) takeYears();
});
facetsEl.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && (e.target as HTMLElement).dataset.year) takeYears();
});

// the sort menu over the hits
resultsEl.addEventListener("change", (e) => {
  const el = e.target as HTMLSelectElement;
  if (!el.matches("select[data-sort]")) return;
  const r = parseHash();
  // the default order is left out of the address
  const sort = el.value === (r.q.trim() ? "relevans" : "signum") ? null : (el.value as Sort);
  history.pushState(null, "", hashFor({ ...r, sort, page: 1 }));
  void route();
});

// "Visa filter" over the results: unfold the column again and go to it
resultsEl.addEventListener("click", (e) => {
  if (!(e.target as HTMLElement).closest("[data-show-filters]")) return;
  const d = facetsEl.querySelector<HTMLDetailsElement>("details[data-id=panel]");
  if (!d) return;
  d.open = true;
  d.querySelector("summary")?.focus();
});

/** Leaves per value of each filter for the route, each count leaving out its
 * own filter, so a row tells how many choosing it gives. Before the search
 * data is loaded, Signum is counted over the catalogue's leaves, and the others
 * are not counted. */
type FacetCounts = Record<Exclude<Filter, "years">, Map<string, number> | null>;
function facetCounts(r: Route): FacetCounts {
  const tally = (f: Filter, values: (id: string) => (string | undefined)[]) => {
    const ids = find(r, passes(r, f))?.map((h) => h.id);
    if (!ids) return null;
    const m = new Map<string, number>();
    for (const id of ids) for (const v of values(id)) if (v) m.set(v, (m.get(v) ?? 0) + 1);
    return m;
  };
  const before = !index && !narrowed(r);
  return {
    signum: before ? new Map([...leafSignum.values()].flat().reduce((m, v) => m.set(v, (m.get(v) ?? 0) + 1), new Map<string, number>())) : tally("signum", (id) => leafSignum.get(id) ?? []),
    person: tally("person", (id) => leafPersons.get(id) ?? []),
    place: tally("place", (id) => leafPlaces.get(id) ?? []),
    century: tally("century", centuriesOf),
    link: tally("link", linksOf),
    script: tally("script", (id) => [docById.get(id)?.x]),
  };
}

const FACET_LIST = "px-2 pb-1";
const SUB_LIST = "pb-1 pl-6";
const FACET_NOTE = "m-0 px-4 py-2 text-xs text-subtle";
const SUB_NOTE = "m-0 py-1 pr-4 pl-12 text-2xs text-subtle";
const VOL_TOOLS = "mt-1 mr-3 mb-1.5 ml-10 flex flex-wrap items-center gap-2";
const FACET_FILTER = "form-input h-8 min-w-0 flex-[1_1_8em] rounded border-line-strong bg-page px-2 text-xs text-body focus:border-accent focus:ring-accent";
const CHEVRON_SIDE = `<svg class="size-3.5 shrink-0 transition-transform [[open]>summary>&]:rotate-90" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 4 4 4-4 4"/></svg>`;

// The order of each section's rows, chosen with its sort button as in
// HS-nominalkatalog (and Libris). Each starts in the order it always had; the
// Signum tree keeps its own, and the short Länkar and Skrift need none.
type FacetOrder = "most" | "least" | "az" | "za";
const FACET_ORDERS: [FacetOrder, string][] = [["most", "Flest träffar"], ["least", "Minst träffar"], ["az", "A–Ö"], ["za", "Ö–A"]];
const FACET_ORDER_DEFAULTS: Record<string, FacetOrder> = { person: "most", ort: "most", tid: "az" };
const facetOrder: Record<string, FacetOrder> = { ...FACET_ORDER_DEFAULTS };
try {
  const saved = JSON.parse(localStorage.getItem("facets-sort") ?? "{}") as Record<string, string>;
  for (const [id, o] of Object.entries(saved))
    if (id in FACET_ORDER_DEFAULTS && FACET_ORDERS.some(([x]) => x === o)) facetOrder[id] = o as FacetOrder;
} catch {
  /* storage unavailable or spoiled: defaults */
}
let redrawFacets = () => {};

const sortMenus = () => facetsEl.querySelectorAll<HTMLElement>("[data-sort-menu]:not([hidden])");
function closeSortMenus(): void {
  for (const m of sortMenus()) {
    m.hidden = true;
    m.previousElementSibling?.setAttribute("aria-expanded", "false");
  }
}
// the sort button and its menu sit in a section's summary: keep clicks on
// them from folding the section
facetsEl.addEventListener("click", (e) => {
  const t = e.target as HTMLElement;
  if (!t.closest("[data-sort-wrap]")) return;
  e.preventDefault();
  const toggle = t.closest<HTMLElement>("[data-sort-toggle]");
  if (toggle) {
    const menu = toggle.nextElementSibling as HTMLElement;
    const opening = menu.hidden;
    closeSortMenus();
    if (opening) {
      menu.hidden = false;
      toggle.setAttribute("aria-expanded", "true");
      menu.querySelector<HTMLElement>("[aria-checked=true]")?.focus();
    }
    return;
  }
  const item = t.closest<HTMLElement>("[data-facet-order]");
  if (!item) return;
  const [id, order] = item.dataset.facetOrder!.split(":") as [string, FacetOrder];
  facetOrder[id] = order;
  try {
    localStorage.setItem("facets-sort", JSON.stringify(facetOrder));
  } catch {
    /* ignore */
  }
  redrawFacets();
  facetsEl.querySelector<HTMLElement>(`[data-sort-toggle="${id}"]`)?.focus();
});
// the menu's keys: arrows move, Esc closes back to the button, Tab leaves
facetsEl.addEventListener("keydown", (e) => {
  const menu = (e.target as HTMLElement).closest<HTMLElement>("[data-sort-menu]");
  if (!menu) return;
  const items = [...menu.querySelectorAll<HTMLElement>("[data-facet-order]")];
  const i = items.indexOf(e.target as HTMLElement);
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    e.preventDefault();
    items[(i + (e.key === "ArrowDown" ? 1 : items.length - 1)) % items.length].focus();
  } else if (e.key === "Home" || e.key === "End") {
    e.preventDefault();
    items[e.key === "Home" ? 0 : items.length - 1].focus();
  } else if (e.key === "Escape") {
    e.preventDefault();
    e.stopPropagation(); // not the leaf's "close"
    closeSortMenus();
    (menu.previousElementSibling as HTMLElement).focus();
  } else if (e.key === "Tab") closeSortMenus();
});
document.addEventListener("click", (e) => {
  if (!(e.target as HTMLElement).closest("[data-sort-wrap]")) closeSortMenus();
});

function renderFacets(r: Route): void {
  redrawFacets = () => renderFacets(r);
  // the whole panel, one facet in it, or a folded list under a row
  const look = {
    panel: [
      "group/panel",
      "flex h-12 cursor-pointer items-center gap-2 px-3 group-open/panel:border-b group-open/panel:border-line",
      (t: string) => `<span class="inline-flex items-center gap-1.5 rounded border border-chip-line bg-chip px-2 py-1 text-xs font-medium">
              <svg class="size-3.5" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" aria-hidden="true"><path d="M2 4.5h7M12 4.5h2M2 11.5h2M7 11.5h7"/><circle cx="10.5" cy="4.5" r="1.5"/><circle cx="5.5" cy="11.5" r="1.5"/></svg>${t}</span>
            <span class="ml-auto hidden size-8 items-center justify-center rounded border border-line-strong text-subtle transition-colors hover:bg-hover hover:text-body lg:flex" title="Dölj filter">
              <svg class="size-4" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M13.5 3v10M10 8H2.5M5.5 5l-3 3 3 3"/></svg>
              <span class="sr-only">Dölj filter</span>
            </span>`,
    ],
    facet: [
      "border-b border-line py-1 last:border-b-0",
      "flex min-h-10 cursor-pointer items-center gap-1 px-4 py-1.5 text-sm font-medium",
      (t: string, id: string) => `<span class="flex-1">${t}</span>${id in FACET_ORDER_DEFAULTS ? sortControl(id, t) : ""}${CHEVRON}`,
    ],
    sub: ["", "ml-8 flex cursor-pointer items-center gap-1 py-0.5 text-2xs text-subtle hover:text-body", (t: string) => `${CHEVRON_SIDE}${t}`],
  } as const;
  const details = (id: string, summary: string, body: string, kind: keyof typeof look, lazy = false) =>
    `<details class="${look[kind][0]}" data-id="${id}"${openFacets.has(id) ? " open" : ""}${lazy ? ` data-lazy="1"` : ""}><summary class="${look[kind][1]}">${look[kind][2](summary, id)}</summary>${body}</details>`;
  const row = (href: string, on: boolean, label: string, n: number | undefined, sub = "") =>
    `<li><a class="group/row flex items-start gap-2.5 rounded px-2 py-1 text-sm text-body no-underline transition-colors hover:bg-hover hover:no-underline" href="${href}" aria-pressed="${on}"><span class="mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-sm border border-line-strong bg-page text-transparent group-aria-pressed/row:border-accent group-aria-pressed/row:bg-accent group-aria-pressed/row:text-on-accent" aria-hidden="true"><svg class="size-3" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m2.5 6.5 2.5 2.5 4.5-6"/></svg></span><span class="min-w-0 group-aria-pressed/row:font-medium">${label}${n !== undefined ? `<span class="ml-1.5 text-2xs text-subtle tabular-nums">${n.toLocaleString("sv")}</span>` : ""}${sub ? `<span class="block text-2xs text-subtle">${sub}</span>` : ""}</span></a></li>`;
  // a section's sort button and its menu of orders
  const sortControl = (id: string, name: string) => `<span class="relative flex" data-sort-wrap>
      <button type="button" data-sort-toggle="${id}" aria-haspopup="menu" aria-expanded="false" aria-label="Sortera ${name}" title="Sortera"
        class="flex size-7 items-center justify-center rounded text-subtle transition-colors hover:bg-hover hover:text-body aria-expanded:bg-hover aria-expanded:text-body">
        <svg class="size-4" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 2.5v11M1.5 11 4 13.5 6.5 11M8.5 3.5h6M8.5 7h4.5M8.5 10.5h3"/></svg>
      </button>
      <span role="menu" hidden data-sort-menu aria-label="Sortera ${name}"
        class="absolute top-full right-0 z-20 mt-1 flex w-36 flex-col rounded-md border border-line bg-page py-1 font-normal shadow-lg">
        ${FACET_ORDERS.map(([o, label]) => `<button type="button" role="menuitemradio" data-facet-order="${id}:${o}" aria-checked="${facetOrder[id] === o}" tabindex="-1"
          class="mx-1 rounded px-2.5 py-1.5 text-left text-sm text-body hover:bg-hover focus-visible:bg-hover focus-visible:outline-none aria-checked:bg-chip aria-checked:font-medium">${label}</button>`).join("")}
      </span>
    </span>`;
  // rows in the section's chosen order; ties, and A–Ö, by the shown name
  const sorted = (id: string, entries: [string, number][]) => {
    const az = (a: [string, number], b: [string, number]) => a[0].localeCompare(b[0], "sv", { numeric: true, sensitivity: "base" });
    const o = facetOrder[id];
    return [...entries].sort(
      o === "most" ? (a, b) => b[1] - a[1] || az(a, b) : o === "least" ? (a, b) => a[1] - b[1] || az(a, b) : o === "az" ? az : (a, b) => az(b, a),
    );
  };
  const counts = facetCounts(r);
  const to = (patch: Partial<Route>) => hashFor({ ...r, leaf: null, page: 1, ...patch });
  const chosen = (v: string) => r.signum.includes(v);
  const signumRow = (v: string, label: string, n: number, sub = "") =>
    row(to({ signum: chosen(v) ? r.signum.filter((x) => x !== v) : [...r.signum, v] }), chosen(v), label, n, sub);

  // Signum: the letters, each with its series and their volumes, in catalogue order
  lazyBodies.clear();
  volumeRows.clear();
  const sig = counts.signum;
  const volumes = (s: Series) => {
    const entries = catalog.volumes
      .filter((v) => v.series === s.id)
      .map((v): [string, number] => [`v:${v.signum}`, sig?.get(`v:${v.signum}`) ?? 0])
      .filter(([v, n]) => n || chosen(v));
    if (!entries.length) return "";
    const id = `v${s.signum}`;
    if (entries.some(([v]) => chosen(v))) openFacets.add(id); // so the choice shows
    // the volume's number, whole and from each part: "12–13" is found by "12" and "13"
    const parts = (v: string) => {
      const rest = v.slice(s.signum.length + 3).toLowerCase();
      return [rest.replace(/[\s.]/g, ""), ...rest.split(/[\s.–-]+/)];
    };
    volumeRows.set(id, (q) => {
      const query = q.replace(/[\s.]/g, "").toLowerCase();
      const found = query ? entries.filter(([v]) => parts(v).some((p) => p.startsWith(query))) : entries;
      if (!found.length) return `<p class="${SUB_NOTE}">Ingen volym ${esc(s.signum)} ${esc(q)}</p>`;
      const shown = found.slice(0, VOLUMES_SHOWN);
      shown.push(...found.slice(VOLUMES_SHOWN).filter(([v]) => chosen(v)));
      const more = found.length - shown.length;
      return `<ul class="${SUB_LIST}">${shown.map(([v, n]) => signumRow(v, esc(signumLabel(v)), n)).join("")}</ul>` +
        (more ? `<p class="${SUB_NOTE}">${more.toLocaleString("sv")} till – sök på nummer</p>` : "");
    });
    lazyBodies.set(id, () => {
      const q = volumeQuery.get(id) ?? "";
      const search = entries.length > VOLUMES_SHOWN
        ? `<div class="${VOL_TOOLS}"><input type="search" class="${FACET_FILTER}" data-for="${id}" value="${esc(q)}" placeholder="Volym, t.ex. 12" aria-label="Sök volym i ${esc(s.signum)}"></div>`
        : "";
      return `${search}<div data-rows>${volumeRows.get(id)!(q)}</div>`;
    });
    const open = openFacets.has(id);
    return details(id, plural(entries.length, "volym", "volymer"), open ? lazyBodies.get(id)!() : "", "sub", !open);
  };
  const withVolumes = (row: string, s: Series | undefined, more = "") => row.replace(/<\/li>$/, () => `${s ? volumes(s) : ""}${more}</li>`);
  const letters = [...new Set(catalog.series.map((s) => s.signum[0].toUpperCase()))].filter((l) => sig?.get(`k:${l}`) || chosen(`k:${l}`));
  if (!lettersSeeded && sig) {
    lettersSeeded = true;
    if (letters.length === 1) openFacets.add(`k${letters[0]}`);
  }
  const letterRows = letters
    .map((letter) => {
      const own = catalog.series.filter((s) => s.signum[0].toUpperCase() === letter);
      const series = own.filter((s) => s.signum.length > 1 && (sig?.get(seriesValue(s)) || chosen(seriesValue(s))));
      if (series.some((s) => chosen(seriesValue(s)) || catalog.volumes.some((v) => v.series === s.id && chosen(`v:${v.signum}`)))) openFacets.add(`k${letter}`);
      const seriesRows = series
        .map((s) => withVolumes(signumRow(seriesValue(s), `${esc(s.signum)} <span class="text-subtle">${esc(s.range)}</span>`, sig?.get(seriesValue(s)) ?? 0, s.title ? esc(s.title) : ""), s))
        .join("");
      const sub = series.length ? details(`k${letter}`, plural(series.length, "serie", "serier"), `<ul class="${SUB_LIST}">${seriesRows}</ul>`, "sub") : "";
      const collection = own.find((s) => s.collectionTitle)?.collectionTitle;
      // volumes of the series that is just the letter ("A 14") sit on the letter
      return withVolumes(signumRow(`k:${letter}`, `<b>${esc(letter)}</b>`, sig?.get(`k:${letter}`) ?? 0, collection ? esc(collection) : ""), seriesBySignum(letter), sub);
    })
    .join("");

  const scriptRows = (Object.keys(SCRIPTS) as Script[])
    .filter((x) => r.script === x || !counts.script || counts.script.get(x))
    .map((x) => row(to({ script: r.script === x ? null : x }), r.script === x, SCRIPTS[x], counts.script ? counts.script.get(x) ?? 0 : undefined))
    .join("");
  // persons and places: the most frequent, and the rest by searching; built when opened
  const searchable = (key: "person" | "place", id: string, label: string, placeholder: string, none: string, more: string) => {
    const m = counts[key];
    if (!m) return "";
    const entries = sorted(id, [...m].concat(r[key].filter((v) => !m.has(v)).map((v): [string, number] => [v, 0])));
    if (!entries.length) return "";
    const toggle = (v: string) => to({ [key]: r[key].includes(v) ? r[key].filter((x) => x !== v) : [...r[key], v] });
    const list = (rows: [string, number][]) =>
      `<ul class="${FACET_LIST}">${rows.map(([v, n]) => row(toggle(v), r[key].includes(v), esc(v), n)).join("")}</ul>`;
    volumeRows.set(id, (q) => {
      const terms = fold(q).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
      const found = terms.length
        ? entries.filter(([v]) => {
            const words = fold(v).split(/[^\p{L}\p{N}]+/u);
            return terms.every((t) => words.some((w) => w.startsWith(t)));
          })
        : entries;
      if (!found.length) return `<p class="${FACET_NOTE}">${none} ${esc(q)}</p>`;
      const shown = found.slice(0, SEARCHABLE_SHOWN);
      shown.push(...found.slice(SEARCHABLE_SHOWN).filter(([v]) => r[key].includes(v)));
      const rest = found.length - shown.length;
      return list(shown) + (rest ? `<p class="${FACET_NOTE}">${rest.toLocaleString("sv")} till – ${more}</p>` : "");
    });
    lazyBodies.set(id, () => {
      const q = volumeQuery.get(id) ?? "";
      const search = entries.length > SEARCHABLE_SHOWN
        ? `<div class="${VOL_TOOLS} ml-4"><input type="search" class="${FACET_FILTER}" data-for="${id}" value="${esc(q)}" placeholder="${placeholder}" aria-label="Sök ${label.toLowerCase()}"></div>`
        : "";
      return `${search}<div data-rows>${volumeRows.get(id)!(q)}</div>`;
    });
    if (r[key].length) openFacets.add(id); // so the choice shows
    const open = openFacets.has(id);
    return details(id, label, open ? lazyBodies.get(id)!() : "", "facet", !open);
  };

  // time: a range of years, typed (taken on Enter or when leaving the field), and the centuries
  const yearInput = (which: "from" | "to", v: number | null, label: string) =>
    `<input type="number" inputmode="numeric" min="100" max="2029" data-year="${which}" value="${v ?? ""}" placeholder="${label}" aria-label="År ${label}"
       class="form-input h-8 w-20 rounded border-line-strong bg-page px-2 text-xs text-body focus:border-accent focus:ring-accent">`;
  const years = `<div class="flex items-center gap-2 px-4 pt-1 pb-2" role="group" aria-label="Årtal">
      ${yearInput("from", r.from, "från")}<span class="text-subtle" aria-hidden="true">–</span>${yearInput("to", r.to, "till")}
    </div>`;
  const centuryRows = counts.century
    ? sorted("tid", [...new Set([...counts.century.keys(), ...r.century])].map((c): [string, number] => [c, counts.century!.get(c) ?? 0]))
        .map(([c]) => row(to({ century: r.century.includes(c) ? r.century.filter((x) => x !== c) : [...r.century, c] }), r.century.includes(c), `${c}-talet`, counts.century!.get(c) ?? 0))
        .join("")
    : "";
  if (r.century.length || r.from || r.to) openFacets.add("tid"); // so the choice shows
  const time = details("tid", "Tid", years + (centuryRows ? `<ul class="${FACET_LIST}">${centuryRows}</ul>` : "") +
    `<p class="${FACET_NOTE}">Årtal funna automatiskt i texten, utom de om volymens senare historia (inköp, gåvor, flyttningar).</p>`, "facet");

  // links: the sites in a fixed order, then leaves without links
  const linkRows = counts.link
    ? Object.keys(LINK_VALUES)
        .filter((v) => counts.link!.has(v) || r.link.includes(v))
        .map((v) => row(to({ link: r.link.includes(v) ? r.link.filter((x) => x !== v) : [...r.link, v] }), r.link.includes(v), LINK_VALUES[v], counts.link!.get(v) ?? 0))
        .join("")
    : "";

  const n = filterCount(r);
  const clear = n ? `<a class="block px-4 pt-3 pb-1 text-sm" href="${to({ signum: [], person: [], place: [], century: [], from: null, to: null, link: [], script: null })}">Rensa filter</a>` : "";
  facetsEl.innerHTML = details(
    "panel",
    `Filter${n ? ` <span class="${BADGE}">${n}</span>` : ""}`,
    clear +
      details("signum", "Signum", !sig ? `<p class="${FACET_NOTE}">Laddar…</p>` : letterRows ? `<ul class="${FACET_LIST}">${letterRows}</ul>` : `<p class="${FACET_NOTE}">Inga signum</p>`, "facet") +
      searchable("person", "person", "Person", "Namn, t.ex. Rudbeck", "Ingen person", "sök på namn") +
      searchable("place", "ort", "Ort", "T.ex. Uppsala", "Ingen ort", "sök på ort") +
      (index ? time : "") +
      (linkRows ? details("lank", "Länkar", `<ul class="${FACET_LIST}">${linkRows}</ul>`, "facet") : "") +
      // no section when no leaf of the chosen signum has a script
      (scriptRows ? details("skrift", "Skrift", `<ul class="${FACET_LIST}">${scriptRows}</ul>`, "facet") : ""),
    "panel",
  );
}

// ---------- list views ----------

function renderHome(r: Route): void {
  const leaves = catalog.series.reduce((n, s) => n + s.leaves, 0);
  resultsEl.innerHTML = `
    ${filtersButton(r)}
    <div class="px-4 py-6 lg:px-8 lg:py-8">
      <div class="max-w-2xl">
        <h1 class="mt-2 mb-4 font-serif text-3xl font-medium tracking-tight text-balance">Sök i handskriftssamlingens realkatalog</h1>
        <p class="my-3 leading-relaxed">Realkatalogen är en lösbladskatalog över handskrifterna, ordnad efter signum. Varje blad beskriver en volym:
        de äldsta bladen är handskrivna, de senare maskinskrivna. Här finns hittills
        ${plural(leaves, "fotograferat blad", "fotograferade blad")} i ${plural(catalog.series.length, "serie", "serier")}. Bilderna är fotograferade med mobiltelefon och är inte
        KB:s officiella digitalisering av katalogen.</p>
        <p class="my-3 leading-relaxed">Texten är tolkad automatiskt (HTR) med <a href="https://github.com/AI-Riksarkivet/htrflow" ${NEW_TAB}>htrflow</a> och
        Riksarkivets modeller och innehåller många fel, särskilt i signum och namn. Sökningen hittar därför
        som standard även liknande stavningar – kontrollera alltid mot bilden.</p>
      </div>
      <h2 class="mt-10 mb-4 font-serif text-xl font-medium">Bläddra serie för serie</h2>
      <ol class="grid grid-cols-[repeat(auto-fill,minmax(260px,1fr))] gap-3">
        ${catalog.series.map(seriesTile).join("")}
      </ol>
      <p class="mt-10 mb-0 text-xs text-subtle">Version ${esc(import.meta.env.VITE_APP_VERSION)} ·
        <a href="andringar.html">Vad är nytt?</a></p>
    </div>`;
}

function seriesTile(s: Series): string {
  return `<li><a href="${hashFor({ signum: [seriesValue(s)] })}" class="flex h-full rounded-md border border-line bg-page px-3.5 py-3 text-body no-underline transition-colors hover:border-appbar-line hover:bg-hover hover:no-underline">
    <span class="flex min-w-0 flex-col gap-0.5">
      <span class="font-serif text-2xl leading-none font-medium text-brand">${esc(s.signum)} <span class="text-base text-subtle">${esc(s.range)}</span></span>
      ${s.title ? `<span class="mt-1 text-sm font-medium">${esc(s.title)}</span>` : ""}
      ${s.collectionTitle ? `<span class="text-2xs text-subtle">${esc(s.collectionTitle)}</span>` : ""}
      <span class="mt-auto pt-1 text-2xs text-brand">${plural(s.volumes, "volym", "volymer")} · ${plural(s.leaves, "blad", "blad")}</span>
    </span>
  </a></li>`;
}

/** " · Berch": a leaf of another kind kept with the volume's, after where it is. */
const labelText = (leaf: Leaf) => (leaf.label ? ` · ${esc(leaf.label)}` : "");

const scriptTag = (s: Script | null) =>
  s ? `<span class="inline-block rounded-full border border-current px-1.5 text-2xs leading-4 ${s === "hw" ? "text-hw" : "text-typed"}">${SCRIPTS[s]}</span>` : "";

function volumeItem(v: Volume, leaves: Map<string, Leaf>, r: Route): string {
  const first = leaves.get(v.leaves[0]);
  const scripts = [...new Set(v.leaves.map((id) => leaves.get(id)?.script).filter(Boolean))] as Script[];
  return `<li><a class="${ROW}" href="${hashFor({ ...r, leaf: v.leaves[0], volume: v.shared?.includes(v.leaves[0]) ? v.id : null })}" data-leaves="${v.leaves.join(" ")}"${current(r.leaf && v.leaves.includes(r.leaf))}>
    ${first ? thumbImg(first) : ""}
    <span class="flex min-w-0 flex-col gap-1">
      <span class="text-2xs text-subtle">${esc(v.signum)} · ${plural(v.leaves.length, "blad", "blad")}</span>
      <span class="leading-snug font-medium group-hover/result:underline">${esc(v.title ?? v.signum)}</span>
      ${v.author ? `<span class="text-xs font-medium">${esc(v.author)}</span>` : ""}
      ${scripts.length ? `<span class="flex gap-1.5">${scripts.map(scriptTag).join("")}</span>` : ""}
    </span></a></li>`;
}

function headerItem(s: Series, leaf: Leaf | undefined, r: Route): string {
  if (!leaf) return "";
  return `<li><a class="${ROW} bg-aside" href="${hashFor({ ...r, leaf: leaf.id })}" data-leaves="${s.headers.join(" ")}"${current(r.leaf && s.headers.includes(r.leaf))}>
    ${thumbImg(leaf)}
    <span class="flex min-w-0 flex-col gap-1">
      <span class="text-2xs text-subtle">${esc(s.signum)} ${esc(s.range)} · seriens titelblad${s.headers.length > 1 ? ` · ${s.headers.length} blad` : ""}</span>
      <span class="leading-snug font-medium group-hover/result:underline">${esc(s.title ?? `${s.signum} ${s.range}`)}</span>
      ${s.description ? `<span class="line-clamp-2 text-sm text-subtle group-data-leaf/layout:hidden">${esc(s.description)}</span>` : ""}
    </span></a></li>`;
}

/** Two lines of a leaf with a hit, for the result snippet; not those already
 * shown as the title or the shelfmark line. With both a search and filters,
 * one line for each when there are. */
function snippet(leaf: Leaf, match: Match, marks: Map<number, Range[]>): string {
  const shown = fold(`${leaf.author ?? ""} ${leaf.title ?? ""}`);
  const lines = leaf.lines
    .map((l, i) => ({ i, text: l[4].replace(/(?:¬|(?<=\p{L})-)$/u, "") }))
    .filter(({ i, text }) => i !== leaf.headingLine && !shown.includes(fold(text)));
  const found = match ? lines.filter(({ text }) => text.split(/[^\p{L}\p{N}]+/u).some((w) => w && match(w))) : [];
  const marked = lines.filter(({ i }) => marks.has(i));
  return [...new Set([...found.slice(0, 1), ...marked.slice(0, 1), ...found, ...marked])]
    .slice(0, 2)
    .sort((a, b) => a.i - b.i)
    .map(({ i, text }) => highlight(text, match, marks.get(i)))
    .join(" … ");
}

function leafItem(leaf: Leaf, hit: Hit, r: Route): string {
  const match = r.q.trim() ? matcher(hit.terms, queryTerms(r.q)) : null;
  const marks = filterMarks(leaf, r);
  const v = volumeById(leaf.volume);
  const s = seriesById(leaf.series);
  const n = leaf.leafCount > 1 ? ` · blad ${leaf.pos} av ${leaf.leafCount}` : "";
  const where = (v ? `${esc(v.signum)}${n}` : `${esc(leaf.signum)} ${esc(s?.range ?? "")} · titelblad${n}`) + labelText(leaf);
  const snip = snippet(leaf, match, marks);
  const title = leaf.title ?? (v ? v.signum : s?.title) ?? leaf.signum;
  return `<li><a class="${ROW}" href="${hashFor({ ...r, leaf: leaf.id })}" data-leaves="${leaf.id}"${current(r.leaf === leaf.id)}>
    ${thumbImg(leaf)}
    <span class="flex min-w-0 flex-col gap-1">
      <span class="text-2xs text-subtle">${where}</span>
      <span class="leading-snug font-medium group-hover/result:underline">${highlight(title, match, rangesIn(title, leaf, marks))}</span>
      ${leaf.author ? `<span class="text-xs font-medium">${highlight(leaf.author, match, rangesIn(leaf.author, leaf, marks))}</span>` : ""}
      ${snip ? `<span class="line-clamp-2 text-sm text-subtle group-data-leaf/layout:hidden">${snip}</span>` : ""}
      ${leaf.script ? `<span class="flex">${scriptTag(leaf.script)}</span>` : ""}
    </span></a></li>`;
}

function pager(r: Route, total: number): string {
  const pages = Math.ceil(total / PAGE);
  if (pages <= 1) return "";
  const link = (p: number, label: string) =>
    p < 1 || p > pages || p === r.page ? `<span class="${BTN_OFF}">${label}</span>` : `<a class="${BTN}" href="${hashFor({ ...r, leaf: null, page: p })}">${label}</a>`;
  return `<nav class="my-6 flex max-w-5xl items-center justify-center gap-3 text-xs" aria-label="Sidor">${link(r.page - 1, "← Föregående")}<span class="text-subtle">Sida ${r.page} av ${pages}</span>${link(r.page + 1, "Nästa →")}</nav>`;
}

async function leavesFor(ids: string[]): Promise<Map<string, Leaf>> {
  const out = new Map<string, Leaf>();
  for (const s of new Set(ids.map(seriesOf))) for (const l of await loadLeaves(s)) out.set(l.id, l);
  return out;
}

let renderedList = "";

async function renderList(r: Route): Promise<void> {
  const key = JSON.stringify([r.q, r.exact, r.signum, r.person, r.place, r.century, r.from, r.to, r.link, r.script, r.sort, r.page, isSearch(r) ? index !== null : 0]);
  if (key === renderedList) {
    // same list: only move the mark of the current leaf
    for (const a of resultsEl.querySelectorAll<HTMLAnchorElement>("a[data-leaves]")) {
      if (r.leaf && a.dataset.leaves?.split(" ").includes(r.leaf)) a.setAttribute("aria-current", "true");
      else a.removeAttribute("aria-current");
    }
    return;
  }
  renderedList = key;
  renderFacets(r);

  if (isSearch(r)) {
    const hits = hitsFor(r);
    if (!hits) {
      resultsEl.innerHTML = `${filtersButton(r)}<p class="${STATUS}">Laddar sökindex…</p>`;
      renderedList = "";
      return;
    }
    const slice = hits.slice((r.page - 1) * PAGE, r.page * PAGE);
    const leaves = await leavesFor(slice.map((h) => h.id));
    if (renderedList !== key) return;
    const what = r.q.trim() ? `${plural(hits.length, "träff", "träffar")} för <strong>${esc(r.q)}</strong>` : plural(hits.length, "blad", "blad");
    resultsEl.innerHTML = `
      ${filtersButton(r)}
      <div class="${STATUS_ROW}"><p class="m-0 flex-1">${what}${r.script ? ` · ${SCRIPTS[r.script].toLowerCase()}` : ""}${r.signum.length ? ` i ${r.signum.map((v) => esc(signumLabel(v))).join(", ")}` : ""}${
        r.person.length ? ` · ${r.person.map(esc).join(" eller ")}` : ""}${r.place.length ? ` · ${r.place.map(esc).join(" eller ")}` : ""}${
        r.century.length ? ` · ${r.century.map((c) => `${c}-talet`).join(" eller ")}` : ""}${yearLabel(r)}${
        r.link.length ? ` · ${r.link.map((v) => LINK_VALUES[v].toLowerCase()).join(" eller ")}` : ""}</p>${hits.length > 1 ? sortSelect(r) : ""}</div>
      ${
        hits.length
          ? `<ol class="${RESULTS}">${slice.map((h) => leaves.get(h.id) && leafItem(leaves.get(h.id)!, h, r)).filter(Boolean).join("")}</ol>`
          : `<p class="${EMPTY}">Inga träffar. Prova en kortare sökning${r.exact ? " eller tillåt liknande stavningar" : ""} – HTR-texten kan avvika mycket från bladet.</p>`
      }
      ${pager(r, hits.length)}`;
  } else if (browsedSeries(r)) {
    const s = browsedSeries(r)!;
    const leaves = new Map((await loadLeaves(s.id)).map((l) => [l.id, l]));
    if (renderedList !== key) return;
    const volumes = catalog.volumes.filter((v) => v.series === s.id);
    resultsEl.innerHTML = `
      ${filtersButton(r)}
      <div class="${STATUS_ROW}"><p class="m-0 flex-1"><a href="#">Alla serier</a> › <strong>${esc(s.signum)} ${esc(s.range)}</strong>${s.title ? ` · ${esc(s.title)}` : ""} · ${plural(volumes.length, "volym", "volymer")}</p>${volumes.length > 1 ? sortSelect(r) : ""}</div>
      <ol class="${RESULTS}">
        ${headerItem(s, s.headers.length ? leaves.get(s.headers[0]) : undefined, r)}
        ${sortVolumes(volumes, leaves, r).map((v) => volumeItem(v, leaves, r)).join("")}
      </ol>`;
  } else {
    renderHome(r);
  }
}

// ---------- leaf view ----------

/** Which words to mark: "line:word" indices of words matching the search or the filters. */
function wordHits(leaf: Leaf, match: Match, marks: Map<number, Range[]>): Set<string> {
  const out = new Set<string>();
  leaf.lines.forEach((l, i) => {
    let from = 0;
    l[4].split(" ").forEach((w, j) => {
      const to = from + w.length;
      if (
        (match && w.split(/[^\p{L}\p{N}]+/u).some((p) => p && match(p))) ||
        marks.get(i)?.some(([a, b]) => a < to && b > from)
      )
        out.add(`${i}:${j}`);
      from = to + 1;
    });
  });
  return out;
}

async function renderLeaf(r: Route): Promise<void> {
  if (!r.leaf) {
    leafEl.hidden = true;
    delete mainEl.dataset.leaf;
    viewer?.destroy();
    viewer = null;
    return;
  }
  const found = await loadLeaf(r.leaf);
  if (parseHash().leaf !== r.leaf) return;
  leafEl.hidden = false;
  mainEl.dataset.leaf = "";
  if (!found) {
    leafEl.innerHTML = `<p class="${EMPTY}">Bladet ${esc(r.leaf)} finns inte.</p>`;
    return;
  }
  const { leaf, leaves } = found;
  const series = seriesById(leaf.series);
  // a leaf shared by volumes is seen in the one it was opened from
  const context = volumeById(r.volume ?? null);
  const volume = context?.leaves.includes(leaf.id) ? context : volumeById(leaf.volume);
  const own = volumeById(leaf.volume);

  // search hits on this leaf: the terms MiniSearch matched, and the query's own
  let match: Match = null;
  if (r.q.trim()) {
    const hit = index ? search(index, r.q, !r.exact, (h) => h.id === leaf.id, leafTexts)[0] : undefined;
    match = matcher(hit?.terms ?? [], queryTerms(r.q));
  }
  const marks = filterMarks(leaf, r);

  // previous and next leaf in the series, in shelfmark order
  const i = leaves.indexOf(leaf);
  const nav = (l: Leaf | undefined, label: string, rel: string) =>
    l ? `<a class="${BTN}" rel="${rel}" href="${hashFor({ ...r, leaf: l.id, volume: null })}">${label}</a>` : `<span class="${BTN_OFF}">${label}</span>`;
  // the volume's leaves, or the series' heading leaves, as tabs
  const group = volume ? volume.leaves : series?.headers ?? [];
  const tabs =
    group.length > 1
      ? `<nav class="mb-3 inline-flex flex-wrap" aria-label="Blad i ${esc(volume?.signum ?? leaf.signum)}">${group
          .map((id, j) => {
            const shared = volume?.shared?.includes(id);
            const sharedWith = shared ? volumeById(leaves.find((l) => l.id === id)?.volume ?? null) : undefined;
            const tabLabel = leaves.find((l) => l.id === id)?.label;
            return `<a class="inline-flex h-8 items-center gap-1 border border-line-strong bg-page px-3 text-xs font-medium text-subtle no-underline first:rounded-l last:rounded-r not-first:border-l-0 hover:bg-hover hover:no-underline aria-[current=page]:bg-chip aria-[current=page]:text-body"
              href="${hashFor({ ...r, leaf: id, volume: shared ? volume!.id : null })}"${id === leaf.id ? ` aria-current="page"` : ""}${
              sharedWith ? ` title="Bladet gäller ${esc(sharedWith.signum)}"` : ""}>Blad ${j + 1}${sharedWith ? ` <small class="font-normal">(${esc(sharedWith.signum)})</small>` : ""}${
              tabLabel ? ` <small class="font-normal">(${esc(tabLabel)})</small>` : ""}</a>`;
          })
          .join("")}</nav>`
      : "";
  const n = group.length > 1 ? ` · blad ${group.indexOf(leaf.id) + 1} av ${group.length}` : "";
  const where = (volume ? `${esc(volume.signum)}${n}` : `${esc(leaf.signum)} ${esc(series?.range ?? "")} · seriens titelblad${n}`) + labelText(leaf);
  const heading = leaf.title && volume ? highlight(leaf.title, match, rangesIn(leaf.title, leaf, marks)) : volume ? esc(volume.signum) : esc(series?.title ?? `${leaf.signum} ${series?.range ?? ""}`);

  // the volume's descriptions in manuscripta.se, as HS-nominalkatalog links a card's shelfmarks
  const described = own?.manuscripta?.length
    ? ` <span class="text-subtle">→</span> manuscripta.se: ${own.manuscripta
        .map((m) => `<a class="inline-flex items-center gap-1" href="${esc(m.url)}" ${NEW_TAB}>${esc(m.label)}${EXT}</a>`)
        .join(", ")}`
    : "";
  // persons and places found in the text, each a link to the leaves that name it
  const names = (vs: string[], filter: (v: string) => Partial<Route>) =>
    vs.length
      ? `${vs.map((v) => `<a href="${hashFor(filter(v))}">${esc(v)}</a>`).join(" · ")} <span class="${NOTE}">(funna automatiskt i texten)</span>`
      : null;
  const fields: [string, string | null | undefined][] = [
    ["Signum", own ? esc(own.signum) + (volume && volume !== own ? ` <span class="${NOTE}">(visas bland bladen till ${esc(volume.signum)})</span>` : "") + described : series ? `${esc(series.signum)} ${esc(series.range)}` : null],
    ["Serie", series ? `<a href="${hashFor({ signum: [seriesValue(series)] })}">${esc(series.signum)} ${esc(series.range)}</a>${series.title ? ` · ${esc(series.title)}` : ""}` : null],
    ["Rubrik", leaf.author ? highlight(leaf.author, match, rangesIn(leaf.author, leaf, marks)) : null],
    ["Personer", names(leaf.persons ?? [], (v) => ({ person: [v] }))],
    ["Orter", names(leaf.places ?? [], (v) => ({ place: [v] }))],
    ["Årtal", leaf.years?.length
      ? `${leaf.years.map(([a, b]) => `<a href="${hashFor({ from: a, to: b })}">${a === b ? a : `${a}–${b}`}</a>`).join(", ")} <span class="${NOTE}">(funna automatiskt i texten)</span>`
      : null],
    ["Skrift", leaf.script ? SCRIPTS[leaf.script] : null],
  ];
  const models = leaf.htr.models.filter((m, j, a) => a.indexOf(m) === j);

  leafEl.innerHTML = `
    <div class="mb-3 flex flex-wrap items-center gap-x-4 gap-y-2">
      <a class="${BTN} lg:hidden" data-back href="${hashFor({ ...r, leaf: null })}">← Tillbaka</a>
      <span class="text-xs text-subtle">${where}</span>
      <span class="flex flex-wrap gap-2 lg:ml-auto">${nav(leaves[i - 1], "‹ Föregående", "prev")}${nav(leaves[i + 1], "Nästa ›", "next")}</span>
    </div>
    ${tabs}
    <div class="grid grid-cols-1 items-start gap-4 @3xl/leaf:grid-cols-[minmax(0,1.15fr)_minmax(260px,1fr)]">
      <div class="min-w-0">
        <div class="h-[60dvh] w-full overflow-hidden rounded-md bg-paper @3xl/leaf:h-[72dvh]" id="viewer" role="img" aria-label="Bild av katalogbladet ${esc(where)}"></div>
        <div class="mt-2 flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-xs text-subtle">
          <label class="inline-flex cursor-pointer items-center gap-2">
            <input type="checkbox" id="outlines" class="form-checkbox size-4 rounded-sm border-line-strong text-accent focus:ring-accent"${showOutlines ? " checked" : ""}> Visa HTR-rader på bilden
          </label>
          <span>Mobilfoto, inte KB:s officiella digitalisering</span>
        </div>
      </div>
      <section class="flex min-w-0 flex-col @3xl/leaf:max-h-[72dvh]" aria-labelledby="transcript-title">
        <h3 id="transcript-title" class="mt-0 mb-2 text-sm font-medium">Transkription</h3>
        ${
          leaf.lines.length
            ? `<ol class="min-h-0 list-decimal overflow-y-auto overscroll-contain rounded-md border border-line bg-aside py-3 pr-3 pl-10 font-mono text-sm marker:text-2xs marker:text-subtle">${leaf.lines
                .map((l, j) => `<li data-i="${j}" class="cursor-pointer rounded-sm px-1.5 py-0.5 hover:bg-glow data-focus:bg-glow${j === leaf.headingLine ? ` text-subtle" title="Signumraden` : ""}">${highlight(l[4], match, marks.get(j))}</li>`)
                .join("")}</ol>`
            : `<p class="my-2 ${NOTE}">Ingen text hittades på bladet.</p>`
        }
      </section>
    </div>
    <div class="max-w-3xl">
      <h2 class="mt-6 mb-5 font-serif text-2xl leading-snug font-medium text-balance">${heading}</h2>
      <dl class="grid grid-cols-[max-content_1fr] gap-x-6 gap-y-2 text-sm [&>dd]:m-0 [&>dt]:text-subtle">${fields.filter(([, v]) => v).map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join("")}</dl>
      <p class="mt-4 mb-0 ${NOTE}">Automatisk tolkning med ${esc(leaf.htr.software ?? "HTR")}${models.length ? ` (${models.map(esc).join(", ")})` : ""}.
      ${leaf.script === "typed" ? "Maskinskrivna blad är tolkade med samma modell som de handskrivna, så felen kan vara många. " : ""}Kontrollera mot bilden.</p>
      <h3 class="${H3}">Länkar</h3>
      <p class="m-0 flex flex-wrap gap-2">
        <a class="${PILL}" href="${imageUrl(leaf)}" ${NEW_TAB}>Bild i full storlek${EXT}</a>
        <a class="${PILL}" href="${htrUrl(leaf, "xml")}" ${NEW_TAB}>ALTO-XML${EXT}</a>
        <a class="${PILL}" href="${htrUrl(leaf, "txt")}" ${NEW_TAB}>Text${EXT}</a>
      </p>
    </div>`;

  viewer?.destroy();
  viewer = new LeafViewer(leafEl.querySelector<HTMLElement>("#viewer")!);
  viewer.show(leaf, wordHits(leaf, match, marks));
  viewer.outlines(showOutlines);
  const rows = [...leafEl.querySelectorAll<HTMLElement>("li[data-i]")];
  viewer.onLine = (j, click) => {
    rows.forEach((row) => row.toggleAttribute("data-focus", Number(row.dataset.i) === j));
    viewer?.focus(j);
    if (click && j !== null) rows[j]?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  };
  for (const row of rows) {
    const j = Number(row.dataset.i);
    row.addEventListener("mouseenter", () => viewer?.focus(j));
    row.addEventListener("mouseleave", () => viewer?.focus(null));
    row.addEventListener("click", () => viewer?.goTo(j));
  }
  leafEl.querySelector<HTMLInputElement>("#outlines")!.addEventListener("change", (e) => {
    showOutlines = (e.target as HTMLInputElement).checked;
    viewer?.outlines(showOutlines);
    try {
      localStorage.setItem("outlines", showOutlines ? "1" : "0");
    } catch {
      /* ignore */
    }
  });
  resultsEl.querySelector("[aria-current=true]")?.scrollIntoView({ block: "nearest" });
}

// ---------- routing ----------

async function route(): Promise<void> {
  const r = parseHash();
  if (document.activeElement !== qInput) qInput.value = r.q;
  fuzzySwitch.setAttribute("aria-checked", String(!r.exact));
  showPills(r);
  const leafTitle = r.leaf ? (catalog.volumes.find((x) => x.leaves.includes(r.leaf!))?.signum ?? r.leaf) : null;
  document.title = leafTitle ? `${leafTitle} – ${SITE}` : r.q ? `”${r.q}” – ${SITE}` : SITE;
  await Promise.all([renderList(r), renderLeaf(r)]);
}

// ---------- pills and suggestions in the search field, as in HS-nominalkatalog ----------

/** The route without a pill's filter: from the first page, with no leaf open. */
const pillHref = (r: Route) => (w: Without) => hashFor({ ...r, ...(w as Partial<Route>), leaf: null, page: 1 });
const LABELS = { signum: signumLabel, link: LINK_VALUES, script: SCRIPTS };
const PLACEHOLDER = qInput.placeholder;

function showPills(r: Route): void {
  const pills = pillsFor(r, LABELS);
  pillsEl.innerHTML = renderPills(pills, pillHref(r));
  // with filters in the field, the examples would only crowd it
  qInput.placeholder = pills.length ? "Lägg till sökord…" : PLACEHOLDER;
}

/** Leaves per value of each filter over the whole catalogue, for the suggestions. */
let catalogue: Counts | null = null;
function countCatalogue(): Counts {
  const c: Counts = { signum: new Map(), person: new Map(), place: new Map(), century: new Map(), link: new Map(), script: new Map() };
  const add = (m: Map<string, number>, vs: (string | undefined)[]) => {
    for (const v of vs) if (v) m.set(v, (m.get(v) ?? 0) + 1);
  };
  for (const d of docs) {
    add(c.signum, leafSignum.get(d.id) ?? []);
    add(c.person, leafPersons.get(d.id) ?? []);
    add(c.place, leafPlaces.get(d.id) ?? []);
    add(c.century, centuriesOf(d.id));
    add(c.link, linksOf(d.id));
    add(c.script, [d.x]);
  }
  return c;
}

/** Take a row of the panel: the search row searches the text; a filter
 * replaces the text that found it. */
function choose(s: Suggestion): void {
  clearTimeout(typing);
  const c = s.choice;
  if (c.key === "text") return submit(false);
  const r = parseHash();
  qInput.value = "";
  const base = { ...r, q: "", leaf: null, page: 1 };
  const h = c.key === "years" ? hashFor({ ...base, from: c.from, to: c.to })
    : c.key === "script" ? hashFor({ ...base, script: c.value as Script })
    : hashFor({ ...base, [c.key]: [...r[c.key], c.value] });
  history.pushState(null, "", h);
  void route();
}

const panel = initPanel(
  qInput,
  $<HTMLElement>("#search-form"),
  (q, scope) => (catalogue ? suggest(q, catalogue, parseHash(), LABELS, scope) : []),
  choose,
);

// Backspace in an empty field takes away the last pill.
qInput.addEventListener("keydown", (e) => {
  if (e.key !== "Backspace" || qInput.value || qInput.selectionStart !== 0) return;
  const last = pillsEl.querySelector<HTMLAnchorElement>("[data-pill]:last-child a");
  if (!last) return;
  e.preventDefault();
  history.pushState(null, "", last.getAttribute("href")!);
  void route();
});

// ---------- events ----------

let typing: number | undefined;
function submit(replace: boolean): void {
  const r = parseHash();
  const h = hashFor({ q: qInput.value.trim(), exact: !fuzzyOn(), signum: r.signum, person: r.person, place: r.place, century: r.century, from: r.from, to: r.to, link: r.link, script: r.script, sort: r.sort });
  if (replace && r.q) history.replaceState(null, "", h);
  else history.pushState(null, "", h);
  void route();
}

$<HTMLFormElement>("#search-form").addEventListener("submit", (e) => {
  e.preventDefault();
  clearTimeout(typing);
  submit(false);
});
qInput.addEventListener("input", () => {
  clearTimeout(typing);
  // while a filter waits for its value, the text is that value, not a search
  if (!panel.scoped()) typing = window.setTimeout(() => submit(true), 250);
});
fuzzySwitch.addEventListener("click", () => {
  fuzzySwitch.setAttribute("aria-checked", String(!fuzzyOn()));
  submit(false);
});
window.addEventListener("hashchange", () => void route());
document.addEventListener("keydown", (e) => {
  if (!parseHash().leaf || e.target instanceof HTMLInputElement) return;
  if (e.altKey || e.ctrlKey || e.metaKey) return;
  const rel = e.key === "ArrowLeft" ? "prev" : e.key === "ArrowRight" ? "next" : null;
  if (rel) leafEl.querySelector<HTMLAnchorElement>(`a[rel=${rel}]`)?.click();
  if (e.key === "Escape") location.hash = hashFor({ ...parseHash(), leaf: null });
});

// ---------- start ----------

(async () => {
  try {
    catalog = await loadCatalog();
    indexSignum();
  } catch (e) {
    resultsEl.innerHTML = `<p class="${EMPTY}">Kunde inte ladda katalogdata (${esc(String(e))}). Har <code>python -m pipeline.build</code> körts?</p>`;
    return;
  }
  void route();
  docs = await loadSearchDocs();
  for (const d of docs) {
    docById.set(d.id, d);
    leafPersons.set(d.id, d.p ? d.p.split(" ; ") : []);
    leafPlaces.set(d.id, d.l ? d.l.split(" ; ") : []);
    leafYears.set(d.id, d.y ?? []);
    catalogueOrder.set(d.id, catalogueOrder.size);
  }
  index = buildIndex(docs);
  catalogue = countCatalogue();
  panel.refresh();
  renderedList = "";
  void route();
})();
