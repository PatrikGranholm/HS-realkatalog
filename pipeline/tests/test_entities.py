from pipeline.entities import fold, latin_stem, locate_persons, locate_places, name_words, place_parts, resolve_persons, resolve_places


def leaves(**ents: list[tuple[str, str]]) -> dict:
    """NER results as pipeline/ner.py writes them, one leaf per keyword."""
    return {leaf: {"ents": [[label, text, 0.99, 0, 0] for label, text in es]} for leaf, es in ents.items()}


def test_fold_old_spellings():
    assert fold("Stjernhjelm") == fold("Stiernhielm")
    assert fold("Biörner") == fold("Björner")
    assert fold("Calmar") == fold("Kalmar")
    assert fold("Upsala") == fold("Uppsala")
    assert latin_stem("Georgii") == latin_stem("Georgius") == latin_stem("Georg")


def test_name_words():
    assert name_words("herr Birger Lundell") == ["Birger", "Lundell"]
    assert name_words("Stiernhielms Archimedes") == ["Stiernhielms"]
    assert name_words("Holm") is None  # "Cod. Holm."
    assert name_words("Joh") is None  # too short to tell
    assert name_words("Georg Fd10c Bruno") is None


def test_one_form_per_person():
    p = resolve_persons(leaves(
        a=[("PER", "Georg Stiernhielm"), ("PER", "Stjernhielms")],
        b=[("PER", "Georgii Stiernhielm"), ("PER", "Olof Rudbeck")],
        c=[("PER", "Rudbecks"), ("PER", "Olao Rudbeck"), ("PER", "Olof Rudbeck")],
        d=[("PER", "Carl"), ("PER", "Konung Carl XI"), ("PER", "Elias Brenner & Johan Leitz")],
    ))
    assert p["a"] == ["Stiernhielm, Georg"]
    assert p["b"] == ["Stiernhielm, Georg", "Rudbeck, Olof"]
    assert p["c"] == ["Rudbeck, Olof"]  # a surname alone goes with the one full name
    assert p["d"] == ["Carl XI", "Brenner, Elias", "Leitz, Johan"]  # a lone forename is no person


def test_common_forename_alone_is_no_person():
    assert resolve_persons(leaves(a=[("PER", "Björns"), ("PER", "Björn Hallström")]))["a"] == ["Hallström, Björn"]
    assert resolve_persons(leaves(a=[("PER", "Björns")]))["a"] == []


def test_surname_alone_needs_the_full_name_twice():
    p = resolve_persons(leaves(a=[("PER", "Nescher")], b=[("PER", "Trolman Nescher"), ("PER", "Nescher")]))
    assert p["a"] == ["Nescher"]


def test_places():
    assert place_parts("Uppsala domkyrka") == ["Uppsala"]
    assert place_parts("Kungliga Biblioteket") == []
    p = resolve_places(leaves(
        a=[("LOC", "Upsala"), ("LOC", "Sveriges"), ("LOC", "Sverige")],
        b=[("LOC", "Uppsala stads"), ("LOC", "Calmar"), ("LOC", "Öland Gotland"), ("LOC", "Öland"), ("LOC", "Gotland")],
    ))
    assert p["a"] == ["Uppsala", "Sverige"]
    assert p["b"] == ["Uppsala", "Kalmar", "Öland", "Gotland"]


def test_where_names_stand():
    text = "herr Olof Rudbeck och Elias Brenner i Upsala domkyrka, Öland Gotland. Rudbecks Atland. Öland, Gotland"
    def ent(label, t, nth=0):
        start = text.index(t, nth)
        return [label, t, 0.99, start, start + len(t)]
    ner = {"a": {"ents": [
        ent("PER", "herr Olof Rudbeck och Elias Brenner"), ent("PER", "Rudbecks Atland"),
        ent("LOC", "Upsala domkyrka"), ent("LOC", "Öland Gotland"), ent("LOC", "Öland", 80), ent("LOC", "Gotland", 80),
    ]}, "b": {"ents": [["PER", "Olof Rudbeck", 0.99, 0, 12]]}}
    written = lambda names: {n: [text[a:b] for a, b in spans] for n, spans in names.items()}
    assert written(locate_persons(ner)["a"]) == {"Rudbeck, Olof": ["Olof Rudbeck", "Rudbecks"], "Brenner, Elias": ["Elias Brenner"]}
    assert written(locate_places(ner)["a"]) == {"Uppsala": ["Upsala"], "Öland": ["Öland", "Öland"], "Gotland": ["Gotland", "Gotland"]}
