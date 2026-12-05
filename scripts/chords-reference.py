# /// script
# requires-python = "==3.12.*"
# dependencies = ["numpy==2.3.5", "scipy==1.17.0", "onnxruntime==1.32.0"]
# ///
"""Records the defuss chord-ranking lab's outputs that tests/analysis/chords.test.ts compares the port with.

    uv run --quiet scripts/chords-reference.py [--lab plans/defuss-chord-ranking] [--out tests/fixtures/analysis/chords]
    uv run --quiet scripts/chords-reference.py bench [--lab ...] [--rounds 3]

The lab (MIT, gitignored, fetched by the human) is imported from --lab as it ships, read-only (no bytecode is
written there). Writes reference.json (the lab's evidence, scores, rankings, Basic Pitch note activations, profile
outputs, resampler outputs and symbolic rankings, with provenance: command, date, versions, platform and the SHA-256
of every input) and fender-majmin.json (the lab's fitted Fender profile, models/fender-majmin.npz, as JSON) into
--out, and copies examples/c-major.wav there. `bench` times the lab's spectral path per gesture over its isolated
corpus (data/isolated), one thread, for scripts/chords-eval.mjs's speed comparison.

VERIFIED: a second run on 2026-12-05 reproduced every recorded value; only the date and the command in the provenance
changed (tests/fixtures/analysis/chords/RECORDINGS.md).
"""
import argparse
import base64
import datetime
import hashlib
import json
import os
import platform
import shutil
import sys
import time
from pathlib import Path

for key in ("OPENBLAS_NUM_THREADS", "OMP_NUM_THREADS", "VECLIB_MAXIMUM_THREADS", "MKL_NUM_THREADS"):
    os.environ[key] = "1"
sys.dont_write_bytecode = True

import numpy as np  # noqa: E402
import scipy  # noqa: E402
from scipy.signal import firwin, resample_poly  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent


def sha256(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def f32_b64(x):
    return base64.b64encode(np.ascontiguousarray(x, dtype="<f4").tobytes()).decode()


def ev(e):
    return dict(chroma=e.chroma.tolist(), bass=e.bass.tolist())


def lcg_noise(seed, n):
    """0.5 (s / 2^31 - 1) for the LCG s = 1664525 s + 1013904223 mod 2^32, rounded to float32 (the tests' noise)."""
    out = np.empty(n, np.float32)
    s = seed
    for i in range(n):
        s = (1664525 * s + 1013904223) % 2**32
        out[i] = np.float32(0.5 * (s / 2**31 - 1))
    return out


def plain_resample(x, up, down):
    """resample_poly's arithmetic without fused multiply-adds: per output, float32 products of the float32 taps added
    in ascending input order (upfirdn's loop), vectorized across outputs."""
    g = np.gcd(up, down)
    up, down = up // g, down // g
    max_rate = max(up, down)
    half = 10 * max_rate
    h = firwin(2 * half + 1, 1. / max_rate, window=("kaiser", 5.0)).astype(np.float32)
    h *= up
    length, pre = len(h), down - half % down
    remove = (half + pre) // down
    n_out = -(-len(x) * up // down)
    p = (remove + np.arange(n_out, dtype=np.int64)) * down - pre
    lo = np.maximum(0, -(-(p - (length - 1)) // up))
    hi = np.minimum(p // up, len(x) - 1)
    acc = np.zeros(n_out, np.float32)
    for step in range(int((hi - lo).max()) + 1):
        i = lo + step
        valid = i <= hi
        ii = np.where(valid, i, 0)
        term = (x[ii] * h[np.where(valid, p - ii * up, 0)]).astype(np.float32)
        acc = np.where(valid, (acc + term).astype(np.float32), acc)
    return acc


def record(lab, out, args_out=None):
    sys.path.insert(0, str(lab))
    import chords
    import profile as lab_profile
    import rank
    import study
    from chords import (NAMES, SLICE, analyze, clip_bounds, fold, name, neural, norm, order, pitch_class, rank_notes,
                        read_audio, scores, spectral, spectral_basis)

    wav = lab / "examples/c-major.wav"
    signal = read_audio(wav)
    start, stop = clip_bounds(signal)
    gesture = signal[start:stop]
    result = dict(lipschitz=float(spectral_basis()[-1]))

    # The 44.1 kHz conversion: the lab's (numpy's resample_poly) and the plain replay of its arithmetic.
    from scipy.io import wavfile
    rate, data = wavfile.read(wav)
    pcm = data.astype(np.float32) / 32768.0
    plain = plain_resample(pcm, 22050, rate)
    result["signal"] = dict(rate=int(rate), input_length=len(pcm), length=len(signal), sha256=hashlib.sha256(
        np.ascontiguousarray(signal, "<f4").tobytes()).hexdigest(), plain_sha256=hashlib.sha256(
        np.ascontiguousarray(plain, "<f4").tobytes()).hexdigest(), differing_from_plain=int(np.sum(
            signal.view(np.uint32) != plain.view(np.uint32))), excerpt_start=int(start), excerpt=f32_b64(signal[start:start + 4096]),
        plain_excerpt=f32_b64(plain[start:start + 4096]), peak=float(np.max(np.abs(signal))))
    result["bounds"] = [int(start), int(stop)]

    # Resampler on LCG noise at the rates the corpora hold besides 44.1 kHz.
    conversions = []
    for seed, rate_in in ((1, 48000), (2, 16000), (3, 32000), (5, 88200)):
        x = lcg_noise(seed, 4000)
        g = np.gcd(22050, rate_in)
        y, p = resample_poly(x, 22050 // g, rate_in // g), plain_resample(x, 22050, rate_in)
        conversions.append(dict(seed=seed, rate=rate_in, length=len(x), output=f32_b64(y), plain=f32_b64(p),
                                differing=int(np.sum(y.view(np.uint32) != p.view(np.uint32))),
                                max_abs_difference=float(np.max(np.abs(y - p)))))
    result["conversions"] = conversions

    # The float32 stages on a signal both sides build exactly at 22,050 Hz: LCG noise under float32 gains (silence,
    # room tone, a gesture, a tail, silence), its bounds, slices, slice RMS and weights, and RMS over various lengths.
    noise = lcg_noise(4, 60000)
    gain = np.zeros(60000, np.float32)
    gain[4410:8820], gain[8820:40000], gain[40000:50000] = np.float32(0.0001), np.float32(0.5), np.float32(0.02)
    x = (noise * gain).astype(np.float32)
    s0, s1 = clip_bounds(x)
    g = x[s0:s1]
    stages = dict(seed=4, length=60000, gains=[[4410, 8820, 0.0001], [8820, 40000, 0.5], [40000, 50000, 0.02]],
                  bounds=[int(s0), int(s1)], rms={str(n): float(np.sqrt(np.mean(noise[:n]**2)))
                                                  for n in (1, 3, 7, 8, 9, 100, 128, 129, 220, 1000, 6615, 12128)})
    for timing in ("first", "pooled"):
        width = min(SLICE, len(g))
        starts = np.unique(np.linspace(0, len(g) - width, 5).round().astype(int)) if timing == "pooled" else np.array([0])
        rms = np.array([np.sqrt(np.mean(g[p:p + width]**2)) for p in starts])
        weights = np.sqrt(rms / max(float(rms.max()), 1e-12))
        weights /= weights.sum()
        stages[timing] = dict(width=int(width), starts=starts.tolist(), rms=rms.astype(np.float64).tolist(),
                              weights=weights.astype(np.float64).tolist())
    result["float32_stages"] = stages

    # analyze() internals for both timings, every engine and palette.
    timings = {}
    for timing in ("first", "pooled"):
        pooled = timing == "pooled"
        width = min(SLICE, len(gesture))
        starts = np.unique(np.linspace(0, len(gesture) - width, 5).round().astype(int)) if pooled else np.array([0])
        clips = [gesture[pos:pos + width] for pos in starts]
        rms = np.array([np.sqrt(np.mean(c**2)) for c in clips])
        weights = np.sqrt(rms / max(float(rms.max()), 1e-12))
        weights /= weights.sum()
        per_slice = [{k: ev(v) for k, v in spectral(c).items()} for c in clips]
        pooled_ev = analyze(gesture, spectral, pooled=pooled)
        engines = {}
        for engine, e in pooled_ev.items():
            s = scores(e)
            engines[engine] = dict(evidence=ev(e), scores=s.tolist(), order24=order(e, 24).tolist(),
                                   order240=order(e, 240).tolist())
        # Basic Pitch: the note activations neural() folds, per slice, and the pooled result.
        session = chords.model()
        activations = []
        for c in clips:
            batch = np.zeros((1, 43844, 1), dtype=np.float32)
            offset = (43844 - len(c)) // 2 // 256 * 256
            batch[0, offset:offset + len(c), 0] = c
            roll = session.run(["StatefulPartitionedCall:1"], {"serving_default_input_2:0": batch})[0][0]
            t = np.arange(len(roll)) * 256
            active = (t >= offset) & (t < offset + len(c))
            a = np.maximum(roll[active] - .10, 0).mean(axis=0)
            folded = fold(np.arange(21, 109), a)
            lab_folded = neural(c)["basic-pitch"]
            assert np.array_equal(folded.chroma, lab_folded.chroma) and np.array_equal(folded.bass, lab_folded.bass)
            activations.append(a.astype(np.float64).tolist())
        bp = analyze(gesture, neural, pooled=pooled)["basic-pitch"]
        engines["basic-pitch"] = dict(evidence=ev(bp), scores=scores(bp).tolist(), order24=order(bp, 24).tolist(),
                                      order240=order(bp, 240).tolist())
        timings[timing] = dict(width=int(width), starts=starts.tolist(), rms=rms.astype(np.float64).tolist(),
                               weights=weights.astype(np.float64).tolist(), slices=per_slice, engines=engines,
                               activations=activations)
    result["timings"] = timings

    # rank.py's JSON for every engine, timing and palette, and the profile engine.
    outputs = []
    for engine in ("fusion", "nnls", "chroma", "basic-pitch"):
        for first in (False, True):
            for palette in (None, 24, 240):
                args = argparse.Namespace(file=wav, engine=engine, palette=palette, first=first)
                outputs.append(dict(engine=engine, first=first, palette=palette, output=rank.audio(args)))
    args = argparse.Namespace(file=wav, engine="profile", palette=24, first=False)
    outputs.append(dict(engine="profile", first=False, palette=24, output=rank.audio(args)))
    result["rank"] = outputs
    vector, chord_scores = lab_profile.features(signal)
    with np.load(lab / "models/fender-majmin.npz") as fender:
        templates, temperature = fender["templates"], float(fender["temperature"])
    from scipy.special import softmax
    p = softmax(lab_profile.logits(templates, vector, chord_scores) / temperature)
    result["profile"] = dict(vector=vector.tolist(), scores=chord_scores.tolist(), probabilities=p.tolist())

    # The temperature fit on the lab's own validation logits (profile.py fit, data/profile): its 72 rows, labels and
    # the bounded minimum, for the port of minimize_scalar.
    cache = lab / "data"
    if (cache / "profile").is_dir():
        from scipy.optimize import minimize_scalar
        from scipy.special import logsumexp
        rows, labels = [], []
        for path in sorted((cache / "profile").glob("*/*")):
            tag = int(path.stem.rsplit("_", 1)[1])
            if tag in (2, 11, 20):
                v, s = lab_profile.features(read_audio(path))
                rows.append(lab_profile.logits(templates, v, s))
                labels.append(study.isolated_label(path))
        rows, labels = np.array(rows), np.array(labels)

        def nll(log_t):
            scaled = rows / np.exp(log_t)
            return (logsumexp(scaled, axis=1) - scaled[np.arange(len(scaled)), labels]).mean()
        fit = minimize_scalar(nll, bounds=(-7, 0), method="bounded")
        result["temperature_fit"] = dict(note="logits of the 72 validation takes under the lab's fender-majmin.npz templates",
                                         logits=rows.tolist(), labels=labels.tolist(), log_temperature=float(fit.x),
                                         temperature=float(np.exp(fit.x)), evaluations=int(fit.nfev), nll=float(fit.fun))

    # Symbolic rankings (rank.py notes) and pitch classes.
    cases = [dict(notes=["E"], palette=24), dict(notes=["C3", "E", "G", "A"], bass="C", complete=True),
             dict(notes=["C", "E", "G", "A"], bass="C", root="A", complete=True), dict(notes=["C", "E", "G"]),
             dict(notes=["Db4", "F", "Ab"], palette=24), dict(notes=["G", "B", "D", "F"], bass="B"),
             dict(notes=["E", "G#", "B", "D", "F#"], complete=True), dict(notes=["A"], root="F"),
             dict(notes=["C", "Eb", "Gb", "A"], bass="Eb", complete=True)]
    symbolic = []
    for case in cases:
        args = argparse.Namespace(pitches=case["notes"], bass=case.get("bass"), root=case.get("root"),
                                  complete=case.get("complete", False), palette=case.get("palette", 240))
        symbolic.append(dict(case=case, output=rank.symbolic(args)))
    result["notes"] = symbolic
    result["pitch_classes"] = {n: pitch_class(n) for n in ("C", "C#3", "Db4", "B#", "Cb", "e-1", "bb", "F##2", "Gbb")}
    result["names"] = [name(i) for i in range(240)]
    result["masks"] = [sorted(m) for m in chords.MASKS]
    result["silence_spectral"] = {k: ev(v) for k, v in spectral(np.zeros(512, np.float32)).items()}

    inputs = {p: sha256(lab / p) for p in ("chords.py", "rank.py", "profile.py", "study.py", "examples/c-major.wav",
                                           "models/fender-majmin.npz", "models/nmp.onnx")}
    reference = dict(provenance=dict(
        command="uv run --quiet scripts/chords-reference.py" + (
            "" if lab == (ROOT / "plans/defuss-chord-ranking").resolve() else " --lab <a copy of the lab>") + (
            f" --out {args_out}" if args_out else ""),
        lab="plans/defuss-chord-ranking, identified by lab_sha256",
        date=datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds"),
        python=platform.python_version(), numpy=np.__version__, scipy=scipy.__version__,
        onnxruntime=__import__("onnxruntime").__version__, platform=f"{platform.system()} {platform.machine()}",
        lab_sha256=inputs), **result)
    out.mkdir(parents=True, exist_ok=True)
    (out / "reference.json").write_text(json.dumps(reference, separators=(",", ":")) + "\n")
    with np.load(lab / "models/fender-majmin.npz") as fender:
        profile_json = dict(templates=fender["templates"].tolist(), temperature=float(fender["temperature"]))
    (out / "fender-majmin.json").write_text(json.dumps(profile_json, separators=(",", ":")) + "\n")
    shutil.copyfile(wav, out / "c-major.wav")
    print(json.dumps(dict(out=str(out), bytes=(out / "reference.json").stat().st_size, inputs=inputs)))


def bench(lab, rounds):
    """Per-gesture time of the lab's spectral ranking over its isolated corpus, as scripts/chords-eval.mjs times the
    port's rankAudio: from the 22,050 Hz signal (silence test, trim, five slices with all three engines, fusion
    scores and order) and from the file's float32 PCM (the same after resample_poly). Median and p95 ms after one
    untimed round, one thread."""
    sys.path.insert(0, str(lab))
    from math import gcd
    from scipy.io import wavfile
    from chords import SR, analyze, clip_bounds, order, read_audio, scores, spectral
    paths = sorted(p for p in (lab / "data/isolated").glob("*/*") if p.is_file())
    takes = []
    for p in paths:
        rate, data = wavfile.read(p)
        pcm = (data.astype(np.float32) / float(-int(np.iinfo(data.dtype).min))) if data.dtype.kind == "i" else data.astype(np.float32)
        takes.append((rate, pcm.mean(axis=1) if pcm.ndim == 2 else pcm, read_audio(p)))

    def rank(signal):
        if not len(signal) or np.max(np.abs(signal)) < 1e-7:
            return None
        start, stop = clip_bounds(signal)
        ev = analyze(signal[start:stop], spectral)["fusion"]
        return order(ev, 240)[:5], scores(ev)

    def convert(rate, pcm):
        g = gcd(rate, SR)
        return pcm if rate == SR else resample_poly(pcm, SR // g, rate // g)

    def timed(run):
        ms = []
        for r in range(rounds + 1):
            for take in takes:
                t = time.perf_counter()
                run(take)
                if r:
                    ms.append(1e3 * (time.perf_counter() - t))
        ms.sort()
        return dict(median_ms=ms[len(ms) // 2], p95_ms=ms[int(.95 * len(ms))])

    print(json.dumps(dict(gestures=len(takes), rounds=rounds, from_22050=timed(lambda t: rank(t[2])),
                          from_file_rate=timed(lambda t: rank(convert(t[0], t[1]))), python=platform.python_version(),
                          numpy=np.__version__, scipy=scipy.__version__, platform=f"{platform.system()} {platform.machine()}")))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("action", nargs="?", choices=("record", "bench"), default="record")
    parser.add_argument("--lab", type=Path, default=ROOT / "plans/defuss-chord-ranking")
    parser.add_argument("--out", type=Path, default=ROOT / "tests/fixtures/analysis/chords")
    parser.add_argument("--rounds", type=int, default=3)
    args = parser.parse_args()
    lab = args.lab.resolve()
    if args.action == "bench":
        bench(lab, args.rounds)
    else:
        record(lab, args.out, None if args.out == ROOT / "tests/fixtures/analysis/chords" else str(args.out))
