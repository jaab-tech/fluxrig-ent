import { describe, expect, it } from 'vitest';

import { crossesInClear } from './crossesInClear';
import { tooManyAttempts } from './tooManyAttempts';

describe('crossesInClear', () => {
  it.each([
    ['https:', 'mixer.example.com', false],
    ['http:', 'mixer.example.com', true],
    ['http:', '10.0.0.5', true],
    ['http:', 'localhost', false],
    ['http:', 'studio.localhost', false],
    ['http:', '127.0.0.1', false],
    ['http:', '[::1]', false],
  ])('%s//%s gives %s', (protocol, hostname, expected) => {
    expect(crossesInClear({ protocol, hostname })).toBe(expected);
  });
});

describe('tooManyAttempts', () => {
  it.each([
    ['60', 'Too many sign-in attempts. Try again in 60 seconds.'],
    ['1', 'Too many sign-in attempts. Try again in 1 second.'],
    ['0.2', 'Too many sign-in attempts. Try again in 1 second.'],
    ['600', 'Too many sign-in attempts. Try again in 10 minutes.'],
    [null, 'Too many sign-in attempts. Try again later.'],
    ['a date', 'Too many sign-in attempts. Try again later.'],
  ])('Retry-After %s', (header, text) => {
    expect(tooManyAttempts(header)).toBe(text);
  });
});
