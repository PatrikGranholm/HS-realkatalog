import { fold } from "./search";

/** The search field's pills and panel, as in HS-nominalkatalog (after
 * Libris's qualifiers): each chosen filter shows in the field as a pill with a
 * remove link. Clicking in the field opens a panel: a row that searches the
 * text, filters whose values match the text, and the kinds of filter to add.
 * Choosing a kind puts it in the field as a pill being edited, and the list
 * then offers its values only. A pill is always an exact filter (a value of
 * the filter column, or a year range), never free text. */

/** The filters with values to choose, as the route names them. */
export type ValueKey = "signum" | "person" | "place" | "century" | "link" | "script";

export type Choice =
  | { key: ValueKey; value: string }
  | { key: "years"; from: number | null; to: number | null }
  | { key: "text" }; // search the typed text, as Enter always did

/** The kinds of filter that can be added from the panel, and what to type
 * before a colon to start one ("person:", "ort:"). */
export const SCOPES = [
  { key: "signum", label: "Signum", typed: ["signum"] },
  { key: "person", label: "Person", typed: ["person"] },
  { key: "place", label: "Ort", typed: ["ort", "plats"] },
  { key: "years", label: "Årtal", typed: ["år", "årtal", "ar", "artal"] },
  { key: "century", label: "Århundrade", typed: ["århundrade", "sekel"] },
  { key: "link", label: "Länkar", typed: ["länkar", "lankar", "länk", "lank"] },
  { key: "script", label: "Skrift", typed: ["skrift"] },
] as const;
export type Scope = (typeof SCOPES)[number]["key"];

export interface Suggestion {
  choice: Choice;
  kind: string; // what it filters on: "Person", "Signum" …
  label: string;
  count: number; // leaves in the whole catalogue
}

/** Leaves per value of each filter, over the whole catalogue. */
export type Counts = Record<ValueKey, Map<string, number>>;

/** The route's filters, as far as the pills and the panel need them. */
export interface Filters {
  signum: string[];
  person: string[];
  place: string[];
  century: string[];
  link: string[];
  script: string | null;
  from: number | null;
  to: number | null;
}

/** What a pill takes away from the route when removed. */
export type Without = Partial<Filters>;

export interface Pill {
  kind: string;
  label: string;
  without: Without;
}

/** How each filter's values read: "Fa 3", "1600-talet", "manuscripta.se". */
export interface Labels {
  signum: (v: string) => string;
  link: Record<string, string>;
  script: Record<string, string>;
}

const KIND: Record<ValueKey, string> = {
  signum: "Signum", person: "Person", place: "Ort", century: "Århundrade", link: "Länkar", script: "Skrift",
};

function labelOf(key: ValueKey, v: string, labels: Labels): string {
  if (key === "signum") return labels.signum(v);
  if (key === "century") return `${v}-talet`;
  if (key === "link") return labels.link[v] ?? v;
  if (key === "script") return labels.script[v] ?? v;
  return v;
}

/** The pills for a route's filters, in the order the filter column lists
 * them: Signum, Person, Ort, Tid (years, then centuries), Länkar, Skrift. */
export function pillsFor(r: Filters, labels: Labels): Pill[] {
  const pills: Pill[] = [];
  const values = (key: Exclude<ValueKey, "script">) => {
    for (const v of r[key])
      pills.push({ kind: KIND[key], label: labelOf(key, v, labels), without: { [key]: r[key].filter((x) => x !== v) } });
  };
  values("signum");
  values("person");
  values("place");
  if (r.from || r.to)
    pills.push({
      kind: "Årtal",
      label: r.from && r.to ? `${r.from}–${r.to}` : r.from ? `${r.from}–` : `–${r.to}`,
      without: { from: null, to: null },
    });
  values("century");
  values("link");
  if (r.script) pills.push({ kind: KIND.script, label: labelOf("script", r.script, labels), without: { script: null } });
  return pills;
}

const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** Pills as in Libris: the filter's name, its value, and a remove link. */
export function renderPills(pills: Pill[], href: (w: Without) => string): string {
  return pills
    .map(
      (p) => `<span class="inline-flex max-w-full items-stretch overflow-hidden rounded-md border border-chip-line bg-chip text-sm leading-6" data-pill>
        <span class="shrink-0 py-0.5 pl-2 text-xs leading-6 text-subtle">${esc(p.kind)}</span>
        <span class="truncate py-0.5 pr-1 pl-1.5 font-medium text-link">${esc(p.label)}</span>
        <a class="flex shrink-0 items-center px-1.5 text-subtle no-underline transition-colors hover:bg-chip-hover hover:text-body hover:no-underline" href="${href(p.without)}" aria-label="Ta bort filtret ${esc(p.kind)}: ${esc(p.label)}">
          <svg class="size-3" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><path d="m3 3 6 6M9 3 3 9"/></svg>
        </a>
      </span>`,
    )
    .join("");
}

// ---------- suggestions ----------

const wordsOf = (s: string) => fold(s).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
const compact = (s: string) => fold(s).replace(/[^\p{L}\p{N}]+/gu, "");

/** Every query word is the start of some word in the name, in any order:
 * "olof rud" finds "Rudbeck, Olof". */
const nameMatches = (name: string, terms: string[]) => {
  const words = wordsOf(name);
  return terms.every((t) => words.some((w) => w.startsWith(t)));
};

const sv = (a: string, b: string) => a.localeCompare(b, "sv", { sensitivity: "base" });

/** "1750", "1700-1750", "1700–", "–1750": a year range. */
function yearRange(text: string): { from: number | null; to: number | null } | null {
  const m = text.trim().match(/^(\d{3,4})?\s*([-–]\s*(\d{3,4})?)?$/);
  if (!m || (!m[1] && !m[3])) return null;
  const from = m[1] ? Number(m[1]) : null;
  const to = m[3] ? Number(m[3]) : m[2] ? null : from;
  return from && to && from > to ? { from: to, to: from } : { from, to };
}

const MANY = 8; // values listed for a chosen kind of filter

const value = (key: ValueKey, v: string, n: number, labels: Labels): Suggestion =>
  ({ choice: { key, value: v }, kind: KIND[key], label: labelOf(key, v, labels), count: n });

/** Persons or places the text's words start; for persons, those whose
 * surname it starts first; then by leaves. */
function names(key: "person" | "place", terms: string[], all: Counts, chosen: Filters, labels: Labels, limit: number): Suggestion[] {
  const first = terms[0] ?? "";
  return [...all[key]]
    .filter(([v]) => !chosen[key].includes(v) && nameMatches(v, terms))
    .sort(([a, n], [b, m]) => Number(wordsOf(b)[0]?.startsWith(first)) - Number(wordsOf(a)[0]?.startsWith(first)) || m - n || sv(a, b))
    .slice(0, limit)
    .map(([v, n]) => value(key, v, n, labels));
}

/** Shelfmarks the text starts, ignoring spaces and dots ("fe12" finds
 * "Fe 12–13"); the shortest first, so a series comes before its volumes. With
 * no text: the series, in catalogue order. */
function signa(text: string, all: Counts, chosen: Filters, labels: Labels, limit: number): Suggestion[] {
  const want = compact(text);
  return [...all.signum]
    .filter(([v]) => !chosen.signum.includes(v) && (want ? compact(labels.signum(v)).startsWith(want) : v.startsWith("s:")))
    .sort(([a], [b]) => (want ? a.length - b.length : 0))
    .slice(0, limit)
    .map(([v, n]) => value("signum", v, n, labels));
}

/** The values of a short list (Länkar, Skrift) whose names the text starts. */
function named(key: "link" | "script", text: string, all: Counts, chosen: Filters, labels: Labels): Suggestion[] {
  const t = fold(text.trim());
  return Object.entries(labels[key])
    .filter(([v, name]) => all[key].get(v) && !(key === "script" ? chosen.script === v : chosen.link.includes(v)) && fold(name).startsWith(t))
    .map(([v]) => value(key, v, all[key].get(v)!, labels));
}

function centuries(text: string, all: Counts, chosen: Filters, labels: Labels): Suggestion[] {
  const y = text.trim().match(/^\d{1,4}/);
  return [...all.century]
    .filter(([c]) => !chosen.century.includes(c) && (!y || c.startsWith(y[0]) || String(Math.floor(Number(y[0]) / 100) * 100) === c))
    .sort(([a], [b]) => Number(a) - Number(b))
    .map(([c, n]) => value("century", c, n, labels));
}

/** The values of one kind of filter that match the text; with no text, the
 * most used, or all of a short list. */
function suggestIn(scope: Scope, text: string, all: Counts, chosen: Filters, labels: Labels): Suggestion[] {
  const terms = wordsOf(text);
  switch (scope) {
    case "person":
    case "place":
      return names(scope, terms, all, chosen, labels, MANY);
    case "signum":
      return signa(text, all, chosen, labels, MANY + 4);
    case "years": {
      const r = yearRange(text);
      if (!r) return [];
      const label = r.from === r.to ? String(r.from) : `${r.from ?? ""}–${r.to ?? ""}`;
      return [{ choice: { key: "years", ...r }, kind: "Årtal", label, count: 0 }];
    }
    case "century":
      return centuries(text, all, chosen, labels);
    case "link":
    case "script":
      return named(scope, text, all, chosen, labels);
  }
}

/** Filters that match the typed text, best first: a century when the text is
 * a year, a shelfmark when it is one, then persons and places, and Länkar or
 * Skrift when it names one. `all` is the counts over the whole catalogue.
 * Values already chosen are left out. With a scope, only that kind of filter. */
export function suggest(q: string, all: Counts, chosen: Filters, labels: Labels, scope: Scope | null = null): Suggestion[] {
  if (scope) return suggestIn(scope, q, all, chosen, labels);
  const text = q.trim();
  const terms = wordsOf(text);
  if (!terms.length || compact(text).length < 2) return [];
  const out: Suggestion[] = [];

  // "1650", "1600-talet": the century
  const year = text.match(/^(\d{3,4})(?:-?talet)?$/i);
  if (year) out.push(...centuries(year[1], all, chosen, labels).filter((s) => (s.choice as { value: string }).value === String(Math.floor(Number(year[1]) / 100) * 100)));

  // "Fa 3", "fe12": shelfmarks, when the text starts as one (F and a letter or a number)
  const shelf = /^f\s*\.?\s*[a-m\d]/i.test(text) ? signa(text, all, chosen, labels, 4) : [];
  const people = names("person", terms, all, chosen, labels, 5);
  const places = names("place", terms, all, chosen, labels, 3);
  // "handskrivet", "manuscripta": three letters at least
  const short = compact(text).length >= 3 ? [...named("link", text, all, chosen, labels), ...named("script", text, all, chosen, labels)] : [];
  // text that is a shelfmark as typed ("Fa 3") wants shelfmarks first
  const isShelf = shelf.some((x) => compact(x.label) === compact(text));
  return [...out, ...(isShelf ? [...shelf, ...people, ...places] : [...people, ...places, ...shelf]), ...short];
}

/** The label with the starts of words that match the query in bold. */
function emphasise(s: string, terms: string[]): string {
  return s
    .split(/([\p{L}\p{N}]+)/u)
    .map((part, i) => {
      if (i % 2 === 0) return esc(part);
      const f = fold(part);
      const t = terms.filter((t) => f.startsWith(t)).sort((a, b) => b.length - a.length)[0];
      // folding keeps the length of most words; when it does not, bold the whole word
      if (!t) return esc(part);
      const n = f.length === part.length ? t.length : part.length;
      return `<strong class="font-semibold">${esc(part.slice(0, n))}</strong>${esc(part.slice(n))}`;
    })
    .join("");
}

// ---------- the panel ----------

const ICON_SEARCH = `<svg class="size-4 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="6.5"/><path d="m16 16 4.5 4.5"/></svg>`;
const ICON_ENTER = `<svg class="size-4 shrink-0" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M13 3v5.5a1.5 1.5 0 0 1-1.5 1.5H3M6 7 3 10l3 3"/></svg>`;
const ICON_FILTER = `<svg class="size-4 shrink-0" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" aria-hidden="true"><path d="M2 4h12M4.5 8h7M7 12h2"/></svg>`;

/** What to show while a kind of filter waits for its value. */
const HINTS: Partial<Record<Scope, string>> = {
  person: "Skriv ett namn, t.ex. Rudbeck",
  place: "Skriv en ort, t.ex. Uppsala",
  signum: "Skriv ett signum, t.ex. Fa 3",
  years: "Skriv ett år eller ett intervall, t.ex. 1650 eller 1600–1700",
};

export interface Panel {
  /** A kind of filter is being edited: the text is its value, not a search. */
  scoped: () => boolean;
  refresh: () => void;
}

/**
 * The search field as a combobox (WAI-ARIA 1.2) whose popup is Libris's
 * panel. Focus or a click opens it. ↓ and ↑ move through its rows, Enter
 * takes the marked one; the first row, marked from the start, searches the
 * text as Enter always did. Esc closes the panel. The filter kinds under the
 * list are buttons; Tab reaches them.
 */
export function initPanel(
  input: HTMLInputElement,
  form: HTMLElement,
  find: (q: string, scope: Scope | null) => Suggestion[],
  choose: (s: Suggestion) => void,
): Panel {
  const panel = form.querySelector<HTMLElement>("#search-panel")!;
  const list = panel.querySelector<HTMLElement>("#suggestions")!;
  const hint = panel.querySelector<HTMLElement>("#search-hint")!;
  const kinds = panel.querySelector<HTMLElement>("#filter-kinds")!;
  const editing = form.querySelector<HTMLElement>("#editing")!;
  const helpToggle = panel.querySelector<HTMLElement>("#help-toggle")!;
  const help = panel.querySelector<HTMLElement>("#search-help")!;
  let items: Suggestion[] = [];
  let active = -1;
  let scope: Scope | null = null;

  kinds.innerHTML = `<span class="flex items-center gap-1.5 text-xs text-subtle">${ICON_FILTER}Lägg till filter</span>`
    + SCOPES.map(({ key, label }) => `<button type="button" data-scope="${key}"
        class="rounded border border-chip-line bg-chip px-2 py-0.5 text-xs text-body transition-colors hover:bg-chip-hover">${label}</button>`).join("");

  const mark = (i: number) => {
    active = i;
    for (const li of list.querySelectorAll<HTMLElement>("[role=option]")) li.setAttribute("aria-selected", String(Number(li.dataset.i) === i));
    if (i < 0) input.removeAttribute("aria-activedescendant");
    else {
      input.setAttribute("aria-activedescendant", `suggestion-${i}`);
      list.querySelector(`#suggestion-${i}`)?.scrollIntoView({ block: "nearest" });
    }
  };

  const close = () => {
    panel.hidden = true;
    help.hidden = true; // folded again next time
    helpToggle.setAttribute("aria-expanded", "false");
    input.setAttribute("aria-expanded", "false");
    mark(-1);
  };

  const render = () => {
    const text = input.value;
    items = find(text, scope);
    // the search row first, when there is text to search and no filter waiting for it
    if (!scope && text.trim()) items.unshift({ choice: { key: "text" }, kind: "", label: text.trim(), count: 0 });
    const terms = wordsOf(text);
    list.innerHTML = items
      .map((s, i) =>
        s.choice.key === "text"
          ? `<li role="option" id="suggestion-${i}" data-i="${i}" aria-selected="false"
                class="mx-1 my-0.5 flex cursor-pointer items-center gap-3 rounded px-2.5 py-2 text-sm font-medium text-link aria-selected:bg-chip">
               ${ICON_SEARCH}<span class="min-w-0 flex-1 truncate">Sök efter ”${esc(s.label)}”</span>${i === 0 ? ICON_ENTER : ""}
             </li>`
          : `<li role="option" id="suggestion-${i}" data-i="${i}" aria-selected="false"
                class="mx-1 flex cursor-pointer items-baseline gap-3 rounded px-2.5 py-2 text-sm aria-selected:bg-hover">
               <span class="w-20 shrink-0 text-2xs text-subtle">${esc(s.kind)}</span>
               <span class="min-w-0 flex-1">${emphasise(s.label, terms)}</span>
               ${s.count ? `<span class="shrink-0 text-2xs text-subtle tabular-nums">${s.count.toLocaleString("sv")} blad</span>` : ""}
             </li>`,
      )
      .join("");
    hint.textContent = scope && !items.length ? (text.trim() ? "Inga träffar" : HINTS[scope] ?? "") : "";
    hint.hidden = !hint.textContent;
    kinds.hidden = scope !== null;
    editing.innerHTML = scope
      ? `<span class="inline-flex items-center gap-1 rounded-md border border-dashed border-accent bg-chip py-0.5 pr-1 pl-2 text-xs leading-6 font-medium">
           ${SCOPES.find((x) => x.key === scope)!.label}
           <button type="button" data-cancel class="flex items-center rounded px-1 text-subtle hover:bg-chip-hover hover:text-body" aria-label="Avbryt filtret">
             <svg class="size-3" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><path d="m3 3 6 6M9 3 3 9"/></svg>
           </button>
         </span>`
      : "";
    input.toggleAttribute("data-scoped", scope !== null); // hides the placeholder
    panel.hidden = false;
    input.setAttribute("aria-expanded", "true");
    // the first row is what Enter does; with a filter waiting, its first value
    mark(items.length ? 0 : -1);
  };

  const setScope = (s: Scope | null) => {
    scope = s;
    input.focus();
    render();
  };

  const take = (i: number) => {
    const s = items[i];
    if (!s) return;
    scope = null;
    editing.innerHTML = "";
    input.removeAttribute("data-scoped");
    close();
    choose(s);
  };

  input.addEventListener("focus", render);
  input.addEventListener("click", () => panel.hidden && render());
  input.addEventListener("input", () => {
    // "person:", "ort: uppsala" starts that kind of filter
    const typed = !scope && input.value.match(/^\s*([\p{L}]+):\s*(.*)$/u);
    const kind = typed && SCOPES.find((x) => (x.typed as readonly string[]).includes(typed[1].toLowerCase()));
    if (typed && kind) {
      input.value = typed[2];
      scope = kind.key;
    }
    render();
  });
  // keystrokes are the combobox's; run before the page's own handlers
  input.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      if (panel.hidden) render();
      if (!items.length) return;
      e.preventDefault();
      const next = active + (e.key === "ArrowDown" ? 1 : -1);
      mark(next < 0 ? items.length - 1 : next >= items.length ? 0 : next);
    } else if (e.key === "Enter") {
      if (active >= 0) {
        e.preventDefault();
        take(active);
      } else if (scope) e.preventDefault(); // nothing to search while a filter waits for its value
    } else if (e.key === "Escape") {
      if (panel.hidden && !scope) return;
      e.preventDefault();
      e.stopPropagation();
      if (scope) setScope(null);
      else close();
    } else if (e.key === "Backspace" && scope && !input.value) {
      e.preventDefault();
      e.stopImmediatePropagation(); // not the page's "remove the last pill"
      setScope(null);
    }
  });
  // mousedown, so the input keeps focus and the panel stays open
  panel.addEventListener("mousedown", (e) => {
    if ((e.target as HTMLElement).closest("[role=option], [data-scope]")) e.preventDefault();
  });
  // the help text, folded out under the panel's last row
  helpToggle.addEventListener("click", () => {
    help.hidden = !help.hidden;
    helpToggle.setAttribute("aria-expanded", String(!help.hidden));
  });
  panel.addEventListener("click", (e) => {
    const t = e.target as HTMLElement;
    const li = t.closest<HTMLElement>("[role=option]");
    if (li) return take(Number(li.dataset.i));
    const b = t.closest<HTMLElement>("[data-scope]");
    if (b) setScope(b.dataset.scope as Scope);
  });
  panel.addEventListener("mousemove", (e) => {
    const li = (e.target as HTMLElement).closest<HTMLElement>("[role=option]");
    if (li && Number(li.dataset.i) !== active) mark(Number(li.dataset.i));
  });
  editing.addEventListener("mousedown", (e) => e.preventDefault());
  editing.addEventListener("click", (e) => {
    if ((e.target as HTMLElement).closest("[data-cancel]")) setScope(null);
  });
  // close when focus leaves the field and its panel, e.g. by Tab past the filter kinds
  form.addEventListener("focusout", (e) => {
    if (!form.contains(e.relatedTarget as Node | null)) {
      scope = null;
      editing.innerHTML = "";
      input.removeAttribute("data-scoped");
      close();
    }
  });

  return { scoped: () => scope !== null, refresh: () => (panel.hidden ? undefined : render()) };
}
