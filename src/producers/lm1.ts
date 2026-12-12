// VERIFIED: tests/producers/lm1.test.ts renders this module through the defuss-music-workstation package's build.
import { readPack } from 'defuss-music-workstation';
import { lm1Capacity, lm1Recording, lm1Spec } from 'defuss-music-workstation/dap';
import type { Recording } from '../engine.ts';
import type { LiveOptions } from '../live.ts';
import type { RenderOptions } from '../offline.ts';
import { defineProcessor, type Processor } from '../processor.ts';

const base = defineProcessor(lm1Spec);

/** The capacity to create the instance with: the one given, else the one the collection needs (lm1Capacity). */
const sized = <T extends { sample?: Recording; capacity?: number }>(options: T, sampleRate: number): T =>
  options.sample && options.capacity === undefined ? { ...options, capacity: lm1Capacity(options.sample, sampleRate) } : options;

/** The LM-1's multisound player from the defuss-music-workstation package (MIT; an optional peer, installed beside this
 * package, since it carries 100 MB of sound collections): a sample-based voice engine with 16 voices that plays one
 * multisound of a collection at a time. The collection is its recording input (`sample`, made by `lm1Collection` from a
 * .dmw pack); the capacity is sized to it unless given. Without one it plays nothing. `sound` picks the multisound
 * (a program change sets it); the envelope, `cutoff`, tuning and `pan` apply from the next note, `level`, `bend` and
 * `damper` at once. Notes are parameter writes: `key`, then `noteOn` with a velocity (1 to 127) or `noteOff` 1; its
 * MIDI map writes them from note messages on any channel, CC 7 sets the level, CC 64 the damper, and CC 120 and 123
 * release every note. */
export const lm1: Processor = {
  ...base,
  render: (options: RenderOptions) => base.render(sized(options, options.sampleRate)),
  live: (context: BaseAudioContext, options: LiveOptions = {}) => base.live(context, sized(options, context.sampleRate)),
};
export const { spec, load, render, live } = lm1;

/** The recording that carries the collection in a .dmw pack's bytes (defuss-music-workstation's readPack and
 * lm1Recording): one float channel holding its zone table and PCM. Throws for bytes that are not a DMW1 pack. */
export const lm1Collection = (bytes: ArrayBuffer, sampleRate = 48000): Recording => lm1Recording(readPack(bytes), sampleRate) as Recording;
