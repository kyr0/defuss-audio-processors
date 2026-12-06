/** The beat pickers of site/tempo.ts, without the DOM, so that site/catalog.ts can build their markup at build time.
 * VERIFIED: e2e/docs.ts picks 1 beat for tape_stop's stop time at 140 BPM (0.4286 s), then sets the tempo to 120 BPM
 * and reads 0.5 s (2026-12-06). */

/** Note lengths of the beat pickers, in beats. */
export const BEAT_LENGTHS: [string, number][] = [['1/8 beat', 0.125], ['1/4 beat', 0.25], ['1/2 beat', 0.5], ['1 beat', 1], ['2 beats', 2], ['1 bar', 4], ['2 bars', 8]];
/** Time parameters, in seconds, that a card offers in beats of the page's tempo. */
export const BEATS: Record<string, readonly string[]> = { tape_stop: ['stopTime', 'startTime'] };
