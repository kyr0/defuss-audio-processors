/** The remembered input (src/ui/patch/devices.ts, requested 2026-12-09: device ids kept with defuss-store), on
 * defuss-store's own memory backend in place of localStorage. */
import { describe, expect, test } from 'bun:test';
import { createMemoryStorage } from 'defuss-store/storage';
import { isDevice, rememberInput } from '../../src/ui/patch/devices.ts';

describe('remembered input', () => {
  test('a choice survives into the next visit (a new store on the same storage)', () => {
    const storage = createMemoryStorage();
    const first = rememberInput('k', storage);
    expect(first.get()).toBeNull();
    first.set('device:abc');
    first.destroy();
    expect(rememberInput('k', storage).get()).toBe('device:abc');
  });

  test('stored bytes that are not a choice are ignored, not trusted', () => {
    const storage = createMemoryStorage();
    storage.setItem('k', JSON.stringify({ format: 'defuss-store', formatVersion: 1, version: 1, value: { value: 42 } }));
    expect(rememberInput('k', storage).get()).toBeNull();
    // the same envelope with a string is a choice
    storage.setItem('k', JSON.stringify({ format: 'defuss-store', formatVersion: 1, version: 1, value: { value: 'rec:keys' } }));
    expect(rememberInput('k', storage).get()).toBe('rec:keys');
  });

  test('devices and an app\'s own sources are told apart', () => {
    expect(isDevice('default')).toBe(true);
    expect(isDevice('device:abc')).toBe(true);
    expect(isDevice('rec:keys')).toBe(false);
  });
});
