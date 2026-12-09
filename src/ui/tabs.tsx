/** @jsxImportSource defuss */
/** Tabs over a view's groups of controls (src/ui/layouts.ts titles): one group shows at a time, the first at start;
 * bind.ts shows the group of the tab pressed (moved from site/catalog.ts on 2026-12-09). Markup only.
 * VERIFIED: e2e/docs.ts clicks the equalizer's tabs on its card and in a rig window and finds the tab's group shown. */
export const Tabs = ({ label, titles }: { label: string; titles: readonly string[] }) => (
  <div class="toggle-group dap-band-select" role="group" aria-label={label} data-type="single" data-variant="outline" data-size="sm" data-band-select>
    {titles.map((t, k) => <button class="toggle" type="button" aria-pressed={String(k === 0)} value={t}>{t}</button>)}
  </div>
);
