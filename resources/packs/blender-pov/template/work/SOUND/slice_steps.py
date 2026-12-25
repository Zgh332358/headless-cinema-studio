"""Real-recording footstep onset detector & transient slicer.
Extracts distinct, non-overlapping individual footsteps from real walking recordings
with exact onset-offset metadata so mix.py aligns every impact transient within < 15 ms
of core/events.json footfall timestamps.

Never synthesizes audio — slices real recordings via audio/engine.py only.
"""
from __future__ import annotations

import json
import math
import sys
from dataclasses import asdict, dataclass
from pathlib import Path

import numpy as np
from scipy import signal as sig

ROOT = Path(__file__).resolve().parent.parent.parent
sys.path.insert(0, str(ROOT / "audio"))
import engine as E  # noqa: E402


@dataclass
class StepSlice:
    index: int
    source: str
    start_s: float
    end_s: float
    impact_offset_s: float  # seconds from slice start to physical impact peak
    duration_s: float
    rms_dbfs: float
    crest_db: float
    centroid_hz: float


def _envelope(x: np.ndarray, win_ms: float = 20.0, hop_ms: float = 4.0) -> tuple[np.ndarray, np.ndarray]:
    win = max(16, int(round(win_ms * 1e-3 * E.SR)))
    hop = max(8, int(round(hop_ms * 1e-3 * E.SR)))
    n = max(1, (len(x) - win) // hop + 1)
    idx = np.arange(n) * hop
    sq = x.astype(np.float64) ** 2
    cs = np.concatenate([[0.0], np.cumsum(sq)])
    rms = np.sqrt(np.maximum(0.0, (cs[idx + win] - cs[idx]) / win))
    t = (idx + 0.5 * win) / E.SR
    return t, rms


def measure_impact_offset_s(clip: np.ndarray) -> float:
    """Measure exact physical impact peak offset (seconds from slice start) at 1 ms resolution."""
    sig_hp = E.highpass(clip, 180.0, order=2)
    win = max(16, int(round(0.008 * E.SR)))
    hop = max(8, int(round(0.001 * E.SR)))
    if len(sig_hp) <= win:
        return 0.5 * len(sig_hp) / E.SR
    sq = sig_hp.astype(np.float64) ** 2
    cs = np.concatenate([[0.0], np.cumsum(sq)])
    idx = np.arange(0, len(sig_hp) - win, hop)
    env = np.sqrt(np.maximum(0.0, (cs[idx + win] - cs[idx]) / win))
    pk = int(np.argmax(env))
    return float((idx[pk] + 0.5 * win) / E.SR)


def extract_footsteps(
    audio_path: str | Path,
    *,
    hp_hz: float = 90.0,
    min_gap_s: float = 0.42,
    pre_s: float = 0.045,
    max_post_s: float = 0.36,
    min_post_s: float = 0.16,
    max_slices: int = 16,
    trim_edge_s: float = 0.35,
) -> tuple[list[np.ndarray], list[StepSlice]]:
    """Detect and slice distinct real footstep transients from `audio_path`.

    Returns:
      clips: list of float32 mono arrays (already DC-free, highpassed, edge-faded, RMS-leveled)
      meta:  matching list of StepSlice metadata including exact `impact_offset_s`
    """
    p = Path(audio_path)
    if not p.is_absolute():
        p = ROOT / p
    raw = E.load_recording(p)
    clean = E.highpass(raw, hp_hz, order=2)

    # Bandpass 250..9000 Hz for transient detection (ignores low rumble / wind)
    det_sig = E.lowpass(E.highpass(clean, 220.0, order=2), 9500.0, order=2)
    t_env, rms = _envelope(det_sig, win_ms=22.0, hop_ms=4.0)
    hop_s = float(t_env[1] - t_env[0]) if len(t_env) > 1 else 0.004

    # Smooth slightly for robust peak picking
    k_len = max(3, int(round(0.032 / hop_s))) | 1
    ker = np.hanning(k_len + 2)[1:-1]
    ker /= np.sum(ker)
    rms_s = np.convolve(rms, ker, mode="same")

    # Positive onset novelty (half-wave rectified first difference)
    diff = np.maximum(0.0, np.diff(rms_s, prepend=rms_s[0]))
    score = rms_s * 0.70 + diff * 3.5

    med = float(np.median(rms_s))
    p90 = float(np.percentile(rms_s, 90))
    height_thr = med + 0.32 * max(p90 - med, 1e-6)
    prom_thr = 0.18 * max(p90 - med, 1e-6)
    min_dist = max(1, int(round(min_gap_s / hop_s)))

    peaks, _ = sig.find_peaks(rms_s, height=height_thr, prominence=prom_thr, distance=min_dist)

    dur_total = len(clean) / E.SR
    candidates: list[tuple[float, np.ndarray, StepSlice]] = []

    for idx_k, pk in enumerate(peaks):
        t_pk = float(t_env[pk])
        if t_pk < trim_edge_s or t_pk > dur_total - trim_edge_s:
            continue

        # Refine physical onset point: walk back from peak to where smoothed envelope crosses 22% of local peak
        local_pk = float(rms_s[pk])
        back_max = max(0, pk - int(round(0.14 / hop_s)))
        thr_on = max(med * 1.05, local_pk * 0.25)
        on_i = pk
        for j in range(pk, back_max, -1):
            if rms_s[j] <= thr_on:
                on_i = j
                break
        else:
            on_i = back_max

        # Start slice slightly before onset (pre_s) without overlapping previous peak
        prev_bound = (float(t_env[peaks[idx_k - 1]]) + 0.12) if idx_k > 0 else 0.0
        t_start = max(prev_bound, float(t_env[on_i]) - pre_s)

        # End slice at local valley between this peak and next peak, bounded by [min_post_s, max_post_s]
        next_t = float(t_env[peaks[idx_k + 1]]) if idx_k + 1 < len(peaks) else dur_total
        t_end_max = min(dur_total - 0.02, t_pk + max_post_s, next_t - 0.06)
        t_end_min = min(t_end_max, t_pk + min_post_s)
        if t_end_max <= t_pk + 0.09:
            continue

        i_lo = int(np.searchsorted(t_env, t_end_min))
        i_hi = min(len(t_env) - 1, int(np.searchsorted(t_env, t_end_max)))
        if i_hi > i_lo:
            valley_i = i_lo + int(np.argmin(rms_s[i_lo : i_hi + 1]))
            t_end = float(t_env[valley_i])
        else:
            t_end = t_end_max

        s0 = max(0, int(round(t_start * E.SR)))
        s1 = min(len(clean), int(round(t_end * E.SR)))
        if s1 - s0 < int(0.14 * E.SR):
            continue

        clip = clean[s0:s1].copy()
        clip = clip - float(np.mean(clip))

        # Locate exact fine peak of short-window (8 ms) RMS inside clip -> precise impact_offset_s
        _, fine_rms = _envelope(E.highpass(clip, 180.0, order=2), win_ms=8.0, hop_ms=1.0)
        pk_fine_ms = float(np.argmax(fine_rms)) * 1.0 + 4.0
        impact_offset_s = pk_fine_ms * 1e-3

        # Smooth fade-in (before impact) and fade-out (at valley tail) to guarantee zero clicks
        fi = min(0.018, max(0.005, impact_offset_s * 0.45))
        fo = min(0.055, max(0.020, (len(clip) / E.SR - impact_offset_s) * 0.40))
        clip = E.fade(clip, fade_in_s=fi, fade_out_s=fo)

        # Quality metrics
        rms_val = float(np.sqrt(np.mean(clip.astype(np.float64) ** 2) + 1e-16))
        peak_val = float(np.max(np.abs(clip)) + 1e-16)
        rms_db = 20.0 * math.log10(rms_val)
        crest_db = 20.0 * math.log10(peak_val / rms_val)

        # Spectral centroid
        freqs = np.fft.rfftfreq(len(clip), 1.0 / E.SR)
        mag = np.abs(np.fft.rfft(clip * np.hanning(len(clip))))
        centroid = float(np.sum(freqs * mag) / (np.sum(mag) + 1e-12))

        # Prefer crisp, well-isolated transients (moderate-to-high crest, clean contrast vs tail)
        edge_rms = float(np.sqrt(np.mean(clip[-int(0.03 * E.SR) :] ** 2) + 1e-16))
        isolation = rms_val / max(edge_rms, 1e-6)
        quality = float(score[pk]) * min(isolation, 4.0)

        meta = StepSlice(
            index=len(candidates),
            source=p.name,
            start_s=round(s0 / E.SR, 4),
            end_s=round(s1 / E.SR, 4),
            impact_offset_s=round(impact_offset_s, 4),
            duration_s=round((s1 - s0) / E.SR, 4),
            rms_dbfs=round(rms_db, 2),
            crest_db=round(crest_db, 2),
            centroid_hz=round(centroid, 1),
        )
        candidates.append((quality, clip, meta))

    if not candidates:
        raise RuntimeError(f"No footsteps detected in {p}")

    # Pick top `max_slices` by quality, then sort chronologically (keeps natural cadence variety)
    candidates.sort(key=lambda item: item[0], reverse=True)
    chosen = candidates[:max_slices]
    chosen.sort(key=lambda item: item[2].start_s)

    # Level-match each slice gently toward median RMS so steps feel coherent (preserving natural +/- 1.5 dB nuance)
    med_rms_db = float(np.median([m.rms_dbfs for _, _, m in chosen]))
    clips_out: list[np.ndarray] = []
    metas_out: list[StepSlice] = []
    for i, (_, clip, meta) in enumerate(chosen):
        # Soft 65% compression toward median RMS to keep organic step-to-step dynamics without wild jumps
        adj_db = 0.65 * (med_rms_db - meta.rms_dbfs)
        adj_db = float(np.clip(adj_db, -6.0, 6.0))
        norm_clip = (clip * float(E.db(adj_db))).astype(np.float32)
        meta.index = i
        clips_out.append(norm_clip)
        metas_out.append(meta)

    return clips_out, metas_out


def main() -> int:
    src = Path(sys.argv[1]) if len(sys.argv) > 1 else (ROOT / "assets" / "audio" / "footsteps_grass.wav")
    clips, metas = extract_footsteps(src, max_slices=14)
    print(f"Extracted {len(clips)} distinct real footstep slices from {src.name}:")
    for m in metas:
        print(
            f"  [{m.index:2d}] {m.start_s:6.3f}..{m.end_s:6.3f}s (dur={m.duration_s:.3f}s, "
            f"impact@{m.impact_offset_s*1000:5.1f}ms) rms={m.rms_dbfs:5.1f}dB crest={m.crest_db:4.1f}dB fc={m.centroid_hz:6.0f}Hz"
        )
    out_json = ROOT / "work" / "SOUND" / f"slices_{src.stem}.json"
    out_json.parent.mkdir(parents=True, exist_ok=True)
    out_json.write_text(json.dumps([asdict(m) for m in metas], indent=2), encoding="utf-8")
    print(f"Saved metadata -> {out_json}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
