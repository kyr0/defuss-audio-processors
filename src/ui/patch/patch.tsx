/** @jsxImportSource defuss */
/** A patch editor's markup (plans/2026-12-09_02-10_patch-components-param-cables.md R4, requested 2026-12-09): the bar
 * (Play, Add module, Patches, undo, redo, full screen), defuss-shadcn's workflow canvas with its zoom and fit controls,
 * the status line, the module palette, the patches panel (save under a name, open, delete, import, export), the
 * parameter cable panel and the canvas's context menu (defuss-shadcn's: the palette on the canvas, Details and Delete on
 * a module, Delete on a cable). Markup only: mountPatch (editor.ts) gives it its behaviour, so an app renders it on its server or in the
 * page. Icons are defuss-shadcn's `<i data-lucide>` placeholders, which the app's lucide fills in.
 * VERIFIED: e2e/docs.ts drives every control of the hero's patch, which this component renders. */

export interface PatchEditorViewProps {
  /** The id prefix of the editor's parts: `${id}-flow`, `${id}-palette`, `${id}-files`, `${id}-menu`. */
  id: string;
  title: string;
  /** The status line before anything plays. */
  hint?: string;
  /** The palette's module paths, as the workflow's outlet filters them (default: effects, filters, utilities,
   * modulators, analysis, recorders, and the MIDI input and output). */
  types?: string;
}

/** Attributes defuss's JSX types do not list yet (the popover API). */
const attrs = (a: Record<string, string>) => a as object;
const icon = (name: string) => <i data-lucide={name} aria-hidden="true"></i>;
const tool = (flow: string, action: string, text: string, name: string) =>
  <button class="btn" data-variant="ghost" data-size="icon" type="button" data-workflow-for={flow} data-workflow-action={action} aria-label={text} title={text}>{icon(name)}</button>;

export function PatchEditorView({ id, title, hint = 'Play runs the patch on your default input. Double-click a module, or press Details, for its controls; drag from a port to cable; double-click a cable, or drag it off its input, to remove it; right-click for more.', types = 'effects/* filters/* utilities/* modulators/* producers/* analysis/* recorders/* patch/midi-*' }: PatchEditorViewProps) {
  const flow = `${id}-flow`, palette = `${id}-palette`, files = `${id}-files`, menu = `${id}-menu`;
  return (
    <div class="dap-rig" id={id} role="region" aria-labelledby={`${id}-title`}>
      <div class="dap-rig-bar">
        <h2 class="dap-rig-title" id={`${id}-title`} data-patch-title>{title}</h2>
        <button class="btn" data-size="sm" type="button" data-rig-play aria-pressed="false">{icon('play')} <span>Play</span></button>
        <button class="btn" data-variant="outline" data-size="sm" type="button" {...attrs({ popovertarget: palette })} data-rig-add>{icon('plus')} Add module</button>
        <button class="btn" data-variant="outline" data-size="sm" type="button" {...attrs({ popovertarget: files })} data-patch-files-open>{icon('folder-open')} Patches</button>
        <span class="dap-rig-tools">
          {tool(flow, 'undo', 'Undo', 'undo-2')}
          {tool(flow, 'redo', 'Redo', 'redo-2')}
          <button class="btn" data-variant="ghost" data-size="icon" type="button" data-patch-fullscreen aria-pressed="false" aria-label="Full screen" title="Full screen">{icon('maximize')}</button>
        </span>
      </div>
      <div class="dap-patch-canvas" data-context-menu={menu}>
        <div class="workflow" id={flow} aria-label={`${title}: the input, the modules and the output`} data-minimap="none"></div>
        <div class="dap-patch-cable card" data-patch-cable hidden role="group" aria-label="Parameter cable">
          <p class="dap-patch-cable-head"><b data-patch-cable-title>Parameter cable</b><button class="btn" data-variant="ghost" data-size="icon-sm" type="button" data-patch-cable-close aria-label="Close" title="Close">{icon('x')}</button></p>
          <div class="dap-patch-cable-rows" data-patch-cable-rows></div>
          <button class="btn" data-variant="outline" data-size="sm" type="button" data-patch-cable-add>{icon('plus')} Parameter</button>
        </div>
      </div>
      <p class="dap-rig-status" data-rig-status aria-live="polite">{hint}</p>
      <aside class="dap-rig-palette" id={palette} {...attrs({ popover: '' })} data-workflow-for={flow} data-workflow-outlet="palette" data-workflow-types={types} aria-label="Add a module"></aside>
      <div class="context-menu dap-patch-menu" id={menu} {...attrs({ popover: '' })} aria-label="Patch actions" data-patch-menu>
        <div class="dap-patch-menu-items" data-patch-menu-items hidden></div>
        <div class="dap-patch-menu-add" data-workflow-for={flow} data-workflow-outlet="palette" data-workflow-types={types} aria-label="Add a module here"></div>
      </div>
      <aside class="dap-patch-files card" id={files} {...attrs({ popover: '' })} aria-label="Patches" data-patch-files>
        <form class="dap-patch-save" data-patch-save>
          <label class="label" for={`${id}-name`}>Save as</label>
          <div class="dap-patch-row">
            <input class="input" data-size="sm" id={`${id}-name`} name="name" required maxlength={80} autocomplete="off" placeholder="Patch name" data-patch-name />
            <button class="btn" data-size="sm" type="submit">{icon('save')} Save</button>
          </div>
        </form>
        <p class="label">Saved in this browser</p>
        <ul class="dap-patch-list" data-patch-list><li class="dap-patch-empty">None yet.</li></ul>
        <div class="dap-patch-row">
          <button class="btn" data-variant="outline" data-size="sm" type="button" data-patch-export>{icon('download')} Export</button>
          <button class="btn" data-variant="outline" data-size="sm" type="button" data-patch-export-rack title="Save the patch as a rack file (.drack) to render it headless">{icon('download')} Export rack</button>
          <label class="btn" data-variant="outline" data-size="sm">{icon('upload')} Import<input type="file" accept=".dpatch,.dson,application/json" hidden data-patch-import /></label>
        </div>
      </aside>
    </div>
  );
}
