"""Poly Haven (CC0) asset search & deduplicated downloader with file locks and MD5 verification.
All downloads are isolated under assets/ph/ and assets/hdri/ and logged to assets/ph/DOWNLOADS.md.

Usage:
  .\\venv\\Scripts\\python.exe tools\\ph.py search models|textures|hdris word [word...]
  .\\venv\\Scripts\\python.exe tools\\ph.py model ID [1k|2k|4k]
  .\\venv\\Scripts\\python.exe tools\\ph.py texture ID [1k|2k|4k]
  .\\venv\\Scripts\\python.exe tools\\ph.py hdri ID [2k|4k|8k]
"""
from __future__ import annotations

import hashlib
import json
import os
import sys
import time
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import env as E  # noqa: E402

if sys.platform == "win32":
    import msvcrt
else:
    import fcntl

UA = {"User-Agent": "pov-film-lab-asset-fetch/1.0"}


def _get_json(url: str) -> dict:
    req = urllib.request.Request(url, headers=UA)
    with urllib.request.urlopen(req, timeout=40) as resp:
        return json.loads(resp.read().decode("utf-8"))


def _catalog(asset_type: str) -> dict:
    p = E.ROOT / "assets" / f"catalog_{asset_type}.json"
    p.parent.mkdir(parents=True, exist_ok=True)
    if not p.is_file():
        data = _get_json(f"https://api.polyhaven.com/assets?t={asset_type}")
        tmp = p.with_suffix(f".{os.getpid()}.tmp")
        tmp.write_text(json.dumps(data), encoding="utf-8")
        os.replace(tmp, p)
    return json.loads(p.read_text(encoding="utf-8"))


def _fetch_file(spec: dict, dst: Path) -> None:
    if dst.is_file() and dst.stat().st_size == spec["size"]:
        print("cached", dst.relative_to(E.ROOT))
        return
    dst.parent.mkdir(parents=True, exist_ok=True)
    tmp = dst.with_suffix(dst.suffix + f".{os.getpid()}.part")
    for attempt in range(4):
        try:
            req = urllib.request.Request(spec["url"], headers=UA)
            with urllib.request.urlopen(req, timeout=120) as resp:
                data = resp.read()
            if hashlib.md5(data).hexdigest() != spec["md5"]:
                raise IOError("md5 mismatch")
            tmp.write_bytes(data)
            os.replace(tmp, dst)
            print("ok", dst.relative_to(E.ROOT), f"{len(data) / 1e6:.1f} MB", flush=True)
            return
        except Exception as exc:
            print(f"retry {attempt + 1}/4: {exc}", flush=True)
            time.sleep(2 * (attempt + 1))
    raise SystemExit(f"download failed: {spec['url']}")


def _acquire_asset_lock(asset_id: str):
    lock_dir = E.ROOT / ".slots"
    lock_dir.mkdir(parents=True, exist_ok=True)
    f = open(lock_dir / f"ph_{asset_id}.lock", "a+")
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


def _log_download(kind: str, asset_id: str, res: str) -> None:
    log_path = E.ROOT / "assets" / "ph" / "DOWNLOADS.md"
    log_path.parent.mkdir(parents=True, exist_ok=True)
    line = f"- {kind} `{asset_id}` ({res}) — Poly Haven CC0 https://polyhaven.com/a/{asset_id}\n"
    existing = log_path.read_text(encoding="utf-8") if log_path.is_file() else "# Poly Haven Downloads (CC0)\n\n"
    if line not in existing:
        log_path.write_text(existing + line, encoding="utf-8")


def main() -> int:
    E.init_utf8()
    if len(sys.argv) < 3:
        print("Usage: ph.py search|model|texture|hdri ...", file=sys.stderr)
        return 2

    cmd = sys.argv[1].lower()
    if cmd == "search":
        if len(sys.argv) < 4:
            print("Usage: ph.py search models|textures|hdris word [word...]", file=sys.stderr)
            return 2
        asset_type = sys.argv[2].lower()
        terms = [t.lower() for t in sys.argv[3:]]
        cat = _catalog(asset_type)
        hits = 0
        for k, v in sorted(cat.items()):
            hay = (k + " " + v.get("name", "") + " " + " ".join(v.get("tags", []) + v.get("categories", []))).lower()
            if all(t in hay for t in terms):
                print(f"{k} | {v.get('name', '')} | {','.join(v.get('categories', []))}")
                hits += 1
        print(f"({hits} matches)")
        return 0

    asset_id = sys.argv[2]
    res = sys.argv[3] if len(sys.argv) > 3 else ("4k" if cmd == "hdri" else "2k")
    lk = _acquire_asset_lock(asset_id)
    try:
        files = _get_json(f"https://api.polyhaven.com/files/{asset_id}")
        if cmd == "hdri":
            _fetch_file(files["hdri"][res]["exr"], E.ROOT / "assets" / "hdri" / f"{asset_id}_{res}.exr")
        elif cmd == "model":
            blend_spec = files["blend"][res]["blend"]
            base_dir = E.ROOT / "assets" / "ph" / asset_id
            for rel, inc in blend_spec.get("include", {}).items():
                _fetch_file(inc, base_dir / rel)
            _fetch_file(blend_spec, base_dir / f"{asset_id}_{res}.blend")
        elif cmd == "texture":
            base_dir = E.ROOT / "assets" / "ph" / asset_id
            skip_keys = {"blend", "gltf", "mtlx", "nor_dx", "arm", "usd", "fbx"}
            for map_name, variants in files.items():
                if not isinstance(variants, dict) or res not in variants or map_name in skip_keys:
                    continue
                res_map = variants[res]
                ext = "png" if map_name in ("Displacement", "disp") and "png" in res_map else (
                    "jpg" if "jpg" in res_map else ("png" if "png" in res_map else None)
                )
                if ext:
                    _fetch_file(res_map[ext], base_dir / f"{asset_id}_{map_name}_{res}.{ext}")
        else:
            print(f"Unknown command '{cmd}'", file=sys.stderr)
            return 2
        _log_download(cmd, asset_id, res)
        return 0
    finally:
        lk.close()


if __name__ == "__main__":
    raise SystemExit(main())
