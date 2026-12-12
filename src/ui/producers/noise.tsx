/** @jsxImportSource defuss */
/** The noise view (plans/01 A7): its controls from its spec (controls.tsx), buttons for the audition presets
 * (NOISE_PRESETS), each setting the parameters it names, and a reading of the noise at the current settings: each
 * channel's RMS level in dBFS and the channels' correlation, measured from half a second rendered through the module
 * after its filters settle (response.ts stereoLevels).
 * VERIFIED: e2e/docs.ts presses a preset and reads the line. */
import { NOISE_PRESETS, noise } from '../../producers/noise.ts';
import { stereoLevels } from '../../response.ts';
import { RATE, settled } from '../charts.ts';
import type { SetParam } from '../pads.tsx';

export const processor = noise;

export const Figures = () => (
  <figure class="dap-curve">
    <div class="dap-presets" role="group" aria-label="Noise presets">
      {Object.keys(NOISE_PRESETS).map((name) => <button type="button" class="dap-preset" data-preset={name}>{name}</button>)}
    </div>
    <p class="dap-harmonics" data-noise-reading>Level at the settings</p>
  </figure>
);

export function bind(root: HTMLElement, set: SetParam) {
  for (const button of root.querySelectorAll<HTMLButtonElement>('[data-preset]'))
    button.addEventListener('click', () => { for (const [name, value] of Object.entries(NOISE_PRESETS[button.dataset.preset!] ?? {})) set(name, value); });
  const line = root.querySelector<HTMLElement>('[data-noise-reading]');
  return settled(async (p, fresh) => {
    if (!line) return;
    // 0.2 s for the brown and pink filters to settle (32 ms time constant at most), then 0.5 s measured
    const out = await noise.render({ sampleRate: RATE, frames: 0.7 * RATE, params: p });
    const { rmsDb, correlation } = stereoLevels(out, 0.2 * RATE);
    if (fresh()) line.textContent = `RMS ${rmsDb.map((v) => `${v.toFixed(1)}`).join(' and ')} dBFS (left and right), correlation ${correlation.toFixed(2)}`;
  });
}
