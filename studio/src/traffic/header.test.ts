import { describe, expect, it } from 'vitest';

import type { TrafficRecord } from './data';
import { bitmapsFor, fieldList, head, linkHeader, mtiDigits, presentIn } from './header';

const ascii = (s: string) => [...s].map((c) => c.charCodeAt(0).toString(16).padStart(2, '0')).join('');

// The data elements of a settlement decision of the showcase.
const DES = [2, 3, 4, 7, 11, 38, 39, 41, 43, 48, 49];
const rec = (over: Partial<TrafficRecord>): TrafficRecord => ({
  time: '2026-12-20T16:06:43Z',
  rack: 'rack-switch',
  gear: 'decode-reply',
  port: 'in',
  direction: 'in',
  msg_id: '01a29434-95dc-735d-b187-a830a8768b55',
  mti: '0210',
  fields: DES.map((id) => ({ id, value: 'x' })),
  named: true,
  ...over,
});

describe('the head of an ISO 8583 message', () => {
  it('explains each digit of the message type indicator', () => {
    expect(mtiDigits('0210').map((d) => d.means)).toEqual(['ISO 8583:1987', 'financial', 'response to a request', 'acquirer']);
    expect(mtiDigits('02x0')).toEqual([]);
  });

  it('builds the bitmap the data elements need, and reads it back', () => {
    expect(bitmapsFor(DES)).toEqual(['7220000006A18000']);
    expect(presentIn('7220000006A18000', 1)).toEqual(DES);
    // A data element above 64 sets bit 1 and needs a secondary bitmap.
    expect(bitmapsFor([2, 70])).toEqual(['C000000000000000', '0400000000000000']);
    expect(fieldList([2, 3, 4, 7, 11, 12])).toBe('2-4, 7, 11, 12');
  });

  it('finds the MTI and the bitmap in an ASCII frame', () => {
    const raw = ascii('0210') + ascii('7220000006A18000') + ascii('164111');
    const parts = head(rec({ raw_hex: raw }));
    expect(parts.map((p) => [p.part, p.at, p.size, p.encoding])).toEqual([
      ['Message type indicator', 0, 4, 'ASCII'],
      ['Primary bitmap', 4, 16, 'hex in ASCII'],
    ]);
    expect(parts[1].meaning).toBe('Data elements 2-4, 7, 11, 38, 39, 41, 43, 48, 49. Bit 1 is off: no secondary bitmap.');
  });

  it('finds a BCD MTI and a binary bitmap after a header the frame still holds', () => {
    const raw = '6000010002' + '0210' + '7220000006a18000' + 'ffff';
    const parts = head(rec({ raw_hex: raw }));
    expect(parts.map((p) => [p.part, p.at, p.size, p.encoding])).toEqual([
      ['Header in the frame', 0, 5, 'binary'],
      ['Message type indicator', 5, 2, 'BCD'],
      ['Primary bitmap', 7, 8, 'binary'],
    ]);
    expect(parts[0].value).toBe('6000010002');
  });

  it('gives the head from the decoded message when there is no frame, and the header the I/O gear kept', () => {
    const parts = head(rec({ metadata: { 'iso8583.raw_header': 'hex:6000010002' } }));
    expect(parts.map((p) => [p.part, p.at, p.size, p.encoding])).toEqual([
      ['Link header', undefined, 5, 'binary, as received'],
      ['Message type indicator', undefined, undefined, undefined],
      ['Primary bitmap', undefined, undefined, undefined],
    ]);
    expect(parts[0].value).toBe('6000010002');
  });

  it('decodes the TPDU the I/O gear removed, and does not repeat the header it kept', () => {
    const parts = linkHeader({
      'iso8583.raw_header': 'hex:6000038000',
      'iso8583.tpdu': '6000038000',
      'iso8583.tpdu.id': '60',
      'iso8583.tpdu.destination': '0003',
      'iso8583.tpdu.source': '8000',
    });
    expect(parts.map((p) => [p.part, p.at, p.size, p.value])).toEqual([
      ['TPDU', 0, 5, '6000038000'],
      ['TPDU ID', 0, 1, '60'],
      ['TPDU destination address', 1, 2, '0003'],
      ['TPDU source address', 3, 2, '8000'],
    ]);
    expect(parts.every((p) => p.header)).toBe(true);
  });

  it('gives the protocol header, and decodes a V.I.P. header field by field', () => {
    const parts = linkHeader({
      'iso8583.protocol_header': '16010200241122334455660000000000000000000000',
      'iso8583.visa.header_length': '22',
      'iso8583.visa.header_format': '01',
      'iso8583.visa.text_format': '02',
      'iso8583.visa.message_length': '36',
      'iso8583.dst_id': '112233',
      'iso8583.src_id': '445566',
      'iso8583.visa.round_trip': '00',
    });
    expect(parts.map((p) => [p.part, p.at, p.size, p.value])).toEqual([
      ['Protocol header', 0, 22, '16010200241122334455660000000000000000000000'],
      ['Header length', 0, 1, '22'],
      ['Header format', 1, 1, '01'],
      ['Text format', 2, 1, '02'],
      ['Total message length', 3, 2, '36'],
      ['Destination ID', 5, 3, '112233'],
      ['Source ID', 8, 3, '445566'],
      ['Round-trip control', 11, 1, '00'],
    ]);
  });

  it('has no head without an MTI', () => {
    expect(head(rec({ mti: undefined }))).toEqual([]);
  });
});
