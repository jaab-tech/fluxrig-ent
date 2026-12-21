import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link } from 'react-router';

import { checkSessionAfterStreamError } from '../api/client';
import { count } from '../runs/format';
import { Page, PageHeader, Toolbar } from '../components/Page';
import { levelOf, Line, matches, Sources, useLogs, type LogLine } from './Logs';

// The most lines the browser keeps. Past it the oldest go.
export const TAIL_KEEP = 1000;
// How often the lines that arrived are added to the page, so a burst costs
// one render and not one each.
export const TAIL_FLUSH_MS = 250;

const TAIL_URL = '/studio/api/logs/live';

type Tailed = { id: number; line: LogLine };

export type Tail = {
  // connected is whether the stream is open now; opened, whether it ever was.
  connected: boolean;
  opened: boolean;
  // lines are the newest lines, oldest first, at most TAIL_KEEP.
  lines: Tailed[];
  // received is how many lines arrived since the stream opened.
  received: number;
  // dropped is how many lines the Mixer did not send, because this browser
  // fell behind.
  dropped: number;
};

// useLogTail follows the lines of the Racks and the Mixer as they are
// published, from the moment it opens. The browser reconnects by itself when
// the stream breaks; the lines published in between are not sent.
export function useLogTail(entity: string, level: string): Tail {
  const [connected, setConnected] = useState(false);
  const [opened, setOpened] = useState(false);
  const [lines, setLines] = useState<Tailed[]>([]);
  const [received, setReceived] = useState(0);
  const [dropped, setDropped] = useState(0);

  useEffect(() => {
    if (typeof EventSource === 'undefined') return;
    const q = new URLSearchParams();
    if (entity) q.set('entity', entity);
    if (level) q.set('min_level', level);
    const es = new EventSource(q.size > 0 ? `${TAIL_URL}?${q.toString()}` : TAIL_URL, { withCredentials: true });
    let queue: Tailed[] = [];
    let next = 0;
    let arrived = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const flush = () => {
      timer = undefined;
      const batch = queue;
      const n = arrived;
      queue = [];
      arrived = 0;
      setLines((prev) => [...prev, ...batch].slice(-TAIL_KEEP));
      setReceived((r) => r + n);
    };
    const open = () => {
      setConnected(true);
      setOpened(true);
    };
    es.onopen = open;
    es.onerror = () => {
      setConnected(false);
      checkSessionAfterStreamError();
    };
    es.addEventListener('open', open);
    es.addEventListener('line', (e) => {
      queue.push({ id: next++, line: JSON.parse((e as MessageEvent<string>).data) as LogLine });
      arrived++;
      if (queue.length > TAIL_KEEP) queue = queue.slice(-TAIL_KEEP);
      timer ??= setTimeout(flush, TAIL_FLUSH_MS);
    });
    es.addEventListener('dropped', (e) => {
      setDropped((n) => n + (JSON.parse((e as MessageEvent<string>).data) as { count: number }).count);
    });
    return () => {
      es.close();
      clearTimeout(timer);
    };
  }, [entity, level]);

  return { connected, opened, lines, received, dropped };
}

// LogTail is the sheet of the lines as they arrive, of the sources chosen or
// all, at the levels chosen. The stream follows one source or all of them;
// with several sources, or with levels, the page keeps only what was chosen.
export function LogTail() {
  const { levels, entities, query } = useLogs();
  return <TailSheet key={`${entities.join(',')}|${levels.join(',')}`} entities={entities} levels={levels} query={query} />;
}

// kept says whether a line arrived from a chosen source at a chosen level.
export function kept(line: LogLine, entities: string[], levels: string[]): boolean {
  if (entities.length > 0 && !entities.includes(line.entity_name ?? '')) return false;
  return levels.length === 0 || levels.includes(levelOf(line.severity ?? ''));
}

function TailSheet({ entities, levels, query }: { entities: string[]; levels: string[]; query: string }) {
  const entity = entities.length === 1 ? entities[0] : '';
  const tail = useLogTail(entity, '');
  const [search, setSearch] = useState('');
  // While paused the page keeps what it showed, and the stream goes on.
  const [paused, setPaused] = useState<{ lines: Tailed[]; received: number } | null>(null);
  // Clear hides the lines that arrived before it.
  const [clearedBelow, setClearedBelow] = useState(0);
  const [atBottom, setAtBottom] = useState(true);
  const list = useRef<HTMLDivElement>(null);

  const chosen = (paused?.lines ?? tail.lines).filter((t) => t.id >= clearedBelow && kept(t.line, entities, levels));
  const shown = chosen.filter((t) => matches(t.line, search.trim()));
  const held = paused ? tail.received - paused.received : 0;

  // The list follows the newest line unless the operator scrolled up.
  useLayoutEffect(() => {
    const el = list.current;
    if (el && atBottom) el.scrollTop = el.scrollHeight;
  }, [shown.length, atBottom]);

  const onScroll = () => {
    const el = list.current;
    if (el) setAtBottom(el.scrollTop + el.clientHeight >= el.scrollHeight - 8);
  };
  const toNewest = () => {
    const el = list.current;
    if (el) el.scrollTop = el.scrollHeight;
    setAtBottom(true);
  };
  const levelLabel = levels.length === 0 ? 'every level' : levels.join(', ');
  const title = entities.length === 0 ? 'Live logs of every entity' : entities.length === 1 ? `Live logs of ${entities[0]}` : `Live logs of ${entities.length} sources`;
  const back = query;

  let state: string;
  if (tail.connected) state = `Following the lines as they arrive, ${levelLabel}.`;
  else if (tail.opened) state = 'The stream broke. The browser connects again by itself, and the lines published in between are not shown.';
  else state = 'Connecting to the Mixer.';

  return (
    <Page label={title}>
      <PageHeader
        crumbs={[{ to: `/logs${back ? `?${back}` : ''}`, label: 'Logs' }]}
        title={title}
        description={
          <span role="status" aria-label="Stream">
            {state}
          </span>
        }
        actions={
          <Link className="btn btn-sm" to={`/logs/lines?${query}`}>
            Read the stored lines
          </Link>
        }
      />
      <Toolbar label="Sources and search">
        <Sources />
        <input
          type="search"
          aria-label="Search the lines"
          placeholder="Search the body and the attributes"
          className="input input-sm input-bordered w-80"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <button
          type="button"
          className="btn btn-sm"
          aria-pressed={paused !== null}
          onClick={() => setPaused(paused ? null : { lines: tail.lines, received: tail.received })}
        >
          {paused ? 'Resume' : 'Pause'}
        </button>
        <button
          type="button"
          className="btn btn-sm btn-ghost"
          onClick={() => {
            setClearedBelow(((paused?.lines ?? tail.lines).at(-1)?.id ?? -1) + 1);
          }}
        >
          Clear
        </button>
      </Toolbar>
      <p role="status" aria-label="Lines shown" className="text-xs text-base-content/70">
        {count(chosen.length)} lines shown, {count(tail.received)} received. The browser keeps the newest {count(TAIL_KEEP)}.
        {search.trim() ? ` ${count(shown.length)} hold "${search.trim()}".` : ''}
      </p>
      {paused ? (
        <div role="alert" className="alert alert-info py-2 text-sm">
          Paused. {count(held)} new lines arrived since. Resume to show them.
        </div>
      ) : null}
      {tail.dropped > 0 ? (
        <div role="alert" className="alert alert-warning py-2 text-sm">
          This browser fell behind, and the Mixer did not send {count(tail.dropped)} lines.
        </div>
      ) : null}
      <div ref={list} onScroll={onScroll} className="max-h-[60vh] overflow-y-auto rounded border border-base-300 px-2">
        {shown.length > 0 ? (
          <ul aria-label="Log lines" className="flex flex-col">
            {shown.map((t) => (
              <Line key={t.id} line={t.line} />
            ))}
          </ul>
        ) : (
          <p className="py-2 text-sm text-base-content/70">{chosen.length > 0 ? 'No line holds the search.' : 'No line arrived yet.'}</p>
        )}
      </div>
      {!atBottom ? (
        <button type="button" className="btn btn-sm self-start" onClick={toNewest}>
          Show the newest lines
        </button>
      ) : null}
    </Page>
  );
}
