import { describe, expect, it } from 'vitest';

import { validate, type Schema } from './schema';

const testCase: Schema = {
  type: 'object',
  properties: {
    seed: { type: 'integer' },
    rate_tps: { type: 'number' },
    mix: { type: 'array', items: { type: 'object', required: ['use', 'weight'], properties: { use: { type: 'string' }, weight: { type: 'integer' } } } },
    defaults: { type: 'object', additionalProperties: { type: 'string' } },
    criteria: {
      type: 'object',
      additionalProperties: false,
      properties: {
        max_error_rate: { type: 'number', minimum: 0, maximum: 1 },
        max_p99_ms: { type: 'number', exclusiveMinimum: 0 },
        allowed_codes: { type: 'array', items: { type: 'string' } },
      },
    },
  },
};

const paths = (value: unknown) => validate(testCase, value).map((i) => i.path);

describe('validate', () => {
  it('accepts a case that is right, and one that says nothing', () => {
    expect(paths({ seed: 1, rate_tps: 0.5, mix: [{ use: 'a', weight: 2 }], criteria: { max_error_rate: 0, allowed_codes: ['00'] } })).toEqual([]);
    expect(paths({})).toEqual([]);
  });

  it('names the field that is wrong', () => {
    expect(paths({ seed: 1.5 })).toEqual(['seed']);
    expect(paths({ rate_tps: 'fast' })).toEqual(['rate_tps']);
    expect(paths({ criteria: { max_error_rate: 2, max_p99_ms: 0 } })).toEqual(['criteria.max_error_rate', 'criteria.max_p99_ms']);
    expect(paths({ criteria: { unknown: 1 } })).toEqual(['criteria.unknown']);
    expect(paths({ mix: [{ use: 'a' }] })).toEqual(['mix.0.weight']);
  });

  it('asks for what was added and not filled in, which would be written as null', () => {
    expect(paths({ criteria: { allowed_codes: [undefined] } })).toEqual(['criteria.allowed_codes.0']);
    expect(paths({ defaults: { pan: undefined } })).toEqual(['defaults.pan']);
  });
});
