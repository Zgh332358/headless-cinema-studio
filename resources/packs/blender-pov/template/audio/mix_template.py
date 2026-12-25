"""Reusable spatial audio mix template wired to core/camera.json, core/events.json, and core/wind.py.
Uses ONLY real recordings stored under assets/audio/ (never synthesizes sound effects).

Usage:
  .\\venv\\Scripts\\python.exe audio\\mix_template.py [--dur 2.0] [--out audio\\mix_preview.wav]
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
sys.path.insert(0, str(HERE))
sys.path.insert(0, str(ROOT / "core"))
sys.path.insert(0, str(ROOT / "tools"))
import engine as E_AUD  # noqa: E402
import env as E_ENV  # noqa: E402
import layout as L  # noqa: E402
import wind  # noqa: E402


def _find_first_audio(folder: Path, keywords: tuple[str, ...]) -> Path | None:
    if not folder.is_dir():
        return None
    files = sorted(p for p in folder.rglob("*") if p.is_file() and p.suffix.lower() in (".wav", ".flac", ".ogg", ".mp3", ".webm"))
    for kw in keywords:
        for p in files:
            if kw in p.name.lower():
                return p
    return files[0] if files else None


def main() -> int:
    E_ENV.init_utf8()
    av = sys.argv[1:]
    opt = lambda n, d=None: av[av.index("--" + n) + 1] if "--" + n in av else d

    dur = float(opt("dur", L.FRAMES / L.FPS))
    out_wav = Path(opt("out", "audio/mix.wav"))
    if not out_wav.is_absolute():
        out_wav = ROOT / out_wav

    audio_root = ROOT / "assets" / "audio"
    amb_file = _find_first_audio(audio_root, ("amb", "bird", "garden", "nature", "wind", "forest"))
    if amb_file is None:
        raise SystemExit(
            f"No real audio recordings found in {audio_root}. Run `tools/fetch_open_data.py` first to download CC0/CC-BY starter recordings."
        )

    listener = E_AUD.ListenerTrack(duration_s=dur)
    mix = np.zeros((listener.n_samples, 2), dtype=np.float32)

    # 1. Exterior ambient bed placed in 3D yard direction, modulated gently by core/wind.py
    raw_amb = E_AUD.load_recording(amb_file)
    amb_loop = E_AUD.rms_normalize(E_AUD.loop_crossfade(raw_amb, duration_s=dur, xfade_s=0.8), target_dbfs=-22.0)
    wind_env = np.array([0.70 + 0.60 * float(wind.at(float(t), 0.0, 6.0)) for t in listener.tb], dtype=np.float32)
    yard_bed = listener.spatialize(amb_loop, start_s=0.0, world_pos=(-2.5, 9.0, 3.0), gain_db=6.0, env_per_block=wind_env)

    # Optional dynamic door-opening acoustic transition (muffled indoors -> open outdoors)
    ev_path = ROOT / "core" / "events.json"
    door_t = 0.5 * dur
    if ev_path.is_file():
        beats = json.loads(ev_path.read_text(encoding="utf-8")).get("beats_s", {})
        if "door_open" in beats and beats["door_open"] < dur:
            door_t = float(beats["door_open"])
    t_samp = np.arange(listener.n_samples, dtype=np.float32) / E_AUD.SR
    open_curve = E_AUD.smoothstep(max(0.0, door_t - 0.2), min(dur, door_t + 0.8), t_samp)
    mix += E_AUD.door_occlusion(yard_bed, open_curve, closed_fc=520.0, closed_db=-9.0)

    # 2. Optional second real recording (e.g. close bird / insect / breeze detail) placed on opposite azimuth
    second_file = _find_first_audio(audio_root, ("cicada", "wren", "finch", "sparrow", "foot", "step", "rain"))
    if second_file and second_file != amb_file:
        raw2 = E_AUD.load_recording(second_file)
        clip2 = E_AUD.fade(E_AUD.rms_normalize(E_AUD.loop_crossfade(raw2, duration_s=dur, xfade_s=0.5), target_dbfs=-26.0))
        mix += listener.spatialize(clip2, start_s=0.0, world_pos=(3.5, 8.0, 2.5), gain_db=3.0)

    # 3. Optional real measured RIR convolution if present under assets/audio/rir/
    rir_file = _find_first_audio(audio_root / "rir", ("rir", "room", "ir"))
    if rir_file is not None:
        indoor_rev = E_AUD.convolve_rir(mix.mean(axis=1), rir_file, wet_db=-14.0)
        mix += indoor_rev * (1.0 - open_curve[:, None])

    stats = E_AUD.finalize_mix(mix, out_wav, target_lufs=-16.0, ceiling_dbtp=-1.6)
    print(f"MIX OK: {stats}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
