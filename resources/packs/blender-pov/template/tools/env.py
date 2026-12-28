"""Shared environment, config loader, and tool discovery for the POV film scaffold.
Works with Unicode Windows paths (e.g. {{PROJECT_ROOT}}) and zero external dependencies.
"""
from __future__ import annotations

import glob
import json
import os
import shutil
import sys
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent.parent


def init_utf8() -> None:
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            try:
                stream.reconfigure(encoding="utf-8", errors="replace")
            except Exception:
                pass


def load_config(root: Path | None = None) -> dict[str, Any]:
    base = Path(root) if root is not None else ROOT
    cfg_path = base / "config.json"
    if not cfg_path.is_file():
        return {}
    with cfg_path.open("r", encoding="utf-8") as f:
        return json.load(f)


def _newest_match(patterns: list[str]) -> str | None:
    hits: list[str] = []
    for pat in patterns:
        hits.extend(glob.glob(pat))
    hits = [h for h in hits if os.path.isfile(h)]
    if not hits:
        return None
    hits.sort(reverse=True)
    return hits[0]


def install_hint(tool: str) -> str:
    t = tool.lower()
    if sys.platform == "darwin":
        if t == "blender":
            return "brew install --cask blender (or download Blender.app into /Applications)"
        if t == "ffmpeg":
            return "brew install ffmpeg"
    elif sys.platform == "win32":
        if t == "blender":
            return "winget install BlenderFoundation.Blender"
        if t == "ffmpeg":
            return "winget install Gyan.FFmpeg"
    else:
        if t == "blender":
            return "install Blender 4.x/5.x and add `blender` to PATH (or set blender_exe in config.json)"
        if t == "ffmpeg":
            return "sudo apt install ffmpeg (or add `ffmpeg` to PATH)"
    return f"install {tool} and add it to PATH"


def find_blender(cfg: dict[str, Any] | None = None) -> str | None:
    cfg = cfg if cfg is not None else load_config()
    candidates = [
        cfg.get("blender_exe", ""),
        os.environ.get("BLENDER_EXE", ""),
        shutil.which("blender") or "",
    ]
    for c in candidates:
        if c and os.path.isfile(c):
            return os.path.normpath(c)

    if sys.platform == "darwin":
        patterns = [
            "/Applications/Blender*.app/Contents/MacOS/Blender",
            os.path.expanduser("~/Applications/Blender*.app/Contents/MacOS/Blender"),
            "/opt/homebrew/bin/blender",
            "/usr/local/bin/blender",
        ]
    elif sys.platform == "win32":
        patterns = [
            r"D:\Program Files\Blender Foundation\Blender*\blender.exe",
            r"C:\Program Files\Blender Foundation\Blender*\blender.exe",
            r"D:\Blender*\blender.exe",
            r"D:\Software\Blender*\blender.exe",
            os.path.expandvars(r"%LOCALAPPDATA%\Programs\Blender Foundation\Blender*\blender.exe"),
        ]
    else:
        patterns = [
            "/usr/bin/blender",
            "/usr/local/bin/blender",
            "/snap/bin/blender",
            os.path.expanduser("~/blender*/blender"),
        ]
    found = _newest_match(patterns)
    return os.path.normpath(found) if found else None


def find_ffmpeg(cfg: dict[str, Any] | None = None) -> str | None:
    cfg = cfg if cfg is not None else load_config()
    candidates = [
        cfg.get("ffmpeg_exe", ""),
        os.environ.get("FFMPEG_EXE", ""),
        shutil.which("ffmpeg") or "",
    ]
    for c in candidates:
        if c and os.path.isfile(c):
            return os.path.normpath(c)

    if sys.platform == "darwin":
        patterns = [
            "/opt/homebrew/bin/ffmpeg",
            "/usr/local/bin/ffmpeg",
            "/opt/local/bin/ffmpeg",
        ]
    elif sys.platform == "win32":
        patterns = [
            r"D:\ffmpeg*\bin\ffmpeg.exe",
            r"C:\ffmpeg*\bin\ffmpeg.exe",
            os.path.expandvars(r"%LOCALAPPDATA%\Microsoft\WinGet\Packages\Gyan.FFmpeg*\*\bin\ffmpeg.exe"),
        ]
    else:
        patterns = [
            "/usr/bin/ffmpeg",
            "/usr/local/bin/ffmpeg",
            "/snap/bin/ffmpeg",
        ]
    found = _newest_match(patterns)
    return os.path.normpath(found) if found else None


def find_venv_python(root: Path | None = None) -> str:
    base = Path(root) if root is not None else ROOT
    for rel in (
        Path("venv") / "Scripts" / "python.exe",
        Path("venv") / "bin" / "python",
    ):
        p = base / rel
        if p.is_file():
            return str(p)
    return sys.executable
