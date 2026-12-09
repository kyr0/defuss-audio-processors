import { expect, test } from 'bun:test';
import { MidiVoice, VOICES, voiceFrame, type VoiceEvent } from '../../src/midi/voice.ts';

// requested 2026-12-09 (plans/2026-12-09_22-58_midi-producers-transformer.md R1, D1, D4)
const on = (note: number, velocity = 127, channel = 0) => Uint8Array.of(0x90 | channel, note, velocity);
const off = (note: number, channel = 0) => Uint8Array.of(0x80 | channel, note, 64);
const pairs = (events: VoiceEvent[]) => events.map((e) => [e.param, Math.round(e.value * 1000) / 1000]);

test('an oscillator plays the newest note at the velocity, returns to a held note and releases to -120 dB', () => {
  const v = new MidiVoice(VOICES.saw!, { note: 69, level: -12 });
  expect(pairs(v.message(on(60, 127)))).toEqual([['note', 60], ['level', -12]]);
  // velocity 64: 40 log10(64 / 127) = -11.905 dB below the knob
  expect(pairs(v.message(on(64, 64)))).toEqual([['note', 64], ['level', -23.905]]);
  expect(v.sounding).toEqual({ channel: 0, note: 64, velocity: 64 });
  expect(pairs(v.message(off(64)))).toEqual([['note', 60], ['level', -12]]);
  expect(pairs(v.message(off(61)))).toEqual([]);
  expect(pairs(v.message(off(60)))).toEqual([['level', -120]]);
  expect(v.sounding).toBeNull();
});

test('a note held twice needs two note-offs; velocity 0 is a note-off; CC 123 releases everything', () => {
  const v = new MidiVoice(VOICES.sine!, { note: 69, level: 0 });
  v.message(on(60));
  v.message(on(60));
  expect(pairs(v.message(on(60, 0)))).toEqual([]);
  expect(pairs(v.message(off(60)))).toEqual([['level', -120]]);
  v.message(on(50));
  v.message(on(52));
  expect(pairs(v.message(Uint8Array.of(0xb0, 123, 0)))).toEqual([['level', -120]]);
  expect(v.sounding).toBeNull();
});

test('pitch bend moves the sounding note by up to ±2 semitones on its own channel only', () => {
  const v = new MidiVoice(VOICES.square!, { note: 69, level: 0 });
  v.message(on(60, 127, 2));
  // the top bend, 16383, is 8191 / 8192 of +2 semitones
  expect(pairs(v.message(Uint8Array.of(0xe2, 0x7f, 0x7f)))).toEqual([['note', 62]]);
  expect(pairs(v.message(Uint8Array.of(0xe5, 0, 0)))).toEqual([]);
  expect(pairs(v.message(Uint8Array.of(0xe2, 0, 0)))).toEqual([['note', 58]]);
  // the bend stays with the channel for the next note
  expect(pairs(v.message(on(70, 127, 2)))[0]).toEqual(['note', 68]);
});

test('the sample source transposes from C4, scales its linear level and restarts on every note-on', () => {
  const v = new MidiVoice(VOICES.sample_source!, { transpose: 0, level: 0.8 });
  expect(pairs(v.message(on(72, 127)))).toEqual([['transpose', 12], ['level', 0.8], ['noteOn', 1]]);
  expect(pairs(v.message(on(48, 64)))).toEqual([['transpose', -12], ['level', 0.403], ['noteOn', 1]]);
  expect(pairs(v.message(off(48)))).toEqual([['transpose', 12], ['level', 0.8]]);
  expect(pairs(v.message(off(72)))).toEqual([['level', 0]]);
});

test('the envelope opens on every note-on and closes when the last note ends; triggers fire on every note-on', () => {
  const env = new MidiVoice(VOICES.envelope!, {});
  expect(pairs(env.message(on(60)))).toEqual([['gate', 1]]);
  expect(pairs(env.message(on(62)))).toEqual([['gate', 1]]);
  expect(pairs(env.message(off(62)))).toEqual([]);
  expect(pairs(env.message(off(60)))).toEqual([['gate', 0]]);
  for (const name of ['trigger_random', 'arp', 'parameter_producer']) {
    const v = new MidiVoice(VOICES[name]!, {});
    expect(v.message(on(60)).map((e) => [e.value, e.after])).toEqual([[1, 0]]);
    expect(v.message(off(60))).toEqual([]);
  }
});

test('noise, which sets its level at once, moves it in eight steps over 5 ms', () => {
  const v = new MidiVoice(VOICES.noise!, { level: -20 });
  expect(pairs(v.message(on(60)))).toEqual([['level', -20]]);
  const release = v.message(off(60));
  expect(release.map((e) => Math.round(e.value * 10) / 10)).toEqual([-32.5, -45, -57.5, -70, -82.5, -95, -107.5, -120]);
  expect(release.map((e) => e.after)).toEqual([0, 0.000625, 0.00125, 0.001875, 0.0025, 0.003125, 0.00375, 0.004375]);
});

test('knobs: the level knob moves a held note, the pitch knob waits; silence and restore hand the module over', () => {
  const v = new MidiVoice(VOICES.triangle!, { note: 69, level: -12 });
  expect(v.drives('level') && v.drives('note') && !v.drives('cents')).toBe(true);
  expect(pairs(v.knob('level', -6))).toEqual([]);
  expect(pairs(v.silence())).toEqual([['level', -120]]);
  v.message(on(60));
  expect(pairs(v.knob('level', -3))).toEqual([['level', -3]]);
  expect(pairs(v.knob('note', 40))).toEqual([]);
  expect(pairs(v.restore())).toEqual([['note', 40], ['level', -3]]);
  expect(v.sounding).toBeNull();
});

test('malformed and system messages cause no events', () => {
  const v = new MidiVoice(VOICES.sine!, { note: 69, level: 0 });
  for (const data of [Uint8Array.of(0x90), Uint8Array.of(0xf0, 0x7e, 0xf7), Uint8Array.of(0xf8), Uint8Array.of(0xc0, 3), Uint8Array.of(0xb0, 7, 100)]) expect(v.message(data)).toEqual([]);
});

test('a change lands on the frame the module computes at its time; a frame already computed or before the start is the next', () => {
  // the module's frame 0 was computed at context frame 4800 (0.1 s at 48 kHz)
  expect(voiceFrame(0.5, 48000, 4800, 1000)).toBe(19200);
  expect(voiceFrame(0.5, 48000, 4800, 19200)).toBe(19200);
  expect(voiceFrame(0.5, 48000, 4800, 19201)).toBe(-1);
  expect(voiceFrame(0.05, 48000, 4800, 0)).toBe(-1);
  expect(voiceFrame(0.5, 48000, null, 0)).toBe(-1);
});
