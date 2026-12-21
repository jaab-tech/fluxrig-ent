import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { HealthProvider } from '../health/health';
import { LiveRunsProvider } from '../runs/live';
import type { LiveRun } from '../runs/types';
import { SessionProvider } from '../session/SessionProvider';
import { ThemeProvider } from '../theme/ThemeProvider';
import { ThemeToggle } from '../theme/ThemeToggle';
import fixture from './__fixtures__/payment_switch.json';
import { resetGearCatalog } from './data';
import { Topology } from './Topology';
import { RACK_POLL_MS, type Rack } from './state';

vi.mock('../components/Chart', () => ({ Chart: ({ label }: { label: string }) => <div data-testid="chart" aria-label={label} /> }));

type Call = { method: string; path: string; headers: Headers; body: string };

const EAST = '019de49b-0000-7000-8000-00000000000e';
const WEST = '019de49b-0000-7000-8000-00000000000f';

function mixer() {
  const calls: Call[] = [];
  const state = {
    scenario: true,
    racks: [
      {
        name: 'rack-east',
        machine_id: EAST,
        status: 'active',
        online: true,
        version: 'v0.17.1',
        ip: '10.0.0.5',
        port: 4222,
        last_seen: '2026-12-08T20:00:00Z',
        config: { rack: { heartbeatInterval: '30s', bootstrapSecret: 'hunter2' }, snake: { url: 'nats://mixer:4222' } },
      },
      { name: 'rack-west', machine_id: WEST, status: 'pending', online: false, version: 'v0.17.1' },
    ] as Rack[],
    racksFail: false,
    // The latest batch of metrics by entity, as the Mixer keeps it; null is a Mixer without a cache.
    stats: [] as unknown[] | null,
    // The time of the Mixer, which it sends in the Date header.
    now: Date.parse('2026-12-08T20:00:10Z'),
    // What the Mixer that answers says about itself.
    health: { status: 'ok', version: 'v0.18.0', entity_id: 'mixer-entity-0' } as Record<string, unknown>,
  };
  const respond = async (request: Request): Promise<Response> => {
    const path = new URL(request.url).pathname;
    const body = await request.text();
    calls.push({ method: request.method, path, headers: request.headers, body });
    if (path === '/api/v1/session') return Response.json({ active: true });
    if (path === '/api/v1/health') return Response.json(state.health);
    if (path === '/api/v1/topology/calm') {
      return state.scenario ? Response.json(fixture) : new Response('no scenario is active', { status: 404 });
    }
    if (path === '/api/v1/racks' && request.method === 'GET') {
      return state.racksFail ? new Response('boom', { status: 500 }) : Response.json(state.racks);
    }
    if (path === '/api/v1/entities/stats') {
      if (state.stats === null) return new Response('Metrics cache not initialized', { status: 503 });
      return Response.json(state.stats, { headers: { Date: new Date(state.now).toUTCString() } });
    }
    if (path === '/api/v1/gears') {
      const msg = (name: string, dir: string) => ({ name, dir, role: 'message', summary: `The ${name} port.` });
      const std = [msg('in', 'input'), msg('out', 'output'), { name: 'error', dir: 'output', role: 'error', summary: 'Failures.' }];
      return Response.json([
        { type: 'codec_iso8583', ports: std },
        { type: 'io_iso8583', ports: [msg('in', 'input'), msg('out', 'output')] },
        { type: 'bento', ports: std },
        {
          type: 'conductor',
          ports: [
            msg('in', 'input'),
            { name: 'out_<name>', dir: 'output', role: 'request', dynamic: true },
            { name: 'error', dir: 'output', role: 'error' },
          ],
        },
      ]);
    }
    if (path === '/api/v1/config') {
      return Response.json({ API: { Port: 8090, AuthToken: 'leaked', TLSCertFile: '' }, Mixer: { MaxHops: 64 }, Snake: { Port: 4222, ClusterKeyFile: 'cluster.key' } });
    }
    if (path === '/api/v1/scenario/active/gears/decode-east/spec/doc') {
      return new Response('<!doctype html><title>ISO 8583</title>', { headers: { 'Content-Type': 'text/html' } });
    }
    if (path === '/api/v1/scenario/active/gears/decode-west/spec/doc') {
      return new Response('the spec "specs/switch_v87.yaml" is not a file where the Mixer runs', { status: 404 });
    }
    if (path === '/api/v1/scenario/active') {
      return new Response('gears:\n  - name: decode-east\n    type: codec_iso8583\n    config:\n      spec_path: visa:latest\n      api_key: abc123\n      options:\n        strict: true\n        retries: 3\n  - name: decode-west\n    type: codec_iso8583\n    config:\n      spec_path: specs/switch_v87.yaml\n', {
        headers: { 'Content-Type': 'application/x-yaml' },
      });
    }
    if (/^\/api\/v1\/racks\/[^/]+\/log-level$/.test(path) && request.method === 'POST') return Response.json({ status: 'ok' });
    if (/^\/api\/v1\/racks\/[^/]+\/shutdown$/.test(path) && request.method === 'POST') return Response.json({ status: 'shutdown_command_sent' });
    const act = /^\/api\/v1\/racks\/([^/]+)\/(approve|suspend|activate)$/.exec(path);
    if (act && request.method === 'POST') {
      const rack = state.racks.find((r) => r.machine_id === act[1]);
      if (rack) rack.status = act[2] === 'approve' || act[2] === 'activate' ? 'active' : 'inactive';
      return Response.json({ status: act[2] });
    }
    const del = /^\/api\/v1\/racks\/([^/]+)$/.exec(path);
    if (del && request.method === 'DELETE') {
      state.racks = state.racks.filter((r) => r.machine_id !== del[1]);
      return Response.json({ status: 'removed' });
    }
    return new Response('not found', { status: 404 });
  };
  return { calls, state, respond };
}

let server: ReturnType<typeof mixer>;

beforeEach(() => {
  resetGearCatalog();
  server = mixer();
  vi.stubGlobal('fetch', (request: Request) => server.respond(request));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function show(crowded = false) {
  return render(
    <ThemeProvider>
      <MemoryRouter>
        <SessionProvider>
          <LiveRunsProvider>
            <Topology crowded={crowded} />
          </LiveRunsProvider>
        </SessionProvider>
      </MemoryRouter>
    </ThemeProvider>,
  );
}

// The stream of the runs going on, which a test feeds by hand.
class FakeES {
  static all: FakeES[] = [];
  listeners = new Map<string, Array<(e: MessageEvent<string>) => void>>();
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(public url: string) {
    FakeES.all.push(this);
  }
  addEventListener(type: string, fn: (e: MessageEvent<string>) => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]);
  }
  close() {}
  emit(type: string, data: unknown) {
    act(() => this.listeners.get(type)?.forEach((fn) => fn({ data: JSON.stringify(data) } as MessageEvent<string>)));
  }
}

const liveRun = (over: Partial<LiveRun>): LiveRun => ({
  controller: 'terminals-east', run_id: 'smoke-1', state: 'running', started_at: 0, updated_at: 0, elapsed_sec: 4, sent: 1200, observed: 0,
  matched: 1190, unmatched: 0, expired: 0, in_flight: 10, answered: 0, errors: 0, sent_tps: 300, matched_tps: 298, p50_ms: 1, p90_ms: 2, p99_ms: 3,
  gears: [], history: [], ...over,
});

const strokeOf = (id: string) => document.querySelector(`[data-node-id="${id}"] > rect`)?.getAttribute('stroke');

describe('Topology', () => {
  it('draws the active scenario and colours the Racks by state', async () => {
    show();
    await waitFor(() => expect(strokeOf('rack-east')).toBe('#16a34a'), { timeout: 15_000 });
    expect(strokeOf('rack-west')).toBe('#d97706');
    expect(strokeOf('decode-east')).toBe('#16a34a');
    expect(screen.getByText(`Racks and rates refresh every ${RACK_POLL_MS / 1000} s`)).toBeTruthy();
    const legend = screen.getByRole('list', { name: 'Legend' });
    expect(within(legend).getByText('Online (1)')).toBeTruthy();
    expect(within(legend).getByText('Waiting for approval (1)')).toBeTruthy();
  }, 30_000);

  it('shows a Rack that went offline on the next poll, without a new layout', async () => {
    // Only the interval is fake: the poll is what the test moves.
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    show();
    await waitFor(() => expect(strokeOf('rack-east')).toBe('#16a34a'), { timeout: 15_000 });
    const svg = document.querySelector('svg');
    server.state.racks[0].online = false;
    await act(async () => {
      vi.advanceTimersByTime(RACK_POLL_MS);
    });
    await waitFor(() => expect(strokeOf('rack-east')).toBe('#6b7280'));
    expect(document.querySelector('svg')).toBe(svg);
  }, 30_000);

  it('opens a side panel for a gear, with its configuration and without its secrets', async () => {
    const user = userEvent.setup();
    show();
    await waitFor(() => expect(strokeOf('decode-east')).toBe('#16a34a'), { timeout: 15_000 });
    await user.click(document.querySelector('[data-node-id="decode-east"]')!);
    const panel = await screen.findByRole('complementary', { name: 'Selected node' });
    expect(within(panel).getByText('codec_iso8583')).toBeTruthy();
    await waitFor(() => expect(within(panel).getByText('visa:latest')).toBeTruthy());
    // Nested values open as a tree, and a credential is hidden.
    expect(within(panel).getByText('strict')).toBeTruthy();
    expect(within(panel).getByText('(hidden)')).toBeTruthy();
    expect(panel.textContent).not.toContain('abc123');
    // The protocol reference of the spec is one click away, inside Studio.
    expect(within(panel).getByRole('link', { name: /Protocol reference: visa:latest/ }).getAttribute('href')).toBe('/spec/decode-east');
    // Every port can be tapped, so the traffic of the gear is one click away too.
    expect(within(panel).getByRole('link', { name: 'Watch traffic on in, out and error' }).getAttribute('href')).toMatch(
      /^\/traffic\/rack-[a-z]+\?port=decode-east\.in&port=decode-east\.out&port=decode-east\.error$/,
    );
  }, 30_000);

  it('selects a node and a port from the keyboard', async () => {
    const user = userEvent.setup();
    show();
    await waitFor(() => expect(strokeOf('decode-east')).toBe('#16a34a'), { timeout: 15_000 });
    const gear = screen.getByRole('button', { name: 'decode-east, codec_iso8583' });
    expect(gear.getAttribute('tabindex')).toBe('0');
    gear.focus();
    await user.keyboard('{Enter}');
    expect(await screen.findByRole('complementary', { name: 'Selected node' })).toBeTruthy();
    const port = screen.getAllByRole('button', { name: /^Output port out of decode-east$/ })[0];
    port.focus();
    await user.keyboard(' ');
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Port out' })).toBeTruthy());
  }, 30_000);

  it('approves a waiting Rack after a confirmation that names it', async () => {
    const user = userEvent.setup();
    show();
    await waitFor(() => expect(strokeOf('rack-west')).toBe('#d97706'), { timeout: 15_000 });
    await user.click(document.querySelector('[data-node-id="rack-west"]')!);
    const panel = await screen.findByRole('complementary', { name: 'Selected node' });
    expect(within(panel).queryByRole('button', { name: 'Suspend' })).toBeNull();
    await user.click(within(panel).getByRole('button', { name: 'Approve' }));
    const dialog = screen.getByRole('dialog', { name: 'Approve rack-west' });
    expect(dialog.textContent).toContain('pushes the active scenario');
    // Nothing is sent until the operator confirms.
    expect(server.calls.some((c) => c.method === 'POST' && c.path.includes('/racks/'))).toBe(false);
    await user.click(within(dialog).getByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(screen.getByRole('status').textContent).toContain('done for rack-west'));
    const call = server.calls.find((c) => c.path === `/api/v1/racks/${WEST}/approve`);
    expect(call?.method).toBe('POST');
    expect(call?.headers.get('X-Fluxrig-Console')).toBe('1');
    expect(call?.body).toBe('{}');
  }, 30_000);

  it('cancels without sending, and shows the Mixer reason when an action fails', async () => {
    const user = userEvent.setup();
    show();
    await waitFor(() => expect(strokeOf('rack-east')).toBe('#16a34a'), { timeout: 15_000 });
    await user.click(document.querySelector('[data-node-id="rack-east"]')!);
    const panel = await screen.findByRole('complementary', { name: 'Selected node' });
    await user.click(within(panel).getByRole('button', { name: 'Suspend' }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(server.calls.some((c) => c.path.endsWith('/suspend'))).toBe(false);

    const real = server.respond;
    vi.stubGlobal('fetch', (r: Request) => (new URL(r.url).pathname.endsWith('/suspend') ? Promise.resolve(new Response('Rack not found', { status: 404 })) : real(r)));
    await user.click(within(panel).getByRole('button', { name: 'Suspend' }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Suspend' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Rack not found');
  }, 30_000);

  it('sets the log level of a Rack, and shuts it down after a confirmation', async () => {
    const user = userEvent.setup();
    show();
    await waitFor(() => expect(strokeOf('rack-east')).toBe('#16a34a'), { timeout: 15_000 });
    await user.click(document.querySelector('[data-node-id="rack-east"]')!);
    const panel = await screen.findByRole('complementary', { name: 'Selected node' });
    await user.selectOptions(within(panel).getByLabelText('Log level'), 'debug');
    await user.click(within(panel).getByRole('button', { name: 'Set' }));
    await waitFor(() => expect(within(panel).getByRole('status').textContent).toContain('logs at debug until it starts again'));
    expect(server.calls.find((c) => c.path === `/api/v1/racks/${EAST}/log-level`)?.body).toBe('{"level":"debug"}');

    await user.click(within(panel).getByRole('button', { name: 'Shut down' }));
    const dialog = screen.getByRole('dialog');
    expect(dialog.textContent).toContain('Studio cannot start it');
    expect(server.calls.some((c) => c.path.endsWith('/shutdown'))).toBe(false);
    await user.click(within(dialog).getByRole('button', { name: 'Shut down' }));
    await waitFor(() => expect(server.calls.some((c) => c.method === 'POST' && c.path === `/api/v1/racks/${EAST}/shutdown`)).toBe(true));
  }, 30_000);

  it('removes a Rack through DELETE', async () => {
    const user = userEvent.setup();
    show();
    await waitFor(() => expect(strokeOf('rack-east')).toBe('#16a34a'), { timeout: 15_000 });
    await user.click(document.querySelector('[data-node-id="rack-east"]')!);
    const panel = await screen.findByRole('complementary', { name: 'Selected node' });
    await user.click(within(panel).getByRole('button', { name: 'Remove' }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(server.calls.some((c) => c.method === 'DELETE' && c.path === `/api/v1/racks/${EAST}`)).toBe(true));
  }, 30_000);

  it('fits the drawing to the panel and zooms from there', async () => {
    const user = userEvent.setup();
    show();
    await waitFor(() => expect(strokeOf('rack-east')).toBe('#16a34a'), { timeout: 15_000 });
    const svg = document.querySelector('svg')!;
    expect(svg.getAttribute('width')).toBe('100%');
    const natural = svg.viewBox.baseVal.width;
    await user.click(screen.getByRole('button', { name: '100%' }));
    expect(svg.getAttribute('width')).toBe(String(Math.round(natural)));
    await user.click(screen.getByRole('button', { name: 'Zoom in' }));
    expect(Number(svg.getAttribute('width'))).toBeGreaterThan(natural);
    await user.click(screen.getByRole('button', { name: 'Zoom out' }));
    await user.click(screen.getByRole('button', { name: 'Zoom out' }));
    expect(Number(svg.getAttribute('width'))).toBeLessThan(natural);
    await user.click(screen.getByRole('button', { name: 'Fit' }));
    expect(svg.getAttribute('width')).toBe('100%');
  }, 30_000);

  it('opens filling the canvas with the arrangement that shows largest, and goes to a direction and back', async () => {
    const user = userEvent.setup();
    show();
    await waitFor(() => expect(strokeOf('rack-east')).toBe('#16a34a'), { timeout: 15_000 });
    const fill = screen.getByRole('button', { name: 'Fill the canvas' });
    const right = screen.getByRole('button', { name: 'Left to right' });
    expect(fill.getAttribute('aria-pressed')).toBe('true');
    expect(right.getAttribute('aria-pressed')).toBe('false');
    // Each button of the toolbar says what it does when the pointer rests on it.
    for (const name of ['Left to right', 'Top down', 'Fill the canvas', 'Zoom out', 'Fit', '100%', 'Zoom in']) {
      expect(screen.getByRole('button', { name }).getAttribute('title'), name).toBeTruthy();
    }
    const filled = document.querySelector('svg')!.getAttribute('viewBox');
    await user.click(right);
    expect(right.getAttribute('aria-pressed')).toBe('true');
    // A canvas with no size yet is taken as 4 by 3, which the long row fits worst.
    await waitFor(() => expect(document.querySelector('svg')!.getAttribute('viewBox')).not.toBe(filled), { timeout: 15_000 });
    await waitFor(() => expect(strokeOf('rack-east')).toBe('#16a34a'));
    await user.click(fill);
    await waitFor(() => expect(document.querySelector('svg')!.getAttribute('viewBox')).toBe(filled), { timeout: 15_000 });
  }, 60_000);

  it('zooms with the wheel, in and out', async () => {
    show();
    await waitFor(() => expect(strokeOf('rack-east')).toBe('#16a34a'), { timeout: 15_000 });
    const canvas = screen.getByRole('group', { name: /Topology of/ });
    const svg = document.querySelector('svg')!;
    const wheel = (deltaY: number) =>
      act(() => {
        canvas.dispatchEvent(new WheelEvent('wheel', { deltaY, clientX: 10, clientY: 10, bubbles: true, cancelable: true }));
      });
    const natural = svg.viewBox.baseVal.width;
    wheel(-200);
    const zoomedIn = Number(svg.getAttribute('width'));
    expect(zoomedIn).toBeGreaterThan(natural);
    wheel(400);
    expect(Number(svg.getAttribute('width'))).toBeLessThan(zoomedIn);
  }, 30_000);

  it('shows the ports of a gear, joined or empty, and leads to the wire', async () => {
    const user = userEvent.setup();
    show();
    await waitFor(() => expect(strokeOf('decode-east')).toBe('#16a34a'), { timeout: 15_000 });
    await user.click(document.querySelector('[data-node-id="decode-east"]')!);
    const panel = await screen.findByRole('complementary', { name: 'Selected node' });
    const ports = await within(panel).findByRole('heading', { name: 'Ports' });
    const section = ports.closest('section')!;
    const row = (name: string) => within(section).getByRole('button', { name: `Port ${name}` }).closest('li')!;
    // The input is joined to the gear that feeds it, the output to the next one, and error to nothing.
    expect(within(row('in')).getByText('connected')).toBeTruthy();
    expect(within(row('in')).getByRole('button', { name: 'from terminals-east.out' })).toBeTruthy();
    expect(within(row('out')).getByRole('button', { name: 'to conductor-east.in' })).toBeTruthy();
    expect(within(row('error')).getByText('empty')).toBeTruthy();
    expect(within(row('error')).queryByRole('button', { name: /^(from|to) / })).toBeNull();
    // A wire in the list opens the relationship.
    await user.click(within(row('in')).getByRole('button', { name: 'from terminals-east.out' }));
    expect(await screen.findByRole('complementary', { name: 'Selected relationship' })).toBeTruthy();
    expect(document.querySelectorAll('.calm-edge-selected')).toHaveLength(1);
  }, 30_000);

  it('draws the ports on each gear, joined or empty, and lets one be selected', async () => {
    const user = userEvent.setup();
    show();
    await waitFor(() => expect(document.querySelectorAll('.calm-port').length).toBeGreaterThan(0), { timeout: 15_000 });
    const mark = (gear: string, dir: string, name: string) => document.querySelector(`[data-port-id="${gear}|${dir}|${name}"]`)!;
    // decode-east: fed by terminals-east, feeding conductor-east, nothing on error.
    expect(mark('decode-east', 'input', 'in').classList.contains('calm-port-joined')).toBe(true);
    expect(mark('decode-east', 'output', 'out').classList.contains('calm-port-joined')).toBe(true);
    expect(mark('decode-east', 'output', 'error').classList.contains('calm-port-empty')).toBe(true);
    // The names are not drawn until the pointer is on a port; the panel has them.
    expect(mark('decode-east', 'input', 'in').nextElementSibling?.classList.contains('calm-port-label')).toBe(true);

    await user.click(mark('decode-east', 'input', 'in'));
    const panel = await screen.findByRole('complementary', { name: 'Selected port' });
    expect(within(panel).getByRole('heading', { name: /Port in/ })).toBeTruthy();
    expect(within(panel).getByText('Joined to 1')).toBeTruthy();
    expect(within(panel).getByRole('button', { name: 'terminals-east.out' })).toBeTruthy();
    expect(mark('decode-east', 'input', 'in').classList.contains('calm-port-selected')).toBe(true);
    // The wire of the port is marked.
    expect(document.querySelectorAll('.calm-edge-related')).toHaveLength(1);

    // An empty port says so.
    await user.click(mark('decode-east', 'output', 'error'));
    const empty = await screen.findByRole('complementary', { name: 'Selected port' });
    expect(within(empty).getByText(/Empty: nothing is joined to it/)).toBeTruthy();
    expect(document.querySelectorAll('.calm-edge-related')).toHaveLength(0);

    // The panel leads back to the gear, and the gear's list leads to its ports.
    await user.click(within(empty).getByRole('button', { name: 'decode-east' }));
    const gear = await screen.findByRole('complementary', { name: 'Selected node' });
    await user.click(within(gear).getByRole('button', { name: 'Port out' }));
    expect(within(await screen.findByRole('complementary', { name: 'Selected port' })).getByText('Joined to 1')).toBeTruthy();
  }, 30_000);

  it('selects a relationship and shows what it joins', async () => {
    const user = userEvent.setup();
    show();
    await waitFor(() => expect(strokeOf('rack-east')).toBe('#16a34a'), { timeout: 15_000 });
    await user.click(document.querySelector('[data-edge-id="wire-terminals-east-decode-east"]')!);
    const panel = await screen.findByRole('complementary', { name: 'Selected relationship' });
    expect(within(panel).getByText('Wire')).toBeTruthy();
    expect(within(panel).getByRole('button', { name: 'terminals-east' })).toBeTruthy();
    expect(within(panel).getByText('Output port')).toBeTruthy();
    expect(document.querySelectorAll('.calm-edge-selected')).toHaveLength(1);
    // An end of the relationship leads to that node.
    await user.click(within(panel).getByRole('button', { name: 'decode-east' }));
    expect(await screen.findByRole('complementary', { name: 'Selected node' })).toBeTruthy();
    expect(document.querySelectorAll('.calm-edge-selected')).toHaveLength(0);
  }, 30_000);

  it('shows the configuration of a Rack, with its credentials hidden', async () => {
    const user = userEvent.setup();
    show();
    await waitFor(() => expect(strokeOf('rack-east')).toBe('#16a34a'), { timeout: 15_000 });
    await user.click(document.querySelector('[data-node-id="rack-east"]')!);
    const panel = await screen.findByRole('complementary', { name: 'Selected node' });
    expect(within(panel).getByText('Rack configuration (read only)')).toBeTruthy();
    expect(within(panel).getByRole('link', { name: 'Audit records of this Rack' }).getAttribute('href')).toBe('/audit?rack=rack-east');
    expect(within(panel).getByText('heartbeatInterval')).toBeTruthy();
    expect(within(panel).getByText('nats://mixer:4222')).toBeTruthy();
    expect(panel.textContent).not.toContain('hunter2');
  }, 30_000);

  it('writes each Mixer of a cluster in the Mixer node, with the lease and the Mixer that answers marked', async () => {
    const user = userEvent.setup();
    const at = (seconds: number) => new Date(server.state.now - seconds * 1000).toISOString();
    const mixerStats = (id: string, name: string, held: number, age: number) => ({
      entity_id: id,
      entity_name: name,
      entity_type: '',
      last_update: at(age),
      metrics: { 'flux.mixer.lease.held': { value: held, timestamp: at(age) } },
    });
    server.state.stats = [
      mixerStats('a-1', 'mixer-a', 0, 2),
      mixerStats('b-1', 'mixer-b', 1, 3),
      // mixer-c stopped a minute ago, holding the lease in its last batch.
      mixerStats('c-1', 'mixer-c', 1, 60),
      // mixer-a before it restarted: an older entity under the same name.
      mixerStats('a-0', 'mixer-a', 1, 120),
    ];
    server.state.health = { status: 'ok', version: 'v0.18.0', entity_id: 'a-1', lease: { held: false, holder: 'b' } };
    render(
      <ThemeProvider>
        <MemoryRouter>
          <SessionProvider>
            <HealthProvider>
              <LiveRunsProvider>
                <Topology />
              </LiveRunsProvider>
            </HealthProvider>
          </SessionProvider>
        </MemoryRouter>
      </ThemeProvider>,
    );
    const lines = () => Array.from(document.querySelectorAll('[data-node-id="mixer"] text.calm-cluster')).map((t) => t.lastChild?.textContent);
    await waitFor(() => expect(lines()).toEqual(['mixer-a · this Studio', 'mixer-b · lease', 'mixer-c · not reporting']), { timeout: 15_000 });
    // The node grew for the three lines.
    expect(Number(document.querySelector('[data-node-id="mixer"] > rect')!.getAttribute('height'))).toBeGreaterThan(70);
    await user.click(document.querySelector('[data-node-id="mixer"]')!);
    const panel = await screen.findByRole('complementary', { name: 'Selected node' });
    const list = within(panel).getByRole('region', { name: 'Mixers of the cluster' });
    const rows = within(list).getAllByRole('listitem').map((li) => li.textContent);
    expect(rows).toEqual(['mixer-athis Studio', 'mixer-blease', 'mixer-cnot reporting']);
    expect(within(panel).queryByText(/No Mixer holds the write lease/)).toBeNull();
  }, 30_000);

  it('writes no cluster for a Mixer that runs alone', async () => {
    show();
    await waitFor(() => expect(strokeOf('rack-east')).toBe('#16a34a'), { timeout: 15_000 });
    expect(document.querySelector('text.calm-cluster')).toBeNull();
    expect(Number(document.querySelector('[data-node-id="mixer"] > rect')!.getAttribute('height'))).toBe(70);
  }, 30_000);

  it('shows in the panel of the Mixer what the Mixer section shows, and leads to it', async () => {
    const user = userEvent.setup();
    server.state.health = { status: 'ok', version: 'v0.19.0', entity_id: 'a-1' };
    show();
    await waitFor(() => expect(strokeOf('rack-east')).toBe('#16a34a'), { timeout: 15_000 });
    await user.click(document.querySelector('[data-node-id="mixer"]')!);
    const panel = await screen.findByRole('complementary', { name: 'Selected node' });
    // The description and the kind stay on top.
    expect(within(panel).getByText('mixer')).toBeTruthy();
    // The status of the Mixer section, from the same component.
    const status = await within(panel).findByLabelText('Mixer status', {}, { timeout: 10_000 });
    expect(within(status).getByText('ok')).toBeTruthy();
    expect(within(status).getByText('v0.19.0')).toBeTruthy();
    expect(within(status).getByText('Racks online')).toBeTruthy();
    for (const heading of ['Audit trail, last hour', 'Logs, last hour', 'Store']) {
      expect(within(panel).getByRole('heading', { level: 3, name: heading })).toBeTruthy();
    }
    expect(within(panel).getByRole('link', { name: 'Open the Mixer' }).getAttribute('href')).toBe('/mixer');
  }, 30_000);

  it('shows the configuration of the Mixer, without what looks like a credential', async () => {
    const user = userEvent.setup();
    show();
    await waitFor(() => expect(strokeOf('rack-east')).toBe('#16a34a'), { timeout: 15_000 });
    await user.click(document.querySelector('[data-node-id="mixer"]')!);
    const panel = await screen.findByRole('complementary', { name: 'Selected node' });
    await waitFor(() => expect(within(panel).getByText('Mixer configuration (read only)')).toBeTruthy());
    expect(within(panel).getByText('MaxHops')).toBeTruthy();
    // A path to a key file is shown; a token is not, and an empty value waits for the checkbox.
    expect(within(panel).getByText('cluster.key')).toBeTruthy();
    expect(panel.textContent).not.toContain('leaked');
    expect(within(panel).queryByText('TLSCertFile')).toBeNull();
    await user.click(within(panel).getByRole('checkbox', { name: 'empty values' }));
    expect(within(panel).getByText('TLSCertFile')).toBeTruthy();
  }, 30_000);

  it('follows the theme: the diagram is drawn again for dark and keeps the selection', async () => {
    const user = userEvent.setup();
    render(
      <ThemeProvider>
        <MemoryRouter>
          <SessionProvider>
            <ThemeToggle />
            <Topology />
          </SessionProvider>
        </MemoryRouter>
      </ThemeProvider>,
    );
    await waitFor(() => expect(strokeOf('rack-east')).toBe('#16a34a'), { timeout: 15_000 });
    await user.click(document.querySelector('[data-node-id="rack-east"]')!);
    const light = document.querySelector('svg')!;
    await user.click(screen.getByRole('button', { name: 'Dark' }));
    await waitFor(() => expect(document.querySelector('svg')).not.toBe(light), { timeout: 15_000 });
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    await waitFor(() => expect(document.querySelector('g[data-node-id="rack-east"]')?.classList.contains('calm-selected')).toBe(true));
    expect(strokeOf('rack-east')).toBe('#16a34a');
  }, 30_000);

  it('collapses the panel to a strip, expands it again, and opens it when something is selected', async () => {
    const user = userEvent.setup();
    show();
    await waitFor(() => expect(strokeOf('rack-east')).toBe('#16a34a'), { timeout: 15_000 });
    await user.click(document.querySelector('[data-node-id="rack-east"]')!);
    const panel = await screen.findByRole('complementary', { name: 'Selected node' });

    // Collapsed, the panel leaves a strip on the edge.
    await user.click(within(panel).getByRole('button', { name: 'Collapse the panel' }));
    expect(screen.queryByRole('complementary')).toBeNull();
    // The selection is kept while the panel is collapsed, and shown again with it.
    await user.click(screen.getByRole('button', { name: 'Expand the panel' }));
    expect(within(await screen.findByRole('complementary', { name: 'Selected node' })).getByText('rack-east')).toBeTruthy();

    // With nothing selected the panel collapses the same way; a new selection opens it again.
    await user.click(screen.getByRole('button', { name: 'Collapse the panel' }));
    expect(screen.queryByRole('complementary')).toBeNull();
    await user.click(document.querySelector('[data-node-id="rack-west"]')!);
    expect(within(await screen.findByRole('complementary', { name: 'Selected node' })).getByText('rack-west')).toBeTruthy();
  }, 30_000);

  // A sheet docked beside the canvas collapses the panel for as long as it stays,
  // and the operator can still expand it; neither changes the state it has
  // without the sheet.
  it('collapses the panel beside a docked sheet without changing its state without the sheet', async () => {
    const user = userEvent.setup();
    const view = show(true);
    await user.click(await screen.findByRole('button', { name: 'Expand the panel' }));
    expect(await screen.findByRole('complementary', { name: 'Selection' })).toBeTruthy();
    view.rerender(
      <ThemeProvider>
        <MemoryRouter>
          <SessionProvider>
            <Topology crowded={false} />
          </SessionProvider>
        </MemoryRouter>
      </ThemeProvider>,
    );
    // Without the sheet the panel has its own state again: collapsed, as it starts.
    expect(await screen.findByRole('button', { name: 'Expand the panel' })).toBeTruthy();
    expect(screen.queryByRole('complementary')).toBeNull();
    view.rerender(
      <ThemeProvider>
        <MemoryRouter>
          <SessionProvider>
            <Topology crowded />
          </SessionProvider>
        </MemoryRouter>
      </ThemeProvider>,
    );
    expect(await screen.findByRole('button', { name: 'Expand the panel' })).toBeTruthy();
    expect(screen.queryByRole('complementary')).toBeNull();
  }, 30_000);

  // Studio opens with the canvas at full width. The panel opens with the first
  // box selected, and an earlier choice of this browser does not count.
  it('starts with the panel collapsed, and opens it when a box is clicked', async () => {
    const user = userEvent.setup();
    window.localStorage.setItem('fluxrig.studio.panel.expanded', 'true');
    show();
    expect(await screen.findByRole('button', { name: 'Expand the panel' })).toBeTruthy();
    expect(screen.queryByRole('complementary')).toBeNull();
    await waitFor(() => expect(strokeOf('rack-east')).toBe('#16a34a'), { timeout: 15_000 });
    await user.click(document.querySelector('[data-node-id="rack-east"]')!);
    expect(within(await screen.findByRole('complementary', { name: 'Selected node' })).getByText('rack-east')).toBeTruthy();
  }, 30_000);

  it('says so when no scenario is active', async () => {
    server.state.scenario = false;
    show();
    expect(await screen.findByText(/No scenario is active/)).toBeTruthy();
    expect(document.querySelector('svg')).toBeNull();
  });

  it('warns that the colours may be old when the Racks cannot be read', async () => {
    server.state.racksFail = true;
    show();
    expect((await screen.findByRole('alert')).textContent).toContain('The colours may be out of date');
  }, 30_000);

  it('shows the rates of a gear from its latest batch, and what a gear that stopped reads as', async () => {
    const user = userEvent.setup();
    const at = (s: number) => new Date(state0 - s * 1000).toISOString();
    const state0 = server.state.now;
    const gear = (name: string, age: number, inN: number) => ({
      entity_name: name,
      metrics: {
        'flux.gear.messages_in': { value: inN, timestamp: at(age) },
        'flux.gear.messages_out': { value: inN - 5, timestamp: at(age) },
        'flux.gear.errors': { value: 10, timestamp: at(age) },
        'flux.gear.processing_time_ms.sum': { value: 50, timestamp: at(age) },
        'flux.gear.processing_time_ms.count': { value: 25, timestamp: at(age) },
      },
    });
    // The values are per batch of 5 s: 500 messages are 100 a second.
    server.state.stats = [gear('decode-east', 1, 500), gear('decode-west', 600, 500)];
    show();
    await waitFor(() => expect(strokeOf('decode-east')).toBe('#16a34a'), { timeout: 15_000 });
    await user.click(document.querySelector('[data-node-id="decode-east"]')!);
    let panel = await screen.findByRole('complementary', { name: 'Selected node' });
    const metrics = await within(panel).findByRole('region', { name: 'Metrics' });
    await waitFor(() => expect(within(metrics).getByText('live')).toBeTruthy());
    expect(within(metrics).getByText('Messages in').nextElementSibling?.textContent).toBe('100 /s');
    expect(within(metrics).getByText('Messages out').nextElementSibling?.textContent).toBe('99.0 /s');
    expect(within(metrics).getByText('Errors').nextElementSibling?.textContent).toBe('2.00 /s');
    expect(within(metrics).getByText('Time per message').nextElementSibling?.textContent).toBe('2.00 ms');

    // The last batch of the other gear is ten minutes old: it is idle, and its rates are zero.
    await user.click(document.querySelector('[data-node-id="decode-west"]')!);
    panel = await screen.findByRole('complementary', { name: 'Selected node' });
    const idle = await within(panel).findByRole('region', { name: 'Metrics' });
    await waitFor(() => expect(idle.textContent).toContain('idle, last batch 600 s ago'));
    expect(within(idle).getByText('Messages in').nextElementSibling?.textContent).toBe('0 /s');
    expect(within(idle).queryByText('Time per message')).toBeNull();
  }, 30_000);

  it('says that a gear has no data yet, and when the Mixer keeps no metrics', async () => {
    const user = userEvent.setup();
    server.state.stats = null;
    show();
    await waitFor(() => expect(strokeOf('decode-east')).toBe('#16a34a'), { timeout: 15_000 });
    await user.click(document.querySelector('[data-node-id="decode-east"]')!);
    const panel = await screen.findByRole('complementary', { name: 'Selected node' });
    await waitFor(() => expect(within(panel).getByText('The Mixer keeps no metrics.')).toBeTruthy());
  }, 30_000);

  it('charts the batches seen while the page is open', async () => {
    const user = userEvent.setup();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const stamp = (t: number, v: number) => [
      {
        entity_name: 'decode-east',
        metrics: { 'flux.gear.messages_in': { value: v, timestamp: new Date(t).toISOString() } },
      },
    ];
    server.state.stats = stamp(server.state.now - 1000, 100);
    show();
    await waitFor(() => expect(strokeOf('decode-east')).toBe('#16a34a'), { timeout: 15_000 });
    await user.click(document.querySelector('[data-node-id="decode-east"]')!);
    const panel = await screen.findByRole('complementary', { name: 'Selected node' });
    await within(panel).findByRole('region', { name: 'Metrics' });
    expect(within(panel).queryByTestId('chart')).toBeNull();
    // A second batch makes a line.
    server.state.now += 5000;
    server.state.stats = stamp(server.state.now - 1000, 200);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(RACK_POLL_MS);
    });
    await waitFor(() => expect(within(panel).getByTestId('chart').getAttribute('aria-label')).toContain('decode-east, last 2 batches'));
  }, 30_000);

  it('writes the rates in the gears, and marks the gears of a run going on with a link to it', async () => {
    const user = userEvent.setup();
    FakeES.all = [];
    vi.stubGlobal('EventSource', FakeES);
    const at = new Date(server.state.now - 1000).toISOString();
    server.state.stats = [
      { entity_name: 'decode-east', metrics: { 'flux.gear.messages_in': { value: 1500, timestamp: at }, 'flux.gear.messages_out': { value: 1500, timestamp: at } } },
    ];
    show();
    const flow = (id: string) => document.querySelector(`[data-node-id="${id}"] > .calm-flow`);
    await waitFor(() => expect(flow('decode-east')?.textContent).toContain('300 in · 300 out /s'), { timeout: 15_000 });
    // A gear with no batch says nothing.
    expect(flow('encode-replies-east')).toBeNull();
    expect(screen.queryByRole('list', { name: 'Runs going on' })).toBeNull();

    // A run starts: its gears are marked, one with no traffic says so, and the run links to its sheet.
    const gears = [
      { gear: 'terminals-east', role: 'driver', rack: 'rack-east', final: false },
      { gear: 'decode-east', role: 'target', rack: 'rack-east', final: false },
    ];
    FakeES.all[0].emit('snapshot', [liveRun({ gears })]);
    await waitFor(() => expect(document.querySelector('[data-node-id="terminals-east"]')?.classList.contains('calm-run')).toBe(true));
    expect(document.querySelector('[data-node-id="decode-east"]')?.classList.contains('calm-run')).toBe(true);
    expect(flow('terminals-east')?.textContent).toContain('no traffic');
    const chip = within(screen.getByRole('list', { name: 'Runs going on' })).getByRole('link');
    expect(chip.getAttribute('href')).toBe('/runs/live/terminals-east/smoke-1');
    expect(chip.textContent).toContain('1,200 sent · 300.0/s');
    // Its first report has no rate yet, which is not a rate of zero.
    FakeES.all[0].emit('run', liveRun({ gears, sent: 49, sent_tps: 0 }));
    await waitFor(() => expect(chip.textContent).toContain('49 sent · measuring the rate'));

    // The operator hides the rates: the marks stay, and the choice is kept.
    await user.click(screen.getByRole('checkbox', { name: 'Message rates' }));
    expect(document.querySelector('.calm-flow')).toBeNull();
    expect(document.querySelector('[data-node-id="decode-east"]')?.classList.contains('calm-run')).toBe(true);
    expect(localStorage.getItem('fluxrig.studio.rates')).toBe('false');

    // The run ends: the marks and the link go.
    FakeES.all[0].emit('run', liveRun({ state: 'ended' }));
    await waitFor(() => expect(document.querySelector('.calm-run')).toBeNull());
    expect(screen.queryByRole('list', { name: 'Runs going on' })).toBeNull();
  }, 30_000);

  it('shows what passed through a port and a wire, and draws the wire by its load', async () => {
    const user = userEvent.setup();
    const at = new Date(server.state.now - 1000).toISOString();
    const wire = 'conductor-east.out_scheme_a->encode-scheme-a-east.in';
    server.state.stats = [
      { entity_name: 'conductor-east.out_scheme_a', metrics: { 'flux.port.messages_out': { value: 250, timestamp: at } } },
      { entity_name: wire, metrics: { 'flux.wire.messages_received': { value: 250, timestamp: at }, 'flux.wire.errors': { value: 5, timestamp: at } } },
    ];
    show();
    const line = () => document.querySelector('polyline.calm-edge[data-edge-id="wire-conductor-east-encode-scheme-a-east"]');
    await waitFor(() => expect(line()?.classList.contains('calm-edge-busy')).toBe(true), { timeout: 15_000 });
    expect(line()?.classList.contains('calm-edge-errors')).toBe(true);

    await user.click(document.querySelector('[data-port-id="conductor-east|output|out_scheme_a"]')!);
    const port = await screen.findByRole('complementary', { name: 'Selected port' });
    const portMetrics = within(port).getByRole('region', { name: 'Metrics' });
    expect(within(portMetrics).getByText('live')).toBeTruthy();
    expect(within(portMetrics).getByText('Messages out').nextElementSibling?.textContent).toBe('50.0 /s');
    expect(portMetrics.textContent).toContain('conductor-east.out_scheme_a');

    await user.click(line()!);
    const edge = await screen.findByRole('complementary', { name: 'Selected relationship' });
    const wireMetrics = within(edge).getByRole('region', { name: 'Metrics' });
    expect(within(wireMetrics).getByText('Messages delivered').nextElementSibling?.textContent).toBe('50.0 /s');
    expect(within(wireMetrics).getByText('Not processed').nextElementSibling?.textContent).toBe('1.00 /s');

    // A port nothing passed through says so.
    await user.click(document.querySelector('[data-port-id="decode-east|output|error"]')!);
    const quiet = await screen.findByRole('complementary', { name: 'Selected port' });
    expect(within(quiet).getByText('no data yet')).toBeTruthy();
  }, 30_000);
});
