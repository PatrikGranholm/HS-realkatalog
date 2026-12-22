"""Years the material of a volume is from, for the Tid filter.

The year parser is HS-nominalkatalog's (pipeline/years.py there). It knows

  1758                    one year
  1661-63, 1685-1730      a range (short end filled in from the start)
  1700-talet, 1400-t.     a century: 1700-1799
  1690-talet              a decade: 1690-1699
  1500- och 1600-talen    two joined by och, el., &, a hyphen: 1500-1699

and skips accession numbers ("acc. 1972/16", "1961/43"), page and shelfmark
numbers ("s. 1024", "Fa 1024") and counts ("1200 bl.").

A leaf also gives the volume's later history: who bought or gave it, when it
came to or went from the library, books written about it. Those years are
not the material's, so a year is left out

- after a word about the volume's history in the same sentence: "Inköpt på
  Grenanders auktion i Skara 1851", "aflemnades år 1780 till Riksarkivet",
  "Saknad 1955", "Svenska landsmålen, h. 1886";
- when it starts after LATEST (1850): in the F collection these were nearly
  all history, literature or the HTR misreading the century ("1855" for 1655).
"""

from __future__ import annotations

import re

FIRST, LAST = 100, 2029
LATEST = 1850  # later years are not the material's (see above)
TAL_RE = re.compile(r"\b(\d{2}|\d{2,3}0)(?:\s*[-–]?\s*(?:och|o\.|&|el\.|eller|[l1]\.|,|[-–])\s*[-–]?\s*(\d{1,3}0))?"
                    r"\s*(?:[-–]\s*t\.(?!\s?o\.?\s?m)|[-–]?\s*tal(?:et|ets|en|ens)\b)")
RANGE_RE = re.compile(r"\b(1[0-9]{3}|20[0-2][0-9])\s*[-–]\s*(\d{2,4})\b(?!\s*[-–]\s*t)")
YEAR_RE = re.compile(r"\b(1[0-9]{3}|20[0-2][0-9])\b")
# what may stand before a number that is not a year
NOT_YEAR_BEFORE = re.compile(r"(?:\b(?:nr|n:o|no|s|fol|pag|pp|sid|acc|vol|bl)\.?\s*|[:/]"
                             r"|(?<!\d)\d{1,3}\s*[-–]\s*)$", re.I)  # last: end of a page range "s. 835-1071"
# a shelfmark's letters right before the number: "Fa 1024", "F a 12", "D. 1024"
# ("I 1630" is a year: only this catalogue's letters count without a full stop)
SHELF_BEFORE = re.compile(r"(?:^|[^\w])\*?\s*(?:[A-ZÅÄÖ][a-zåäö]?\.|F\s?[a-m]?)\s*(?:\d+\s?[a-z]?\s?,\s?)*$")
# what may follow a number that counts things ("1200 bl.", "1000 daler")
NOT_YEAR_AFTER = re.compile(r"^\s*(?:brev|bl\b|blad|st\b|sidor|s\.|sid|ex\b|exemplar|vol|volymer|ark|"
                            r"nummer|nr|pag|kr\b|kronor|riksdaler|rdr|rd\b|daler|dal\b|mark\b|skilling|-års)", re.I)
ACCESSION_RE = re.compile(r"\b(1[0-9]{3}|20[0-2][0-9])\s*/\s*\d+")  # "1961/43"
# words about the volume's later history, and references to books about it
HISTORY_RE = re.compile(
    r"proveniens|aflemna|avlemna|återkom|återfunn|återköpt|inköpt|köpt|gåva|gåfva|skänkt|förvärva|saknad|påträffad|"
    r"tillhört|tillhörig|flyttad|uttagna|inlagda|auktion|donera|deponer|inkom|katalogiserad|bunden|lagad|konserver|"
    r"restaurer|boklagning|accession|acc\.|utlånad|erhöll|införliva|överlämna|öfverlemna|sänts|insänd|tryckt|"
    r"utg\.|h\. ?\d|s\. ?\d|arkiv för", re.I)
SENTENCE_END = re.compile(r"(?<=[a-zåäö]{3})\.\s")


def full_end(start: int, end: str) -> int:
    """'1661-63' -> 1663, '1698-1702' -> 1702."""
    if len(end) >= 4:
        return int(end)
    return int(str(start)[: 4 - len(end)] + end)


def tal_span(first: str, second: str | None) -> tuple[int, int] | None:
    """The years of a "-talet": "1690" -> 1690-1699, "1700" -> 1700-1799,
    "1780", "90" -> 1780-1799, "16", "1700" -> 1600-1799."""
    if second is None:
        if len(first) < 3:  # "40-talet": which century?
            return None
        a = int(first)
        return a, a + (99 if a % 100 == 0 else 9)
    if len(first) < 3:
        if len(second) < 3 or int(second) % 100:
            return None
        a = int(first) * 100
    else:
        a = int(first)
    b = full_end(a, second) if len(second) < 3 else int(second)
    if b < a:
        return None
    return a, b + (99 if a % 100 == 0 and b % 100 == 0 else 9)


def history(text: str, start: int) -> bool:
    """Is the number at start in a sentence about the volume's later history?"""
    before = SENTENCE_END.split(text[max(0, start - 80):start])[-1]
    return bool(HISTORY_RE.search(before))


def year_mentions(text: str) -> list[tuple[int, int, int, int]]:
    """The years the material is from as written, in order of time: (first year,
    last year, start, end), the last two where it stands in the text."""
    text = ACCESSION_RE.sub(lambda m: " " * len(m[0]), text)
    spans: list[tuple[int, int, int, int]] = []
    taken = [False] * len(text)

    def add(m: re.Match, a: int, b: int, start: int | None = None) -> None:
        start = m.start() if start is None else start
        if any(taken[start:m.end()]):
            return
        # a skipped match still claims its numbers, so the end of a skipped
        # range ("pp. 1002-1044") is not picked up again as a single year
        for i in range(start, m.end()):
            taken[i] = True
        before = text[:start]
        if NOT_YEAR_BEFORE.search(before) or SHELF_BEFORE.search(before) or NOT_YEAR_AFTER.match(text[m.end():]):
            return
        if a > LATEST or history(text, start):
            return
        if FIRST <= a <= b <= LAST and b - a <= 200:
            spans.append((a, b, start, m.end()))

    for m in TAL_RE.finditer(text):
        if span := tal_span(m[1], m[2]):
            add(m, *span)
        elif m[2] and (span := tal_span(m[2], None)):  # "1650 och 1600-talen": the second alone
            add(m, *span, start=m.start(2))
    for m in RANGE_RE.finditer(text):
        a = int(m[1])
        add(m, a, full_end(a, m[2]))
    for m in YEAR_RE.finditer(text):
        add(m, int(m[1]), int(m[1]))

    return sorted(spans)


def years(text: str) -> list[list[int]]:
    """Merged [start, end] intervals of the years the material is from."""
    merged: list[list[int]] = []
    for a, b, _, _ in year_mentions(text):
        if merged and a <= merged[-1][1] + 1:
            merged[-1][1] = max(merged[-1][1], b)
        else:
            merged.append([a, b])
    return merged
