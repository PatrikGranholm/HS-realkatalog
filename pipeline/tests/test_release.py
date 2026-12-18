import datetime as dt
import json

import pytest

from pipeline.release import next_version, release_changelog, set_package_version, swedish_date

CHANGELOG = """<main>
      <section id="unreleased">
        <h2>Nytt sedan version 1.4.0</h2>
        <ul>
          <li>Något nytt.</li>
        </ul>
      </section>

      <section id="version-1.4.0">
        <h2>Version 1.4.0</h2>
      </section>
</main>"""


def test_next_version():
    assert next_version("1.4.0", "minor") == "1.5.0"
    assert next_version("1.4.2", "minor") == "1.5.0"
    assert next_version("1.4.2", "patch") == "1.4.3"
    assert next_version("1.4.2", "2.0.0") == "2.0.0"
    with pytest.raises(ValueError):
        next_version("1.4.2", "1.4.2")
    with pytest.raises(ValueError):
        next_version("1.4.2", "major")


def test_swedish_date():
    assert swedish_date(dt.date(2026, 12, 18)) == "18 december 2026"
    assert swedish_date(dt.date(2027, 1, 2)) == "2 januari 2027"


def test_release_changelog_names_and_dates_the_section():
    out = release_changelog(CHANGELOG, "1.5.0", dt.date(2027, 1, 2))
    assert 'id="unreleased"' not in out
    assert ('      <section id="version-1.5.0">\n        <h2>Version 1.5.0</h2>\n'
            '        <p class="mt-0 text-sm text-subtle">2 januari 2027</p>\n        <ul>') in out
    assert '<section id="version-1.4.0">' in out


def test_release_changelog_needs_unreleased_changes():
    released = release_changelog(CHANGELOG, "1.5.0", dt.date(2027, 1, 2))
    with pytest.raises(ValueError):
        release_changelog(released, "1.6.0", dt.date(2027, 1, 3))
    with pytest.raises(ValueError):
        release_changelog(CHANGELOG, "1.4.0", dt.date(2027, 1, 3))


def test_set_package_version_keeps_npm_format():
    lock = '{\n  "name": "x",\n  "version": "1.4.0",\n  "packages": {\n    "": {\n      "version": "1.4.0"\n    }\n  }\n}\n'
    out = set_package_version(lock, "1.5.0", lock=True)
    assert out == lock.replace("1.4.0", "1.5.0")
    assert json.loads(out)["packages"][""]["version"] == "1.5.0"
