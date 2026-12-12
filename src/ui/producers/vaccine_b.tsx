/** @jsxImportSource defuss */
/** The defuss Vaccine B's view: this package's controls for its parameters (config.ts WHOLE), under a file field for
 * the user's Virus B firmware image, which the instrument needs and which no package carries. The image picked is the
 * one every Vaccine B of the page boots (InstrumentProcessor.firmware), for this page's life; nothing stores it.
 * VERIFIED: e2e/docs.ts finds the card asking for the image and refusing to play without one. */
import { vaccine_b } from '../../producers/vaccine_b.ts';

export const processor = vaccine_b;

const NONE = 'None chosen: the Vaccine B plays once you choose your Virus B image.';

export const Figures = ({ id }: { id: string }) => (
  <div class="dap-field dap-firmware">
    <label class="label" for={`${id}-firmware`}>Firmware image</label>
    <input class="input" data-size="sm" type="file" id={`${id}-firmware`} accept=".bin" data-firmware />
    <p class="text-sm text-muted-foreground" data-firmware-state>{NONE}</p>
  </div>
);

export function bind(root: HTMLElement): (params: Record<string, number>) => void {
  const input = root.querySelector<HTMLInputElement>('[data-firmware]'), state = root.querySelector('[data-firmware-state]');
  const show = (name?: string) => { if (state) state.textContent = vaccine_b.firmware ? `${name ?? 'An image'} (${vaccine_b.firmware.length} bytes) is loaded.` : NONE; };
  show();
  input?.addEventListener('change', async () => {
    const file = input.files?.[0];
    if (!file) return;
    vaccine_b.firmware = new Uint8Array(await file.arrayBuffer());
    show(file.name);
  });
  return () => {};
}
