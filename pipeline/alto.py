"""Read the lines and words of an ALTO v4 file written by htrflow."""

from __future__ import annotations

import xml.etree.ElementTree as ET
from dataclasses import dataclass, field
from pathlib import Path

NS = {"a": "http://www.loc.gov/standards/alto/ns-v4#"}


@dataclass
class Word:
    x: int
    w: int
    text: str


@dataclass
class Line:
    id: str
    box: tuple[int, int, int, int]  # x, y, width, height in page pixels
    polygon: list[tuple[int, int]]
    text: str
    words: list[Word] = field(default_factory=list)


@dataclass
class Page:
    width: int
    height: int
    lines: list[Line]
    software: str | None = None
    models: list[str] = field(default_factory=list)


def _int(el: ET.Element, attr: str) -> int:
    return round(float(el.get(attr, "0")))


def read(path: Path) -> Page:
    root = ET.parse(path).getroot()
    page = root.find(".//a:Page", NS)
    if page is None:
        raise ValueError(f"{path}: no <Page>")

    lines: dict[str, Line] = {}
    for tl in page.iterfind(".//a:TextLine", NS):
        poly_el = tl.find("a:Shape/a:Polygon", NS)
        points = []
        if poly_el is not None:
            for pair in poly_el.get("POINTS", "").split():
                x, y = pair.split(",")
                points.append((round(float(x)), round(float(y))))
        words = [
            Word(_int(s, "HPOS"), _int(s, "WIDTH"), s.get("CONTENT", ""))
            for s in tl.iterfind("a:String", NS)
        ]
        lines[tl.get("ID", "")] = Line(
            id=tl.get("ID", ""),
            box=(_int(tl, "HPOS"), _int(tl, "VPOS"), _int(tl, "WIDTH"), _int(tl, "HEIGHT")),
            polygon=points,
            text=" ".join(w.text for w in words if w.text),
            words=words,
        )

    # reading order, when given; else document order
    order = [r.get("REF", "") for r in root.iterfind(".//a:ReadingOrder//a:ElementRef", NS)]
    ordered = [lines[i] for i in order if i in lines]
    ordered += [l for i, l in lines.items() if i not in set(order)]

    software = root.findtext(".//a:processingSoftware/a:softwareName", namespaces=NS)
    version = root.findtext(".//a:processingSoftware/a:softwareVersion", namespaces=NS)
    models = []
    for settings in root.iterfind(".//a:processingStepSettings", NS):
        for row in (settings.text or "").splitlines():
            key, _, value = row.strip().partition(":")
            if key == "model" and value.strip():
                models.append(value.strip())

    return Page(
        width=_int(page, "WIDTH"),
        height=_int(page, "HEIGHT"),
        lines=ordered,
        software=f"{software} {version}" if software and version else software,
        models=models,
    )
