"""Final & preview MP4 encoder via FFmpeg (BT.709 H.264 yuv420p + AAC 48 kHz).
Production encodes require render/APPROVED unless `--preview` is specified.
Supports `--profile master|web` and `--web-copy` (emits a 12 Mbps capped shareable `<stem>_web.mp4`
alongside the archival master so high-frequency scenes like heavy rain stay lightweight for sharing).

Usage:
  .\\venv\\Scripts\\python.exe post\\encode.py --frames-dir render\\developed --out render\\final_1080p.mp4 [--audio audio\\mix.wav] [--profile master|web] [--web-copy] [--preview]
"""
from __future__ import annotations

import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
sys.path.insert(0, str(ROOT / "tools"))
import env as E  # noqa: E402


def _opt(av: list[str], name: str, default=None):
    flag = "--" + name
    return av[av.index(flag) + 1] if flag in av else default


def _run_encode(
    ffmpeg: str,
    pattern: str,
    fps: int,
    start_num: int,
    audio_path: Path | None,
    out_path: Path,
    *,
    preset: str,
    crf: int,
    maxrate: str | None = None,
    bufsize: str | None = None,
    audio_bitrate: str = "256k",
) -> int:
    cmd = [
        ffmpeg,
        "-y",
        "-hide_banner",
        "-loglevel",
        "warning",
        "-framerate",
        str(fps),
        "-start_number",
        str(start_num),
        "-i",
        pattern,
    ]
    if audio_path and audio_path.is_file():
        cmd += ["-i", str(audio_path)]

    cmd += [
        "-vf",
        "scale=trunc(iw/2)*2:trunc(ih/2)*2",
        "-c:v",
        "libx264",
        "-profile:v",
        "high",
        "-preset",
        preset,
        "-crf",
        str(crf),
    ]
    if maxrate and bufsize:
        cmd += ["-maxrate", maxrate, "-bufsize", bufsize]
    cmd += [
        "-pix_fmt",
        "yuv420p",
        "-colorspace",
        "bt709",
        "-color_primaries",
        "bt709",
        "-color_trc",
        "bt709",
        "-movflags",
        "+faststart",
    ]
    if audio_path and audio_path.is_file():
        cmd += ["-c:a", "aac", "-b:a", audio_bitrate, "-ar", "48000", "-shortest"]
    else:
        cmd += ["-an"]
    cmd.append(str(out_path))
    return subprocess.run(cmd).returncode


def main() -> int:
    E.init_utf8()
    av = sys.argv[1:]
    if not av:
        print(
            "Usage: post/encode.py --frames-dir <dir> --out <out.mp4> [--audio mix.wav] [--fps 30] [--crf 16] [--profile master|web] [--web-copy] [--preview]",
            file=sys.stderr,
        )
        return 2

    preview = "--preview" in av
    if not preview and not (ROOT / "render" / "APPROVED").is_file():
        print("BLOCKED: render/APPROVED missing. Pass --preview for test encodes or get MANAGER approval.", file=sys.stderr)
        return 3

    cfg = E.load_config()
    ffmpeg = E.find_ffmpeg(cfg)
    if not ffmpeg:
        print("ERROR: FFmpeg not found. Install FFmpeg or set ffmpeg_exe in config.json.", file=sys.stderr)
        return 127

    frames_dir = Path(_opt(av, "frames-dir", "render/developed"))
    if not frames_dir.is_absolute():
        frames_dir = ROOT / frames_dir
    out_path = Path(_opt(av, "out", "render/film.mp4"))
    if not out_path.is_absolute():
        out_path = ROOT / out_path
    out_path.parent.mkdir(parents=True, exist_ok=True)

    fps = int(_opt(av, "fps", cfg.get("film", {}).get("fps", 30)))
    profile = str(_opt(av, "profile", "web" if preview else "master")).lower()
    explicit_crf = _opt(av, "crf")
    crf = int(explicit_crf) if explicit_crf is not None else (20 if profile == "web" else (18 if preview else 16))
    web_copy = "--web-copy" in av and not preview and profile != "web"
    audio_arg = _opt(av, "audio")
    audio_path = (Path(audio_arg) if Path(audio_arg).is_absolute() else ROOT / audio_arg) if audio_arg else None

    # Auto-detect image sequence format (f0001.png or f0001.jpg) and start number
    imgs = sorted(p for p in frames_dir.iterdir() if p.is_file() and p.suffix.lower() in (".png", ".jpg", ".jpeg"))
    if not imgs:
        print(f"ERROR: no PNG/JPG frames found in {frames_dir}", file=sys.stderr)
        return 1
    ext = imgs[0].suffix
    digits = "".join(ch for ch in imgs[0].stem if ch.isdigit())
    start_num = int(digits) if digits else 1
    prefix = imgs[0].stem[: len(imgs[0].stem) - len(digits)] if digits else "f"
    pad = len(digits) if digits else 4
    pattern = str(frames_dir / f"{prefix}%0{pad}d{ext}")

    rc = _run_encode(
        ffmpeg,
        pattern,
        fps,
        start_num,
        audio_path,
        out_path,
        preset="medium" if (preview or profile == "web") else "slow",
        crf=crf,
        maxrate="12M" if profile == "web" else None,
        bufsize="24M" if profile == "web" else None,
        audio_bitrate="192k" if profile == "web" else "256k",
    )
    if rc != 0:
        print(f"ERROR: FFmpeg exited with code {rc}", file=sys.stderr)
        return rc
    mb = out_path.stat().st_size / 2**20
    print(
        f"encoded {out_path} ({len(imgs)} frames @ {fps}fps, profile={profile}, crf={crf}, {mb:.2f} MB, audio={'yes' if audio_path and audio_path.is_file() else 'no'})"
    )

    if web_copy:
        web_out = out_path.with_name(f"{out_path.stem}_web{out_path.suffix}")
        rc_web = _run_encode(
            ffmpeg,
            pattern,
            fps,
            start_num,
            audio_path,
            web_out,
            preset="medium",
            crf=20,
            maxrate="12M",
            bufsize="24M",
            audio_bitrate="192k",
        )
        if rc_web != 0:
            print(f"WARN: web delivery copy failed with exit code {rc_web}", file=sys.stderr)
        else:
            wmb = web_out.stat().st_size / 2**20
            print(f"encoded web copy {web_out} ({wmb:.2f} MB, crf=20, maxrate=12M)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
