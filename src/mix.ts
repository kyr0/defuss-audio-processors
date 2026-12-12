/** Mixer slots in a rack (plans/01-existing-processors-20261210-bfd26955.md A7: "rack-side stereo trim, per-slot
 * level, mute/solo and pre/post send ... explicit linear input gains with 5-10 ms transitions ... avoid an output
 * limiter hidden inside a sum"): `mixSlots` gives each slot a level (a gain node), a balance (a pan node) and
 * optionally a send (a gain node into a bus, fed before or after the level), all summed plainly into `into`; mute and
 * solo are levels, so `mixEvents` changes them on a frame and the gain nodes glide 5 ms. Nothing limits the sum: a
 * host meters it (PreparedRack.meters) and adds a limiter where it wants one.
 * VERIFIED: tests/mix.test.ts. */
import type { AudioCable, RackEvent, RackNode } from './rack.ts';

export interface MixSlot {
  /** The slot's name; its nodes are `${id}.level`, `${id}.pan` and `${id}.send`. */
  id: string;
  /** The node the slot hears. */
  from: string;
  /** Linear gain (0 to 4, default 1). */
  level?: number;
  /** -1 left to 1 right (default 0, the input as it is). */
  pan?: number;
  mute?: boolean;
  solo?: boolean;
  /** A send into the node `to` at `level`, taken before the slot's level (`pre`) or after its pan (default). */
  send?: { to: string; level: number; pre?: boolean };
}

/** The gain a slot plays at: 0 when muted, or when another slot is soloed and it is not. */
export function slotGain(slot: MixSlot, slots: readonly MixSlot[]): number {
  const soloed = slots.some((s) => s.solo);
  return slot.mute || (soloed && !slot.solo) ? 0 : slot.level ?? 1;
}

/** The nodes and cables of `slots`, summed into `into` (the rack's output, or a bus node). */
export function mixSlots(slots: readonly MixSlot[], into: string): { nodes: RackNode[]; audio: AudioCable[] } {
  const ids = new Set<string>(), nodes: RackNode[] = [], audio: AudioCable[] = [];
  for (const slot of slots) {
    if (ids.has(slot.id)) throw new RangeError(`mixSlots: two slots are called ${slot.id}`);
    ids.add(slot.id);
    const level = `${slot.id}.level`, pan = `${slot.id}.pan`;
    nodes.push({ id: level, kind: 'gain', gain: slotGain(slot, slots) }, { id: pan, kind: 'pan', pan: slot.pan ?? 0 });
    audio.push({ from: slot.from, to: level }, { from: level, to: pan }, { from: pan, to: into });
    if (slot.send) {
      const send = `${slot.id}.send`;
      nodes.push({ id: send, kind: 'gain', gain: slot.send.level });
      audio.push({ from: slot.send.pre ? slot.from : pan, to: send }, { from: send, to: slot.send.to });
    }
  }
  return { nodes, audio };
}

/** Base events that set every slot's level for `slots` (mutes and solos changed) on `frame`. */
export function mixEvents(slots: readonly MixSlot[], frame: number): RackEvent[] {
  return slots.map((slot) => ({ frame, kind: 'base', node: `${slot.id}.level`, param: 'gain', value: slotGain(slot, slots) }));
}
