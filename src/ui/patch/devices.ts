/** A patch's audio input devices (plans/2026-12-09_02-10_patch-components-param-cables.md R3, requested 2026-12-09):
 * the choices for the input node, the device opened for one, and the choice remembered across visits.
 * A browser names its devices only once the page may use the microphone; before that it lists them without names
 * (Chromium lists one nameless device and no ids). The editor therefore lists them again once a patch has started on
 * a device (PatchEditor.refreshInputs), and keeps a remembered choice it cannot find yet, so a visit after the first
 * does not fall back to the default device before the microphone is allowed.
 * Why defuss-store's Web Storage persistence rather than the patch file: the device is the machine's, not the patch's;
 * a patch opened on another machine keeps its own choice of input but finds the remembered device there.
 * VERIFIED: tests/ui/patch-devices.test.ts (the remembered choice, on defuss-store's memory backend); e2e/docs.ts
 * keeps a choice across a reload. */
import { createStore, type Store } from 'defuss-store';
import { attachPersistence } from 'defuss-store/persist';
import { createMemoryStorage, createWebStorage, type StorageBackend } from 'defuss-store/storage';

/** One entry of the input select: its value ("default", "device:<id>" or an app's own) and its label. */
export interface InputChoice {
  value: string;
  label: string;
}

export const DEFAULT_INPUT = 'default';
const DEVICE = 'device:';

/** The audio input devices: the default one first, then the others by name ("Input 2" while they have none). */
export async function inputDevices(): Promise<InputChoice[]> {
  const all = await navigator.mediaDevices?.enumerateDevices?.().catch(() => []) ?? [];
  const devices = all.filter((d) => d.kind === 'audioinput' && d.deviceId && d.deviceId !== 'default');
  return [{ value: DEFAULT_INPUT, label: 'Default input' }, ...devices.map((d, k) => ({ value: DEVICE + d.deviceId, label: d.label || `Input ${k + 2}` }))];
}

/** Whether a choice names a device (the default one included) rather than an app's own source. */
export const isDevice = (value: string): boolean => value === DEFAULT_INPUT || value.startsWith(DEVICE);

/** Opens the device a choice names, without the voice processing a call would want (echo cancellation, noise
 * suppression, gain control): an instrument goes through unaltered. A device that is gone opens the default one. */
export async function openInput(ctx: BaseAudioContext, value: string): Promise<{ node: AudioNode; stop(): void }> {
  const plain = { echoCancellation: false, noiseSuppression: false, autoGainControl: false };
  const id = value.startsWith(DEVICE) ? value.slice(DEVICE.length) : undefined;
  const stream = await navigator.mediaDevices.getUserMedia({ audio: id ? { ...plain, deviceId: { exact: id } } : plain })
    .catch((e: unknown) => (id && (e as Error).name === 'OverconstrainedError' ? navigator.mediaDevices.getUserMedia({ audio: plain }) : Promise.reject(e)));
  return { node: new MediaStreamAudioSourceNode(ctx as AudioContext, { mediaStream: stream }), stop: () => stream.getTracks().forEach((t) => t.stop()) };
}

/** The input the user chose last, kept in localStorage (defuss-store) under `key`; `storage` replaces the backend
 * (memory in tests). Without Web Storage (a private window that refuses it) the choice lasts the visit. */
export interface RememberedInput {
  get(): string | null;
  set(value: string): void;
  destroy(): void;
}

export function rememberInput(key = 'defuss-audio-processors:input', storage?: StorageBackend): RememberedInput {
  const store: Store<{ value: string | null }> = createStore({ value: null as string | null });
  attachPersistence(store, {
    key, version: 1,
    storage: storage ?? createWebStorage('local', { fallback: createMemoryStorage() }),
    validate: (v): v is { value: string | null } => typeof v === 'object' && v !== null && (typeof (v as { value: unknown }).value === 'string' || (v as { value: unknown }).value === null),
    onError: () => undefined,
  });
  return {
    get: () => store.get().value,
    set: (value) => store.set({ value }),
    // destroying the store detaches its persistence too
    destroy: () => store.destroy(),
  };
}
