import { useState } from 'react';
import { useNavigate } from 'react-router';

import { useRacks } from '../topology/data';
import { rackState } from '../topology/state';
import { splitRackPoint } from './openTaps';

const portQuery = (points: string[]) => (points.length ? `?${new URLSearchParams(points.map((p) => ['port', p])).toString()}` : '');

// trafficPath is the traffic of one Rack, or of every Rack when rack is empty,
// with ports named gear.port on one Rack and rack/gear.port on every Rack.
export const trafficPath = (rack: string, points: string[] = []) => (rack ? `/traffic/${encodeURIComponent(rack)}` : '/traffic') + portQuery(points);

// switchedPoints keeps the ports chosen when the view moves between one Rack
// and every Rack: the ports of a Rack gain its name, and on one Rack only its
// own ports stay.
export function switchedPoints(from: string, to: string, points: string[]): string[] {
  const named = from ? points.map((p) => `${from}/${p}`) : points;
  if (!to) return named;
  return named.flatMap((p) => {
    const sp = splitRackPoint(p);
    return sp && sp.rack === to ? [`${sp.gear}.${sp.port}`] : [];
  });
}

// RackSwitch moves the traffic view between every Rack and one of them,
// keeping the ports chosen that the other view can show.
export function RackSwitch({ rack, points }: { rack: string; points: string[] }) {
  const { racks } = useRacks();
  const navigate = useNavigate();
  const sorted = [...(Array.isArray(racks) ? racks : [])].sort((a, b) => (a.name ?? '').localeCompare(b.name ?? ''));
  return (
    <select
      aria-label="Rack"
      className="select select-sm select-bordered w-48"
      value={rack}
      onChange={(e) => void navigate(trafficPath(e.target.value, switchedPoints(rack, e.target.value, points)))}
    >
      <option value="">Every Rack</option>
      {sorted.map((r) => (
        <option key={r.name} value={r.name ?? ''}>
          {r.name} ({rackState(r)})
        </option>
      ))}
      {rack && !sorted.some((r) => r.name === rack) ? <option value={rack}>{rack}</option> : null}
    </select>
  );
}

// OpenMessage opens one message by its fluxID, on a page of its own.
export function OpenMessage() {
  const navigate = useNavigate();
  const [id, setId] = useState('');
  return (
    <form
      role="search"
      aria-label="Open a message"
      className="join"
      onSubmit={(e) => {
        e.preventDefault();
        if (id.trim()) void navigate(`/id/${encodeURIComponent(id.trim())}`);
      }}
    >
      <input
        type="search"
        aria-label="Message ID"
        placeholder="Message ID (fluxID)"
        className="input input-sm input-bordered join-item w-64 font-mono"
        value={id}
        onChange={(e) => setId(e.target.value)}
      />
      <button type="submit" className="btn btn-sm join-item" disabled={!id.trim()}>
        Open
      </button>
    </form>
  );
}
