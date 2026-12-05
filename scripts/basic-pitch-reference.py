# /// script
# requires-python = "==3.12.*"
# dependencies = ["numpy==2.3.5", "scipy==1.17.0", "onnxruntime==1.32.0", "onnx==1.19.1"]
# ///
"""Records onnxruntime's Basic Pitch note activations (output StatefulPartitionedCall:1) as the reference for the C/Wasm
port (c/analysis/basic_pitch.h), with onnxruntime on one thread as the chord-ranking prototype runs it.

    uv run --quiet scripts/basic-pitch-reference.py fixtures <prototype dir>
        -> tests/fixtures/analysis/basic_pitch/cases.json + cases.f32 (committed)
    uv run --quiet scripts/basic-pitch-reference.py corpus <prototype dir> [out dir]
        -> tmp/basic-pitch/corpus.json + corpus.f32 (gitignored): every slice of the isolated corpus and the 58
           stable Cantoria windows, for scripts/basic-pitch-eval.mjs
    uv run --quiet scripts/basic-pitch-reference.py speed <prototype dir> [out file]
        -> tmp/basic-pitch/speed-ort.json: onnxruntime's time per 2 s window and per pooled gesture (five slices),
           and per window with all outputs and with the graph cut to the note output
    uv run --quiet scripts/basic-pitch-reference.py float64 <prototype dir> [out file]
        -> tmp/basic-pitch/float64.f32: the note path evaluated in float64 by numpy on the committed fixture cases
           (172 x 88 per case, in cases.json order), a third opinion that shows how far float32 rounding alone moves
           onnxruntime's own output; prints onnxruntime's distance from it per case

<prototype dir> is plans/defuss-chord-ranking of the main checkout (gitignored): models/nmp.onnx,
examples/c-major.wav, results/ and the fetched data/. Each case is a slice of at most 43,844 samples at 22,050 Hz,
zero-padded into the batch as the prototype's chords.neural does; the .f32 file holds, per case, the slice's float32
samples, the 172 x 88 float32 activations and the 88-value slice activation that chords.neural pools from them
(before its fold), little-endian, at the offsets the .json names. Audio is decoded
and resampled as the prototype's chords.decode_wave does it (scipy.signal.resample_poly), and gestures and slices are
cut as its clip_bounds and analyze cut them; that code is restated here because the prototype is not committed.
VERIFIED: a rerun of fixtures on 2026-12-05 wrote the same cases.f32 bytes (sha256 fa5dbe89...5333abb) and the same
cases.json but for its date."""
import hashlib
import json
import math
import platform
import sys
import time
import warnings
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
import onnxruntime as ort
import scipy
from scipy.io import wavfile
from scipy.signal import resample_poly

SR, SAMPLES, FRAMES, NOTES = 22050, 43844, 172, 88
SLICE = round(0.55 * SR)
MODEL_SHA256 = "2c3c1d144bfa61ad236e92e169c13535c880469a12a047d4e73451f2c059a0ec"
ROOT = Path(__file__).resolve().parent.parent


def sha(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def session(proto):
    model = proto / "models/nmp.onnx"
    assert sha(model) == MODEL_SHA256, f"{model}: unexpected sha256"
    options = ort.SessionOptions()
    options.intra_op_num_threads = options.inter_op_num_threads = 1
    return ort.InferenceSession(str(model), options, providers=["CPUExecutionProvider"])


def offset_of(n):
    return (SAMPLES - n) // 2 // 256 * 256


def run(model, clip):
    """chords.neural's batch and model call: the slice zero-padded into 43,844 samples."""
    assert 1 <= len(clip) <= SAMPLES
    batch = np.zeros((1, SAMPLES, 1), dtype=np.float32)
    batch[0, offset_of(len(clip)):offset_of(len(clip)) + len(clip), 0] = clip
    return model.run(["StatefulPartitionedCall:1"], {"serving_default_input_2:0": batch})[0][0]


def slice_activation(roll, n):
    """chords.neural after the model call: the frames inside the slice, the 0.1 floor, the mean (float32)."""
    time_ = np.arange(len(roll)) * 256
    active = (time_ >= offset_of(n)) & (time_ < offset_of(n) + n)
    return np.maximum(roll[active] - .10, 0).mean(axis=0)


def decode_wave(source):
    """chords.decode_wave: PCM to float32, channels averaged, resample_poly to 22,050 Hz."""
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", wavfile.WavFileWarning)
        rate, data = wavfile.read(source)
    if data.dtype == np.uint8:
        pcm = (data.astype(np.float32) - 128) / 128
    elif data.dtype.kind == "i":
        pcm = data.astype(np.float32) / float(-int(np.iinfo(data.dtype).min))
    else:
        pcm = data.astype(np.float32)
    if pcm.ndim == 2:
        pcm = pcm.mean(axis=1)
    if rate != SR:
        divisor = math.gcd(rate, SR)
        pcm = resample_poly(pcm, SR // divisor, rate // divisor)
    return pcm


def clip_bounds(signal):
    """chords.clip_bounds: 10 ms RMS blocks above max(0.00015, 0.09 x the loudest)."""
    block = SR // 100
    groups = len(signal) // block
    if groups == 0:
        return 0, len(signal)
    rms = np.sqrt(np.mean(signal[:groups * block].reshape(-1, block)**2, axis=1))
    hits = np.flatnonzero(rms > max(.00015, .09 * rms.max()))
    return (hits[0] * block, (hits[-1] + 1) * block) if len(hits) else (0, len(signal))


def slice_starts(n):
    """chords.analyze's pooled slice starts (the first slice is starts[0] = 0) and the slice width."""
    width = min(SLICE, n)
    return [int(s) for s in np.unique(np.linspace(0, n - width, 5).round().astype(int))], width


class Blob:
    """Cases appended to one float32 file, indexed by a JSON list."""

    def __init__(self):
        self.parts, self.size, self.cases = [], 0, []

    def add(self, model, clip, **meta):
        clip = np.asarray(clip, dtype=np.float32)
        out = run(model, clip)
        assert out.shape == (FRAMES, NOTES) and out.dtype == np.float32
        activation = slice_activation(out, len(clip))
        assert activation.dtype == np.float32
        meta.update(length=len(clip), offset=offset_of(len(clip)), input=self.size, output=self.size + len(clip),
                    activation=self.size + len(clip) + out.size, sha256=hashlib.sha256(clip.tobytes()).hexdigest())
        self.parts += [clip, out.reshape(-1), activation]
        self.size += len(clip) + out.size + activation.size
        self.cases.append(meta)

    def write(self, folder, name, provenance):
        folder.mkdir(parents=True, exist_ok=True)
        data = np.concatenate(self.parts).astype("<f4").tobytes()
        (folder / f"{name}.f32").write_bytes(data)
        provenance["sha256"] = {**provenance.get("sha256", {}), f"{name}.f32": hashlib.sha256(data).hexdigest()}
        (folder / f"{name}.json").write_text(json.dumps(dict(provenance=provenance, cases=self.cases), indent=1) + "\n")
        print(f"wrote {folder / name}.json and .f32: {len(self.cases)} cases, {len(data)} bytes")


def provenance(proto, command, inputs):
    return dict(command=command, date=datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
                python=platform.python_version(), numpy=np.__version__, scipy=scipy.__version__,
                onnxruntime=ort.__version__, threads=1, machine=platform.machine(),
                sha256={"nmp.onnx": sha(proto / "models/nmp.onnx"), **{k: sha(v) for k, v in inputs.items()}})


def fixtures(proto):
    model, blob = session(proto), Blob()
    wav = proto / "examples/c-major.wav"
    signal = decode_wave(wav)
    start, stop = (int(x) for x in clip_bounds(signal))
    gesture = signal[start:stop]
    starts, width = slice_starts(len(gesture))
    for i, s in enumerate(starts):
        blob.add(model, gesture[s:s + width], name=f"c-major pooled slice {i}", source="c-major.wav",
                 at=int(start + s), kind="slice")
    n = np.arange(SLICE)
    rng = np.random.default_rng(20261205)
    blob.add(model, np.zeros(SLICE), name="silence", kind="slice")
    blob.add(model, 0.5 * np.sin(2 * np.pi * 440 * n / SR), name="sine 440 Hz, amplitude 0.5", kind="slice")
    blob.add(model, rng.uniform(-0.5, 0.5, SLICE), name="white noise, uniform +-0.5, numpy seed 20261205", kind="slice")
    blob.add(model, np.where((n // 50) % 2 == 0, 1.0, -1.0), name="full-scale square wave, 220.5 Hz, +-1", kind="slice")
    blob.add(model, signal[start:start + SAMPLES], name="c-major full window (43,844 samples, no padding)",
             source="c-major.wav", at=int(start), kind="window")
    blob.add(model, signal[start + 4000:start + 4000 + round(.30 * SR)], name="c-major 0.30 s window (Cantoria length)",
             source="c-major.wav", at=int(start) + 4000, kind="slice")
    blob.add(model, signal[start + 4000:start + 6000], name="c-major short slice, 2,000 samples", source="c-major.wav",
             at=int(start) + 4000, kind="slice")
    blob.add(model, signal[start + 4000:start + 4001], name="c-major one sample", source="c-major.wav",
             at=int(start) + 4000, kind="slice")
    prov = provenance(proto, "uv run --quiet scripts/basic-pitch-reference.py fixtures plans/defuss-chord-ranking",
                      {"c-major.wav": wav})
    prov["c-major"] = dict(gesture=[int(start), int(stop)], slice_starts=starts, slice_width=width)
    blob.write(ROOT / "tests/fixtures/analysis/basic_pitch", "cases", prov)


def corpus_slices(proto):
    """Every slice the prototype's isolated and Cantoria studies give chords.neural."""
    data = proto / "data"
    for path in sorted(p for p in (data / "isolated").glob("*/*") if p.is_file()):
        signal = decode_wave(path)
        start, stop = clip_bounds(signal)
        gesture = signal[start:stop]
        starts, width = slice_starts(len(gesture))
        for i, s in enumerate(starts):  # the first timing's slice is pooled slice 0
            yield gesture[s:s + width], dict(id=path.name, corpus="isolated", slice=i, timings=["first", "pooled"] if i == 0 else ["pooled"])
    windows = {}
    for line in (proto / "results/cantoria-neural-rankings.jsonl").read_text().splitlines():
        row = json.loads(line)
        if "excluded" not in row:
            piece, t = row["id"].split("@")
            windows.setdefault(piece, []).append(float(t))
    for piece, times in windows.items():
        signal = decode_wave(data / "cantoria/Audio" / f"Cantoria_{piece}_Mix.wav")
        for t in times:  # study.cantoria's clip
            yield signal[round(t * SR):round((t + .30) * SR)], dict(id=f"{piece}@{t:.1f}", corpus="cantoria")


def corpus(proto, out):
    model, blob = session(proto), Blob()
    for clip, meta in corpus_slices(proto):
        blob.add(model, clip, **meta)
    blob.write(out, "corpus", provenance(proto, "uv run --quiet scripts/basic-pitch-reference.py corpus plans/defuss-chord-ranking", {}))


def speed(proto, out):
    """onnxruntime on one thread, as the prototype runs it: per 2 s window (one model call on a 12,128-sample slice)
    and per pooled gesture (five calls); medians of interleaved rounds after a warm-up. Also the onset head's cost:
    the same window with all three outputs requested, and with a copy of the graph cut to output :1 by onnx's
    extractor (the note output's subgraph, as the C port computes it)."""
    import onnx.utils
    model = session(proto)
    pruned_path = ROOT / "tmp/basic-pitch/nmp-note-only.onnx"
    pruned_path.parent.mkdir(parents=True, exist_ok=True)
    onnx.utils.extract_model(str(proto / "models/nmp.onnx"), str(pruned_path), ["serving_default_input_2:0"],
                             ["StatefulPartitionedCall:1"])
    options = ort.SessionOptions()
    options.intra_op_num_threads = options.inter_op_num_threads = 1
    pruned = ort.InferenceSession(str(pruned_path), options, providers=["CPUExecutionProvider"])
    signal = decode_wave(proto / "examples/c-major.wav")
    start, stop = clip_bounds(signal)
    gesture = signal[start:stop]
    starts, width = slice_starts(len(gesture))
    clips = [gesture[s:s + width] for s in starts]
    batch = np.zeros((1, SAMPLES, 1), dtype=np.float32)
    batch[0, offset_of(width):offset_of(width) + width, 0] = clips[0]
    feed = {"serving_default_input_2:0": batch}
    outputs = [o.name for o in model.get_outputs()]
    same = np.array_equal(pruned.run(["StatefulPartitionedCall:1"], feed)[0], run(model, clips[0])[None])
    variants = dict(
        window=lambda: run(model, clips[0]),
        pooled=lambda: [run(model, c) for c in clips],
        window_all_outputs=lambda: model.run(outputs, feed),
        window_note_subgraph=lambda: pruned.run(["StatefulPartitionedCall:1"], feed),
    )
    for f in variants.values():
        for _ in range(10):
            f()
    times = {k: [] for k in variants}
    for r in range(40):
        keys = list(variants)
        for k in keys[r % len(keys):] + keys[:r % len(keys)]:
            t = time.perf_counter()
            variants[k]()
            times[k].append(time.perf_counter() - t)
    result = {f"{k}_ms": 1e3 * float(np.median(v)) for k, v in times.items()}
    result.update(note_subgraph_output_equal=bool(same), slices=len(clips), rounds=40, onnxruntime=ort.__version__,
                  threads=1, python=platform.python_version(), machine=platform.machine(),
                  date=datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"))
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(result, indent=1) + "\n")
    print(json.dumps(result))


def float64_model(proto):
    """The note path of nmp.onnx in float64 with numpy, from the same weights (read with onnx), written from the graph
    as c/analysis/basic_pitch.h describes it."""
    import onnx
    from numpy.lib.stride_tricks import sliding_window_view as windows
    from onnx import numpy_helper
    graph = onnx.load(str(proto / "models/nmp.onnx")).graph
    w = {i.name: numpy_helper.to_array(i).astype(np.float64) for i in graph.initializer}
    users = {}
    for n in graph.node:
        for i in n.input:
            users.setdefault(i, []).append(n)

    def conv_by_shape(shape):
        node = next(n for n in graph.node if n.op_type == "Conv" and list(w[n.input[1]].shape) == shape)
        return w[node.input[1]], w[node.input[2]]

    real = imag = None
    for n in graph.node:
        if n.op_type == "Conv" and w[n.input[1]].shape == (36, 1, 1, 256):
            if any(u.op_type == "Neg" for u in users[n.output[0]]):
                imag = w[n.input[1]].reshape(36, 256)
            else:
                real = w[n.input[1]].reshape(36, 256)
    lowpass = conv_by_shape([1, 1, 1, 256])[0].reshape(256)
    scale = next(v for v in w.values() if v.shape == (309, 1, 1)).reshape(309)
    c1w, c1b = conv_by_shape([8, 8, 3, 39])
    c2w, c2b = conv_by_shape([1, 8, 5, 5])
    n1w, n1b = conv_by_shape([32, 1, 7, 7])
    n2w, n2b = conv_by_shape([1, 32, 7, 3])
    shifts = [-36, 0, 36, 57, 72, 84, 93, 101]

    def conv2d(x, k, b, pad_f, stride_f=1):
        """x [in, T, F]; k [out, in, kt, kf]; zero padding (kt - 1) / 2 frames and pad_f bins."""
        kt, kf = k.shape[2:]
        xp = np.pad(x, ((0, 0), ((kt - 1) // 2,) * 2, (pad_f, pad_f)))
        t, f = x.shape[1], (x.shape[2] + 2 * pad_f - kf) // stride_f + 1
        out = np.zeros((k.shape[0], t, f)) + b[:, None, None]
        for i in range(kt):
            for j in range(kf):
                out += np.einsum("oc,ctf->otf", k[:, :, i, j], xp[:, i:i + t, j:j + stride_f * (f - 1) + 1:stride_f])
        return out

    def model(batch):
        s, octaves = batch.astype(np.float64), []
        for o in range(9):
            frames = windows(np.pad(s, 128, mode="reflect"), 256)[::256 >> o][:FRAMES]
            octaves.append((frames @ real.T, frames @ imag.T))
            if o < 8:
                s = windows(np.pad(s, 127), 256)[::2] @ lowpass
        re = np.concatenate([c[0] for c in octaves[::-1]], axis=1)[:, 15:] * scale
        im = np.concatenate([c[1] for c in octaves[::-1]], axis=1)[:, 15:] * scale
        db = 10 * np.log10(re**2 + im**2 + 1e-10)
        db -= db.min()
        x = (db / db.max() if db.max() else db * 0) * 2.480741024017334 - 0.8769183158874512
        stack = np.zeros((8, FRAMES, 264))
        for h, shift in enumerate(shifts):
            lo, hi = max(0, -shift), min(264, 309 - shift)
            stack[h, :, lo:hi] = x[:, lo + shift:hi + shift]
        y = np.maximum(conv2d(stack, c1w, c1b, 19), 0)
        contour = 1 / (1 + np.exp(-conv2d(y, c2w, c2b, 2)))
        n = np.maximum(conv2d(contour, n1w, n1b, 2, 3), 0)
        return 1 / (1 + np.exp(-conv2d(n, n2w, n2b, 1)))[0]

    return model


def float64(proto, out):
    model = float64_model(proto)
    folder = ROOT / "tests/fixtures/analysis/basic_pitch"
    blob = np.fromfile(folder / "cases.f32", dtype="<f4")
    results = []
    for c in json.loads((folder / "cases.json").read_text())["cases"]:
        batch = np.zeros(SAMPLES, np.float32)
        batch[c["offset"]:c["offset"] + c["length"]] = blob[c["input"]:c["input"] + c["length"]]
        f64 = model(batch)
        ort_out = blob[c["output"]:c["output"] + FRAMES * NOTES].reshape(FRAMES, NOTES)
        print(f"{c['name'][:50]:50s} onnxruntime - float64: max {np.abs(ort_out - f64).max():.3g}")
        results.append(f64.astype("<f4"))
    out.parent.mkdir(parents=True, exist_ok=True)
    np.concatenate([r.reshape(-1) for r in results]).tofile(out)
    print(f"wrote {out}")


def main():
    mode, proto = sys.argv[1], Path(sys.argv[2]).resolve()
    if mode == "fixtures":
        fixtures(proto)
    elif mode == "corpus":
        corpus(proto, Path(sys.argv[3]) if len(sys.argv) > 3 else ROOT / "tmp/basic-pitch")
    elif mode == "float64":
        float64(proto, Path(sys.argv[3]) if len(sys.argv) > 3 else ROOT / "tmp/basic-pitch/float64.f32")
    elif mode == "speed":
        speed(proto, Path(sys.argv[3]) if len(sys.argv) > 3 else ROOT / "tmp/basic-pitch/speed-ort.json")
    else:
        sys.exit(__doc__)


if __name__ == "__main__":
    main()
