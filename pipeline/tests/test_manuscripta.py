from pipeline.manuscripta import Manuscripta, shelfmarks


def test_manuscripta_links():
    ms = Manuscripta([
        {"shelfmark": "Fa 5", "url": "u/fa5"},
        {"shelfmark": "Fa 50", "url": "u/fa50"},
        {"shelfmark": "Fa 10:2", "url": "u/fa10-2"},
        {"shelfmark": "Fa 10:1", "url": "u/fa10-1"},
        {"shelfmark": "Fc 2-3", "url": "u/fc2-3"},
        {"shelfmark": "Fe 13 A", "url": "u/fe13A"},
        {"shelfmark": "Fe 13a", "url": "u/fe13a"},
    ])
    urls = lambda *a: [m["url"] for m in ms.links(shelfmarks(*a))]
    assert urls("Fa", 5) == ["u/fa5"]  # not Fa 50
    assert urls("Fa", 10) == ["u/fa10-1", "u/fa10-2"]  # its parts, in order
    assert urls("Fc", 3) == ["u/fc2-3"]  # a range in manuscripta.se
    assert urls("Fe", 12, "", 13) == ["u/fe13A"]  # a range here; "Fe 13a" is another volume
    assert shelfmarks("Fe", 23, "", 23, "a") == ["Fe 23", "Fe 23a"]
