"""ambientCG (CC0) search & deduplicated downloader with file locks and auto-credit logging.
Especially useful for real leaf scans (LeafSet*), surface imperfections, fabrics, plaster, and paper.

Usage:
  .\\venv\\Scripts\\python.exe tools\\acg.py search leaf
  .\\venv\\Scripts\\python.exe tools\\acg.py get LeafSet024 [1K|2K|4K] [JPG|PNG]
"""
from __future__ import annotations

import json
import os
import sys
import time
import urllib.parse
import urllib.request
import zipfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import env as E  # noqa: E402

if sys.platform == "win32":
    import msvcrt
else:
    import fcntl

UA = {"User-Agent": "pov-film-lab-acg-fetch/1.0"}


def _get_json(url: str) -> dict:
    req = urllib.request.Request(url, headers=UA)
    with urllib.request.urlopen(req, timeout=40) as resp:
        return json.loads(resp.read().decode("utf-8"))


def _lock(asset_id: str):
    d = E.ROOT / ".slots"
    d.mkdir(parents=True, exist_ok=True)
    f = open(d / f"acg_{asset_id}.lock", "a+")
    while True:
        try:
            if sys.platform == "win32":
                f.seek(0)
                msvcrt.locking(f.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                fcntl.flock(f.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
            return f
        except OSError:
            time.sleep(0.5)


def _append_credit(asset_id: str, rel_dir: str) -> None:
    cred = E.ROOT / "assets" / "CREDITS.md"
    line = f"- {asset_id} by Lennart Demes / ambientCG (CC0 1.0) https://ambientcg.com/view?id={asset_id} [{rel_dir}]\n"
    txt = cred.read_text(encoding="utf-8") if cred.is_file() else "# External Assets & Sound Credits\n\n## Models & Textures\n"
    if asset_id in txt:
        return
    marker = "## Models & Textures\n"
    if marker in txt:
        txt = txt.replace(marker, marker + line, 1)
    else:
        txt = txt + "\n" + line
    cred.write_text(txt, encoding="utf-8")


def search(query: str, limit: int = 25) -> int:
    q = urllib.parse.urlencode({"q": query, "limit": limit, "include": "tagData"})
    data = _get_json(f"https://ambientcg.com/api/v2/full_json?{q}")
    found = data.get("foundAssets", [])
    for item in found:
        aid = item.get("assetId", "")
        dt = item.get("dataType", "")
        tags = ",".join(item.get("tags", [])[:6])
        print(f"{aid:<28} | {dt:<10} | {tags}")
    print(f"({len(found)} matches)")
    return 0


def download(asset_id: str, res: str = "2K", fmt: str = "JPG") -> int:
    res = res.upper()
    fmt = fmt.upper()
    dst_dir = E.ROOT / "assets" / "acg" / f"{asset_id}_{res}"
    if dst_dir.is_dir() and any(dst_dir.glob("*.*")):
        print("cached", dst_dir.relative_to(E.ROOT))
        _append_credit(asset_id, str(dst_dir.relative_to(E.ROOT)).replace("\\", "/"))
        return 0

    lk = _lock(asset_id)
    try:
        q = urllib.parse.urlencode({"id": asset_id, "include": "downloadData"})
        data = _get_json(f"https://ambientcg.com/api/v2/full_json?{q}")
        assets = data.get("foundAssets", [])
        if not assets:
            print(f"Asset '{asset_id}' not found on ambientCG.", file=sys.stderr)
            return 1

        # Locate requested attribute (e.g. "2K-JPG") with sensible fallback
        dl_cats = assets[0].get("downloadFolders", {}).get("default", {}).get("downloadFiletypeCategories", {})
        zips = dl_cats.get("zip", {}).get("downloads", [])
        wanted = f"{res}-{fmt}"
        chosen = next((z for z in zips if z.get("attribute", "").upper() == wanted), None)
        if chosen is None:
            chosen = next((z for z in zips if z.get("attribute", "").upper().startswith(res)), None) or (zips[0] if zips else None)
        if chosen is None:
            print(f"No downloadable zip found for {asset_id}", file=sys.stderr)
            return 1

        url = chosen["downloadLink"]
        attr = chosen.get("attribute", wanted)
        zip_tmp = E.ROOT / "assets" / "acg" / f"{asset_id}_{attr}.{os.getpid()}.zip.part"
        zip_tmp.parent.mkdir(parents=True, exist_ok=True)

        req = urllib.request.Request(url, headers=UA)
        with urllib.request.urlopen(req, timeout=180) as resp:
            blob = resp.read()
        zip_tmp.write_bytes(blob)

        dst_dir.mkdir(parents=True, exist_ok=True)
        extracted = 0
        with zipfile.ZipFile(zip_tmp, "r") as zf:
            for member in zf.namelist():
                base = os.path.basename(member)
                # Safety: extract only safe image/material files, never scripts or executables
                if not base or os.path.splitext(base)[1].lower() not in (".jpg", ".jpeg", ".png", ".exr", ".tif", ".tiff"):
                    continue
                (dst_dir / base).write_bytes(zf.read(member))
                extracted += 1
        zip_tmp.unlink(missing_ok=True)
        _append_credit(asset_id, str(dst_dir.relative_to(E.ROOT)).replace("\\", "/"))
        print(f"ok {dst_dir.relative_to(E.ROOT)} ({extracted} textures, {len(blob) / 1e6:.1f} MB, {attr})")
        return 0
    finally:
        lk.close()


def main() -> int:
    E.init_utf8()
    av = sys.argv[1:]
    if len(av) < 2:
        print("Usage: acg.py search <query> | get <AssetID> [1K|2K|4K] [JPG|PNG]", file=sys.stderr)
        return 2
    cmd = av[0].lower()
    if cmd == "search":
        return search(" ".join(av[1:]))
    if cmd == "get":
        return download(av[1], av[2] if len(av) > 2 else "2K", av[3] if len(av) > 3 else "JPG")
    print(f"Unknown command '{cmd}'", file=sys.stderr)
    return 2


if __name__ == "__main__":
    raise SystemExit(main())
