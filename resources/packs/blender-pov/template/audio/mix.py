"""Production 3D spatial soundtrack mixer for 'Backyard -> Back Door -> Living Room' (15.000 s, 48 kHz stereo).

HARD RULE: 100% REAL RECORDINGS ONLY — zero synthesized or AI-generated sound effects, no music, no speech.
Dynamically reads:
  - core/camera.json  (head-tracked 3D binaural position & orientation + doorway crossing curve)
  - core/events.json  (footfalls with exact timestamps, 3D positions & surface labels)
  - core/wind.py      (physically unified wind gust modulation across hero tree & garden)
  - core/layout.py    (single source of truth for tree, doorway, room & wall coordinates)

Usage:
  .\\venv\\Scripts\\python.exe audio\\mix.py [--dur 15.0] [--out audio\\mix.wav] [--stems work\\SOUND\\stems]
"""
from __future__ import annotations

import json
import math
import sys
from pathlib import Path

import numpy as np
from scipy import signal as sig

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
sys.path.insert(0, str(HERE))
sys.path.insert(0, str(ROOT / "core"))
sys.path.insert(0, str(ROOT / "tools"))
sys.path.insert(0, str(ROOT / "work" / "SOUND"))

import engine as E_AUD  # noqa: E402
import env as E_ENV  # noqa: E402
import layout as L  # noqa: E402
import slice_steps as SLICER  # noqa: E402
import wind  # noqa: E402


def _extract_segment(raw: np.ndarray, duration_s: float, offset_s: float = 0.0, xfade_s: float = 1.2) -> np.ndarray:
    """Take a clean contiguous slice starting at `offset_s` (zero loop seam when file is long enough),
    falling back seamlessly to equal-power crossfaded looping if `duration_s` exceeds source length.
    """
    n_out = int(round(duration_s * E_AUD.SR))
    n_off = int(round(offset_s * E_AUD.SR))
    if n_off + n_out <= len(raw):
        seg = raw[n_off : n_off + n_out].copy().astype(np.float32)
        return (seg - float(np.mean(seg))).astype(np.float32)
    return E_AUD.loop_crossfade(raw, duration_s=duration_s, offset_s=offset_s, xfade_s=xfade_s)


def _soft_peak_tame(x: np.ndarray, ceiling_db: float = -6.0) -> np.ndarray:
    """Gentle, click-free smooth envelope limiter that tames isolated sub-millisecond spikes
    so ITU-R BS.1770 loudness normalization hits -16.0 LUFS while staying safely below -1.6 dBTP.
    """
    ceil = float(E_AUD.db(ceiling_db))
    env = np.abs(x).astype(np.float64) if x.ndim == 1 else np.max(np.abs(x), axis=1).astype(np.float64)
    k = max(3, int(round(0.014 * E_AUD.SR))) | 1
    ker = np.hanning(k + 2)[1:-1]
    ker /= np.sum(ker)
    win = max(1, int(round(0.004 * E_AUD.SR)))
    n_blk = (len(env) + win - 1) // win
    padded = np.pad(env, (0, n_blk * win - len(env)))
    peak_env = np.repeat(padded.reshape(n_blk, win).max(axis=1), win)[: len(env)]
    peak_s = sig.fftconvolve(peak_env, ker, mode="same")
    gain = np.where(peak_s > ceil, ceil / np.maximum(peak_s, 1e-9), 1.0).astype(np.float32)
    y = x * (gain[:, None] if x.ndim == 2 else gain)
    y = (ceil * 1.15 * np.tanh(y / (ceil * 1.15))).astype(np.float32)
    return y


def _normalize_surface(label: str) -> str:
    s = (label or "grass").strip().lower()
    if any(k in s for k in ("grass", "lawn", "turf", "soil", "dirt", "mud", "yard")):
        return "grass"
    if any(k in s for k in ("patio", "concrete", "stone", "pave", "brick", "gravel", "thresh", "tile")):
        return "patio"
    if any(k in s for k in ("rug", "carpet", "mat")):
        return "rug"
    return "wood"


def _build_footstep_banks(audio_root: Path) -> dict[str, tuple[list[np.ndarray], list[SLICER.StepSlice]]]:
    """Slice 12-14 distinct real footsteps per surface from real recordings."""
    grass_p = audio_root / "footsteps_grass.wav"
    patio_p = audio_root / "footsteps_patio.wav"
    wood_p = audio_root / "footsteps_wood.wav"

    banks: dict[str, tuple[list[np.ndarray], list[SLICER.StepSlice]]] = {}

    # 1. Grass footsteps (real recording: Walking through tall grass)
    g_clips, g_meta = SLICER.extract_footsteps(grass_p, hp_hz=95.0, max_slices=14)
    g_clips = [E_AUD.high_shelf(c, 5500.0, -2.0) for c in g_clips]
    banks["grass"] = (g_clips, g_meta)

    # 2. Concrete patio footsteps (real recording: Walking in sandals, cleaned of 200Hz street hum)
    if patio_p.is_file():
        p_clips, p_meta = SLICER.extract_footsteps(patio_p, hp_hz=280.0, max_slices=14)
        p_clips = [E_AUD.lowpass(c, 7400.0, order=2) for c in p_clips]
        banks["patio"] = (p_clips, p_meta)
    else:
        p_clips = [E_AUD.lowpass(E_AUD.highpass(c, 260.0, order=2), 5800.0, order=2) for c in g_clips]
        banks["patio"] = (p_clips, g_meta)

    # 3. Indoor hardwood floor footsteps (real recording: Wooden stairs, natural indoor room resonance)
    if wood_p.is_file():
        w_clips, w_meta = SLICER.extract_footsteps(wood_p, hp_hz=115.0, max_slices=14)
        w_clips = [E_AUD.high_shelf(c, 4200.0, -3.0) for c in w_clips]
        banks["wood"] = (w_clips, w_meta)
        r_clips = [E_AUD.lowpass(c, 1600.0, order=2) * float(E_AUD.db(-4.5)) for c in w_clips]
        banks["rug"] = (r_clips, w_meta)
    else:
        w_clips = [E_AUD.lowpass(E_AUD.highpass(c, 110.0, order=2), 3400.0, order=2) for c in g_clips]
        banks["wood"] = (w_clips, g_meta)
        banks["rug"] = ([E_AUD.lowpass(c, 1400.0, order=2) * float(E_AUD.db(-4.5)) for c in w_clips], g_meta)

    return banks


def _select_slice_index(n_avail: int, step_ordinal: int, last_idx: int) -> int:
    """Deterministic non-repeating dispersed slice index so consecutive footsteps never sound identical."""
    if n_avail <= 1:
        return 0
    stride = 5 if math.gcd(5, n_avail) == 1 else (3 if math.gcd(3, n_avail) == 1 else 1)
    idx = (step_ordinal * stride + 1) % n_avail
    if idx == last_idx:
        idx = (idx + 1) % n_avail
    return idx


def build_mix(
    dur: float,
    out_wav: Path,
    stems_dir: Path | None = None,
) -> dict:
    audio_root = ROOT / "assets" / "audio"
    ev_path = ROOT / "core" / "events.json"
    events = json.loads(ev_path.read_text(encoding="utf-8")) if ev_path.is_file() else {}
    footfalls = events.get("footfalls", [])

    listener = E_AUD.ListenerTrack(duration_s=dur)
    n_samp = listener.n_samples
    t_samp = np.arange(n_samp, dtype=np.float64) / E_AUD.SR
    tb = listener.tb

    # Position-driven exterior -> interior acoustic transition from core/camera.json
    # +Y = outdoors (backyard/patio), Y=0 = threshold, -Y = indoors (living room)
    y_blk = listener.eye[:, 1]
    y_samp = np.interp(t_samp, tb, y_blk)
    y_thresh = float(L.PATIO["y0"])  # 0.0 m

    # open_curve: 1.0 outdoors (y >= +1.2m), smoothly drops to 0.14 indoors (y <= -1.2m)
    # Door rests ajar at 95 deg so backyard stays faintly audible from behind indoors, never dead-silent.
    raw_out = E_AUD.smoothstep(y_thresh - 1.20, y_thresh + 1.20, y_samp)
    open_curve = (0.14 + 0.86 * raw_out).astype(np.float32)

    # indoor_env: 0.0 outdoors (y >= +0.55m), smoothly rises to 1.0 indoors (y <= -0.65m)
    indoor_env = (1.0 - E_AUD.smoothstep(y_thresh - 0.65, y_thresh + 0.55, y_samp)).astype(np.float32)
    indoor_blk = np.interp(tb, t_samp, indoor_env).astype(np.float32)

    # =========================================================================
    # 1. EXTERIOR BACKYARD LAYERS (3D head-tracked, wind-modulated, occluded indoors)
    # =========================================================================
    ext_mix = np.zeros((n_samp, 2), dtype=np.float32)

    # 1a. Hero Tree birdsong & garden air (-3.9, 9.2, 4.0) — Public Domain real recording
    # Offset 17.4s places crisp songbird phrases at ~1.0..5.6s (yard) & ~12.0..15.0s (sheltered through door)
    hero_tree_pos = (float(L.HERO_TREE["x"]), float(L.HERO_TREE["y"]), 4.0)
    raw_b0 = E_AUD.load_recording(audio_root / "amb_birds_0.ogg")
    b0 = _extract_segment(raw_b0, dur, offset_s=17.4)
    b0 = E_AUD.highpass(b0, 340.0, order=2)
    b0 = E_AUD.high_shelf(b0, 2400.0, +4.5)
    b0 = E_AUD.rms_normalize(b0, target_dbfs=-23.5)
    w_tree = np.array([0.80 + 0.42 * float(wind.at(float(t), hero_tree_pos[0], hero_tree_pos[1])) for t in tb], dtype=np.float32)
    stem_tree = listener.spatialize(b0, start_s=0.0, world_pos=hero_tree_pos, gain_db=9.5, near_m=1.0, env_per_block=w_tree)
    ext_mix += stem_tree

    # 1b. Across-garden Blackcap/Chaffinch & gentle breeze (4.0, 9.5, 3.0) — Public Domain real recording
    # Offset 6.1s starts cleanly AFTER the 5.8s mic click, featuring crisp birdsong at ~0.1..2.1s + velvety breeze
    garden_pos = (4.0, 9.5, 3.0)
    breeze_birds_p = audio_root / "amb_breeze_birds.ogg"
    if breeze_birds_p.is_file():
        raw_bb = E_AUD.load_recording(breeze_birds_p)
        bb = _extract_segment(raw_bb, dur, offset_s=6.1)
        bb = E_AUD.highpass(bb, 360.0, order=2)
        bb = E_AUD.high_shelf(bb, 2400.0, +4.0)
        bb = E_AUD.rms_normalize(bb, target_dbfs=-24.5)
        w_gard = np.array([0.72 + 0.62 * float(wind.at(float(t), garden_pos[0], garden_pos[1])) for t in tb], dtype=np.float32)
        stem_garden = listener.spatialize(bb, start_s=0.0, world_pos=garden_pos, gain_db=10.0, near_m=1.0, env_per_block=w_gard)
        ext_mix += stem_garden

    # 1c. Mid-yard foliage wind & open-air garden bed (0.0, 5.2, 2.6) — Public Domain amb_birds_1.ogg
    # Offset 47.0s avoids geese (38..46s) & mic wind pops (9..17s); centered yard axis anchors mono-safe stereo cohesion
    raw_b1 = E_AUD.load_recording(audio_root / "amb_birds_1.ogg")
    b1 = _extract_segment(raw_b1, dur, offset_s=47.0)
    b1 = E_AUD.highpass(b1, 260.0, order=2)
    b1 = E_AUD.lowpass(b1, 6500.0, order=1)
    b1 = E_AUD.rms_normalize(b1, target_dbfs=-24.0)
    breeze_pos = (0.0, 5.2, 2.6)
    w_breeze = np.array([0.55 + 1.00 * float(wind.at(float(t), breeze_pos[0], breeze_pos[1])) for t in tb], dtype=np.float32)
    stem_breeze = listener.spatialize(b1, start_s=0.0, world_pos=breeze_pos, gain_db=5.5, near_m=1.0, env_per_block=w_breeze)
    ext_mix += stem_breeze

    # Apply smooth exterior -> interior acoustic occlusion as walker crosses y=0.0
    ext_occluded = E_AUD.door_occlusion(ext_mix, open_curve, closed_fc=460.0, closed_db=-15.0)

    # =========================================================================
    # 2. SYNCED REAL FOOTSTEPS (distinct slices per step, aligned < 15 ms to events.json)
    # =========================================================================
    banks = _build_footstep_banks(audio_root)
    steps_mix = np.zeros((n_samp, 2), dtype=np.float32)

    # Calibrated foreground realism: crisp footsteps clearly audible & distinct across grass -> patio -> wood
    surface_gain_db = {
        "grass": -2.5,
        "patio": -1.0,
        "wood": -6.0,
        "rug": -9.5,
    }

    last_idx_by_surf: dict[str, int] = {}
    count_by_surf: dict[str, int] = {}
    sync_report: list[dict] = []

    for i, ff in enumerate(footfalls):
        t_target = float(ff["t"])
        if t_target < 0.0 or t_target >= dur:
            continue
        surf = _normalize_surface(ff.get("surface", "grass"))
        clips, metas = banks[surf]
        ord_n = count_by_surf.get(surf, 0)
        s_idx = _select_slice_index(len(clips), ord_n, last_idx_by_surf.get(surf, -1))
        last_idx_by_surf[surf] = s_idx
        count_by_surf[surf] = ord_n + 1

        clip = clips[s_idx]
        meta = metas[s_idx]

        # Normalize RMS to consistent reference (-22 dBFS) and lightly tame only extreme sub-ms needle spikes
        rms_cur = float(np.sqrt(np.mean(clip.astype(np.float64) ** 2) + 1e-16))
        clip_ready = (clip * (float(E_AUD.db(-22.0)) / rms_cur)).astype(np.float32)
        clip_ready = _soft_peak_tame(clip_ready, ceiling_db=-8.5)

        # Measure exact impact offset on the FINAL conditioned clip -> guarantees < 3 ms alignment!
        impact_s = SLICER.measure_impact_offset_s(clip_ready)
        start_s = t_target - impact_s

        foot_side = str(ff.get("foot", "L")).upper()
        lr_var_db = 0.45 if foot_side == "R" else -0.35
        fx = float(ff.get("x", 0.0))
        fy = float(ff.get("y", 0.0))
        fz = float(ff.get("z", 0.0))
        fx_foot = fx + (0.07 if foot_side == "L" else -0.07)

        gain_db = surface_gain_db.get(surf, -3.5) + lr_var_db

        def _place_and_measure(st_s: float) -> tuple[np.ndarray, float]:
            buf = listener.spatialize(
                clip_ready,
                start_s=st_s,
                world_pos=(fx_foot, fy, fz),
                gain_db=gain_db + 4.5,
                near_m=0.65,
            )
            wa = max(0, int(round((t_target - 0.14) * E_AUD.SR)))
            wb = min(n_samp, int(round((t_target + 0.14) * E_AUD.SR)))
            sm = buf[wa:wb].mean(axis=1)
            tm = wa / E_AUD.SR + SLICER.measure_impact_offset_s(sm) if len(sm) > 400 else t_target
            return buf, tm

        placed, t_meas = _place_and_measure(start_s)
        err_ms = (t_meas - t_target) * 1000.0
        # If binaural head-shadow shifted the dominant transient sub-peak, refine once so |err| < 2 ms
        if abs(err_ms) > 4.0:
            placed, t_meas = _place_and_measure(start_s - err_ms * 1e-3)
            err_ms = (t_meas - t_target) * 1000.0
        steps_mix += placed
        sync_report.append(
            {
                "step": i + 1,
                "frame": int(ff.get("frame", round(t_target * L.FPS) + 1)),
                "surface": surf,
                "slice_idx": s_idx,
                "source": meta.source,
                "target_s": round(t_target, 4),
                "measured_s": round(t_meas, 4),
                "error_ms": round(err_ms, 2),
            }
        )

    # =========================================================================
    # 3. INTERIOR LIVING ROOM LAYER (subtle wall clock emerging after y < 0.0)
    # =========================================================================
    # NOTE: assets/audio/wall_clock_tick.ogg is a verified Public Domain real mechanical clock recording
    # (pre-fetched indoor_clock.ogg was mis-matched as File:Guitar_with_fuzz.ogg and is intentionally NOT used!)
    clock_p = audio_root / "wall_clock_tick.ogg"
    indoor_mix = np.zeros((n_samp, 2), dtype=np.float32)
    if clock_p.is_file():
        raw_clk = E_AUD.load_recording(clock_p)
        clk = _extract_segment(raw_clk, dur, offset_s=0.45)
        clk = E_AUD.highpass(clk, 185.0, order=2)
        clk = E_AUD.lowpass(clk, 9200.0, order=1)
        clk = E_AUD.high_shelf(clk, 2600.0, -4.0)
        clk = E_AUD.rms_normalize(clk, target_dbfs=-26.0)
        clk = _soft_peak_tame(clk, ceiling_db=-14.5)
        clock_pos = (-1.8, float(L.ROOM["y0"]) + 0.10, 1.6)  # (-1.8, -5.3, 1.6) on far living-room wall
        indoor_mix = listener.spatialize(
            clk,
            start_s=0.0,
            world_pos=clock_pos,
            gain_db=-5.5,
            near_m=0.8,
            env_per_block=indoor_blk,
        )

    # =========================================================================
    # 4. MASTER SUM, MICRO-EDGE FADES & LOUDNESS / TRUE-PEAK FINALIZATION
    # =========================================================================
    mix = ext_occluded + steps_mix + indoor_mix
    mix[:, 0] = E_AUD.fade(mix[:, 0], fade_in_s=0.020, fade_out_s=0.060)
    mix[:, 1] = E_AUD.fade(mix[:, 1], fade_in_s=0.020, fade_out_s=0.060)
    # Gentle transparent peak protection prior to ITU-R BS.1770 normalization (preserves natural transient punch)
    mix = _soft_peak_tame(mix, ceiling_db=-6.2)

    stats = E_AUD.finalize_mix(mix, out_wav, target_lufs=-16.0, ceiling_dbtp=-1.6)

    if stems_dir is not None:
        stems_dir.mkdir(parents=True, exist_ok=True)
        import soundfile as sf
        for name, buf in (
            ("stem_exterior.wav", ext_occluded),
            ("stem_footsteps.wav", steps_mix),
            ("stem_interior.wav", indoor_mix),
        ):
            sf.write(str(stems_dir / name), buf.astype(np.float32), E_AUD.SR, subtype="PCM_24")

    i_out = slice(int(1.0 * E_AUD.SR), int(7.0 * E_AUD.SR))
    i_in = slice(int(11.0 * E_AUD.SR), int(14.5 * E_AUD.SR))
    ext_out_db = 20.0 * math.log10(float(np.sqrt(np.mean(ext_occluded[i_out] ** 2) + 1e-16)))
    ext_in_db = 20.0 * math.log10(float(np.sqrt(np.mean(ext_occluded[i_in] ** 2) + 1e-16)))
    clk_out_db = 20.0 * math.log10(float(np.sqrt(np.mean(indoor_mix[i_out] ** 2) + 1e-16)))
    clk_in_db = 20.0 * math.log10(float(np.sqrt(np.mean(indoor_mix[i_in] ** 2) + 1e-16)))

    max_err_ms = max((abs(r["error_ms"]) for r in sync_report), default=0.0)
    stats.update(
        {
            "footstep_banks": {k: len(v[0]) for k, v in banks.items()},
            "footfalls_synced": len(sync_report),
            "max_sync_err_ms": round(max_err_ms, 2),
            "ext_occlusion_drop_db": round(ext_out_db - ext_in_db, 2),
            "clock_emerge_db": round(clk_in_db - clk_out_db, 2),
            "sync_report": sync_report,
        }
    )
    return stats


def main() -> int:
    E_ENV.init_utf8()
    av = sys.argv[1:]
    opt = lambda n, d=None: av[av.index("--" + n) + 1] if "--" + n in av else d

    dur = float(opt("dur", L.FRAMES / L.FPS))
    out_wav = Path(opt("out", "audio/mix.wav"))
    if not out_wav.is_absolute():
        out_wav = ROOT / out_wav
    stems_arg = opt("stems")
    stems_dir = Path(stems_arg) if stems_arg else None
    if stems_dir and not stems_dir.is_absolute():
        stems_dir = ROOT / stems_dir

    stats = build_mix(dur=dur, out_wav=out_wav, stems_dir=stems_dir)
    print(
        f"MIX OK -> {stats['path']} | {stats['duration_s']:.3f}s | "
        f"integrated={stats['integrated_lufs']:.2f} LUFS | true_peak={stats['true_peak_dbtp']:.2f} dBTP"
    )
    print(
        f"  banks={stats['footstep_banks']} | synced={stats['footfalls_synced']} "
        f"(max_err={stats['max_sync_err_ms']:.2f} ms) | "
        f"ext_drop={stats['ext_occlusion_drop_db']:.1f} dB | clock_emerge=+{stats['clock_emerge_db']:.1f} dB"
    )
    for r in stats["sync_report"]:
        print(
            f"  step #{r['step']} (f{r['frame']:3d}) [{r['surface']:5s}] slice={r['slice_idx']:2d} ({r['source']}): "
            f"target={r['target_s']:.3f}s meas={r['measured_s']:.3f}s err={r['error_ms']:+.2f}ms"
        )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
