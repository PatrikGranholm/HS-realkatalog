"""Make the leaves' images for the IIIF server at iiif.manuscripta.se.

    python -m pipeline.iiif [--series fa] [--out data/iiif] [--force]

Writes one upright, tiled pyramid TIFF per leaf, as manuscripta's
scripts/tiff_to_iiif.py does (JPEG Q80, 256px tiles), to

    <out>/realkatalog/<series>/<leaf>.tif

Upload the folder under <out> as it is: the app asks for
https://iiif.manuscripta.se/iiif/realkatalog/<series>/<leaf>.tif/info.json.

The photographs are stored on their side with an EXIF orientation, which
IIPImage does not follow, so they are turned upright here; the ALTO
coordinates are for the upright page.
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

from . import alto

ROOT = Path(__file__).resolve().parent.parent
SOURCE = ROOT / "data" / "source"
CONFIG = ROOT / "data" / "series.json"

IIIF_BASE = "https://iiif.manuscripta.se/iiif/"
IIIF_FOLDER = "realkatalog"


def image_id(series: str, leaf: str) -> str:
    """The leaf's id on the image server, below IIIF_BASE."""
    return f"{IIIF_FOLDER}/{series}/{leaf}.tif"


def convert(src: Path, dest: Path) -> tuple[int, int]:
    import pyvips  # only this step needs libvips

    im = pyvips.Image.new_from_file(str(src)).autorot()
    if im.hasalpha():
        im = im.flatten(background=[255, 255, 255])
    dest.parent.mkdir(parents=True, exist_ok=True)
    tmp = dest.with_suffix(".tmp.tif")
    im.tiffsave(str(tmp), compression="jpeg", Q=80, tile=True, tile_width=256, tile_height=256, pyramid=True)
    tmp.replace(dest)
    return im.width, im.height


def main(argv: list[str] | None = None) -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--series", action="append", help="only these series (id, e.g. fa)")
    ap.add_argument("--out", type=Path, default=ROOT / "data" / "iiif", help="where to write (default data/iiif)")
    ap.add_argument("--force", action="store_true", help="remake TIFFs that are up to date")
    args = ap.parse_args(argv)

    configs = [c for c in json.loads(CONFIG.read_text()) if not args.series or c["id"] in args.series]
    made = kept = 0
    for cfg in configs:
        sid = cfg["id"]
        for xml in sorted((SOURCE / sid).glob("*.xml")):
            jpg = xml.with_suffix(".jpg")
            if not jpg.exists():
                print(f"  skip {xml.name}: no image", file=sys.stderr)
                continue
            dest = args.out / image_id(sid, xml.stem)
            if dest.exists() and dest.stat().st_mtime >= jpg.stat().st_mtime and not args.force:
                kept += 1
                continue
            size = convert(jpg, dest)
            page = alto.read(xml)
            if size != (page.width, page.height):
                print(f"  warning {xml.stem}: image {size} but ALTO {page.width}x{page.height}", file=sys.stderr)
            made += 1
        print(f"{cfg['signum']}: {args.out / IIIF_FOLDER / sid}")
    print(f"{made} made, {kept} up to date")


if __name__ == "__main__":
    main()
