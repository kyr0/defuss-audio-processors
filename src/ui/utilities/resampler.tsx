/** @jsxImportSource defuss */
/** The resampler's view: the target rate and the quality (moved from site/catalog.ts on 2026-12-09). Its host is site/tool-card.ts, which runs the tool and writes
 * the readouts. VERIFIED: e2e/docs.ts runs its card. */
import { resample } from '../../utilities/resampler.ts';
import { OptionSelect } from '../options.tsx';

export const tool = resample;
export const Controls = ({ id }: { id: string }) => [
  <OptionSelect id={id} name="rate" title="target rate" options={['8000', '11025', '16000', '22050', '32000', '44100', '96000'].map((v) => [v, `${Number(v) / 1000} kHz`] as const)} selected="11025" />,
  <OptionSelect id={id} name="quality" title="quality" options={[['high', 'high'], ['fast', 'fast']]} selected="high" />,
];
