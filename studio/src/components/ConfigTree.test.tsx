import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';

import { ConfigTree, isSecretKey } from './ConfigTree';

describe('isSecretKey', () => {
  it('hides what names a credential and shows what only mentions a key', () => {
    for (const k of ['password', 'Passwd', 'bootstrap_secret', 'bootstrapSecret', 'AuthToken', 'api_key', 'privateKey', 'signing_key', 'credentials']) {
      expect(isSecretKey(k), k).toBe(true);
    }
    for (const k of ['correlation_key', 'ClusterKeyFile', 'store_key_file', 'key_file', 'spec_path', 'monkey']) {
      expect(isSecretKey(k), k).toBe(false);
    }
  });
});

describe('ConfigTree', () => {
  const value = {
    port: 8090,
    tls: false,
    name: '',
    password: 'hunter2',
    nested: { deep: { token: 'abc', size: 3 }, none: null },
    subjects: ['a', 'b'],
    routes: [{ name: 'one' }, { name: 'two' }],
  };

  it('shows values, nests objects, hides credentials and leaves empty values out', () => {
    render(<ConfigTree title="Configuration" value={value} />);
    expect(screen.getByText('port')).toBeTruthy();
    expect(screen.getByText('8090')).toBeTruthy();
    expect(screen.getByText('false')).toBeTruthy();
    expect(screen.getByText('size')).toBeTruthy();
    expect(screen.getByText('a, b')).toBeTruthy();
    expect(screen.getAllByText('(hidden)').length).toBe(2);
    expect(document.body.textContent).not.toContain('hunter2');
    expect(document.body.textContent).not.toContain('abc');
    expect(screen.queryByText('none')).toBeNull();
    expect(screen.getByText('#1')).toBeTruthy();
  });

  it('shows the empty values when asked', async () => {
    const user = userEvent.setup();
    render(<ConfigTree title="Configuration" value={value} />);
    await user.click(screen.getByRole('checkbox', { name: 'empty values' }));
    expect(screen.getByText('none')).toBeTruthy();
    expect(within(document.body).getAllByText('(empty)').length).toBeGreaterThan(0);
  });

  it('says so when nothing is configured', () => {
    render(<ConfigTree title="Configuration" value={{ a: '', b: null }} />);
    expect(screen.getByText('Nothing is configured.')).toBeTruthy();
  });
});
