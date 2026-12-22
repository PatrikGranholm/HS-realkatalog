"""Persons and places of each leaf, from the NER entities (pipeline/ner.py).

The model's PER and LOC entities, with a score of at least MIN_SCORE, are
cleaned and grouped so that one person or place gets one form, however the
leaves (and the HTR) spell it:

  persons  "Olof Rudbeck", "Olao Rudbeck", "Rudbecks"      -> "Rudbeck, Olof"
           "Georgii Stiernhielm", "Stjernhielms"           -> "Stiernhielm, Georg"
           "Carl XI", "Konung Carl XI"                     -> "Carl XI"
  places   "Upsala", "Upsala domkyrka", "Uppsala stads"     -> "Uppsala"
           "Sveriges", "Smålands", "Calmar", "Westergötland" -> "Sverige", "Småland", "Kalmar", "Västergötland"

A person is keyed by surname and forenames, each folded (fold): old and Latin
spellings, a genitive -s and Latin case endings. A surname written alone, or
with initials, goes with the one person of that surname that has forenames, if
there is just one. Places are keyed the same way, after the word for a building
or district ("kyrka", "socken", "stad") is taken off. Each group is shown in
its most frequent form, or in the modern spelling (MODERN) when one is known.

Called by pipeline/build.py; the rules can change without running NER again.
"""

from __future__ import annotations

import re
from collections import Counter, defaultdict

MIN_SCORE = 0.8

# words before a name that are not part of it
TITLES = {"fru", "herr", "hr", "her", "herrs", "konung", "kung", "gref", "gr", "greve", "dr", "jungfru",
          "arkebiskop", "biskop", "domini", "professoris", "af", "av", "extracter", "swenska", "ru", "ta"}
# entities that are not persons: catalogue words, gods and peoples, places, months
NOT_PERSONS = {"holm", "anno", "proveniens", "broveniens", "juli", "juny", "upland", "uplands", "svea", "gud", "gude",
               "gudarna", "runa", "rune", "odens", "thor", "thors", "freya", "frigga", "friggas", "balder", "orig",
               "cat", "cond", "conducteur", "annaler", "janua", "atland", "christo", "salvatoris", "göta", "dal",
               "scholaris", "presti", "ting", "kristen", "maria", "jungfru"}
# words after a name that end it: what is written about the person, or a title of a work
NAME_ENDS = {"aven", "anno", "historia", "saga", "skrifter", "annaler", "inscriptioner", "collectanea",
             "characteristica", "epitome", "copia", "geometrica", "tragoediae", "tagan", "förhistorisk", "förfäder",
             "atland", "svec", "ups", "donations", "underwisning", "suppliente", "annotationskladd", "dombreffs",
             "adelmina", "archimedes", "upsalia", "wester", "tit", "ejusdem", "reckifning", "puuen"}
PARTICLES = {"von", "van", "de", "la", "af"}
ROMAN = re.compile(r"^[IVXL]+$")

# the part of a place entity that names a building or district in the place
PLACE_ENDS = {"kyrka", "kyrkas", "kyrkan", "socken", "stad", "stads", "stift", "län", "domkyrka", "domkyrkan",
              "dom", "donkyrka", "kloster", "klosterkyrka", "kyrkogård", "slott", "storkyrka", "skola", "musei",
              "runstenar", "konsthist", "stiftsbibliotek", "bibliotek", "vittinge", "st", "ribb"}
# entities that are not places: institutions, buildings without a place, words
NOT_PLACES = {"biblioteket", "riksbiblioteket", "proveniens", "st", "g", "slottet", "slott", "kyrkegården",
              "domkyrka", "domkyrkan", "klosterkyrka", "svea", "nordens", "ytter", "runstena", "vårfrukyrka",
              "skeppsholmen", "himinborg", "iduna", "kolastum", "domprosthusets", "helgandsholman"}
NOT_PLACE_RE = re.compile(r"bibliotek|antikvariat|museum|musei", re.I)
# the modern name of a place, for one written in an older spelling
MODERN = {"Upsala": "Uppsala", "Upland": "Uppland", "Helsingland": "Hälsingland", "Helsingeland": "Hälsingland",
          "Holsingland": "Hälsingland", "Gestrikland": "Gästrikland", "Westergötland": "Västergötland",
          "Calmar": "Kalmar", "Gothland": "Gotland", "Gottland": "Gotland", "Strengnäs": "Strängnäs",
          "Wadstena": "Vadstena", "Wallentuna": "Vallentuna", "Westerås": "Västerås", "Sverike": "Sverige",
          "Blekings": "Blekinge", "Skeninge": "Skänninge", "Skenninge": "Skänninge", "Växö": "Växjö",
          "Nerike": "Närke", "Wermeland": "Värmland", "Cronobergs": "Kronoberg", "Kronobergs": "Kronoberg",
          "Bohus": "Bohuslän", "Borgeholm": "Borgholm", "Westeråås": "Västerås", "Vesterås": "Västerås",
          "Wexiö": "Växjö", "Wöxiö": "Växjö"}
# one person under several names: a patronymic or pen name taken for the surname
ALIASES = {"Thomae, Johannes": "Bureus, Johannes Thomae", "Adulruna, Johannes Thomae": "Bureus, Johannes Thomae",
           "Bureus, Johannes": "Bureus, Johannes Thomae"}
# a surname alone goes with the one person of that surname with forenames when
# that person is named so at least this often; one leaf's misreading is not enough
FULL_MIN = 2

WORD = re.compile(r"^[A-ZÅÄÖÆØÜ][a-zåäöæøüéèß]+(?:-[A-ZÅÄÖ][a-zåäöæøüéèß]+)?$")


def fold(word: str) -> str:
    """A word in a form that old and new spellings share: Stjernhjelm and
    Stiernhielm, Biörner and Björner, Calmar and Kalmar, Upsala and Uppsala."""
    w = word.lower().replace("æ", "ae").replace("ß", "ss").replace("é", "e").replace("è", "e")
    w = w.replace("ph", "f").replace("th", "t").replace("w", "v").replace("c", "k").replace("q", "k")
    w = w.replace("j", "i").replace("ä", "e").replace("ø", "ö").replace("dt", "t").replace("ck", "k")
    return re.sub(r"(.)\1+", r"\1", w)


def latin_stem(word: str) -> str:
    """A folded forename without its Latin or genitive ending: Georgii, Georgius,
    Georg -> georg; Olai, Olaus, Olao -> ola; Johannis, Johannes, Johan -> iohan."""
    w = fold(word)
    stem = re.sub(r"(?:ius|ii|us|is|es|ae|um|i|o|e|s)$", "", w) if len(w) >= 4 else w
    return SAME_FORENAME.get(stem, stem)


# Latin and Swedish forms of one forename, as stems
SAME_FORENAME = {"ola": "olof", "olav": "olof", "olaf": "olof"}


# a name as written, with where it starts and ends in the leaf's running text
Mention = tuple[str, int, int]
# each leaf's names, one form each, in order of first mention, with where they stand
Mentions = dict[str, dict[str, list[tuple[int, int]]]]


def entities(ner: dict, label: str) -> list[Mention]:
    return [(e[1], e[3], e[4]) for e in ner.get("ents", []) if e[0] == label and e[2] >= MIN_SCORE]


def where(mention: Mention, words: list[str]) -> tuple[int, int]:
    """Where some of a mention's words stand: "Rudbeck" in "Rudbeck Atland". The
    whole mention, if its text is not the leaf's letter for letter."""
    text, start, end = mention
    if len(text) != end - start:
        return start, end
    first, pos = None, 0
    for w in words:
        i = text.find(w, pos)
        if i < 0:
            return start, end
        first = i if first is None else first
        pos = i + len(w)
    return (start, end) if first is None else (start + first, start + pos)


# ---------- persons ----------

def name_words(text: str) -> list[str] | None:
    """The words of a person's name, without titles before it and what follows
    it; None for what is no person's name."""
    words = [w for w in re.split(r"[\s„\"]+", text.replace(".", ". ").strip()) if w and w not in {"&", "::", ":"}]
    while words and words[0].lower().rstrip(".") in TITLES:
        words = words[1:]
    out: list[str] = []
    for w in words:
        if w.lower() in NAME_ENDS:
            break
        out.append(w)
    if not out or len(out) > 4 or out[0].lower() in PARTICLES:
        return None
    if len(out) == 1 and (out[0].lower() in NOT_PERSONS or len(out[0]) <= 3):
        return None
    for w in out:
        if not (WORD.match(w) or ROMAN.match(w) or w in PARTICLES or re.fullmatch(r"[A-ZÅÄÖ]\.?", w)):
            return None
    return out


def is_initial(w: str) -> bool:
    return bool(re.fullmatch(r"[A-ZÅÄÖ]\.?", w)) or (len(w) <= 3 and w.endswith("."))


class Persons:
    """One form per person over all leaves."""

    def __init__(self, forenames: set[str]):
        self.forenames = {latin_stem(f) for f in forenames}  # forenames seen, folded and stemmed
        self.surnames: Counter[str] = Counter()
        self.seen: list[tuple[str, tuple[str, ...], list[str]]] = []  # (surname key, forename keys, words)

    def split(self, words: list[str]) -> tuple[str, list[str], list[str]] | None:
        """(surname, forenames, particles) of a name, or None for a lone forename.
        A regnal name ("Carl XI") is whole as its surname."""
        if len(words) >= 2 and ROMAN.match(words[-1]):
            return " ".join(words), [], []
        names = [w for w in words if w not in PARTICLES]
        if len(names) == 1 and latin_stem(names[0]) in self.forenames:
            return None
        return names[-1], names[:-1], [w for w in words if w in PARTICLES]

    def surname_key(self, surname: str) -> str:
        return " ".join(fold(w) for w in surname.split())


def person_mentions(ner: dict) -> list[Mention]:
    """The PER entities, two persons written together split: "Elias Brenner & Johan Leitz"."""
    return [(p, *where(m, [p])) for m in entities(ner, "PER") for p in re.split(r"\s+(?:&|och)\s+", m[0])]


def forename_words(texts: list[str]) -> set[str]:
    """Folded words written before another capitalised word in a name more
    often than last in one: the forenames of the leaves, which alone are no
    person to filter by ("Brenner" in "Elias Brenner Johan Leitz" is not one)."""
    first: Counter[str] = Counter()
    last: Counter[str] = Counter()
    for t in texts:
        names = [w for w in name_words(t) or [] if w not in PARTICLES and not ROMAN.match(w) and not is_initial(w)]
        first.update(latin_stem(w) for w in names[:-1])
        last.update(latin_stem(w) for w in names[-1:])
    return {w for w, n in first.items() if n > last[w]}


COMMON_FORENAMES = {"johan", "iohanes", "iohanis", "iohan", "ioh", "karl", "kar", "sven", "erik", "georg", "nils",
                    "anders", "andreas", "olof", "olaus", "petrus", "peder", "magnus", "lars", "laurentius",
                    "gustaf", "iakob", "ian", "gunar", "daniel", "samuel", "martin", "matias", "mats", "per",
                    "anna", "maria", "birgita", "kristina", "elisabet", "margareta", "eva", "henrik", "fredrik",
                    "anika", "laurent", "kristne", "biörn"}


def resolve_persons(leaves: dict[str, dict]) -> dict[str, list[str]]:
    """Each leaf's persons, one form each, in order of first mention."""
    return {leaf: list(names) for leaf, names in locate_persons(leaves).items()}


def locate_persons(leaves: dict[str, dict]) -> Mentions:
    """Each leaf's persons, and where in its text they are named."""
    forenames = set(COMMON_FORENAMES)
    forenames |= forename_words([t for ner in leaves.values() for t, _, _ in person_mentions(ner)])
    p = Persons(forenames)

    # names on the leaves, as (surname key, forenames) with their written words
    found: dict[str, list[tuple[str, tuple[str, ...], tuple[str, ...], list[str], tuple[int, int]]]] = {}
    surname_forms: dict[str, Counter[str]] = defaultdict(Counter)
    for leaf, ner in leaves.items():
        out = []
        for m in person_mentions(ner):
            words = name_words(m[0])
            parts = p.split(words) if words else None
            if not parts:
                continue
            surname, fore, particles = parts
            key = p.surname_key(surname)
            if key in NOT_PERSONS:
                continue
            initials = tuple(w[0] for w in fore if is_initial(w))
            full = tuple(latin_stem(w) for w in fore if not is_initial(w))
            out.append((key, full, initials, [*fore, *particles, surname], where(m, words)))
            surname_forms[key][surname] += 1
        found[leaf] = out

    # a genitive or Latin surname goes with the plain one: Hadorphs, Verelii -> Hadorph, Verelius
    keys = set(surname_forms)
    def base(key: str) -> str:
        for k in (key[:-1] if key.endswith("s") else None,
                  re.sub(r"i?i$", "ius", key) if key.endswith("i") else None,
                  re.sub(r"ei$", "eus", key) if key.endswith("ei") else None,
                  re.sub(r"(?:ens|ei|eus|ius)$", "eus", key)):
            if k and k != key and k in keys:
                return k
        return key
    canon = {k: base(k) for k in keys}

    # the persons of each surname that have forenames, by their forename keys
    full_forms: dict[tuple[str, tuple[str, ...]], Counter[str]] = defaultdict(Counter)
    for out in found.values():
        for key, full, _, words, _ in out:
            if full:
                full_forms[(canon[key], full)][" ".join(w for w in words[:-1])] += 1
    by_surname: dict[str, list[tuple[str, ...]]] = defaultdict(list)
    for s, f in full_forms:
        by_surname[s].append(f)

    def person(key: str, full: tuple[str, ...], initials: tuple[str, ...]) -> tuple[str, tuple[str, ...]]:
        if full:
            # forenames that start the wider form of one person go with it: Johan -> Johan Fredrik
            return key, full
        wanted = "".join(fold(i)[0] for i in initials)
        options = [f for f in by_surname.get(key, [])
                   if sum(full_forms[(key, f)].values()) >= FULL_MIN and "".join(x[0] for x in f).startswith(wanted)]
        return (key, options[0]) if len(options) == 1 else (key, ())

    surname_names: dict[str, str] = {}
    for key in set(canon.values()):
        forms = Counter({f: n for k, c in surname_forms.items() if canon[k] == key for f, n in c.items()})
        plain = [f for f in forms if fold(f) == key] or list(forms)  # the nominative, as written most often
        surname_names[key] = max(plain, key=lambda f: (forms[f], f))

    def label(key: str, full: tuple[str, ...], initials: tuple[str, ...]) -> str:
        name = surname_names[key]
        if " " in name:  # a regnal name
            return name
        if full:
            fore = full_forms[(key, full)].most_common(1)[0][0]
            return f"{name}, {fore}"
        return f"{name}, {' '.join(i if i.endswith('.') else i + '.' for i in initials)}" if initials else name

    result = {}
    for leaf, out in found.items():
        names: dict[str, list[tuple[int, int]]] = {}
        for key, full, initials, _, span in out:
            k, f = person(canon[key], full, initials)
            n = label(k, f, () if f else initials)
            n = ALIASES.get(n, n)
            names.setdefault(n, []).append(span)
        result[leaf] = names
    return result


# ---------- places ----------

def place_parts(text: str) -> list[str]:
    """The place names of a LOC entity: without the building or district after
    the name, and two places written together split ("Öland Gotland")."""
    words = [w for w in text.replace(".", " ").split() if w]
    while len(words) > 1 and fold(words[-1]) in {fold(w) for w in PLACE_ENDS}:
        words = words[:-1]
    if not words or NOT_PLACE_RE.search(text) or fold(" ".join(words)) in {fold(w) for w in NOT_PLACES}:
        return []
    if not all(WORD.match(w) or w.lower() in {"st", "s:t"} for w in words):
        return []
    return [" ".join(words)]


def resolve_places(leaves: dict[str, dict]) -> dict[str, list[str]]:
    """Each leaf's places, one form each, in order of first mention."""
    return {leaf: list(names) for leaf, names in locate_places(leaves).items()}


def locate_places(leaves: dict[str, dict]) -> Mentions:
    """Each leaf's places, and where in its text they are named."""
    found = {leaf: [(p, m) for m in entities(ner, "LOC") for p in place_parts(m[0])] for leaf, ner in leaves.items()}
    forms: Counter[str] = Counter(p for ps in found.values() for p, _ in ps)
    key = lambda p: " ".join(fold(w) for w in MODERN.get(p, p).split())
    keys = {key(p) for p in forms}
    # two places in one entity, each known alone: "Öland Gotland", "Östergöland Småland"
    def split(p: str) -> list[str]:
        ws = p.split()
        return ws if len(ws) == 2 and all(key(w) in keys for w in ws) else [p]
    found = {leaf: [(q, where(m, q.split())) for p, m in ps for q in split(p)] for leaf, ps in found.items()}
    forms = Counter(p for ps in found.values() for p, _ in ps)
    # a genitive goes with the place: Sveriges, Ölands, Linköpings -> Sverige, Öland, Linköping
    keys = {key(p) for p in forms}
    canon = lambda p: key(p)[:-1] if key(p).endswith("s") and key(p)[:-1] in keys else key(p)
    groups: dict[str, Counter[str]] = defaultdict(Counter)
    for p, n in forms.items():
        groups[canon(p)][p] += n
    def name(k: str) -> str:
        c = groups[k]
        modern = [MODERN[p] for p in c if p in MODERN]
        if modern:
            return modern[0]
        plain = [p for p in c if key(p) == k] or list(c)
        # the most frequent; of as frequent, one without old letters (w, åå)
        best = max(plain, key=lambda p: (c[p], not re.search(r"[Ww]|åå|ph|^C", p), p))
        return " ".join(MODERN.get(w, w) for w in best.split())  # "Gamla Upsala" -> "Gamla Uppsala"
    names = {k: name(k) for k in groups}
    result = {}
    for leaf, ps in found.items():
        out: dict[str, list[tuple[int, int]]] = {}
        for p, span in ps:
            out.setdefault(names[canon(p)], []).append(span)
        result[leaf] = out
    return result
