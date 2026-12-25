"""Contact sheet & side-by-side comparison builder for multimodal CRITIC visual QA.

Usage:
  # Build a labeled grid sheet from all JPG/PNG files in a folder:
  .\\venv\\Scripts\\python.exe tools\\sheet.py stills\\greybox stills\\greybox\\sheet.jpg [--cols 3] [--tile-w 640]

  # Build a side-by-side comparison (reference vs render) for CRITIC review:
  .\\venv\\Scripts\\python.exe tools\\sheet.py --compare reference.jpg render.jpg compare.jpg
"""
from __future__ import annotations

import math
import sys
from pathlib import Path

from PIL import Image, ImageDraw

sys.path.insert(0, str(Path(__file__).resolve().parent))
import env as E  # noqa: E402


def _make_compare(left_path: Path, right_path: Path, out_path: Path, height: int = 720) -> None:
    im_l = Image.open(left_path).convert("RGB")
    im_r = Image.open(right_path).convert("RGB")
    lw = max(1, round(im_l.width * height / im_l.height))
    rw = max(1, round(im_r.width * height / im_r.height))
    im_l = im_l.resize((lw, height), Image.Resampling.LANCZOS)
    im_r = im_r.resize((rw, height), Image.Resampling.LANCZOS)

    banner = 28
    canvas = Image.new("RGB", (lw + rw + 6, height + banner), (22, 22, 24))
    canvas.paste(im_l, (0, banner))
    canvas.paste(im_r, (lw + 6, banner))
    draw = ImageDraw.Draw(canvas)
    draw.text((8, 6), f"REF: {left_path.name}", fill=(240, 240, 240))
    draw.text((lw + 14, 6), f"RENDER: {right_path.name}", fill=(255, 220, 120))
    out_path.parent.mkdir(parents=True, exist_ok=True)
    canvas.save(out_path, quality=92)
    print(f"wrote {out_path} ({canvas.width}x{canvas.height})")


def _make_grid(src_dir: Path, out_path: Path, cols: int = 3, tile_w: int = 640) -> None:
    out_resolved = out_path.resolve()
    files = sorted(
        p
        for p in src_dir.iterdir()
        if p.is_file()
        and p.suffix.lower() in (".jpg", ".jpeg", ".png")
        and p.resolve() != out_resolved
    )
    if not files:
        raise SystemExit(f"No JPG/PNG images found in {src_dir}")

    first = Image.open(files[0])
    aspect = first.height / max(1, first.width)
    tile_h = max(1, round(tile_w * aspect))
    label_h = 24
    rows = math.ceil(len(files) / cols)
    canvas = Image.new("RGB", (cols * tile_w, rows * (tile_h + label_h)), (18, 18, 20))
    draw = ImageDraw.Draw(canvas)

    for idx, p in enumerate(files):
        r, c = divmod(idx, cols)
        x, y = c * tile_w, r * (tile_h + label_h)
        with Image.open(p) as im:
            im_rgb = im.convert("RGB").resize((tile_w, tile_h), Image.Resampling.LANCZOS)
            canvas.paste(im_rgb, (x, y + label_h))
            draw.text((x + 8, y + 5), f"{p.name} ({im.width}x{im.height})", fill=(235, 235, 235))

    out_path.parent.mkdir(parents=True, exist_ok=True)
    canvas.save(out_path, quality=90)
    print(f"wrote {out_path} ({len(files)} stills, {canvas.width}x{canvas.height})")


def main() -> int:
    E.init_utf8()
    av = sys.argv[1:]
    if not av:
        print("Usage: sheet.py <src_dir> <out.jpg> [--cols N] [--tile-w PX] | --compare <ref> <render> <out.jpg>", file=sys.stderr)
        return 2
    if av[0] == "--compare":
        if len(av) < 4:
            print("Usage: sheet.py --compare <ref> <render> <out.jpg>", file=sys.stderr)
            return 2
        _make_compare(Path(av[1]), Path(av[2]), Path(av[3]))
        return 0

    src_dir = Path(av[0])
    out_path = Path(av[1]) if len(av) > 1 and not av[1].startswith("--") else src_dir / "sheet.jpg"
    cols = int(av[av.index("--cols") + 1]) if "--cols" in av else 3
    tile_w = int(av[av.index("--tile-w") + 1]) if "--tile-w" in av else 640
    _make_grid(src_dir, out_path, cols=cols, tile_w=tile_w)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
