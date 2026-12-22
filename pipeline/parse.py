"""Leaf names and the fields read from a leaf's HTR text.

A leaf is one photographed sheet of the loose-leaf catalogue. Its file name
says where it belongs: ``fa-003_002`` is the second leaf about volume
Fa 3, ``fe-012-013_001`` a leaf about Fe 12–13 together, and ``fa`` or
``fd_002`` a leaf that heads the series. A word after the leaf number says
what else the leaf is: ``a-014_002_Berch`` is a leaf of Berch's older catalogue
kept with A 14's. The shelfmark written at the top of
the leaf ("F. a. 3.") is taken from the file name, since the HTR often
misreads it ("T. a. 1.", "P. 8. 4.", "§. ex. 3.").
"""

from __future__ import annotations

import re
from dataclasses import dataclass

NAME_RE = re.compile(
    r"^(?P<series>[a-zåäö]+)"
    r"(?:-(?P<num>\d{1,4})(?P<suffix>[a-z]?)(?:-(?P<num2>\d{1,4})(?P<suffix2>[a-z]?))?)?"
    r"(?:_(?P<leaf>\d{1,3})(?:_(?P<label>[A-Za-zÅÄÖåäö]+))?)?$"
)


@dataclass(frozen=True)
class LeafName:
    stem: str
    series: str  # "fa"
    num: int | None  # volume number; None for a leaf heading the series
    suffix: str  # "a" in Fa 14a
    leaf: int  # 1-based leaf number within the volume (or the series' heading)
    num2: int | None = None  # last volume of a range: 13 in Fe 12–13
    suffix2: str = ""
    label: str = ""  # "Berch": the leaf is not one of the realkatalog's own

    @property
    def volume_id(self) -> str | None:
        if self.num is None:
            return None
        vid = f"{self.series}-{self.num:03d}{self.suffix}"
        return vid if self.num2 is None else f"{vid}-{self.num2:03d}{self.suffix2}"


def parse_name(stem: str) -> LeafName | None:
    m = NAME_RE.match(stem)
    if not m:
        return None
    num, num2 = m["num"], m["num2"]
    return LeafName(
        stem=stem,
        series=m["series"],
        num=int(num) if num else None,
        suffix=m["suffix"] or "",
        leaf=int(m["leaf"] or 1),
        num2=int(num2) if num2 else None,
        suffix2=m["suffix2"] or "",
        label=m["label"] or "",
    )


def signum(series_signum: str, num: int | None, suffix: str = "", num2: int | None = None, suffix2: str = "") -> str:
    """"Fa" + 5 -> "Fa 5"; a range: "Fe 12–13", "Fe 23–23a"."""
    if num is None:
        return series_signum
    one = f"{series_signum} {num}{suffix}"
    return one if num2 is None else f"{one}–{num2}{suffix2}"


# One or two short tokens of letters or signs, then the volume number:
# "F. a. 5.", "F.a. 5.", "§. ex. 3.", "P. 8. 4." (the 8 a misread a), "§. 8.".
_TOKEN = r"(?:[^\s\d]{1,2}|\d(?=\.))\.?"
# An older number may stand before the present one ("F. e. 6. 18.", "T. ex. 18. 21"),
# and a range may follow it ("F. 8. 17. 19, 20.").
# "Cap. Holm. A 14.": the older form of KB's shelfmarks
HEADING_RE = re.compile(
    rf"^\s*(?:Cap\.?\s*Holm\.?\s*)?(?:{_TOKEN}\s*){{1,2}}(?:\d{{1,4}}[a-z]?[.,:]?\s+)?(?P<num>\d{{1,4}})(?P<suffix>[a-z]?)\b"
    r"(?:\s*[-–,]\s*\d{1,4}[a-z]?\b)?[.:,]?\s*"
)
PAGE_NO_RE = re.compile(r"^\s*\d{1,4}\.?\s*$")
# "Bureus, Johannes Thomae", "Wollin, Lars": a name heading on a typed leaf
AUTHOR_RE = re.compile(r"^[A-ZÅÄÖ][^,\d]{1,40}, [A-ZÅÄÖ][^,\d]{1,50}$")
SOFT_HYPHEN = "¬"
# a word broken at the line end: "¬" (TrOCR) or "-" after a letter (dots.mocr on typed leaves)
BREAK_RE = re.compile(r"(?:¬|(?<=[^\W\d_])-)$")
# where a title ends: a full stop, or the format ("4o", "8.o", "4to", "80" for 8o)
TITLE_END_RE = re.compile(r"(?:[.!?)]|\b(?:\d{1,2}\.?(?:o|to|vo)|4|8|12|80|Fol))$")


@dataclass
class Fields:
    heading_line: int | None  # index of the line with the shelfmark
    title: str | None
    author: str | None


def _clean(s: str) -> str:
    return BREAK_RE.sub("", s.rstrip()).strip()


# a line before the title that is not one: mostly figures ("1714 1656 Ups.", an
# accession number), or too short ("a.", "neg.")
NOT_TITLE_RE = re.compile(r"^\W*\w{0,4}\W*$")


def _not_title(s: str) -> bool:
    chars = re.sub(r"\s", "", s)
    return bool(NOT_TITLE_RE.match(s)) or sum(c.isdigit() for c in chars) >= 0.25 * len(chars)


def read_fields(lines: list[str], num: int | None, typed: bool | None = None, num2: int | None = None,
                suffix: str = "") -> Fields:
    """Find the shelfmark line and the title (and author on typed leaves).

    Only a heading whose number is the volume's counts, so a stray number on
    the first line is not taken for the shelfmark. Typed leaves put the author
    on a line of its own ("Bureus, Johannes Thomae"); on the older handwritten
    leaves a comma line is author and title together, so the author is looked
    for only on typed leaves (or when it is not known which kind a leaf is).
    A title that runs on without a full stop takes the next line too.
    """
    heading = None
    rest: list[str] = []
    # the heading may stand under a page number, stray words or accession notes
    for i, text in enumerate(lines[:8]):
        m = HEADING_RE.match(text)
        if num is not None and m and int(m["num"]) == num:
            heading = i
            remainder = text[m.end():].strip()
            if suffix and not m["suffix"]:  # the volume's letter apart: "A 14 a."
                remainder = re.sub(rf"^{suffix}\b[.:,]?\s*", "", remainder)
            if num2 is not None:  # the end of a range: "T. h. 1.10." is Fh 1–10
                remainder = re.sub(rf"^[-–,.]?\s*{num2}[a-z]?\b[.:,]?\s*", "", remainder)
            rest = ([remainder] if remainder else []) + lines[i + 1:]
            break
    if heading is None:
        rest = [l for l in lines if not PAGE_NO_RE.match(l)]
    rest = [l.strip() for l in rest if _clean(l)]
    if heading is not None:
        while len(rest) > 1 and _not_title(_clean(rest[0])):
            rest.pop(0)

    author = None
    if rest and typed is not False and len(rest[0]) <= 50 and AUTHOR_RE.match(_clean(rest[0]).rstrip(".")):
        author = _clean(rest.pop(0)).rstrip(".")
    title = None
    if rest:
        first = _clean(rest[0])
        title = join_text(rest[:2]) if len(rest) > 1 and not TITLE_END_RE.search(first) else first
    return Fields(heading_line=heading, title=title, author=author)


def join_lines(lines: list[str]) -> tuple[str, list[tuple[int, int] | None]]:
    """Lines as running text, words broken with "¬" (or "-" after a letter) joined
    again; and where each character stands, as (line, character in the line),
    or None for a space put between two lines."""
    out = ""
    at: list[tuple[int, int] | None] = []
    for i, line in enumerate(lines):
        lead = len(line) - len(line.lstrip())
        line = line.strip()
        if not line:
            continue
        if BREAK_RE.search(out):
            out = BREAK_RE.sub("", out)
            at = at[:len(out)]
        elif out:
            out += " "
            at.append(None)
        out += line
        at += [(i, lead + c) for c in range(len(line))]
    out = BREAK_RE.sub("", out)
    return out, at[:len(out)]


def join_text(lines: list[str]) -> str:
    return join_lines(lines)[0]


def line_spans(at: list[tuple[int, int] | None], start: int, end: int) -> list[list[int]]:
    """A stretch of the running text on its lines: [[line, from, to], ...], one
    for each line it is on."""
    spans: list[list[int]] = []
    for place in at[start:end]:
        if place is None:
            continue
        line, c = place
        if spans and spans[-1][0] == line:
            spans[-1][2] = c + 1
        else:
            spans.append([line, c, c + 1])
    return spans
