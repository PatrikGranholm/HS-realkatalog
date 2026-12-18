"""Named-entity recognition on the leaves' HTR text, as in HS-nominalkatalog.

    python -m pipeline.ner [--series fa] [--device cpu] [--force]

Runs KBLab's Swedish BERT NER model on each leaf's text (its lines as running
text, see parse.join_text) and stores the raw entities in data/ner/<series>.json:

    {"fa-003_002": {"sha": "...", "ents": [["PER", "Olof Rudbeck", 0.998, 812, 824], ...]}, ...}

Each entity is [label, text, score, start, end], with character offsets into the
text. Entities are whole words ("max" aggregation). "sha" identifies the text
the entities came from; leaves whose HTR has changed since are redone. Which
entities become the app's persons and places is decided in pipeline/entities.py,
so those rules can change without running the model again.

Needs torch and transformers (pip install -e '.[ner]'); the build does not.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import re
from pathlib import Path

from . import alto
from .parse import join_text, parse_name

ROOT = Path(__file__).resolve().parent.parent
SOURCE = ROOT / "data" / "source"
CONFIG = ROOT / "data" / "series.json"
NER = ROOT / "data" / "ner"
MODEL = "KB/bert-base-swedish-cased-ner"
MAX_TOKENS = 450  # the model takes 512, with room for word pieces split at a cut


def load_ner(series: str) -> dict:
    p = NER / f"{series}.json"
    return json.loads(p.read_text()) if p.exists() else {}


def leaf_text(xml: Path) -> str:
    return join_text([l.text for l in alto.read(xml).lines])


def sha(text: str) -> str:
    return hashlib.sha1(text.encode()).hexdigest()[:12]


def pieces(text: str, count) -> list[tuple[int, str]]:
    """The text cut into pieces the model takes whole, at a sentence end or else
    a space, each with its offset."""
    out, start = [], 0
    while start < len(text):
        end = len(text)
        while count(text[start:end]) > MAX_TOKENS:
            limit = start + (end - start) * 3 // 4
            cut = text.rfind(". ", start, limit)
            end = cut + 1 if cut > start else max(text.rfind(" ", start, limit), limit)
        out.append((start, text[start:end]))
        start = end
    return out


def main(argv: list[str] | None = None) -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--series", action="append", help="only these series (id, e.g. fa)")
    ap.add_argument("--device", default=None, help="'cpu', 'cuda' (default: cuda if available)")
    ap.add_argument("--force", action="store_true", help="redo leaves that already have entities")
    args = ap.parse_args(argv)

    import torch
    from transformers import AutoTokenizer, pipeline

    device = args.device or ("cuda" if torch.cuda.is_available() else "cpu")
    tok = AutoTokenizer.from_pretrained(MODEL)
    ner = pipeline("ner", model=MODEL, tokenizer=MODEL, aggregation_strategy="max", device=device)
    count = lambda s: len(tok(s)["input_ids"])

    NER.mkdir(parents=True, exist_ok=True)
    for cfg in json.loads(CONFIG.read_text()):
        sid = cfg["id"]
        if args.series and sid not in args.series:
            continue
        done = load_ner(sid)
        out, redone = {}, 0
        for xml in sorted((SOURCE / sid).glob("*.xml")):
            if not (name := parse_name(xml.stem)) or name.series != sid:
                continue
            text = leaf_text(xml)
            key = sha(text)
            if not args.force and done.get(xml.stem, {}).get("sha") == key:
                out[xml.stem] = done[xml.stem]
                continue
            ents = []
            for off, piece in pieces(text, count):
                if piece.strip():
                    ents += [[e["entity_group"], e["word"], round(float(e["score"]), 3), e["start"] + off, e["end"] + off]
                             for e in ner(piece)]
            out[xml.stem] = {"sha": key, "ents": ents}
            redone += 1
        (NER / f"{sid}.json").write_text(json.dumps(out, ensure_ascii=False, indent=0, sort_keys=True))
        print(f"{cfg['signum']}: {len(out)} leaves, {redone} run, "
              f"{sum(len(v['ents']) for v in out.values())} entities")


if __name__ == "__main__":
    main()
