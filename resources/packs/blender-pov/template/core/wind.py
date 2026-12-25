"""Global unified wind field for the 15s reverse arc (Backyard -> Back Door -> Living Room).
Pure Python / NumPy + `node_group()` compiling the EXACT same formula into Blender Geometry Nodes.
"""
from __future__ import annotations

import math

import layout as L

DIR = (0.92, -0.39, 0.0)  # unit vector downwind (from hero tree across yard toward house)
FRONT = 3.5               # m/s gust front travel speed
BASE = 0.22               # gentle late-afternoon breeze
SWELL = (
    (0.052, 0.75, 0.5),
    (0.036, 1.42, 2.0),
    (0.020, 3.15, 0.3),
    (0.010, 5.20, 1.8),
)
# One strong gust while standing in yard (~2.2s), calm passing threshold (~7.5s), soft breeze indoors (~11.5s)
GUSTS = (
    (2.2, 0.44, 0.9, 1.8),
    (5.8, 0.22, 0.8, 1.5),
    (8.0, -0.07, 1.2, 1.4),
    (11.6, 0.30, 1.0, 1.8),
)


class _FloatOps:
    sin = staticmethod(math.sin)
    exp = staticmethod(math.exp)
    mx = staticmethod(max)
    mn = staticmethod(min)


def _ops(*args):
    for a in args:
        if hasattr(a, "backend"):
            return a.backend
    if all(isinstance(a, (int, float)) for a in args):
        return _FloatOps
    import numpy as np

    class _NpOps:
        sin = staticmethod(np.sin)
        exp = staticmethod(np.exp)
        mx = staticmethod(np.maximum)
        mn = staticmethod(np.minimum)

    return _NpOps


def gust(t):
    o = _ops(t)
    g = BASE
    for amp, freq, phase in SWELL:
        g = o.sin(t * freq + phase) * amp + g
    h = 0.0
    for t0, amp, rise, decay in GUSTS:
        u = t + -t0
        q = o.mn(u, 0.0) * (1.0 / rise) + o.mx(u, 0.0) * (1.0 / decay)
        h = o.exp(q * q * -1.0) * amp + h
    g = h * (o.sin(t * 4.1 + 1.0) * 0.11 + o.sin(t * 7.3 + 2.2) * 0.06 + 1.0) + g
    return o.mx(0.03, o.mn(1.0, g))


def _local(o, t, x, y):
    a = x * DIR[0] + y * DIR[1] + 4.0
    c = x * 0.39 + y * 0.92
    late = a * (1.0 / FRONT) + o.sin(c * 0.62 + 0.5) * 0.18 + o.sin(c * 1.37 + 2.0) * 0.08
    m = a + t * -FRONT
    eddy = o.sin(m * 1.1 + c * 0.7 + t * 0.3) * 0.10 + o.sin(m * 2.3 + c * -1.6 + t * 0.5 + 1.0) * 0.07
    s = o.mx(0.0, o.mn(1.0, y * 0.25))
    shelter = s * s * (s * -2.0 + 3.0) * 0.45 + 0.55
    return late, eddy, shelter


def at(t, x, y):
    o = _ops(t, x, y)
    late, eddy, shelter = _local(o, t, x, y)
    return o.mx(0.02, o.mn(1.0, gust(t + late * -1.0) * (eddy + 0.95) * shelter))


def veer(t, x, y):
    o = _ops(t, x, y)
    return o.sin(t * 0.53 + x * 0.21 + 0.4) * 0.16 + o.sin(t * 1.21 + y * -0.33 + 2.0) * 0.10


def vec(t, x, y):
    o = _ops(t, x, y)
    s = at(t, x, y)
    v = veer(t, x, y)
    c = v * v * -0.5 + 1.0
    return s * (c * DIR[0] + v * -DIR[1]), s * (c * DIR[1] + v * DIR[0])


def speed(t, x, y, z: float = 1.5):
    return (at(t, x, y) * 5.7 + 0.3) * max(0.35, min(1.6, (max(z, 0.02) / 1.5) ** 0.25))


def indoor(t):
    """Gentle continuous draught through the open back door (curtains, loose papers)."""
    return at(t, 0.0, 0.8) * 0.42


def heavy(t: float, x: float, y: float, tau: float = 0.6) -> float:
    s = w = 0.0
    for i in range(9):
        k = math.exp(-i * 0.4)
        s += at(t - tau * 0.4 * i, x, y) * k
        w += k
    return s / w


def node_group(name: str = "WIND"):
    import bpy

    ng = bpy.data.node_groups.new(name, "GeometryNodeTree")
    N, K, I = ng.nodes, ng.links, ng.interface
    p = I.new_socket("Position", in_out="INPUT", socket_type="NodeSocketVector")
    if hasattr(p, "default_input"):
        p.default_input = "POSITION"
    I.new_socket("Time Offset", in_out="INPUT", socket_type="NodeSocketFloat")
    I.new_socket("Strength", in_out="OUTPUT", socket_type="NodeSocketFloat")
    I.new_socket("Vector", in_out="OUTPUT", socket_type="NodeSocketVector")

    gi = N.new("NodeGroupInput")
    go = N.new("NodeGroupOutput")
    st = N.new("GeometryNodeInputSceneTime")
    sp = N.new("ShaderNodeSeparateXYZ")
    cv = N.new("ShaderNodeCombineXYZ")

    class _Sym:
        backend = None

        def __init__(self, sock):
            self.k = sock

        def __add__(self, b):
            return op("ADD", self, b)

        def __mul__(self, b):
            return op("MULTIPLY", self, b)

        __radd__, __rmul__ = __add__, __mul__

    def op(kind: str, a, b=None):
        nd = N.new("ShaderNodeMath")
        nd.operation = kind
        for idx, q in enumerate((a, b)):
            if isinstance(q, _Sym):
                K.new(q.k, nd.inputs[idx])
            elif q is not None:
                nd.inputs[idx].default_value = float(q)
        return _Sym(nd.outputs[0])

    class _GNOps:
        sin = staticmethod(lambda a: op("SINE", a))
        exp = staticmethod(lambda a: op("EXPONENT", a))
        mx = staticmethod(lambda a, b: op("MAXIMUM", a, b))
        mn = staticmethod(lambda a, b: op("MINIMUM", a, b))

    _Sym.backend = _GNOps
    K.new(gi.outputs[0], sp.inputs[0])
    x, y = _Sym(sp.outputs[0]), _Sym(sp.outputs[1])
    t = op("ADD", _Sym(st.outputs["Seconds"]), _Sym(gi.outputs[1])) + (-1.0 / L.FPS)
    s = at(t, x, y)
    v = veer(t, x, y)
    c = v * v * -0.5 + 1.0
    K.new(s.k, go.inputs[0])
    K.new((s * (c * DIR[0] + v * -DIR[1])).k, cv.inputs[0])
    K.new((s * (c * DIR[1] + v * DIR[0])).k, cv.inputs[1])
    K.new(cv.outputs[0], go.inputs[1])
    return ng
