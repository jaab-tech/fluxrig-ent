import { describe, expect, it } from 'vitest';

import type { RelInfo } from './diagram';
import { portsOf, type Port } from './ports';

const wire = (id: string, source: string, fromPort: string, destination: string, toPort: string): RelInfo => ({
  id,
  kind: 'wire',
  description: '',
  source,
  destination,
  fromPort,
  toPort,
});

// The ports of a conductor, as its manifest declares them.
const conductor: Port[] = [
  { name: 'in', dir: 'input', role: 'request' },
  { name: 'in_reply', dir: 'input', role: 'reply' },
  { name: 'out_<name>', dir: 'output', role: 'request', dynamic: true },
  { name: 'out_response', dir: 'output', role: 'response' },
  { name: 'out_response_<origin>', dir: 'output', role: 'response', dynamic: true },
  { name: 'error', dir: 'output', role: 'error' },
];

describe('portsOf', () => {
  const rels = [
    wire('w1', 'decode', 'out', 'cond', 'in'),
    wire('w2', 'cond', 'out_scheme_a', 'enc-a', 'in'),
    wire('w3', 'cond', 'out_scheme_b', 'enc-b', 'in'),
    wire('w4', 'cond', 'out_response', 'enc-r', 'in'),
    wire('w5', 'other', 'out', 'elsewhere', 'in'),
  ];

  it('marks each declared port connected or empty', () => {
    const rows = portsOf(conductor, rels, 'cond');
    const row = (name: string) => rows.find((r) => r.name === name)!;
    expect(row('in').peers).toEqual([{ relId: 'w1', node: 'decode', port: 'out' }]);
    expect(row('in_reply').peers).toEqual([]);
    expect(row('error').peers).toEqual([]);
    expect(row('out_response').peers.map((p) => p.node)).toEqual(['enc-r']);
  });

  it('gives a pattern a row for each name the scenario uses', () => {
    const rows = portsOf(conductor, rels, 'cond');
    const dynamic = rows.filter((r) => r.dynamic);
    expect(dynamic.map((r) => r.name).sort()).toEqual(['out_response_<origin>', 'out_scheme_a', 'out_scheme_b']);
    // A pattern no wire uses is one empty row, not nothing.
    expect(dynamic.find((r) => r.name === 'out_response_<origin>')!.peers).toEqual([]);
    expect(dynamic.find((r) => r.name === 'out_scheme_a')!.peers[0].node).toBe('enc-a');
  });

  it('takes the specific pattern over the general one, and a fixed name over both', () => {
    const more = [wire('a', 'cond', 'out_response_east', 'p', 'in'), wire('b', 'cond', 'out_response', 'q', 'in')];
    const rows = portsOf(conductor, more, 'cond');
    const east = rows.find((r) => r.name === 'out_response_east')!;
    expect(east.role).toBe('response');
    expect(east.dynamic).toBe(true);
    // out_response is the fixed port, not an instance of out_<name>.
    expect(rows.filter((r) => r.name === 'out_response')).toHaveLength(1);
    expect(rows.find((r) => r.name === 'out_response')!.dynamic).toBe(false);
    // The general pattern, which nothing matched, is left as one empty row.
    expect(rows.find((r) => r.name === 'out_<name>')!.peers).toEqual([]);
  });

  it('shows a port the wires use and the gear does not declare', () => {
    const rows = portsOf(conductor, [wire('x', 'cond', 'sideways', 'z', 'in')], 'cond');
    const stray = rows.find((r) => r.name === 'sideways')!;
    expect(stray.declared).toBe(false);
    expect(stray.dir).toBe('output');
    expect(stray.peers).toHaveLength(1);
  });

  it('keeps inputs and outputs of the same name apart, and ignores sockets and other gears', () => {
    const ports: Port[] = [
      { name: 'x', dir: 'input' },
      { name: 'x', dir: 'output' },
    ];
    const rows = portsOf(
      ports,
      [wire('a', 'g', 'x', 'h', 'x'), { ...wire('s', 'g', 'x', 'ext', 'x'), kind: 'socket' }, wire('b', 'k', 'x', 'g', 'x')],
      'g',
    );
    expect(rows.find((r) => r.dir === 'output')!.peers.map((p) => p.relId)).toEqual(['a']);
    expect(rows.find((r) => r.dir === 'input')!.peers.map((p) => p.relId)).toEqual(['b']);
  });
  it('lists the rows in the order of the manifest, the names of a pattern in its place, and undeclared ports last', () => {
    const rows = portsOf(
      conductor,
      [
        wire('a', 'cond', 'mystery', 'x', 'in'),
        wire('b', 'cond', 'out_response_west', 'y', 'in'),
        wire('c', 'cond', 'out_scheme_b', 'z', 'in'),
        wire('d', 'cond', 'out_scheme_a', 'z', 'in'),
      ],
      'cond',
    );
    expect(rows.map((r) => `${r.dir}:${r.name}`)).toEqual([
      'input:in',
      'input:in_reply',
      // The names that fill out_<name>, in the order the wires name them.
      'output:out_scheme_b',
      'output:out_scheme_a',
      'output:out_response',
      'output:out_response_west',
      'output:error',
      'output:mystery',
    ]);
  });
});
