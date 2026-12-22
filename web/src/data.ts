export interface Series {
  id: string; // "fa"
  collectionTitle: string | null;
  signum: string; // "Fa"
  title: string | null;
  description: string | null;
  range: string; // "1–24"
  headers: string[]; // the leaves heading the series
  volumes: number;
  leaves: number;
  handwritten: number;
}

export interface Volume {
  id: string; // "fa-003"
  series: string;
  num: number;
  end: number | null; // last volume of a range: Fe 12–13
  signum: string; // "Fa 3"
  title: string | null;
  author: string | null;
  leaves: string[]; // including a leaf about a range it is in (Fe 12–13 among Fe 13's)
  shared?: string[]; // those leaves
  manuscripta?: { label: string; url: string }[]; // its descriptions in manuscripta.se
}

/** [x, y, w, h, text, polygon [x0, y0, x1, y1, ...], words [[x, w], ...]], in page pixels. */
export type Line = [number, number, number, number, string, number[], [number, number][]];

/** [line, from, to]: characters of a line. */
export type Span = [number, number, number];

/** Where the names and years to filter by stand in the leaf's lines. */
export interface Marks {
  persons: Record<string, Span[]>;
  places: Record<string, Span[]>;
  years: [number, number, Span[]][]; // first and last year, as each is written
}

export type Script = "hw" | "typed";

export interface Leaf {
  id: string; // "fa-003_002"
  series: string;
  volume: string | null; // null for the series' heading leaf
  leaf: number;
  pos: number; // 1-based place among the volume's (or the series' heading) leaves
  leafCount: number;
  label?: string | null; // "Berch", "Accessionsliggare": another kind of leaf kept with the volume's
  signum: string;
  script: Script | null;
  width: number;
  height: number;
  title: string | null;
  author: string | null;
  headingLine: number | null;
  persons: string[]; // found by NER in the text, one form each: "Rudbeck, Olof"
  places: string[]; // "Uppsala"
  years: [number, number][]; // the years its material is from, out of the text
  marks: Marks;
  htr: { software: string | null; models: string[] };
  lines: Line[];
}

/** Where the images are: an IIIF server (base of <series>/<leaf>.tif), or
 * web/public/img, made by `pipeline.build --images local`. */
export type Images = { iiif: string } | { local: true };

export interface Catalog {
  images?: Images;
  series: Series[];
  volumes: Volume[];
}

export interface SearchDoc {
  id: string;
  s: string; // shelfmark
  h: string; // title
  a: string; // author
  t: string; // full text
  x: string; // script: hw, typed
  r: string; // series
  p: string; // persons, " ; " between
  l: string; // places, " ; " between
  y: [number, number][]; // years the material is from
}

const base = import.meta.env.BASE_URL;

async function getJSON<T>(path: string): Promise<T> {
  const r = await fetch(`${base}${path}`);
  if (!r.ok) throw new Error(`${path}: HTTP ${r.status}`);
  return r.json() as Promise<T>;
}

let images: Images = { local: true };

export async function loadCatalog(): Promise<Catalog> {
  const c = await getJSON<Catalog>("data/catalog.json");
  images = c.images ?? { local: true };
  return c;
}
export const loadSearchDocs = () => getJSON<SearchDoc[]>("data/search.json");

const seriesCache = new Map<string, Promise<Leaf[]>>();

/** All leaves of a series, in shelfmark order. */
export function loadLeaves(series: string): Promise<Leaf[]> {
  let p = seriesCache.get(series);
  if (!p) {
    p = getJSON<Leaf[]>(`data/leaves/${series}.json`);
    seriesCache.set(series, p);
    p.catch(() => seriesCache.delete(series));
  }
  return p;
}

/** "fa-003_002" -> "fa" */
export const seriesOf = (id: string) => id.split(/[-_]/)[0];

export async function loadLeaf(id: string): Promise<{ leaf: Leaf; leaves: Leaf[] } | null> {
  const leaves = await loadLeaves(seriesOf(id)).catch(() => null);
  const leaf = leaves?.find((l) => l.id === id);
  return leaf && leaves ? { leaf, leaves } : null;
}

type LeafRef = { id: string; series: string };

/** The leaf's IIIF Image API service, or null when the images are local. */
export const iiifService = (l: LeafRef) => ("iiif" in images ? `${images.iiif}${l.series}/${l.id}.tif` : null);
/** The whole image, upright. */
export const imageUrl = (l: LeafRef) => {
  const svc = iiifService(l);
  return svc ? `${svc}/full/max/0/default.jpg` : `${base}img/${l.series}/${l.id}.jpg`;
};
export const thumbUrl = (l: LeafRef) => {
  const svc = iiifService(l);
  return svc ? `${svc}/full/!300,600/0/default.jpg` : `${base}img/${l.series}/thumb/${l.id}.jpg`;
};
export const htrUrl = (l: Leaf, ext: "xml" | "txt") => `${base}htr/${l.series}/${l.id}.${ext}`;
