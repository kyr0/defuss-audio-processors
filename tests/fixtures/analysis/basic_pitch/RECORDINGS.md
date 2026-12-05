# Basic Pitch fixtures

`tests/analysis/basic_pitch.test.ts` compares the C/Wasm port of Spotify Basic Pitch with onnxruntime on these 13 cases. Each case is one slice of at most 43,844 samples at 22,050 Hz, which the model zero-pads into its batch as the chord-ranking prototype's `chords.neural` does.

`cases.f32` holds, per case, three little-endian float32 arrays:

- the slice's samples;
- onnxruntime's note activations (output `StatefulPartitionedCall:1` of `nmp.onnx`, 172 frames × 88 notes);
- the 88-value vector that `chords.neural` pools from those activations before its fold: the frames inside the slice, the floor at 0.1, the float32 mean.

`cases.json` names each case and gives its length, its batch offset, the offsets of the three arrays and the SHA-256 of its samples. Its `provenance` records the command, the date, the versions (Python 3.12.15, numpy 2.3.5, scipy 1.17.0, onnxruntime 1.32.0 on one thread), the machine and the SHA-256 of `nmp.onnx`, of `c-major.wav` and of `cases.f32`.

Recorder: `uv run --quiet scripts/basic-pitch-reference.py fixtures plans/defuss-chord-ranking`, run on 2026-12-05.

| Cases | Source |
| --- | --- |
| c-major pooled slices 0 to 4 | the five slices (12,128 samples each) that the prototype's pooled analysis cuts from the gesture of `c-major.wav` |
| c-major full window | the gesture's first 43,844 samples: a batch with no zero padding |
| c-major 0.30 s window, short slice, one sample | 6,615, 2,000 and 1 samples from 4,000 samples into the gesture |
| silence | 12,128 zeros |
| sine | 440 Hz, amplitude 0.5, 12,128 samples |
| white noise | uniform in ±0.5, numpy's default_rng seed 20261205, 12,128 samples |
| square wave | ±1, 220.5 Hz (50 samples per half period), 12,128 samples: full scale |

`c-major.wav` is the chord-ranking prototype's `examples/c-major.wav` (SHA-256 `83f5e9c2…ab65e3b5`): severyn-k's C-major Fender test take 1 from the [Isolated Guitar Chords Dataset](https://huggingface.co/datasets/severyn-k/isolated-guitar-chords/tree/873968c2499d528e57e9909001d4329917f3d677), [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). The fixtures keep resampled excerpts of it: the recorder decodes it as `chords.decode_wave` does (16-bit PCM over 32,768, `scipy.signal.resample_poly` from 44,100 to 22,050 Hz) and cuts the gesture as `chords.clip_bounds` does (samples 25,520 to 130,460 at 22,050 Hz).

The model's own license, Apache-2.0, is in `c/analysis/basic_pitch/`.
