/** @jsxImportSource defuss */
/** The key tool's view: the key profile and the chroma (moved from site/catalog.ts on 2026-12-09). Its host is site/tool-card.ts, which runs the tool and writes
 * the readouts. VERIFIED: e2e/docs.ts runs its card. */
import { detectKey } from '../../analysis/key_detect.ts';
import { OptionSelect } from '../options.tsx';

export const tool = detectKey;
export const Controls = ({ id }: { id: string }) => [
  <OptionSelect id={id} name="profile" title="profile" options={[['edma', 'EDMA (EDM)'], ['bgate', 'BGATE'], ['krumhansl', 'Krumhansl-Kessler'], ['temperley', 'Temperley']]} selected="edma" />,
  <OptionSelect id={id} name="chroma" title="chroma" options={[['fusion', 'fusion'], ['nnls', 'NNLS'], ['peak', 'peak']]} selected="fusion" />,
];
