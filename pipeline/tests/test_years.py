from pipeline.years import year_mentions, years


def test_years_ranges_centuries():
    assert years("Brev 1758 och 1760") == [[1758, 1758], [1760, 1760]]
    assert years("Handlingar 1661-63") == [[1661, 1663]]
    assert years("Afskrifter på 1640-talet") == [[1640, 1649]]
    assert years("bref från 1500- och 1600-talen") == [[1500, 1699]]


def test_not_years():
    assert years("s. 1024") == []
    assert years("Fa 1024") == []
    assert years("1200 bl.") == []
    assert years("Acc. 1961/43") == []


def test_history_years_left_out():
    assert years("Bref af år 1506. Inköpt på Grenanders auktion i Skara 1851.") == [[1506, 1506]]
    assert years("Runstenar, 1670. Aflemnades år 1780 till Riksarkivet.") == [[1670, 1670]]
    assert years("Carl Gustafs dröm, å 1855") == []  # the HTR's 1655
    assert years("I 1630 skrefs") == [[1630, 1630]]


def test_where_years_stand():
    text = "Bref 1661-63, från 1500- och 1600-talen, 1662. Inköpt 1780."
    assert [(a, b, text[i:j]) for a, b, i, j in year_mentions(text)] == [
        (1500, 1699, "1500- och 1600-talen"), (1661, 1663, "1661-63"), (1662, 1662, "1662")]
