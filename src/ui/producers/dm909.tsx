/** @jsxImportSource defuss */
/** The DM-909's view: the defuss-drum-machine package's face for it (defuss-drum-machine/dap/ui), its voice strips with
 * their knobs and pads that strike each instrument, in this package's card and window. Its knobs and switches carry
 * their parameters and its pads their triggers, so the view's binder (bind.ts) sets and sends them as for any module;
 * this package's rack shows none of them (config.ts FACED). Its styles are the package's
 * (defuss-drum-machine/dap/ui.css), which the page loads.
 * VERIFIED: e2e/docs.ts strikes a pad on its card and opens its window in the patch editor. */
import { figures909 } from 'defuss-drum-machine/dap/ui';
import { dm909 } from '../../producers/dm909.ts';
import { Raw } from '../module-view.tsx';

export const processor = dm909;

export const Figures = ({ id }: { id: string }) => <Raw html={figures909(id)} />;
