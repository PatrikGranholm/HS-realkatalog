# Handskriftssamlingens realkatalog – sökbar

A search app for the *realkatalog* of KB's manuscript collection: a loose-leaf
catalogue ordered by shelfmark, in which each leaf describes one volume. The older
leaves are handwritten and the later ones typed. The leaves have been photographed with a
mobile phone (the images are not KB's official digitisation, and the app says so) and
read with [htrflow](https://github.com/AI-Riksarkivet/htrflow) (Riksarkivet's
`yolo26s-handwritten-lines-2` for lines, `trocr-base-handwritten-hist-swe-2` for text). Each
line was then read again with `swedish-lion-trocr-large-handwritten-char`, keeping htrflow's
text where that model gave none (the run of 21 December 2026).
The app shows each leaf with deep zoom from the IIIF server at
[manuscripta.se](https://www.manuscripta.se), with the HTR lines and the matched words drawn on the
image. It is built along the lines of HS-nominalkatalog and shares its look (after Libris):
the green bar, Inter, a filter column, and the same colour tokens in `web/src/style.css`.

The app is published at <https://patrikgranholm.github.io/HS-realkatalog/>.

So far it covers the F collection, series **Fa–Fm** (Fa, Fb, Fc, Fd, Fe, Ff, Fg, Fh, Fi, Fl, Fm):
355 leaves describing 235 volumes.

```
data/source/<series>/                leaves as photographed: .jpg (not in git), ALTO .xml, .txt (htrflow)
data/source/<series>/page_class.tsv  page classifier: TEXT_HW = handwritten
data/series.json                     which series to build, with signum and title
data/links/manuscripta.json          KB's manuscripts in manuscripta.se (pipeline/manuscripta.py)

pipeline/ (Python)                   web/ (Vite + TypeScript + Tailwind, static)
  alto.py   ALTO v4 -> lines, words,    MiniSearch (fuzzy, prefix, diacritic folding)
            polygons                    OpenSeadragon, HTR lines as SVG polygons
  parse.py  leaf names, shelfmark line, browse series and volumes, leaf by leaf
            title, author
  build.py  web data (images from IIIF,
            or local with --images local)
  iiif.py   upright pyramid TIFFs for
            iiif.manuscripta.se
  manuscripta.py  links to manuscripta.se
  ner.py    KB-BERT NER on the text
            (data/ner/, kept in git)
  entities.py  persons and places,
            one form each
  years.py  the years the material is from
```

## Data

- **Leaf names** give the place in the catalogue: `fa-003_002` is leaf 2 about volume
  Fa 3. `fe-012-013_001` is a leaf about Fe 12–13 together. `fa`, or `fd_001` to `fd_004`,
  are the leaves that head the series. Leaf numbers can have gaps (Fg 1 has `_001` and `_005`),
  so the app counts each leaf's position instead. The shelfmark comes from the file name
  because the HTR often misreads the one written on the leaf ("T. a. 1.", "P. 8. 4.").
  The shelfmark line is still recognised and set apart from the text when its number is the
  volume's own.
- **Title and author** are taken from the first lines after the shelfmark. Typed leaves give
  the author on a line of its own ("Bureus, Johannes Thomae"), so an author is only looked for
  on typed leaves. A title that has no full stop or format ("8o", "4to") at the end continues
  onto the next line.
- **Script** (handwritten/typed) is taken from `page_class.tsv`. `TEXT_HW` means handwritten;
  `TEXT` and `TEXT_T` mean typed or printed.
- **Images** are stored on their side with an EXIF orientation, while the ALTO coordinates are
  for the upright page. `iiif.py` (and `build.py --images local`) turn them upright.
- The typed leaves were read with the handwriting model too, so there are many errors.
  That is why the search allows near spellings by default.

## Links to manuscripta.se

As in HS-nominalkatalog, a volume links to its descriptions in manuscripta.se, matched by
shelfmark. `data/links/manuscripta.json` lists KB's manuscripts there (shelfmark and URL); it is
committed, and made again from the manuscripta repository's database dump with

```bash
.venv/bin/python -m pipeline.manuscripta    # reads ../manuscripta/data/msDescs
```

A volume about a range, Fe 12–13, links to each volume in it, and a range in manuscripta.se,
"Fe 19-20", to each of its volumes. A volume also links to the parts manuscripta.se describes on
their own: Fa 10 to Fa 10:1–3, Fe 13 to Fe 13 A–C. "Fl 4a" is a volume of its own, so it is not
linked from Fl 4.

## Persons and places

As in HS-nominalkatalog, KBLab's Swedish BERT model (`KB/bert-base-swedish-cased-ner`) finds
the persons and places in each leaf's text. Its raw entities are in `data/ner/<series>.json`,
committed, so the build needs no model; after the HTR of a series has changed, or a series is
added, run it again (a leaf whose text is unchanged is not redone; seconds on a GPU):

```bash
.venv/bin/pip install -e '.[ner]'           # torch, transformers
.venv/bin/python -m pipeline.ner            # -> data/ner/<series>.json
```

`pipeline/entities.py` turns the entities into one form per person and place, however the leaf
or the HTR spells them: `Georgii Stiernhielm` and `Stjernhielms` are `Stiernhielm, Georg`, `Olao
Rudbeck` and `Rudbecks` are `Rudbeck, Olof`, and `Upsala domkyrka`, `Uppsala stads` are
`Uppsala`. A surname alone goes with the one person of that name written with forenames at least
twice. A lone forename, a title word or an institution (`Kungliga Biblioteket`) is no value. Its
rules are tested in `pipeline/tests/test_entities.py`; after changing them, build again.

The figures for the F collection: 587 persons on 285 leaves, 249 places on 167. The most frequent
are right (Stiernhielm, Peringskiöld, Brenner, Bureus, Rudbeck; Uppsala, Småland, Öland); the long
tail still has HTR misreadings (`Broman`, `Broeman` beside `Broocman`) and names the model took for
persons wrongly. The leaf view lists them as "funna automatiskt i texten".

## Years

`pipeline/years.py` finds the years in each leaf's text for the *Tid* filter, with
HS-nominalkatalog's year parser: single years, ranges (`1661-63`), centuries and decades
(`1700-talet`, `på 1640-talet`), skipping page, shelfmark and accession numbers. A leaf also tells
the volume's later history, and those years are not the material's. So a year is left out after
a word about that history in the same sentence (`Inköpt på Grenanders auktion i Skara 1851`,
`aflemnades år 1780 till Riksarkivet`, `Saknad 1955`, a book cited about the volume), and when it
is after 1850: in the F collection those were nearly all history, literature or the HTR misreading
the century (`1855` for 1655). Later series may need that limit changed. Tested in
`pipeline/tests/test_years.py`.

For the F collection: years on 188 of 355 leaves, most of them in the 1600s (111 leaves) and
1700s (62). Some years mentioned in passing remain (`efter Christi börd 1000`).

## Images

The app takes the images from the IIIF server at iiif.manuscripta.se (IIPImage, Image API 3),
each leaf as `https://iiif.manuscripta.se/iiif/realkatalog/<series>/<leaf>.tif`. The build
needs no photographs then: the page size comes from the ALTO.

The photographs (`.jpg`, about 675 MB) are not in git. To make the images for the server,
copy them into `data/source/<series>/`, named as their `.xml` (without the `kb-` prefix of the
originals), and run

```bash
.venv/bin/pip install -e '.[iiif]'          # pyvips; needs libvips
.venv/bin/python -m pipeline.iiif           # -> data/iiif/realkatalog/<series>/<leaf>.tif
```

It writes one upright, tiled pyramid TIFF per leaf (JPEG Q80, 256px tiles, as manuscripta's
`scripts/tiff_to_iiif.py`); the photographs are turned upright here because IIPImage does not
follow their EXIF orientation. Upload `data/iiif/realkatalog/` as it is.

Until the images are on the server, `pipeline.build --images local` makes the web images from
the photographs instead, in `web/public/img/`; a leaf without its photograph is then skipped.

To add a series, copy its folder (with its rows of `page_class.tsv`) into
`data/source/`, add it to `data/series.json`, and build again.

## Running

```bash
python3 -m venv .venv
.venv/bin/pip install -e '.[dev]'
.venv/bin/python -m pipeline.build        # -> web/public/{data,htr}
.venv/bin/python -m pytest

cd web && npm install && npm run dev
```

`web/public/` is generated by `pipeline.build` and not committed. `--series fa` builds only
some series, and with `--images local`, `--force-images` remakes images that are already up
to date. To publish under
a sub-path, e.g. on GitHub Pages, build with `BASE_PATH=/HS-realkatalog/ npm run build`.

## Publishing

Every push to `main` builds the site and publishes it on GitHub Pages
(`.github/workflows/pages.yml`, which can also be run by hand). The build, in
`.github/actions/build-site/`, runs the tests, `pipeline.build` and `npm run build` with
`BASE_PATH` set to the repo's name. It needs no photographs or downloads: the ALTO, the
NER results in `data/ner/` and the links in `data/links/` are committed, and the images
come from iiif.manuscripta.se. In the repo's settings, Pages must have *GitHub Actions* as
its source.

## Releases

Versions follow [semantic versioning](https://semver.org/), as in HS-nominalkatalog: a new feature raises the
minor version, fixes and corrections the patch version. `web/andringar.html` is the changelog the app links to
as "Vad är nytt?", next to the version at the foot of the start page. Write it in Swedish for the people who
search the catalogue, not for developers: what they can now do or will notice, not how it was done.

Pushes do not change the version. A change that users will notice adds a line under
`<section id="unreleased">`, headed "Nytt sedan version x.y.z", at the top of `web/andringar.html`, and creates
the section if it is not there. The site is deployed on every push to main, so the change is live at once; a
release only names a set of changes.

To release, run the script with `minor`, `patch` or an explicit version, commit the result, and tag it:

```bash
.venv/bin/python -m pipeline.release 1.0.0   # names and dates the unreleased section, sets the version in
                                             # pyproject.toml, web/package.json and web/package-lock.json
git tag -a v1.0.0 -m "Release 1.0.0"
git push origin v1.0.0
```

`.github/workflows/release.yml` checks that the tag matches both versions, has a section in the changelog and
that no changes are left unreleased, runs the tests, builds the site and publishes a GitHub release. The release
notes are generated from the commits, and the built site is attached as a zip. Both workflows build the site
with the composite action in `.github/actions/build-site`.

## The app

- **Search** covers shelfmark, author, title and full text. Matches with the exact spelling
  come first, then near spellings (unless the *Liknande stavningar* switch is off). Words in
  quotes are a phrase: `"Monimenta Runica"` finds them together and in that order, spelt
  exactly, in one field. The switch and *Sökhjälp*, which explains the search, are in the
  last row of the search panel, as in HS-nominalkatalog.
  As in HS-nominalkatalog (after Libris), the chosen filters show in the field as pills, each
  with a remove button, and clicking in the field opens a panel: a row that searches the text,
  persons, places, shelfmarks and centuries matching it, and the kinds of filter to add
  (`person:`, `ort:`, `signum:`, `år:`, `sekel:`, `länk:`, `skrift:` typed start one too).
  ↑ ↓ and Enter choose, Esc closes, Backspace in an empty field removes the last pill
  (`web/src/qualifiers.ts`).
- **Filter** in the left column, each value with the number of leaves it gives:
  *Signum*, as in HS-nominalkatalog, the letter (F), its series (Fa, Fb …) and their
  volumes (Fa 3), any of them together; *Person* and *Ort*, the persons and places named
  on the leaves, the 15 most frequent and a search box for the rest; *Tid*, a range of years
  and the centuries the material is from; *Länkar*, as in HS-nominalkatalog, leaves whose
  volume is described in manuscripta.se or not; and *Skrift*, handwritten or typed leaves.
  Person, Ort and Tid each have a sort button, as in HS-nominalkatalog: *Flest träffar*,
  *Minst träffar*, *A–Ö* or *Ö–A*, kept in the browser.
  The column can be folded away on large screens.
- **Sort** the hits, with a menu beside their number as Libris's `sort-select`: *Relevans*
  (for a search), *Signum* (the catalogue's order, the default otherwise), *A–Ö* and *Ö–A* by
  title, and *Nyast* or *Äldst* by the years found on the leaf. Titles starting with a digit,
  mostly the volume's description read as a title, come after the others; leaves without a
  title or a year come last.
  A series browsed alone sorts its volumes the same way, a volume by all its leaves' years.
- **Highlighting**: the search's words, and the persons, places and years filtered by, are marked
  in the hits, the transcription and on the image. The names and years are marked where the
  pipeline found them (`marks` in `leaves/<series>.json`), so *Uppsala* marks `Upsala` too.
  The positions are only for the text NER was run on: the build warns and leaves out a leaf's
  names when its HTR has changed since.
- **Browse** by series (a series chosen alone under Signum) and then by volume. A volume with several leaves has tabs for its
  leaves, and ← → step through the leaves of the series.
- **Leaf view** opens as a third column beside the list. Hovering a transcription line
  outlines it on the image, and clicking it zooms there. Clicking a line on the image finds its text. *Visa HTR-rader på bilden* shows
  every line's outline. The ALTO and text files are linked for each leaf, and the volume's
  descriptions in manuscripta.se beside its shelfmark.

URLs are shareable: `#q=Runica&signum=s:Fa,v:Fe 13&person=Rudbeck, Olof;Brenner, Elias&ort=Uppsala&sekel=1600,1700&från=1650&till=1700&lank=manuscripta&skrift=hw&sort=aldst&blad=fa-001_001`
(an older `serie=fa` still opens the series).
