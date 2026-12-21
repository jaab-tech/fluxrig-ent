import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router';

import { Page, PageHeader } from '../components/Page';
import { When } from '../components/time';
import { andList, count } from '../runs/format';
import { useCanWrite } from '../session/SessionProvider';
import { useGearConfigs, useRacks } from '../topology/data';
import { tapBadge, tapTitle } from '../topology/taps';
import { earlierOf, readStored, sighting, STORED_KEEP, STORED_RECENT, TRAFFIC_KEEP, pairs, roundTrip, useTraffic, where, type Pairs, type Tracked, type TrafficRecord } from './data';
import { Detail, title } from './Detail';
import { handOff, heldOf, messagePath } from './handoff';
import { Histogram } from './Histogram';
import { MessageView, shownOf, useMessage } from './MessageView';
import { live, pointOf, rackPointOf, splitPoint, splitRackPoint, useOpenTaps, type OpenTap } from './openTaps';
import { keepChoices, useTapStorage, type TapStorage } from './storage';
import { portsOf, StoredHistory, storedOf, useStoredHistory } from './StoredHistory';
import { OpenMessage, RackSwitch } from './TrafficNav';
import {
  applyFilters,
  choices,
  group,
  GROUP_LABEL,
  NO_FILTERS,
  filterSummary,
  COLUMN_LABEL,
  nextSort,
  ORDER_LABEL,
  ORDER_SORT,
  presetOf,
  roundTripOf,
  sortBy,
  type Column,
  type Sort,
  type Direction,
  type Filters,
  type GroupBy,
  type Order,
  type Pairing,
} from './view';

// TrafficSheet shows the messages that cross some ports of one Rack, or of
// every Rack, live, with their fields named from the spec and each reply
// beside its request. The address names the Rack and the ports (port,
// repeated, as gear.port), or, with no Rack, the ports of any Rack (port, as
// rack/gear.port), whether
// clear values are asked (clear=true) and how long the Mixer keeps the records
// (keep), so a view can be shared as a link. A link that names a gear (gear)
// watches every port of it.
// useFolded keeps whether a part of the traffic view is open, in this browser,
// so a part that a viewer folds stays folded on the next visit. Open at first.
function useFolded(part: string): [boolean, (open: boolean) => void] {
  const key = `fluxrig-studio-traffic-${part}-open`;
  const [open, setOpen] = useState(() => {
    try {
      return window.localStorage.getItem(key) !== 'false';
    } catch {
      return true;
    }
  });
  const remember = (next: boolean) => {
    setOpen(next);
    try {
      window.localStorage.setItem(key, String(next));
    } catch {
      // The choice then lasts for this visit only.
    }
  };
  return [open, remember];
}

export function TrafficSheet() {
  const [portsOpen, setPortsOpen] = useFolded('ports');
  const { rack = '' } = useParams();
  const every = rack === '';
  const [params, setParams] = useSearchParams();
  const points = params.getAll('port').filter((p) => (every ? splitRackPoint(p) : splitPoint(p)) !== undefined);
  // The address is read on every render; its text keys the memos.
  const pointsKey = points.join('|');
  // A read session follows the taps that are open and asks for nothing.
  const canWrite = useCanWrite();
  const clear = canWrite && params.get('clear') === 'true';
  // The keeps on offer depend on the Mixer: none when it stores no records.
  const storage = useTapStorage();
  const keeps = canWrite ? keepChoices(storage?.max_keep) : [];
  const keep = keeps.includes(params.get('keep') ?? '') ? params.get('keep')! : '';
  // A link that asks for a keep waits for the storage, so the taps open once,
  // with the keep, and not twice.
  const waitKeep = canWrite && params.has('keep') && storage === undefined;
  const configs = useGearConfigs(true);

  // The Racks shown: this one, or every active Rack.
  const { racks: enrolled } = useRacks();
  const activeKey = (Array.isArray(enrolled) ? enrolled : [])
    .filter((r) => r.status === 'active')
    .map((r) => r.name ?? '')
    .filter(Boolean)
    .sort()
    .join('|');
  const racks = useMemo(() => (every ? (activeKey ? activeKey.split('|') : []) : [rack]), [every, activeKey, rack]);
  // A point is the id of a port in the address: gear.port on one Rack,
  // rack/gear.port on every Rack.
  const idOf = (r: string, gear: string, port: string) => (every ? rackPointOf(r, gear, port) : pointOf(gear, port));

  // The gears of each Rack and their ports, from the active scenario. A gear
  // with no deploy runs on every Rack. A port the address names stays on
  // offer even when the scenario does not name it.
  const byRack = useMemo(() => {
    const out = new Map<string, Map<string, Set<string>>>();
    for (const r of racks) {
      const gears = new Map<string, Set<string>>();
      for (const [name, g] of configs) if (g.deploy === undefined || g.deploy === r) gears.set(name, new Set(g.ports));
      out.set(r, gears);
    }
    for (const p of points) {
      const sp = every ? splitRackPoint(p)! : { rack, ...splitPoint(p)! };
      if (!out.has(sp.rack)) out.set(sp.rack, new Map());
      const gears = out.get(sp.rack)!;
      if (!gears.has(sp.gear)) gears.set(sp.gear, new Set());
      gears.get(sp.gear)!.add(sp.port);
    }
    return [...out.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([r, gears]) => ({
        rack: r,
        gears: [...gears.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([gear, ports]) => ({ gear, ports: [...ports].sort() })),
      }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [configs, racks, every, rack, pointsKey]);

  // A link that names a gear watches its ports, once the scenario is read.
  const legacy = every ? [] : params.getAll('gear');
  const legacyKey = legacy.join('|');
  useEffect(() => {
    if (legacy.length === 0 || configs.size === 0) return;
    const q = new URLSearchParams(params);
    q.delete('gear');
    for (const g of legacy) for (const p of configs.get(g)?.ports ?? []) if (!points.includes(pointOf(g, p))) q.append('port', pointOf(g, p));
    setParams(q, { replace: true });
  }, [legacyKey, configs]); // eslint-disable-line react-hooks/exhaustive-deps

  // The taps open now. A reader sees live messages only from the ports whose
  // tap a viewer holds open: a tap that only the scenario declares stores its
  // records and sends nothing live.
  const openTaps = useOpenTaps(byRack.map((r) => r.rack));
  const tapOf = (r: string, gear: string, port: string): OpenTap | undefined => openTaps.get(r)?.get(pointOf(gear, port));
  const liveTapped = byRack.flatMap(({ rack: r }) =>
    [...(openTaps.get(r)?.values() ?? [])].filter(live).map((t) => idOf(r, t.gear, t.port)),
  );
  const untappedChosen = canWrite
    ? []
    : points.filter((p) => {
        const sp = every ? splitRackPoint(p)! : { rack, ...splitPoint(p)! };
        return openTaps.has(sp.rack) && !live(tapOf(sp.rack, sp.gear, sp.port));
      });
  // The same ports, on every Rack.
  const everyPath = `/traffic${points.length > 0 ? `?${new URLSearchParams(points.map((p) => ['port', `${rack}/${p}`])).toString()}` : ''}`;

  const setPoints = (next: string[]) => {
    const q = new URLSearchParams(params);
    q.delete('port');
    q.delete('gear');
    for (const p of next) q.append('port', p);
    setParams(q, { replace: true });
  };
  const setClear = (on: boolean) => {
    const q = new URLSearchParams(params);
    if (on) q.set('clear', 'true');
    else q.delete('clear');
    setParams(q, { replace: true });
  };
  const setKeep = (k: string) => {
    const q = new URLSearchParams(params);
    if (k) q.set('keep', k);
    else q.delete('keep');
    setParams(q, { replace: true });
  };

  return (
    <Page label="Traffic">
      <PageHeader
        title={every ? 'Traffic on every Rack' : `Traffic on ${rack}`}
        crumbs={every ? [] : [{ to: everyPath, label: 'Traffic' }]}
        description="The messages that cross the ports chosen, as they arrive."
        actions={
          <>
            <RackSwitch rack={rack} points={points} />
            <Link className="btn btn-sm btn-ghost" to="/taps">
              Taps and storage
            </Link>
            <OpenMessage />
          </>
        }
      />
      <div className="flex flex-wrap items-start gap-x-6 gap-y-2">
        <details className="min-w-0" open={portsOpen} onToggle={(e) => setPortsOpen(e.currentTarget.open)}>
          <summary className="cursor-pointer text-sm">
            <span className="font-medium">Ports to watch</span>
            {portsOpen ? null : (
              <span className="text-base-content/70">
                {' '}
                {points.length === 0 ? 'none watched' : `${points.length} watched: ${points.join(', ')}`}
              </span>
            )}
          </summary>
        <fieldset className="mt-1 flex flex-col gap-1" aria-label="Ports to watch">
          <legend className="mb-1 text-sm text-base-content/70">
            Watch the request side and the reply side together to see the pairs.
            {canWrite
              ? ' Watching a port opens a tap on it while this page follows it: TAP marks a port that a viewer taps now, REC one that only the scenario stores.'
              : ' TAP marks a port that a viewer taps now: only those ports show live messages. REC marks a port that only the scenario stores.'}
          </legend>
          {byRack.every((r) => r.gears.length === 0) ? (
            <span className="text-sm text-base-content/70">{every ? 'The active scenario has no gear on an active Rack.' : 'The active scenario has no gear on this Rack.'}</span>
          ) : null}
          {byRack.map(({ rack: r, gears }) => {
            const known = openTaps.has(r);
            const rows = gears.map(({ gear, ports }) => (
              <div key={gear} role="group" aria-label={every ? `${r} ${gear}` : gear} className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
                <span className="w-full truncate font-medium sm:w-40" title={gear}>
                  {gear}
                </span>
                {ports.map((port) => {
                  const p = idOf(r, gear, port);
                  const tap = tapOf(r, gear, port);
                  // A reader cannot open a tap: a port without a live one shows nothing.
                  const idle = known && !canWrite && !live(tap) && !points.includes(p);
                  return (
                    <label key={p} className={`flex items-center gap-1 ${idle ? 'text-base-content/70' : ''}`} title={tap ? tapTitle(tap) : known ? 'No tap is open on this port.' : undefined}>
                      <input
                        type="checkbox"
                        className="checkbox checkbox-sm border-base-content/60 disabled:opacity-60"
                        aria-label={p}
                        checked={points.includes(p)}
                        disabled={idle}
                        onChange={(e) => setPoints(e.target.checked ? [...points, p] : points.filter((x) => x !== p))}
                      />
                      <span className="font-mono">{port}</span>
                      {tap ? <span className={`badge badge-xs ${live(tap) ? 'badge-neutral' : 'badge-ghost'}`}>{tapBadge(tap)}</span> : null}
                    </label>
                  );
                })}
              </div>
            ));
            return every ? (
              <div key={r} role="group" aria-label={`Rack ${r}`} className="flex flex-col gap-1">
                <span className="text-sm font-semibold">{r}</span>
                {gears.length === 0 ? <span className="text-sm text-base-content/70">No gear of the active scenario runs here.</span> : rows}
              </div>
            ) : (
              rows
            );
          })}
        </fieldset>
        </details>
        <div className="ml-auto flex flex-wrap items-center gap-4">
          {keeps.length > 0 ? (
            <label className="flex items-center gap-2 text-sm" title={`The Mixer keeps the records of the taps Studio opens, for at most ${storage?.max_keep}. A tap that is open already keeps the longer keep.`}>
              Keep the records
              <select className="select select-sm w-auto" value={keep} onChange={(e) => setKeep(e.target.value)}>
                <option value="">no</option>
                {keeps.map((k) => (
                  <option key={k} value={k}>
                    for {k}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          {canWrite ? (
            <label className="flex items-center gap-2 text-sm" title="The Rack sends them only when its rack.tap.allow_clear is on.">
              <input type="checkbox" className="toggle toggle-sm" checked={clear} onChange={(e) => setClear(e.target.checked)} />
              Clear values and every payload
            </label>
          ) : null}
        </div>
      </div>
      {untappedChosen.length > 0 ? (
        <p role="alert" className="alert alert-warning text-sm">
          No viewer holds a tap open on {andList(untappedChosen)}, so no live message will arrive from {untappedChosen.length > 1 ? 'them' : 'it'} in this session. The
          ports marked TAP show their messages.
        </p>
      ) : null}
      {waitKeep || legacy.length > 0 ? null : points.length > 0 ? (
        <Watch key={`${rack}|${points.join('|')}|${clear}|${keep}`} rack={rack} ports={points} clear={clear} keep={keep} storage={storage} />
      ) : liveTapped.length > 0 ? (
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className="btn btn-sm btn-primary" onClick={() => setPoints(liveTapped.sort())}>
            Watch the ports marked TAP
          </button>
          <span className="text-sm text-base-content/70">or choose a port to watch.</span>
        </div>
      ) : (
        <p className="text-sm text-base-content/70">Choose a port to watch.</p>
      )}
    </Page>
  );
}

// Watch follows some ports: gear.port of one Rack, or rack/gear.port of any
// Rack when rack is empty, and then names each port with its Rack.
function Watch({ rack, ports, clear, keep, storage }: { rack: string; ports: string[]; clear: boolean; keep: string; storage: TapStorage | null | undefined }) {
  const stored = !!storage;
  const stream = useTraffic(rack, ports, clear, keep);
  const manyRacks = rack === '';
  const portName = (place: string) => (manyRacks ? place : place.slice(place.indexOf('/') + 1));
  // The records loaded from the Mixer's store, older than every live one.
  const [earlier, setEarlier] = useState<Tracked[]>([]);
  const [more, setMore] = useState(true);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [filters, setFilters] = useState<Filters>(NO_FILTERS);
  const [filtersOpen, setFiltersOpen] = useFolded('filters');
  const [groupBy, setGroupBy] = useState<GroupBy>('none');
  const [sort, setSort] = useState<Sort>(ORDER_SORT.newest);
  const preset = presetOf(sort);
  const [paused, setPaused] = useState<Tracked[] | null>(null);
  const [clearedBelow, setClearedBelow] = useState(0);
  const [selected, setSelected] = useState<number | null>(null);

  // A stored message that also arrived live, while the store was read, shows
  // once.
  const received = (paused ?? stream.records).filter((t) => t.seq >= clearedBelow);
  // The messages that arrived while the list holds still.
  const lastShown = paused?.at(-1)?.seq ?? -1;
  const waiting = paused ? stream.records.filter((t) => t.seq > lastShown && t.seq >= clearedBelow).length : 0;
  const receivedSeen = new Set(received.map((t) => sighting(t.rec)));
  const kept = [...earlier.filter((t) => !receivedSeen.has(sighting(t.rec))), ...received];
  // The latest stored messages show as the view opens: a port can stay quiet
  // for a while before its next live message. Read once, when the Mixer says
  // it stores records.
  const recentRead = useRef(false);
  useEffect(() => {
    if (!stored || recentRead.current) return;
    recentRead.current = true;
    readStored(rack, ports, '', STORED_RECENT)
      .then((page) => {
        setEarlier((held) => earlierOf(held, page.records));
        // Nothing stored yet is not the end: the tap may store from now on.
        setMore(page.more || page.records.length === 0);
      })
      .catch((e: unknown) => setLoadError(e instanceof Error ? e.message : String(e)));
    // The read runs once for this view; rack and ports key the view.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stored]);
  // What the Mixer stores for these ports, counted by interval.
  const storedTotal = storedOf(storage, portsOf(rack, ports));
  const history = useStoredHistory(rack, ports, storedTotal.oldest, stored);
  const loadEarlier = () => {
    // Before the oldest message held, or before now when none is.
    const oldest = kept.reduce<Tracked | undefined>((o, t) => (o === undefined || t.seq < o.seq ? t : o), undefined);
    loadBefore(oldest?.rec.time ?? '');
  };
  const loadBefore = (to: string) => {
    setLoading(true);
    setLoadError('');
    readStored(rack, ports, to)
      .then((page) => {
        setEarlier((held) => earlierOf(held, page.records));
        setMore(page.more);
      })
      .catch((e: unknown) => setLoadError(e instanceof Error ? e.message : String(e)))
      .finally(() => setLoading(false));
  };
  // The pairs are made from every message kept, whatever the filters show.
  const pairing = pairs(kept);
  const shown = sortBy(applyFilters(kept, filters, pairing), sort, pairing);
  const groups = group(shown, groupBy);
  const current = kept.find((t) => t.seq === selected);
  // Expanded, the message takes the place of the view, as its own page shows
  // it, until it is put back or no message is chosen. The stream stays open
  // and the list keeps receiving.
  const [expanded, setExpanded] = useState(false);
  const opts = choices(kept);
  const set = <K extends keyof Filters>(k: K, v: Filters[K]) => setFilters((f) => ({ ...f, [k]: v }));
  const filtered = JSON.stringify(filters) !== JSON.stringify(NO_FILTERS);

  let state: string;
  if (stream.connected && !stream.opensTaps)
    state = 'Following the taps that are open. A port shows messages while the operator keeps its tap open, masked or clear as it was opened.';
  else if (stream.connected) state = clear ? 'Following, with clear values where the Rack allows them.' : 'Following. Values the spec marks sensitive are masked.';
  else if (stream.opened) state = 'The stream broke. The browser connects again by itself, and the messages in between are not shown.';
  else state = 'Opening the taps.';

  if (expanded && current) {
    return (
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-3">
        <div role="toolbar" aria-label="Expanded message" className="flex flex-wrap items-center gap-2 print:hidden">
          <button type="button" className="btn btn-sm" onClick={() => setExpanded(false)}>
            Back to the list
          </button>
          <span className="text-sm text-base-content/70">
            The list keeps receiving: {count(kept.length)} {kept.length === 1 ? 'message' : 'messages'}.
          </span>
          <Link
            to={messagePath(current.rec)}
            target="_blank"
            rel="noopener"
            className="btn btn-ghost btn-sm ml-auto"
            title="Read this message on a page of its own, in a new tab"
            onClick={() => handOff(heldOf(current.rec, pairing))}
          >
            Open in a new tab
          </Link>
        </div>
        <ExpandedMessage key={sighting(current.rec)} held={heldOf(current.rec, pairing)} />
      </div>
    );
  }

  return (
    <>
      <Histogram perSecond={stream.perSecond} />
      {stored ? <StoredHistory bars={history.bars} interval={history.interval} readAt={history.readAt} total={storedTotal.rows} onPick={loadBefore} /> : null}
      <p role="status" aria-label="Stream" className="text-sm text-base-content/70">
        {state}
      </p>
      {stream.refused.map((r) => (
        <div key={`${r.rack ?? ''}/${r.gear}.${r.port}`} role="alert" className="alert alert-warning py-2 text-sm">
          {manyRacks && r.rack ? `${r.rack}/` : ''}
          {r.gear}.{r.port}: {r.error}
        </div>
      ))}
      <details open={filtersOpen} onToggle={(e) => setFiltersOpen(e.currentTarget.open)}>
        <summary className="cursor-pointer text-sm">
          <span className="font-medium">Filters</span>
          {filtersOpen ? null : <span className="text-base-content/70"> {filterSummary(filters, portName)}</span>}
        </summary>
      <div role="toolbar" aria-label="Filters" className="mt-1 flex flex-wrap items-center gap-2">
        <input
          type="search"
          aria-label="Search the messages"
          placeholder="Search the MTI, the key, the fields"
          className="input input-sm input-bordered w-72"
          value={filters.search}
          onChange={(e) => set('search', e.target.value)}
        />
        <select aria-label="Messages to show" className="select select-sm select-bordered w-auto" value={filters.direction} onChange={(e) => set('direction', e.target.value as Direction)}>
          <option value="both">Received and emitted</option>
          <option value="in">Received only</option>
          <option value="out">Emitted only</option>
        </select>
        <select aria-label="Port" className="select select-sm select-bordered w-auto" value={filters.port} onChange={(e) => set('port', e.target.value)}>
          <option value="">Every port</option>
          {opts.ports.map((p) => (
            <option key={p} value={p}>
              {portName(p)}
            </option>
          ))}
        </select>
        <select aria-label="Message type" className="select select-sm select-bordered w-auto" value={filters.mti} onChange={(e) => set('mti', e.target.value)}>
          <option value="">Every MTI</option>
          {opts.mtis.map((m) => (
            <option key={m} value={m}>
              {m}
            </option>
          ))}
        </select>
        <select aria-label="Response code" className="select select-sm select-bordered w-auto" value={filters.code} onChange={(e) => set('code', e.target.value)}>
          <option value="">Every response code</option>
          {opts.codes.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>
        <select aria-label="Pairs" className="select select-sm select-bordered w-auto" value={filters.pairing} onChange={(e) => set('pairing', e.target.value as Pairing)}>
          <option value="all">Requests and replies</option>
          <option value="answered">Answered requests</option>
          <option value="unanswered">Requests with no reply</option>
          <option value="replies">Replies</option>
        </select>
        {filtered ? (
          <button type="button" className="btn btn-sm btn-ghost" onClick={() => setFilters(NO_FILTERS)}>
            Show everything
          </button>
        ) : null}
      </div>
      </details>
      <div className="flex flex-wrap items-center gap-2">
        <label className="flex items-center gap-2 text-sm">
          Group by
          <select aria-label="Group by" className="select select-sm select-bordered w-auto" value={groupBy} onChange={(e) => setGroupBy(e.target.value as GroupBy)}>
            {(Object.keys(GROUP_LABEL) as GroupBy[]).filter((g) => manyRacks || g !== 'rack').map((g) => (
              <option key={g} value={g}>
                {GROUP_LABEL[g]}
              </option>
            ))}
          </select>
        </label>
        <label className="flex items-center gap-2 text-sm">
          Order
          <select
            aria-label="Order"
            className="select select-sm select-bordered w-auto"
            value={preset ?? 'column'}
            onChange={(e) => {
              if (e.target.value !== 'column') setSort(ORDER_SORT[e.target.value as Order]);
            }}
          >
            {(Object.keys(ORDER_LABEL) as Order[]).map((o) => (
              <option key={o} value={o}>
                {ORDER_LABEL[o]}
              </option>
            ))}
            {/* A click on a column header sorts by it; the menu then names it. */}
            {preset ? null : (
              <option value="column">
                {COLUMN_LABEL[sort.by]}, {sort.desc ? 'descending' : 'ascending'}
              </option>
            )}
          </select>
        </label>
        {/* Off, the list holds still to be read; the messages that arrive
            meanwhile wait, counted, until they are shown. */}
        <label className="flex items-center gap-2 text-sm" title="On, new messages join the list as they arrive. Off, the list holds still.">
          <input
            type="checkbox"
            className="toggle toggle-sm toggle-success"
            checked={paused === null}
            onChange={(e) => setPaused(e.target.checked ? null : stream.records)}
          />
          Live updates
        </label>
        {waiting > 0 ? (
          <button type="button" className="btn btn-sm btn-outline" onClick={() => setPaused(stream.records)} title="Add them to the list, and keep it still">
            Show {count(waiting)} new {waiting === 1 ? 'message' : 'messages'}
          </button>
        ) : null}
        <button
          type="button"
          className="btn btn-sm btn-ghost"
          onClick={() => {
            setClearedBelow(((paused ?? stream.records).at(-1)?.seq ?? -1) + 1);
            setEarlier([]);
            setMore(true);
            setSelected(null);
          }}
        >
          Clear
        </button>
        {stored ? (
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            disabled={loading || !more || earlier.length >= STORED_KEEP}
            title="The messages the Mixer stores for these ports, seen before the oldest message shown. The Mixer stores them only for a tap opened with a keep."
            onClick={loadEarlier}
          >
            {loading
              ? 'Loading'
              : more
                ? `Load earlier messages${storedTotal.rows > 0 ? ` (${count(storedTotal.rows)} stored)` : ''}`
                : 'No earlier messages stored'}
          </button>
        ) : null}
      </div>
      {loadError ? (
        <div role="alert" className="alert alert-warning py-2 text-sm">
          The stored messages were not read: {loadError}
        </div>
      ) : null}
      <p role="status" aria-label="Messages shown" className="text-xs text-base-content/70">
        {count(shown.length)} messages shown{groupBy !== 'none' ? ` in ${count(groups.length)} groups` : ''}, {count(stream.received)} received
        {kept.length > received.length ? ` and ${count(kept.length - received.length)} loaded from the store` : ''}. The browser keeps the newest {count(TRAFFIC_KEEP)} received.
      </p>
      {stream.droppedByRack > 0 ? (
        <div role="alert" className="alert alert-warning py-2 text-sm">
          The Rack did not copy {count(stream.droppedByRack)} messages: the tap is over its rate (rack.tap.max_rate).
        </div>
      ) : null}
      {stream.droppedByMixer > 0 ? (
        <div role="alert" className="alert alert-warning py-2 text-sm">
          This browser fell behind, and the Mixer did not send {count(stream.droppedByMixer)} messages.
        </div>
      ) : null}
      {stream.withheld ? (
        <div role="status" className="alert alert-info py-2 text-sm">
          A tap with clear values is open on a port you follow. This session can only read, so it gets masked messages only, and none
          from that tap.
        </div>
      ) : null}
      {/* Beside each other, the list and the message each fit the sheet and
          scroll on their own, and the message stays in view. */}
      <div className="grid items-start gap-3 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <div className="max-h-[70vh] overflow-auto rounded border border-base-300 lg:max-h-[calc(100vh-9rem)]">
          {shown.length > 0 ? (
            <table className="table table-xs" aria-label="Messages">
              <thead>
                <tr>
                  {(Object.keys(COLUMN_LABEL) as Column[]).map((c) => (
                    <th key={c} aria-sort={sort.by === c ? (sort.desc ? 'descending' : 'ascending') : 'none'} className="whitespace-nowrap">
                      <button
                        type="button"
                        className="inline-flex items-center gap-1 font-semibold hover:underline"
                        title={sort.by === c ? 'Click to turn the order round' : `Sort by ${COLUMN_LABEL[c].toLowerCase()}`}
                        onClick={() => setSort(nextSort(sort, c))}
                      >
                        {COLUMN_LABEL[c]}
                        <span aria-hidden="true" className={sort.by === c ? '' : 'invisible'}>
                          {sort.desc ? '▼' : '▲'}
                        </span>
                      </button>
                    </th>
                  ))}
                </tr>
              </thead>
              {groups.map((g) => (
                <tbody key={g.id} aria-label={groupBy === 'none' ? undefined : `${GROUP_LABEL[groupBy]} ${groupBy === 'port' ? portName(g.label) : g.label}`}>
                  {groupBy !== 'none' ? (
                    <tr className="bg-base-200">
                      <th colSpan={7} className="font-semibold">
                        <span className={groupBy === 'key' || groupBy === 'port' ? 'font-mono' : ''}>{groupBy === 'port' ? portName(g.label) : g.label}</span>
                        <span className="ml-2 font-normal text-base-content/70">{groupSummary(g.items, pairing)}</span>
                      </th>
                    </tr>
                  ) : null}
                  {g.items.map((t) => (
                    <MessageRow key={t.seq} t={t} pairing={pairing} withRack={manyRacks} selected={t.seq === selected} onSelect={() => setSelected(t.seq)} />
                  ))}
                </tbody>
              ))}
            </table>
          ) : (
            <p className="p-2 text-sm text-base-content/70">{kept.length > 0 ? 'No message passes the filters.' : 'No message arrived yet.'}</p>
          )}
        </div>
        {current ? (
          <Detail t={current} pairing={pairing} onSelect={setSelected} onExpand={() => setExpanded(true)} />
        ) : (
          <p className="text-sm text-base-content/70">Choose a message to read its fields.</p>
        )}
      </div>
    </>
  );
}

// ExpandedMessage is a message of the traffic view as its own page shows it:
// what the view holds of it at once, and what the Mixer's store keeps added.
function ExpandedMessage({ held }: { held: TrafficRecord[] }) {
  const id = held[0].msg_id;
  const [first] = useState(held);
  const loaded = useMessage(id, first);
  const [selected, setSelected] = useState<number | null>(null);
  return <MessageView id={id} loaded={loaded} shown={shownOf(loaded, id, selected, first[0])} onSelect={setSelected} />;
}

// groupSummary says how many messages a group has and, when it has a reply,
// the slowest round trip in it.
function groupSummary(items: Tracked[], pairing: Pairs): string {
  const trips = items.map((t) => roundTripOf(t, pairing)).filter((v): v is number => v !== undefined);
  const n = `${count(items.length)} ${items.length === 1 ? 'message' : 'messages'}`;
  return trips.length > 0 ? `${n}, slowest round trip ${roundTrip(Math.max(...trips))}` : n;
}

function MessageRow({ t, pairing, withRack, selected, onSelect }: { t: Tracked; pairing: Pairs; withRack: boolean; selected: boolean; onSelect: () => void }) {
  const { rec } = t;
  const code = rec.fields?.find((f) => f.id === 39 && !f.sub);
  return (
    <tr className={`cursor-pointer hover ${selected ? 'bg-base-200' : ''}`} onClick={onSelect}>
      <td className="whitespace-nowrap tabular-nums"><When at={rec.time} time /></td>
      <td className="font-mono whitespace-nowrap">
        {withRack ? <span className="text-base-content/70">{rec.rack}/</span> : null}
        {where(rec)}
      </td>
      <td>{rec.direction === 'in' ? 'In' : 'Out'}</td>
      <td>
        <button type="button" className="link link-hover text-left" onClick={onSelect}>
          {title(rec)}
        </button>
      </td>
      <td title={code?.value_name}>{code ? `${code.value}${code.value_name ? ` ${code.value_name}` : ''}` : ''}</td>
      <td className="font-mono">{rec.key ?? ''}</td>
      <td className="tabular-nums">{roundTrip(roundTripOf(t, pairing))}</td>
    </tr>
  );
}
