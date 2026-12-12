# Provenance

| Component | Source or evidence | Terms / use |
| --- | --- | --- |
| Workstation C, TypeScript, Python, demo layout and tests | This project | MIT |
| Libre Studio sound bank and audition | scripts/libre_bank.py and the included file hashes | MIT, generated here |
| defuss-morph 0.3.1, defuss-query 0.2.1, defuss 3.4.9 | bun.lock and vendor/licenses | MIT, actual UI dependencies |
| defuss-shadcn 0.10.4 (GitHub tag v0.10.4, commit 06c4a96) | bun.lock and vendor/licenses | MIT, panel parts bundled into docs/lm1/app.js and docs/lm1/app.css |
| defuss-brotli 0.4.0 | bun.lock and vendor/licenses, including its Brotli notices | MIT, decoder bundled into docs/lm1/pack-worker.js, encoder used at build time |
| defuss-storage 0.4.1 | bun.lock and vendor/licenses | MIT, OPFS cache bundled into docs/lm1/pack-worker.js |
| Community samples (docs/lm1/assets/community) | manifest.json: every source file with its URL and SHA-256; LICENSE.md: authors, licenses and slots | CC0 1.0 recordings and waveforms (VCSL, VSCO 2 CE, Meta Open Sound, Big Rusty Drums, D. Smolken's double bass, the Discord SFZ GM Bank sitar, AKWF, FreePats) plus MIT slots generated here; published |
| Rendered collections (docs/lm1/assets/rendered) | private/patches.dmw: the 28 supplied banks, their source files and SHA-256 | Audio rendered from this project's MIT Libre Studio PCM; program, combination and bank names and settings from the banks supplied for this project (factory, card, GM, i3 and public-domain sets). The project owner decided on 2026-12-12 to publish them; the demo songs are left out |
| defuss-audio-processors 0.2.1 | package.json devDependencies, bun.lock | GPL-3.0-or-later; tests only (tests/dap.test.mjs), not bundled or shipped. `src/dap.ts` and `native/lm1/dap.c` implement its processor interface without its code |
| soundfile 0.14.0, py7zr 1.1.4 | uv.lock, `community` dependency group | BSD-3-Clause and LGPL-2.1+; build time only, reading and unpacking the Community sources |
| LM-1 Originals (private/lm1-originals.dmw) | scripts/originals.py: Libre Studio PCM mixed 70/30 with the sample library | Derivative of the bought library, private use only; gitignored and excluded from archives |
| Sample library (local folder) | LM1_Sample_Library, member hashes in each private/korg pack | Supplied external material, rights unverified; gitignored and excluded from archives |
| defuss-vae 0.9.0 | vendor/defuss-vae-0.9.0.tar.gz and vendor/defuss-vae.sha256 | MIT, upstream archive and project verifier |
| defuss-va-synth | Layout reference, revision 2a41e3535977ad2ec51770e8f12b09f1f5369c98 | Directory and package organization |
| Program, effect and MIDI data layout | The original hardware's owner's manual, especially the MIDI implementation tables | Engineering reference |
| i3 parameters, source multisound numbering | Korg i2/i3 manual and original i2/i3 catalog | Engineering reference, nearest LM-1 timbres are authored approximations |
| Plus+1, factory/GM/community banks, EXS/WAV, modwave and i3 files | evidence/input-members.json and evidence/import.json | Supplied external material, rights and redistribution grants unverified |
| Photo of the original hardware's front panel (front-panel.png) | Local design reference for the panel layout and colours | Third-party photo showing the maker's logo; gitignored and left out of archives |
| Historical OS and DSP files | Member-level SHA-256 in evidence/input-members.json | Inventory only, no executable firmware distributed by the project |

The full handoff uses supplied PCM and bank data for local comparison. The project's MIT grant covers its original implementation and generated content. Determine rights for each supplied external asset before publishing that companion.

## Primary references

- [defuss-va-synth at the inspected revision](https://github.com/kyr0/defuss-va-synth/tree/2a41e3535977ad2ec51770e8f12b09f1f5369c98)
- [defuss-vae](https://github.com/kyr0/defuss-vae)
- [Owner's manual and MIDI tables of the original hardware](https://cdn.korg.com/us/support/download/files/e223761dc7dee38a7c3c76983ddf2ea1.pdf)
- [Korg i2/i3 manual](https://cdn.korg.com/us/support/download/files/dc0b275ed816cc0202de16248f8807af.pdf)
- [Original Korg i2/i3 catalog with multisound numbers](https://medias.audiofanzine.com/files/korg-i2-i3-brochure-473032.pdf)
