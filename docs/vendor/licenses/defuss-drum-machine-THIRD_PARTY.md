# Third-party notices

## Lemus and MAME

`vendor/lemus/tr909/core/` contains the 909 machine and voice-board C++ sources and netlists from Lemus, tag `ro-drums-909-v0.2.12`, commit `0c79969fed0d6b3e840e5bbe4cb2b9f3c98b097a`, with upstream's own names and layout. The velocity laws, panel wiring, warm start and trigger pulse behavior in `native/engine.cpp` are adapted from the JUCE driver at the same revision. The desktop plugin and JUCE are omitted from this build. The project is distributed under GNU AGPL version 3. The full text is in `LICENSE` and `vendor/lemus/LICENSE`. [Pinned source](https://github.com/lemus-dev/lemus/tree/0c79969fed0d6b3e840e5bbe4cb2b9f3c98b097a)

Port modifications dated 2026-12-04 are the patch `vendor/lemus-port.patch`, which `make vendor` applies to a fresh copy of the pinned commit. They are in `circuit.cpp` (portable scalar and Wasm SIMD kernels), `cymbals.cpp` (single-owner initialization of the optional ROM clock tables), `oversampler.cpp` (standard header), and `voiceboard.h/.cpp` (selectable circuit rate and optional parallel dispatch of independent voice groups). All build inputs for the three distributed Wasm modules are included.

The uPD7810 core is derived from MAME. Copyright (c) Juergen Buchmueller. Its original notices and BSD 3-Clause terms are in `vendor/lemus/tr909/core/upd7810/LICENSE`. [MAME CPU source](https://github.com/mamedev/mame/tree/master/src/devices/cpu/upd7810)

## Runtime and demo

WASI SDK 34.0 links wasi-libc `2e6fb9d8ee0c` and LLVM runtime libraries `895aa2c896ad`. Their notices and license texts are in `vendor/runtime-licenses/`. [WASI SDK 34](https://github.com/WebAssembly/wasi-sdk/releases/tag/wasi-sdk-34) · [wasi-libc source](https://github.com/WebAssembly/wasi-libc/tree/2e6fb9d8ee0c) · [LLVM source](https://github.com/llvm/llvm-project/tree/895aa2c896ad)

The demo's ZIP reader is fflate 0.8.2, copyright Arjun Barrett, MIT. Its complete browser ES module and license are in `vendor/fflate/`. [fflate](https://github.com/101arrowz/fflate)

## Machine data

Program and sample ROM images are separate inputs. The WAV example is the output of the programmed demo sequence. Hardware ROM identification follows the public MAME catalog. [Catalog](https://github.com/mamedev/mame/blob/master/src/mame/roland/roland_tr909.cpp)

## 909 sample recordings

`samples/` holds the 909 sample set by Jason Baker, Rob Roy Recordings, dated April 20, 1995: 160 mono 44.1 kHz recordings of a real 909 and the notice `TR909SET.TXT`. The notice allows copying and distribution of the set in any way, forbids changing, adding or deleting samples or editing the notice, and forbids distribution for profit. These terms are not AGPL-3.0, so the set is not part of the npm package. The docs site serves the complete set unchanged with its notice, and the `samples.unchanged` rule in `.vae/VERIFY.py` checks every file against a SHA-256 manifest. The notice comes from the recordist and cannot grant rights that the instrument's manufacturer may hold in its sounds.

## Tabletop input recordings

The six recordings under `tests/tapping/` use the authors' CC0 dedications. The fixtures are mono, 24 kHz PCM16 decodes of the public high-quality previews. `tap-example.wav` uses Churrumaki's desk strikes mixed into Félix Blume's room tone at programmed times. The source selection, trims and annotation conventions are listed in [the fixture notes](./tests/tapping/RECORDINGS.md).

## DM-808 hardware and controller

The 808 board uses Lemus commit `295a68f5f30896d67d532f4cdf606d0aaae00189`. The unmodified, verifiable C++ sources and circuit descriptions are in `vendor/lemus808/core`. The NEC µCOM-43 core derives from hap's BSD-3-Clause MAME CPU. The repository includes Lemus's full AGPL and upstream notices. Native board glue, Wasm targets and the replacement speed setting are in `native/dm808` and `scripts/build-808.py`. [Provenance](vendor/lemus808/PROVENANCE.md)

The independently authored assembly program, assembler and corresponding binary in `engines/dm808-free.bin` are AGPL-3.0-only. SuperOS-808 targets a replacement AVR controller. The standalone disassembler adapts hap's BSD-3-Clause MAME encoding tables. [Firmware](firmware/dm808/README.md) · [Disassembler source and notice](vendor/mame-ucom4-disasm/README.md) · [SuperOS-808](https://github.com/bjornlustic/SuperOS-808/tree/60ea50c5f1a7d213af583c7607faca4845b3c6e6)

Michael Fischer's 116 individual 808 recordings and the sound pack's metadata are included with the supplied CC0-1.0 dedication. The reference audio is used for measurement and listening. The running 808 synthesizes sound through its voice circuits. [Recordist's notes](samples/dm808/README.md) · [CC0 dedication](samples/dm808/LICENSE)

The panel bundles contain `defuss-morph` 0.3.1 and `defuss-query` 0.2.1, both MIT. Their licenses accompany each distribution. The 808 panel is drawn from TSX and CSS. Both pages load defuss-shadcn 0.10.2 (MIT) from `docs/vendor/shadcn/`, which embeds `defuss-morph` and `defuss-query` 0.2.0; the 808 page uses its knob, number input, button and alert dialog. Its license is `docs/vendor/licenses/defuss-shadcn.txt` and its notice `docs/vendor/shadcn/NOTICE.txt`. [Morph license](vendor/runtime-licenses/defuss-morph.txt) · [Query license](vendor/runtime-licenses/defuss-query.txt)
