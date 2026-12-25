"""Download verified CC0 / Public Domain / CC-BY real recordings from Wikimedia Commons API
for the SOUND soundtrack and log exact attribution into assets/CREDITS.md.
Also renders diagnostic spectrograms into work/SOUND/inspect/ for blind visual QA.
"""
from __future__ import annotations

import json
import os
import re
import sys
import urllib.parse
import urllib.request
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parent.parent.parent
sys.path.insert(0, str(ROOT / "audio"))
import check as C  # noqa: E402
import engine as E  # noqa: E402

UA = {"User-Agent": "pov-film-lab-sound/1.0 (https://github.com/RezAIT00/agent-demos)"}

DOWNLOADS = [
    ("File:Clock ticking.ogg", "wall_clock_tick.ogg"),
    ("File:Gentle breeze and birds singing.ogg", "amb_breeze_birds.ogg"),
    ("File:Walking in sandals (Gravity Sound).wav", "footsteps_patio.wav"),
    ("File:Wooden stairs (Gravity Sound).wav", "footsteps_wood.wav"),
]


def _get_json(url: str) -> dict:
    req = urllib.request.Request(url, headers=UA)
    with urllib.request.urlopen(req, timeout=45) as resp:
        return json.loads(resp.read().decode("utf-8"))


def _append_credit(line: str) -> None:
    cred = ROOT / "assets" / "CREDITS.md"
    txt = cred.read_text(encoding="utf-8") if cred.is_file() else "# External Assets & Sound Credits\n\n"
    if line.strip() in txt:
        return
    section = "## Sound Recordings & Acoustic Measurements (HRTF / RIR)\n"
    if section in txt:
        txt = txt.replace(section, section + line.rstrip("\n") + "\n", 1)
    else:
        txt = txt.rstrip() + f"\n\n{section}{line.rstrip()}\n"
    cred.write_text(txt, encoding="utf-8")


def main() -> int:
    titles = [t for t, _ in DOWNLOADS]
    q = urllib.parse.urlencode(
        {
            "action": "query",
            "titles": "|".join(titles),
            "prop": "imageinfo",
            "iiprop": "url|size|extmetadata",
            "format": "json",
        }
    )
    pages = _get_json("https://commons.wikimedia.org/w/api.php?" + q)["query"]["pages"]
    by_title = {p["title"]: p for p in pages.values() if "title" in p}

    inspect_dir = ROOT / "work" / "SOUND" / "inspect"
    inspect_dir.mkdir(parents=True, exist_ok=True)

    for wiki_title, local_name in DOWNLOADS:
        p = by_title.get(wiki_title)
        if not p or not p.get("imageinfo"):
            print(f"WARN missing {wiki_title}")
            continue
        inf = p["imageinfo"][0]
        url = inf["url"]
        meta = inf.get("extmetadata", {})
        lic = meta.get("LicenseShortName", {}).get("value", "Unknown").strip()
        artist = re.sub(r"<[^>]+>", "", meta.get("Artist", {}).get("value", "Wikimedia contributor")).strip()
        artist = " ".join(artist.split())

        dst = ROOT / "assets" / "audio" / local_name
        if not dst.is_file() or dst.stat().st_size < 256:
            dst.parent.mkdir(parents=True, exist_ok=True)
            tmp = dst.with_suffix(dst.suffix + f".{os.getpid()}.part")
            req = urllib.request.Request(url, headers=UA)
            with urllib.request.urlopen(req, timeout=120) as resp:
                data = resp.read()
            tmp.write_bytes(data)
            os.replace(tmp, dst)
            print(f"DOWNLOADED {local_name} ({len(data)/1024:.0f} KB) | {lic} | {artist}")
        else:
            print(f"CACHED {local_name}")

        slug = urllib.parse.quote(wiki_title.replace("File:", "").replace(" ", "_"))
        credit_line = f"- {wiki_title} by {artist} ({lic}) https://commons.wikimedia.org/wiki/File:{slug} [assets/audio/{local_name}]"
        _append_credit(credit_line)

        x = E.load_recording(dst)
        dur = len(x) / E.SR
        rms = float(np.sqrt(np.mean(x**2)))
        peak = float(np.max(np.abs(x)))
        print(f"  acoustic: dur={dur:.3f}s rms={20*np.log10(rms+1e-9):.1f}dBFS peak={20*np.log10(peak+1e-9):.1f}dBFS")
        C.render_spectrogram(x[: min(len(x), 30 * E.SR)], E.SR, inspect_dir / f"{dst.stem}_spec.png")

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
