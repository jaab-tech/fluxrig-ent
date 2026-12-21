import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router';

import { api, describeError } from '../api/client';
import type { components } from '../api/schema';
import { ErrorBanner } from '../components/ErrorBanner';
import { dateTime } from '../components/time';

export type GearState = components['schemas']['gearctl.Gear'];
type Action = 'pause' | 'resume' | 'restart';

// How often the states of the gears are read again while a panel shows them.
export const GEAR_STATES_EVERY_MS = 15_000;

const LABEL: Record<Action, string> = { pause: 'Pause', resume: 'Resume', restart: 'Restart' };

const WHAT: Record<Action, (gear: string) => string> = {
  pause: (g) =>
    `Pause ${g}: it stops taking messages. A message from a bus wire waits in its stream. A message from a wire inside the Rack waits in the lane, and a sender that finds the lane full fails after its send timeout.`,
  resume: (g) => `Resume ${g}: the Rack starts a new instance with the configuration of the scenario, and the messages that waited reach it.`,
  restart: (g) => `Restart ${g}: the Rack stops it and starts a new instance with the configuration of the scenario.`,
};

const MEMORY = 'What the gear keeps only in memory, such as a pending correlation, does not survive.';

// GearStates are the gears of each Rack, by Rack and by gear name. A Rack that
// did not answer, or a Mixer without the route, is absent.
export type GearStates = Map<string, Map<string, GearState>>;

// useGearStates reads the gears of the Racks named, again every everyMs and
// when reload is called.
export function useGearStates(racks: string[], everyMs = GEAR_STATES_EVERY_MS): { gears: GearStates; reload: () => void } {
  const [gears, setGears] = useState<GearStates>(new Map());
  const [tick, setTick] = useState(0);
  const reload = useCallback(() => setTick((t) => t + 1), []);
  const key = [...racks].sort().join('|');
  useEffect(() => {
    const names = key ? key.split('|') : [];
    if (names.length === 0) return;
    let live = true;
    const read = async () => {
      const out: GearStates = new Map();
      await Promise.all(
        names.map(async (rack) => {
          const r = await api.GET('/racks/{rack}/gears', { params: { path: { rack } } }).catch(() => null);
          if (r?.data) out.set(rack, new Map((r.data.gears ?? []).filter((g) => g.gear).map((g) => [g.gear!, g])));
        }),
      );
      if (live) setGears(out);
    };
    void read();
    const timer = setInterval(() => void read(), everyMs);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [key, everyMs, tick]);
  return { gears, reload };
}

const SVG_NS = 'http://www.w3.org/2000/svg';
const PAUSED = { width: 40, height: 12, inset: 4 };

// drawPaused marks each paused gear with a badge in its top left corner. It
// moves nothing, and draws again over the same drawing.
export function drawPaused(svg: SVGSVGElement, info: Map<string, { kind: string; name: string; gear?: string; rack?: string }>, gears: GearStates): void {
  svg.querySelectorAll('.calm-paused-mark').forEach((el) => el.remove());
  for (const g of Array.from(svg.querySelectorAll<SVGGElement>('g.calm-node[data-node-id]'))) {
    const node = info.get(g.getAttribute('data-node-id') ?? '');
    if (node?.kind !== 'gear' || !node.rack) continue;
    const st = gears.get(node.rack)?.get(node.gear ?? node.name);
    const paused = st?.state === 'paused';
    g.classList.toggle('calm-paused', paused);
    const rect = g.querySelector(':scope > rect');
    if (!paused || !rect || !st) continue;
    const x = Number(rect.getAttribute('x') ?? 0) + PAUSED.inset;
    const y = Number(rect.getAttribute('y') ?? 0) + PAUSED.inset;
    const badge = document.createElementNS(SVG_NS, 'g');
    badge.setAttribute('class', 'calm-paused-mark');
    const title = document.createElementNS(SVG_NS, 'title');
    title.textContent = stateText(st);
    const pill = document.createElementNS(SVG_NS, 'rect');
    for (const [k, v] of Object.entries({ x, y, width: PAUSED.width, height: PAUSED.height, rx: PAUSED.height / 2, fill: '#b45309', stroke: '#fffbeb', 'stroke-width': 1 }))
      pill.setAttribute(k, String(v));
    const text = document.createElementNS(SVG_NS, 'text');
    for (const [k, v] of Object.entries({ x: x + PAUSED.width / 2, y: y + PAUSED.height / 2, 'text-anchor': 'middle', 'dominant-baseline': 'central', 'font-size': 8, 'font-weight': 700, fill: '#fffbeb' }))
      text.setAttribute(k, String(v));
    text.textContent = 'PAUSED';
    badge.append(title, pill, text);
    g.append(badge);
  }
}

// stateText says whether a gear runs, and who changed that, when and why.
export function stateText(g: GearState): string {
  const who = g.by ? ` by ${g.by}` : '';
  const when = g.since ? ` on ${dateTime(g.since)}` : '';
  const why = g.reason ? `: ${g.reason}` : '';
  if (g.state === 'paused') return `Paused${who}${when}${why}${g.error ? `. The last start failed: ${g.error}` : ''}`;
  if (g.since) return `Running, started again${who}${when}${why}`;
  return 'Running since the scenario applied';
}

type Encoding = 'hex' | 'text' | 'data';

// injectBody builds the request: the payload as hex or text, or the decoded
// fields as JSON. It gives an error text for input it cannot send.
export function injectBody(encoding: Encoding, input: string): { body?: components['schemas']['api.InjectRequest']; error?: string } {
  if (encoding === 'hex') {
    const hex = input.replace(/\s+/g, '');
    if (hex === '' || hex.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(hex)) return { error: 'Write the payload as pairs of hex digits.' };
    return { body: { payload_hex: hex } };
  }
  if (encoding === 'text') return input === '' ? { error: 'Write the payload.' } : { body: { payload_text: input } };
  try {
    const data: unknown = JSON.parse(input);
    if (!data || typeof data !== 'object' || Array.isArray(data)) return { error: 'Write the fields as a JSON object.' };
    return { body: { data: data as Record<string, unknown> } };
  } catch {
    return { error: 'The fields are not valid JSON.' };
  }
}

function ActionDialog({ action, gear, busy, onConfirm, onCancel }: { action: Action; gear: string; busy: boolean; onConfirm: (reason: string) => void; onCancel: () => void }) {
  const [reason, setReason] = useState('');
  return (
    <div className="modal modal-open" role="dialog" aria-modal="true" aria-label={`${LABEL[action]} ${gear}`}>
      <div className="modal-box flex flex-col gap-3">
        <h2 className="text-lg font-semibold">
          {LABEL[action]} {gear}?
        </h2>
        <p>{WHAT[action](gear)}</p>
        {action !== 'pause' ? <p className="text-sm text-base-content/70">{MEMORY}</p> : null}
        <label className="flex flex-col gap-1 text-sm">
          Why (optional, kept in the audit trail)
          <input className="input input-bordered input-sm" maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />
        </label>
        <div className="modal-action">
          <button type="button" className="btn btn-ghost" onClick={onCancel} disabled={busy}>
            Cancel
          </button>
          <button type="button" className={`btn ${action === 'pause' ? 'btn-warning' : 'btn-primary'}`} onClick={() => onConfirm(reason.trim())} disabled={busy}>
            {LABEL[action]}
          </button>
        </div>
      </div>
    </div>
  );
}

function InjectDialog({
  rack,
  gear,
  inputs,
  onDone,
  onCancel,
}: {
  rack: string;
  gear: string;
  inputs: string[];
  onDone: (text: string, fluxId?: string) => void;
  onCancel: () => void;
}) {
  const [port, setPort] = useState(inputs[0] ?? '');
  const [encoding, setEncoding] = useState<Encoding>('hex');
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function send() {
    const built = injectBody(encoding, input);
    if (!built.body) {
      setError(built.error ?? 'The message cannot be sent.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const { data, error: refusal, response } = await api.POST('/racks/{rack}/gears/{gear}/ports/{port}/inject', {
        params: { path: { rack, gear, port } },
        body: built.body,
      });
      setBusy(false);
      if (!response.ok) {
        setError(describeError(refusal, `The Mixer refused the message (${response.status}).`));
        return;
      }
      onDone(`${gear} processed the message on ${port}.`, data?.flux_id);
    } catch {
      setBusy(false);
      setError('The Mixer cannot be reached.');
    }
  }

  return (
    <div className="modal modal-open" role="dialog" aria-modal="true" aria-label={`Inject a message into ${gear}`}>
      <div className="modal-box flex max-w-2xl flex-col gap-3">
        <h2 className="text-lg font-semibold">Inject a message into {gear}</h2>
        <p className="text-sm">
          The Rack hands it to the port as a wire would, and answers once the gear has processed it. What the gear emits goes on through the scenario: a request
          injected into a switch reaches the next party. The message is marked flux.injected, and the audit trail records its size and SHA-256.
        </p>
        <div className="flex flex-wrap gap-3">
          <label className="flex items-center gap-2 text-sm">
            Port
            <select aria-label="Port" className="select select-bordered select-sm w-auto font-mono" value={port} onChange={(e) => setPort(e.target.value)}>
              {inputs.map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </select>
          </label>
          <div className="join" role="group" aria-label="What to write">
            {(
              [
                ['hex', 'Payload in hex'],
                ['text', 'Payload as text'],
                ['data', 'Fields as JSON'],
              ] as const
            ).map(([e, l]) => (
              <button key={e} type="button" className={`btn btn-sm join-item ${encoding === e ? 'btn-active' : ''}`} aria-pressed={encoding === e} onClick={() => setEncoding(e)}>
                {l}
              </button>
            ))}
          </div>
        </div>
        <textarea
          aria-label="Message"
          className="textarea textarea-bordered font-mono text-xs"
          rows={6}
          spellCheck={false}
          placeholder={encoding === 'hex' ? '0800 8220 0000 0000 0000 ...' : ''}
          value={input}
          onChange={(e) => setInput(e.target.value)}
        />
        {encoding === 'data' ? (
          <p className="text-xs text-base-content/70">The fields as the gear before this port emits them, for a gear that takes decoded messages.</p>
        ) : null}
        {error ? <ErrorBanner message={error} /> : null}
        <div className="modal-action">
          <button type="button" className="btn btn-ghost" onClick={onCancel} disabled={busy}>
            Cancel
          </button>
          <button type="button" className="btn btn-primary" onClick={() => void send()} disabled={busy || !port}>
            Inject
          </button>
        </div>
      </div>
    </div>
  );
}

// GearControl shows whether a gear runs, and lets a writer pause, resume or
// restart it, or inject a message into one of its input ports.
export function GearControl({ rack, gear, state, canWrite, onChanged }: { rack: string; gear: string; state?: GearState; canWrite: boolean; onChanged: () => void }) {
  const [asking, setAsking] = useState<Action | null>(null);
  const [injecting, setInjecting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string; fluxId?: string } | null>(null);
  if (!state) return null;
  const paused = state.state === 'paused';

  async function run(action: Action, reason: string) {
    setBusy(true);
    let failure: string | null = null;
    try {
      const { error, response } = await api.POST('/racks/{rack}/gears/{gear}/{action}', { params: { path: { rack, gear, action } }, body: { reason } });
      if (!response.ok) failure = describeError(error, `The Mixer refused it (${response.status}).`);
    } catch {
      failure = 'The Mixer cannot be reached.';
    }
    setBusy(false);
    setAsking(null);
    const done = { pause: 'Paused', resume: 'Resumed', restart: 'Restarted' }[action];
    setResult(failure ? { ok: false, text: failure } : { ok: true, text: `${done} ${gear}.` });
    onChanged();
  }

  const inputs = state.inputs ?? [];
  return (
    <div className="flex flex-col gap-2" aria-label="Gear state" role="group">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className={`badge badge-sm ${paused ? 'badge-warning' : 'badge-success'}`}>{paused ? 'paused' : 'running'}</span>
        <span className="text-base-content/70">{stateText(state)}</span>
        {(state.restarts ?? 0) > 0 ? <span className="text-xs text-base-content/60">{state.restarts} {state.restarts === 1 ? 'start' : 'starts'} after the first</span> : null}
      </div>
      {canWrite ? (
        <div className="flex flex-wrap gap-2">
          {paused ? (
            <button type="button" className="btn btn-sm btn-outline" onClick={() => setAsking('resume')} disabled={busy}>
              Resume
            </button>
          ) : (
            <button type="button" className="btn btn-sm btn-outline btn-warning" onClick={() => setAsking('pause')} disabled={busy}>
              Pause
            </button>
          )}
          <button type="button" className="btn btn-sm btn-outline" onClick={() => setAsking('restart')} disabled={busy}>
            Restart
          </button>
          {inputs.length > 0 ? (
            <button
              type="button"
              className="btn btn-sm btn-outline"
              onClick={() => setInjecting(true)}
              disabled={busy || paused}
              title={paused ? 'A paused gear takes no message: resume it first.' : undefined}
            >
              Inject a message
            </button>
          ) : null}
        </div>
      ) : null}
      {result ? (
        result.ok ? (
          <div role="status" className="alert alert-success text-sm">
            <span>
              {result.text}
              {result.fluxId ? (
                <>
                  {' '}
                  Flux ID <span className="font-mono">{result.fluxId}</span>.{' '}
                  <Link className="link" to={`/logs?msg=${encodeURIComponent(result.fluxId)}`}>
                    Its log lines
                  </Link>
                </>
              ) : null}
            </span>
          </div>
        ) : (
          <ErrorBanner message={result.text} />
        )
      ) : null}
      {asking ? <ActionDialog action={asking} gear={gear} busy={busy} onConfirm={(reason) => void run(asking, reason)} onCancel={() => setAsking(null)} /> : null}
      {injecting ? (
        <InjectDialog
          rack={rack}
          gear={gear}
          inputs={inputs}
          onCancel={() => setInjecting(false)}
          onDone={(text, fluxId) => {
            setInjecting(false);
            setResult({ ok: true, text, fluxId });
          }}
        />
      ) : null}
    </div>
  );
}
