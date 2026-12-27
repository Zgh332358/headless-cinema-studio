"""NVIDIA SimReady Assets (CC-BY-4.0) offline catalog search + on-demand downloader & Blender cache.

Uses the compact local catalog (`simready_catalog.json`, ~3,285 OpenUSD props) for 0ms offline
search by keyword, category, domain, and real-world meter dimensions, then downloads ONLY the
runtime files (root .usd/.usda + payloads + Textures, skipping redundant `source_assets/` and
`.metadata/`), converts once to a self-contained Cycles `.blend` in the cross-project local cache
(`~/.headless-cinema/asset-cache/simready/<asset_id>/`), and copies/materializes it into
`<project>/assets/simready/<asset_id>/` with automatic CC-BY-4.0 attribution in `assets/CREDITS.md`.

Supports Hugging Face mirror overrides via `HF_ENDPOINT` (e.g. `https://hf-mirror.com`).

Usage:
  .\\venv\\Scripts\\python.exe tools\\simready.py search chair office [--cat furniture] [--limit 15] [--json]
  .\\venv\\Scripts\\python.exe tools\\simready.py categories
  .\\venv\\Scripts\\python.exe tools\\simready.py info appliance_fan_vintage_a01
  .\\venv\\Scripts\\python.exe tools\\simready.py get appliance_fan_vintage_a01 [--force] [--no-blend] [--preview]
"""
from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import env as E  # noqa: E402

if sys.platform == "win32":
    import msvcrt
else:
    import fcntl

DATASET_REPO = "nvidia/simready-assets"
UA = {"User-Agent": "headless-cinema-simready-fetch/1.0"}


def get_hf_endpoints() -> list[str]:
    endpoints: list[str] = []
    explicit = (os.environ.get("HF_ENDPOINT") or "").strip().rstrip("/")
    if explicit:
        endpoints.append(explicit)
    for fallback in ("https://huggingface.co", "https://hf-mirror.com"):
        if fallback not in endpoints:
            endpoints.append(fallback)
    return endpoints


def _request_headers() -> dict[str, str]:
    headers = dict(UA)
    tok = (os.environ.get("HF_TOKEN") or "").strip()
    if tok:
        headers["Authorization"] = f"Bearer {tok}"
    return headers


def get_cache_root() -> Path:
    explicit = (os.environ.get("HC_ASSET_CACHE_DIR") or "").strip()
    if explicit:
        return Path(explicit).resolve() / "simready"
    hc_home = (os.environ.get("HC_HOME_DIR") or "").strip()
    base = Path(hc_home).resolve() if hc_home else (Path.home() / ".headless-cinema")
    return base / "asset-cache" / "simready"


def find_catalog_path() -> Path | None:
    candidates: list[Path] = []
    env_cat = (os.environ.get("HC_SIMREADY_CATALOG") or "").strip()
    if env_cat:
        candidates.append(Path(env_cat))
    candidates.append(E.ROOT / "assets" / "simready_catalog.json")
    env_res = (os.environ.get("HC_RESOURCES_DIR") or "").strip()
    if env_res:
        candidates.append(Path(env_res) / "packs" / "blender-pov" / "catalogs" / "simready_catalog.json")
    # Walk up from tools/ in case running directly inside the repo template or pack
    for anc in [HERE, *HERE.parents]:
        candidates.append(anc / "catalogs" / "simready_catalog.json")
        candidates.append(anc / "resources" / "packs" / "blender-pov" / "catalogs" / "simready_catalog.json")
    candidates.append(get_cache_root() / "simready_catalog.json")
    for c in candidates:
        if c.is_file():
            return c
    return None


def load_catalog() -> dict[str, Any]:
    path = find_catalog_path()
    if path is None:
        raise FileNotFoundError(
            "Local SimReady catalog not found (`simready_catalog.json`). "
            "Run `node scripts/build-simready-catalog.mjs` or set HC_SIMREADY_CATALOG."
        )
    return json.loads(path.read_text(encoding="utf-8"))


def search_catalog(
    terms: list[str],
    cat_filter: str = "",
    domain_filter: str = "",
    limit: int = 20,
) -> list[dict[str, Any]]:
    data = load_catalog()
    assets = data.get("assets") or []
    clean_terms = [t.strip().lower() for t in terms if t.strip()]
    cat_l = cat_filter.strip().lower()
    dom_l = domain_filter.strip().lower()

    scored: list[tuple[int, str, dict[str, Any]]] = []
    for item in assets:
        if cat_l and str(item.get("cat", "")).lower() != cat_l:
            continue
        if dom_l and str(item.get("domain", "")).lower() != dom_l:
            continue

        aid = str(item.get("id", ""))
        aid_l = aid.lower()
        label_l = str(item.get("label", "")).lower()
        dom_s = str(item.get("domain", "")).lower()
        tags = [str(t).lower() for t in (item.get("tags") or [])]
        hay = f"{aid_l} {label_l} {dom_s} {' '.join(tags)}"

        if not clean_terms:
            scored.append((1, aid, item))
            continue

        if not all(t in hay for t in clean_terms):
            continue

        score = 10
        if aid_l == "_".join(clean_terms) or aid_l in clean_terms:
            score += 100
        for t in clean_terms:
            if t in tags:
                score += 15
            if t in label_l:
                score += 12
            if t == str(item.get("cat", "")).lower():
                score += 8
        if item.get("ext"):
            score += 2
        scored.append((score, aid, item))

    scored.sort(key=lambda row: (-row[0], row[1]))
    return [row[2] for row in scored[: max(1, limit)]]


def _http_get_json_with_failover(path_suffix: str, timeout: int = 35) -> tuple[str, Any]:
    last_err: Exception | None = None
    for endpoint in get_hf_endpoints():
        url = f"{endpoint}{path_suffix}"
        for attempt in range(3):
            try:
                req = urllib.request.Request(url, headers=_request_headers())
                with urllib.request.urlopen(req, timeout=timeout) as resp:
                    return endpoint, json.loads(resp.read().decode("utf-8"))
            except urllib.error.HTTPError as exc:
                last_err = exc
                if exc.code == 429:
                    print(f"  [simready] {endpoint} rate-limited (429), switching mirror...", flush=True)
                    break
                if exc.code == 404:
                    raise
                time.sleep(1.2 * (attempt + 1))
            except Exception as exc:
                last_err = exc
                time.sleep(1.2 * (attempt + 1))
    raise RuntimeError(f"All Hugging Face endpoints failed for {path_suffix}: {last_err}")


def _http_download_with_failover(
    endpoints: list[str],
    rel_url_path: str,
    dst: Path,
    expected_size: int | None = None,
) -> tuple[bool, str]:
    if dst.is_file() and (expected_size is None or dst.stat().st_size == expected_size) and dst.stat().st_size > 0:
        return True, endpoints[0]
    dst.parent.mkdir(parents=True, exist_ok=True)
    tmp = dst.with_suffix(dst.suffix + f".{os.getpid()}.part")
    for endpoint in endpoints:
        url = f"{endpoint}{rel_url_path}"
        for attempt in range(3):
            try:
                req = urllib.request.Request(url, headers=_request_headers())
                with urllib.request.urlopen(req, timeout=120) as resp:
                    data = resp.read()
                tmp.write_bytes(data)
                os.replace(tmp, dst)
                return True, endpoint
            except urllib.error.HTTPError as exc:
                tmp.unlink(missing_ok=True)
                if exc.code == 429:
                    print(f"  [simready] {endpoint} 429 on {dst.name}, failing over...", flush=True)
                    break
                print(f"  retry {attempt + 1}/3 ({dst.name}): HTTP {exc.code}", flush=True)
                time.sleep(1.5 * (attempt + 1))
            except Exception as exc:
                tmp.unlink(missing_ok=True)
                print(f"  retry {attempt + 1}/3 ({dst.name}): {exc}", flush=True)
                time.sleep(1.5 * (attempt + 1))
    return False, endpoints[0]


def _acquire_lock(asset_id: str):
    lock_dir = E.ROOT / ".slots"
    lock_dir.mkdir(parents=True, exist_ok=True)
    f = open(lock_dir / f"simready_{asset_id}.lock", "a+")
    while True:
        try:
            if sys.platform == "win32":
                f.seek(0)
                msvcrt.locking(f.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                fcntl.flock(f.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
            return f
        except OSError:
            time.sleep(0.4)


def _should_download_runtime_file(rel_under_asset: str, with_thumb: bool = False) -> bool:
    norm = rel_under_asset.replace("\\", "/")
    norm_l = norm.lower()
    if not norm_l.startswith("simready_usd/"):
        return False
    # Skip redundant DCC source_assets (duplicates textures), runnable physics wrappers, MDL shaders, and logs
    if (
        "/source_assets/" in norm_l
        or "/runnables/" in norm_l
        or "/.simready/" in norm_l
        or norm_l.endswith(".mdl")
    ):
        return False
    if "/.thumbs/" in norm_l:
        return with_thumb and (norm_l.endswith(".usd.png") or norm_l.endswith(".usda.png"))
    return True


def _record_credit(asset_id: str, project_blend_rel: str) -> None:
    cred = E.ROOT / "assets" / "CREDITS.md"
    cred.parent.mkdir(parents=True, exist_ok=True)
    txt = cred.read_text(encoding="utf-8") if cred.is_file() else "# External Assets & Sound Credits\n\n"
    line = (
        f"- `{asset_id}` (NVIDIA SimReady Assets, CC-BY-4.0) "
        f"https://huggingface.co/datasets/{DATASET_REPO} [{project_blend_rel}]"
    )
    if line not in txt:
        section = "## Models & Textures"
        marker = section + "\n"
        if marker in txt:
            txt = txt.replace(marker, marker + line + "\n", 1)
        else:
            txt = txt + f"\n{marker}{line}\n"
        cred.write_text(txt, encoding="utf-8")

    dl_log = E.ROOT / "assets" / "simready" / "DOWNLOADS.md"
    dl_log.parent.mkdir(parents=True, exist_ok=True)
    dl_line = f"- `{asset_id}` — NVIDIA SimReady Assets (CC-BY-4.0) -> `{project_blend_rel}`\n"
    existing = dl_log.read_text(encoding="utf-8") if dl_log.is_file() else "# NVIDIA SimReady Downloads (CC-BY-4.0)\n\n"
    if dl_line not in existing:
        dl_log.write_text(existing + dl_line, encoding="utf-8")


def _materialize_to_project(cache_dir: Path, asset_id: str) -> dict[str, Any]:
    proj_dir = E.ROOT / "assets" / "simready" / asset_id
    proj_dir.mkdir(parents=True, exist_ok=True)

    result: dict[str, Any] = {
        "asset_id": asset_id,
        "cache_dir": str(cache_dir),
        "project_dir": str(proj_dir),
    }

    src_tex_dir = cache_dir / "textures"
    if src_tex_dir.is_dir():
        dst_tex_dir = proj_dir / "textures"
        dst_tex_dir.mkdir(parents=True, exist_ok=True)
        for tex_file in src_tex_dir.iterdir():
            if not tex_file.is_file():
                continue
            dst_file = dst_tex_dir / tex_file.name
            if not dst_file.is_file() or dst_file.stat().st_size != tex_file.stat().st_size:
                shutil.copy2(tex_file, dst_file)

    for fname in (f"{asset_id}.blend", "meta.json", "preview.png", "thumbnail.png"):
        src = cache_dir / fname
        if src.is_file():
            dst = proj_dir / fname
            if not dst.is_file() or dst.stat().st_size != src.stat().st_size:
                shutil.copy2(src, dst)
            if fname.endswith(".blend"):
                result["blend"] = str(dst)
                result["blend_rel"] = dst.relative_to(E.ROOT).as_posix()
            elif fname == "meta.json":
                result["meta"] = json.loads(dst.read_text(encoding="utf-8"))
            elif fname == "preview.png":
                result["preview"] = str(dst)

    rel_for_credit = result.get("blend_rel") or f"assets/simready/{asset_id}"
    _record_credit(asset_id, rel_for_credit)
    return result


def fetch_asset(
    asset_id: str,
    force: bool = False,
    convert_blend: bool = True,
    render_preview: bool = False,
    with_thumb: bool = False,
) -> dict[str, Any]:
    cache_dir = get_cache_root() / asset_id
    cached_blend = cache_dir / f"{asset_id}.blend"
    cached_meta = cache_dir / "meta.json"

    lk = _acquire_lock(asset_id)
    try:
        if not force and convert_blend and cached_blend.is_file() and cached_blend.stat().st_size > 1024:
            print(f"[simready] cache hit (offline): {cached_blend}", flush=True)
            return _materialize_to_project(cache_dir, asset_id)

        tree_suffix = f"/api/datasets/{DATASET_REPO}/tree/main/{urllib.parse.quote(asset_id)}?recursive=true"
        print(f"[simready] Listing runtime files for {asset_id}...", flush=True)
        active_endpoint, items = _http_get_json_with_failover(tree_suffix, timeout=40)
        if not isinstance(items, list) or not items:
            raise RuntimeError(f"Asset '{asset_id}' not found in {DATASET_REPO}")

        prefix = f"{asset_id}/"
        runtime_files: list[tuple[str, int]] = []
        root_usd_rel: str | None = None

        # Prefer exact root USD from local catalog if present
        try:
            cat = load_catalog()
            hit = next((a for a in cat.get("assets", []) if a.get("id") == asset_id), None)
            if hit and hit.get("usd"):
                root_usd_rel = str(hit["usd"])
        except Exception:
            pass

        for item in items:
            if item.get("type") != "file":
                continue
            full_path = str(item.get("path", ""))
            if not full_path.startswith(prefix):
                continue
            rel = full_path[len(prefix) :]
            if not _should_download_runtime_file(rel, with_thumb=with_thumb):
                continue
            runtime_files.append((rel, int(item.get("size") or 0)))
            if root_usd_rel is None:
                parts = rel.replace("\\", "/").split("/")
                if len(parts) == 2 and parts[0] == "simready_usd" and parts[1].lower().endswith((".usd", ".usda", ".usdc")):
                    root_usd_rel = rel

        if not root_usd_rel:
            raise RuntimeError(f"Could not identify root USD file inside '{asset_id}/simready_usd/'")

        total_mb = sum(sz for _, sz in runtime_files) / 1e6
        print(
            f"[simready] Downloading {len(runtime_files)} runtime files (~{total_mb:.1f} MB via {active_endpoint}; skipping source_assets)...",
            flush=True,
        )

        # Prioritize active_endpoint, keep remaining mirrors as failover
        endpoints = [active_endpoint] + [e for e in get_hf_endpoints() if e != active_endpoint]
        usd_stage = cache_dir / "usd_stage"
        resolve_prefix = f"/datasets/{DATASET_REPO}/resolve/main/{urllib.parse.quote(asset_id)}"
        for rel, size in runtime_files:
            rel_url_path = f"{resolve_prefix}/{urllib.parse.quote(rel, safe='/')}"
            dst = usd_stage / Path(rel)
            ok, used_ep = _http_download_with_failover(endpoints, rel_url_path, dst, expected_size=size if size > 0 else None)
            if not ok:
                raise RuntimeError(f"Failed to download {rel} from all endpoints")
            if used_ep != endpoints[0]:
                endpoints = [used_ep] + [e for e in endpoints if e != used_ep]
            if "/.thumbs/" in rel.lower() and dst.suffix.lower() == ".png":
                thumb_dst = cache_dir / "thumbnail.png"
                if not thumb_dst.is_file():
                    shutil.copy2(dst, thumb_dst)

        root_usd_local = usd_stage / Path(root_usd_rel)
        if not root_usd_local.is_file():
            raise RuntimeError(f"Downloaded stage missing root USD: {root_usd_local}")

        if convert_blend:
            blender = E.find_blender()
            if not blender:
                raise RuntimeError("Blender executable not found; set BLENDER_EXE or config.json blender_exe.")
            converter = HERE / "simready_usd_to_blend.py"
            cmd = [
                blender,
                "-b",
                "-Y",
                "--factory-startup",
                "--python",
                str(converter),
                "--",
                "--asset-id",
                asset_id,
                "--usd",
                str(root_usd_local),
                "--out-blend",
                str(cached_blend),
                "--out-meta",
                str(cached_meta),
            ]
            if render_preview:
                cmd.extend(["--preview", str(cache_dir / "preview.png")])
            print(f"[simready] Converting OpenUSD -> self-contained Cycles .blend via {Path(blender).name}...", flush=True)
            res = subprocess.run(
                cmd,
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT,
                text=True,
                encoding="utf-8",
                errors="replace",
                timeout=300,
            )
            if res.returncode != 0 or not cached_blend.is_file():
                tail = "\n".join(res.stdout.splitlines()[-30:])
                raise RuntimeError(f"Blender USD conversion failed (exit {res.returncode}):\n{tail}")
            # Remove unpacked USD staging copies once textures are packed inside cached .blend to save disk
            shutil.rmtree(usd_stage, ignore_errors=True)
            print(f"[simready] Cached self-contained .blend ({cached_blend.stat().st_size / 1e6:.2f} MB) -> {cached_blend}", flush=True)

        return _materialize_to_project(cache_dir, asset_id)
    finally:
        lk.close()


def _flag(argv: list[str], name: str, default: str = "") -> str:
    f = f"--{name}"
    if f in argv:
        idx = argv.index(f)
        if idx + 1 < len(argv):
            return argv[idx + 1]
    return default


def main() -> int:
    E.init_utf8()
    argv = sys.argv[1:]
    if not argv or argv[0] in ("-h", "--help"):
        print(__doc__.strip())
        return 0

    cmd = argv[0].lower()
    if cmd == "categories":
        data = load_catalog()
        counts: dict[str, int] = {}
        for item in data.get("assets") or []:
            c = str(item.get("cat") or "misc")
            counts[c] = counts.get(c, 0) + 1
        for k, v in sorted(counts.items(), key=lambda kv: (-kv[1], kv[0])):
            print(f"{k:24s} {v}")
        print(f"TOTAL: {len(data.get('assets') or [])} assets (CC-BY-4.0)")
        return 0

    if cmd == "search":
        cat_f = _flag(argv, "cat")
        dom_f = _flag(argv, "domain")
        limit = int(_flag(argv, "limit", "20") or "20")
        as_json = "--json" in argv
        skip_next = False
        terms: list[str] = []
        for tok in argv[1:]:
            if skip_next:
                skip_next = False
                continue
            if tok in ("--cat", "--domain", "--limit"):
                skip_next = True
                continue
            if tok.startswith("--"):
                continue
            terms.append(tok)
        hits = search_catalog(terms, cat_filter=cat_f, domain_filter=dom_f, limit=limit)
        if as_json:
            print(json.dumps({"count": len(hits), "matches": hits}, indent=2))
            return 0
        for item in hits:
            ext = item.get("ext")
            ext_s = f"{ext[0]:.2f}x{ext[1]:.2f}x{ext[2]:.2f}m" if isinstance(ext, list) and len(ext) == 3 else "-"
            dom = item.get("domain") or "-"
            lbl = item.get("label") or ""
            print(f"{item['id']} | cat={item.get('cat','')} | domain={dom} | ext={ext_s} | {lbl}")
        print(f"({len(hits)} matches)")
        return 0

    if cmd == "info":
        if len(argv) < 2:
            print("Usage: simready.py info <asset_id>", file=sys.stderr)
            return 2
        aid = argv[1]
        data = load_catalog()
        hit = next((a for a in data.get("assets", []) if a.get("id") == aid), None)
        if not hit:
            print(f"Not found in catalog: {aid}", file=sys.stderr)
            return 1
        cached = (get_cache_root() / aid / f"{aid}.blend").is_file()
        print(json.dumps({**hit, "cached_blend": cached, "cache_dir": str(get_cache_root() / aid)}, indent=2))
        return 0

    if cmd == "get":
        if len(argv) < 2:
            print("Usage: simready.py get <asset_id> [--force] [--no-blend] [--preview]", file=sys.stderr)
            return 2
        aid = argv[1]
        info = fetch_asset(
            aid,
            force="--force" in argv,
            convert_blend="--no-blend" not in argv,
            render_preview="--preview" in argv,
            with_thumb="--with-thumb" in argv,
        )
        print(json.dumps(info, indent=2))
        return 0

    print(f"Unknown command: {cmd}", file=sys.stderr)
    return 2


if __name__ == "__main__":
    raise SystemExit(main())
