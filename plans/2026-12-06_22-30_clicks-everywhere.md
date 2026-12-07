# Clicks everywhere: the click survey, its fixes and the libm A/B

Requested 2026-12-06 after plans/2026-12-06_17-57_sound-controls-speed.md: "Yes to all open questions and check for
more clicks". The open questions were:
- fix the clicks that tests/clicks.test.ts bounded;
- run M6, the libm A/B;
- delete the merged worktrees.

The same day the user also asked to remove the term "Vital" from the website.

## 1. What the survey found

VERIFIED (2026-12-06, tmp/clicks/survey*.ts and baseline.ts against b206a35): the click probe of the earlier plan
(`clickScore`, tests/click.ts) has three blind spots.

1. Its 64-sample window ends one sample before the corner of a glide that runs linearly across one 64-sample block.
   reverb wet, comb_filter blend, formant_filter transpose and envelope sustain jump with such a corner at +64, scoring
   13 to 18 there.
2. Its jump frame, 24,000, falls on a zero crossing of the 220 Hz test sine. A step in a gain there shows only as a
   change of slope, about 35 times smaller in the score than at the sine's peak.
3. It never turns a knob slowly. Some modules click on every small step: plate decay scored 531 and reverb predelay
   256 on a 100 ms turn, which is zipper noise.

The new scorer `jumpScores` (tests/click.ts) jumps at the sine's peak (frame 24,055) and watches 12,000 samples. It
scores against two renders of the processor held still, one at the start value and one at the end value. A jump is
scored against the same change turned over 100 ms, so a resonant sweep across the test tone, which is loud either
way, is not counted as a click. A slow turn is scored against the held renders, which catches zipper noise. Both
scores must stay below 3. tests/clicks.test.ts runs this for every continuous parameter of every effect, filter,
producer and modulator. It uses six jumps: from the default to 0, 25, 75 and 100% of the range, and from each end of
the range to the other.

VERIFIED (same survey): 93 parameters scored 3 or more. Four of them are by design: two integer voice counts, a note
trigger, and an oscillator's note. The other 89 are open. tests/clicks.test.ts bounds each by its score (x1.05) until
a unit fixes it.

A shared cause: the one-pole smoother of c/lib/smooth.h starts each glide at its steepest slope. That start is a
corner in a gain: full-range jumps of clipper, adaa_saturate and transient_shaper output score 13 to 15.
c/lib/smooth.h now offers a two-stage glide (`dap_smooth2`), which starts flat. Each module moves to it as its
parameters are fixed. Vital's cutoff glide stays a one-pole, as Vital has it.

## 2. Units

Each unit has its own worktree under `../defuss-audio-processors.wt/<unit>`, branched from the commit of this plan. The
units' files do not overlap. A header that several modules share belongs to the unit that owns those modules.

| Unit | Modules | Shared headers it owns |
|---|---|---|
| c-space | reverb, plate | - |
| c-mod | chorus, flanger, delay, comb_filter, linkwitz_riley_filter | c/effects/delay.h |
| c-vfilt | svf, ladder, sallen_key, diode, dirty, phaser_filter, phaser, formant_filter | c/lib/vital_filter.h, c/lib/filter_state.h |
| c-sat | adaa_saturate, exciter, clipper, frequency_shifter, vocoder, volume_shaper | - |
| c-dyn | gate, sidechain_eq, dynamic_eq, transient_shaper, sidechain_compressor, envelope_follower, limiter, multiband_compressor | c/lib/dynamics.h, c/effects/compressor.h |
| c-gen | sine, triangle, saw, square (c/producers/oscillator.h), envelope, synth_lfo | c/producers/oscillator.h |

The contract follows `tmp/q-brief.md` of the earlier plan:
- outputs stay bit for bit identical while every parameter is held constant;
- every cost is measured A/B in Node and Bun;
- material claims are VERIFIED, HYPOTHESIS or UNKNOWN;
- shared files are written up in the handoff, not edited.

In addition:
- every continuous parameter of the unit's modules scores below 3 in `bun scripts/click-scores.ts <module>`, or the
  handoff argues by measurement why it cannot, for example a sweep that is loud either way;
- the Vital filters' block-wise glides of blend, drive, resonance and gain get a two-stage 10 ms glide in front of
  them. Settings held constant still render what Vital renders.

## 3. Milestones

- [x] M0 The survey, `jumpScores`, the contract test, the two-stage smoother, "Vital" off the website, and the
  worktrees removed (their scratch dirs archived in tmp/wt-archive/). Proof: the gate, 3d87fea.
- [x] M1 The six units merged. Proof: tests/clicks.test.ts with only the by-design bounds, per-module tests, and the
  gate: a550820 (c-sat, c-space, c-dyn), 1526de8 (c-vfilt, c-mod), e8ae831 (c-gen). 16 bounds remain, each by design
  and argued in a header, and the test fails if one is no longer needed.
- [x] M2 libm A/B, M6 of the earlier plan. A probe lists the modules that call expf, logf, powf, sinf or tanhf per
  sample. A module switches to its own polynomial only where `scripts/ab.mjs` shows it faster in both Node and Bun
  and its tests hold. Proof: the A/B logs and the gate.
  - The probe counted calls per sample at the defaults, in builds that count each libm call (tmp/m6/count.h).
    - Above 0.6 calls per sample: transient_shaper (3 log2f), adaa_saturate (2 exp, with log1p), pitch_shifter
      (1.5 sin and cos, plus an uncounted atan2 per peak), and the dB detectors of dynamic_eq, sidechain_eq,
      sidechain_compressor and envelope_follower (1 log2f).
    - Every other module calls libm per block or less.
  - pitch_shifter: atan2 is now an eleven-term polynomial, worst error 5.9e-11 rad. It ran x0.98 / x0.95 and
    x0.97 / x0.97 (Node / Bun, two runs of 16 rounds). Adopted.
  - c/lib/dynamics.h: an inline log2 as accurate as libm's log2f (1.99e-6 against 1.91e-6 over 8.8 million floats).
    Not adopted. Inline, sidechain_eq ran x1.63 in Bun and envelope_follower x1.43 in Node. Out of line,
    envelope_follower ran x1.33 in Node and sidechain_compressor x1.11 in Bun. Only transient_shaper and
    sidechain_compressor gained in Node (x0.80 to x0.82). libm's log2f stays.
  - adaa_saturate: dropping log1p(exp()) entirely, an upper bound, gave x0.92 / x0.88. A polynomial would recover
    only part of that. Not pursued.
  - pitch_shifter's sin and cos: float versions ran x1.00 / x1.04, and stubbing them out x0.99 / x0.96. Not pursued.

Also found on the way and fixed in 36cfac4: clang ran an unpinned wasm-opt from PATH after every link (Homebrew's
binaryen 133). Builds now pass `--no-wasm-opt`, and the .vae/VERIFY.py rule `build.no-wasm-opt` keeps it so. The A/B
without it showed no consistent change: within x0.95 to x1.04, except reverb in Bun at x0.90, which is faster.
