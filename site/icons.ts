/** The pictures of the page's sections and modules (requested 2026-12-06): line drawings on a 64-unit square, in the
 * theme's colours through their classes: a cyan (primary), b magenta, x the muted axis, bar a thick level bar, dash a
 * dashed line, dot a filled magenta point. Each picture shows what its module does to a signal or reads from it, so a
 * filter shows its response, a meter its scale, an oscillator its wave.
 * VERIFIED: tests/site/catalog.test.ts requires a distinct picture for every module and one in front of each module link. */

const a = (d: string) => `<path d="${d}" class="dap-icon-a"/>`;
const b = (d: string) => `<path d="${d}" class="dap-icon-b"/>`;
const x = (d: string) => `<path d="${d}" class="dap-icon-axis"/>`;
const bar = (d: string, cls = 'a') => `<path d="${d}" class="dap-icon-${cls} dap-icon-bar"/>`;
const dash = (d: string) => `<path d="${d}" class="dap-icon-b dap-icon-dash"/>`;
const dot = (cx: number, cy: number, r = 3) => `<circle cx="${cx}" cy="${cy}" r="${r}" class="dap-icon-dot"/>`;
const ring = (cx: number, cy: number, r: number, cls = 'a') => `<circle cx="${cx}" cy="${cy}" r="${r}" class="dap-icon-${cls}"/>`;
/** A response plot's axes: frequency right, level up. */
const AXES = x('M6 56h52M6 8v48');

export const SECTION_ICONS: Record<string, string> = {
  // a sine and the same wave clipped
  effects: a('M4 32c6-20 14-20 20 0s14 20 20 0 14-20 16-8') + b('M4 40h6l4-14h12l4 14h12l4-14h12l2 8'),
  // a lowpass response with its resonance, over a frequency axis
  filters: x('M6 54h52M6 10v44') + a('M8 26h22c6 0 8-10 12-10s6 14 8 22 4 14 6 16') + `<circle cx="42" cy="16" r="3" class="dap-icon-b"/>`,
  // an envelope's attack, decay, sustain and release over an LFO
  modulators: a('M6 52l10-38 10 16h14l12 22') + b('M6 40c5-8 9-8 13 0s8 8 13 0 8-8 13 0 8 8 13 0'),
  // a saw and a square, the oscillators' waves
  producers: a('M6 28l14-14v14l14-14v14l14-14v14l10-10') + b('M6 50V38h12v12h12V38h12v12h12V38'),
  // three faders
  utilities: x('M16 8v48M32 8v48M48 8v48') + `<rect x="10" y="34" width="12" height="7" rx="2" class="dap-icon-a"/><rect x="26" y="16" width="12" height="7" rx="2" class="dap-icon-b"/><rect x="42" y="40" width="12" height="7" rx="2" class="dap-icon-a"/>`,
  // a take's waveform behind the record button
  recorders: a('M6 32h4M12 24v16M16 18v28M20 26v12M24 22v20M28 30v4') + `<circle cx="44" cy="32" r="12" class="dap-icon-b"/>` + dot(44, 32, 6),
  // a spectrum and its peak line
  analysis: a('M8 56V40M16 56V28M24 56V34M32 56V18M40 56V30M48 56V42M56 56V48') + b('M6 36l10-12 8 6 8-16 8 12 8 8 8 6'),
};

export const MODULE_ICONS: Record<string, string> = {
  // analysis: what each one reads
  'analysis/basic_pitch': x('M6 16h52M6 28h52M6 40h52M6 52h52') + bar('M10 22h16M30 34h12M44 16h12M14 46h20'),
  'analysis/chords': x('M8 18h48M8 28h48M8 38h48M8 48h48') + ring(28, 23, 5) + ring(28, 33, 5) + ring(28, 43, 5) + b('M33 43V12'),
  'analysis/correlation_meter': x('M8 48h48') + a('M10 48a22 22 0 0 1 44 0') + b('M32 48l12-18') + dot(32, 48) + x('M10 40l4 2M54 40l-4 2M32 22v4'),
  'analysis/fft': b('M6 24c3-10 6-10 9 0s6 10 9 0') + x('M30 30h6m-3-3 3 3-3 3') + bar('M42 56V36M50 56V20M58 56V42'),
  'analysis/key_detect': ring(20, 32, 11) + ring(20, 32, 4, 'b') + a('M31 32h25M48 32v9M55 32v6'),
  'analysis/loudness_meter': x('M6 56h52') + a('M6 46c8 0 10-18 18-18s10 8 16 8 10-22 18-22') + dash('M6 26h52'),
  'analysis/sung_notes': ring(20, 46, 7) + a('M27 46V12l14 6') + b('M38 36c3-7 6-7 9 0s6 7 9 0'),
  'analysis/tapping': x('M6 54h52') + a('M14 54V20M30 54V30M46 54V16') + dot(14, 18) + dot(30, 28) + dot(46, 14),
  'analysis/tempo_detect': a('M20 56l10-46h4l10 46z') + x('M16 56h32') + b('M32 46l14-26') + dot(46, 20),
  'analysis/yin': a('M6 32c5-16 9-16 13 0s8 16 13 0 8-16 13 0 8 16 13 0') + dash('M6 12h52'),
  // effects: the signal before and after
  'effects/adaa_saturate': x('M32 8v48M8 32h48') + a('M8 54C22 54 26 42 32 32s10-22 24-22') + dot(32, 32),
  'effects/chorus': a('M6 26c5-10 10-10 13 0s8 10 13 0 8-10 13 0 8 10 13 0') + b('M10 38c5-10 10-10 13 0s8 10 13 0 8-10 13 0 6 8 9 4'),
  'effects/clipper': dash('M6 18h52M6 46h52') + a('M6 32l7-14h12l7 14 7 14h12l7-14'),
  'effects/delay': x('M6 54h52') + a('M10 54V12') + b('M24 54V24M38 54V34M52 54V44'),
  'effects/delay_line': a('M6 34h46m-6-6 6 6-6 6') + b('M18 34V18M32 34V24M46 34V14') + dot(18, 16) + dot(32, 22) + dot(46, 12),
  'effects/distortion': a('M6 32l5-18 5 30 5-26 5 22 5-30 5 26 5-18 5 22 5-14 5 8'),
  'effects/dynamic_eq': AXES + a('M8 40h12c6 0 8-20 12-20s6 20 12 20h14') + b('M32 26v18m-6-6 6 6 6-6'),
  // the dynamic EQ's dip, pushed down by a key's hits (the ticks)
  'effects/sidechain_eq': AXES + a('M8 28h12c6 0 8 20 12 20s6-20 12-20h14') + b('M14 8v8M24 8v8M34 8v8M44 8v8'),
  // two ducks over a time axis, the beats dashed
  'effects/volume_shaper': x('M6 56h52') + dash('M6 10v44M32 10v44') + a('M6 48C11 48 15 14 25 14H31L32 48C37 48 41 14 51 14H57L58 48'),
  'effects/equalizer': x('M12 10v44M24 10v44M36 10v44M48 10v44') + a('M6 36l6-6 12 6 12-14 12 8 10-4') + dot(12, 30) + dot(24, 36) + dot(36, 22) + dot(48, 30),
  'effects/exciter': a('M6 46c5-10 10-10 13 0s8 10 13 0 8-10 13 0 8 10 13 0') + b('M44 8v14M37 15h14M22 12v10M17 17h10'),
  'effects/flanger': a('M6 20c4 0 6 22 10 22s6-22 10-22 6 22 10 22 6-22 10-22 6 22 10 22') + b('M10 54h40m-6-5 6 5-6 5'),
  'effects/frequency_shifter': AXES + bar('M14 56V30M22 56V20') + b('M28 34h14m-6-6 6 6-6 6') + bar('M48 56V30M56 56V20', 'b'),
  'effects/gate': b('M6 56h4V14h22v42h26') + a('M10 34c3-12 6-12 9 0s6 12 9 0 2-6 4-4') + x('M36 34h20'),
  'effects/sidechain_gate': b('M6 56h4V14h10v42h6V14h10v42h22') + b('M12 8v-2M30 8v-2'),
  'effects/limiter': dash('M6 16h52') + a('M6 50c4-20 8-34 12-34h6c4 0 6 26 10 26s6-26 10-26h6c4 0 6 26 8 34'),
  'effects/multiband_compressor': AXES + a('M8 50c6-28 10-28 14 0') + b('M22 50c6-28 10-28 14 0') + a('M36 50c6-28 10-28 14 0') + x('M8 18h44'),
  'effects/parametric_eq': AXES + a('M8 36h8c6 0 8-18 12-18s6 18 12 18 6 12 12 12h6') + dot(28, 18) + dot(52, 48),
  'effects/phaser': a('M48 18a20 20 0 1 0 4 14') + b('M44 12l6 6-6 6') + b('M22 32c3-8 5-8 8 0s5 8 8 0'),
  'effects/pitch_shifter': ring(16, 46, 6) + a('M22 46V18') + ring(36, 34, 6) + a('M42 34V8') + b('M54 50V18m-6 6 6-6 6 6'),
  'effects/defuss_reverb': a('M10 38l14-26h32l-14 26z') + b('M10 56V46M16 56V48M22 56V50M28 56V51M34 56V52M40 56V53M46 56V54M52 56V55'),
  'effects/reverb': x('M6 54h52') + a('M8 54V12') + b('M14 54V20M18 54V26M22 54V30M26 54V34M30 54V37M34 54V40M38 54V43M42 54V45M46 54V47M50 54V49M54 54V50'),
  'effects/sidechain_compressor': a('M6 18h4l2 30c8 0 10-30 20-30l2 30c8 0 10-30 20-30h4') + b('M12 56v-6M34 56v-6M56 56v-6'),
  'effects/stereo_imager': a('M26 18a16 16 0 0 0 0 28') + b('M38 18a16 16 0 0 1 0 28') + x('M32 10v44') + a('M16 32H6m4-4-4 4 4 4') + b('M48 32h10m-4-4 4 4-4 4'),
  'effects/stutter': `<rect x="8" y="20" width="9" height="24" rx="2" class="dap-icon-a"/><rect x="21" y="20" width="9" height="24" rx="2" class="dap-icon-a"/><rect x="34" y="20" width="9" height="24" rx="2" class="dap-icon-a"/>` + b('M46 32c2-7 4-7 6 0s4 7 6 0'),
  'effects/tape_stop': ring(20, 28, 11) + ring(44, 28, 11) + b('M20 20v16M12 28h16M44 20v16M36 28h16') + x('M8 50h48') + a('M9 28v22M55 28v22'),
  'effects/transient_shaper': x('M6 54h52') + a('M6 54l6-40 4 12c8 0 20 18 42 26') + b('M12 6v6M7 9h10'),
  'effects/vocoder': bar('M12 44V26M20 48V20M28 44V28M36 50V16M44 44V26M52 48V22') + b('M6 12c4-4 8-4 12 0s8 4 12 0 8-4 12 0 8 4 14 0'),
  // filters: their response
  'filters/comb_filter': AXES + a('M8 20c3 0 3 30 6 30s3-30 6-30 3 30 6 30 3-30 6-30 3 30 6 30 3-30 6-30 3 30 6 30'),
  'filters/dc_filter': AXES + a('M8 52c2-22 5-30 12-30h36') + dot(9, 52),
  'filters/decimator': a('M8 52h8V42h8V32h8V24h8V18h8V14h8') + dash('M8 52c10-10 20-30 40-38'),
  'filters/diode_filter': AXES + a('M8 28h12c4 0 6-8 9-8s4 10 6 18 3 14 5 16') + b('M42 12l10 7-10 7zM52 12v14M38 19h4M52 19h4'),
  'filters/dirty_filter': AXES + a('M8 24h20c6 0 8-6 12-6s6 18 8 26 4 10 6 10') + b('M10 34l3 3 3-3 3 4 3-4 3 3 3-3'),
  'filters/fir_halfband_decimator': x('M6 54h52') + a('M32 54V10M22 54V44M42 54V44M14 54V50M50 54V50') + dot(32, 10) + dot(22, 44) + dot(42, 44) + dot(14, 50) + dot(50, 50),
  'filters/formant_filter': AXES + a('M8 46c4 0 6-30 10-30s6 30 10 30 6-20 10-20 6 20 10 20 4-10 8-10 3 8 4 8'),
  'filters/iir_halfband_decimator': AXES + a('M8 20h22c4 0 6 26 8 34') + b('M48 14v22m-6-6 6 6 6-6'),
  'filters/ladder_filter': a('M18 8v48M46 8v48') + b('M18 16h28M18 28h28M18 40h28M18 52h28'),
  'filters/linkwitz_riley_filter': AXES + a('M8 18h18c6 0 10 22 20 36') + b('M56 18H38c-6 0-10 22-20 36'),
  'filters/onepole_filter': AXES + a('M8 18h12c10 0 20 16 36 32') + b('M44 10l8 8m0-8l-8 8'),
  'filters/phaser_filter': AXES + a('M8 20h8c3 0 4 28 6 28s3-28 6-28h8c3 0 4 28 6 28s3-28 6-28h8'),
  'filters/sallen_key_filter': AXES + a('M8 22h16c6 0 8 22 14 32') + b('M38 12v22l18-11zM34 18h4M34 28h4M56 23h2'),
  'filters/svf_filter': AXES + a('M8 20h14c6 0 10 18 18 32') + b('M12 54c8-30 12-34 20-34s12 4 20 34') + x('M56 20H42c-6 0-10 18-18 32'),
  'filters/trapezoidal_svf': AXES + b('M14 52l8-24h20l8 24') + a('M8 22h16c6 0 10 16 18 30'),
  'filters/upsampler': a('M8 52h10V40h10V28h10V20h10V14h8') + b('M8 52c12-10 24-30 48-38') + b('M54 46V30m-5 5 5-5 5 5'),
  // modulators: the control curve they make
  'modulators/envelope': a('M6 54l10-42 10 18h16l12 24') + dot(16, 12) + dot(26, 30) + dot(42, 30),
  'modulators/envelope_follower': a('M6 32c2-8 4-8 6 0s4 16 6 0 4-22 6 0 4 14 6 0 4-8 6 0 4 6 6 0 4-3 6 0') + b('M6 24c6-2 12-14 18-14s12 14 32 18'),
  'modulators/random_lfo': a('M6 40c6-20 10-22 14-10s8 20 14 6 8-24 14-20 6 14 10 12') + dot(20, 30) + dot(34, 36) + dot(48, 16),
  // a value that steps (dashed) and the output gliding after it
  'modulators/interpolator': x('M6 56h52') + dash('M6 46h18V14h34') + a('M6 46h18c8 0 10-32 34-32'),
  'modulators/step_gate': a('M6 52V22h8v30h4V30h8v22h4V16h8v36h4V36h8v16') + x('M6 52h52'),
  'modulators/synth_lfo': a('M6 46l12-26 12 26 12-26 12 26') + b('M6 33c6-12 12-12 12 0'),
  'modulators/trigger_random': `<rect x="12" y="12" width="40" height="40" rx="8" class="dap-icon-a"/>` + dot(22, 22, 4) + dot(32, 32, 4) + dot(42, 42, 4),
  // producers: what they make
  // steps climbing through a range, one per beat
  'producers/arp': x('M6 56h52') + a('M8 46h10V36h10V26h10V16h10v30h10') + dot(13, 46) + dot(23, 36) + dot(33, 26) + dot(43, 16),
  // a curve through points with the steps that play under it
  'producers/parameter_producer': x('M6 56h52') + dash('M6 46h12V30h14V14h12v16h14') + a('M6 46c10 0 14-32 26-32s14 32 26 32') + dot(32, 14),
  // drum machines: a row of pads, the struck ones lit, and the knobs above them
  'producers/dm808': ring(16, 18, 6) + ring(32, 18, 6) + ring(48, 18, 6) + a('M8 36h12v14H8zM26 36h12v14H26z') + b('M44 36h12v14H44z'),
  'producers/dm909': ring(16, 18, 6) + ring(32, 18, 6) + ring(48, 18, 6) + b('M8 36h12v14H8zM44 36h12v14H44z') + a('M26 36h12v14H26z'),
  'producers/noise': a('M6 32l3-10 3 18 3-14 3 22 3-26 3 16 3-8 3 20 3-24 3 12 3-6 3 14 3-18 3 10 3-4 3 8'),
  // instruments: a keyboard under what each panel shows most, the JL8000's sliders, the LA-303's knobs, the LS-101's
  // two sliders and a switch, the Vaccine B's display
  'producers/jl8000': a('M12 10v18M22 10v18M32 10v18M42 10v18M52 10v18') + b('M9 18h6M19 22h6M29 14h6M39 20h6M49 16h6') + x('M6 56h52') + a('M8 36h48v18H8zM16 36v18M24 36v18M32 36v18M40 36v18M48 36v18') + b('M13 36v10M21 36v10M37 36v10M45 36v10'),
  'producers/la303': ring(14, 18, 6) + ring(32, 18, 6) + ring(50, 18, 6) + b('M14 18l3-4M32 18l-3-4M50 18l4 1') + x('M6 56h52') + a('M8 36h48v18H8zM16 36v18M24 36v18M32 36v18M40 36v18M48 36v18') + b('M13 36v10M21 36v10M37 36v10M45 36v10'),
  'producers/ls101': a('M12 10v18M22 10v18') + b('M9 20h6M19 14h6') + a('M34 12h18v12H34z') + b('M40 12v12') + x('M6 56h52') + a('M8 36h48v18H8zM16 36v18M24 36v18M32 36v18M40 36v18M48 36v18') + b('M13 36v10M21 36v10M37 36v10M45 36v10'),
  // the LM-1: a sample's waveform over the keyboard that plays it
  'producers/lm1': a('M8 20c3-10 5 10 8 0s5-10 8 0 5 10 8 0 5-8 8 0 4 6 8 0 3-4 6 0') + x('M6 56h52') + a('M8 36h48v18H8zM16 36v18M24 36v18M32 36v18M40 36v18M48 36v18') + b('M13 36v10M21 36v10M37 36v10M45 36v10'),
  'producers/vaccine_b': a('M8 10h48v16H8z') + b('M12 18h4l3-4 3 8 3-4h4M34 15h18M34 21h12') + x('M6 56h52') + a('M8 36h48v18H8zM16 36v18M24 36v18M32 36v18M40 36v18M48 36v18') + b('M13 36v10M21 36v10M37 36v10M45 36v10'),
  // recorders: what each one keeps, and the record dot
  'recorders/sample_recorder': x('M6 32h52') + a('M8 32h2M12 22v20M16 14v36M20 24v16M24 18v28M28 28v8M32 26v12M36 30v4') + dot(50, 18, 6),
  // notes in, an arrow, the notes moved and repeated
  'modulators/midi_transformer': bar('M6 22h12M6 40h12') + a('M24 31h14M33 25l6 6-6 6') + bar('M44 18h14M44 28h14M44 46h14'),
  'recorders/midi_recorder': x('M6 20h40M6 32h40M6 44h40') + bar('M8 26h12M22 38h10M30 14h12M10 50h18') + dot(50, 18, 6),
  'producers/sample_source': a('M8 32h2M12 24v16M16 18v28M20 26v12M24 20v24M28 28v8M32 30v4') + b('M40 20l16 12-16 12z'),
  'producers/saw': x('M6 32h52') + a('M6 32l13-16v32l13-16 13-16v32l13-16'),
  'producers/sine': x('M6 32h52') + a('M6 32c8-30 18-30 26 0s18 30 26 0'),
  'producers/square': x('M6 32h52') + a('M6 32V16h13v32h13V16h13v32h13V32'),
  'producers/triangle': x('M6 32h52') + a('M6 32l7-16 13 32 13-32 13 32 6-16'),
  // utilities
  'utilities/legato_filter': ring(16, 44, 6) + a('M22 44V18') + ring(44, 40, 6) + a('M50 40V14') + b('M14 32c8-14 26-16 34-6'),
  // three channels into one: faders summed
  'utilities/mixer': bar('M14 56V10M32 56V10M50 56V10') + b('M8 40h12M26 24h12M44 34h12'),
  'utilities/loudness_match': bar('M18 56V22M46 56V22') + b('M26 32h12M26 40h12'),
  'utilities/peak_meter': bar('M20 56V22') + b('M14 14h12') + bar('M44 56V32') + b('M38 24h12'),
  'utilities/portamento_slope': a('M6 44h14c8 0 10-24 18-24h20') + dot(8, 44) + dot(56, 20),
  'utilities/resampler': x('M6 32c8-20 18-20 26 0s18 20 26 0') + dot(6, 32) + dot(15, 18) + dot(24, 21) + dot(32, 32) + dot(41, 46) + dot(50, 43) + dot(58, 32) + a('M6 56h52M6 52v8M32 52v8M58 52v8'),
};

/** A picture in its svg element; `cls` sizes it, `attrs` adds attributes. */
export const icon = (inner: string, cls: string, attrs = '') => `<svg class="${cls}" viewBox="0 0 64 64" aria-hidden="true"${attrs ? ` ${attrs}` : ''}>${inner}</svg>`;
