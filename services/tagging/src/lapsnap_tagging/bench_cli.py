"""Tagging accuracy benchmark, locally (docker-compose database and storage).

    uv run lapsnap-benchmark export <gallery-id> <name>   freeze a reviewed gallery's labels
    uv run lapsnap-benchmark run <name>                   score the current tagger on it
    uv run lapsnap-benchmark run <name> --gate 0.98       exit 1 if publishable precision < 98%
    uv run lapsnap-benchmark run <name> --fresh           re-read every photo (ignore the cache)
    uv run lapsnap-benchmark run <name> --kit             add kit matching (from plate reads)
    uv run lapsnap-benchmark run <name> --kit labels      kit matching from the photographer's tags
    uv run lapsnap-benchmark run <name> --kit --sweep     kit thresholds: precision vs recall

Labels live in services/tagging/benchmarks/<name>.json (commit them). OCR output is cached in
services/tagging/.cache/, so re-scoring after a matching change takes seconds; changing the
reader's settings re-reads automatically.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import shutil
import sys
from pathlib import Path

from .benchmark import (
    Benchmark,
    FigureCache,
    LabelledPhoto,
    PhotoFigures,
    Prediction,
    ReadCache,
    export_benchmark,
    figure_photos,
    format_report,
    load_timing,
    passes,
    predict_kit,
    predict_ocr,
    read_photos,
    score,
    summary,
)
from .cli import load_env_file
from .db import PsycopgDatabase
from .handler import S3OriginalStore
from .pipeline import EventTiming, TextRead

SERVICE = Path(__file__).resolve().parents[2]
BENCHMARKS = SERVICE / "benchmarks"
CACHE = SERVICE / ".cache" / "reads"
FIGURES = SERVICE / ".cache" / "figures"
MODELS = SERVICE / ".cache" / "models"


def reader_version() -> str:
    """Names the OCR settings, so changing them invalidates cached reads."""
    from . import ocr

    settings = (
        ocr.OCR_LONG_EDGE,
        ocr.ZOOM_MARGIN,
        ocr.ZOOM_SCALE,
        ocr.ZOOM_MAX_EDGE,
        ocr.ZOOM_MAX_READS,
    )
    return "rapidocr-" + hashlib.sha256(repr(settings).encode()).hexdigest()[:10]


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(prog="lapsnap-benchmark", description=__doc__)
    sub = parser.add_subparsers(dest="command", required=True)
    export = sub.add_parser("export", help="freeze a reviewed gallery's labels")
    export.add_argument("gallery_id")
    export.add_argument("name")
    run = sub.add_parser("run", help="score the current tagger")
    run.add_argument("name")
    run.add_argument("--gate", type=float, help="fail below this publishable precision")
    run.add_argument("--fresh", action="store_true", help="ignore cached OCR output")
    run.add_argument("--json", action="store_true", help="print the numbers as JSON")
    run.add_argument(
        "--kit",
        nargs="?",
        const="reads",
        choices=["reads", "labels"],
        help="add kit matching, anchored on plate reads (default) or the photographer's tags",
    )
    run.add_argument("--sweep", action="store_true", help="kit thresholds: precision vs recall")
    args = parser.parse_args(argv)
    load_env_file(SERVICE.parents[1] / ".env")
    db = PsycopgDatabase(os.environ["DATABASE_URL"])

    if args.command == "export":
        benchmark = export_benchmark(db, args.gallery_id, args.name)
        BENCHMARKS.mkdir(exist_ok=True)
        path = BENCHMARKS / f"{args.name}.json"
        path.write_text(benchmark.to_json())
        riders = sum(len(p.riders) for p in benchmark.photos)
        print(f"Wrote {path}: {len(benchmark.photos)} photos, {riders} riders")
        return

    benchmark = Benchmark.from_json((BENCHMARKS / f"{args.name}.json").read_text())
    timing = load_timing(db, benchmark)
    version = reader_version()
    if args.fresh:
        shutil.rmtree(CACHE / version, ignore_errors=True)
    cache = ReadCache(CACHE, version)

    import boto3

    from .ocr import RapidOcrReader

    s3 = boto3.client(
        "s3",
        endpoint_url=os.environ.get("S3_ENDPOINT") or None,
        region_name=os.environ.get("AWS_REGION", "us-east-1"),
    )
    store = S3OriginalStore(s3, os.environ.get("ORIGINALS_BUCKET", "lapsnap-originals"))
    reader: RapidOcrReader | None = None

    def read(photo: LabelledPhoto) -> list[TextRead] | None:
        nonlocal reader
        try:
            image = store.get_original(photo.original_key)
        except s3.exceptions.NoSuchKey:
            print(f"  missing original: {photo.file}", file=sys.stderr)
            return None
        reader = reader or RapidOcrReader()
        return reader.read(image)

    reads = read_photos(
        benchmark,
        cache,
        read,
        progress=lambda i, n, p: print(f"  reading [{i}/{n}] {p.file}", file=sys.stderr),
    )
    predictions = predict_ocr(benchmark, timing, reads)
    if args.kit:
        figures = load_figures(benchmark, reads, store, version, args.fresh)
        if args.sweep:
            print(kit_sweep(benchmark, timing, reads, figures, predictions, args.kit))
            db.close()
            return
        predictions += predict_kit(benchmark, timing, reads, figures, args.kit)
    report = score(benchmark, predictions, scored=set(reads))
    if args.json:
        print(json.dumps(summary(report), indent=1))
    else:
        print(format_report(report, args.gate))
    db.close()
    if args.gate is not None and not passes(report, args.gate):
        sys.exit(1)


def load_figures(
    benchmark: Benchmark,
    reads: dict[str, list[TextRead]],
    store: S3OriginalStore,
    version: str,
    fresh: bool,
) -> dict[str, PhotoFigures]:
    """Riders and fingerprints per photo (cached, keyed by the models and reader settings)."""
    from .kit import rider_boxes
    from .kit_models import ReidFingerprinter, YoloxDetector, ensure_model
    from .ocr import prepare

    figure_version = f"{version}-yolox_s-youtu_reid-v3"
    if fresh:
        shutil.rmtree(FIGURES / figure_version, ignore_errors=True)
    models: list[tuple[YoloxDetector, ReidFingerprinter]] = []

    def compute(photo: LabelledPhoto) -> PhotoFigures | None:
        if photo.sha256 not in reads:
            return None
        if not models:
            models.append(
                (
                    YoloxDetector(ensure_model("yolox_s", MODELS)),
                    ReidFingerprinter(ensure_model("youtu_reid", MODELS)),
                )
            )
        detector, embedder = models[0]
        pixels = prepare(store.get_original(photo.original_key))
        plates = [r.box for r in reads[photo.sha256] if any(c.isdigit() for c in r.text)]
        boxes = rider_boxes(detector.detect(pixels), plates)
        return PhotoFigures(boxes, embedder.fingerprints(pixels, boxes))

    return figure_photos(
        benchmark,
        FigureCache(FIGURES, figure_version),
        compute,
        progress=lambda i, n, p: print(f"  finding riders [{i}/{n}] {p.file}", file=sys.stderr),
    )


def kit_sweep(
    benchmark: Benchmark,
    timing: EventTiming,
    reads: dict[str, list[TextRead]],
    figures: dict[str, PhotoFigures],
    ocr: list[Prediction],
    anchors_from: str,
) -> str:
    """Kit matching at a grid of thresholds: what it adds on top of plate reading."""
    base = score(benchmark, ocr, scored=set(reads))
    lines = [
        f"Plate reading alone: found {base.found} of {base.riders}, "
        f"{base.correct} of {base.predicted} right",
        "",
        "similarity  margin  kit tags  right  precision  recall (with plates)",
    ]
    for similarity in (0.3, 0.4, 0.5, 0.6, 0.7):
        for margin in (0.0, 0.05, 0.10, 0.15):
            kit = predict_kit(benchmark, timing, reads, figures, anchors_from, similarity, margin)
            report = score(benchmark, ocr + kit, scored=set(reads))
            n, ok = report.by_source.get("kit", (0, 0))
            precision = f"{ok / n * 100:5.1f}%" if n else "    —"
            recall = f"{(report.recall or 0) * 100:.1f}%"
            lines.append(
                f"{similarity:10.2f}  {margin:6.2f}  {n:8d}  {ok:5d}  {precision:>9}  {recall}"
            )
    return "\n".join(lines)


if __name__ == "__main__":
    main()
