import type { TrafficRecord } from './data';

// The head of an ISO 8583 message: what comes before its data elements. The
// message type indicator says what the message is, and the bitmaps say which
// data elements follow. Before them a link can put a header of its own, such
// as a TPDU, a protocol header or a V.I.P. header, which the I/O gear removes
// and gives in the metadata.

// One part of the head, where the frame holds it.
export type HeadPart = {
  part: string;
  // at is the offset of the part in the frame, and size its length in bytes;
  // both are absent when the part is not in the frame shown. With header, they
  // are in the header the I/O gear removed instead.
  at?: number;
  size?: number;
  header?: boolean;
  encoding?: string;
  value: string;
  meaning: string;
};

const VERSION: Record<string, string> = {
  '0': 'ISO 8583:1987',
  '1': 'ISO 8583:1993',
  '2': 'ISO 8583:2003',
  '8': 'national use',
  '9': 'private use',
};
const CLASS: Record<string, string> = {
  '1': 'authorization',
  '2': 'financial',
  '3': 'file action',
  '4': 'reversal or chargeback',
  '5': 'reconciliation',
  '6': 'administrative',
  '7': 'fee collection',
  '8': 'network management',
};
const FUNCTION: Record<string, string> = {
  '0': 'request',
  '1': 'response to a request',
  '2': 'advice',
  '3': 'response to an advice',
  '4': 'notification',
  '5': 'acknowledgement of a notification',
  '6': 'instruction',
  '7': 'acknowledgement of an instruction',
};
const ORIGIN: Record<string, string> = {
  '0': 'acquirer',
  '1': 'acquirer, repeated',
  '2': 'issuer',
  '3': 'issuer, repeated',
  '4': 'other',
  '5': 'other, repeated',
};

// mtiDigits explains each digit of a message type indicator, in the order of
// the standard: version, class, function and origin.
export function mtiDigits(mti: string): Array<{ digit: string; position: string; means: string }> {
  if (!/^\d{4}$/.test(mti)) return [];
  const [v, c, f, o] = mti.split('');
  return [
    { digit: v, position: 'version', means: VERSION[v] ?? 'reserved' },
    { digit: c, position: 'class', means: CLASS[c] ?? 'reserved' },
    { digit: f, position: 'function', means: FUNCTION[f] ?? 'reserved' },
    { digit: o, position: 'origin', means: ORIGIN[o] ?? 'reserved' },
  ];
}

// bitmaps are the bitmaps that the data elements of a message need, in hex:
// the primary one, and the secondary one when a data element above 64 is
// present, which bit 1 of the primary announces.
export function bitmapsFor(des: number[]): string[] {
  const present = new Set(des.filter((d) => d >= 2 && d <= 128));
  const secondary = [...present].some((d) => d > 64);
  const map = (from: number, first: boolean) => {
    const bytes = new Array<number>(8).fill(0);
    for (let bit = 1; bit <= 64; bit++) {
      const on = first && bit === 1 ? secondary : present.has(from + bit - 1);
      if (on) bytes[(bit - 1) >> 3] |= 0x80 >> ((bit - 1) & 7);
    }
    return bytes.map((b) => b.toString(16).padStart(2, '0')).join('').toUpperCase();
  };
  return secondary ? [map(1, true), map(65, false)] : [map(1, true)];
}

// presentIn lists the data elements a bitmap marks, from its first bit.
export function presentIn(hex: string, first: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < hex.length / 2; i++) {
    const b = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
    for (let k = 0; k < 8; k++) if (b & (0x80 >> k)) out.push(first + i * 8 + k);
  }
  return out;
}

const ascii = (s: string) => [...s].map((c) => c.charCodeAt(0).toString(16).padStart(2, '0')).join('');

// fieldList writes a list of data elements in short: 2-4, 7, 11.
export function fieldList(des: number[]): string {
  const runs: string[] = [];
  for (let i = 0; i < des.length; ) {
    let j = i;
    while (j + 1 < des.length && des[j + 1] === des[j] + 1) j++;
    runs.push(j - i >= 2 ? `${des[i]}-${des[j]}` : des.slice(i, j + 1).join(', '));
    i = j + 1;
  }
  return runs.join(', ');
}

// head finds the head of a message in its raw frame. It knows the MTI and the
// data elements the codec decoded, so it looks for them in the forms the
// codecs write: the MTI in ASCII or in BCD, each bitmap in binary or in hex
// written in ASCII. Bytes before the MTI are a header the frame still holds.
// Without a raw frame, or when the frame does not match, the MTI and the
// bitmaps are given from the decoded message, with no place in the frame.
// hexOf reads a value the I/O gear gave in hex, with or without the hex:
// prefix of a kept header.
const hexOf = (v: string) => v.replace(/^hex:/i, '').toUpperCase();

// The fields of a V.I.P. header the I/O gear decodes (variant visa): the
// metadata key, the name, the bytes of the header and what the field says.
const VIP: { key: string; part: string; at: number; size: number; meaning: string }[] = [
  { key: 'iso8583.visa.header_length', part: 'Header length', at: 0, size: 1, meaning: 'The length of the V.I.P. header in bytes, in decimal: 22 for a standard header, 26 for a reject header.' },
  { key: 'iso8583.visa.header_format', part: 'Header format', at: 1, size: 1, meaning: 'The format of the header.' },
  { key: 'iso8583.visa.text_format', part: 'Text format', at: 2, size: 1, meaning: 'The format of the message after the header.' },
  { key: 'iso8583.visa.message_length', part: 'Total message length', at: 3, size: 2, meaning: 'The length of the header and the message, in decimal.' },
  { key: 'iso8583.dst_id', part: 'Destination ID', at: 5, size: 3, meaning: 'The station the message goes to.' },
  { key: 'iso8583.src_id', part: 'Source ID', at: 8, size: 3, meaning: 'The station the message comes from.' },
  { key: 'iso8583.visa.round_trip', part: 'Round-trip control', at: 11, size: 1, meaning: 'Round-trip control information.' },
  { key: 'iso8583.visa.flags', part: 'V.I.P. flags', at: 12, size: 2, meaning: 'The V.I.P. flags.' },
  { key: 'iso8583.visa.status_flags', part: 'Message status flags', at: 14, size: 3, meaning: 'The message status flags.' },
  { key: 'iso8583.visa.batch_number', part: 'Batch number', at: 17, size: 1, meaning: 'The batch number.' },
  { key: 'iso8583.visa.user_info', part: 'User information', at: 21, size: 1, meaning: 'User information.' },
  { key: 'iso8583.visa.reject_bitmap', part: 'Reject header bitmap', at: 22, size: 2, meaning: 'In a reject header, says that the reject data group follows.' },
  { key: 'iso8583.visa.reject_code', part: 'Reject code', at: 24, size: 2, meaning: 'In a reject header, the code of the reason the message was rejected.' },
];

// linkHeader is the header the I/O gear removed before the message, from the
// metadata it gives: the TPDU and its parts, the protocol header, the fields
// of a V.I.P. header, and the header it kept for the reply.
export function linkHeader(meta: Record<string, string>): HeadPart[] {
  const parts: HeadPart[] = [];
  const tpdu = meta['iso8583.tpdu'];
  if (tpdu) {
    const size = Math.floor(hexOf(tpdu).length / 2);
    parts.push({ part: 'TPDU', at: 0, size, header: true, encoding: 'binary', value: hexOf(tpdu), meaning: `The transport protocol data unit, ${size} bytes, which the I/O gear removed before the message (tpdu_enabled).` });
    const tp = [
      { key: 'iso8583.tpdu.id', part: 'TPDU ID', at: 0, size: 1, meaning: 'The first byte of the TPDU, its ID.' },
      { key: 'iso8583.tpdu.destination', part: 'TPDU destination address', at: 1, size: 2, meaning: 'The address the message goes to. A server reply puts it as the source when tpdu_swap is on.' },
      { key: 'iso8583.tpdu.source', part: 'TPDU source address', at: 3, size: 2, meaning: 'The address the message comes from. A server reply puts it as the destination when tpdu_swap is on.' },
    ];
    for (const f of tp) if (meta[f.key]) parts.push({ part: f.part, at: f.at, size: f.size, header: true, encoding: 'binary', value: hexOf(meta[f.key]), meaning: f.meaning });
  }
  const protocol = meta['iso8583.protocol_header'];
  if (protocol) {
    const size = Math.floor(hexOf(protocol).length / 2);
    parts.push({ part: 'Protocol header', at: 0, size, header: true, encoding: 'binary', value: hexOf(protocol), meaning: `The ${size} bytes of header that the I/O gear removed before the message (protocol_header_size).` });
  }
  if (meta['iso8583.visa.header_length']) {
    for (const f of VIP) if (meta[f.key]) parts.push({ part: f.part, at: f.at, size: f.size, header: true, value: meta[f.key].toUpperCase(), meaning: f.meaning });
  }
  const kept = meta['iso8583.raw_header'];
  if (kept && !tpdu && !protocol) {
    parts.push({
      part: 'Link header',
      size: Math.floor(hexOf(kept).length / 2),
      header: true,
      encoding: 'binary, as received',
      value: hexOf(kept),
      meaning: 'The header that came before the message on the link. The I/O gear removed it from the frame and kept it for the reply (preserve_headers).',
    });
  }
  return parts;
}

export function head(rec: TrafficRecord): HeadPart[] {
  const mti = rec.mti;
  if (!mti) return [];
  const des = [...new Set((rec.fields ?? []).filter((f) => !f.sub).map((f) => f.id))].sort((a, b) => a - b);
  const maps = bitmapsFor(des);
  const parts: HeadPart[] = [];
  parts.push(...linkHeader(rec.metadata ?? {}));

  const raw = (rec.raw_hex ?? '').toLowerCase();
  const mtiMeaning = mtiDigits(mti)
    .map((d) => `${d.digit} ${d.position}: ${d.means}`)
    .join('; ');
  const located = raw ? locate(raw, mti, maps) : null;
  if (located && located.at > 0) {
    parts.push({
      part: 'Header in the frame',
      at: 0,
      size: located.at,
      encoding: 'binary',
      value: raw.slice(0, located.at * 2).toUpperCase(),
      meaning: 'Bytes before the message type indicator, which the codec did not read as part of the message.',
    });
  }
  parts.push({
    part: 'Message type indicator',
    at: located?.at,
    size: located?.mtiSize,
    encoding: located ? (located.mtiSize === 4 ? 'ASCII' : 'BCD') : undefined,
    value: mti,
    meaning: mtiMeaning,
  });
  let offset = located ? located.at + located.mtiSize : undefined;
  maps.forEach((hex, i) => {
    const first = i * 64 + 1;
    const marked = presentIn(hex, first).filter((d) => d !== 1);
    const next = i === 0 && maps.length > 1 ? ' Bit 1 is on: a secondary bitmap follows.' : i === 0 ? ' Bit 1 is off: no secondary bitmap.' : '';
    parts.push({
      part: i === 0 ? 'Primary bitmap' : 'Secondary bitmap',
      at: offset,
      size: located ? located.mapSize : undefined,
      encoding: located ? (located.mapSize === 16 ? 'hex in ASCII' : 'binary') : undefined,
      value: hex,
      meaning: `Data elements ${fieldList(marked)}.${next}`,
    });
    if (offset !== undefined && located) offset += located.mapSize;
  });
  return parts;
}

// locate finds the MTI and the bitmaps in the frame: where the MTI starts, in
// bytes, and the size of the MTI and of each bitmap.
function locate(raw: string, mti: string, maps: string[]): { at: number; mtiSize: number; mapSize: number } | null {
  const forms = [
    { mti: ascii(mti), mtiSize: 4 },
    { mti: mti.toLowerCase(), mtiSize: 2 },
  ];
  const mapForms = [
    { text: maps.map((m) => ascii(m)).join(''), mapSize: 16 },
    { text: maps.map((m) => ascii(m.toLowerCase())).join(''), mapSize: 16 },
    { text: maps.join('').toLowerCase(), mapSize: 8 },
  ];
  for (const f of forms) {
    for (const m of mapForms) {
      const needle = f.mti + m.text;
      // The MTI starts on a byte: an even place in the hex.
      for (let i = raw.indexOf(needle); i >= 0; i = raw.indexOf(needle, i + 1)) {
        if (i % 2 === 0) return { at: i / 2, mtiSize: f.mtiSize, mapSize: m.mapSize };
      }
    }
  }
  return null;
}
