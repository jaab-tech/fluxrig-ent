import { readFileSync } from 'node:fs';

import { expect, test as base, type Page, type Request } from '@playwright/test';

const token = process.env.FLUXRIG_API_TOKEN;

// Every write the browser makes, with its answer. The last test of this file
// finds each one in the audit trail. A request a test makes with the token
// (the request fixture, page.request) sets up or restores the Mixer and is not
// a write of Studio, so it is not kept.
type Write = { method: string; path: string; status: number; sent: string; answer: string };
const writes: Write[] = [];
// The first record the trail check reads. The Mixer and the browser run on one
// machine; the margin covers the rounding of the times.
const runStarted = new Date(Date.now() - 60_000).toISOString();

async function keepWrite(req: Request) {
  const path = new URL(req.url()).pathname;
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method())) return;
  if (!path.startsWith('/api/v1/') && !path.startsWith('/studio/api/')) return;
  const res = await req.response();
  // Chrome does not give Playwright the body of a fetch made with a Request
  // object, which is how Studio's client sends: sent is then empty.
  writes.push({ method: req.method(), path, status: res?.status() ?? 0, sent: req.postData() ?? '', answer: (await res?.text().catch(() => '')) ?? '' });
}

const test = base.extend<{ keepWrites: void }>({
  keepWrites: [
    async ({ page }, use) => {
      const pending: Promise<void>[] = [];
      page.on('requestfinished', (req) => pending.push(keepWrite(req)));
      await use();
      await Promise.all(pending);
    },
    { auto: true },
  ],
});

test.skip(!token, 'FLUXRIG_API_TOKEN is not set');

const strokeOf = (page: Page, id: string) => page.locator(`[data-node-id="${id}"] > rect`).first().getAttribute('stroke');

// A page that the Content Security Policy refuses something reports it here.
function watchPolicy(page: Page): string[] {
  const problems: string[] = [];
  page.on('console', (m) => {
    if (/Content Security Policy|Refused to/i.test(m.text())) problems.push(m.text());
  });
  page.on('pageerror', (e) => problems.push(e.message));
  return problems;
}

test('signs in, draws the topology, acts on a Rack and signs out', async ({ page }) => {
  const problems = watchPolicy(page);

  await page.goto('/studio/');
  await expect(page.getByRole('heading', { name: 'Sign in to fluxrig Studio' })).toBeVisible();
  // The logo is a file the policy of the page lets load, and the icon is served.
  const logoLoaded = (alt: string) => page.getByRole('img', { name: alt }).evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0);
  await expect.poll(() => logoLoaded('fluxrig')).toBe(true);
  expect((await page.request.get('/studio/favicon.png')).headers()['content-type']).toBe('image/png');

  // The test Mixer is on the local machine: a token typed here crosses no network.
  await expect(page.getByRole('note', { name: 'Connection' })).toHaveCount(0);
  await page.getByLabel('API token').fill('not the token');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('alert')).toContainText('The token is not valid.');

  await page.getByLabel('API token').fill(token!);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/studio\/topology$/);
  await expect.poll(() => logoLoaded('fluxrig')).toBe(true);

  // Both Racks drawn and online, each gear with the state of its Rack.
  await expect.poll(() => strokeOf(page, 'rack-east'), { timeout: 20_000 }).toBe('#16a34a');
  await expect.poll(() => strokeOf(page, 'rack-west')).toBe('#16a34a');
  await expect.poll(() => strokeOf(page, 'decode-east')).toBe('#16a34a');
  await page.screenshot({ path: 'e2e/results/topology.png' });

  // Suspend one, see it suspended, and activate it again. The middle of a Rack
  // has its gears and wires, so the click goes to its corner.
  await page.locator('[data-node-id="rack-west"]').first().click({ position: { x: 6, y: 6 } });
  const panel = page.getByRole('complementary', { name: 'Selected node' });
  await expect(panel).toContainText('rack-west');
  await page.screenshot({ path: 'e2e/results/rack-selected.png' });
  await panel.getByRole('button', { name: 'Suspend' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Suspend' }).click();
  await expect(page.getByRole('status')).toContainText('done for rack-west');
  await expect.poll(() => strokeOf(page, 'rack-west'), { timeout: 15_000 }).toBe('#dc2626');
  await expect.poll(() => strokeOf(page, 'decode-west')).toBe('#dc2626');
  await panel.getByRole('button', { name: 'Activate' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Activate' }).click();
  await expect.poll(() => strokeOf(page, 'rack-west'), { timeout: 15_000 }).toBe('#16a34a');

  // The other screens open in a sheet over the canvas, which stays behind it.
  for (const name of ['Scenarios', 'Runs', 'Audit']) {
    await rail(page, name).click();
    await expect(sheetOf(page).getByRole('heading', { level: 1, name, exact: true })).toBeVisible();
    await expect(topologyOf(page)).toBeAttached();
  }
  await rail(page, 'Topology').click();
  await expect(sheetOf(page)).toHaveCount(0);
  await expect(topologyOf(page)).toBeVisible();

  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByLabel('API token')).toBeVisible();
  // The session is gone on the Mixer too, not only in the page.
  const session = await page.request.get('/api/v1/session');
  expect(await session.json()).toEqual({ active: false });

  expect(problems).toEqual([]);
});

test('returns to sign-in with the reason when the session ends', async ({ page, request }) => {
  await page.goto('/studio/');
  await page.getByLabel('API token').fill(token!);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('navigation', { name: 'Screens' })).toBeVisible();

  // End the session behind the page's back, then make the page call the API.
  const cookies = await page.context().cookies();
  const ended = await request.delete('/api/v1/session', {
    headers: { 'X-Fluxrig-Console': '1', Cookie: cookies.map((c) => `${c.name}=${c.value}`).join('; ') },
  });
  expect(ended.status()).toBe(204);
  await rail(page, 'Scenarios').click();
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(page.getByRole('alert')).toContainText('Your session ended');
});

// An activation has no bound of its own: the Mixer registers every gear, port
// and wire, then pushes the scenario to its Racks, and on a busy disk that takes
// seconds. The wait for one is bounded by the time of the test.
const ACTIVATION = { timeout: 0 };

// The icon rail on the left names each screen.
const rail = (page: Page, name: string) => page.getByRole('navigation', { name: 'Screens' }).getByRole('link', { name, exact: true });

// Every screen but the topology opens in this sheet over the canvas.
const sheetOf = (page: Page) => page.getByRole('region', { name: 'Sheet' });
const topologyOf = (page: Page) => page.getByRole('group', { name: /Topology of/ });

// openScenario selects a scenario in its table and opens its page.
async function openScenario(page: Page, name: string) {
  await rail(page, 'Scenarios').click();
  await sheetOf(page).getByRole('button', { name: `Show ${name}`, exact: true }).click();
  await page.getByRole('complementary', { name: 'Details' }).getByRole('link', { name: 'Open', exact: true }).click();
  await expect(sheetOf(page).getByRole('heading', { level: 1, name, exact: true })).toBeVisible();
}

async function signIn(page: Page, opts: { waitForTopology?: boolean } = {}) {
  await page.goto('/studio/');
  await page.getByLabel('API token').fill(token!);
  await page.getByRole('button', { name: 'Sign in' }).click();
  if (opts.waitForTopology === false) {
    await expect(page.getByRole('navigation', { name: 'Screens' })).toBeVisible();
    return;
  }
  await expect.poll(() => strokeOf(page, 'rack-east'), { timeout: 20_000 }).toBe('#16a34a');
}

test('selects a relationship, zooms with the wheel and reads the configuration of the Mixer and a Rack', async ({ page }) => {
  const problems = watchPolicy(page);
  await signIn(page);

  // A relationship is selectable. Wires cross, and the middle of this one can
  // be under another, so the click is sent to the wire itself.
  await page.locator('polyline.calm-edge-hit[data-edge-id="wire-terminals-east-decode-east"]').dispatchEvent('click');
  const rel = page.getByRole('complementary', { name: 'Selected relationship' });
  await expect(rel).toContainText('terminals-east');
  await expect(rel).toContainText('decode-east');
  await expect(page.locator('.calm-edge-selected')).toHaveCount(1);

  // A gear lists its ports, each joined or empty.
  await page.locator('g[data-node-id="conductor-east"]').first().click({ force: true });
  const gear = page.getByRole('complementary', { name: 'Selected node' });
  await expect(gear.getByRole('heading', { name: 'Ports' })).toBeVisible();
  await expect(gear.getByText('connected').first()).toBeVisible();
  await expect(gear.getByText('empty').first()).toBeVisible();
  // The ports are on the drawing itself, and one can be selected there.
  const marks = page.locator('g.calm-port[data-port-id^="conductor-east|"]');
  await expect(marks.first()).toBeAttached();
  expect(await marks.count()).toBeGreaterThan(2);
  await expect(page.locator('g.calm-port-joined').first()).toBeAttached();
  await expect(page.locator('g.calm-port-empty').first()).toBeAttached();
  // A port's name is not drawn until the pointer is on it.
  const label = page.locator('g.calm-port[data-port-id="conductor-east|input|in"] + text.calm-port-label');
  const shown = () => label.evaluate((el) => getComputedStyle(el).display);
  expect(await shown()).toBe('none');
  await page.locator('g.calm-port[data-port-id="conductor-east|input|in"] circle.calm-port-hit').hover({ force: true });
  await expect.poll(shown).not.toBe('none');
  await expect(label).toHaveText('in');
  await page.mouse.move(0, 0);
  await expect.poll(shown).toBe('none');
  await page.screenshot({ path: 'e2e/results/ports.png' });
  await page.locator('g.calm-port[data-port-id="conductor-east|input|in"] circle.calm-port-hit').click({ force: true });
  const port = page.getByRole('complementary', { name: 'Selected port' });
  await expect(port.getByRole('heading', { name: /Port in/ })).toBeVisible();
  await expect(page.locator('.calm-port-selected')).toHaveCount(1);
  await page.screenshot({ path: 'e2e/results/port-selected.png' });

  // The wheel zooms the canvas.
  const canvas = topologyOf(page);
  const width = async () => Number(await page.locator('svg.calm-diagram').getAttribute('width'));
  const before = await width();
  await canvas.hover();
  await page.mouse.wheel(0, -400);
  await expect.poll(width).toBeGreaterThan(before);

  // The Mixer and a Rack show their configuration; credentials are not in the page.
  await page.locator('g[data-node-id="mixer"]').first().click({ force: true });
  const panel = page.getByRole('complementary', { name: 'Selected node' });
  await expect(panel.getByText('Mixer configuration (read only)')).toBeVisible();
  // A section with many keys starts closed.
  await panel.locator('summary', { hasText: /^Mixer\s*$/ }).click();
  await expect(panel.getByText('MaxHops')).toBeVisible();
  // The centre of a Rack is covered by its gears, so the click goes to its corner.
  await page.locator('g[data-node-id="rack-east"]').first().click({ position: { x: 6, y: 6 }, force: true });
  await expect(panel.getByText('Rack configuration (read only)')).toBeVisible();
  await expect(panel).not.toContainText(token!);

  // The panel collapses to a strip on the edge, which gives the canvas the width.
  const canvasWidth = async () => (await canvas.boundingBox())!.width;
  const withPanel = await canvasWidth();
  await page.getByRole('button', { name: 'Collapse the panel' }).click();
  await expect(page.getByRole('complementary')).toHaveCount(0);
  await expect.poll(canvasWidth).toBeGreaterThan(withPanel + 200);
  await page.screenshot({ path: 'e2e/results/panel-collapsed.png' });
  await page.getByRole('button', { name: 'Expand the panel' }).click();
  await expect(page.getByRole('complementary')).toHaveCount(1);

  expect(problems).toEqual([]);
});

test('switches between light and dark, and keeps the choice', async ({ page }) => {
  await signIn(page);
  const theme = () => page.locator('html').getAttribute('data-theme');
  await page.getByRole('button', { name: 'Light' }).click();
  expect(await theme()).toBe('light');
  await page.screenshot({ path: 'e2e/results/light.png' });
  await page.getByRole('button', { name: 'Dark' }).click();
  expect(await theme()).toBe('dark');
  await expect.poll(() => strokeOf(page, 'rack-east')).toBe('#16a34a');
  await page.screenshot({ path: 'e2e/results/dark.png' });
  await page.reload();
  await expect(page.getByRole('button', { name: 'Dark' })).toHaveAttribute('aria-pressed', 'true');
  // Leave the browser profile as found.
  await page.getByRole('button', { name: 'System' }).click();
});

// Needs the spec the scenario names to be where the Mixer runs: see README.md.
test('shows the protocol reference of the spec a gear uses, inside Studio', async ({ page }) => {
  const problems = watchPolicy(page);
  await signIn(page);
  await page.locator('g[data-node-id="encode-scheme-a-west"]').first().click({ force: true });
  const panel = page.getByRole('complementary', { name: 'Selected node' });
  await expect(panel.getByText('examples/specs/iso8583-v87-ascii.yaml').first()).toBeVisible();
  await panel.getByRole('link', { name: /Protocol reference/ }).click();
  await expect(page).toHaveURL(/\/studio\/spec\/encode-scheme-a-west$/);
  const frame = page.frameLocator('iframe[title^="Protocol reference"]');
  await expect(frame.getByText('Data elements').first()).toBeVisible({ timeout: 15_000 });
  await page.screenshot({ path: 'e2e/results/spec.png' });
  // The reference is a sheet: closing it gives the canvas back.
  await sheetOf(page).getByRole('button', { name: 'Close', exact: true }).click();
  await expect(page).toHaveURL(/\/studio\/topology$/);
  await expect(sheetOf(page)).toHaveCount(0);
  expect(problems).toEqual([]);
});

// Adds one version to the store (the Mixer cannot delete one), so it wants a
// Mixer that can be thrown away, as `make studio-preview` is. The new version
// is the active one with its patch number raised and a comment on top, so
// uploading it again changes nothing. A version's number is in the document
// (meta.version) as well as in its tag, and the Mixer marks the active version
// by the first.
test('lists the scenarios, compares two versions and activates one, then the other', async ({ page, request }) => {
  const problems = watchPolicy(page);
  const auth = { Authorization: `Bearer ${token!}` };
  const list = (await (await request.get('/api/v1/scenarios', { headers: auth })).json()) as Array<{ name: string; tag: string; active: boolean }>;
  const active = list.find((v) => v.active)!;
  const original = await (await request.get(`/api/v1/scenarios/${active.name}/${active.tag}`, { headers: auth })).text();
  const [major, minor, patch] = active.tag.replace(/^v/, '').split('.').map(Number);
  const next = `${major}.${minor}.${patch + 1}`;
  const other = `v${next}`;
  const edited = `# a version for the end-to-end test\n${original.replace(/(version:\s*")[^"]+(")/, `$1${next}$2`)}`;
  const up = await request.post('/api/v1/scenarios', { headers: auth, data: edited });
  expect(up.status(), await up.text()).toBe(201);

  await signIn(page);
  await openScenario(page, active.name);
  await expect(page.getByRole('heading', { level: 2, name: `${active.name}:${active.tag}` })).toBeVisible();
  // The document is in the editor, which lives in a shadow root.
  await expect(page.getByRole('region', { name: /Document of/ }).getByText('payment_switch_two_regions').first()).toBeVisible();

  // The list of versions can be put away, which widens the document.
  const doc = page.getByRole('region', { name: /Document of/ });
  const width = async () => (await doc.boundingBox())!.width;
  const narrow = await width();
  await page.getByRole('complementary', { name: 'Versions' }).getByRole('button', { name: 'Hide' }).click();
  await expect.poll(width).toBeGreaterThan(narrow + 200);
  await page.screenshot({ path: 'e2e/results/scenario-wide.png' });
  await page.getByRole('button', { name: 'Show versions' }).click();
  await expect.poll(width).toBe(narrow);

  await page.getByLabel('Compare with').selectOption(other);
  const diff = page.getByRole('region', { name: /Differences between/ });
  await expect(diff.getByText('a version for the end-to-end test')).toBeVisible();
  await page.screenshot({ path: 'e2e/results/scenario-diff.png' });

  // Activate the other version, then the first again.
  await page.getByLabel('Compare with').selectOption('');
  await page.getByRole('button', { name: other, exact: true }).click();
  await page.getByRole('button', { name: 'Activate', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Activate' }).click();
  await expect(page.getByRole('status')).toContainText(`Activated ${active.name}:${other}`, ACTIVATION);
  await page.getByRole('button', { name: active.tag, exact: true }).click();
  await page.getByRole('button', { name: 'Activate', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Activate' }).click();
  await expect(page.getByRole('status')).toContainText(`Activated ${active.name}:${active.tag}`, ACTIVATION);

  expect(problems).toEqual([]);
});

// Files a version of its own scenario, saves another from the editor and
// activates it, then activates what was active before. It wants a Mixer that
// can be thrown away.
test('edits a test case, saves a new version, compares it and activates it', async ({ page, request }) => {
  const problems = watchPolicy(page);
  const auth = { Authorization: `Bearer ${token!}` };
  type Version = { name: string; tag: string; hash: string; active: boolean };
  const list = async () => (await (await request.get('/api/v1/scenarios', { headers: auth })).json()) as Version[];
  const before = (await list()).find((v) => v.active)!;
  const fixture = readFileSync(new URL('./fixtures/load_edit.yaml', import.meta.url), 'utf8');
  const up = await request.post('/api/v1/scenarios', { headers: auth, data: fixture });
  expect(up.status(), await up.text()).toBe(201);

  try {
    await signIn(page);
    await openScenario(page, 'e2e_load_edit');
    await page.getByRole('button', { name: 'v1.0.0', exact: true }).click();
    await page.getByRole('link', { name: 'Edit test cases' }).click();

    const rate = page.getByRole('spinbutton', { name: /rate_tps/ });
    await expect(rate).toHaveValue('50');
    await expect(page.getByRole('button', { name: 'Save as new version' })).toBeDisabled();
    await rate.fill('80');
    await page.getByRole('spinbutton', { name: /max_error_rate/ }).fill('0.05');
    const version = await page.getByRole('textbox', { name: 'New version' }).inputValue();

    await page.getByRole('button', { name: 'Review changes' }).click();
    const diff = page.getByRole('region', { name: 'Changes from v1.0.0' });
    await expect(diff.getByText('80').first()).toBeVisible();
    await page.screenshot({ path: 'e2e/results/test-case-editor.png', fullPage: true });

    await page.getByRole('button', { name: 'Save as new version' }).click();
    await expect(page.getByRole('status', { name: 'Saved version' })).toContainText(`Saved as e2e_load_edit:v${version}`);

    // The stored document differs from the first only in what was changed.
    const stored = await (await request.get(`/api/v1/scenarios/e2e_load_edit/v${version}`, { headers: auth })).text();
    expect(stored).toBe(
      fixture
        .replace('version: "1.0.0"', `version: "${version}"`)
        .replace('rate_tps: 50', 'rate_tps: 80')
        .replace('max_error_rate: 0.01', 'max_error_rate: 0.05'),
    );

    await page.getByRole('link', { name: 'Open it' }).click();
    const mine = (await list()).filter((v) => v.name === 'e2e_load_edit');
    for (const v of mine) await expect(page.getByRole('region', { name: 'Sheet' }).getByText(v.hash.slice(0, 12))).toBeVisible();
    await page.getByRole('button', { name: 'Activate', exact: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Activate' }).click();
    await expect(page.getByRole('status')).toContainText(`Activated e2e_load_edit:v${version}`, ACTIVATION);
    expect(problems).toEqual([]);
  } finally {
    const back = await request.post(`/api/v1/scenarios/${before.name}/${before.tag}/activate`, { headers: auth });
    expect(back.status(), await back.text()).toBe(200);
  }
});

// Writes a mistake in the whole document, sees it marked, puts it right, saves
// and activates, then activates what was active before.
test('edits a scenario, sees what is wrong while typing, saves and activates', async ({ page, request }) => {
  const problems = watchPolicy(page);
  const auth = { Authorization: `Bearer ${token!}` };
  type Version = { name: string; tag: string; active: boolean };
  const list = async () => (await (await request.get('/api/v1/scenarios', { headers: auth })).json()) as Version[];
  const before = (await list()).find((v) => v.active)!;
  const fixture = readFileSync(new URL('./fixtures/load_edit.yaml', import.meta.url), 'utf8').replace('name: e2e_load_edit', 'name: e2e_yaml_edit');
  const up = await request.post('/api/v1/scenarios', { headers: auth, data: fixture });
  expect(up.status(), await up.text()).toBe(201);

  try {
    await signIn(page);
    await openScenario(page, 'e2e_yaml_edit');
    await page.getByRole('button', { name: 'v1.0.0', exact: true }).click();
    await page.getByRole('link', { name: 'Edit scenario' }).click();
    const editor = page.getByRole('textbox', { name: 'Editor of e2e_yaml_edit:v1.0.0' });
    await expect(page.getByText('The Mixer finds nothing wrong.')).toBeVisible();
    const save = page.getByRole('button', { name: 'Save as new version' });
    await expect(save).toBeDisabled();

    // A wire to a gear that does not exist, added at the end.
    await editor.click();
    await page.keyboard.press('ControlOrMeta+End');
    await page.keyboard.insertText('\nwires:\n  - from: driver.out\n    to: ghost.in\n');
    const findings = page.getByRole('region', { name: 'Findings' });
    await expect(findings).toContainText('target gear "ghost" is not defined');
    await expect(findings.getByRole('button', { name: /^line \d+$/ })).toBeVisible();
    await expect(page.locator('.cm-lint-marker-error')).toBeVisible();
    await expect(save).toBeDisabled();
    await page.screenshot({ path: 'e2e/results/scenario-editor-error.png' });

    // Taken out again, with a harmless change instead.
    for (let i = 0; i < 4; i++) await page.keyboard.press('ControlOrMeta+z');
    await page.keyboard.press('ControlOrMeta+End');
    await page.keyboard.insertText('\n# edited in Studio\n');
    await expect(page.getByText('The Mixer finds nothing wrong.')).toBeVisible();
    await expect(save).toBeEnabled();
    const version = await page.getByRole('textbox', { name: 'New version' }).inputValue();
    await save.click();
    await expect(page.getByRole('status', { name: 'Saved version' })).toContainText(`Saved as e2e_yaml_edit:v${version}`);

    await page.getByRole('button', { name: 'Activate it' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Activate' }).click();
    await expect(page.getByText(`Activated e2e_yaml_edit:v${version}.`)).toBeVisible(ACTIVATION);
    await expect.poll(async () => (await list()).find((v) => v.active)?.name).toBe('e2e_yaml_edit');

    // Closing a page of a section goes back to its table, and the table
    // activates too: the one that was active can be activated again.
    await sheetOf(page).getByRole('button', { name: 'Close', exact: true }).click();
    await expect(page).toHaveURL(/\/studio\/scenarios(\?|$)/);
    await expect(sheetOf(page).getByRole('heading', { level: 1, name: 'Scenarios', exact: true })).toBeVisible();
    await sheetOf(page).getByRole('button', { name: `Show ${before.name}`, exact: true }).click();
    await expect(page.getByRole('complementary', { name: 'Details' }).getByRole('button', { name: /^Activate v/ })).toBeVisible();
    expect(problems).toEqual([]);
  } finally {
    const back = await request.post(`/api/v1/scenarios/${before.name}/${before.tag}/activate`, { headers: auth });
    expect(back.status(), await back.text()).toBe(200);
  }
});

// The trail needs record.enabled on the Mixer, as `make studio-preview` has.
// SEAL is how long the test looks for a record to be sealed.
const SEAL = 30_000;
test('reads the audit trail, finds what was just done and verifies the chain', async ({ page, request }) => {
  // The look for the record waits up to SEAL for its seal, and the rest of the
  // test comes after it.
  test.setTimeout(SEAL + 30_000);
  const problems = watchPolicy(page);
  const auth = { Authorization: `Bearer ${token!}` };
  type Version = { name: string; tag: string; urn: string; active: boolean };
  const active = ((await (await request.get('/api/v1/scenarios', { headers: auth })).json()) as Version[]).find((v) => v.active)!;
  const again = await request.post(`/api/v1/scenarios/${active.name}/${active.tag}/activate`, { headers: auth });
  expect(again.status(), await again.text()).toBe(200);

  await signIn(page);
  await rail(page, 'Audit').click();
  const table = page.getByRole('table', { name: 'Audit records' });
  // A record shows once it is sealed. The newest activation on the screen is
  // this one when the row at the top names its URN: an earlier activation of
  // the same scenario, or of another, can be there until the seal is made.
  const newest = table.getByRole('row').filter({ hasText: 'scenario.activate' }).first();
  await expect
    .poll(
      async () => {
        await page.getByRole('button', { name: 'Refresh', exact: true }).click();
        await expect(table).toBeVisible();
        return (await newest.textContent()) ?? '';
      },
      { timeout: SEAL, intervals: [2000] },
    )
    .toContain(active.urn);
  // The record opens beside the table, which stays.
  await newest.getByRole('button', { name: /^Show record \d+$/ }).click();
  const details = page.getByRole('complementary', { name: 'Details' });
  await expect(details.getByText(`"urn": "${active.urn}"`)).toBeVisible();
  await expect(table).toBeVisible();
  await page.screenshot({ path: 'e2e/results/audit-record.png' });

  await page.getByRole('button', { name: 'Verify the chain' }).click();
  await expect(page.getByRole('status', { name: 'Verification' })).toContainText('The chain verifies');

  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export' }).click();
  expect((await download).suggestedFilename()).toMatch(/^audit-.*\.ndjson$/);
  await page.screenshot({ path: 'e2e/results/audit.png' });

  // From a Rack of the topology to its records.
  await rail(page, 'Topology').click();
  await page.locator('g[data-node-id="rack-east"]').first().click({ position: { x: 6, y: 6 }, force: true });
  await page.getByRole('link', { name: 'Audit records of this Rack' }).click();
  await expect(page.getByRole('combobox', { name: 'Rack' })).toHaveValue('rack-east');
  await expect(table.getByText('rack-east').first()).toBeVisible();

  expect(problems).toEqual([]);
});

// Needs the load scenario of the simulator active on the Mixer, with its spec in
// the store: `make studio-preview PREVIEW_SCENARIO=test/robot/suites/simulator/scenario_load_run.yaml
// PREVIEW_SPECS_DIR=<the engine's examples/specs>` sets it up.
test('starts a run of a test case, follows it, and opens its result', async ({ page, request }) => {
  // The run lasts its duration, and its result shows when the Mixer seals it.
  test.setTimeout(120_000);
  const problems = watchPolicy(page);
  const auth = { Authorization: `Bearer ${token!}` };
  const scenarios = (await (await request.get('/api/v1/scenarios', { headers: auth })).json()) as Array<{ urn: string; hash: string; active: boolean }>;
  const active = scenarios.find((v) => v.active)!;
  test.skip(!active.urn.startsWith('simulation_load_run'), 'the load scenario of the simulator is not the active one');

  await signIn(page, { waitForTopology: false });
  await rail(page, 'Runs').click();
  await page.getByRole('link', { name: 'Start a run' }).click();
  const panel = page.getByRole('region', { name: 'Start a run' });
  await expect(panel.getByRole('combobox', { name: 'Test case' })).toHaveValue('smoke');
  const id = `e2e-${Date.now().toString(36)}`;
  await panel.getByRole('textbox', { name: 'Run id' }).fill(id);
  await panel.getByRole('button', { name: 'Start the run' }).click();

  // Its first report opens its own page, and its progress shows while it goes
  // on. The Runs page lists it among the runs going on.
  const card = page.getByRole('article', { name: `Run ${id}` });
  await expect(card).toBeVisible({ timeout: 20_000 });
  await expect(page).toHaveURL(new RegExp(`/studio/runs/live/[^/]+/${id}$`));
  await expect(sheetOf(page).getByRole('heading', { level: 1, name: id })).toBeVisible();
  await expect(card.getByText('Running')).toBeVisible();
  await expect.poll(async () => Number((await card.locator('dt:text-is("Sent") + dd').textContent())?.replace(/[^0-9]/g, '') ?? 0), { timeout: 20_000 }).toBeGreaterThan(20);
  await expect(card.locator('canvas').first()).toBeVisible({ timeout: 20_000 });
  await page.screenshot({ path: 'e2e/results/run-live.png', fullPage: true });

  // It ends by itself (the scenario's duration), and the result is in the trail
  // once the Mixer has sealed it.
  await expect(card.getByText('Ended')).toBeVisible({ timeout: 40_000 });
  // Each look reads the trail once; one that comes before the seal says so, and
  // the next finds it.
  const resultPage = /\/studio\/runs\/\d+$/;
  const giveUp = Date.now() + 60_000;
  while (!resultPage.test(page.url())) {
    expect(Date.now(), 'the result was never sealed').toBeLessThan(giveUp);
    await card.getByRole('button', { name: 'Look for the result' }).click();
    await page.waitForURL(resultPage, { timeout: 4000 }).catch(() => undefined);
  }

  // The result opens in the sheet.
  const result = sheetOf(page);
  await expect(result.getByRole('heading', { name: id })).toBeVisible();
  await expect(result.getByText('Passed')).toBeVisible();
  // The verdict names the bytes that produced it.
  await expect(result.getByRole('link', { name: active.urn })).toBeVisible();
  await expect(result.getByText(active.hash)).toBeVisible();
  await expect(result.getByRole('table', { name: 'Criteria' }).getByText('max_p99_ms')).toBeVisible();
  await expect(result.getByRole('img', { name: 'Round trips' }).locator('canvas')).toBeVisible();
  await page.screenshot({ path: 'e2e/results/run-result.png', fullPage: true });

  // Closed, the result goes back to the Runs page, whose table lists the run.
  await result.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(page).toHaveURL(/\/studio\/runs(\?|$)/);
  await page.getByRole('table', { name: 'Runs in the trail' }).getByRole('button', { name: `Show ${id}`, exact: true }).click();
  await expect(page.getByRole('complementary', { name: 'Details' })).toContainText(active.urn);
  expect(problems).toEqual([]);
});


test('shows the rates of a gear while a run goes on, and that it is idle after', async ({ page, request }) => {
  test.setTimeout(150_000);
  const problems = watchPolicy(page);
  const auth = { Authorization: `Bearer ${token!}` };
  const scenarios = (await (await request.get('/api/v1/scenarios', { headers: auth })).json()) as Array<{ urn: string; active: boolean }>;
  test.skip(!scenarios.find((v) => v.active)?.urn.startsWith('simulation_load_run'), 'the load scenario of the simulator is not the active one');

  await signIn(page, { waitForTopology: false });
  await rail(page, 'Runs').click();
  await page.getByRole('link', { name: 'Start a run' }).click();
  const panel = page.getByRole('region', { name: 'Start a run' });
  await panel.getByRole('textbox', { name: 'Run id' }).fill(`e2e-m-${Date.now().toString(36)}`);
  await panel.getByRole('button', { name: 'Start the run' }).click();
  await expect(page.getByText('Running').first()).toBeVisible({ timeout: 20_000 });

  // The gear that answers reports what it processed, in batches of seconds.
  await rail(page, 'Topology').click();
  await expect.poll(() => page.locator('[data-node-id="issuer"]').count(), { timeout: 20_000 }).toBeGreaterThan(0);
  // The canvas follows the run: the run links to its sheet, its gears are
  // marked, and each writes its rates inside it.
  await expect(page.getByRole('list', { name: 'Runs going on' }).getByRole('link').first()).toBeVisible();
  await expect(page.locator('[data-node-id="issuer"].calm-run').first()).toBeAttached();
  await expect(page.locator('[data-node-id="load"].calm-run').first()).toBeAttached();
  // The run measures its rate from its second report on.
  await expect(page.getByRole('list', { name: 'Runs going on' }).getByRole('link').first()).toContainText(/ sent · [1-9][0-9.]*\/s/, { timeout: 20_000 });
  await expect(page.locator('[data-node-id="issuer"] > .calm-flow').first()).toContainText(/ in · .* out \/s/, { timeout: 30_000 });
  await page.screenshot({ path: 'e2e/results/run-on-canvas.png', fullPage: true });
  // Each wire is drawn by what it delivers, and tells it when selected.
  await expect(page.locator('polyline.calm-edge.calm-edge-busy[data-edge-id="wire-watch-issuer"]')).toBeAttached({ timeout: 30_000 });
  await page.locator('polyline.calm-edge-hit[data-edge-id="wire-watch-issuer"]').dispatchEvent('click');
  const wire = page.getByRole('complementary', { name: 'Selected relationship' }).getByRole('region', { name: 'Metrics' });
  await expect(wire.getByText('live', { exact: true })).toBeVisible();
  await expect(wire.locator('dt:text-is("Messages delivered") + dd')).toContainText('/s');
  await expect(wire).toContainText('watch.out->issuer.in');
  await page.screenshot({ path: 'e2e/results/wire-metrics.png', fullPage: true });
  await page.getByRole('button', { name: 'Top down' }).click();
  await expect(page.locator('[data-node-id="issuer"] > .calm-flow').first()).toContainText(/ in · .* out \/s/);
  await page.screenshot({ path: 'e2e/results/run-on-canvas-down.png', fullPage: true });
  await page.getByRole('button', { name: 'Left to right' }).click();
  await page.locator('[data-node-id="issuer"]').click();
  const metrics = page.getByRole('region', { name: 'Metrics' });
  await expect(metrics.getByText('live')).toBeVisible({ timeout: 30_000 });
  const rate = async () => Number((await metrics.locator('dt:text-is("Messages in") + dd').textContent())?.replace(/[^0-9.]/g, '') ?? 0);
  await expect.poll(rate, { timeout: 30_000 }).toBeGreaterThan(0);
  // Under a millisecond the time is written in microseconds.
  await expect(metrics.locator('dt:text-is("Time per message") + dd')).toContainText(/\d (ms|µs)$/);
  await page.screenshot({ path: 'e2e/results/gear-metrics-live.png', fullPage: true });
  // Two batches make a line.
  await expect(metrics.locator('canvas').first()).toBeVisible({ timeout: 30_000 });

  // When the run ends nothing more arrives, and the panel says idle, with zero.
  await expect(metrics.getByText(/idle, last batch/)).toBeVisible({ timeout: 90_000 });
  await expect.poll(rate, { timeout: 10_000 }).toBe(0);
  await page.screenshot({ path: 'e2e/results/gear-metrics-idle.png', fullPage: true });
  // The run ended: the canvas no longer marks its gears, nor links to it.
  await expect(page.locator('.calm-run')).toHaveCount(0);
  await expect(page.getByRole('list', { name: 'Runs going on' })).toHaveCount(0);

  // A Rack reports what its bus carried.
  await page.locator('[data-node-id="sim-node-01"]').click();
  const bus = page.getByRole('region', { name: 'Metrics' });
  await expect(bus.getByText('Published', { exact: true })).toBeVisible();
  await page.screenshot({ path: 'e2e/results/rack-metrics.png', fullPage: true });
  expect(problems).toEqual([]);
});

test('shows the Mixer, counts its logs, opens the lines of an entity and reads a stored version by its hash', async ({ page, request }) => {
  const problems = watchPolicy(page);
  const auth = { Authorization: `Bearer ${token!}` };
  const health = (await (await request.get('/api/v1/health', { headers: auth })).json()) as { version: string };
  const scenarios = (await (await request.get('/api/v1/scenarios', { headers: auth })).json()) as Array<{ name: string; tag: string; hash: string; active: boolean }>;
  const active = scenarios.find((v) => v.active)!;

  await signIn(page, { waitForTopology: false });
  await rail(page, 'Mixer').click();
  const status = page.getByLabel('Mixer status');
  await expect(status).toContainText('ok');
  await expect(status).toContainText(health.version);
  await expect(status).toContainText(`${active.name}`);
  await expect(page.getByLabel('Audit trail counters')).toContainText('Records written');
  await expect(page.getByLabel('Store totals')).toContainText('scenario');

  // The logs: the counts of the window by source, then the lines of one Rack.
  await rail(page, 'Logs').click();
  const rack = 'rack-east';
  await page.getByRole('table', { name: 'Sources of logs' }).getByRole('button', { name: `Show ${rack}`, exact: true }).click();
  const details = page.getByRole('complementary', { name: 'Details' });
  await expect(details.getByText('Every level')).toBeVisible();
  await details.getByRole('link', { name: 'Read its lines' }).click();
  await expect(page.getByRole('heading', { name: `Logs of ${rack}` })).toBeVisible();
  const lines = page.getByLabel('Log lines');
  await expect(lines.getByRole('listitem').first()).toBeVisible();
  await expect(lines.getByRole('listitem').first()).toContainText(rack);
  await page.getByLabel('Search the lines').fill('no line holds this text 7f3a');
  await page.getByLabel('Search the lines').press('Enter');
  await expect(page.getByText('No line to show.')).toBeVisible();

  // The store: found by the start of its hash, opened, and read as stored. The
  // address ends in the version tag, and loads Studio when opened directly.
  await rail(page, 'Store').click();
  await page.getByLabel('Find by hash or name').fill(active.hash.slice(0, 10));
  const found = page.getByRole('table', { name: 'What the store holds' }).getByRole('button', { name: /^Show / });
  await expect(found).toHaveCount(1);
  await found.click();
  await page.getByRole('complementary', { name: 'Details' }).getByRole('link', { name: `Show the stored bytes of ${active.tag}` }).click();
  await expect(page.getByLabel('Stored version')).toContainText(`sha256:${active.hash}`);
  await expect(page.getByLabel(`${active.name}:${active.tag} as stored`)).toBeVisible();
  await page.reload();
  await expect(page.getByLabel('Stored version')).toContainText(`sha256:${active.hash}`);

  expect(problems).toEqual([]);
});

test('follows the logs of a Rack live, pauses and resumes', async ({ page, request }) => {
  const problems = watchPolicy(page);
  const auth = { Authorization: `Bearer ${token!}` };
  const racks = (await (await request.get('/api/v1/racks', { headers: auth })).json()) as Array<{ name: string; machine_id: string }>;
  const rack = racks.find((r) => r.name === 'rack-east')!;
  // A change of log level makes the Rack write two lines of its own.
  const setLevel = async (level: string) => {
    const r = await request.post(`/api/v1/racks/${rack.machine_id}/log-level`, { headers: auth, data: { level } });
    expect(r.ok()).toBe(true);
  };

  await signIn(page, { waitForTopology: false });
  await page.goto(`/studio/logs/live?entity=${rack.name}`);
  await expect(page.getByRole('heading', { name: `Live logs of ${rack.name}` })).toBeVisible();
  await expect(page.getByLabel('Stream')).toContainText('Following the lines as they arrive');
  const lines = page.getByLabel('Log lines');

  await setLevel('debug');
  await expect(lines.getByText('Log Level Dynamically Updated').first()).toBeVisible({ timeout: 15_000 });
  await expect(lines.getByRole('listitem').first()).toContainText(rack.name);
  const before = await lines.getByRole('listitem').count();
  await page.screenshot({ path: 'e2e/results/logs-live.png' });

  // Paused, the page keeps what it shows and counts what arrives.
  await page.getByRole('button', { name: 'Pause' }).click();
  await setLevel('info');
  await expect(page.getByRole('alert')).toContainText(/Paused\. [1-9]\d* new lines arrived since/, { timeout: 15_000 });
  await expect(lines.getByRole('listitem')).toHaveCount(before);
  await page.getByRole('button', { name: 'Resume' }).click();
  await expect.poll(() => lines.getByRole('listitem').count()).toBeGreaterThan(before);

  // The stored lines keep the filters of the tail.
  await page.getByRole('link', { name: 'Read the stored lines' }).click();
  await expect(page.getByRole('heading', { name: `Logs of ${rack.name}` })).toBeVisible();

  expect(problems).toEqual([]);
});

test('resizes the sheet and the panel, and keeps their widths', async ({ page }) => {
  const problems = watchPolicy(page);
  await signIn(page);
  await page.evaluate(() =>
    Object.keys(localStorage)
      .filter((k) => k.endsWith('.width') || k.endsWith('.docked') || k.endsWith('.full'))
      .forEach((k) => localStorage.removeItem(k)),
  );
  const widthOf = async (name: string, role: 'complementary' | 'region' = 'complementary') =>
    Math.round((await page.getByRole(role, { name }).boundingBox())!.width);
  // drag moves the handle by dx from its middle.
  const drag = async (handle: string, dx: number) => {
    const box = (await page.getByRole('separator', { name: handle }).boundingBox())!;
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + dx / 2, y);
    await page.mouse.move(x + dx, y);
    await page.mouse.up();
  };

  // The sheet grows to the left, in each mode with its own width, and keeps it.
  await rail(page, 'Logs').click();
  await expect(sheetOf(page).getByRole('heading', { level: 1, name: 'Logs', exact: true })).toBeVisible();
  const wide = await widthOf('Sheet', 'region');
  await drag('Resize the sheet', 200);
  expect(await widthOf('Sheet', 'region')).toBe(wide - 200);
  await page.reload();
  await expect(sheetOf(page)).toBeVisible();
  expect(await widthOf('Sheet', 'region')).toBe(wide - 200);
  await page.getByRole('button', { name: 'Dock to the side' }).click();
  const docked = await widthOf('Sheet', 'region');
  expect(docked).toBeLessThan(wide);
  await drag('Resize the sheet', -100);
  expect(await widthOf('Sheet', 'region')).toBe(docked + 100);
  await page.getByRole('button', { name: 'Widen' }).click();
  expect(await widthOf('Sheet', 'region')).toBe(wide - 200);
  // A double click gives the usual width back.
  await page.getByRole('separator', { name: 'Resize the sheet' }).dblclick();
  expect(await widthOf('Sheet', 'region')).toBe(wide);
  // Docked, the sheet leaves some of the canvas in view however far it is dragged.
  await page.getByRole('button', { name: 'Dock to the side' }).click();
  await drag('Resize the sheet', -2000);
  const main = (await page.getByRole('main').boundingBox())!;
  const sheetBox = (await sheetOf(page).boundingBox())!;
  expect(Math.round(sheetBox.x - main.x)).toBeGreaterThanOrEqual(160);
  await page.getByRole('separator', { name: 'Resize the sheet' }).dblclick();
  await page.getByRole('button', { name: 'Widen' }).click();
  // Full width, the sheet takes all the room beside the rail, and gives it back.
  await page.getByRole('button', { name: 'Full width' }).click();
  await expect.poll(async () => Math.round((await sheetOf(page).boundingBox())!.width)).toBe(Math.round(main.width));
  await page.getByRole('button', { name: 'Exit full width' }).click();
  expect(await widthOf('Sheet', 'region')).toBe(wide);
  await page.screenshot({ path: 'e2e/results/resized.png' });

  // The panel of the canvas grows to the left, from the keyboard too.
  await rail(page, 'Topology').click();
  await page.locator('[data-node-id="rack-west"]').first().click({ position: { x: 6, y: 6 } });
  const panel = await widthOf('Selected node');
  await page.getByRole('separator', { name: 'Resize the panel' }).focus();
  await page.keyboard.press('ArrowLeft');
  expect(await widthOf('Selected node')).toBe(panel + 16);
  await page.getByRole('separator', { name: 'Resize the panel' }).dblclick();

  expect(problems).toEqual([]);
});

// The M8 acceptance: traffic between two gears of one Rack appears, masked, and
// each pair shows its round trip. It needs the traffic scenario active
// (e2e/fixtures/traffic_scenario.yaml, see the README) and skips itself otherwise.
test('watches the traffic of two gears of one Rack, masked, with each pair and its round trip', async ({ page, request }) => {
  test.setTimeout(60_000);
  const problems = watchPolicy(page);
  const auth = { Authorization: `Bearer ${token!}` };
  const scenarios = (await (await request.get('/api/v1/scenarios', { headers: auth })).json()) as Array<{ urn: string; active: boolean }>;
  test.skip(!scenarios.find((v) => v.active)?.urn.startsWith('studio_traffic'), 'the traffic scenario is not the active one');

  await signIn(page, { waitForTopology: false });
  await expect.poll(() => strokeOf(page, 'traffic-node-01'), { timeout: 20_000 }).toBe('#16a34a');
  await page.locator('g[data-node-id="decode-request"]').first().click({ force: true });
  const panel = page.getByRole('complementary', { name: 'Selected node' });
  await panel.getByRole('link', { name: 'Watch traffic' }).click();
  // The gear's ports are the ones watched.
  await expect(page).toHaveURL(/\/studio\/traffic\/traffic-node-01\?port=decode-request\.in&port=decode-request\.out&port=decode-request\.error$/);

  // The reply side joins, so the pairs show.
  const reply = page.getByRole('group', { name: 'Ports to watch' }).getByRole('group', { name: 'decode-reply', exact: true });
  for (const port of ['in', 'out']) {
    // The box follows the address, which changes after the click.
    const box = reply.getByRole('checkbox', { name: `decode-reply.${port}`, exact: true });
    await box.click();
    await expect(box).toBeChecked();
    await expect(page).toHaveURL(new RegExp(`port=decode-reply\\.${port}(&|$)`));
  }
  await expect(page.getByRole('status', { name: 'Stream' })).toHaveText(/Following\. Values the spec marks sensitive are masked\./);
  await page.getByLabel('Messages to show').selectOption('out');

  const messages = page.getByRole('table', { name: 'Messages' });
  const replyRow = messages.getByRole('row').filter({ hasText: '0110 Authorization Response' }).first();
  await expect(replyRow).toBeVisible({ timeout: 20_000 });
  await expect(replyRow.getByRole('cell').nth(4)).toHaveText('00 Approved');
  await expect(replyRow.getByRole('cell').nth(6)).toHaveText(/\d+(\.\d+)? (µs|ms|s)$/);

  // Grouped by key, a request and its reply sit together.
  await page.getByLabel('Group by').selectOption('key');
  const group = messages.locator('tbody').filter({ hasText: '0110 Authorization Response' }).first();
  await expect(group.getByRole('row').filter({ hasText: '0100 Authorization Request' })).toBeVisible();
  await page.getByLabel('Group by').selectOption('none');

  // The list holds still to be read.
  await sheetOf(page).getByRole('checkbox', { name: 'Live updates' }).uncheck();
  await messages.getByRole('row').filter({ hasText: '0100 Authorization Request' }).first().getByRole('button').click();
  const msg = page.getByRole('article', { name: 'Message' });
  const fields = msg.getByRole('table', { name: 'Fields' });
  // DE 2 by its number: the parts of DE 22 name the PAN entry mode.
  const pan = fields.getByRole('row', { name: /^2 pan / });
  await expect(pan).toContainText('411111******1111');
  await expect(pan).toContainText('masked');
  await expect(fields.getByRole('row').filter({ hasText: 'Systems Trace Audit Number' })).toBeVisible();
  // A divided field shows part by part, named from the spec, and the spec's
  // allowed values are one click away.
  await expect(fields.getByRole('row').filter({ hasText: 'Transaction type' })).toBeVisible();
  await fields.getByRole('button', { name: 'Transaction type' }).click();
  await expect(msg.getByRole('table', { name: 'Allowed values' })).toContainText('Goods and services');
  await expect(msg.getByText(/paired with 0110 Authorization Response/)).toBeVisible();
  // The raw frame that is not shown says why, when opened.
  await msg.locator('summary', { hasText: 'Raw frame' }).click();
  await expect(msg.getByText(/Withheld: the message carries a value the spec marks sensitive/)).toBeVisible();
  await expect(msg.getByText('Answered by')).toBeVisible();
  await page.screenshot({ path: 'e2e/results/traffic.png', fullPage: true });

  // The reply names its code from the spec, and carries its raw frame.
  await msg.getByRole('button', { name: /0110 Authorization Response after/ }).first().click();
  await expect(msg.getByText('Answers')).toBeVisible();
  await expect(msg.getByLabel('Raw frame', { exact: true })).toContainText('0000  30 31 31 30');
  expect(problems).toEqual([]);
});

// What the trail records for a write of Studio: the action, and the object
// when the request names it. null is a write the trail does not record as a
// change; undefined is a write this check does not know, which fails it. An
// object read from a body the browser did not give is left out, and the record
// is then matched on its action.
type Expected = { action: string; object?: string } | null | undefined;

function expectedRecord(w: Write): Expected {
  const json = (text: string): Record<string, unknown> => {
    try {
      return JSON.parse(text) as Record<string, unknown>;
    } catch {
      return {};
    }
  };
  const p = w.path.split('/').map(decodeURIComponent);
  const at = (route: string) => new RegExp(`^${route}$`).test(w.path);
  if (at('/api/v1/session')) return { action: w.method === 'DELETE' ? 'session.end' : 'session.create', object: 'api' };
  // Validation checks a scenario and changes nothing.
  if (w.method === 'POST' && at('/api/v1/scenarios/validate')) return null;
  if (w.method === 'POST' && at('/api/v1/scenarios')) return { action: 'scenario.upload', object: String(json(w.answer).urn ?? '') || undefined };
  if (w.method === 'POST' && at('/api/v1/scenarios/[^/]+/[^/]+/activate')) return { action: 'scenario.activate', object: `${p[4]}:${p[5]}` };
  if (w.method === 'POST' && at('/api/v1/racks/[^/]+/[^/]+')) return { action: `rack.${p[5]}`, object: p[4] };
  if (w.method === 'DELETE' && at('/api/v1/racks/[^/]+')) return { action: 'rack.remove', object: p[4] };
  if (w.method === 'POST' && at('/api/v1/control/sim/[^/]+')) return { action: `sim.${p[5]}`, object: String(json(w.sent).gear ?? '') || undefined };
  if (w.method === 'POST' && at('/api/v1/records/verify')) return { action: 'record.verify' };
  return undefined;
}

// Runs last in every set of make studio-e2e: each write Studio made in
// the set, and that the Mixer accepted, has its record in the sealed trail.
test('finds every write of Studio in the trail', async ({ request }) => {
  // Longer than the poll below, which waits for the records to be sealed.
  test.setTimeout(90_000);
  const accepted = writes.filter((w) => w.status >= 200 && w.status < 300);
  test.skip(accepted.length === 0, 'no write of Studio was made in this run');
  const unknown = accepted.filter((w) => expectedRecord(w) === undefined).map((w) => `${w.method} ${w.path}`);
  expect(unknown, 'writes this check does not map to a record').toEqual([]);
  const wanted = accepted.flatMap((w) => {
    const e = expectedRecord(w);
    return e ? [{ write: `${w.method} ${w.path}`, ...e }] : [];
  });

  const missing = async () => {
    const res = await request.get('/api/v1/records', {
      headers: { Authorization: `Bearer ${token}` },
      // Without a limit the Mixer answers up to record.query_max_entries.
      params: { from: runStarted },
    });
    expect(res.ok(), await res.text()).toBe(true);
    const entries = ((await res.json()) as { entries?: Array<{ record?: { action?: string; object?: string } }> }).entries ?? [];
    const left = entries.map((e) => e.record ?? {});
    const out: string[] = [];
    for (const w of wanted) {
      const i = left.findIndex((r) => r.action === w.action && (w.object === undefined || r.object === w.object));
      if (i < 0) {
        const same = entries.map((e) => e.record ?? {}).filter((r) => r.action === w.action).map((r) => r.object ?? '');
        out.push(`${w.write}: no ${w.action}${w.object ? ` of ${w.object}` : ''} (the trail has ${same.length ? same.join(', ') : 'none'}; ${entries.length} records read)`);
      }
      else left.splice(i, 1);
    }
    return out;
  };
  // The Mixer seals what it records every record.seal_interval, and only sealed
  // records are read.
  await expect.poll(missing, { timeout: 60_000, intervals: [2_000] }).toEqual([]);
});
