# /// script
# requires-python = "==3.12.*"
# dependencies = ["numpy==2.3.5", "onnx==1.19.1"]
# ///
"""Writes c/analysis/basic_pitch/weights.h from Spotify Basic Pitch's nmp.onnx: the weights and constants of the
note-activation path (output StatefulPartitionedCall:1), as hex float literals, so the C core reads the model's own
float32 values bit for bit. The onset head (output :2) is left out: the note output does not depend on it.

    uv run --quiet scripts/basic-pitch-weights.py <path/to/nmp.onnx> [out.h]

The script walks the graph back from output :1 and asserts the structure it expects (op types, shapes, strides, pads),
so another model fails here instead of producing a wrong header. The output is deterministic: the same model gives
the same bytes. VERIFIED: a rerun on 2026-12-05 from the chord-ranking lab's models/nmp.onnx wrote a header identical
to the committed one, byte for byte (SHA-256 ac2ae480ef60d8b2...)."""
import hashlib
import sys
from pathlib import Path

import numpy as np
import onnx
from onnx import numpy_helper

SHA256 = "2c3c1d144bfa61ad236e92e169c13535c880469a12a047d4e73451f2c059a0ec"
REVISION = "fa5997af0a8210982619003269994a1be25eddf3"


def main():
    model_path = Path(sys.argv[1])
    out = Path(sys.argv[2]) if len(sys.argv) > 2 else Path(__file__).parent.parent / "c/analysis/basic_pitch/weights.h"
    digest = hashlib.sha256(model_path.read_bytes()).hexdigest()
    if digest != SHA256:
        sys.exit(f"{model_path}: sha256 {digest}, expected {SHA256}")
    graph = onnx.load(str(model_path)).graph
    inits = {i.name: numpy_helper.to_array(i) for i in graph.initializer}
    producer = {o: n for n in graph.node for o in n.output}
    consumers = {}
    for n in graph.node:
        for i in n.input:
            consumers.setdefault(i, []).append(n)

    def attrs(node):
        return {a.name: onnx.helper.get_attribute_value(a) for a in node.attribute}

    def up(name, op):
        node = producer[name]
        assert node.op_type == op, (name, node.op_type, op)
        return node

    def weight(name):
        return inits[name]

    def conv(node, shape, strides, pads):
        a = attrs(node)
        w, b = weight(node.input[1]), weight(node.input[2])
        assert list(w.shape) == shape, (w.shape, shape)
        assert a["strides"] == strides and a["pads"] == pads and a.get("group", 1) == 1, a
        assert a.get("dilations", [1, 1]) == [1, 1]
        return w, b

    # Note head: OUT:1 <- Reshape <- Sigmoid <- Conv(32->1, 7x3) <- Relu <- Conv(1->32, 7x7, stride 1x3) <- contour.
    note2 = up(up(up("StatefulPartitionedCall:1", "Reshape").input[0], "Sigmoid").input[0], "Conv")
    note2_w, note2_b = conv(note2, [1, 32, 7, 3], [1, 1], [3, 1, 3, 1])
    note1 = up(up(note2.input[0], "Relu").input[0], "Conv")
    note1_w, note1_b = conv(note1, [32, 1, 7, 7], [1, 3], [3, 2, 3, 2])
    contour_in = up(up(note1.input[0], "Reshape").input[0], "Unsqueeze").input[0]
    assert contour_in == "StatefulPartitionedCall:0", contour_in
    # Contour head: OUT:0 <- Reshape <- Sigmoid <- Conv(8->1, 5x5) <- Relu <- Conv(8->8, 3x39) <- harmonic stack.
    contour2 = up(up(up(contour_in, "Reshape").input[0], "Sigmoid").input[0], "Conv")
    contour2_w, contour2_b = conv(contour2, [1, 8, 5, 5], [1, 1], [2, 2, 2, 2])
    contour1 = up(up(contour2.input[0], "Relu").input[0], "Conv")
    contour1_w, contour1_b = conv(contour1, [8, 8, 3, 39], [1, 1], [1, 19, 1, 19])
    stack_slice = up(up(contour1.input[0], "Transpose").input[0], "Slice")
    assert attrs(producer[contour1.input[0]])["perm"] == [0, 3, 1, 2]
    assert weight(stack_slice.input[2]).tolist()[2] == 264 and weight(stack_slice.input[1]).tolist()[2] == 0
    concat = up(stack_slice.input[0], "Concat")
    assert attrs(concat)["axis"] == -1 and len(concat.input) == 8
    # Each harmonic channel is the batch-normalized log-CQT shifted along frequency: Slice + Pad, or itself.
    shifts, bn_out = [], None
    for name in concat.input:
        node = producer[name]
        if node.op_type == "Add":
            shifts.append(0)
            bn_out = name
            continue
        assert node.op_type == "Pad" and len(node.input) == 2, node.op_type
        pads = weight(node.input[1]).tolist()
        sl = up(node.input[0], "Slice")
        starts, ends = weight(sl.input[1]).tolist(), weight(sl.input[2]).tolist()
        assert weight(sl.input[3]).tolist() == [0, 1, 2, 3]
        if pads[2] == 0:  # x[..., s:] padded with s zeros at the top: shift up by s bins
            assert starts[2] == pads[6] and ends[2] == 2147483647
            shifts.append(starts[2])
        else:  # x[..., :-s] padded with s zeros at the bottom: shift down by s bins
            assert starts[2] == 0 and ends[2] == -pads[2] and pads[6] == 0
            shifts.append(-pads[2])
        bn_src = sl.input[0]
        assert bn_out in (None, bn_src)
        bn_out = bn_src
    # Batch normalization folded by the exporter into one scalar Mul and Add.
    bn_add = up(bn_out, "Add")
    bn_mul = up(bn_add.input[0], "Mul")
    bn_scale, bn_offset = weight(bn_mul.input[1]), weight(bn_add.input[1])
    assert bn_scale.shape == (1,) and bn_offset.shape == (1,)
    expand = up(bn_mul.input[0], "Unsqueeze")
    # NormalizedLog: 10 log10(mag^2 + eps) - min, divided by its max (0 where the max is 0).
    where = up(up(expand.input[0], "Reshape").input[0], "Where")
    div = up(where.input[2], "Div")
    sub = up(div.input[0], "Sub")
    db = up(sub.input[0], "Mul")
    log_ten = weight(db.input[1])
    to_log10 = up(db.input[0], "Mul")
    inv_ln10 = weight(to_log10.input[1])
    eps_add = up(up(to_log10.input[0], "Log").input[0], "Add")
    eps = weight(eps_add.input[1])
    square = up(eps_add.input[0], "Mul")
    assert square.input[0] == square.input[1]
    # CQT magnitude: sqrt(sum over (re, im) of (scale * x)^2), bins in the time-major layout.
    mag = up(up(square.input[0], "Transpose").input[0], "Sqrt")
    total = up(mag.input[0], "ReduceSum")
    pow2 = up(total.input[0], "Mul")
    assert pow2.input[0] == pow2.input[1]
    scaled = up(pow2.input[0], "Mul")
    cqt_scale = weight(scaled.input[1]).reshape(-1)
    assert cqt_scale.shape == (309,)
    keep = up(up(scaled.input[0], "Transpose").input[0], "Slice")
    assert weight(keep.input[1]).tolist() == [0, -309, 0, 0]
    # The CQT convolutions: one real and one imaginary kernel bank shared by every octave, plus the lowpass.
    banks, lowpass, hops = {}, None, []
    for n in graph.node:
        if n.op_type != "Conv" or list(weight(n.input[1]).shape)[-1] != 256:
            continue
        a = attrs(n)
        w = weight(n.input[1])
        assert a["kernel_shape"] == [1, 256] and a.get("pads", [0, 0, 0, 0]) == [0, 0, 0, 0]
        if w.shape == (1, 1, 1, 256):
            assert a["strides"] == [1, 2] and not weight(n.input[2]).any()
            lowpass = w if lowpass is None else lowpass
            assert np.array_equal(lowpass, w)
            continue
        assert w.shape == (36, 1, 1, 256) and not weight(n.input[2]).any(), "CQT bias must be zero"
        negated = any(c.op_type == "Neg" for c in consumers[n.output[0]])
        key = "imag" if negated else "real"
        assert key not in banks or np.array_equal(banks[key], w)
        banks[key] = w
        if not negated:
            hops.append(a["strides"][1])
    assert hops == [256, 128, 64, 32, 16, 8, 4, 2, 1], hops

    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(header(digest, {
        "cqt_real": banks["real"].reshape(36, 256), "cqt_imag": banks["imag"].reshape(36, 256),
        "lowpass": lowpass.reshape(256), "cqt_scale": cqt_scale,
        "contour1_w": contour1_w, "contour1_b": contour1_b, "contour2_w": contour2_w.reshape(8, 5, 5),
        "note1_w": note1_w.reshape(32, 7, 7), "note1_b": note1_b, "note2_w": note2_w.reshape(32, 7, 3),
    }, dict(eps=eps, inv_ln10=inv_ln10, log_ten=log_ten, bn_scale=bn_scale, bn_offset=bn_offset,
            contour2_b=contour2_b, note2_b=note2_b), shifts))
    print(f"wrote {out}")


def hexf(x):
    """A float32 value as a C hex float literal that denotes it exactly."""
    v = float(np.float32(x))
    if v == 0:
        return "-0x0p+0f" if np.signbit(v) else "0x0p+0f"
    sign, body = ("-", (-v).hex()) if v < 0 else ("", v.hex())
    mantissa, exponent = body[2:].split("p")
    whole, _, frac = mantissa.partition(".")
    frac = frac.rstrip("0")
    return f"{sign}0x{whole}{'.' + frac if frac else ''}p{exponent}f"


def array(name, a):
    a = np.asarray(a, dtype=np.float32)
    dims = "".join(f"[{d}]" for d in a.shape)

    def nest(x, depth):
        if x.ndim == 1:
            flat = [hexf(v) for v in x]
            lines = [", ".join(flat[i:i + 8]) for i in range(0, len(flat), 8)]
            return "{" + f",\n{' ' * depth}".join(lines) + "}"
        return "{" + f",\n{' ' * depth}".join(nest(r, depth + 1) for r in x) + "}"

    return f"static const float dap_bp_{name}{dims} __attribute__((aligned(16))) =\n  {nest(a, 3)};\n"


def header(digest, arrays, scalars, shifts):
    parts = [
        "/* Generated by scripts/basic-pitch-weights.py from Spotify Basic Pitch's nmp.onnx; do not edit.\n"
        f"   Model sha256 {digest}, upstream revision {REVISION}.\n"
        "   Apache-2.0, Copyright 2022 Spotify AB: see LICENSE and NOTICE in this folder. SPDX-License-Identifier: Apache-2.0\n"
        "   The weights and constants of the note-activation path (output StatefulPartitionedCall:1), each value the\n"
        "   model's float32 bit for bit. Layouts follow the ONNX tensors: convolution weights [out][in][time][frequency]\n"
        "   (single in or out dimensions dropped), CQT kernels [bin][tap] with bin 0 the lowest of the octave.\n"
        "   VERIFIED: the generator checks the model's SHA-256 and the graph's structure before writing, and\n"
        "   tests/analysis/basic_pitch.test.ts compares the core built on these values with onnxruntime. */\n",
        "#ifndef DAP_BASIC_PITCH_WEIGHTS_H\n#define DAP_BASIC_PITCH_WEIGHTS_H\n",
        "/* Harmonic stacking: channel h holds the normalized log-CQT shifted by this many bins (3 per semitone). */\n"
        f"static const int dap_bp_shifts[8] = {{{', '.join(str(s) for s in shifts)}}};\n",
    ]
    for k, v in scalars.items():
        parts.append(f"#define DAP_BP_{k.upper()} {hexf(np.asarray(v).reshape(-1)[0])}\n")
    for k, v in arrays.items():
        parts.append(array(k, v))
    parts.append("#endif\n")
    return "\n".join(parts)


if __name__ == "__main__":
    main()
