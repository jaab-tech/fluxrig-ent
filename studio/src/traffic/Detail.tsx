import { Fragment, useState } from 'react';
import { Link } from 'react-router';

import { When } from '../components/time';
import { PLUGINS } from '../plugins';
import { when } from '../runs/format';
import { diagLines, fieldLabel, gap, hexRows, roundTrip, type Pairs, type TrafficField, type TrafficHop, type TrafficRecord, type Tracked } from './data';
import { handOff, heldOf, messagePath, scenarioPath } from './handoff';
import { head, type HeadPart } from './header';
import { Chevron, CopyButton, Section, SUMMARY } from './Section';
import { outsideClosedSet, partSpans, positionText, ruleFor, useSpec, valuesFor, type FieldSemantics, type SpecSemantics, type ValueSet } from './spec';

export function title(rec: TrafficRecord): string {
  if (rec.error) return 'Not read';
  if (rec.mti) return `${rec.mti}${rec.mti_name ? ` ${rec.mti_name}` : ''}`;
  // A gear that knows no spec gives no message type: the end of the id tells
  // the messages apart.
  return rec.protocol || `Message …${rec.msg_id.slice(-8)}`;
}

const fieldKey = (f: TrafficField) => `${f.id}.${f.sub ?? ''}`;

// Detail is one message with everything its spec says about it: what the
// message is and which messages relate to it, each field with its usage in this
// message, its allowed values and its parts, and what the spec expects that is
// not there. Beside the list it scrolls on its own and links to a page of the
// message; on that page (whole) it takes the room it needs. With onExpand it
// offers to show the message as that page does, in place of the list.
export function Detail({
  t,
  pairing,
  onSelect,
  whole = false,
  onExpand,
  decoded,
}: {
  t: Tracked;
  pairing: Pairs;
  onSelect: (seq: number) => void;
  whole?: boolean;
  onExpand?: () => void;
  // decoded is a message read outside any gear, such as by a plug-in that
  // reads a frame it is given: it has no gear, Rack, time or reply to show.
  // partial says the spec read only part of it, so the fields after the
  // failure are unknown, not missing.
  decoded?: { partial: boolean };
}) {
  const { rec } = t;
  const spec = useSpec(rec.named ? rec.spec_hash : undefined);
  const [chosen, setChosen] = useState<string | null>(null);
  const request = pairing.requestOf.get(rec.msg_id);
  const replies = pairing.replyOf.get(rec.msg_id) ?? [];
  const msg = rec.mti ? spec?.messages?.[rec.mti] : undefined;
  const fields = rec.fields ?? [];
  const present = new Set(fields.map((f) => f.id));
  // A rule with a condition applies only when the condition holds, which the
  // Studio does not evaluate: those are listed with their condition, not
  // reported as missing.
  const judged = decoded?.partial ? [] : (msg?.fields ?? []);
  const expected = judged.filter((m) => m.usage === 'mandatory' && !m.when && !present.has(m.de));
  const conditional = judged.filter((m) => m.usage === 'mandatory' && m.when && !present.has(m.de));
  const forbidden = (msg?.fields ?? []).filter((m) => m.usage === 'forbidden' && !m.when && present.has(m.de));
  const selectedField = fields.find((f) => fieldKey(f) === chosen);
  const mtiName = (code: string) => (spec?.messages[code]?.name ? `${code} ${spec.messages[code].name}` : code);

  return (
    <article
      aria-label="Message"
      className={`flex flex-col gap-2 rounded border border-base-300 p-3 print:border-0 print:p-0 ${whole ? '' : 'lg:sticky lg:top-0 lg:max-h-[calc(100vh-9rem)] lg:overflow-auto'}`}
    >
      <div className="flex flex-wrap items-start gap-2">
        <h2 className="font-semibold">{title(rec)}</h2>
        <span className="ml-auto print:hidden">
          <CopyButton name="record" text={() => JSON.stringify(rec, null, 2)} />
        </span>
        {onExpand ? (
          <button
            type="button"
            className="btn btn-ghost btn-xs print:hidden"
            title="Read this message as its own page shows it; the list keeps receiving"
            onClick={onExpand}
          >
            Expand
          </button>
        ) : null}
        {whole ? null : (
          <Link
            to={messagePath(rec)}
            target="_blank"
            rel="noopener"
            className="btn btn-ghost btn-xs"
            title="Read this message on a page of its own, in a new tab"
            onClick={() => handOff(heldOf(rec, pairing))}
          >
            Open in a new tab
          </Link>
        )}
      </div>
      {msg?.meaning ? <p className="text-sm">{msg.meaning}</p> : null}
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
        {decoded ? null : (
          <>
            <dt className="text-base-content/70">Gear</dt>
            <dd>
              {rec.gear}, {rec.direction === 'in' ? 'received on' : 'emitted on'} {rec.port}
            </dd>
            <dt className="text-base-content/70">Rack</dt>
            <dd>{rec.rack}</dd>
            <dt className="text-base-content/70">Time</dt>
            <dd>
              <When at={rec.time} />
            </dd>
            <dt className="text-base-content/70">Message ID</dt>
            <dd className="font-mono text-xs break-all">{rec.msg_id}</dd>
          </>
        )}
        {rec.made ? (
          <>
            <dt className="text-base-content/70">Made</dt>
            <dd>
              <When at={rec.made} />
            </dd>
          </>
        ) : null}
        {rec.ref_id ? (
          <>
            <dt className="text-base-content/70">Refers to</dt>
            <dd className="font-mono text-xs break-all">{rec.ref_id}</dd>
          </>
        ) : null}
        {rec.trace_id ? (
          <>
            <dt className="text-base-content/70">Trace</dt>
            <dd className="font-mono text-xs break-all">{rec.trace_id}</dd>
          </>
        ) : null}
        {rec.src_gear ? (
          <>
            <dt className="text-base-content/70">Source gear</dt>
            <dd className="font-mono text-xs break-all">{rec.src_gear}</dd>
          </>
        ) : null}
        {rec.flags ? (
          <>
            <dt className="text-base-content/70">Flags</dt>
            <dd className="font-mono text-xs">0x{rec.flags.toString(16)}</dd>
          </>
        ) : null}
        {rec.path?.length ? (
          <>
            <dt className="text-base-content/70">Path</dt>
            <dd className="flex flex-wrap items-baseline gap-x-1">
              {rec.path.map((h, i) => (
                <span key={`${i}-${h.gear_id}`} className="font-mono text-xs" title={`${h.gear_id}${h.port_id ? ` ${h.port_id}` : ''}\n${when(h.at)}`}>
                  {i > 0 ? '→ ' : ''}
                  {hopName(h)}
                </span>
              ))}
              <a href="#path" className="link text-xs">
                times
              </a>
            </dd>
          </>
        ) : null}
        {!decoded && (rec.scenario_urn || whole) ? (
          <>
            <dt className="text-base-content/70">Scenario</dt>
            <dd>
              {rec.scenario_urn ? (
                <Link className="link" to={scenarioPath(rec.scenario_urn)} title="The version of the scenario that ran when the Rack saw the message">
                  {rec.scenario_urn}
                </Link>
              ) : (
                <span className="text-base-content/70">The record does not name it: the Rack runs an earlier release.</span>
              )}
            </dd>
          </>
        ) : null}
        {rec.spec_id ? (
          <>
            <dt className="text-base-content/70">Spec</dt>
            <dd>
              {decoded ? (
                <span>
                  {rec.spec_id} {rec.spec_version}
                </span>
              ) : (
                <Link
                  className="link"
                  to={`/spec/${encodeURIComponent(rec.gear)}`}
                  title={`The protocol reference of the spec that ${rec.gear} uses now`}
                >
                  {rec.spec_id} {rec.spec_version}
                </Link>
              )}
              {whole && rec.spec_hash ? (
                <span className="block font-mono text-xs break-all text-base-content/70" title="The hash of the spec bytes that decoded the message">
                  {rec.spec_hash}
                </span>
              ) : null}
            </dd>
          </>
        ) : null}
        {msg?.flow ? (
          <>
            <dt className="text-base-content/70">Flow</dt>
            <dd>
              {msg.flow === 'request' ? 'A request' : msg.flow === 'response' ? 'A response' : msg.flow}
              {msg.pairs_with ? `, paired with ${mtiName(msg.pairs_with)}` : ''}
            </dd>
          </>
        ) : null}
        {msg?.transitions?.length ? (
          <>
            <dt className="text-base-content/70">May be followed by</dt>
            <dd>{msg.transitions.map(mtiName).join(', ')}</dd>
          </>
        ) : null}
        {rec.key ? (
          <>
            <dt className="text-base-content/70">Key</dt>
            <dd>
              <span className="font-mono">{rec.key}</span>
              {spec?.correlate_on?.length ? <span className="text-base-content/70"> ({spec.correlate_on.join(', ')})</span> : null}
            </dd>
          </>
        ) : null}
        {rec.request_id ? (
          <>
            <dt className="text-base-content/70">Answers</dt>
            <dd>
              {request ? (
                <button type="button" className="link" onClick={() => onSelect(request.seq)}>
                  {title(request.rec)}
                </button>
              ) : (
                'a request the browser no longer keeps'
              )}
              , after {roundTrip(rec.round_trip_us)}
            </dd>
          </>
        ) : null}
        {replies.length > 0 ? (
          <>
            <dt className="text-base-content/70">Answered by</dt>
            <dd className="flex flex-wrap gap-2">
              {replies.map((r) => (
                <button key={r.seq} type="button" className="link" onClick={() => onSelect(r.seq)}>
                  {title(r.rec)} after {roundTrip(r.rec.round_trip_us)}
                </button>
              ))}
            </dd>
          </>
        ) : !decoded && rec.flow === 'request' && msg?.pairs_with ? (
          <>
            <dt className="text-base-content/70">Answered by</dt>
            <dd className="text-base-content/70">No {mtiName(msg.pairs_with)} seen yet.</dd>
          </>
        ) : null}
      </dl>
      {rec.error ? (
        <div role="alert" className="alert alert-error py-2 text-sm">
          The gear could not read this message: {rec.error}
        </div>
      ) : null}
      {rec.truncated ? <p className="text-sm text-warning">The record was over rack.tap.max_record_bytes, so the Rack left out part of it.</p> : null}
      {!rec.named && fields.length > 0 ? (
        <p className="text-sm text-base-content/70">The spec of this message is not in the store, so the fields show their numbers only.</p>
      ) : null}
      {expected.length > 0 ? (
        <div role="alert" className="alert alert-warning py-2 text-sm">
          The spec makes these fields mandatory in {rec.mti}, and the message does not carry them:{' '}
          {expected.map((m) => `DE ${m.de}${m.name ? ` ${m.name}` : ''}`).join(', ')}.
        </div>
      ) : null}
      {conditional.length > 0 ? (
        <p className="text-sm text-base-content/70">
          Not carried, and mandatory only on a condition: {conditional.map((m) => `DE ${m.de}${m.name ? ` ${m.name}` : ''} (when ${m.when})`).join(', ')}.
        </p>
      ) : null}
      {forbidden.length > 0 ? (
        <div role="alert" className="alert alert-warning py-2 text-sm">
          The spec forbids these fields in {rec.mti}, and the message carries them: {forbidden.map((m) => `DE ${m.de}${m.name ? ` ${m.name}` : ''}`).join(', ')}.
        </div>
      ) : null}
      <Head parts={head(rec)} />
      {fields.length > 0 ? (
        <Section
          title="Fields"
          id="fields"
          plain={JSON.stringify(fields)}
          pretty={{
            text: JSON.stringify(fields, null, 2),
            node: (
              <table className="table table-xs" aria-label="Fields">
          <thead>
            <tr>
              <th>DE</th>
              <th>Field</th>
              <th>Value</th>
              <th>In this message</th>
            </tr>
          </thead>
          <tbody>
            {fields.map((f) => (
              <FieldRow
                key={fieldKey(f)}
                f={f}
                mti={rec.mti}
                spec={spec ?? undefined}
                selected={fieldKey(f) === chosen}
                onSelect={() => setChosen(fieldKey(f) === chosen ? null : fieldKey(f))}
              />
            ))}
          </tbody>
              </table>
            ),
          }}
        />
      ) : null}
      {selectedField && spec ? <AboutField f={selectedField} mti={rec.mti} spec={spec} /> : null}
      {rec.metadata && Object.keys(rec.metadata).length > 0 ? (
        <Section
          title="Metadata"
          plain={JSON.stringify(rec.metadata)}
          pretty={{
            text: JSON.stringify(rec.metadata, null, 2),
            node: (
          <table className="table table-xs" aria-label="Metadata">
            <tbody>
              {Object.entries(rec.metadata)
                .sort(([a], [b]) => a.localeCompare(b))
                .map(([k, v]) => (
                  <tr key={k}>
                    <td className="w-0 pr-6 font-mono whitespace-nowrap">{k}</td>
                    <td className="font-mono break-all">{v}</td>
                  </tr>
                ))}
            </tbody>
          </table>
            ),
          }}
        />
      ) : null}
      {rec.data !== undefined && rec.data !== null ? (
        <Section title="Payload" plain={JSON.stringify(rec.data)} pretty={{ text: JSON.stringify(rec.data, null, 2) }} />
      ) : rec.payload_withheld ? (
        <>
          <h3 className="text-sm font-semibold">Payload</h3>
          <p className="text-sm text-base-content/70">
            Hidden. {rec.gear} has no spec for its messages, so the Rack cannot tell which bytes are sensitive, such as a card number or a PIN block. It sends none of them.
          </p>
          <ul className="list-disc pl-5 text-sm text-base-content/70">
            <li>To read the fields, watch a port of a gear that decodes these messages with a spec. There, only the sensitive fields are masked.</li>
            <li>To read the payload here, watch this port with clear values on. The Rack sends them only when its rack.tap.allow_clear setting is on.</li>
          </ul>
        </>
      ) : null}
      {/* The raw frame is long and read less often than the fields, so it starts closed. Its summary says its size or why it is not there. */}
      {rec.raw_hex ? (
        <>
          <Section
            title="Raw frame"
            collapsible
            summary={`${Math.floor(rec.raw_hex.length / 2)} bytes`}
            plain={rec.raw_hex.toLowerCase()}
            pretty={{ text: hexRows(rec.raw_hex).map((r) => `${r.offset}  ${r.bytes.padEnd(47)}  ${r.text}`).join('\n') }}
          />
          {decoded ? null : <RecordActions rec={rec} />}
        </>
      ) : (
        <details className="group">
          <summary className={SUMMARY}>
            <Chevron />
            <h3 className="text-sm font-semibold">Raw frame</h3>
            <span className="text-xs text-base-content/70">not shown</span>
          </summary>
          <p className="mt-2 text-sm text-base-content/70">
            {rec.raw_withheld
              ? 'Withheld: the message carries a value the spec marks sensitive. A clear tap shows every raw frame.'
              : rec.payload_withheld
                ? 'Hidden with the payload. A tap with clear values shows it.'
                : 'This message carries no raw frame.'}
          </p>
        </details>
      )}
      <Envelope rec={rec} />
    </article>
  );
}

// RecordActions are the controls the plug-ins of the build add under the raw
// frame of a record a gear saw. The ent build has none.
export function RecordActions({ rec }: { rec: TrafficRecord }) {
  const actions = PLUGINS.flatMap((p) => p.recordActions ?? []);
  if (actions.length === 0) return null;
  return (
    <div className="flex flex-wrap gap-3 text-sm print:hidden">
      {actions.map((action, i) => (
        <Fragment key={i}>{action(rec)}</Fragment>
      ))}
    </div>
  );
}

// placeOf says where a part of the head is in the frame, in bytes from 0.
function placeOf(p: HeadPart): string {
  if (p.at === undefined || p.size === undefined) return p.header && p.size !== undefined ? `${p.size} bytes of the removed header` : 'not in the frame shown';
  const bytes = p.size === 1 ? `byte ${p.at}` : `bytes ${p.at}-${p.at + p.size - 1}`;
  const span = p.header ? `header ${bytes}` : bytes;
  return p.encoding ? `${span}, ${p.encoding}` : span;
}

// Head is the head of an ISO 8583 message: the header of the link when there
// is one, the message type indicator and the bitmaps, each with where the
// frame holds it and what it says.
function Head({ parts }: { parts: HeadPart[] }) {
  if (parts.length === 0) return null;
  return (
    <Section
      title="Header"
      plain={JSON.stringify(parts)}
      pretty={{
        text: parts.map((p) => `${p.part}\t${placeOf(p)}\t${p.value}\t${p.meaning}`).join('\n'),
        node: (
          <table className="table table-xs" aria-label="Header">
            <thead>
              <tr>
                <th>Part</th>
                <th>In the frame</th>
                <th>Value</th>
                <th>Meaning</th>
              </tr>
            </thead>
            <tbody>
              {parts.map((p) => (
                <tr key={p.part}>
                  <td className="whitespace-nowrap">{p.part}</td>
                  <td className="whitespace-nowrap text-base-content/70">{placeOf(p)}</td>
                  <td className="font-mono break-all">{p.value}</td>
                  <td>{p.meaning}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ),
      }}
    />
  );
}

const shortID = (id: string) => `…${id.slice(-8)}`;

// hopName names a hop by its gear and port, or by the end of their ids on
// another Rack.
function hopName(h: TrafficHop): string {
  const gear = h.gear ?? shortID(h.gear_id);
  const port = h.port ?? (h.port_id ? shortID(h.port_id) : '');
  return port ? `${gear}.${port}` : gear;
}

// Envelope is the fluxMSG itself, as the bus carries it: each hop of its path,
// and every field by its CBOR key, with the CBOR bytes of a clear record.
function Envelope({ rec }: { rec: TrafficRecord }) {
  const path = rec.path ?? [];
  const bytes = rec.envelope_hex ? rec.envelope_hex.length / 2 : 0;
  const facts = [path.length ? `${path.length} ${path.length === 1 ? 'hop' : 'hops'}` : '', bytes ? `${bytes} bytes` : '', rec.envelope_masked ? 'masked' : '']
    .filter(Boolean)
    .join(', ');
  return (
    <details open aria-label="fluxMSG" className="group">
      <summary className={SUMMARY}>
        <Chevron />
        <h3 className="font-semibold">fluxMSG</h3>
        {facts ? <span className="text-xs text-base-content/70">{facts}</span> : null}
      </summary>
      <div className="mt-2 flex flex-col gap-2">
        {path.length > 0 ? (
          <Section
            title="Path"
            plain={JSON.stringify(path)}
            pretty={{
              text: JSON.stringify(path, null, 2),
              node: (
          <table id="path" className="table table-xs" aria-label="Path">
            <thead>
              <tr>
                <th>Hop</th>
                <th>Gear</th>
                <th>Port</th>
                <th>At</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {path.map((h, i) => (
                <tr key={`${i}-${h.gear_id}`}>
                  <td className="tabular-nums">{i + 1}</td>
                  <td className="font-mono" title={h.gear_id}>
                    {h.gear ?? shortID(h.gear_id)}
                  </td>
                  <td className="font-mono" title={h.port_id}>
                    {h.port ?? (h.port_id ? shortID(h.port_id) : '')}
                  </td>
                  <td className="whitespace-nowrap">
                    <When at={h.at} />
                  </td>
                  <td className="text-base-content/70 tabular-nums whitespace-nowrap">{i > 0 ? gap(path[i - 1].at, h.at) : ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
              ),
            }}
          />
        ) : null}
        {path.some((h) => !h.gear) ? (
          <p className="text-xs text-base-content/70">A hop on another Rack than {rec.rack} shows the end of its gear and port ids. Point at one to read it whole.</p>
        ) : null}
        {rec.envelope ? (
          <>
            {rec.envelope_masked ? (
              <p className="text-sm text-base-content/70">
                The data and the raw payload are left out: they can carry sensitive values. A clear tap shows them.
              </p>
            ) : null}
            <Section title="Envelope" plain={rec.envelope} pretty={{ text: diagLines(rec.envelope) }}>
              <p className="text-xs text-base-content/70">
                CBOR diagnostic notation (RFC 8949): h'…' is a byte string in hex, such as the ids. The path is under path: g is the gear, p the port, t the
                time in Unix nanoseconds.
              </p>
              {rec.fields?.length ? (
                <p className="text-xs text-base-content/70">
                  The fields of the message, decoded by the spec, are in{' '}
                  <a href="#fields" className="link">
                    Fields
                  </a>
                  .
                </p>
              ) : null}
            </Section>
            {rec.envelope_hex ? (
              <Section title="CBOR bytes" collapsible summary={`${bytes} bytes`} plain={rec.envelope_hex.toLowerCase()} pretty={{ text: hexRows(rec.envelope_hex).map((r) => `${r.offset}  ${r.bytes.padEnd(47)}  ${r.text}`).join('\n') }} />
            ) : null}
          </>
        ) : (
          <p className="text-sm text-base-content/70">
            {rec.truncated
              ? 'Left out: the record was over rack.tap.max_record_bytes.'
              : 'This record carries no envelope: the Rack that tapped it runs a release that does not send one.'}
          </p>
        )}
      </div>
    </details>
  );
}

function usageText(spec: SpecSemantics | undefined, f: TrafficField, mti: string | undefined): string {
  if (f.sub) return '';
  const rule = ruleFor(spec?.fields[String(f.id)], mti);
  if (!rule) return '';
  return [rule.usage, rule.when ? `when ${rule.when}` : '', rule.response_value ? `response value: ${rule.response_value}` : ''].filter(Boolean).join(', ');
}

function FieldRow({
  f,
  mti,
  spec,
  selected,
  onSelect,
}: {
  f: TrafficField;
  mti?: string;
  spec?: SpecSemantics;
  selected: boolean;
  onSelect: () => void;
}) {
  const fs = spec?.fields[String(f.id)];
  const outside = outsideClosedSet(valuesFor(fs, mti, f.sub), f.value, f.masked);
  const spans = partSpans(fs);
  const span = f.sub ? spans.find((p) => p.key === f.sub) : undefined;
  // The value of a positional field, cut where its parts sit. A value whose
  // length is not what the parts add up to is shown whole.
  const cut = !f.sub && spans.length > 0 && spans[spans.length - 1].to === f.value.length ? spans : [];
  return (
    <tr className={selected ? 'bg-base-200' : ''}>
      <td className="tabular-nums whitespace-nowrap">{f.sub ? <span className="pl-3 text-base-content/70">.{f.sub}</span> : f.id}</td>
      <td className={f.sub ? 'pl-5' : ''}>
        {spec ? (
          <button type="button" className="link link-hover text-left" aria-expanded={selected} onClick={onSelect} title={f.meaning}>
            {fieldLabel(f)}
          </button>
        ) : (
          <span title={f.meaning}>{fieldLabel(f)}</span>
        )}
        {f.alias && f.name && f.alias !== f.name ? <span className="ml-1 font-mono text-xs text-base-content/60">{f.alias}</span> : null}
        {span ? <span className="ml-1 text-xs whitespace-nowrap text-base-content/60">{positionText(span)}</span> : null}
        {cut.length ? <span className="ml-1 text-xs whitespace-nowrap text-base-content/60">{cut.length} positional parts</span> : null}
      </td>
      <td>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
          {cut.length ? (
            <span className="flex flex-wrap items-end font-mono" aria-label={`DE ${f.id} by its parts`}>
              {cut.map((p, i) => (
                <span
                  key={p.key}
                  className={`flex flex-col items-center px-0.5 ${i % 2 ? 'bg-base-200' : 'bg-primary/10'}`}
                  title={`.${p.key}${p.name ? ` ${p.name}` : ''}, ${positionText(p)}`}
                >
                  <span className="text-[0.625rem] leading-none text-base-content/60">.{p.key}</span>
                  <span className="break-all">{f.value.slice(p.from - 1, p.to)}</span>
                </span>
              ))}
            </span>
          ) : (
            <span className="font-mono break-all">{f.value}</span>
          )}
          {f.masked ? <span className="badge badge-ghost badge-xs whitespace-nowrap">masked</span> : null}
          {f.value_name ? <span className="text-base-content/70">{f.value_name}</span> : null}
          {outside ? <span className="badge badge-warning badge-xs whitespace-nowrap">not in the closed set</span> : null}
        </div>
      </td>
      <td className="text-xs text-base-content/70">{usageText(spec, f, mti)}</td>
    </tr>
  );
}

function AboutField({ f, mti, spec }: { f: TrafficField; mti?: string; spec: SpecSemantics }) {
  const fs: FieldSemantics | undefined = spec.fields[String(f.id)];
  if (!fs) return <p className="text-sm text-base-content/70">The spec says nothing of DE {f.id}.</p>;
  const part = f.sub ? fs.parts?.find((p) => p.key === f.sub) : undefined;
  const values = valuesFor(fs, mti, f.sub);
  return (
    <section aria-label={`About ${fieldLabel(f)}`} className="flex flex-col gap-2 rounded bg-base-200/60 p-2 text-sm">
      <h3 className="font-semibold">
        DE {f.id}
        {f.sub ? `.${f.sub}` : ''} {part?.name ?? fs.name ?? fs.alias}
      </h3>
      {part?.meaning ? <p>{part.meaning}</p> : null}
      {fs.meaning ? <p className={part ? 'text-base-content/70' : ''}>{part ? `Of the field: ${fs.meaning}` : fs.meaning}</p> : null}
      {fs.note ? <p className="text-base-content/80">Note: {fs.note}</p> : null}
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
        {fs.alias ? (
          <>
            <dt className="text-base-content/70">Alias</dt>
            <dd className="font-mono">{fs.alias}</dd>
          </>
        ) : null}
        {fs.format ? (
          <>
            <dt className="text-base-content/70">Format</dt>
            <dd>
              {fs.format}
              {fs.layout ? `, written ${fs.layout}` : ''}
            </dd>
          </>
        ) : null}
        {fs.sensitivity && fs.sensitivity !== 'none' ? (
          <>
            <dt className="text-base-content/70">Classification</dt>
            <dd>{fs.sensitivity}</dd>
          </>
        ) : null}
        {part?.digits ? (
          <>
            <dt className="text-base-content/70">Position</dt>
            <dd>digits {part.digits}</dd>
          </>
        ) : null}
        {(fs.wire ?? []).map(([k, v]) => (
          <Fact key={`w-${k}`} label={k} value={v} />
        ))}
      </dl>
      {values ? <AllowedValues set={values} current={f.masked ? undefined : f.value} /> : null}
      {!f.sub && fs.parts?.length ? (
        <div>
          <h4 className="font-semibold">Parts{fs.parts_layout ? ` (${fs.parts_layout})` : ''}</h4>
          <ul className="list-disc pl-5">
            {fs.parts.map((p) => (
              <li key={p.key}>
                {p.key}: {p.name}
                {p.digits ? `, digits ${p.digits}` : ''}
                {p.values ? `, ${p.values.values.length} values${p.values.name ? ` (${p.values.name})` : ''}` : ''}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {!f.sub && fs.rules?.length ? (
        <div>
          <h4 className="font-semibold">In each message</h4>
          <table className="table table-xs" aria-label="Rules">
            <thead>
              <tr>
                <th>Messages</th>
                <th>Usage</th>
                <th>When</th>
                <th>Note</th>
              </tr>
            </thead>
            <tbody>
              {fs.rules.map((r, i) => (
                <tr key={i} className={mti && r.mtis.includes(mti) ? 'font-semibold' : ''}>
                  <td>{r.mtis.join(', ')}</td>
                  <td>
                    {r.usage}
                    {r.response_value ? `, response value ${r.response_value}` : ''}
                  </td>
                  <td>{r.when}</td>
                  <td>{r.note}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </section>
  );
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <>
      <dt className="text-base-content/70">{label}</dt>
      <dd>{value}</dd>
    </>
  );
}

function AllowedValues({ set, current }: { set: ValueSet; current?: string }) {
  return (
    <div>
      <h4 className="font-semibold">
        Allowed values{set.name && set.name !== '@messages' ? ` (${set.name})` : ''}:{' '}
        <span className="font-normal text-base-content/70">
          {set.closed ? 'a closed set, any other value is invalid' : 'an open set, other values may occur'}
        </span>
      </h4>
      <table className="table table-xs" aria-label="Allowed values">
        <tbody>
          {set.values.map((v) => (
            <tr key={v.code} aria-current={v.code === current ? 'true' : undefined} className={v.code === current ? 'bg-primary/10 font-semibold' : ''}>
              <td className="font-mono">{v.code}</td>
              <td>{v.name}</td>
              <td className="text-base-content/70">{v.category}</td>
              <td className="text-base-content/70">{v.meaning}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
