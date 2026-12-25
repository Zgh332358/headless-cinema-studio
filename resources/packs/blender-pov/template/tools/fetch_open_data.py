"""Curated starter open-source asset fetcher (100% CC0 / CC-BY / open-access, zero login).
Downloads a lightweight, verified starter pack across all four pillars used by backyard-pov:
  1. Poly Haven (CC0): 1 pure-sky HDRI + 3 staple PBR textures + 1 scanned 3D .blend model
  2. ambientCG (CC0): 1 real scanned LeafSet + 1 fabric/imperfection PBR pack
  3. Cleveland Museum of Art Open Access (CC0): 2 landscape artworks for framed wall art
  4. Wikimedia Commons (CC0 / CC-BY): 2 real nature field audio recordings for audio/engine.py verification

Every downloaded item is isolated under assets/ and logged with exact author, URL, and license in assets/CREDITS.md.

Usage:
  .\\venv\\Scripts\\python.exe tools\\fetch_open_data.py
"""
from __future__ import annotations

import json
import os
import subprocess
import sys
import urllib.parse
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
sys.path.insert(0, str(HERE))
import env as E  # noqa: E402

UA = {"User-Agent": "pov-film-lab-starter-fetch/1.0 (https://github.com/RezAIT00/agent-demos)"}


def _get_json(url: str) -> dict:
    req = urllib.request.Request(url, headers=UA)
    with urllib.request.urlopen(req, timeout=45) as resp:
        return json.loads(resp.read().decode("utf-8"))


def _download_binary(url: str, dst: Path) -> int:
    if dst.is_file() and dst.stat().st_size > 256:
        print(f"  cached {dst.relative_to(ROOT)}")
        return dst.stat().st_size
    dst.parent.mkdir(parents=True, exist_ok=True)
    tmp = dst.with_suffix(dst.suffix + f".{os.getpid()}.part")
    req = urllib.request.Request(url, headers=UA)
    with urllib.request.urlopen(req, timeout=120) as resp:
        data = resp.read()
    tmp.write_bytes(data)
    os.replace(tmp, dst)
    print(f"  ok {dst.relative_to(ROOT)} ({len(data) / 1e6:.2f} MB)")
    return len(data)


def _append_credit(section_header: str, line: str) -> None:
    cred = ROOT / "assets" / "CREDITS.md"
    txt = cred.read_text(encoding="utf-8") if cred.is_file() else "# External Assets & Sound Credits\n\n"
    if line.strip() in txt:
        return
    marker = section_header.rstrip("\n") + "\n"
    if marker in txt:
        txt = txt.replace(marker, marker + line.rstrip("\n") + "\n", 1)
    else:
        txt = txt + f"\n{marker}{line.rstrip()}\n"
    cred.write_text(txt, encoding="utf-8")


def _run_tool(script: str, *args: str) -> bool:
    cmd = [sys.executable, str(HERE / script), *args]
    res = subprocess.run(cmd, cwd=str(ROOT), stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, encoding="utf-8", errors="replace")
    for line in res.stdout.splitlines():
        print(" ", line)
    return res.returncode == 0


def _pick_polyhaven_id(asset_type: str, preferred: list[str], keywords: list[str]) -> str | None:
    cat_p = ROOT / "assets" / f"catalog_{asset_type}.json"
    if not cat_p.is_file():
        _run_tool("ph.py", "search", asset_type, keywords[0])
    if not cat_p.is_file():
        return preferred[0] if preferred else None
    cat = json.loads(cat_p.read_text(encoding="utf-8"))
    for pid in preferred:
        if pid in cat:
            return pid
    for k, v in sorted(cat.items()):
        hay = (k + " " + v.get("name", "") + " " + " ".join(v.get("tags", []) + v.get("categories", []))).lower()
        if all(w in hay for w in keywords):
            return k
    return None


def fetch_polyhaven() -> None:
    print("\n=== 1. Poly Haven CC0 (HDRI + PBR Textures + 3D Scan Model) ===")
    hdri_id = _pick_polyhaven_id(
        "hdris",
        ["kloofendal_48d_partly_cloudy_puresky", "citrus_orchard_road_puresky", "sunflowers_puresky"],
        ["puresky"],
    )
    if hdri_id:
        _run_tool("ph.py", "hdri", hdri_id, "2k")

    for pref, kw in (
        (["oak_veneer_01", "wood_floor_deck"], ["oak"]),
        (["rough_linen", "fabric_pattern_07"], ["linen"]),
        (["brown_mud_02", "forest_ground_04", "dirt_floor"], ["mud"]),
    ):
        tid = _pick_polyhaven_id("textures", pref, kw)
        if tid:
            _run_tool("ph.py", "texture", tid, "1k")

    mid = _pick_polyhaven_id(
        "models",
        ["coffee_table_round_01", "wooden_table_02", "MidCenturyLoungeChair_01", "painted_wooden_chair_01"],
        ["chair"],
    )
    if mid:
        _run_tool("ph.py", "model", mid, "1k")


def fetch_ambientcg() -> None:
    print("\n=== 2. ambientCG CC0 (Leaf Scan + Fabric Imperfections) ===")
    for aid in ("LeafSet024", "Fabric030"):
        _run_tool("acg.py", "get", aid, "1K", "JPG")


def fetch_cleveland_art() -> None:
    print("\n=== 3. Cleveland Museum of Art Open Access CC0 (Framed Wall Art) ===")
    try:
        url = "https://openaccess-api.clevelandart.org/api/artworks/?has_image=1&cc0=1&q=landscape&limit=4"
        data = _get_json(url)
        saved = 0
        for item in data.get("data", []):
            img_url = item.get("images", {}).get("web", {}).get("url")
            if not img_url:
                continue
            acc = str(item.get("accession_number", f"art_{saved}")).replace("/", "_")
            title = str(item.get("title", "Landscape")).replace("\n", " ").strip()
            creators = item.get("creators") or []
            artist = creators[0].get("description", "Unknown") if creators else "Unknown"
            page_url = item.get("url", "https://www.clevelandart.org/open-access")
            dst = ROOT / "assets" / "art" / f"cma_{acc}.jpg"
            _download_binary(img_url, dst)
            _append_credit(
                "## Models & Textures",
                f"- {title} ({artist}), Cleveland Museum of Art Open Access (CC0 1.0) {page_url} [assets/art/{dst.name}]",
            )
            saved += 1
            if saved >= 2:
                break
    except Exception as exc:
        print(f"  WARN Cleveland Art fetch skipped: {exc}")


def fetch_wikimedia_audio() -> None:
    print("\n=== 4. Wikimedia Commons Real Audio Recordings (CC0 / CC-BY) ===")
    # Query verified real nature/garden recordings via official MediaWiki API (no scraping)
    candidates = [
        ("Northern_Dog-day_Cicada_(Neotibicen_canicularis)_singing.webm", "cicada_field.webm"),
        ("Bird_singing_in_a_garden.ogg", "garden_birds.ogg"),
    ]
    downloaded = 0
    for wiki_title, local_name in candidates:
        try:
            q = urllib.parse.urlencode(
                {
                    "action": "query",
                    "titles": f"File:{wiki_title}",
                    "prop": "imageinfo",
                    "iiprop": "url|size|extmetadata",
                    "format": "json",
                }
            )
            data = _get_json(f"https://commons.wikimedia.org/w/api.php?{q}")
            pages = data.get("query", {}).get("pages", {})
            for page in pages.values():
                infos = page.get("imageinfo") or []
                if not infos:
                    continue
                info = infos[0]
                file_url = info.get("url")
                if not file_url:
                    continue
                meta = info.get("extmetadata", {})
                lic = meta.get("LicenseShortName", {}).get("value", "CC")
                artist = meta.get("Artist", {}).get("value", "Wikimedia contributor")
                # Strip any HTML tags from artist string cleanly
                import re
                artist = re.sub(r"<[^>]+>", "", artist).strip()
                dst = ROOT / "assets" / "audio" / local_name
                _download_binary(file_url, dst)
                _append_credit(
                    "## Sound Recordings & Acoustic Measurements (HRTF / RIR)",
                    f"- {wiki_title} by {artist} ({lic}) https://commons.wikimedia.org/wiki/File:{wiki_title} [assets/audio/{local_name}]",
                )
                downloaded += 1
        except Exception as exc:
            print(f"  WARN Wikimedia fetch for {wiki_title}: {exc}")

    # If fewer than 2 files downloaded, search Wikimedia Commons for a small CC0/CC-BY bird/nature .ogg file
    if downloaded < 2:
        try:
            q = urllib.parse.urlencode(
                {
                    "action": "query",
                    "list": "search",
                    "srnamespace": "6",
                    "srsearch": "birdsong OR birds garden filetype:audio",
                    "srlimit": "8",
                    "format": "json",
                }
            )
            sr = _get_json(f"https://commons.wikimedia.org/w/api.php?{q}")
            for hit in sr.get("query", {}).get("search", []):
                if downloaded >= 2:
                    break
                title = hit["title"]
                if not title.lower().endswith((".ogg", ".wav", ".flac")):
                    continue
                q2 = urllib.parse.urlencode(
                    {
                        "action": "query",
                        "titles": title,
                        "prop": "imageinfo",
                        "iiprop": "url|size|extmetadata",
                        "format": "json",
                    }
                )
                d2 = _get_json(f"https://commons.wikimedia.org/w/api.php?{q2}")
                for page in d2.get("query", {}).get("pages", {}).values():
                    infos = page.get("imageinfo") or []
                    if not infos:
                        continue
                    info = infos[0]
                    if int(info.get("size", 99_000_000)) > 8_000_000:
                        continue
                    meta = info.get("extmetadata", {})
                    lic = meta.get("LicenseShortName", {}).get("value", "")
                    if not any(tag in lic.upper() for tag in ("CC0", "CC BY", "CC-BY", "PUBLIC DOMAIN")):
                        continue
                    import re
                    artist = re.sub(r"<[^>]+>", "", meta.get("Artist", {}).get("value", "Wikimedia contributor")).strip()
                    ext = Path(title).suffix.lower()
                    dst = ROOT / "assets" / "audio" / f"amb_birds_{downloaded}{ext}"
                    _download_binary(info["url"], dst)
                    slug = urllib.parse.quote(title.replace("File:", "").replace(" ", "_"))
                    _append_credit(
                        "## Sound Recordings & Acoustic Measurements (HRTF / RIR)",
                        f"- {title} by {artist} ({lic}) https://commons.wikimedia.org/wiki/File:{slug} [assets/audio/{dst.name}]",
                    )
                    downloaded += 1
        except Exception as exc:
            print(f"  WARN fallback Wikimedia audio search: {exc}")


def main() -> int:
    E.init_utf8()
    print(f"=== Fetching Verified Open-Source Starter Pack -> {ROOT / 'assets'} ===")
    fetch_polyhaven()
    fetch_ambientcg()
    fetch_cleveland_art()
    fetch_wikimedia_audio()
    print("\nStarter open-source pack fetch finished. Credits logged in assets/CREDITS.md & assets/ph/DOWNLOADS.md.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
