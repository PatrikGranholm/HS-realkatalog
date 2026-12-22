"""Build the web app's data and images from data/source.

    python -m pipeline.build [--series fa] [--images iiif|local] [--force-images]

Reads, for each series in data/series.json, the leaves' HTR (ALTO XML) under
data/source/<series>/ and writes

    web/public/data/catalog.json          series and volumes
    web/public/data/leaves/<series>.json  leaves with lines, words and polygons
    web/public/data/search.json           one search document per leaf
    web/public/htr/<series>/<leaf>.xml, .txt   the HTR as delivered

The images come from the IIIF server at iiif.manuscripta.se (made with
pipeline.iiif); the build needs no photographs then. With --images local the
photographs (JPEG) are read too and written, upright, to

    web/public/img/<series>/<leaf>.jpg
    web/public/img/<series>/thumb/<leaf>.jpg

for working before they are on the server. They are stored on their side with
an EXIF orientation; the ALTO coordinates are for the upright page.

The persons and places of each leaf come from the NER results in data/ner
(made with pipeline.ner), through the rules in pipeline/entities.py; the
years its material is from out of its text, by pipeline/years.py.
"""

from __future__ import annotations

import argparse
import csv
import json
import shutil
import sys
from collections import Counter
from pathlib import Path

from PIL import Image, ImageOps

from . import alto
from .entities import Mentions, locate_persons, locate_places
from .iiif import IIIF_BASE, IIIF_FOLDER
from .manuscripta import Manuscripta, shelfmarks
from .ner import sha
from .parse import join_lines, join_text, line_spans, parse_name, read_fields, signum
from .years import year_mentions, years

ROOT = Path(__file__).resolve().parent.parent
SOURCE = ROOT / "data" / "source"
CONFIG = ROOT / "data" / "series.json"
OUT = ROOT / "web" / "public"

THUMB_WIDTH = 400
IMAGE_MAX = 4032  # longest side of the viewer image
SCRIPT = {"TEXT_HW": "hw"}  # other text classes are typed or printed


def page_classes(folder: Path) -> dict[str, str]:
    """Leaf stem -> "hw" (handwritten) or "typed", from page_class.tsv."""
    path = folder / "page_class.tsv"
    if not path.exists():
        return {}
    out = {}
    with path.open(newline="") as f:
        for row in csv.DictReader(f, delimiter="\t"):
            out[Path(row["path"]).stem] = SCRIPT.get(row["class"], "typed")
    return out


def make_images(src: Path, series: str, stem: str, force: bool) -> tuple[int, int]:
    full = OUT / "img" / series / f"{stem}.jpg"
    thumb = OUT / "img" / series / "thumb" / f"{stem}.jpg"
    fresh = all(p.exists() and p.stat().st_mtime >= src.stat().st_mtime for p in (full, thumb))
    if fresh and not force:
        with Image.open(full) as im:
            return im.size
    full.parent.mkdir(parents=True, exist_ok=True)
    thumb.parent.mkdir(parents=True, exist_ok=True)
    with Image.open(src) as raw:
        im = ImageOps.exif_transpose(raw).convert("RGB")
    upright = im.size
    im.thumbnail((IMAGE_MAX, IMAGE_MAX), Image.Resampling.LANCZOS)
    im.save(full, "JPEG", quality=84, progressive=True, optimize=True)
    t = im.copy()
    t.thumbnail((THUMB_WIDTH, THUMB_WIDTH * 2), Image.Resampling.LANCZOS)
    t.save(thumb, "JPEG", quality=80, progressive=True, optimize=True)
    return upright


def load_entities() -> tuple[Mentions, Mentions, dict[str, str]]:
    """Each leaf's persons and places and where they are named, over all series
    at once, so that one person has one form throughout; and the sha of the text
    the positions are for."""
    ner = {}
    for f in sorted((ROOT / "data" / "ner").glob("*.json")):
        ner.update(json.loads(f.read_text()))
    if not ner:
        print("  no data/ner: no persons or places (run python -m pipeline.ner)", file=sys.stderr)
    return locate_persons(ner), locate_places(ner), {leaf: n.get("sha", "") for leaf, n in ner.items()}


def find_marks(stem: str, texts: list[str], entities: tuple[Mentions, Mentions, dict[str, str]]) -> dict:
    """Where the leaf's persons, places and years stand, as [line, from, to] with
    characters of the line, for marking them when they are filtered by."""
    text, at = join_lines(texts)
    persons, places = entities[0].get(stem, {}), entities[1].get(stem, {})
    if (persons or places) and entities[2].get(stem) != sha(text):
        print(f"  warning {stem}: HTR changed since NER, names not marked (run python -m pipeline.ner)", file=sys.stderr)
        persons = places = {}
    lines = lambda names: {n: [s for a, b in spans for s in line_spans(at, a, b)] for n, spans in names.items()}
    return {
        "persons": lines(persons),
        "places": lines(places),
        "years": [[a, b, line_spans(at, start, end)] for a, b, start, end in year_mentions(text)],
    }


def build_series(cfg: dict, local_images: bool, force_images: bool, manuscripta: Manuscripta,
                 entities: tuple[Mentions, Mentions, dict[str, str]]) -> tuple[dict, list[dict], list[dict], list[dict]]:
    sid = cfg["id"]
    folder = SOURCE / sid
    classes = page_classes(folder)
    leaves: list[dict] = []
    for xml in sorted(folder.glob("*.xml")):
        name = parse_name(xml.stem)
        if not name or name.series != sid:
            print(f"  skip {xml.name}: name not understood", file=sys.stderr)
            continue
        jpg = xml.with_suffix(".jpg")
        if local_images and not jpg.exists():
            print(f"  skip {xml.name}: no image", file=sys.stderr)
            continue
        page = alto.read(xml)
        htr_dir = OUT / "htr" / sid
        htr_dir.mkdir(parents=True, exist_ok=True)
        for f in (xml, xml.with_suffix(".txt")):
            if f.exists():
                shutil.copyfile(f, htr_dir / f.name)
        if local_images and (size := make_images(jpg, sid, xml.stem, force_images)) != (page.width, page.height):
            print(f"  warning {xml.stem}: image {size} but ALTO {page.width}x{page.height}", file=sys.stderr)
        texts = [l.text for l in page.lines]
        script = classes.get(xml.stem)
        fields = read_fields(texts, name.num, None if script is None else script == "typed", name.num2, name.suffix)
        leaves.append({
            "id": xml.stem,
            "series": sid,
            "volume": name.volume_id,
            "leaf": name.leaf,
            "label": name.label or None,  # "Berch": another catalogue's leaf kept with the volume's
            "signum": signum(cfg["signum"], name.num, name.suffix, name.num2, name.suffix2),
            "script": script,
            "width": page.width,
            "height": page.height,
            "title": fields.title,
            "author": fields.author,
            "headingLine": fields.heading_line,
            "persons": list(entities[0].get(xml.stem, {})),
            "places": list(entities[1].get(xml.stem, {})),
            "years": years(join_text(texts)),  # [[start, end], ...] the material is from
            "marks": find_marks(xml.stem, texts, entities),
            "htr": {"software": page.software, "models": page.models},
            # [x, y, w, h, text, polygon (x0,y0,x1,y1,...), words [[x, w], ...]]
            "lines": [
                [*l.box, l.text, [c for p in l.polygon for c in p], [[w.x, w.w] for w in l.words if w.text]]
                for l in page.lines
            ],
        })

    def order(leaf: dict) -> tuple:
        name = parse_name(leaf["id"])
        # the series' heading leaves first; a range (Fe 12–13) after the
        # volume it starts with
        return (name.num is not None, name.num or 0, name.suffix,
                -1 if name.num2 is None else name.num2, name.suffix2, name.leaf)

    leaves.sort(key=order)

    volumes: dict[str, dict] = {}
    for leaf in leaves:
        vid = leaf["volume"]
        if vid is None:
            continue
        v = volumes.setdefault(vid, {
            "id": vid, "series": sid, "num": parse_name(leaf["id"]).num,
            "end": parse_name(leaf["id"]).num2, "signum": leaf["signum"],
            "title": None, "author": None, "leaves": [],
        })
        v["leaves"].append(leaf["id"])
    # title and author from the volume's own leaves, else from a leaf kept with them (Berch)
    for v in volumes.values():
        own = [l for l in leaves if l["volume"] == v["id"]]
        for l in sorted(own, key=lambda l: l["label"] is not None):
            v["title"] = v["title"] or l["title"]
            v["author"] = v["author"] or l["author"]
    # the volume's descriptions in manuscripta.se, by shelfmark (see pipeline/manuscripta.py)
    for v in volumes.values():
        n = parse_name(v["leaves"][0])
        if links := manuscripta.links(shelfmarks(cfg["signum"], n.num, n.suffix, n.num2, n.suffix2)):
            v["manuscripta"] = links
    # A leaf about a range (Fe 12–13) also counts among the leaves of a volume
    # in the range when that volume's numbering leaves room for it: Fe 13 has
    # _002–_004, its _001 being the leaf about Fe 12–13.
    for r in [v for v in volumes.values() if v["end"] is not None]:
        for v in volumes.values():
            if v["end"] is not None or not r["num"] <= v["num"] <= r["end"]:
                continue
            own = {parse_name(i).leaf for i in v["leaves"]}
            shared = [i for i in r["leaves"] if parse_name(i).leaf not in own]
            if shared:
                v["leaves"] = sorted(v["leaves"] + shared, key=lambda i: parse_name(i).leaf)
                v["shared"] = shared
                print(f"  {r['signum']} also counts as a leaf of {v['signum']}: {', '.join(shared)}")

    headers = [l["id"] for l in leaves if l["volume"] is None]
    for leaf in leaves:
        # place among the volume's leaves (or the series' heading leaves); the
        # numbers in the file names may have gaps (Fg 1: _001, _005)
        group = volumes[leaf["volume"]]["leaves"] if leaf["volume"] else headers
        leaf["pos"] = group.index(leaf["id"]) + 1
        leaf["leafCount"] = len(group)

    nums = [n for v in volumes.values() for n in (v["num"], v["end"]) if n is not None]
    series = {
        "id": sid,
        "collectionTitle": cfg.get("collectionTitle"),
        "signum": cfg["signum"],
        "title": cfg.get("title"),
        "description": cfg.get("description"),
        "range": "" if not nums else str(min(nums)) if min(nums) == max(nums) else f"{min(nums)}–{max(nums)}",
        "headers": headers,
        "volumes": len(volumes),
        "leaves": len(leaves),
        "handwritten": sum(l["script"] == "hw" for l in leaves),
    }
    docs = [
        {
            "id": l["id"],
            # also as spaced out on the older leaves ("F a 5"), so either form is found
            "s": f'{l["signum"]} {" ".join(l["signum"].split(" ")[0])}',
            "h": l["title"] or "",
            "a": l["author"] or "",
            "t": join_text([line[4] for line in l["lines"]]),
            "x": l["script"] or "",
            "r": sid,
            "p": " ; ".join(l["persons"]),  # for the Person and Ort filters
            "l": " ; ".join(l["places"]),
            "y": l["years"],  # for the Tid filter
        }
        for l in leaves
    ]
    return series, list(volumes.values()), leaves, docs


def main(argv: list[str] | None = None) -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--series", action="append", help="build only these series (id, e.g. fa)")
    ap.add_argument("--images", choices=["iiif", "local"], default="iiif",
                    help="images from the IIIF server (default), or local JPEGs made from data/source")
    ap.add_argument("--force-images", action="store_true", help="remake local images even if up to date")
    args = ap.parse_args(argv)

    all_configs = json.loads(CONFIG.read_text())
    configs = [c for c in all_configs if not args.series or c["id"] in args.series]
    built: dict[str, tuple[dict, list[dict], list[dict]]] = {}

    # with --series, keep what an earlier build wrote for the other series
    catalog_path, search_path = OUT / "data" / "catalog.json", OUT / "data" / "search.json"
    if args.series and catalog_path.exists() and search_path.exists():
        old = json.loads(catalog_path.read_text())
        old_docs = json.loads(search_path.read_text())
        for s in old["series"]:
            built[s["id"]] = (s, [v for v in old["volumes"] if v["series"] == s["id"]],
                              [d for d in old_docs if d["r"] == s["id"]])

    (OUT / "data" / "leaves").mkdir(parents=True, exist_ok=True)
    manuscripta = Manuscripta.load()
    entities = load_entities()
    for cfg in configs:
        print(f"{cfg['signum']} (data/source/{cfg['id']})")
        series, volumes, leaves, docs = build_series(cfg, args.images == "local", args.force_images, manuscripta, entities)
        (OUT / "data" / "leaves" / f"{cfg['id']}.json").write_text(
            json.dumps(leaves, ensure_ascii=False, separators=(",", ":"))
        )
        built[cfg["id"]] = (series, volumes, docs)
        scripts = Counter(l["script"] for l in leaves)
        found = sum(l["headingLine"] is not None for l in leaves if l["volume"])
        print(f"  {len(volumes)} volumes, {len(leaves)} leaves ({scripts['hw']} handwritten); "
              f"shelfmark line found on {found} of {sum(1 for l in leaves if l['volume'])}; "
              f"{sum('manuscripta' in v for v in volumes)} in manuscripta.se; "
              f"persons on {sum(bool(l['persons']) for l in leaves)}, places on {sum(bool(l['places']) for l in leaves)}, "
              f"years on {sum(bool(l['years']) for l in leaves)}")

    # in the order of data/series.json
    order = [c["id"] for c in all_configs if c["id"] in built]
    catalog_path.write_text(json.dumps({
        # where the app gets the images: <iiif><series>/<leaf>.tif, or web/public/img
        "images": {"iiif": f"{IIIF_BASE}{IIIF_FOLDER}/"} if args.images == "iiif" else {"local": True},
        "series": [built[i][0] for i in order],
        "volumes": [v for i in order for v in built[i][1]],
    }, ensure_ascii=False, indent=1))
    search_path.write_text(json.dumps([d for i in order for d in built[i][2]], ensure_ascii=False, separators=(",", ":")))
    print(f"wrote {OUT / 'data'}")


if __name__ == "__main__":
    main()
