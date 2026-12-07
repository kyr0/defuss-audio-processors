/* Clipper with a variable knee, antiderivative antialiasing and optional oversampling, one output per input channel.

   Curve (odd, C^1, with c the ceiling, k = (1 - knee) c and w = 3 (c - k)): f(x) = x for |x| <= k; for
   k < |x| < k + w, with t = |x| - k, f(x) = sign(x) (k + t - t^2/w + t^3/(3 w^2)); f(x) = sign(x) c beyond. The cubic
   leaves the line with slope 1 and reaches the ceiling with slope 0 and curvature 0 (f' = (1 - t/w)^2 >= 0, so the
   curve rises monotonically to exactly c). knee 0 is a hard clip at c; knee 1 bends from the origin on and reaches c
   at 3 c (+9.5 dB). The input is multiplied by the drive gain first.

   Antialiasing. At oversampling 2x, 4x and 8x the driven input is upsampled through polyphase IIR halfbands
   (c/lib/halfband.h, L. de Soras' HIIR design: passband to 0.45 fs, about 98 dB stopband per stage), every oversampled
   sample goes through the curve with first-order antiderivative antialiasing (ADAA: J. D. Parker, V. Zavalishin, E. Le
   Bivic, "Reducing the aliasing of nonlinear waveshaping using continuous-time convolution", DAFx 2016; S. Bilbao, F.
   Esqueda, J. D. Parker, V. Valimaki, "Antiderivative antialiasing for memoryless nonlinearities", IEEE SPL 24(7),
   2017), and the result is filtered and decimated back. ADAA outputs the mean of f over the straight line between
   consecutive inputs a and b, (F(b) - F(a)) / (b - a). In float that quotient cancels when a and b are close
   (c/effects/adaa_saturate.h computes it in double and falls back to f at the midpoint below |b - a| = 1e-6). Here the
   curve is piecewise polynomial, so the mean is computed without cancellation: [a, b] is cut at the five segments'
   bounds, each piece's mean is a polynomial in its clamped end points (for the line (u + v)/2, for the cubic k + (u +
   v)/2 - (u^2 + uv + v^2)/(3w) + (u + v)(u^2 + v^2)/(12 w^2) in t), and the means are weighted by the pieces' lengths
   over b - a. Within one segment that weight is exactly 1, so no tolerance is needed: only b = a exactly falls back to
   f(b). Everything runs in float on four lanes.
   At oversampling 1x the curve runs plain, without ADAA: first-order ADAA averages consecutive samples in the linear
   region too, (a + b)/2, a lowpass of -3 dB at fs/4 (11 kHz at 44.1 kHz) and half a sample of delay, which a clipper at
   the base rate must not impose on everything it does not clip. So 1x passes the input bit for bit below the knee
   and aliases like any memoryless clipper. At 2x and above the ADAA average sits at the high rate: its droop at
   20 kHz is -2.0 dB at 2x, -0.47 dB at 4x and -0.12 dB at 8x for 48 kHz (cos(pi f / (F fs))).
   Ceiling and safety. The ADAA mean of f never exceeds c, but band-limiting a clipped wave makes it ring (Gibbs): after
   the decimating halfbands, peaks overshoot the ceiling (author's probe at 48 kHz, 2026-12-05: +2.4 to +2.6 dB on a 5
   kHz sine driven 18 dB into a hard clip, +0.7 dB at 1 kHz, +0.07 dB at 110 Hz; less with a soft knee). With `safety`
   off the oversampled output stays band-limited, overshoot included: oversampling is there to cut aliasing, so the
   ceiling is the clip level of the curve, not a bound on the output. With `safety` on, the default since 2026-12-07
   (the user asked: "clipper should have 'Safety' default on"; it was off before), at 2x and above a lookahead peak
   limiter follows the decimation and holds every output sample at or below c without clipping it again, so the defaults
   have 1 ms of latency. Up to 5c848f2 safety clamped the output to [-c, c] instead; the clamp clips the overshoot at
   the base rate and brought back the aliasing the oversampling removed (5 kHz / 1 kHz at drive 18, 4x: -22.7 / -44.8 dB
   against -70.5 / -91.3 dB without it).
   The safety stage, per lane (each channel alone, as the curve: one channel's overshoot does not duck another), with L
   = round(1 ms fs) samples (48 at 48 kHz, 44 at 44.1 kHz, at least 1): the required gain r[n] = c / |z[n]| where |z[n]|
   > c, else 1; m[n], the minimum of r over the last L + 1 ticks (the sliding minimum of van Herk and Gil-Werman below);
   the reduction 1 - m held for 0.5 s from its last deepest value, then released toward 0 by exp(-1 / (0.5 s fs)) per
   sample; the released gain h[n] = 1 - reduction <= m[n], averaged over the last L + 1 ticks (a box, the attack: a dip
   becomes linear ramps of L + 1 samples); the output y[n] = g[n] z[n - L], clamped to [-c, c]. Every h[j] with j in [n
   - L, n] is at most r[n - L], because m[j] covers tick n - L, so g[n] <= r[n - L] and |y[n]| <= c: the box ramps reach
   each required gain by the time its sample leaves the delay line. The clamp only removes the rounding of c / |z| and
   of the average (without it the ceiling test fails, mutation check 2026-12-06). Below the ceiling every gain is 1
   exactly and the output is z delayed by L, bit for bit. The latency is L, with safety on at 2x and above only (the
   defaults included; `clipperLatency` in src/effects/clipper.ts); at 1x the curve itself never exceeds c and safety
   clamps, without latency, as before. A render needs `tail` >= L / fs.
   Why the hold: the sample peaks of a band-limited clipped wave depend on where the samples fall on its ringing, so a
   steady tone's peaks vary as its period drifts against the sample grid (measured per millisecond at drive 18, 4x:
   5000.2 Hz by 0.05 dB in a pattern of about 80 ms, 999.8 Hz by 0.38 dB; its period of 48.012 samples drifts a
   sample in 85 ms), and a gain that follows them modulates the tone. With a 50 ms
   release and no hold the stage measured -54.5 / -38.0 dB (5 kHz / 1 kHz), worse than the clamp at 1 kHz; a release
   of 1 s still -54.5 / -55.0. Holds of 0.1, 0.2 and 0.5 s (release 0.2 s) measured -69.0 / -48.4, -65.0 / -55.1 and
   -70.4 / -91.3 dB (all at 4x). 0.5 s with a 0.5 s release spans those patterns, so a steady tone gets one constant gain; the
   price is a gain that stays down for half a second after an overshoot, as a slow mastering limiter's does. A true-peak
   detector (c/lib/true_peak.h, BS.1770-4 Annex 2, what effects/limiter uses) would not remove the variation: its
   readings of the same tones vary by 0.05 dB (5 kHz) and 0.12 dB (1 kHz), and the requirement is on the samples.
   Why not effects/limiter's code: its gain curve is this one (a sliding minimum, a release, a box), but it is fused with
   its stereo true-peak detector into one gain for two channels, one scalar deque per instance; the clipper needs four
   independent lanes per vector for any channel count. Sharing it needs a c/lib header both use, which means changing
   effects/limiter (proposed, not done here).
   Switching. Turning safety on while running starts the stage empty, keeps the output unchanged for L samples while the
   delay line fills, then crossfades from the undelayed output to the stage's over 10 ms (DAP_SMOOTH_SECONDS) along a
   smoothstep, 3u^2 - 2u^3, which leaves no corner at either end; turning it off fades back the same way and stops the
   stage. The bound holds once the fade is complete. A fresh instance, a reset and an oversampling change set the stage
   at once (with an empty delay line), so a fresh instance at the defaults outputs L samples of silence first. Why a
   crossfade rather than a jump: the two outputs are 1 ms apart, so a jump repeats or skips 1 ms of audio, a click.
   Measured aliasing, the plan's figure (plans/2026-12-06_17-57_sound-controls-speed.md: bin-exact 5000.2 / 999.8 Hz
   sines at 0.5, 48 kHz, 65,536-point Blackman-Harris after 16,384 frames, power outside 8 bins around each harmonic
   over the fundamental's), 2026-12-06, drive 18, hard knee: safety off 1x -15.0 / -41.1, 2x -49.3 / -72.5, 4x -70.5 /
   -91.3, 8x -80.8 / -108.5 dB; safety on (5c848f2, the clamp) 4x -22.7 / -44.8; safety on (this stage) 2x -49.3 /
   -72.4, 4x -70.4 / -91.3, 8x -80.0 / -84.4 dB; knee 0.5 at 4x -82.2 / -118.1 off, -81.4 / -91.8 on; the docs preset
   (drive 12, knee 0.3, 4x) -90.5 / -128.2 off, -82.7 / -99.3 on (5c848f2: -26.7 / -75.5). Where a figure on differs from
   off, the sine's onset needed a deeper reduction than its steady part and the hold ends inside the window: after 3 s
   of lead the docs preset measures -89.8 / -117.1 on and the 8x case -80.6 / -108.5.

   Output, mix and delta. out = o (dry + mix (wet - dry)) with delta off and o ((dry - (dry + mix (wet - dry)))) with it
   on, before the safety stage (or the clamp at 1x); wet is the clipped signal, dry the driven input taken through the
   same oversampling chain without the curve: the upsampled samples (shared), averaged as the ADAA averages them below
   the knee, (a + b) / 2, and decimated by a halfband chain of its own. Below the knee wet and dry are the same float
   operations, so mix changes nothing there and delta at drive 0 is silence, bit for bit; at 1x dry is the driven input
   itself. Why the dry path runs through the chain: the IIR halfbands delay by 3.1 to 4.9 samples with a phase that
   varies with frequency, so a plain dry would comb against the clipped signal; why the dry is driven: parallel clipping
   blends the clipped peaks with the unclipped ones at the same gain, so mix keeps the level of everything below the
   knee, and delta hears exactly what the curve takes away. The dry decimator starts from the wet one's state when mix
   or delta comes into use, equal below the knee, so it does not start from silence. Output scales the result before the
   safety stage, so with safety on the ceiling holds at any output gain.
   Smoothing (c/lib/smooth.h, 10 ms): drive, ceiling and output in dB and knee linearly along the two-stage glide
   (dap_smooth2), output's gain from the glided dB per sample while it glides; mix linearly and delta as a 0-to-1
   crossfade between the mixed and the delta signal along one-poles, so neither a change nor a toggle jumps. While
   drive, ceiling or knee glides, the curve (the drive gain, c, k, w and 1/w) is recomputed per frame from the glided
   values, and the 1x clamp and the safety stage take the glided ceiling; at a glide's end the values are the targets as
   set, so the curve is the one a jump would set, bit for bit. While none of them moves or is away from its default and
   the stage is off (safety off, or 1x), the module runs the loops it ran before these parameters, the plain path; the
   full loops add the dry chain, the blend and the stage only where they are used, and the curve's glide only while it
   moves. At the defaults, safety on at 4x, the full loops run with the stage alone (its cost is measured below).

   Why this design: oversampling alone still folds back every harmonic above the oversampled Nyquist, at full level for
   a hard clip; ADAA alone dulls the top octave at the base rate. Together at 4x, the default, the 5 kHz aliasing above
   falls by 55 dB (-70.4 dB with safety on, the default, -70.5 dB off, against -15.0 dB at 1x) with -0.47 dB at 20 kHz
   in the linear region. IIR halfbands cost a fraction of an equivalent FIR and add no integer latency; their price is
   phase: below the knee at 2x and above the output is the input through an allpass-like chain whose DC group delay is
   3.364 (2x), 4.481 (4x) and 4.944 (8x) samples (the halfbands' 3.114, 4.356, 4.881 of c/lib/halfband.h plus half an
   oversampled sample of ADAA).

   Second-order ADAA (Bilbao et al. 2017, the mean of f against the hat on three consecutive inputs), measured and
   dropped 2026-12-06. The plan's HYPOTHESIS was at least 10 dB less aliasing at 5 kHz at each factor. A float version
   (each piece's integral against the hat from Taylor coefficients at the piece's midpoint, so nothing cancels), drive
   18, hard knee: 2x -62.3 / -86.6, 4x -81.7 / -103.7, 8x -81.5 / -98.5 dB (5 kHz / 1 kHz), 13.0 and 11.2 dB less at
   5 kHz at 2x and 4x, 0.7 dB at 8x (the decimators' floor near -81 dB), and float rounding at 1 kHz (a double model
   gives -111.0 at 4x, -119.4 at 8x). But below the knee it filters by (1 + z^-1 + z^-2)/3 at the high rate: -5.9 dB at
   20 kHz at 2x and -1.29 dB at 4x (first order: -2.0, -0.47), and a 3-tap compensation leaves 9.7 and 9.6 dB of the
   gain. Cost (scripts/ab.mjs, stereo, drive 12, 10 rounds, Node 26.13.1 / Bun 1.4.3): 2x 7.90 -> 16.34 / 10.09 -> 17.05
   ns (x2.07 / x1.69), 4x 18.64 -> 34.10 / 18.69 -> 33.40 (x1.83 / x1.79). The next factor buys more for that price: 4x
   first order (18.6 ns, -70.5 dB, -0.47 dB at 20 kHz) against 2x second order (16.3 ns, -62.3 dB, -5.9 dB).

   Parameters: drive (dB, 0 to 24, default 0), ceiling (dBFS, -24 to 0, default 0), knee (0 to 1, default 0),
   oversampling (0 to 3: 1x, 2x, 4x, 8x, default 2 = 4x), safety (0 off, 1 on, default 1), output (dB, -24 to +24,
   default 0), mix (0 to 1, default 1), delta (0 off, 1 on, default 0). Enumerations round to the nearest integer and
   safety and delta switch at 0.5. Drive, ceiling, knee, output, mix and delta glide and safety crossfades as above.
   An oversampling change clears the halfbands, the ADAA memory and the safety stage (the filters of the old rate mean
   nothing at the new one), which a reset does too.
   Lanes. Channels run in the lanes of f32x4 vectors, four per vector. A group of one or two channels (mono, stereo,
   the last group of an odd count) packs instead: both paths of each halfband in one vector (dap_oversampler_up2 and
   down2 of c/lib/halfband.h) and two consecutive oversampled samples per ADAA, {previous, earlier} against {earlier,
   later}. Every lane computes the same operations as in the four-lane layout, so both give the same bits. Each
   oversampling factor has its own loop with the stage count a constant, so every allpass chain unrolls.
   VERIFIED (scripts/ab.mjs against the build before these changes, 2026-12-05, Apple M5 Max, load average 8 to 14, 10
   rounds of 1 s after 20 s of warm-up, median ns per sample, stereo, drive 12 dB, safety off (the default until
   2026-12-07), Node 26.13.1 / Bun 1.4.3, identical output): 2x 14.9 -> 7.8 / 16.9 -> 8.3 (x0.53 / x0.49), 4x 35.7 ->
   17.9 / 36.8 -> 18.5 (x0.50 / x0.50), 8x 63.6 -> 38.2 / 68.6 -> 42.7 (x0.60 / x0.62); mono at 4x 73.5 -> 33.3 in Node
   (x0.45). The unrolled loops alone gave x0.70 / x0.67 at 4x (12 rounds); one division per ADAA instead of four, x0.99
   / x1.01, was dropped.
   VERIFIED (scripts/ab.mjs against 5c848f2's build, 2026-12-06, 10 rounds of 1 s after 20 s of warm-up, median ns per
   sample, stereo, 4x, drive 12 dB, Node 26.13.1 / Bun 1.4.3, load average about 9; safety off where not named, the
   default until 2026-12-07): the defaults of then 16.98 -> 16.76 / 17.21 -> 16.90 with identical output; safety on
   17.01 -> 20.70 / 18.12 -> 23.04 (x1.22 / x1.27, against the clamp); mix 0.5 16.74 -> 18.91 / 18.16 -> 21.19 (x1.13 /
   x1.17); safety, mix 0.5 and output -3 dB 16.42 -> 24.12 / 18.69 -> 28.35 (x1.47 / x1.52); safety on at 2x 8.10 ->
   12.18 / 7.82 -> 13.38 (x1.50 / x1.71). The stage's box sum in float, re-summed exactly once per block of L + 1 ticks,
   ran x0.90 of a double sum (Node, 21.23 against 23.52 ns).
   VERIFIED (2026-12-06; safety off where not named, the default until 2026-12-07): with output 0 dB, mix 1 and delta
   off this build renders bit for bit what 5c848f2 renders (Object.is per sample, through both builds' render()): the
   defaults of then; drive 12; drive 24, knee 0.4, ceiling -6; drive 18 at 1x; drive 9, knee 1 at 2x; drive 18, ceiling
   -3 at 8x; safety on at 1x, drive 12; the three new parameters set to their defaults; each at 44.1, 48 and 96 kHz with
   1, 2, 3 and 6 channels of noise and sines with -0, a subnormal and a sample at +12 dBFS (96 renders). Safety on at 2x
   and above renders differently, by design.
   Clicks (plans/2026-12-06_22-30_clicks-everywhere.md). VERIFIED (2026-12-07, jumpScores of tests/click.ts through
   scripts/click-scores.ts, as in c/effects/adaa_saturate.h; jump / slow turn, below 3 is smooth): while drive, ceiling
   and knee applied from their event's sample they stepped the curve at the test sine's peak, drive 44.5 / 6.3, ceiling
   34.0 / 1.3, knee 41.9 / 5.0; output's one-pole, whose slope is largest on a jump's first sample, scored 13.0 / 1.1.
   With the glides and safety off (the default then): drive 1.00 / 1.00, ceiling 1.00 / 1.00, knee 1.04 / 1.03, output
   1.11 / 1.06; with safety on at 4x at most 1.58 for the four, and at 1x with safety on, at 2x with knee 0.5, at 8x
   with drive 24 and at mix 0.5 with output -6 dB at most 1.29 (tmp/wt-archive/c-sat/probe.ts, every case of the six).
   The ADAA keeps no state that a gliding curve invalidates: only the previous oversampled input, and each mean is of
   the frame's curve over the line from it. The safety stage follows a gliding ceiling through its required gain c / |z|
   per tick, so the limiter's gain moves along its box ramps (ceiling 1.11 to 1.58 with safety on). Why per frame and
   not per oversampled sample: the two-stage glide moves at most 0.74 of a change per 10 ms, 0.15% of it per frame at 48
   kHz.
   Why the gliding curve has loops of its own (dap_clipper_run_shaping, out of line, the stage count a variable): a
   first version glided a mutable copy of the module in every full loop, whose fields the output's float stores could
   alias, so the compiler reloaded them every frame: safety on ran x1.09 / x1.03 slower and mix 0.5 with output -3 dB
   x1.07 / x1.04 (Node / Bun, scripts/ab.mjs, 10 rounds); instances per stage count, unrolled, added 43 KB to the module
   (88,102 -> 131,056 bytes); two instances with the stage count a variable add 12,886 bytes (100,988) and run only
   while drive, ceiling or knee moves.
   VERIFIED (2026-12-07; safety off where not named, the default then): with no event this build renders bit for bit
   what 3d87fea renders (tmp/wt-archive/c-sat/bits.ts: Object.is per sample through both builds' render()): the defaults
   of then; drive 12; drive 24, knee 0.4, ceiling -6; drive 18 at 1x; drive 9, knee 1 at 2x; drive 18, ceiling -3 at 8x;
   safety on at 1x and at 4x with drive 12; mix 0.5, output -3, drive 12; delta with drive 6; safety, mix 0.5, output
   -3, drive 12, knee 0.3, ceiling -2; each at 44.1, 48 and 96 kHz with 1, 2, 3 and 6 channels of noise and sines with
   -0, a subnormal and a sample at +12 dBFS (132 renders).
   VERIFIED (scripts/ab.mjs against 3d87fea's build, 2026-12-07, 20 rounds of 1 s after 20 s of warm-up, median ns per
   sample, stereo, Node 26.13.1 / Bun 1.4.3, load average about 13; safety off where not named, the default then): the
   defaults of then (4x) 20.48 -> 20.88 / 20.58 -> 21.15 (x1.02 / x1.03); drive 12 with safety on 25.66 -> 26.00 / 28.76
   -> 28.13 (x1.01 / x0.98); drive 12, mix 0.5, output -3 dB 22.43 -> 22.88 / 22.18 -> 23.05 (x1.02 / x1.04); drive 12
   at 2x 8.70 -> 8.95 / 8.51 -> 8.74 (x1.03 / x1.03); drive 12 at 1x (40 rounds of 2 s) 1.06 -> 1.15 / 1.14 -> 1.19 and
   1.13 -> 1.17 (x1.09 / x1.04 and x1.04: 0.05 to 0.09 ns per sample); identical output. With an event every 4,800
   samples toggling drive between 0 and 12 dB, so that it glides most of the time, 19.39 -> 29.97 / 19.73 -> 28.05: two
   exp in double per frame and loops that do not unroll.
   Safety on by default (2026-12-07). VERIFIED (scripts/ab.mjs against 7981963's build, 16 rounds after 20 s of
   warm-up, median ns per sample, stereo, Node 26.13.1 / Bun 1.4.3, load average about 4): the defaults, now safety on
   at 4x, 15.83 -> 20.13 / 15.87 -> 20.65 (x1.27 / x1.30, rounds of 4 s; rounds of 1 s: 15.67 -> 20.37 and 15.71 ->
   20.70 / 16.85 -> 23.03 and 15.78 -> 20.75, x1.30 to x1.37), because the full loops with the stage replace the plain
   path, as safety on cost before (x1.22 / x1.27 against the clamp, 2026-12-06). With safety 0 the plain path still
   runs: 15.82 -> 15.87 / 15.95 -> 15.93 (x1.00 / x1.00, 4 s; 1 s: x0.99 to x1.01, one Bun run x1.22), identical
   output; the two builds differ only in dap_clipper_init's stores (wasm-dis), so that run was noise. The new defaults
   render bit for bit what 7981963 renders with safety 1, and safety 0 what it renders at its defaults (Object.is per
   sample: the defaults, drive 12, 2x with knee 0.4; 44.1, 48 and 96 kHz; 1, 2, 3 and 6 channels of noise and +12 dBFS
   sines; 96 pairs).
   VERIFIED: per tests/effects/nonfinite.test.ts, one NaN and one infinite input sample leave the output finite again
   from the next process block on, at the clean render's level (fix of the 2026-12-05 review); tests/effects/
   clipper.test.ts checks the same with the safety stage, mix and delta (the stage's delay line takes such a sample as
   0).
   VERIFIED: tests/effects/clipper.test.ts checks that no output sample exceeds the ceiling at 1x and with safety on at
   every oversampling (hot 5 kHz and 110 Hz sines and noise, knees 0, 0.4 and 1, ceilings 0, -6 and -24 dBFS, +24 dB
   drive), also with output +6 dB; that with safety off the 2x, 4x and 8x outputs of a 0.5 sine at +18 dB drive into a
   hard clip at 0 dBFS (48 kHz) peak above the ceiling, by at most 2.6 dB at 5 kHz and 0.1 dB at 110 Hz; that
   oversampling 0 with drive 0 dB passes a signal below the knee bit for bit, -0 included; that the module equals a
   double-precision model of this header (the curve from its antiderivative, HIIR's halfbands, the dry path, mix, delta,
   output, the clamp and the safety stage) within 2e-5 at every oversampling, safety on and off; that the aliasing of a
   5 kHz sine at +18 dB drive (knee 0 and 0.5, 44.1 and 48 kHz) is at least 30 dB below the 1x clipper's at 2x, 4x and
   8x with safety off and at least 5 dB below with it on; that the plan's figure with safety on stays within 6 dB of
   safety off at 5 kHz and below -70 dB at 1 kHz (drive 18 at 2x, 4x, 8x, knee 0.5, and the docs preset after 3 s);
   that with safety on below the ceiling the output is the safety-off output delayed by `clipperLatency` (44, 48, 96
   samples at 44.1, 48, 96 kHz), bit for bit; that a fresh clipper without parameters has safety on: below the ceiling
   its output is the safety-off output delayed by `clipperLatency(sr)`, bit for bit, and +12 dBFS 5 kHz sine and noise
   stay at or below 0 dBFS, which they exceed with safety off; that switching safety on and off mid-signal leaves the
   output unchanged while the stage fills, holds the ceiling after the fade, returns to the plain output bit for bit
   after fading out, and keeps the largest second difference of a 220 Hz sine within 1.5 times the steady one across
   both crossfades; that output and mix (to 25% and 75% of their ranges), safety and delta score clicks below 3
   (tests/click.ts); that drive, ceiling, knee and output jumps and slow turns score below 3 with safety on and off at
   1x, 2x, 4x and 8x (jumpScores; this test fails against 3d87fea's build);
   that, with safety off (both act before the stage), delta at drive 0 is exact silence and otherwise the mix-0 render
   minus the mix-1 render; that mix 0 keeps the driven level (within 0.01 dB), mix 0.5 is the mean of mix 0 and 1, and
   below the knee mix changes no bit; that output +6 dB scales by 10^(6/20); that below the knee the oversampled path's
   gain is cos(pi f / (F fs)) within 1e-4 dB to 0.45 fs and its DC group delay the one stated; and that six channels (a
   four-lane group and a packed pair) equal their mono renders bit for bit at every oversampling, safety on and off, so
   the two layouts compute the same bits. Flipping the sign of the lower cubic piece of the ADAA mean fails the model
   and aliasing tests (mutation check, 2026-12-05); reading the stage's delay line one sample early fails the model and
   latency tests (2026-12-06); dap_clipper_init with safety 0 fails the fresh-clipper test and tests/runtime.test.ts'
   defaults test (2026-12-07). */
#ifndef DAP_CLIPPER_H
#define DAP_CLIPPER_H

#include "../lib/halfband.h"
#include "../lib/smooth.h"

enum {
  DAP_CLIPPER_DRIVE,
  DAP_CLIPPER_CEILING,
  DAP_CLIPPER_KNEE,
  DAP_CLIPPER_OVERSAMPLING,
  DAP_CLIPPER_SAFETY,
  DAP_CLIPPER_OUTPUT,
  DAP_CLIPPER_MIX,
  DAP_CLIPPER_DELTA,
  DAP_CLIPPER_PARAMS
};

#define DAP_CLIPPER_LOOKAHEAD 0.001 /* s: the safety stage's lookahead, hold and attack, and its latency */
#define DAP_CLIPPER_HOLD 0.5        /* s: the safety gain holds its deepest reduction this long before it releases */
#define DAP_CLIPPER_RELEASE 0.5     /* s: the time constant of the safety gain's return toward 1 */


/* The safety stage of four lanes: the delay line of its input, the required gains of the current block of `hold` ticks
   and the suffix minima of the previous one (the sliding minimum of M. van Herk, "A fast algorithm for local minimum
   and maximum filters on rectangular and octagonal kernels", Pattern Recognition Letters 13(7), 1992, and J. Gil and
   M. Werman, IEEE PAMI 15(5), 1993: three operations per tick whatever the window), and the box of the attack average
   with its running sum. */
typedef struct {
  dap_v4 *ring, *rq, *suf, *box;
  dap_v4 pre, dist;
  dap_v4i active; /* gains below 1 in the box, per lane */
  dap_v4i timer;  /* hold samples left, per lane */
  dap_v4 sum;     /* of the box */
  uint32_t w, pos; /* pos: the tick within the hold block, which is also the box's oldest entry */
} dap_clipper_safe;

/* Per four channels: the oversampler, the last oversampled input (ADAA), the dry path's decimator (mix and delta) and
   the safety stage. */
typedef struct {
  dap_oversampler os;
  dap_v4 prev;
  dap_oversampler dry;
  dap_clipper_safe safe;
} dap_clipper_group;

typedef struct {
  float drive_db, ceiling_db, knee, output_db, mix;
  float gain, c, k, w, iw; /* drive gain, ceiling, knee start, knee width 3 (c - k), 1/w (0 when w = 0) */
  float out_gain;          /* the output target's linear gain */
  float rel, step, u;      /* safety: release per sample, crossfade step, crossfade position */
  int32_t hold_n;          /* the hold in samples */
  float inv_hold;
  dap_smooth mix_s, delta_s;
  dap_smooth2 out_s, drive_s, ceil_s, knee_s; /* output, drive and ceiling in dB, knee linearly */
  uint32_t stages, groups, safety, delta;
  uint32_t latency, hold, dmask, arm, running, fresh, dry_on;
  dap_clipper_group *group;
} dap_clipper;

/* Lookahead in samples at `sample_rate`: round(DAP_CLIPPER_LOOKAHEAD fs), at least 1. */
DAP_INLINE uint32_t dap_clipper_latency(float sample_rate) {
  uint32_t l = (uint32_t)floor((double)sample_rate * DAP_CLIPPER_LOOKAHEAD + 0.5);
  return l > 1u ? l : 1u;
}

/* Bytes of the four v4 arrays of one group's safety stage. */
DAP_INLINE size_t dap_clipper_safe_bytes(uint32_t latency) {
  return (size_t)(dap_pow2(latency + 1u) + 3u * (latency + 1u) + 1u) * sizeof(dap_v4);
}

DAP_INLINE size_t dap_clipper_bytes(uint32_t channels, float sample_rate) {
  return (size_t)((channels + 3u) / 4u) * (sizeof(dap_clipper_group) + dap_clipper_safe_bytes(dap_clipper_latency(sample_rate)));
}

DAP_INLINE float dap_clipper_db(float db) { return (float)exp((double)db * (2.302585092994045684 / 20.0)); }

DAP_INLINE void dap_clipper_curve_update(dap_clipper *s) {
  s->gain = dap_clipper_db(s->drive_db);
  s->c = dap_clipper_db(s->ceiling_db);
  s->k = (1.0f - s->knee) * s->c;
  s->w = 3.0f * (s->c - s->k);
  s->iw = s->w > 0.0f ? 1.0f / s->w : 0.0f;
}

/* The safety stage empty: silence in the delay line, every gain 1. */
DAP_INLINE void dap_clipper_safe_reset(dap_clipper *s, dap_clipper_safe *q) {
  const dap_v4 zero = { 0.0f, 0.0f, 0.0f, 0.0f }, one = { 1.0f, 1.0f, 1.0f, 1.0f };
  for (uint32_t i = 0; i <= s->dmask; i++) q->ring[i] = zero;
  for (uint32_t i = 0; i < s->hold; i++) q->rq[i] = q->box[i] = one;
  for (uint32_t i = 0; i <= s->hold; i++) q->suf[i] = one;
  q->pre = one;
  q->dist = zero;
  q->active = q->timer = (dap_v4i){ 0, 0, 0, 0 };
  q->sum = (dap_v4){ (float)s->hold, (float)s->hold, (float)s->hold, (float)s->hold };
  q->w = q->pos = 0;
}

/* The safety crossfade at once (a fresh instance, a reset, an oversampling change): on at 2x and above when `safety`
   is, with the delay line empty. */
DAP_INLINE void dap_clipper_safety_now(dap_clipper *s) {
  s->running = s->safety && s->stages > 0;
  s->u = s->running ? 1.0f : 0.0f;
  s->arm = 0;
  for (uint32_t g = 0; g < s->groups; g++) dap_clipper_safe_reset(s, &s->group[g].safe);
}

DAP_INLINE void dap_clipper_reset(dap_clipper *s) {
  for (uint32_t g = 0; g < s->groups; g++) {
    dap_oversampler_reset(&s->group[g].os);
    dap_oversampler_reset(&s->group[g].dry);
    s->group[g].prev = (dap_v4){ 0.0f, 0.0f, 0.0f, 0.0f };
  }
  dap_smooth_reset(&s->mix_s);
  dap_smooth2_reset(&s->out_s);
  dap_smooth_reset(&s->delta_s);
  dap_smooth2_reset(&s->drive_s);
  dap_smooth2_reset(&s->ceil_s);
  dap_smooth2_reset(&s->knee_s);
  s->fresh = 1;
  s->dry_on = 0;
  dap_clipper_safety_now(s);
}

DAP_INLINE void dap_clipper_set(dap_clipper *s, uint32_t param, float value) {
  switch (param) {
    /* The curve's fields hold the targets (what the plain path runs); the full path glides toward them. */
    case DAP_CLIPPER_DRIVE: dap_smooth2_set(&s->drive_s, s->drive_db = dap_clamp(value, 0.0f, 24.0f)); break;
    case DAP_CLIPPER_CEILING: dap_smooth2_set(&s->ceil_s, s->ceiling_db = dap_clamp(value, -24.0f, 0.0f)); break;
    case DAP_CLIPPER_KNEE: dap_smooth2_set(&s->knee_s, s->knee = dap_clamp(value, 0.0f, 1.0f)); break;
    case DAP_CLIPPER_OVERSAMPLING: {
      uint32_t stages = (uint32_t)dap_clamp(value + 0.5f, 0.0f, 3.0f);
      if (stages != s->stages) {
        s->stages = stages;
        for (uint32_t g = 0; g < s->groups; g++) s->group[g].os.stages = s->group[g].dry.stages = stages;
        dap_clipper_reset(s);
      }
      return;
    }
    case DAP_CLIPPER_SAFETY: {
      uint32_t on = dap_clamp(value, 0.0f, 1.0f) >= 0.5f;
      if (on == s->safety) return;
      s->safety = on;
      if (s->stages == 0) return; /* 1x clamps, without a stage to fade */
      if (s->fresh) dap_clipper_safety_now(s);
      else if (on && !s->running) { /* the stage starts empty and fades in once its delay line holds the signal */
        for (uint32_t g = 0; g < s->groups; g++) dap_clipper_safe_reset(s, &s->group[g].safe);
        s->running = 1;
        s->arm = s->latency;
        s->u = 0.0f;
      }
      return; /* otherwise the crossfade turns around where it is */
    }
    case DAP_CLIPPER_OUTPUT:
      s->output_db = dap_clamp(value, -24.0f, 24.0f);
      s->out_gain = dap_clipper_db(s->output_db); /* 0 dB: exactly 1 */
      dap_smooth2_set(&s->out_s, s->output_db);
      return;
    case DAP_CLIPPER_MIX:
      s->mix = dap_clamp(value, 0.0f, 1.0f);
      dap_smooth_set(&s->mix_s, s->mix);
      return;
    case DAP_CLIPPER_DELTA:
      s->delta = dap_clamp(value, 0.0f, 1.0f) >= 0.5f;
      dap_smooth_set(&s->delta_s, (float)s->delta);
      return;
    default: return;
  }
  dap_clipper_curve_update(s);
}

/* memory: dap_clipper_bytes(channels, sample_rate) bytes, 16-byte aligned. */
DAP_INLINE void dap_clipper_init(dap_clipper *s, float sample_rate, uint32_t channels, void *memory) {
  s->groups = (channels + 3u) / 4u;
  s->group = (dap_clipper_group *)memory;
  s->latency = dap_clipper_latency(sample_rate);
  s->hold = s->latency + 1u;
  s->dmask = dap_pow2(s->latency + 1u) - 1u;
  s->inv_hold = 1.0f / (float)s->hold;
  s->rel = (float)exp(-1.0 / (DAP_CLIPPER_RELEASE * (double)sample_rate));
  s->hold_n = (int32_t)floor(DAP_CLIPPER_HOLD * (double)sample_rate + 0.5);
  uint32_t fade = (uint32_t)floor((double)DAP_SMOOTH_SECONDS * (double)sample_rate + 0.5);
  s->step = 1.0f / (float)(fade > 1u ? fade : 1u);
  dap_v4 *p = (dap_v4 *)(s->group + s->groups);
  s->stages = 2;
  for (uint32_t g = 0; g < s->groups; g++) {
    dap_clipper_group *grp = &s->group[g];
    dap_oversampler_init(&grp->os, s->stages);
    dap_oversampler_init(&grp->dry, s->stages);
    grp->safe.ring = p, p += s->dmask + 1u;
    grp->safe.rq = p, p += s->hold;
    grp->safe.suf = p, p += s->hold + 1u;
    grp->safe.box = p, p += s->hold;
  }
  float a = dap_smooth_coefficient(DAP_SMOOTH_SECONDS, sample_rate);
  float a2 = dap_smooth_coefficient2(DAP_SMOOTH_SECONDS, sample_rate);
  dap_smooth_init(&s->mix_s, 1.0f, a, 1e-6f);
  dap_smooth2_init(&s->out_s, 0.0f, a2, 1e-4f);
  dap_smooth_init(&s->delta_s, 0.0f, a, 1e-6f);
  dap_smooth2_init(&s->drive_s, 0.0f, a2, 1e-4f);
  dap_smooth2_init(&s->ceil_s, 0.0f, a2, 1e-4f);
  dap_smooth2_init(&s->knee_s, 0.0f, a2, 1e-6f);
  s->drive_db = 0.0f;
  s->ceiling_db = 0.0f;
  s->knee = 0.0f;
  s->safety = 1; /* on by default: dap_clipper_reset below starts the stage at once, its delay line empty */
  s->output_db = 0.0f;
  s->out_gain = 1.0f;
  s->mix = 1.0f;
  s->delta = 0;
  dap_clipper_curve_update(s);
  dap_clipper_reset(s);
}

/* Lane-wise helpers on clang's generic vectors (compare gives all-ones lanes). */
DAP_INLINE dap_v4 dap_clipper_select(dap_v4i mask, dap_v4 yes, dap_v4 no) {
  return (dap_v4)(((dap_v4i)yes & mask) | ((dap_v4i)no & ~mask));
}
DAP_INLINE dap_v4 dap_clipper_min(dap_v4 a, dap_v4 b) { return dap_clipper_select(a < b, a, b); }
DAP_INLINE dap_v4 dap_clipper_max(dap_v4 a, dap_v4 b) { return dap_clipper_select(a > b, a, b); }
/* The ADAA state of the last input: a NaN or infinite one would make every later output NaN, so it becomes 0. */
DAP_INLINE dap_v4 dap_clipper_finite(dap_v4 v) {
  return (dap_v4)((dap_v4i)v & ((v <= 3.40282347e38f) & (v >= -3.40282347e38f)));
}

DAP_INLINE dap_v4 dap_clipper_clamp(dap_v4 x, float lo, float hi) {
  return dap_clipper_min(dap_clipper_max(x, (dap_v4){ lo, lo, lo, lo }), (dap_v4){ hi, hi, hi, hi });
}

/* f(x): |x| through the line, the cubic and the ceiling, with x's sign put back (so -0 stays -0). */
DAP_INLINE dap_v4 dap_clipper_curve(const dap_clipper *s, dap_v4 x) {
  dap_v4i sign = (dap_v4i)x & (int32_t)0x80000000;
  dap_v4 ax = (dap_v4)((dap_v4i)x & 0x7fffffff);
  dap_v4 t = dap_clipper_clamp(ax - s->k, 0.0f, s->w), r = t * s->iw;
  dap_v4 m = dap_clipper_min(ax, (dap_v4){ s->k, s->k, s->k, s->k }) + t * (1.0f - r + r * r * (1.0f / 3.0f));
  return (dap_v4)((dap_v4i)m | sign);
}

/* Mean of the cubic piece over t in [u, v] (both in [0, w]), without its offset k. */
DAP_INLINE dap_v4 dap_clipper_cubic_mean(const dap_clipper *s, dap_v4 u, dap_v4 v) {
  dap_v4 sum = u + v;
  return 0.5f * sum - (u * u + u * v + v * v) * (s->iw * (1.0f / 3.0f)) +
         sum * (u * u + v * v) * (s->iw * s->iw * (1.0f / 12.0f));
}

/* First-order ADAA: the mean of f over [a, b], segment by segment; f(b) where b = a. */
DAP_INLINE dap_v4 dap_clipper_adaa(const dap_clipper *s, dap_v4 a, dap_v4 b) {
  float k = s->k, e = s->k + s->w;
  dap_v4 d = b - a;
  /* the line, [-k, k] */
  dap_v4 al = dap_clipper_clamp(a, -k, k), bl = dap_clipper_clamp(b, -k, k);
  dap_v4 y = (bl - al) / d * (0.5f * (al + bl));
  /* the cubic above, t = x - k in [0, w], and below, t = -x - k */
  dap_v4 up = dap_clipper_clamp(a, k, e) - k, vp = dap_clipper_clamp(b, k, e) - k;
  y += (vp - up) / d * (k + dap_clipper_cubic_mean(s, up, vp));
  dap_v4 un = -dap_clipper_clamp(a, -e, -k) - k, vn = -dap_clipper_clamp(b, -e, -k) - k;
  y += (vn - un) / d * (k + dap_clipper_cubic_mean(s, un, vn)); /* f = -p(t), dx = -dt */
  /* the ceilings, beyond +-e */
  dap_v4 ev = { e, e, e, e }, nev = { -e, -e, -e, -e };
  dap_v4 high = dap_clipper_max(b, ev) - dap_clipper_max(a, ev);
  dap_v4 low = dap_clipper_min(b, nev) - dap_clipper_min(a, nev);
  y += (high - low) / d * s->c;
  return dap_clipper_select(d == 0.0f, dap_clipper_curve(s, b), y);
}

/* One group's frames at a constant `stages`, so the halfband chains unroll. */
DAP_INLINE void dap_clipper_run(const dap_clipper *curve, dap_clipper_group *g, const float *const *in,
                                float *const *out, uint32_t c0, uint32_t lanes, uint32_t frames, float c,
                                uint32_t stages) {
  const uint32_t factor = 1u << stages;
  dap_v4 prev = g->prev;
  for (uint32_t i = 0; i < frames; i++) {
    dap_v4 x = { 0.0f, 0.0f, 0.0f, 0.0f };
    for (uint32_t l = 0; l < lanes; l++) x[l] = in[c0 + l][i];
    x *= curve->gain;
    dap_v4 y;
    if (factor == 1) {
      y = dap_clipper_curve(curve, x);
    } else {
      dap_v4 buf[1u << DAP_OVERSAMPLER_MAX_STAGES];
      dap_oversampler_up_n(&g->os, x, buf, stages);
      for (uint32_t j = 0; j < factor; j++) {
        dap_v4 b = buf[j];
        buf[j] = dap_clipper_adaa(curve, prev, b);
        prev = b;
      }
      y = dap_oversampler_down_n(&g->os, buf, stages);
    }
    if (c < 3.0e38f) y = dap_clipper_clamp(y, -c, c); /* no clamp with safety off: it would turn NaN into -c */
    for (uint32_t l = 0; l < lanes; l++) out[c0 + l][i] = y[l];
  }
  g->prev = dap_clipper_finite(prev);
}

/* dap_clipper_run for one or two channels at stages 1 to 3: both paths of every halfband in one vector, and the ADAA
   on two oversampled samples at once, {previous, earlier} against {earlier, later}. Bit for bit the same output. */
DAP_INLINE void dap_clipper_run2(const dap_clipper *curve, dap_clipper_group *g, const float *const *in,
                                 float *const *out, uint32_t c0, uint32_t lanes, uint32_t frames, float c,
                                 uint32_t stages) {
  const uint32_t count = 1u << (stages - 1);
  dap_v4 prev = __builtin_shufflevector(g->prev, g->prev, 0, 1, 0, 1); /* the last sample in lanes 2-3 */
  for (uint32_t i = 0; i < frames; i++) {
    dap_v4 x = { 0.0f, 0.0f, 0.0f, 0.0f };
    for (uint32_t l = 0; l < lanes; l++) x[l] = in[c0 + l][i];
    x *= curve->gain;
    dap_v4 pairs[1u << (DAP_OVERSAMPLER_MAX_STAGES - 1)];
    dap_oversampler_up2(&g->os, x, pairs, stages);
    for (uint32_t j = 0; j < count; j++) {
      dap_v4 b = pairs[j];
      pairs[j] = dap_clipper_adaa(curve, __builtin_shufflevector(prev, b, 2, 3, 4, 5), b);
      prev = b;
    }
    dap_v4 y = dap_oversampler_down2(&g->os, pairs, stages);
    if (c < 3.0e38f) y = dap_clipper_clamp(y, -c, c);
    for (uint32_t l = 0; l < lanes; l++) out[c0 + l][i] = y[l];
  }
  g->prev = dap_clipper_finite(__builtin_shufflevector(prev, prev, 2, 3, 2, 3));
}

/* One tick of the safety stage on four lanes: the required gain r = c / |z| where |z| > c (else 1) enters the sliding
   minimum over `hold` ticks, the minimum returns toward 1 by the release (never above the minimum), the box averages
   the last `hold` released gains, and the output is that gain times the input `latency` ticks ago. A lane whose box
   holds only 1s returns 1 exactly, and its sum restarts at `hold`, so rounding cannot accumulate. */
DAP_INLINE dap_v4 dap_clipper_safe_tick(const dap_clipper *s, dap_clipper_safe *q, dap_v4 z) {
  const dap_v4 one = { 1.0f, 1.0f, 1.0f, 1.0f }, zero = { 0.0f, 0.0f, 0.0f, 0.0f };
  z = dap_clipper_finite(z); /* a NaN or infinity would stay in the delay line past its block */
  dap_v4 a = (dap_v4)((dap_v4i)z & 0x7fffffff), c = { s->c, s->c, s->c, s->c };
  dap_v4 r = dap_clipper_select(a > c, c / a, one);
  uint32_t pos = q->pos;
  q->rq[pos] = r;
  dap_v4 pre = dap_clipper_min(q->pre, r), m = dap_clipper_min(pre, q->suf[pos + 1u]);
  /* The reduction 1 - gain: a deeper one (or an equal one) takes over and restarts the hold; then it holds, then it
     releases, on 1 - gain, which cannot stall near 1. */
  dap_v4 need = one - m, dist = q->dist;
  dap_v4i deeper = need >= dist, waiting = q->timer > 0;
  const dap_v4i hold = { s->hold_n, s->hold_n, s->hold_n, s->hold_n };
  q->timer = (hold & deeper) | ((q->timer + waiting) & ~deeper); /* waiting is -1 where the timer runs */
  dist = dap_clipper_select(deeper, need, dap_clipper_select(waiting, dist, dist * s->rel));
  dist = dap_clipper_select(dist < 1e-6f, zero, dist);
  q->dist = dist;
  dap_v4 held = one - dist, old = q->box[pos]; /* the box and the hold block share the position */
  q->box[pos] = held;
  q->active += (dap_v4i)(old < one) - (dap_v4i)(held < one); /* true is -1 */
  dap_v4i idle = q->active == 0;
  const dap_v4 full = { (float)s->hold, (float)s->hold, (float)s->hold, (float)s->hold };
  dap_v4 sum = dap_clipper_select(idle, full, q->sum + (held - old));
  dap_v4 gain = dap_clipper_select(idle, one, sum * s->inv_hold);
  if (++pos == s->hold) { /* the block is complete: its suffix minima serve the next one, and the box is re-summed */
    dap_v4 v = one, t = zero;
    for (uint32_t i = s->hold; i-- > 0;) q->suf[i] = v = dap_clipper_min(q->rq[i], v);
    for (uint32_t i = 0; i < s->hold; i++) t += q->box[i];
    sum = dap_clipper_select(idle, full, t);
    pos = 0;
    pre = one;
  }
  q->sum = sum;
  q->pos = pos;
  q->pre = pre;
  uint32_t w = q->w = (q->w + 1u) & s->dmask;
  q->ring[w] = z;
  return gain * q->ring[(w - s->latency) & s->dmask];
}

/* What the full loops carry per call: copies of the shared smoothers and crossfade, advanced once per frame by every
   group alike, and which stages run. */
typedef struct {
  dap_smooth mix, delta;
  dap_smooth2 out, drive, ceil, knee;
  float u;
  uint32_t arm, mixing, deltaing, gaining, shaping, dry, running;
} dap_clipper_ctl;

/* One frame of the drive, ceiling and knee glides into the curve (`curve`: the full path's copy of the module). At a
   glide's end the values are the targets as set, so the fields equal those dap_clipper_set computed, bit for bit. */
DAP_INLINE void dap_clipper_shape(dap_clipper *curve, dap_clipper_ctl *k) {
  curve->drive_db = dap_smooth2_next(&k->drive);
  curve->ceiling_db = dap_smooth2_next(&k->ceil);
  curve->knee = dap_smooth2_next(&k->knee);
  dap_clipper_curve_update(curve);
}

/* After the curve: the blend with the dry path, the delta, the output gain and the safety stage (2x and above) or the
   clamp (1x). */
DAP_INLINE dap_v4 dap_clipper_post(const dap_clipper *s, dap_clipper_group *g, dap_clipper_ctl *k, dap_v4 wet,
                                   dap_v4 dry, uint32_t stages) {
  dap_v4 z = wet;
  if (k->mixing) z = dry + dap_smooth_next(&k->mix) * (wet - dry);
  if (k->deltaing) z += dap_smooth_next(&k->delta) * ((dry - z) - z);
  if (k->gaining) {
    float db = dap_smooth2_next(&k->out);
    z *= db == s->output_db ? s->out_gain : dap_clipper_db(db);
  }
  if (stages == 0) return s->safety ? dap_clipper_clamp(z, -s->c, s->c) : z;
  if (!k->running) return z;
  dap_v4 lim = dap_clipper_safe_tick(s, &g->safe, z);
  if (s->safety) {
    if (k->arm) k->arm--;
    else k->u = fminf(1.0f, k->u + s->step);
  } else {
    k->u = fmaxf(0.0f, k->u - s->step);
  }
  float u = k->u;
  if (u == 1.0f) return dap_clipper_clamp(lim, -s->c, s->c); /* rounding of r = c / |z| */
  if (u == 0.0f) return z;
  return z + (u * u * (3.0f - 2.0f * u)) * (lim - z); /* smoothstep: no corner at either end */
}

/* dap_clipper_run with the dry path (the oversampled input averaged as the ADAA averages it below the knee, through its
   own decimator), the curve's glides and dap_clipper_post. `base`: the module's const copy for this call. With
   `shaping` (a constant in each instance) the curve glides in a local copy; without, the loop reads the const copy, so
   that the compiler keeps its fields in registers across the output's float stores. */
DAP_INLINE void dap_clipper_run_full(const dap_clipper *base, dap_clipper_group *g, const float *const *in,
                                     float *const *out, uint32_t c0, uint32_t lanes, uint32_t frames, uint32_t stages,
                                     dap_clipper_ctl *k, const int shaping) {
  const uint32_t factor = 1u << stages;
  dap_clipper glided;
  if (shaping) glided = *base;
  const dap_clipper *curve = shaping ? &glided : base;
  dap_v4 prev = g->prev;
  for (uint32_t i = 0; i < frames; i++) {
    if (shaping) dap_clipper_shape(&glided, k);
    dap_v4 x = { 0.0f, 0.0f, 0.0f, 0.0f };
    for (uint32_t l = 0; l < lanes; l++) x[l] = in[c0 + l][i];
    x *= curve->gain;
    dap_v4 wet, dry = x;
    if (factor == 1) {
      wet = dap_clipper_curve(curve, x);
    } else {
      dap_v4 buf[1u << DAP_OVERSAMPLER_MAX_STAGES], dbuf[1u << DAP_OVERSAMPLER_MAX_STAGES];
      dap_oversampler_up_n(&g->os, x, buf, stages);
      for (uint32_t j = 0; j < factor; j++) {
        dap_v4 b = buf[j];
        if (k->dry) dbuf[j] = 0.5f * (prev + b);
        buf[j] = dap_clipper_adaa(curve, prev, b);
        prev = b;
      }
      wet = dap_oversampler_down_n(&g->os, buf, stages);
      if (k->dry) dry = dap_oversampler_down_n(&g->dry, dbuf, stages);
    }
    dap_v4 y = dap_clipper_post(curve, g, k, wet, dry, stages);
    for (uint32_t l = 0; l < lanes; l++) out[c0 + l][i] = y[l];
  }
  g->prev = dap_clipper_finite(prev);
}

/* dap_clipper_run2 with the dry path, the curve's glides and dap_clipper_post (lanes 2-3 repeat lanes 0-1 through the
   safety stage); `base` and `shaping` as in dap_clipper_run_full. */
DAP_INLINE void dap_clipper_run2_full(const dap_clipper *base, dap_clipper_group *g, const float *const *in,
                                      float *const *out, uint32_t c0, uint32_t lanes, uint32_t frames,
                                      uint32_t stages, dap_clipper_ctl *k, const int shaping) {
  const uint32_t count = 1u << (stages - 1);
  dap_clipper glided;
  if (shaping) glided = *base;
  const dap_clipper *curve = shaping ? &glided : base;
  dap_v4 prev = __builtin_shufflevector(g->prev, g->prev, 0, 1, 0, 1);
  for (uint32_t i = 0; i < frames; i++) {
    if (shaping) dap_clipper_shape(&glided, k);
    dap_v4 x = { 0.0f, 0.0f, 0.0f, 0.0f };
    for (uint32_t l = 0; l < lanes; l++) x[l] = in[c0 + l][i];
    x *= curve->gain;
    dap_v4 pairs[1u << (DAP_OVERSAMPLER_MAX_STAGES - 1)], dpairs[1u << (DAP_OVERSAMPLER_MAX_STAGES - 1)];
    dap_oversampler_up2(&g->os, x, pairs, stages);
    for (uint32_t j = 0; j < count; j++) {
      dap_v4 b = pairs[j], a = __builtin_shufflevector(prev, b, 2, 3, 4, 5);
      if (k->dry) dpairs[j] = 0.5f * (a + b);
      pairs[j] = dap_clipper_adaa(curve, a, b);
      prev = b;
    }
    dap_v4 wet = dap_oversampler_down2(&g->os, pairs, stages);
    dap_v4 dry = k->dry ? dap_oversampler_down2(&g->dry, dpairs, stages) : wet;
    dap_v4 y = dap_clipper_post(curve, g, k, wet, dry, stages);
    for (uint32_t l = 0; l < lanes; l++) out[c0 + l][i] = y[l];
  }
  g->prev = dap_clipper_finite(__builtin_shufflevector(prev, prev, 2, 3, 2, 3));
}

/* The full path's loops while drive, ceiling or knee glides, out of line and with the stage count a variable: a glide
   is rare and short, so two instances serve every oversampling, at the price of loops that do not unroll. */
static inline __attribute__((noinline)) void dap_clipper_run_shaping(const dap_clipper *curve, dap_clipper_group *g,
                                                                      const float *const *in, float *const *out,
                                                                      uint32_t c0, uint32_t lanes, uint32_t frames,
                                                                      uint32_t stages, dap_clipper_ctl *k) {
  if (lanes <= 2 && stages > 0) dap_clipper_run2_full(curve, g, in, out, c0, lanes, frames, stages, k, 1);
  else dap_clipper_run_full(curve, g, in, out, c0, lanes, frames, stages, k, 1);
}

/* The full path for every group: each starts from the same smoothers and crossfade and advances them alike. */
DAP_INLINE void dap_clipper_process_full(dap_clipper *s, const float *const *in, float *const *out, uint32_t channels,
                                         uint32_t frames) {
  dap_clipper_ctl k0 = { .mix = s->mix_s, .delta = s->delta_s, .out = s->out_s, .drive = s->drive_s, .ceil = s->ceil_s,
                         .knee = s->knee_s, .u = s->u, .arm = s->arm, .running = s->running };
  k0.mixing = s->mix_s.value != 1.0f || s->mix_s.target != 1.0f;
  k0.deltaing = s->delta_s.value != 0.0f || s->delta_s.target != 0.0f;
  k0.gaining = dap_smooth2_moving(&s->out_s) || s->out_s.value != 0.0f;
  k0.shaping = dap_smooth2_moving(&s->drive_s) || dap_smooth2_moving(&s->ceil_s) || dap_smooth2_moving(&s->knee_s);
  k0.dry = (k0.mixing || k0.deltaing) && s->stages > 0;
  if (k0.dry && !s->dry_on) /* the dry decimator starts from the wet one's state: equal below the knee */
    for (uint32_t g = 0; g < s->groups; g++)
      for (uint32_t st = 0; st < DAP_OVERSAMPLER_MAX_STAGES; st++) s->group[g].dry.down[st] = s->group[g].os.down[st];
  s->dry_on = k0.dry;
  const dap_clipper curve = *s; /* a local copy: the curve stays in registers, not reloaded after every store */
  dap_clipper_ctl k = k0;
  for (uint32_t grp = 0; grp < s->groups; grp++) {
    dap_clipper_group *g = &s->group[grp];
    uint32_t c0 = 4 * grp, lanes = channels - c0 < 4 ? channels - c0 : 4;
    k = k0;
    if (k0.shaping) /* drive, ceiling or knee glides: one loop per stage count, the curve recomputed per frame */
      dap_clipper_run_shaping(&curve, g, in, out, c0, lanes, frames, s->stages, &k);
    else if (lanes <= 2 && s->stages > 0) {
      switch (s->stages) {
        case 1: dap_clipper_run2_full(&curve, g, in, out, c0, lanes, frames, 1, &k, 0); break;
        case 2: dap_clipper_run2_full(&curve, g, in, out, c0, lanes, frames, 2, &k, 0); break;
        default: dap_clipper_run2_full(&curve, g, in, out, c0, lanes, frames, 3, &k, 0); break;
      }
    } else {
      switch (s->stages) {
        case 0: dap_clipper_run_full(&curve, g, in, out, c0, lanes, frames, 0, &k, 0); break;
        case 1: dap_clipper_run_full(&curve, g, in, out, c0, lanes, frames, 1, &k, 0); break;
        case 2: dap_clipper_run_full(&curve, g, in, out, c0, lanes, frames, 2, &k, 0); break;
        default: dap_clipper_run_full(&curve, g, in, out, c0, lanes, frames, 3, &k, 0); break;
      }
    }
    dap_oversampler_flush(&g->os);
    if (k0.dry) dap_oversampler_flush(&g->dry);
  }
  s->mix_s = k.mix;
  s->out_s = k.out;
  s->delta_s = k.delta;
  s->drive_s = k.drive;
  s->ceil_s = k.ceil;
  s->knee_s = k.knee;
  s->u = k.u;
  s->arm = k.arm;
  if (!s->safety && s->u == 0.0f) s->running = 0;
}

/* in[c] and out[c] for c < channels (the count given to init); out may alias in. */
DAP_INLINE void dap_clipper_process(dap_clipper *s, const float *const *in, float *const *out, uint32_t channels,
                                    uint32_t frames) {
  if (!frames) return;
  /* From the first sample on, a parameter change glides (or crossfades) instead of jumping. */
  s->fresh = 0;
  s->mix_s.fresh = s->out_s.fresh = s->delta_s.fresh = s->drive_s.fresh = s->ceil_s.fresh = s->knee_s.fresh = 0;
  if (s->running || s->mix_s.value != 1.0f || s->mix_s.target != 1.0f || s->delta_s.value != 0.0f ||
      s->delta_s.target != 0.0f || s->out_s.value != 0.0f || dap_smooth2_moving(&s->out_s) ||
      dap_smooth2_moving(&s->drive_s) || dap_smooth2_moving(&s->ceil_s) || dap_smooth2_moving(&s->knee_s)) {
    dap_clipper_process_full(s, in, out, channels, frames);
    return;
  }
  /* The plain path (the stage off: safety off or 1x; the rest at its defaults and still): the curve alone, as before the
     blend, the output gain and the safety stage. The defaults, safety on at 4x, take the full path above. */
  const float c = s->stages == 0 ? s->c : 3.4e38f; /* at 1x the curve never exceeds c anyway */
  const dap_clipper curve = *s; /* a local copy: the curve stays in registers, not reloaded after every store */
  for (uint32_t grp = 0; grp < s->groups; grp++) {
    dap_clipper_group *g = &s->group[grp];
    uint32_t c0 = 4 * grp, lanes = channels - c0 < 4 ? channels - c0 : 4;
    if (lanes <= 2 && s->stages > 0) { /* mono and stereo: the packed paths */
      switch (s->stages) {
        case 1: dap_clipper_run2(&curve, g, in, out, c0, lanes, frames, c, 1); break;
        case 2: dap_clipper_run2(&curve, g, in, out, c0, lanes, frames, c, 2); break;
        default: dap_clipper_run2(&curve, g, in, out, c0, lanes, frames, c, 3); break;
      }
      dap_oversampler_flush(&g->os);
      continue;
    }
    switch (s->stages) { /* the mode is fixed between parameter changes */
      case 0: dap_clipper_run(&curve, g, in, out, c0, lanes, frames, c, 0); break;
      case 1: dap_clipper_run(&curve, g, in, out, c0, lanes, frames, c, 1); break;
      case 2: dap_clipper_run(&curve, g, in, out, c0, lanes, frames, c, 2); break;
      default: dap_clipper_run(&curve, g, in, out, c0, lanes, frames, c, 3); break;
    }
    dap_oversampler_flush(&g->os);
  }
}

#endif
