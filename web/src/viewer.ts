import OpenSeadragon from "openseadragon";
import type { Leaf } from "./data";
import { iiifService, imageUrl } from "./data";

const SVG = "http://www.w3.org/2000/svg";

/** Deep-zoom viewer for a leaf, with the HTR lines drawn as polygons on one
 * SVG overlay in page pixels, and the words that match the search or its filters marked. */
export class LeafViewer {
  private osd: OpenSeadragon.Viewer;
  private svg: SVGSVGElement | null = null;
  private pending: { leaf: Leaf; hits: Set<string> } | null = null;
  /** Called when the pointer enters or leaves a line on the image, or it is clicked. */
  onLine: ((i: number | null, click: boolean) => void) | null = null;

  constructor(el: HTMLElement) {
    this.osd = OpenSeadragon({
      element: el,
      prefixUrl: "https://cdn.jsdelivr.net/npm/openseadragon@6.1.1/build/openseadragon/images/",
      showNavigationControl: true,
      showFullPageControl: true,
      showHomeControl: true,
      showZoomControl: true,
      navigationControlAnchor: OpenSeadragon.ControlAnchor.TOP_RIGHT,
      gestureSettingsMouse: { clickToZoom: false },
      visibilityRatio: 0.8,
      maxZoomPixelRatio: 2,
      // IIIF tiles from another origin, readable by the WebGL drawer
      crossOriginPolicy: "Anonymous",
    });
    this.osd.addHandler("open", () => this.drawOverlay());
  }

  /** hits: "line:word" indices of the words to mark. */
  show(leaf: Leaf, hits: Set<string>): void {
    this.pending = { leaf, hits };
    // deep zoom from the IIIF server, or the one local image
    const svc = iiifService(leaf);
    this.osd.open({ tileSource: svc ? `${svc}/info.json` : { type: "image", url: imageUrl(leaf) } } as OpenSeadragon.TileSourceSpecifier);
  }

  /** Emphasise one line (e.g. when hovering its text). */
  focus(i: number | null): void {
    for (const p of this.svg?.querySelectorAll<SVGElement>(".line") ?? []) p.classList.toggle("focus", Number(p.dataset.i) === i);
  }

  /** Show every line's outline, or only on hover. */
  outlines(on: boolean): void {
    this.svg?.classList.toggle("outlined", on);
  }

  /** Zoom to a line. */
  goTo(i: number): void {
    const l = this.pending?.leaf.lines[i];
    if (!l || !this.pending) return;
    const w = this.pending.leaf.width;
    const pad = l[3] * 1.5;
    this.osd.viewport.fitBoundsWithConstraints(
      new OpenSeadragon.Rect((l[0] - pad) / w, (l[1] - pad) / w, (l[2] + 2 * pad) / w, (l[3] + 2 * pad) / w),
    );
  }

  private drawOverlay(): void {
    this.osd.clearOverlays();
    if (!this.pending) return;
    const { leaf, hits } = this.pending;
    const svg = document.createElementNS(SVG, "svg");
    svg.setAttribute("viewBox", `0 0 ${leaf.width} ${leaf.height}`);
    svg.setAttribute("preserveAspectRatio", "none");
    svg.classList.add("htr-overlay");
    leaf.lines.forEach(([x, y, w, h, text, poly, words], i) => {
      const shape = document.createElementNS(SVG, poly.length >= 6 ? "polygon" : "rect");
      if (poly.length >= 6) shape.setAttribute("points", poly.join(" "));
      else for (const [k, v] of Object.entries({ x, y, width: w, height: h })) shape.setAttribute(k, String(v));
      shape.classList.add("line");
      shape.dataset.i = String(i);
      const title = document.createElementNS(SVG, "title");
      title.textContent = text;
      shape.append(title);
      shape.addEventListener("mouseenter", () => this.onLine?.(i, false));
      shape.addEventListener("mouseleave", () => this.onLine?.(null, false));
      shape.addEventListener("click", () => this.onLine?.(i, true));
      svg.append(shape);
      words.forEach(([wx, ww], j) => {
        if (!hits.has(`${i}:${j}`)) return;
        const r = document.createElementNS(SVG, "rect");
        for (const [k, v] of Object.entries({ x: wx, y, width: ww, height: h, rx: 6 })) r.setAttribute(k, String(v));
        r.classList.add("hit");
        svg.append(r);
      });
    });
    this.svg = svg;
    this.osd.addOverlay({ element: svg as unknown as HTMLElement, location: new OpenSeadragon.Rect(0, 0, 1, leaf.height / leaf.width) });
  }

  destroy(): void {
    this.osd.destroy();
  }
}
