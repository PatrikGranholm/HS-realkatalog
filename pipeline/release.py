"""Turn the unreleased changes in web/andringar.html into a version.

Pull requests do not bump the version. One that changes what users see adds a line under
<section id="unreleased"> at the top of web/andringar.html, creating it if needed:

      <section id="unreleased">
        <h2>Nytt sedan version 1.4.0</h2>
        <ul>
          <li>…</li>
        </ul>
      </section>

To release, run `python -m pipeline.release minor` (a new feature), `patch` (only fixes and corrections)
or an explicit version such as `1.5.0`. It renames the section to the new version, dates it, and sets the
version in pyproject.toml, web/package.json and web/package-lock.json. Commit that, merge it, then tag.
"""

import argparse
import datetime as dt
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
MONTHS = ["januari", "februari", "mars", "april", "maj", "juni",
          "juli", "augusti", "september", "oktober", "november", "december"]
UNRELEASED = re.compile(r'<section id="unreleased">(\s*)<h2>[^<]*</h2>')
VERSION = re.compile(r'^version = "([^"]+)"', re.M)


def next_version(current: str, bump: str) -> str:
    """The version after `current` for a bump of minor or patch, or `bump` itself if it is a version."""
    major, minor, patch = (int(n) for n in current.split("."))
    if bump == "minor":
        return f"{major}.{minor + 1}.0"
    if bump == "patch":
        return f"{major}.{minor}.{patch + 1}"
    if not re.fullmatch(r"\d+\.\d+\.\d+", bump):
        raise ValueError(f"not minor, patch or x.y.z: {bump}")
    if tuple(map(int, bump.split("."))) <= (major, minor, patch):
        raise ValueError(f"{bump} is not after {current}")
    return bump


def swedish_date(day: dt.date) -> str:
    return f"{day.day} {MONTHS[day.month - 1]} {day.year}"


def release_changelog(html: str, version: str, day: dt.date) -> str:
    """Rename the unreleased section to `version`, with its heading and date."""
    match = UNRELEASED.search(html)
    if not match:
        raise ValueError('web/andringar.html has no <section id="unreleased"> to release')
    if f'id="version-{version}"' in html:
        raise ValueError(f"web/andringar.html already has a section for {version}")
    indent = match.group(1)
    head = (f'<section id="version-{version}">{indent}<h2>Version {version}</h2>'
            f'{indent}<p class="mt-0 text-sm text-subtle">{swedish_date(day)}</p>')
    return html[:match.start()] + head + html[match.end():]


def set_package_version(text: str, version: str, lock: bool) -> str:
    data = json.loads(text)
    data["version"] = version
    if lock:
        data["packages"][""]["version"] = version
    return json.dumps(data, indent=2, ensure_ascii=False) + "\n"


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("bump", help="minor, patch or a version such as 1.5.0")
    parser.add_argument("--date", type=dt.date.fromisoformat, default=dt.date.today(),
                        help="the release date, YYYY-MM-DD (default: today)")
    args = parser.parse_args()

    pyproject = ROOT / "pyproject.toml"
    current = VERSION.search(pyproject.read_text(encoding="utf-8")).group(1)
    version = next_version(current, args.bump)

    changelog = ROOT / "web" / "andringar.html"
    changelog.write_text(release_changelog(changelog.read_text(encoding="utf-8"), version, args.date),
                         encoding="utf-8")
    pyproject.write_text(VERSION.sub(f'version = "{version}"', pyproject.read_text(encoding="utf-8"), count=1),
                         encoding="utf-8")
    for name, lock in (("package.json", False), ("package-lock.json", True)):
        path = ROOT / "web" / name
        path.write_text(set_package_version(path.read_text(encoding="utf-8"), version, lock), encoding="utf-8")

    print(f"{current} -> {version}. Commit, merge, then on main:\n"
          f'  git tag -a v{version} -m "Release {version}" && git push origin v{version}')


if __name__ == "__main__":
    main()
