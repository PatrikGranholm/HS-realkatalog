from pipeline.entities import fold, latin_stem, name_words, place_parts, resolve_persons, resolve_places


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
