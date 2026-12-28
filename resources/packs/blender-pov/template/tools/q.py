"""Machine queue with OS file locks, RAM/commit memory guard, and Windows Job Object cleanup.
Every Blender build/render (and heavy batch task) goes through this wrapper so concurrent agents
never OOM the machine or leave zombie processes behind.

Usage:
  .\\venv\\Scripts\\python.exe tools\\q.py gpu [--max SEC] [--prio] -- blender -b -Y --factory-startup --python ...
  .\\venv\\Scripts\\python.exe tools\\q.py cpu [--max SEC] [--prio] -- blender -b -Y --factory-startup --python ...

The literal token `blender` (or `ffmpeg`) as the first command argument is resolved automatically
via config.json / PATH / standard install paths.
"""
from __future__ import annotations

import ctypes
import os
import random
import re
import shutil
import signal
import subprocess
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import env as E  # noqa: E402

if sys.platform == "win32":
    import msvcrt
    from ctypes import wintypes as w
else:
    import fcntl


ROOT = E.ROOT
SLOTS = ROOT / ".slots"


def _parse_darwin_vm_stat(vm_stat_text: str, fallback_page_size: int = 16384) -> float | None:
    """Parse macOS `vm_stat` output and return free+reclaimable RAM in GiB."""
    page_size = fallback_page_size
    m_page = re.search(r"page size of (\d+) bytes", vm_stat_text)
    if m_page:
        page_size = int(m_page.group(1))
    pages = 0
    matched = 0
    for key in ("Pages free", "Pages inactive", "Pages speculative", "Pages purgeable"):
        m = re.search(rf"{re.escape(key)}:\s+(\d+)\.", vm_stat_text)
        if m:
            pages += int(m.group(1))
            matched += 1
    if matched == 0:
        return None
    return (pages * page_size) / (2**30)


def _free_mem_gb(reserve_disk_gb: float = 18.0) -> tuple[float, float]:
    if sys.platform == "darwin":
        try:
            out = subprocess.check_output(["vm_stat"], text=True, timeout=3)
            page_sz = int(os.sysconf("SC_PAGE_SIZE")) if hasattr(os, "sysconf") else 16384
            free_ram = _parse_darwin_vm_stat(out, page_sz)
            if free_ram is not None:
                try:
                    grow = max(0.0, shutil.disk_usage("/").free / 2**30 - reserve_disk_gb)
                except OSError:
                    grow = 0.0
                return free_ram, free_ram + grow
        except Exception:
            pass
        return 999.0, 999.0

    if sys.platform != "win32":
        try:
            meminfo = Path("/proc/meminfo").read_text(encoding="utf-8")
            m_avail = re.search(r"MemAvailable:\s+(\d+)\s+kB", meminfo)
            m_swap = re.search(r"SwapFree:\s+(\d+)\s+kB", meminfo)
            if m_avail:
                avail_gb = int(m_avail.group(1)) / (1024 * 1024)
                swap_gb = int(m_swap.group(1)) / (1024 * 1024) if m_swap else 0.0
                return avail_gb, avail_gb + swap_gb
        except Exception:
            pass
        return 999.0, 999.0

    class M(ctypes.Structure):
        _fields_ = [("l", w.DWORD), ("load", w.DWORD)] + [
            (n, ctypes.c_ulonglong)
            for n in ("tp", "ap", "tpf", "apf", "tv", "av", "ae")
        ]

    m = M()
    m.l = ctypes.sizeof(M)
    ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(m))
    try:
        sys_drive = os.environ.get("SystemDrive", "C:") + "\\"
        grow = max(0.0, shutil.disk_usage(sys_drive).free / 2**30 - reserve_disk_gb)
    except OSError:
        grow = 0.0
    return m.ap / 2**30, m.apf / 2**30 + grow


def _total_mem_gb() -> float | None:
    """Return total physical RAM in GiB (or None if unavailable)."""
    if sys.platform == "darwin":
        try:
            raw = subprocess.check_output(["sysctl", "-n", "hw.memsize"], text=True, timeout=3).strip()
            return int(raw) / (2**30)
        except Exception:
            return None
    if sys.platform == "win32":
        try:
            class M(ctypes.Structure):
                _fields_ = [("l", w.DWORD), ("load", w.DWORD)] + [
                    (n, ctypes.c_ulonglong)
                    for n in ("tp", "ap", "tpf", "apf", "tv", "av", "ae")
                ]
            m = M()
            m.l = ctypes.sizeof(M)
            ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(m))
            return m.tp / (2**30)
        except Exception:
            return None
    try:
        meminfo = Path("/proc/meminfo").read_text(encoding="utf-8")
        m_tot = re.search(r"MemTotal:\s+(\d+)\s+kB", meminfo)
        if m_tot:
            return int(m_tot.group(1)) / (1024 * 1024)
    except Exception:
        pass
    return None


def _effective_mem_thresholds(kind: str, hw: dict, total_ram_gb: float | None = None) -> tuple[float, float]:
    """Scale default free-RAM / commit floors safely on 8-24 GB unified-memory Macs so 16 GB MacBooks never deadlock."""
    cfg_ram = float(hw.get("min_free_ram_gb", {}).get(kind, 12 if kind == "gpu" else 6))
    cfg_commit = float(hw.get("min_commit_gb", {}).get(kind, 20 if kind == "gpu" else 6))
    tot = total_ram_gb if total_ram_gb is not None else _total_mem_gb()
    if tot is None or tot <= 0:
        return cfg_ram, cfg_commit
    ram_cap = max(1.0, round(tot * (0.20 if kind == "gpu" else 0.12), 2))
    commit_cap = max(2.0, round(tot * (0.30 if kind == "gpu" else 0.20), 2))
    return min(cfg_ram, ram_cap), min(cfg_commit, commit_cap)


def _roomy(kind: str, hw: dict) -> bool:
    min_ram, min_commit = _effective_mem_thresholds(kind, hw)
    reserve = float(hw.get("reserve_disk_gb", 20))
    r, c = _free_mem_gb(reserve)
    return r >= min_ram and c >= min_commit


def _win_job():
    if sys.platform != "win32":
        return None, None

    class B(ctypes.Structure):
        _fields_ = [
            ("a", w.LARGE_INTEGER),
            ("b", w.LARGE_INTEGER),
            ("flags", w.DWORD),
            ("c", ctypes.c_size_t),
            ("d", ctypes.c_size_t),
            ("e", w.DWORD),
            ("f", ctypes.c_size_t),
            ("g", w.DWORD),
            ("h", w.DWORD),
        ]

    class EInfo(ctypes.Structure):
        _fields_ = [
            ("basic", B),
            ("io", ctypes.c_ulonglong * 6),
            ("m", ctypes.c_size_t * 4),
        ]

    k = ctypes.WinDLL("kernel32", use_last_error=True)
    k.CreateJobObjectW.restype = w.HANDLE
    k.SetInformationJobObject.argtypes = [w.HANDLE, ctypes.c_int, ctypes.c_void_p, w.DWORD]
    k.AssignProcessToJobObject.argtypes = [w.HANDLE, w.HANDLE]
    h = k.CreateJobObjectW(None, None)
    e = EInfo()
    e.basic.flags = 0x2000  # JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
    k.SetInformationJobObject(h, 9, ctypes.byref(e), ctypes.sizeof(e))
    return k, h


def _lock_file(path: Path):
    try:
        f = open(path, "a+")
    except OSError:
        return None
    try:
        if sys.platform == "win32":
            f.seek(0)
            msvcrt.locking(f.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            fcntl.flock(f.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        return f
    except OSError:
        f.close()
        return None


def _grab(folder: Path, prefix: str, count: int):
    folder.mkdir(parents=True, exist_ok=True)
    for i in range(count):
        lock_path = folder / f"{prefix}{i}.lock"
        f = _lock_file(lock_path)
        if f:
            pid_path = folder / f"{prefix}{i}.pid"
            try:
                pid_path.write_text(f"{os.getpid()}\n", encoding="utf-8")
            except OSError:
                pass
            return f, pid_path
    return None, None


class Ticket:
    """FIFO ticket with priority lane; crashed owners lose their OS file lock and get auto-swept."""

    def __init__(self, kind: str, prio: bool):
        self.d = SLOTS / f"line_{kind}"
        self.d.mkdir(parents=True, exist_ok=True)
        self.name = f"{0 if prio else 1}-{time.time():.3f}-{os.getpid()}.tk"
        self.f = _lock_file(self.d / self.name)
        if self.f is None:
            raise RuntimeError(f"Could not lock queue ticket {self.name}")

    def place(self) -> int:
        ahead = 0
        for x in sorted(os.listdir(self.d)):
            if x == self.name:
                return ahead
            p = self.d / x
            f = _lock_file(p)
            if f is None:
                ahead += 1
                continue
            f.close()
            try:
                p.unlink()
            except OSError:
                pass
        return ahead

    def done(self) -> None:
        try:
            self.f.close()
        finally:
            try:
                (self.d / self.name).unlink()
            except OSError:
                pass


def _slot_count(kind: str, hw: dict) -> int:
    override_file = ROOT / "core" / f"{kind}_share.txt"
    if override_file.is_file():
        try:
            return max(1, min(8, int(override_file.read_text(encoding="utf-8").split()[0])))
        except Exception:
            pass
    default_n = 1 if kind == "gpu" else 4
    return max(1, int(hw.get(f"{kind}_slots", default_n)))


def acquire(kind: str, prio: bool, hw: dict):
    tk = Ticket(kind, prio)
    held = None
    pid_path: Path | None = None
    told = 0.0
    t0 = time.time()
    try:
        while True:
            n = _slot_count(kind, hw)
            pos = tk.place()
            if held is None and pos < n:
                held, pid_path = _grab(SLOTS, kind, n)
            if held is not None and _roomy(kind, hw):
                tk.done()
                return held, pid_path
            if time.time() - told > 60:
                told = time.time()
                r, c = _free_mem_gb(float(hw.get("reserve_disk_gb", 20)))
                min_ram, min_commit = _effective_mem_thresholds(kind, hw)
                if told - t0 > 2:
                    print(
                        f"[q] waiting ({kind}): {pos} ahead, free RAM {r:.1f}/{min_ram:.1f} GB, allocatable {c:.1f}/{min_commit:.1f} GB",
                        flush=True,
                    )
            time.sleep(0.35 + random.random() * 0.45)
    except BaseException:
        tk.done()
        if pid_path is not None:
            try:
                pid_path.unlink(missing_ok=True)
            except OSError:
                pass
        if held is not None:
            held.close()
        raise


def main() -> int:
    E.init_utf8()
    argv = sys.argv[1:]
    if "--" not in argv:
        print("Usage: q.py gpu|cpu [--max SEC] [--prio] -- <command...>", file=sys.stderr)
        return 2
    cut = argv.index("--")
    opt, cmd = argv[:cut], argv[cut + 1 :]
    if not opt or opt[0] not in ("gpu", "cpu") or not cmd:
        print("Error: first argument must be 'gpu' or 'cpu' followed by '-- <command>'", file=sys.stderr)
        return 2

    kind = opt[0]
    limit = float(opt[opt.index("--max") + 1]) if "--max" in opt else 900.0
    prio = "--prio" in opt
    cfg = E.load_config()
    hw = cfg.get("hardware", {})

    # Resolve symbolic tool names
    if cmd[0].lower() == "blender":
        exe = E.find_blender(cfg)
        if not exe:
            print(
                f"[q] ERROR: Blender not found. Install Blender ({E.install_hint('blender')}) "
                "or set `blender_exe` in config.json.",
                file=sys.stderr,
            )
            return 127
        cmd[0] = exe
    elif cmd[0].lower() == "ffmpeg":
        exe = E.find_ffmpeg(cfg)
        if not exe:
            print(
                f"[q] ERROR: FFmpeg not found. Install FFmpeg ({E.install_hint('ffmpeg')}) "
                "or set `ffmpeg_exe` in config.json.",
                file=sys.stderr,
            )
            return 127
        cmd[0] = exe

    t_wait = time.time()
    held, pid_path = acquire(kind, prio, hw)
    try:
        waited = time.time() - t_wait
        if waited > 2:
            print(f"[q] waited {waited:.1f}s for {kind} slot", flush=True)

        child_env = os.environ.copy()
        child_env["PYTHONUTF8"] = "1"
        child_env["PYTHONIOENCODING"] = "utf-8"

        k, h = _win_job()
        t_run = time.time()
        kwargs: dict = {"env": child_env}
        if sys.platform == "win32":
            kwargs["creationflags"] = 0x4000  # BELOW_NORMAL_PRIORITY_CLASS
        else:
            # Isolate child process group on macOS/Linux so timeout cleanup kills Blender + children cleanly
            kwargs["start_new_session"] = True
        p = subprocess.Popen(cmd, **kwargs)
        if k is not None and h is not None:
            k.AssignProcessToJobObject(h, w.HANDLE(int(p._handle)))
        try:
            rc = p.wait(timeout=limit)
        except subprocess.TimeoutExpired:
            if sys.platform != "win32":
                try:
                    os.killpg(p.pid, signal.SIGTERM)
                    p.wait(timeout=5)
                except Exception:
                    try:
                        os.killpg(p.pid, signal.SIGKILL)
                    except Exception:
                        p.kill()
                    p.wait()
            else:
                p.kill()
                p.wait()
            rc = 124
            print(f"[q] killed: exceeded --max {limit:.0f}s", flush=True)
        print(f"[q] {kind} run took {time.time() - t_run:.1f}s, exit {rc}", flush=True)
        return rc
    finally:
        if pid_path is not None:
            try:
                pid_path.unlink(missing_ok=True)
            except OSError:
                pass
        held.close()


if __name__ == "__main__":
    raise SystemExit(main())
