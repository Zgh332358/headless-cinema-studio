"""Per-frame-range visibility optimizer (`hide_render` keyframing).
Allows ASM to hide heavy collections (e.g. distant yard, horizon, kitchen) during frame ranges where
they are neither seen, reflected, nor casting visible light — cutting Cycles render time cleanly.

Reads optional `core/visibility_rules.json`:
  {
    "HORIZON": [[1, 90], [420, 450]],   // ranges [start_frame, end_frame] where collection is HIDDEN
    "KITCHEN": [[180, 390]]
  }
"""
from __future__ import annotations

import json
from pathlib import Path

HERE = Path(__file__).resolve().parent


def apply(sc, rules_path: Path | None = None) -> int:
    """Apply hide_render keyframes to matching top-level collections. Returns number of hidden collections configured."""
    p = rules_path or (HERE / "visibility_rules.json")
    if not p.is_file():
        return 0
    rules: dict[str, list[list[int]]] = json.loads(p.read_text(encoding="utf-8"))
    if not rules:
        return 0

    f_start = sc.frame_start
    f_end = sc.frame_end
    applied = 0

    for col in sc.collection.children:
        spans = rules.get(col.name)
        if not spans:
            continue
        hidden_frames = set()
        for a, b in spans:
            for f in range(max(f_start, int(a)), min(f_end, int(b)) + 1):
                hidden_frames.add(f)

        # Keyframe only transitions to keep fcurves tiny and exact
        prev = None
        for f in range(f_start, f_end + 1):
            is_hidden = f in hidden_frames
            if is_hidden != prev:
                col.hide_render = is_hidden
                col.keyframe_insert(data_path="hide_render", frame=f)
                prev = is_hidden
        col.hide_render = f_start in hidden_frames
        applied += 1
    return applied
