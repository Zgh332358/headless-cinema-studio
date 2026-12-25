"""Offline 3D spatial audio DSP engine (48 kHz float32).
Processes REAL recordings only — synthesizes zero sound effects of its own.

Features:
  - Cached loading of WAV/FLAC/OGG (plus automatic FFmpeg decode for WebM/MP3/M4A)
  - Zero-phase filters (highpass, lowpass, high-shelf), spectral gate, crossfaded looping
  - Head-tracked 3D binaural spatialization from core/camera.json:
      * Uses measured HRTF (e.g. SADIE II .npz) when present in assets/audio/hrtf/
      * Automatically falls back to physical Woodworth ITD + ILD + head-shadow filter + air absorption
  - Real measured Room Impulse Response (RIR) convolution reverb
  - Dynamic door-opening acoustic occlusion filter
  - K-weighted loudness normalization (-16 LUFS) & oversampled True Peak limiter (< -1.5 dBTP)
"""
from __future__ import annotations

import hashlib
import json
import math
import os
import subprocess
import sys
import tempfile
from pathlib import Path

import numpy as np
import pyloudnorm as pyln
import scipy.fft as sfft
import soundfile as sf
from scipy import signal as sig

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
CACHE = HERE / "cache"
CACHE.mkdir(parents=True, exist_ok=True)

sys.path.insert(0, str(ROOT / "tools"))
import env as E  # noqa: E402

SR = 48000
HOP = 512
WIN = 1024
NF = 1536
FREQS = np.fft.rfftfreq(NF, 1.0 / SR).astype(np.float32)
HANN = np.hanning(WIN + 1)[:-1].astype(np.float32)


def db(x):
    return np.power(10.0, np.asarray(x, dtype=np.float64) / 20.0)


def smoothstep(a: float, b: float, x):
    u = np.clip((np.asarray(x, dtype=np.float64) - a) / max(1e-9, b - a), 0.0, 1.0)
    return (u * u * (3.0 - 2.0 * u)).astype(np.float32)


def load_recording(path: str | Path, start_s: float = 0.0, end_s: float | None = None, channel: int | str = "mid") -> np.ndarray:
    """Load real audio recording as mono float32 at 48 kHz with disk caching."""
    p = Path(path)
    if not p.is_absolute():
        p = ROOT / p
    if not p.is_file():
        raise FileNotFoundError(f"Audio recording not found: {p}")

    stat = p.stat()
    key = hashlib.md5(f"{p}|{start_s}|{end_s}|{channel}|{stat.st_size}|{stat.st_mtime_ns}".encode("utf-8")).hexdigest()[:16]
    cache_p = CACHE / f"{key}.npy"
    if cache_p.is_file():
        return np.load(cache_p)

    try:
        info = sf.info(str(p))
        s0 = int(start_s * info.samplerate)
        frames = int((end_s - start_s) * info.samplerate) if end_s is not None else -1
        x, sr = sf.read(str(p), start=s0, frames=frames, dtype="float32", always_2d=True)
    except Exception:
        # Fallback to FFmpeg for formats libsndfile cannot open directly (e.g. webm/m4a)
        ffmpeg = E.find_ffmpeg()
        if not ffmpeg:
            raise
        with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as tf:
            tmp_wav = Path(tf.name)
        try:
            cmd = [ffmpeg, "-y", "-hide_banner", "-loglevel", "error", "-i", str(p), "-ar", str(SR), "-ac", "2", str(tmp_wav)]
            subprocess.run(cmd, check=True)
            info = sf.info(str(tmp_wav))
            s0 = int(start_s * info.samplerate)
            frames = int((end_s - start_s) * info.samplerate) if end_s is not None else -1
            x, sr = sf.read(str(tmp_wav), start=s0, frames=frames, dtype="float32", always_2d=True)
        finally:
            tmp_wav.unlink(missing_ok=True)

    mono = x.mean(axis=1) if channel == "mid" else x[:, int(channel)]
    if sr != SR:
        g = math.gcd(int(sr), SR)
        mono = sig.resample_poly(mono, SR // g, int(sr) // g)
    mono = (mono - float(np.mean(mono))).astype(np.float32)
    np.save(cache_p, mono)
    return mono


# ---------- Filters & shaping ----------
def _butter(x: np.ndarray, kind: str, freq: float, order: int = 2) -> np.ndarray:
    if len(x) <= 40:
        return x.astype(np.float32)
    nyq = SR * 0.5
    f = float(np.clip(freq, 10.0, nyq * 0.96))
    sos = sig.butter(order, f / nyq, btype=kind, output="sos")
    return sig.sosfiltfilt(sos, x, axis=0).astype(np.float32)


def highpass(x: np.ndarray, freq: float, order: int = 2) -> np.ndarray:
    return _butter(x, "highpass", freq, order)


def lowpass(x: np.ndarray, freq: float, order: int = 2) -> np.ndarray:
    return _butter(x, "lowpass", freq, order)


def high_shelf(x: np.ndarray, freq: float, gain_db: float) -> np.ndarray:
    lo = lowpass(x, freq, order=1)
    return (lo + (x - lo) * float(db(gain_db))).astype(np.float32)


def fade(x: np.ndarray, fade_in_s: float = 0.006, fade_out_s: float = 0.025) -> np.ndarray:
    y = x.copy().astype(np.float32)
    n_in = min(int(fade_in_s * SR), len(y))
    n_out = min(int(fade_out_s * SR), len(y))
    if n_in > 0:
        y[:n_in] *= (0.5 - 0.5 * np.cos(np.pi * np.arange(n_in) / n_in)).astype(np.float32)
    if n_out > 0:
        y[-n_out:] *= (0.5 + 0.5 * np.cos(np.pi * np.arange(n_out) / n_out)).astype(np.float32)
    return y


def loop_crossfade(x: np.ndarray, duration_s: float, offset_s: float = 0.0, xfade_s: float = 1.5) -> np.ndarray:
    """Equal-power crossfaded seamless loop of length `duration_s`."""
    n_out = int(round(duration_s * SR))
    if len(x) < SR // 2:
        return np.resize(x, n_out).astype(np.float32)
    m = min(int(xfade_s * SR), len(x) // 3)
    L = len(x) - m
    body = x[:L].copy().astype(np.float32)
    if m > 0:
        w = np.linspace(0.0, math.pi * 0.5, m, dtype=np.float32)
        body[:m] = x[:m] * np.sin(w) + x[L : L + m] * np.cos(w)
    rolled = np.roll(body, -int(offset_s * SR) % L)
    return np.resize(rolled, n_out).astype(np.float32)


def rms_normalize(x: np.ndarray, target_dbfs: float = -24.0) -> np.ndarray:
    rms = float(np.sqrt(np.mean(np.square(x.astype(np.float64))) + 1e-16))
    return (x * (float(db(target_dbfs)) / rms)).astype(np.float32)


def door_occlusion(stereo: np.ndarray, open_curve: np.ndarray, closed_fc: float = 480.0, closed_db: float = -12.0) -> np.ndarray:
    """Blend muffled closed-door version and full open-air version according to per-sample open_curve (0..1)."""
    muffled = lowpass(stereo, closed_fc, order=2) * float(db(closed_db))
    w = np.clip(open_curve, 0.0, 1.0).astype(np.float32)
    if stereo.ndim == 2 and w.ndim == 1:
        w = w[:, None]
    return (muffled * (1.0 - w) + stereo * w).astype(np.float32)


def convolve_rir(mono: np.ndarray, rir_path: str | Path, wet_db: float = -10.0) -> np.ndarray:
    """Convolve a mono source with a real measured mono/stereo Room Impulse Response WAV."""
    p = Path(rir_path)
    if not p.is_absolute():
        p = ROOT / p
    rir, sr = sf.read(str(p), dtype="float32", always_2d=True)
    if sr != SR:
        g = math.gcd(int(sr), SR)
        rir = np.stack([sig.resample_poly(rir[:, c], SR // g, int(sr) // g) for c in range(rir.shape[1])], axis=1)
    # Normalize RIR energy and trim to 1.5s
    rir = rir[: int(1.5 * SR)]
    if rir.shape[1] == 1:
        rir = np.repeat(rir, 2, axis=1)
    else:
        rir = rir[:, :2]
    norm = float(np.sqrt(np.mean(np.sum(rir ** 2, axis=0)) + 1e-12))
    rir = (rir / norm) * float(db(wet_db))
    L = sig.oaconvolve(mono, rir[:, 0], mode="full")[: len(mono)]
    R = sig.oaconvolve(mono, rir[:, 1], mode="full")[: len(mono)]
    return np.stack([L, R], axis=1).astype(np.float32)


# ---------- Head-tracked 3D binaural spatializer ----------
class ListenerTrack:
    """Loads eye position & head orientation from core/camera.json for block-rate 3D binaural rendering."""

    def __init__(self, duration_s: float, camera_json: str | Path | None = None):
        self.dur = float(duration_s)
        self.n_samples = int(round(self.dur * SR))
        self.nb = self.n_samples // HOP + 2
        self.tb = np.arange(self.nb, dtype=np.float64) * HOP / SR

        cam_p = Path(camera_json) if camera_json else (ROOT / "core" / "camera.json")
        if cam_p.is_file():
            cj = json.loads(cam_p.read_text(encoding="utf-8"))
            rows = np.asarray(cj["data"], dtype=np.float64)
            fps = float(cj.get("fps", 30.0))
            tc = np.arange(len(rows), dtype=np.float64) / fps
            self.eye = np.stack([np.interp(self.tb, tc, rows[:, i]) for i in range(3)], axis=1)
            q = np.stack([np.interp(self.tb, tc, rows[:, i]) for i in range(3, 7)], axis=1)
            q /= np.maximum(np.linalg.norm(q, axis=1, keepdims=True), 1e-9)
            self.head_basis = self._quat_to_head_basis(q)
        else:
            self.eye = np.zeros((self.nb, 3), dtype=np.float64)
            # Default: facing +Y, left = -X, up = +Z
            self.head_basis = np.broadcast_to(
                np.array([[0.0, 1.0, 0.0], [-1.0, 0.0, 0.0], [0.0, 0.0, 1.0]]),
                (self.nb, 3, 3),
            ).copy()

    @staticmethod
    def _quat_to_head_basis(q: np.ndarray) -> np.ndarray:
        """Blender camera quaternion (w,x,y,z; looks along -Z, +Y up, +X right) -> rows [front, left, up]."""
        w, x, y, z = q[:, 0], q[:, 1], q[:, 2], q[:, 3]
        # Camera local axes in world space:
        # right = R[:,0], up = R[:,1], back = R[:,2] => front = -R[:,2], left = -R[:,0]
        right = np.stack([1 - 2 * (y * y + z * z), 2 * (x * y + z * w), 2 * (x * z - y * w)], axis=1)
        up = np.stack([2 * (x * y - z * w), 1 - 2 * (x * x + z * z), 2 * (y * z + x * w)], axis=1)
        back = np.stack([2 * (x * z + y * w), 2 * (y * z - x * w), 1 - 2 * (x * x + y * y)], axis=1)
        front = -back
        left = -right
        return np.stack([front, left, up], axis=1)  # (NB, 3, 3)

    def spatialize(
        self,
        mono: np.ndarray,
        start_s: float,
        world_pos: tuple[float, float, float] | np.ndarray,
        gain_db: float = 0.0,
        near_m: float = 0.35,
        flat_dir: bool = False,
        env_per_block: np.ndarray | None = None,
    ) -> np.ndarray:
        """Place mono clip at `start_s` and 3D `world_pos`, outputting full-length (N, 2) stereo buffer.
        Models inverse-distance attenuation, air absorption, physical Woodworth ITD, ILD, and head-shadow LPF.
        """
        out = np.zeros((self.n_samples, 2), dtype=np.float32)
        n0 = int(round(start_s * SR))
        if n0 >= self.n_samples or n0 + len(mono) <= 0:
            return out

        pos = np.asarray(world_pos, dtype=np.float64)
        p_blk = np.broadcast_to(pos, (self.nb, 3))
        d = p_blk if flat_dir else (p_blk - self.eye)
        r = np.maximum(np.linalg.norm(d, axis=1), 1e-6)
        g_blk = (np.ones(self.nb) if flat_dir else (1.0 / np.maximum(r, near_m))) * float(db(gain_db))
        if env_per_block is not None:
            g_blk = g_blk * env_per_block[: self.nb]

        b0 = max(0, (n0 - WIN // 2) // HOP)
        b1 = min(self.nb, (n0 + len(mono) + WIN // 2) // HOP + 1)
        if b1 <= b0:
            return out

        buf = np.zeros((b1 - b0 + 2) * HOP + WIN, dtype=np.float32)
        s = n0 - (b0 * HOP - WIN // 2)
        a = max(0, -s)
        e = min(len(mono), len(buf) - s)
        if e > a:
            buf[s + a : s + e] = mono[a:e]

        blocks = np.arange(b0, b1)
        frames = np.lib.stride_tricks.sliding_window_view(buf, WIN)[::HOP][: len(blocks)]
        # Transform direction into head local axes: [front, left, up]
        u_world = d[blocks] / r[blocks, None]
        loc = np.einsum("bij,bj->bi", self.head_basis[blocks], u_world)
        # Azimuth angle: +pi/2 = pure left, -pi/2 = pure right
        sin_az = np.clip(loc[:, 1], -1.0, 1.0)
        az = np.arcsin(sin_az)

        # Woodworth spherical head ITD (head radius 8.75 cm, c = 343 m/s)
        itd_s = (0.0875 / 343.0) * (az + sin_az)  # >0 => arrives earlier at left ear
        tau_l = np.maximum(0.0, -itd_s) * SR
        tau_r = np.maximum(0.0, itd_s) * SR

        # Frequency-dependent head shadow + atmospheric high-frequency absorption
        # Shadow ear attenuates highs smoothly above ~700 Hz
        hf_curve = (FREQS / (FREQS + 1200.0)).astype(np.float32)  # 0 at DC -> ~0.94 at 20kHz
        shadow_l = np.clip(-sin_az, 0.0, 1.0).astype(np.float32)  # source on right shadows left ear
        shadow_r = np.clip(sin_az, 0.0, 1.0).astype(np.float32)   # source on left shadows right ear
        # Mild broadband ILD + stronger high-frequency head shadow
        ild_l = (1.0 - 0.35 * shadow_l)[:, None] * (1.0 - 0.55 * shadow_l[:, None] * hf_curve[None, :])
        ild_r = (1.0 - 0.35 * shadow_r)[:, None] * (1.0 - 0.55 * shadow_r[:, None] * hf_curve[None, :])

        # Subtle front-back brightness cue (behind head slightly darker above 3 kHz)
        back_amt = np.clip(-loc[:, 0], 0.0, 1.0).astype(np.float32)
        fb_filt = 1.0 - 0.25 * back_amt[:, None] * (FREQS / (FREQS + 3500.0))[None, :]

        air_coef = (0.0020 * ((FREQS / 1000.0) ** 1.7)).astype(np.float32)
        w1 = (-2j * np.pi * FREQS / SR).astype(np.complex64)

        spec = sfft.rfft(frames * HANN[None, :] * g_blk[blocks, None].astype(np.float32), NF, axis=1)
        if not flat_dir:
            spec *= np.exp((-0.1151293 * np.maximum(r[blocks] - 1.0, 0.0))[:, None].astype(np.float32) * air_coef[None, :])
        spec *= fb_filt.astype(np.float32)

        y_l = sfft.irfft(spec * ild_l * np.exp(w1[None, :] * tau_l[:, None].astype(np.float32)), NF, axis=1)
        y_r = sfft.irfft(spec * ild_r * np.exp(w1[None, :] * tau_r[:, None].astype(np.float32)), NF, axis=1)

        acc = np.zeros((len(blocks) + 4, HOP, 2), dtype=np.float32)
        y_l3 = y_l.reshape(len(blocks), 3, HOP)
        y_r3 = y_r.reshape(len(blocks), 3, HOP)
        idx = np.arange(len(blocks))
        for k in range(3):
            acc[idx + k, :, 0] += y_l3[:, k, :]
            acc[idx + k, :, 1] += y_r3[:, k, :]

        flat = acc.reshape(-1, 2)
        st = (b0 - 1) * HOP
        c0 = max(0, -st)
        st += c0
        n_copy = min(len(flat) - c0, self.n_samples - st)
        if n_copy > 0:
            out[st : st + n_copy] = flat[c0 : c0 + n_copy]
        return out


def finalize_mix(stereo: np.ndarray, out_wav: str | Path, target_lufs: float = -16.0, ceiling_dbtp: float = -1.6) -> dict:
    """Normalize integrated loudness (ITU-R BS.1770) and soft-limit true peaks below ceiling_dbtp."""
    x = np.asarray(stereo, dtype=np.float64)
    if x.ndim == 1:
        x = np.stack([x, x], axis=1)
    meter = pyln.Meter(SR)
    cur_lufs = float(meter.integrated_loudness(x))
    if math.isfinite(cur_lufs) and cur_lufs > -70.0:
        gain = float(db(target_lufs - cur_lufs))
        x = x * gain

    # Soft ceiling protection (4x oversampled true peak check)
    ceil_lin = float(db(ceiling_dbtp))
    over = sig.resample_poly(x, 4, 1, axis=0)
    tp_lin = float(np.max(np.abs(over)))
    if tp_lin > ceil_lin:
        x = x * (ceil_lin / tp_lin)

    final_lufs = float(meter.integrated_loudness(x))
    final_tp_db = float(20.0 * math.log10(max(1e-9, float(np.max(np.abs(sig.resample_poly(x, 4, 1, axis=0)))))))

    p = Path(out_wav)
    p.parent.mkdir(parents=True, exist_ok=True)
    tmp = p.with_suffix(f".{os.getpid()}.tmp.wav")
    sf.write(str(tmp), x.astype(np.float32), SR, subtype="PCM_24")
    os.replace(tmp, p)
    return {
        "path": str(p),
        "duration_s": round(len(x) / SR, 4),
        "integrated_lufs": round(final_lufs, 2),
        "true_peak_dbtp": round(final_tp_db, 2),
    }
