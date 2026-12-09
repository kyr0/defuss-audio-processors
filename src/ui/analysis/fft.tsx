/** @jsxImportSource defuss */
/** The FFT tool's view: its size (moved from site/catalog.ts on 2026-12-09). Its host is site/tool-card.ts, which runs the tool and writes
 * the readouts. VERIFIED: e2e/docs.ts runs its card. */
import { create } from '../../analysis/fft.ts';
import { OptionSelect } from '../options.tsx';

export const tool = create;
export const Controls = ({ id }: { id: string }) => <OptionSelect id={id} name="size" title="size" options={['512', '1024', '2048', '4096', '8192'].map((v) => [v, v] as const)} selected="2048" />;
