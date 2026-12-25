"""Production 2K/4K real-world open-source asset pre-fetcher for the 10-agent 'Backyard -> Back Door -> Living Room' film.
Pre-downloads shared CC0/Public-Domain assets BEFORE the 10 parallel agents start so they never fight over downloads.

Downloads:
  - Poly Haven 4K PureSky HDRI
  - Poly Haven 2K PBR textures: oak_veneer_01, plastered_wall, concrete_floor_worn_001, weathered_brown_planks,
    bark_brown_02, farm_soil, withered_grass, rough_linen
  - Poly Haven 2K 3D scanned models: ArmChair_01, sofa_02, coffee_table_round_01, outdoor_table_chair_set_01,
    potted plants/shrubs, lamp, mug/books/props (dynamically verified against live Poly Haven catalog!)
  - ambientCG 2K scans: LeafSet024, LeafSet010, SurfaceImperfections003 (or first verified imperfection pack)
  - The Met Museum CC0 antique medallion rug texture (object 447487, same as backyard-pov!)
  - Real open-licensed audio recordings (footsteps, room ambience, birds, breeze) via Wikimedia Commons API
  - Real reference photographs for CRITIC in review/reference/ via Wikimedia Commons API
"""
from __future__ import annotations

import json
import os
import re
import subprocess
import sys
import urllib.parse
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
sys.path.insert(0, str(HERE))
import env as E  # noqa: E402

UA = {"User-Agent": "pov-film-lab-10agent-fetch/1.0 (https://github.com/RezAIT00/agent-demos)"}


def _get_json(url: str) -> dict:
    req = urllib.request.Request(url, headers=UA)
    with urllib.request.urlopen(req, timeout=45) as resp:
        return json.loads(resp.read().decode("utf-8"))


def _dl(url: str, dst: Path) -> bool:
    if dst.is_file() and dst.stat().st_size > 256:
        print(f"  cached {dst.relative_to(ROOT)}")
        return True
    dst.parent.mkdir(parents=True, exist_ok=True)
    tmp = dst.with_suffix(dst.suffix + f".{os.getpid()}.part")
    try:
        req = urllib.request.Request(url, headers=UA)
        with urllib.request.urlopen(req, timeout=120) as resp:
            data = resp.read()
        tmp.write_bytes(data)
        os.replace(tmp, dst)
        print(f"  ok {dst.relative_to(ROOT)} ({len(data) / 1e6:.2f} MB)")
        return True
    except Exception as exc:
        print(f"  WARN failed {dst.name}: {exc}")
        tmp.unlink(missing_ok=True)
        return False


def _credit(section: str, line: str) -> None:
    cred = ROOT / "assets" / "CREDITS.md"
    txt = cred.read_text(encoding="utf-8") if cred.is_file() else "# External Assets & Sound Credits\n\n"
    if line.strip() in txt:
        return
    marker = section.rstrip("\n") + "\n"
    if marker in txt:
        txt = txt.replace(marker, marker + line.rstrip("\n") + "\n", 1)
    else:
        txt = txt + f"\n{marker}{line.rstrip()}\n"
    cred.write_text(txt, encoding="utf-8")


def _run(script: str, *args: str) -> bool:
    res = subprocess.run(
        [sys.executable, str(HERE / script), *args],
        cwd=str(ROOT),
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        encoding="utf-8",
        errors="replace",
    )
    for line in res.stdout.splitlines():
        if any(line.startswith(p) for p in ("ok ", "cached ", "retry ", "Asset ", "No ", "download failed")):
            print(" ", line)
    return res.returncode == 0


def _pick_ph(cat: dict, preferred: list[str], terms: list[str]) -> str | None:
    for pid in preferred:
        if pid in cat:
            return pid
    for k, v in sorted(cat.items()):
        hay = (k + " " + v.get("name", "") + " " + " ".join(v.get("tags", []) + v.get("categories", []))).lower()
        if all(t in hay for t in terms):
            return k
    return None


def main() -> int:
    E.init_utf8()
    print("=== 1. Poly Haven 4K HDRI + 2K PBR Textures + 2K Scanned 3D Models ===")
    for t in ("hdris", "textures", "models"):
        if not (ROOT / "assets" / f"catalog_{t}.json").is_file():
            _run("ph.py", "search", t, "a")
    cat_h = json.loads((ROOT / "assets" / "catalog_hdris.json").read_text(encoding="utf-8"))
    cat_t = json.loads((ROOT / "assets" / "catalog_textures.json").read_text(encoding="utf-8"))
    cat_m = json.loads((ROOT / "assets" / "catalog_models.json").read_text(encoding="utf-8"))

    # 4K late-afternoon pure sky
    hid = _pick_ph(cat_h, ["citrus_orchard_road_puresky", "kloofendal_48d_partly_cloudy_puresky", "evening_road_01_puresky"], ["puresky"])
    if hid:
        print(f"  [HDRI 4K] {hid}")
        _run("ph.py", "hdri", hid, "4k")

    # 2K PBR textures across yard, house exterior, patio, interior
    tex_specs = [
        (["oak_veneer_01"], ["oak", "veneer"]),
        (["plastered_wall", "plastered_wall_02", "rough_plaster_02"], ["plaster", "wall"]),
        (["concrete_floor_worn_001", "concrete_pavement", "cracked_concrete_wall"], ["concrete", "worn"]),
        (["weathered_brown_planks", "wood_planks_dirt", "wooden_planks"], ["planks"]),
        (["bark_brown_02", "bark_willow", "tree_bark_01"], ["bark"]),
        (["farm_soil", "brown_mud_02"], ["soil"]),
        (["withered_grass", "leafy_grass", "brown_mud_leaves_01"], ["grass"]),
        (["rough_linen"], ["linen"]),
    ]
    for pref, terms in tex_specs:
        tid = _pick_ph(cat_t, pref, terms)
        if tid:
            print(f"  [TEX 2K] {tid}")
            _run("ph.py", "texture", tid, "2k")

    # 2K 3D scanned furniture, plants & props
    mod_specs = [
        (["ArmChair_01", "mid_century_lounge_chair", "modern_arm_chair_01"], ["arm", "chair"]),
        (["sofa_02", "sofa_03", "Sofa_01"], ["sofa"]),
        (["coffee_table_round_01", "wooden_table_02"], ["coffee", "table"]),
        (["outdoor_table_chair_set_01"], ["outdoor", "table"]),
        (["potted_plant_01", "potted_plant_02", "potted_plant_04"], ["potted", "plant"]),
        (["fern_02", "shrub_01", "nettle_plant"], ["fern"]),
        (["watering_can_metal_01", "wooden_crate_01", "terracotta_pot_01"], ["plant", "pot"]),
        (["brass_vase_01", "ceramic_mug_01", "coffee_cup_01", "book_encyclopedia_set_01"], ["book"]),
        (["modern_ceiling_lamp_01", "desk_lamp_arm_01", "standing_lamp_01"], ["lamp"]),
    ]
    picked_models: list[str] = []
    for pref, terms in mod_specs:
        mid = _pick_ph(cat_m, pref, terms)
        if mid and mid not in picked_models:
            picked_models.append(mid)
            print(f"  [MODEL 2K] {mid}")
            _run("ph.py", "model", mid, "2k")

    print("\n=== 2. ambientCG 2K Real Leaf Scans & Surface Imperfections ===")
    for aid in ("LeafSet024", "LeafSet010", "SurfaceImperfections003"):
        print(f"  [ACG 2K] {aid}")
        _run("acg.py", "get", aid, "2K", "JPG")

    print("\n=== 3. The Met Museum CC0 Antique Rug (Object 447487) ===")
    try:
        met = _get_json("https://collectionapi.metmuseum.org/public/collection/v1/objects/447487")
        rug_url = met.get("primaryImageSmall") or met.get("primaryImage")
        if rug_url:
            dst = ROOT / "assets" / "art" / "met_rug_447487.jpg"
            if _dl(rug_url, dst):
                _credit(
                    "## Models & Textures",
                    "- Carpet with a Geometricized Medallion Design (The Metropolitan Museum of Art, object 447487, CC0) https://www.metmuseum.org/art/collection/search/447487 [assets/art/met_rug_447487.jpg]",
                )
    except Exception as exc:
        print(f"  WARN Met rug fetch failed: {exc}")

    print("\n=== 4. Additional Real Open-Licensed Audio Recordings (Footsteps / Door / Nature) ===")
    audio_queries = [
        ("footsteps grass OR walking grass filetype:audio", "footsteps_grass"),
        ("footsteps wood OR footsteps floor filetype:audio", "footsteps_wood"),
        ("wind leaves OR wind trees filetype:audio", "wind_trees"),
        ("clock ticking OR room tone filetype:audio", "indoor_clock"),
    ]
    for query, stem in audio_queries:
        try:
            q = urllib.parse.urlencode({"action": "query", "list": "search", "srnamespace": "6", "srsearch": query, "srlimit": "6", "format": "json"})
            hits = _get_json(f"https://commons.wikimedia.org/w/api.php?{q}").get("query", {}).get("search", [])
            got = False
            for h in hits:
                title = h["title"]
                if not title.lower().endswith((".ogg", ".wav", ".flac")):
                    continue
                q2 = urllib.parse.urlencode({"action": "query", "titles": title, "prop": "imageinfo", "iiprop": "url|size|extmetadata", "format": "json"})
                pages = _get_json(f"https://commons.wikimedia.org/w/api.php?{q2}").get("query", {}).get("pages", {})
                for page in pages.values():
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
                    artist = re.sub(r"<[^>]+>", "", meta.get("Artist", {}).get("value", "Wikimedia contributor")).strip()
                    ext = Path(title).suffix.lower()
                    dst = ROOT / "assets" / "audio" / f"{stem}{ext}"
                    if _dl(info["url"], dst):
                        slug = urllib.parse.quote(title.replace("File:", "").replace(" ", "_"))
                        _credit(
                            "## Sound Recordings & Acoustic Measurements (HRTF / RIR)",
                            f"- {title} by {artist} ({lic}) https://commons.wikimedia.org/wiki/File:{slug} [assets/audio/{dst.name}]",
                        )
                        got = True
                        break
                if got:
                    break
        except Exception as exc:
            print(f"  WARN audio query '{stem}': {exc}")

    print("\n=== 5. Real Reference Photos for CRITIC (review/reference/) ===")
    ref_queries = [
        ("backyard lawn house afternoon sun", "ref_backyard_house.jpg"),
        ("wooden back door garden sunlight", "ref_back_door.jpg"),
        ("sunlit living room hardwood floor armchair", "ref_living_room.jpg"),
        ("maple tree canopy sunlight", "ref_tree_canopy.jpg"),
    ]
    for query, fname in ref_queries:
        try:
            q = urllib.parse.urlencode({"action": "query", "list": "search", "srnamespace": "6", "srsearch": f"{query} filetype:bitmap", "srlimit": "6", "format": "json"})
            hits = _get_json(f"https://commons.wikimedia.org/w/api.php?{q}").get("query", {}).get("search", [])
            for h in hits:
                title = h["title"]
                if not title.lower().endswith((".jpg", ".jpeg")):
                    continue
                q2 = urllib.parse.urlencode({"action": "query", "titles": title, "prop": "imageinfo", "iiprop": "url|size|extmetadata", "iiurlwidth": "1280", "format": "json"})
                pages = _get_json(f"https://commons.wikimedia.org/w/api.php?{q2}").get("query", {}).get("pages", {})
                done = False
                for page in pages.values():
                    infos = page.get("imageinfo") or []
                    if not infos:
                        continue
                    info = infos[0]
                    url = info.get("thumburl") or info.get("url")
                    if not url:
                        continue
                    dst = ROOT / "review" / "reference" / fname
                    if _dl(url, dst):
                        done = True
                        break
                if done:
                    break
        except Exception as exc:
            print(f"  WARN ref photo '{fname}': {exc}")

    print("\nDone fetching 10-agent real-world asset pack.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
