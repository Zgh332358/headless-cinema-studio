"""Environment & scaffold doctor. Run anytime to verify hardware, Blender, FFmpeg, Python stack, and layout.
Usage:
  .\\venv\\Scripts\\python.exe tools\\doctor.py
"""
from __future__ import annotations

import ctypes
import importlib.util
import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import env as E  # noqa: E402


def _ram_gb() -> tuple[float, float, float]:
    if sys.platform == "darwin":
        try:
            tot = int(subprocess.check_output(["sysctl", "-n", "hw.memsize"], text=True, timeout=3).strip()) / 2**30
            return tot, tot * 0.5, tot
        except Exception:
            return 0.0, 0.0, 0.0
    if sys.platform != "win32":
        return 0.0, 0.0, 0.0
    from ctypes import wintypes as w

    class M(ctypes.Structure):
        _fields_ = [("l", w.DWORD), ("load", w.DWORD)] + [
            (n, ctypes.c_ulonglong)
            for n in ("tp", "ap", "tpf", "apf", "tv", "av", "ae")
        ]

    m = M()
    m.l = ctypes.sizeof(M)
    ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(m))
    return m.tp / 2**30, m.ap / 2**30, m.apf / 2**30


def _gpu_info() -> str | None:
    if sys.platform == "darwin":
        try:
            raw_sp = subprocess.check_output(["system_profiler", "SPDisplaysDataType", "-json"], text=True, timeout=6)
            sp = json.loads(raw_sp)
            displays = sp.get("SPDisplaysDataType") or []
            primary = next((d for d in displays if d.get("spdisplays_mtlgpufamilysupport")), displays[0] if displays else {})
            gpu_name = str(primary.get("sppci_model") or primary.get("_name") or "Apple Silicon GPU").strip()
            metal_ver = str(primary.get("spdisplays_mtlgpufamilysupport") or "").strip()
            if "paravirtual" in gpu_name.lower():
                return f"{gpu_name} (VM — Cycles CPU fallback)"
            return f"{gpu_name} (Metal{': ' + metal_ver if metal_ver else ''})"
        except Exception:
            return None
    if not shutil.which("nvidia-smi"):
        return None
    try:
        out = subprocess.check_output(
            [
                "nvidia-smi",
                "--query-gpu=name,memory.total,memory.free,driver_version",
                "--format=csv,noheader",
            ],
            text=True,
            timeout=10,
        ).strip()
        return out
    except Exception:
        return None


def main() -> int:
    E.init_utf8()
    cfg = E.load_config()
    root = E.ROOT
    missing_critical: list[str] = []
    warnings: list[str] = []

    print(f"=== POV Film Lab Doctor ({root}) ===")
    print(f"[INFO] Python: {sys.executable} ({sys.version.split()[0]})")

    # 1. Hardware
    tp, ap, apf = _ram_gb()
    if tp > 0:
        print(f"[OK]   RAM: total {tp:.1f} GB | free {ap:.1f} GB | allocatable commit {apf:.1f} GB")
        if tp < 30:
            warnings.append("Total RAM < 32 GB; full multi-area scenes may hit OOM.")
    disk = shutil.disk_usage(root)
    free_gb = disk.free / 2**30
    print(f"[OK]   Disk ({root.drive or root}): {free_gb:.1f} GB free / {disk.total / 2**30:.1f} GB total")
    if free_gb < 50:
        warnings.append("Free disk < 50 GB; EXR sequences and scanned assets can fill disk quickly.")

    gpu = _gpu_info()
    if gpu:
        print(f"[OK]   GPU: {gpu}")
    else:
        warnings.append("nvidia-smi not detected; Cycles will fall back to CPU unless NVIDIA driver is present.")
        print("[WARN] GPU: nvidia-smi not found")

    # 2. Python packages
    pkgs = [
        ("numpy", "numpy"),
        ("scipy", "scipy"),
        ("PIL", "pillow"),
        ("cv2", "opencv-python"),
        ("OpenEXR", "OpenEXR"),
        ("soundfile", "soundfile"),
        ("pyloudnorm", "pyloudnorm"),
    ]
    missing_pkgs = []
    for mod, pip_name in pkgs:
        if importlib.util.find_spec(mod) is None:
            missing_pkgs.append(pip_name)
    if not missing_pkgs:
        print("[OK]   Python stack: all core packages installed")
    else:
        warnings.append(f"Missing Python packages: {', '.join(missing_pkgs)}")
        print(f"[WARN] Python stack missing: {', '.join(missing_pkgs)}")

    # 3. Blender
    blender = E.find_blender(cfg)
    if blender:
        try:
            ver = subprocess.check_output([blender, "--version"], text=True, timeout=15).splitlines()[0]
        except Exception as exc:
            ver = f"found at {blender} (version check error: {exc})"
        print(f"[OK]   Blender: {ver} [{blender}]")
    else:
        missing_critical.append(f"Blender ({E.install_hint('blender')})")
        print(f"[MISS] Blender: not found ({E.install_hint('blender')}; or set blender_exe in config.json)")

    # 4. FFmpeg
    ffmpeg = E.find_ffmpeg(cfg)
    if ffmpeg:
        try:
            ver = subprocess.check_output([ffmpeg, "-version"], text=True, timeout=10).splitlines()[0]
        except Exception:
            ver = ffmpeg
        print(f"[OK]   FFmpeg: {ver}")
    else:
        warnings.append(f"FFmpeg not found (needed for final MP4 encoding; {E.install_hint('ffmpeg')})")
        print(f"[MISS] FFmpeg: not found ({E.install_hint('ffmpeg')})")

    # 5. Scaffold files
    expected = [
        "config.json",
        "CONTRACT.md",
        "tools/q.py",
        "tools/msg.py",
        "tools/ph.py",
        "tools/simready.py",
        "tools/simready_usd_to_blend.py",
        "tools/acg.py",
        "tools/grime_lib.py",
        "tools/sheet.py",
        "core/layout.py",
        "core/ground.py",
        "core/wind.py",
        "core/settings.py",
        "core/camera_v0.py",
        "core/check.py",
        "core/clash.py",
        "core/visibility.py",
        "core/assemble.py",
        "post/exrio.py",
        "post/adapt.py",
        "post/eye.py",
        "post/still.py",
        "post/test_temporal.py",
        "post/encode.py",
        "audio/engine.py",
        "audio/check.py",
        "audio/mix_template.py",
        "render/freeze.py",
        "render/batch.py",
    ]
    missing_files = [rel for rel in expected if not (root / rel).is_file()]
    if not missing_files:
        print(f"[OK]   Scaffold integrity: all {len(expected)} core files present")
    else:
        missing_critical.append(f"Missing scaffold files: {', '.join(missing_files)}")
        print(f"[MISS] Scaffold files: {', '.join(missing_files)}")

    print("\n--- Summary ---")
    if not missing_critical and not warnings:
        print("READY: full pipeline ready for headless Blender rendering and encoding.")
        return 0
    if missing_critical:
        print("ACTION NEEDED:")
        for item in missing_critical:
            print(f"  - {item}")
    if warnings:
        print("NOTES / OPTIONAL:")
        for item in warnings:
            print(f"  - {item}")
    return 1 if missing_critical else 0


if __name__ == "__main__":
    raise SystemExit(main())
