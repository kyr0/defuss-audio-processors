// VERIFIED: tests/modulators/synth_lfo.test.ts measures the 1/4 entry (index 8) at 120 bpm as a 2 Hz cycle.
/** Names of the `tempo` values of the LFOs: Vital's synced rates (kSyncedFrequencyRatios, 0 to 16 cycles per beat)
 * as the note length of one cycle, beats being quarter notes. 'freeze' stops the cycle. */
export const TEMPO_NOTES = ['freeze', '32/1', '16/1', '8/1', '4/1', '2/1', '1/1', '1/2', '1/4', '1/8', '1/16', '1/32', '1/64'];
