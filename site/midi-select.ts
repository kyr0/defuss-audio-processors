/** A card's MIDI select (plans/2026-12-09_17-05_recorders.md R11): its own choices first, the devices added once the
 * select is used, which asks for MIDI access then and never on page load.
 * VERIFIED: e2e/docs.ts picks the demo phrase on the MIDI cards. */
import { isMidiDevice } from 'defuss-audio-processors/ui/patch/midi';

export function midiDevices(select: HTMLSelectElement | null, list: () => Promise<{ value: string; label: string }[]>): void {
  if (!select) return;
  let listed = false;
  const fill = () => {
    if (listed) return;
    listed = true;
    void list().then((devices) => select.append(...devices.filter((d) => isMidiDevice(d.value)).map((d) => Object.assign(document.createElement('option'), { value: d.value, textContent: d.label }))));
  };
  select.addEventListener('pointerdown', fill);
  select.addEventListener('focus', fill);
}
