"""Filesystem-native async team mailbox (zero database / daemon needed).
Agent roster is loaded dynamically from config.json["agents"].

Usage:
  .\\venv\\Scripts\\python.exe tools\\msg.py send FROM TO[,TO2|ALL] "message text"
  .\\venv\\Scripts\\python.exe tools\\msg.py read ME
  .\\venv\\Scripts\\python.exe tools\\msg.py all ME
  .\\venv\\Scripts\\python.exe tools\\msg.py status
"""
from __future__ import annotations

import os
import sys
import time
import uuid
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import env as E  # noqa: E402


def main() -> int:
    E.init_utf8()
    cfg = E.load_config()
    agents: list[str] = list(cfg.get("agents", ["MANAGER", "ASM", "ENV", "CAMERA", "VISION", "SOUND", "CRITIC"]))
    inbox_root = E.ROOT / "board" / "inbox"
    status_root = E.ROOT / "board" / "status"

    if len(sys.argv) < 2:
        print("Usage: msg.py send|read|all|status ...", file=sys.stderr)
        return 2

    cmd = sys.argv[1].lower()

    if cmd == "status":
        print("=== Team Mailbox & Status Board ===")
        for a in agents:
            d = inbox_root / a
            unread = len(list(d.glob("*.txt"))) if d.is_dir() else 0
            st = status_root / f"{a}.md"
            st_info = f"updated {time.strftime('%Y-%m-%d %H:%M', time.localtime(st.stat().st_mtime))}" if st.is_file() else "no status file"
            print(f"  {a:<10} unread={unread:<3}  status={st_info}")
        return 0

    if cmd == "send":
        if len(sys.argv) < 5:
            print('Usage: msg.py send FROM TO[,TO2|ALL] "text"', file=sys.stderr)
            return 2
        src = sys.argv[2].upper()
        to_arg = sys.argv[3].upper()
        text = " ".join(sys.argv[4:])
        if src not in agents:
            print(f"Unknown sender '{src}'. Valid agents: {agents}", file=sys.stderr)
            return 2
        dst = [x for x in agents if x != src] if to_arg == "ALL" else [x.strip() for x in to_arg.split(",") if x.strip()]
        bad = [x for x in dst if x not in agents]
        if bad:
            print(f"Unknown recipients {bad}. Valid agents: {agents}", file=sys.stderr)
            return 2
        ts = f"{time.time():.3f}"
        uid = uuid.uuid4().hex[:4]
        for d in dst:
            target_dir = inbox_root / d
            target_dir.mkdir(parents=True, exist_ok=True)
            tmp = target_dir / f".{ts}-{src}-{uid}.tmp"
            final = target_dir / f"{ts}-{src}-{uid}.txt"
            tmp.write_text(text, encoding="utf-8")
            os.replace(tmp, final)
        print("sent to", ", ".join(dst))
        return 0

    if cmd in ("read", "all"):
        if len(sys.argv) < 3:
            print(f"Usage: msg.py {cmd} ME", file=sys.stderr)
            return 2
        me = sys.argv[2].upper()
        if me not in agents:
            print(f"Unknown agent '{me}'. Valid agents: {agents}", file=sys.stderr)
            return 2
        d = inbox_root / me
        d.mkdir(parents=True, exist_ok=True)
        count = 0
        for p in sorted(d.iterdir()):
            if p.suffix == ".txt" or (cmd == "all" and p.suffix == ".read"):
                parts = p.stem.split("-")
                ts_val = float(parts[0]) if parts else time.time()
                sender = parts[1] if len(parts) > 1 else "?"
                body = p.read_text(encoding="utf-8")
                state = "NEW" if p.suffix == ".txt" else "READ"
                print(f"--- [{state}] from {sender} at {time.strftime('%Y-%m-%d %H:%M:%S', time.localtime(ts_val))}\n{body}")
                if p.suffix == ".txt":
                    os.replace(p, p.with_suffix(".read"))
                count += 1
        print(f"({count} messages)")
        return 0

    print(f"Unknown subcommand '{cmd}'. Use send, read, all, or status.", file=sys.stderr)
    return 2


if __name__ == "__main__":
    raise SystemExit(main())
