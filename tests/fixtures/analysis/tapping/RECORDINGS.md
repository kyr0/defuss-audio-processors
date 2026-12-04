# Tap detection fixtures

The tap detector's tests and its evaluation read these recordings. They come from defuss-drum-machine's `tests/tapping/` (the human's own project, where its `RECORDINGS.md` lists the sources), and every recording is a CC0 dedication by its author on Freesound. Each file is mono PCM16 at 24,000 Hz, decoded from the author's public high-quality MP3 preview. `marks.json` holds the original's annotated contact times in seconds, which refer to these decodes.

| File | Author and source | Span kept | SHA-256 of the original's file |
| --- | --- | --- | --- |
| `563819.wav` | Churrumaki, [dedos tocando mesa](https://freesound.org/people/Churrumaki/sounds/563819/) | whole preview, 7.68 s, seven table contacts | `19689c5a…b19c8` (same bytes) |
| `180623.wav` | pjboyd, [RhythmicPB](https://freesound.org/people/pjboyd/sounds/180623/) | the first 6.0 s of the 10.99 s preview | `0f28ffb0…799a2ac` |
| `709869.wav` | Félix Blume, [Office interior with fan](https://freesound.org/people/felix.blume/sounds/709869/) | the original's 40 s, seconds 4-44 of the preview | `3020b24a…b5bff1c` (same bytes) |
| `215744.wav` | supersnd, [typing on a laptop keyboard](https://freesound.org/people/supersnd/sounds/215744/) | whole preview | `4a2905f1…4280e46dd` (same bytes) |
| `440172.wav` | shadownote0828, [hands hitting table](https://freesound.org/people/shadownote0828/sounds/440172/) | the original's first 16 s | `00e21e59…10175536` (same bytes) |
| `678902.wav` | K_AOS, [fingers tapping](https://freesound.org/people/K_AOS/sounds/678902/) | whole preview | `11b14ef3…fa3fc9bfc` (same bytes) |

Five files are the original's bytes. `180623.wav` keeps the first 144,000 samples of the original's data chunk, rewritten with a plain 44-byte header without the original's LIST chunk. The evaluation cuts only its first seven strikes, the last of them 5.45 s in, each 12 ms before to 138 ms after its mark; the cut halves the file. Every other recording is used to its end: the room tone's level is scaled by its RMS over the whole file, scenes wrap around it, and the natural takes run to the end.

The e2e example lives in `input/`: `tap-example.wav` is the left channel of defuss-drum-machine's `demo/tap-example.wav` (SHA-256 `db19e1a0…1a5fa09`, whose two channels are equal), mono PCM16 at 24 kHz, 5.25 s. The original's `scripts/build-tap-example.mjs` made it from these fixtures: Churrumaki's strikes 4 to 7 in turn, at gain 0.15 over Félix Blume's room tone, with their contacts at 0.6 s plus 0, 0.5, 1, 1.5, 2, 2.375, 2.75, 3, 3.375 and 3.75 s. `tap-example-profile.json` is the profile that script saved, byte for byte (SHA-256 `fd83d462…a86b7f`).

`reference.json` is the original's output on all of it: `node scripts/tapping-reference.mjs <defuss-drum-machine>` ran the original as it ships (its `dist/` and `engines/tap-fft.wasm`) on the evaluation of `tests/analysis/tapping/evaluate.mjs`, which ports the original's `evaluate.mjs`, `baseline.mjs` and the detector cases of its unit tests, and on the e2e example. The file holds every tap list and profile, the original's result tables, and its provenance: the command, the date, the runtime, the SHA-256 of each of the original's source files and of each fixture.

VERIFIED (2026-12-05, Node 26.13.1, arm64): the result tables in `reference.json` equal the output of the original's own `node tests/tapping/evaluate.mjs` field for field, runtime and timing aside, so the trimmed `180623.wav` changes nothing. A second run of the recorder reproduced every tap list, profile and table; only the date and the duration in the provenance changed. [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/)
