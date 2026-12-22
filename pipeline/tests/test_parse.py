from pathlib import Path

from pipeline import alto
from pipeline.parse import join_lines, join_text, line_spans, parse_name, read_fields, signum

SOURCE = Path(__file__).resolve().parents[2] / "data" / "source" / "fa"


def test_parse_name():
    n = parse_name("fa-003_002")
    assert (n.series, n.num, n.suffix, n.leaf, n.volume_id) == ("fa", 3, "", 2, "fa-003")
    head = parse_name("fa")
    assert (head.series, head.num, head.leaf, head.volume_id) == ("fa", None, 1, None)
    assert parse_name("fa-014a_001").volume_id == "fa-014a"
    assert parse_name("fd_002").volume_id is None and parse_name("fd_002").leaf == 2
    r = parse_name("fe-012-013_001")
    assert (r.num, r.num2, r.volume_id) == (12, 13, "fe-012-013")
    assert parse_name("fm-058-059").leaf == 1
    assert parse_name("fe-023-023a_001").volume_id == "fe-023-023a"
    assert parse_name("IMG_0407") is None
    b = parse_name("a-014_002_Berch")
    assert (b.series, b.num, b.leaf, b.label, b.volume_id) == ("a", 14, 2, "Berch", "a-014")
    assert parse_name("a-014_002").label == ""


def test_signum():
    assert signum("Fa", 5) == "Fa 5"
    assert signum("Fa", 14, "a") == "Fa 14a"
    assert signum("Fa", None) == "Fa"
    assert signum("Fe", 12, "", 13) == "Fe 12–13"
    assert signum("Fe", 23, "", 23, "a") == "Fe 23–23a"


def test_heading_misread_by_htr():
    # the shelfmark line as the HTR reads it; only the volume's number counts
    for line in ["T. a. 1.", "P. 8. 1", "§. ex. 1.", "§. 1.", "E. A. 1", "F.a. 1."]:
        assert read_fields([line, "Title."], 1).heading_line == 0, line
    assert read_fields(["T. a. 2.", "Title."], 1).heading_line is None
    # under a page number or a stray word; an older number before the present one
    assert read_fields(["49.", "F. d. 9. Miscellania Etymologica."], 9).title == "Miscellania Etymologica."
    assert read_fields(["Collectama.", "F. b. 14."], 14).heading_line == 1
    f = read_fields(["F. e. 6. 18. Fragmenta Historica."], 18)
    assert (f.heading_line, f.title) == (0, "Fragmenta Historica.")
    assert read_fields(["F. 8. 17. 19, 20.", "Calendarium Runicum."], 19).title == "Calendarium Runicum."
    assert read_fields(["T. h. 1.10.", "Monumenta Sveo-Gothica."], 1, num2=10).title == "Monumenta Sveo-Gothica."


def test_heading_with_title_and_page_number():
    f = read_fields(["F.a. 5. Rum häfd eller Monumenta Runica. 8.", "Stenarne äro"], 5)
    assert (f.heading_line, f.title) == (0, "Rum häfd eller Monumenta Runica. 8.")
    f = read_fields(["45", "F. a. 13.", "Johannes Bureus, Lexicon Gothicum."], 13, typed=False)
    assert (f.heading_line, f.author, f.title) == (1, None, "Johannes Bureus, Lexicon Gothicum.")


def test_author_on_typed_leaf():
    f = read_fields(["P. a. 2", "Burerens, Johannes Thomae", "Nattivitotebok. Original."], 2, typed=True)
    assert (f.author, f.title) == ("Burerens, Johannes Thomae", "Nattivitotebok. Original.")


def test_title_runs_on_to_next_line():
    f = read_fields(["T. a. 1.", "J. Th. Burei Monumenta Runica, eller", "Uplandz Runa Häfd. 4o.", "Stenarnas"], 1)
    assert f.title == "J. Th. Burei Monumenta Runica, eller Uplandz Runa Häfd. 4o."
    f = read_fields(["F. a. 11. Burerunor. 8.o", "En kladd"], 11)
    assert f.title == "Burerunor. 8.o"


def test_join_text():
    assert join_text(["hwar¬", "wid följer", "", "en"]) == "hwarwid följer en"
    assert join_text(["Vitterhets-", "akademien 1834-", "36"]) == "Vitterhetsakademien 1834- 36"


def test_line_spans():
    lines = ["Bref från Upp¬", "", " sala 1661", "och Kalmar"]
    text, at = join_lines(lines)
    assert text == "Bref från Uppsala 1661 och Kalmar" and len(at) == len(text)
    def written(name):
        start = text.index(name)
        return [lines[i][a:b] for i, a, b in line_spans(at, start, start + len(name))]
    assert written("Uppsala") == ["Upp", "sala"]  # a word broken between lines
    assert written("1661 och") == ["1661", "och"]
    assert written("Kalmar") == ["Kalmar"]


def test_read_alto():
    page = alto.read(SOURCE / "fa-001_001.xml")
    assert (page.width, page.height) == (3024, 4032)
    first = page.lines[0]
    assert first.text == "F. a. I."
    assert len(first.words) == 3 and first.polygon
    assert page.software == "htrflow 0.2.6"
    assert "Riksarkivet/trocr-base-handwritten-hist-swe-2" in page.models
    assert "Riksarkivet/swedish-lion-trocr-large-handwritten-char" in page.models
    # the plain text written next to the ALTO has the same lines
    txt = (SOURCE / "fa-001_001.txt").read_text().splitlines()
    assert [l.text for l in page.lines] == txt
