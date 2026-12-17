"""Links from volumes to their descriptions in manuscripta.se.

    python -m pipeline.manuscripta [--source ../manuscripta/data/msDescs]

Reads the TEI files of manuscripta.se's database dump (msDescs/*.xml) and
keeps the manuscripts held by KB (repository place/100040): shelfmark and
URL, as HS-nominalkatalog does. The result, data/links/manuscripta.json, is
committed, so the build does not need the dump.

The build matches a volume by shelfmark: "Fa 5" is "Fa 5"; a volume about a
range, "Fe 12–13", matches each volume in it, as a range in manuscripta.se,
"Fe 19-20", matches each of its volumes; and a volume matches the parts that
manuscripta.se describes on their own: "Fa 10" its "Fa 10:1" to "Fa 10:3",
"Fe 13" its "Fe 13 A" to "Fe 13 C". "Fd 6a" is a volume of its own.
"""

from __future__ import annotations

import argparse
import json
import re
from pathlib import Path
from xml.etree import ElementTree as ET

ROOT = Path(__file__).resolve().parent.parent
LINKS = ROOT / "data" / "links" / "manuscripta.json"
SOURCE = ROOT.parent / "manuscripta" / "data" / "msDescs"

TEI = {"t": "http://www.tei-c.org/ns/1.0"}
KB = "https://www.manuscripta.se/place/100040"


def manuscript(path: Path) -> dict | None:
    """{"shelfmark", "url"} of a KB manuscript, or None."""
    root = ET.parse(path).getroot()
    ident = root.find(".//t:msDesc/t:msIdentifier", TEI)
    if ident is None:
        return None
    repo = ident.find("t:repository", TEI)
    shelfmark = ident.find("t:idno[@type='shelfmark']", TEI)
    url = root.find(".//t:publicationStmt/t:idno[@subtype='Manuscripta']", TEI)
    if repo is None or repo.get("ref") != KB or shelfmark is None or not shelfmark.text or url is None or not url.text:
        return None
    return {"shelfmark": " ".join(shelfmark.text.split()), "url": url.text.strip()}


def key(shelfmark: str) -> str:
    """'Fa 10:1' and 'Fa10:1' -> 'fa10:1'."""
    return re.sub(r"[\s.]+", "", shelfmark).lower()


def shelfmarks(series: str, num: int, suffix: str = "", num2: int | None = None, suffix2: str = "") -> list[str]:
    """The volumes a leaf name is about: Fa + 5 -> Fa 5; Fe 12–13 -> Fe 12,
    Fe 13; Fe 23–23a -> Fe 23, Fe 23a."""
    out = [f"{series} {num}{suffix}"]
    if num2 is not None:
        out += [f"{series} {n}" for n in range(num + 1, num2 + 1)]
        if suffix2:
            out.append(f"{series} {num2}{suffix2}")
    return out


# "Fe 19-20": a range of volumes
RANGE_RE = re.compile(r"(?P<series>\S+)\s+(?P<num>\d+)(?P<suffix>[a-z]?)\s*[-–]\s*(?P<num2>\d+)(?P<suffix2>[a-z]?)")
# "Fe 13 A", "Fe 7 bilaga": a part of a volume, not a volume of its own as "Fe 13a" is
PART_RE = re.compile(r"(?P<volume>\S+\s+\d+[a-z]?)\s+(?:[A-Z]|bilaga)\b.*")


def covers(shelfmark: str) -> set[str]:
    """Keys of the volumes a manuscript in manuscripta.se is, or is a part of:
    'Fa 10:2' -> fa10; 'Fe 19-20' -> fe19, fe20; 'Fe 13 A' -> fe13."""
    if m := RANGE_RE.fullmatch(shelfmark):
        return {key(s) for s in shelfmarks(m["series"], int(m["num"]), m["suffix"], int(m["num2"]), m["suffix2"])}
    if m := PART_RE.fullmatch(shelfmark):
        return {key(m["volume"])}
    return {key(shelfmark.split(":")[0])}


def natural(s: str) -> list:
    return [int(p) if p.isdigit() else p for p in re.split(r"(\d+)", key(s))]


class Manuscripta:
    def __init__(self, manuscripts: list[dict]):
        self.by_volume: dict[str, list[dict]] = {}
        for m in manuscripts:
            for k in covers(m["shelfmark"]):
                self.by_volume.setdefault(k, []).append(m)

    @classmethod
    def load(cls) -> "Manuscripta":
        return cls(json.loads(LINKS.read_text()) if LINKS.exists() else [])

    def links(self, wanted: list[str]) -> list[dict]:
        """[{"label", "url"}] of the manuscripts that are one of the volumes,
        or a part of one ("Fa 10:2" of "Fa 10"), in the order of wanted."""
        out = []
        for s in wanted:
            found = sorted(self.by_volume.get(key(s), []), key=lambda m: natural(m["shelfmark"]))
            out += [{"label": m["shelfmark"], "url": m["url"]} for m in found]
        return list({m["url"]: m for m in out}.values())


def main(argv: list[str] | None = None) -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--source", type=Path, default=SOURCE, help="folder of the dump's msDesc files")
    args = ap.parse_args(argv)
    found = [m for p in sorted(args.source.glob("*.xml")) if (m := manuscript(p))]
    found.sort(key=lambda m: m["url"])
    LINKS.parent.mkdir(parents=True, exist_ok=True)
    LINKS.write_text(json.dumps(found, ensure_ascii=False, indent=1) + "\n")
    print(f"{len(found)} manuscripts at KB -> {LINKS.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
