/** @jsxImportSource defuss */
/** A recorder's markup (plans/2026-12-09_17-05_recorders.md R2 to R14): the transport bar, the input chart at the left
 * (Select file… in its middle while it has no take, and a drop target), the recording at the right under its ruler
 * with Download and Clear above it, a zoom group on each chart, and a status line. Markup only; recorder.ts gives it
 * behaviour, so a card and a patch window show the same recorder.
 * VERIFIED: e2e/docs.ts drives every control. */

const icon = (name: string) => <i data-lucide={name} aria-hidden="true"></i>;

const Zoom = ({ what }: { what: string }) => (
  <div class="dap-recorder-zoom" role="group" aria-label={`Zoom the ${what}`}>
    <button class="btn" data-variant="ghost" data-size="icon-sm" type="button" data-rec-zoom="out" aria-label="Zoom out" title="Zoom out">{icon('zoom-out')}</button>
    <button class="btn" data-variant="ghost" data-size="icon-sm" type="button" data-rec-zoom="in" aria-label="Zoom in" title="Zoom in (down to single samples)">{icon('zoom-in')}</button>
    <button class="btn" data-variant="ghost" data-size="icon-sm" type="button" data-rec-zoom="fit" aria-label="Whole take" title="Whole take">{icon('move-horizontal')}</button>
  </div>
);

const Toggle = ({ name, text, glyph, title }: { name: string; text: string; glyph: string; title: string }) => (
  <button class="btn" data-variant="ghost" data-size="sm" type="button" {...{ [`data-rec-${name}`]: true }} aria-pressed="false" title={title}>{icon(glyph)} {text}</button>
);

export function RecorderPanel({ kind }: { kind: 'sample' | 'midi' }) {
  const file = kind === 'midi' ? 'MIDI file' : 'WAV file';
  return (
    <div class="dap-recorder" data-recorder={kind}>
      <div class="dap-recorder-bar" role="toolbar" aria-label="Transport">
        <button class="btn" data-variant="outline" data-size="sm" type="button" data-rec-record aria-pressed="false" title="Record; again to pause. Onto a recording it adds from the playhead (overdub)">{icon('circle')} Record</button>
        <button class="btn" data-variant="outline" data-size="sm" type="button" data-rec-play aria-pressed="false" disabled>
          <span data-rec-icon-play>{icon('play')}</span><span data-rec-icon-pause hidden>{icon('pause')}</span> <span data-rec-play-text>Play</span>
        </button>
        <button class="btn" data-variant="outline" data-size="sm" type="button" data-rec-stop disabled title="Stop recording and playback; the playhead goes back to where they started">{icon('square')} Stop</button>
        <span class="dap-recorder-gap"></span>
        <Toggle name="loop" text="Loop" glyph="repeat" title="Play the recording, or its loop region, again and again" />
        <Toggle name="reverse" text="Reverse" glyph="arrow-left-right" title="Play backwards" />
        <Toggle name="positional" text="Position" glyph="crosshair" title="Each pass starts where the position knob, and the cables on it, say (a share of the recording or its loop region)" />
      </div>
      <div class="dap-recorder-charts">
        <figure class="dap-recorder-chart" data-rec-chart="input">
          <figcaption>Input</figcaption>
          <div class="dap-recorder-plot">
            <canvas aria-label="The input of the take, newest at the right"></canvas>
            <div class="dap-recorder-empty" data-rec-empty>
              <button class="btn" data-variant="outline" data-size="sm" type="button" data-rec-file>{icon('file-up')} Select file…</button>
              <span>or drop a {file} here</span>
              <input type="file" data-rec-input hidden />
            </div>
            <Zoom what="input" />
          </div>
        </figure>
        <figure class="dap-recorder-chart" data-rec-chart="store">
          <figcaption>
            <span>Recording</span>
            <span class="dap-recorder-actions">
              <button class="btn" data-variant="ghost" data-size="sm" type="button" data-rec-download disabled title={`Download the recording as a ${file}`}>{icon('download')} Download</button>
              <button class="btn" data-variant="ghost" data-size="sm" type="button" data-rec-clear hidden title="Empty the recording">{icon('trash-2')} Clear</button>
            </span>
          </figcaption>
          <div class="dap-recorder-plot">
            <canvas aria-label="The recording under its timeline: a click sets the playhead, a drag on the ruler sets the loop region, a double click on it clears the region"></canvas>
            <Zoom what="recording" />
          </div>
        </figure>
      </div>
      <output class="dap-status" data-rec-status aria-live="polite"></output>
    </div>
  );
}
