# Composite effects, loudness tools, sources and API gaps

Requested by the human on 2026-12-04 after the Vital port: chorus, flanger and a 3-band EQ (Vital builds them only as
composites in `vendor/vital/src/synthesis/modules/`); a reset event in `render()` and swapping a live recording; SIMD
for the next hot modules; a true-peak limiter, a gate, a LUFS loudness meter, sample-rate conversion, a noise
generator; and a module that matches a processed signal's loudness to its unprocessed source, for honest A/B
comparison.

Tick a milestone `- [x]` when its proof passes, then `verify` its scope.

## Decisions

1. Two waves. Wave 1 runs four agents on disjoint files. Wave 2 (SIMD) runs alone afterwards, because A/B timings
   taken while other agents compile are noise.
2. The engine contract stays: one output frame per input frame. Sample-rate conversion therefore is a tool, not a
   processor: a C core plus an offline function that takes a `Recording` and returns one at another rate, like the
   FFT's `create`.
3. One owner per shared piece: the loudness agent owns `c/lib/k_weighting.h` and `c/lib/true_peak.h`; the meter, the
   loudness match and the limiter include them.
4. Modules of this library's own design (limiter, gate, meter, loudness match, noise, resampler) are verified against
   their standard or their analytic behavior, not against Vital. The composites are verified against Vital's modules
   where the oracle can build them.
5. Shared files (package.json exports, Makefile, README, ARCH pages, e2e settings, bench settings) stay with the
   orchestrator, except where a milestone below names one.

## Contracts

- **analysis/loudness_meter** (ITU-R BS.1770-4, EBU R 128, EBU Tech 3341 and 3342): stereo in; outputs momentary
  (400 ms), short-term (3 s) and integrated loudness in LUFS, loudness range in LU, and maximum true peak in dBTP, as
  held output channels updated every 100 ms; a reset clears the gated history. Proof: the EBU Tech 3341 and 3342 test
  signals that can be synthesized (sines, tone sequences), within the standards' tolerances.
- **utilities/loudness_match**: four inputs (reference L, R; signal L, R), two outputs: the signal with a gain that
  makes its K-weighted loudness equal the reference's, measured over a window (parameter, seconds), with a gain limit
  (dB) and a freeze switch. Proof: a copy of the reference at -6 dB, or filtered, comes out at the reference's
  loudness within a stated tolerance; silence never raises the gain beyond the limit.
- **effects/limiter**: stereo, linked gain, lookahead (ms; it is the module's latency, documented), ceiling (dBTP),
  release (s); detection on the true peak (BS.1770-4 Annex 2 oversampling). Proof: on loud noise, sweeps and
  inter-sample-peak test signals the output's true peak stays at or below the ceiling within a stated tolerance; below
  the ceiling the output equals the delayed input.
- **effects/gate**: stereo, linked detection; threshold (dB), hysteresis (dB), attack, hold, release (s), range (dB,
  the closed gain). Proof: a burst opens and closes the gate at the stated times and levels.
- **producers/noise**: generator; color (white, pink, brown), level (dB), seed. Proof: spectral slope per color
  within a stated tolerance, level, determinism per seed.
- **utilities/resampler**: `resample(recording, sampleRate)` returns a `Recording` at the new rate, polyphase
  windowed sinc in C. Proof: passband ripple and stopband attenuation against a double-precision reference, sines
  across common rate pairs (44.1 <-> 48 <-> 96 kHz).
- **effects/chorus, effects/flanger, effects/equalizer**: Vital's chorus_module, flanger_module and equalizer_module
  as single modules on the existing cores (a MultiDelay variant in `c/effects/delay.h`, `dap_digital_svf`). Proof:
  oracle recordings of Vital's modules, or of their processors driven the way the module drives them.
- **render() reset event** and **live recording swap**: a reset at a frame through `render({ events })`; a recording
  replaced on a running `live()` node. Proof: runtime tests; e2e for the swap.

## Milestones

- [x] **W1 loudness** (agent `loudness`): `c/lib/k_weighting.h`, `c/lib/true_peak.h`, analysis/loudness_meter,
  utilities/loudness_match, effects/limiter.
- [x] **W1 composites** (agent `composites`): MultiDelay in `c/effects/delay.h`, effects/chorus, effects/flanger,
  effects/equalizer.
- [x] **W1 api** (agent `api`): reset event in `render()`, live recording swap; `src/`, `tests/runtime.test.ts`,
  `tests/modulators/records.ts`, `e2e/consumer/page.mjs`.
- [x] **W1 sources** (agent `sources`): producers/noise, utilities/resampler, effects/gate.
- [x] **W2 performance** (agent `simd-2`): SIMD for synth_lfo, comb_filter, delay, yin, plate, adaa_saturate; mono
  diode_filter under JSC; hot paths of the W1 modules. Interleaved A/B with `scripts/ab.mjs` only.
- [x] **Docs**: README module table, group ARCH pages, `c/lib/ARCH.md`, gate green. (The README speed table still lacks the
  eight new modules; wave 2 reruns `make bench`.)
- [x] **Reset semantics**: a reset on a 64-sample boundary does not reproduce a fresh instance for comb_filter, delay, formant_filter, phaser and reverb (probe by the api agent, 2026-12-04; diode_filter's difference is Vital's documented behavior). Establish per module whether Vital's own reset does the same; fix the ports that differ from Vital, document the rest. After W1 composites merges (it edits `c/effects/delay.h`).
