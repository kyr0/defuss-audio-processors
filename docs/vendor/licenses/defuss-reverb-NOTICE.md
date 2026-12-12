# Sources and licenses

The defuss-reverb DSP, editor and factory programs are distributed under the root MIT license.

The two Space modes specialize Ghost Note Audio's MIT CloudSeedCore channel for fixed storage. Cross-seeded taps and their gain law, stereo input mixing, early diffusion, eight parallel modulated delays, three post allpasses and the 64-frame feedback transit appear in src/dsp/cloud.hpp. The package copies the original LcgRandom into src/dsp/cloudseed/ and the upstream license into licenses/CloudSeedCore.txt. Every build checks both files against their git blob hashes at the pinned upstream commit. The optimized modulation, loss shaping, reset and capture implementations differ from the original controller. [Pinned upstream source](https://github.com/GhostNoteAudio/CloudSeedCore/tree/deb21ded9eb7dad9b3ff94ce1ba96a963716594e) · [MIT license](licenses/CloudSeedCore.txt)

The plates implement Dattorro's published figure-eight network and output taps. [Jon Dattorro, JAES 45(9), 1997](https://aes.org/publications/elibrary/elibrary-page/?id=10160)

The FDN family implements the multichannel diffuser and orthogonal feedback topology described by Geraint Luff. [Signalsmith Audio, ADC 2021](https://signalsmith-audio.co.uk/writing/2021/lets-write-a-reverb/) · [Reference source](https://github.com/Signalsmith-Audio/reverb-example-code/blob/2798498231eac8c31e8d75e7c1ddea1e4c794f18/reverb-example-code.h)

The threaded graph node bundles ringbuf.js 0.4.0 by Paul Adenot unmodified into dist/worklet.js and dist/render-worker.js under the Mozilla Public License 2.0; dist/licenses/ringbuf.js.txt holds the license, and the source is the published package. [Source repository](https://github.com/padenot/ringbuf.js)

Aron Homberg created the demo songs and patterns in docs/assets/ and holds their rights. Only the docs site serves them; the npm package does not include them.

The editor uses the MIT-licensed defuss packages and semantic knob/button components. Dependency licenses accompany bundled builds in dist/licenses/.

Gain compensation runs defuss-audio-processors' loudness match inside the WASM. src/dsp/dap/ holds unchanged copies of three of its files, c/dap.h, c/lib/k_weighting.h and c/utilities/loudness_match.h, from upstream commit 5a1d6438f2bb5b2fcea8af1ad2209af23b6d039c. Every build checks them against their git blob hashes at that commit. Their author, Aron Homberg, licenses these copies to defuss-reverb under the root MIT license; defuss-audio-processors itself remains GPL-3.0-or-later. [Pinned upstream source](https://github.com/kyr0/defuss-audio-processors/tree/5a1d6438f2bb5b2fcea8af1ad2209af23b6d039c/c)

The DAP adapter imports the separately installed defuss-audio-processors peer (GPL-3.0-or-later). The standalone HTML, graph adapter and WASM use defuss-reverb's own audio path. The copied and bundled dependency notices identify their respective authors and terms. [Host package metadata at the integration revision](https://github.com/kyr0/defuss-audio-processors/blob/9ad8143bba87bdb033e47ea7d0be29d35771abcb/package.json)

The docs site's code colors come from Shiki (MIT) with its GitHub Dark Default theme (MIT), applied when scripts/docs.mjs builds the site. The page ships the colored text only, no Shiki code.

The binary distributions include the Zig 0.14.1 and WASI C/C++ toolchain notices under licenses/ and dist/licenses/.
