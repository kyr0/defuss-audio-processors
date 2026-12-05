# Chord ranking fixtures

The chord ranker's tests (`tests/analysis/chords.test.ts`) read these files. Nothing here needs the gitignored lab (`plans/defuss-chord-ranking`) or its corpora.

| File | What it is | Source and license |
| --- | --- | --- |
| `c-major.wav` | severyn-k's C-major test take 1 on a Fender FA-15 acoustic guitar, mono PCM16 at 44.1 kHz, 5.93 s; the lab's `examples/c-major.wav` byte for byte (SHA-256 `83f5e9c2…bab65e3b5`) | [Isolated Guitar Chords Dataset](https://huggingface.co/datasets/severyn-k/isolated-guitar-chords/tree/873968c2499d528e57e9909001d4329917f3d677) by severyn-k, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) |
| `fender-majmin.json` | the lab's fitted 24-label Fender profile, `models/fender-majmin.npz` (SHA-256 `1f0ab513…25760320`), as JSON: `templates` (24 labels x 3 takes x 36 values) and `temperature` | numbers fitted by the lab (MIT, defuss chord-ranking contributors) on 144 profile takes of the same dataset, CC BY 4.0 |
| `reference.json` | the lab's outputs on `c-major.wav` and on synthetic noise, recorded by `scripts/chords-reference.py` | see below |

`reference.json` holds what the lab computes, run as it ships with numpy 2.3.5, scipy 1.17.0 and onnxruntime 1.32.0:

- the resampled signal: its length, SHA-256, a 4,096-sample excerpt, and the same for a plain float32 replay of scipy's `resample_poly` arithmetic;
- `resample_poly` on LCG noise from 48, 16, 32 and 88.2 kHz;
- the float32 gesture stages on LCG noise: bounds, slices, slice RMS and weights;
- for both timings: slice starts, RMS, weights and every slice's evidence;
- for each engine: the pooled evidence, all 240 scores and the full orders of both palettes;
- Basic Pitch's floored and frame-averaged note activations per slice, computed with the lab's `models/nmp.onnx` (Spotify Basic Pitch, Apache-2.0), and their ranking;
- `rank.py audio` for every engine, timing and palette, and for the profile engine;
- the profile's features and probabilities;
- the 72 validation logits of the lab's profile split with scipy's bounded temperature fit;
- `rank.py notes` on nine note sets, pitch classes, chord names and masks.

The validation logits derive from the dataset's profile takes (CC BY 4.0). The file's `provenance` records the command, the date, the versions, the platform and the SHA-256 of every lab file it read.

VERIFIED: on 2026-12-05 (macOS arm64) the lab's scipy build fuses some multiply-adds in `resample_poly`, so its 22,050 Hz signal differs from the plain float32 replay in 2,079 of 130,680 samples, by one float32 ulp at most. The port reproduces the plain replay bit for bit, and its rankings of `c-major.wav` equal the lab's for every engine, timing and palette.

VERIFIED: a second run of the recorder on 2026-12-05 reproduced every recorded value; only the date and the command in the provenance changed.
