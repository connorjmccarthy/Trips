import { test, expect } from '@playwright/test';

const VIEWS = ['overview', 'itinerary', 'go', 'flights', 'stays', 'food', 'budget', 'checklist', 'map', 'souvenirs', 'decisions', 'vault', 'settings'];
// Storage is namespaced per trip now; these tests all run against the Japan trip.
const TRIP_KEY = 't:japan:trip';

async function boot(page, hash = '#/overview', opts = {}) {
  const { trip = 'japan', seedSettings = true } = opts;
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
  await page.route(/fonts\.googleapis\.com|fonts\.gstatic\.com|tile\.openstreetmap\.org/, (r) => r.abort());
  // Shipped defaults hide money and the private trips because the link is shared.
  // Most tests are about the owner's view, so seed the switches on and pin the
  // Japan trip. Both guards mean a test that changes either in the UI still wins.
  await page.addInitScript(({ t, seed }) => {
    try {
      if (!localStorage.getItem('app:tripId')) localStorage.setItem('app:tripId', JSON.stringify(t));
      if (seed && !localStorage.getItem('app:settings')) localStorage.setItem('app:settings', JSON.stringify({ showAllTrips: true, showBudget: true }));
    } catch { /* blocked storage */ }
  }, { t: trip, seed: seedSettings });
  await page.goto(`/${hash}`);
  await expect(page.locator('#topbar-heading')).not.toHaveText('');
  return errors;
}

test.describe('shell', () => {
  test('every view renders without JS errors and without horizontal overflow', async ({ page }) => {
    const errors = await boot(page);
    for (const v of VIEWS) {
      await page.goto(`/#/${v}`);
      await page.waitForTimeout(150);
      await expect(page.locator('#main')).not.toBeEmpty();
      const [w, vw] = await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]);
      expect(w, `${v} overflows horizontally`).toBeLessThanOrEqual(vw + 1);
    }
    expect(errors).toEqual([]);
  });

  test('navigation chrome matches the viewport', async ({ page, isMobile }) => {
    await boot(page);
    if (isMobile) {
      await expect(page.locator('#tabbar')).toBeVisible();
      await expect(page.locator('#sidebar')).not.toBeInViewport();
      await page.getByRole('button', { name: 'More' }).click();
      await expect(page.locator('#sidebar')).toHaveClass(/open/);
      await page.locator('#nav-list').getByRole('button', { name: /Food/ }).click();
      await expect(page.locator('#topbar-heading')).toHaveText('Food');
      await expect(page.locator('#sidebar')).not.toHaveClass(/open/);
    } else {
      await expect(page.locator('#sidebar')).toBeVisible();
      await expect(page.locator('#tabbar')).toBeHidden();
      await page.locator('#nav-list').getByRole('button', { name: /Budget/ }).click();
      await expect(page.locator('#topbar-heading')).toHaveText('Budget');
    }
  });
});

test.describe('itinerary editing', () => {
  test('add, edit, delete an item and persist across reload', async ({ page }) => {
    await boot(page, '#/itinerary');
    await page.getByRole('button', { name: '+ Add', exact: true }).click();
    await page.getByLabel('Title').fill('Test ramen stop');
    await page.getByLabel('Start time').fill('12:30');
    await page.getByLabel('Cost', { exact: true }).fill('1500');
    await page.getByLabel('Currency').selectOption('JPY');
    await page.getByRole('button', { name: 'Add', exact: true }).click();
    await expect(page.locator('.tl-title', { hasText: 'Test ramen stop' })).toBeVisible();
    await expect(page.locator('.tl-foot', { hasText: '¥1,500' })).toBeVisible();

    await page.reload();
    await expect(page.locator('.tl-title', { hasText: 'Test ramen stop' })).toBeVisible();

    await page.locator('.tl-body', { hasText: 'Test ramen stop' }).click();
    await page.getByLabel('Title').fill('Test ramen stop (edited)');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.locator('.tl-title', { hasText: 'Test ramen stop (edited)' })).toBeVisible();

    await page.locator('.tl-body', { hasText: 'Test ramen stop (edited)' }).click();
    await page.getByRole('button', { name: 'Delete', exact: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Delete', exact: true }).click();
    await expect(page.locator('.tl-title', { hasText: 'Test ramen stop' })).toHaveCount(0);
  });

  test('a private note never reaches the exported plan', async ({ page }) => {
    await boot(page, '#/itinerary');
    await page.getByRole('button', { name: '+ Add', exact: true }).click();
    await page.getByLabel('Title').fill('Secret holder');
    await page.getByLabel(/Private note/).fill('SECRETREF123');
    await page.getByRole('button', { name: 'Add', exact: true }).click();
    await expect(page.locator('.tl-foot', { hasText: 'SECRETREF123' })).toBeVisible();
    const json = await page.evaluate((k) => localStorage.getItem(k), TRIP_KEY);
    expect(json).toContain('Secret holder');
    expect(json).not.toContain('SECRETREF123');
    await page.goto('/#/vault');
    await expect(page.getByText('SECRETREF123')).toBeVisible();
  });
});

test.describe('money and lists', () => {
  test('a manual budget line changes the total', async ({ page }) => {
    await boot(page, '#/budget');
    const before = await page.locator('.stat-value').first().textContent();
    await page.getByRole('button', { name: '+ Add line' }).click();
    await page.getByLabel('What').fill('Test insurance');
    await page.getByLabel('Amount').fill('123');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.locator('.row-title', { hasText: 'Test insurance' })).toBeVisible();
    const after = await page.locator('.stat-value').first().textContent();
    expect(after).not.toEqual(before);
  });

  test('a planned stay flows into the budget', async ({ page }) => {
    await boot(page, '#/stays');
    await page.getByRole('button', { name: '+ Add stay' }).click();
    await page.getByLabel('Name').fill('Test Ryokan');
    await page.getByLabel('Town').fill('Testville');
    await page.getByLabel('Status').selectOption('planned');
    await page.getByLabel('Price per night (AUD)').fill('150');
    await page.getByLabel('Nights').fill('2');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.locator('.row-title', { hasText: 'Test Ryokan' })).toBeVisible();
    await page.goto('/#/budget');
    await expect(page.locator('.row-title', { hasText: 'Test Ryokan (2 nt)' })).toBeVisible();
    await expect(page.locator('.row-side', { hasText: 'A$300' }).first()).toBeVisible();
  });

  test('checklist add and tick', async ({ page }) => {
    await boot(page, '#/checklist');
    await page.getByRole('button', { name: '+ Add', exact: true }).click();
    await page.getByLabel('To do', { exact: true }).fill('Test: buy eSIM');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    const row = page.locator('.check', { hasText: 'Test: buy eSIM' });
    await expect(row).toBeVisible();
    // .check() would wait to verify the box is ticked, but ticking it re-renders
    // the list and the "Open" filter removes the row, so the element it wants to
    // read is already detached. The next assertion is the real behaviour anyway.
    await row.getByRole('checkbox').click();
    await expect(page.locator('.check', { hasText: 'Test: buy eSIM' })).toHaveCount(0); // "Open" filter hides done items
    await page.getByRole('button', { name: 'Done', exact: true }).click();
    await expect(page.locator('.check.done', { hasText: 'Test: buy eSIM' })).toBeVisible();
  });

  test('a decision can be answered', async ({ page }) => {
    await boot(page, '#/decisions');
    await page.getByRole('button', { name: '+ Add', exact: true }).click();
    await page.getByLabel('Question').fill('Test question?');
    await page.getByLabel('Your answer').fill('Yes');
    await page.getByLabel('Decided').check();
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.locator('.card', { hasText: 'Test question?' }).locator('.pill', { hasText: 'Decided' })).toBeVisible();
  });
});

test.describe('settings', () => {
  test('theme toggle and export', async ({ page }) => {
    await boot(page, '#/settings');
    await page.getByRole('button', { name: 'Dark', exact: true }).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await page.getByRole('button', { name: 'Auto', exact: true }).click();
    await expect(page.locator('html')).not.toHaveAttribute('data-theme', /./);
    await page.getByRole('button', { name: 'Export', exact: true }).click();
    const val = await page.getByLabel('Plan JSON').inputValue();
    expect(JSON.parse(val).meta.title).toBeTruthy();
  });

  test('without a token the sync pill says on device', async ({ page }) => {
    await boot(page);
    await expect(page.locator('#sync-pill')).toHaveAttribute('data-state', 'local');
  });
});

test.describe('calendar export', () => {
  test('produces a valid ics with one event per item', async ({ page }) => {
    await boot(page, '#/settings');
    const ics = await page.evaluate(async (k) => { const m = await import('../src/ics.js'); const s = JSON.parse(localStorage.getItem(k)); return m.buildIcs(s); }, TRIP_KEY);
    expect(ics.startsWith('BEGIN:VCALENDAR')).toBe(true);
    const items = await page.evaluate((k) => { const t = JSON.parse(localStorage.getItem(k)); const v = t.variants?.active; return t.days.flatMap((d) => d.items.filter((i) => i.status !== 'skip' && (!v || !i.variant || i.variant === v))).length; }, TRIP_KEY);
    expect((ics.match(/BEGIN:VEVENT/g) || []).length).toBe(items);
    expect(ics).toContain('SUMMARY:QF481 Sydney → Melbourne');
    const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Download calendar (.ics)' }).click()]);
    expect(download.suggestedFilename()).toBe('japan-2027.ics');
  });
});

test.describe('sync safety', () => {
  test('first sync with local edits never overwrites a different GitHub version', async ({ page }) => {
    await boot(page, '#/checklist');
    // make a local edit so the device copy is "dirty"
    await page.getByRole('button', { name: '+ Add', exact: true }).click();
    await page.getByLabel('To do', { exact: true }).fill('Local-only edit');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    // fake GitHub: the repo already holds a different plan
    const remote = { meta: { title: 'Remote plan', start: '2027-02-08', end: '2027-02-17', jpyPerAud: 108, updatedAt: '2030-01-01T00:00:00Z' }, days: [], flights: { confirmed: [], legs: [], lounges: [] }, points: {}, stays: [], food: [], budget: [], checklist: [], places: [], questions: [] };
    const b64 = Buffer.from(JSON.stringify(remote)).toString('base64');
    let putCalls = 0;
    await page.route(/api\.github\.com\/repos\/.*\/contents\//, (route) => {
      if (route.request().method() === 'PUT') { putCalls++; return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ content: { sha: 'newsha' } }) }); }
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ sha: 'remotesha', content: b64 }) });
    });
    await page.route(/api\.github\.com\/repos\/[^/]+\/[^/]+$/, (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ private: false, default_branch: 'main', permissions: { push: true } }) }));
    await page.goto('/#/settings');
    await page.getByLabel('GitHub token').fill('ghp_test');
    await page.getByRole('button', { name: 'Save & test' }).click();
    await expect(page.locator('#sync-pill')).toHaveAttribute('data-state', 'error'); // conflict shows as the red state
    await expect(page.getByRole('button', { name: 'Use GitHub version' })).toBeVisible();
    expect(putCalls).toBe(0);
    // choosing GitHub's version replaces the local plan
    await page.getByRole('button', { name: 'Use GitHub version' }).click();
    await expect(page.locator('#topbar-kicker')).toHaveText('Remote plan');
  });
});

test.describe('plan variants', () => {
  test('switching plans changes the itinerary, stays and budget', async ({ page, isMobile }) => {
    await boot(page, '#/itinerary/2027-02-13');
    if (isMobile) await page.getByRole('button', { name: 'More' }).click();
    await page.locator('#variant-switch').getByRole('button', { name: 'A: Ski' }).click();
    await expect(page.locator('.day-title')).toContainText('Ski Nozawa');
    if (isMobile) await page.getByRole('button', { name: 'More' }).click();
    await page.locator('#variant-switch').getByRole('button', { name: 'B: Culture' }).click();
    await expect(page.locator('.day-title')).toContainText('Shirakawa-go');
    await expect(page.locator('.tl-title', { hasText: 'Nozawa Onsen Snow Resort' })).toHaveCount(0);
    await page.goto('/#/stays');
    await expect(page.locator('.row-title', { hasText: 'gassho' })).toBeVisible();
    await expect(page.locator('.row-title', { hasText: 'Nozawa Peaks' })).toHaveCount(0);
    await page.goto('/#/budget');
    const totalB = await page.locator('.stat-value').first().textContent();
    if (isMobile) await page.getByRole('button', { name: 'More' }).click();
    await page.locator('#variant-switch').getByRole('button', { name: 'A: Ski' }).click();
    await expect(page.locator('.stat-value').first()).not.toHaveText(totalB);
    const totalA = await page.locator('.stat-value').first().textContent();
    expect(totalA).not.toEqual(totalB);
    // a new item defaults to the plan you are looking at (A is active now)
    await page.goto('/#/itinerary/2027-02-12');
    await page.getByRole('button', { name: '+ Add', exact: true }).click();
    await expect(page.getByLabel('Applies to')).toHaveValue('ski');
  });
});


test.describe('day map', () => {
  test('the plan page shows numbered pins for the day', async ({ page }) => {
    await boot(page, '#/itinerary/2027-02-11');
    await expect(page.locator('.daymap-head')).toContainText('stops');
    await expect(page.locator('.daymap-legend li').first()).toBeVisible();
    const pins = await page.locator('.leaflet-marker-icon').count();
    expect(pins).toBeGreaterThan(2);
    await page.locator('.daymap-head').click();
    await expect(page.locator('.daymap-canvas')).toBeHidden();
  });

  test('each day shows a walking estimate that follows the active plan', async ({ page, isMobile }) => {
    await boot(page, '#/itinerary/2027-02-11');
    await expect(page.locator('.day-walk')).toContainText('steps');
    const text = await page.locator('.day-walk').textContent();
    if (isMobile) await page.getByRole('button', { name: 'More' }).click();
    await page.locator('#variant-switch').getByRole('button', { name: 'A: Ski' }).click();
    await expect(page.locator('.day-walk')).not.toHaveText(text);
    await expect(page.locator('.day-walk')).toContainText('Narai');
  });
});


test.describe('vault encryption', () => {
  test('round-trips with the right passphrase and fails with the wrong one', async ({ page }) => {
    await boot(page, '#/settings');
    const result = await page.evaluate(async () => {
      const m = await import('../src/crypto.js');
      const blob = await m.encryptJson({ fields: { passportNumber: 'X123' }, itemSecrets: {}, updatedAt: '2026-09-14T00:00:00Z' }, 'correct horse battery staple');
      const back = await m.decryptJson(blob, 'correct horse battery staple');
      let wrong = null;
      try { await m.decryptJson(blob, 'wrong'); } catch (e) { wrong = e.message; }
      return { hasCipher: blob.cipher === 'AES-256-GCM' && !JSON.stringify(blob).includes('X123'), back: back.fields.passportNumber, wrong };
    });
    expect(result.hasCipher).toBe(true);
    expect(result.back).toBe('X123');
    expect(result.wrong).toContain('Wrong passphrase');
  });

  test('vault sync writes only an encrypted blob to GitHub', async ({ page }) => {
    await boot(page, '#/vault');
    await page.getByLabel('Passport number').fill('SECRET-PP-42');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    const puts = [];
    await page.route(/api\.github\.com\/repos\/.*\/contents\/data\/vault\.enc/, (route) => {
      if (route.request().method() === 'PUT') { puts.push(JSON.parse(route.request().postData())); return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ content: { sha: 'vsha' } }) }); }
      return route.fulfill({ status: 404, contentType: 'application/json', body: '{}' });
    });
    await page.route(/api\.github\.com\/repos\/.*\/contents\/data\/trip\.json/, (route) => route.fulfill({ status: 404, contentType: 'application/json', body: '{}' }));
    await page.route(/api\.github\.com\/repos\/[^/]+\/[^/]+$/, (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ private: false, default_branch: 'main', permissions: { push: true } }) }));
    await page.goto('/#/settings');
    await page.getByLabel('GitHub token').fill('ghp_test');
    await page.getByRole('button', { name: 'Save & test' }).click();
    await page.getByLabel('Sync the Private vault between devices (encrypted)').check();
    await page.getByLabel('Vault passphrase').fill('a long passphrase for testing');
    await page.getByRole('button', { name: 'Save & sync vault' }).click();
    await expect.poll(() => puts.length).toBeGreaterThan(0);
    const uploaded = Buffer.from(puts[0].content, 'base64').toString('utf8');
    expect(uploaded).not.toContain('SECRET-PP-42');
    expect(JSON.parse(uploaded).cipher).toBe('AES-256-GCM');
  });
});

test.describe('souvenirs', () => {
  test('the page counts the duty-free alcohol allowance and warns when it is blown', async ({ page }) => {
    const errors = await boot(page, '#/souvenirs');
    const meter = page.locator('.card', { hasText: 'Duty-free alcohol' });
    const plan = async (name) => {
      await page.locator('.check-text', { hasText: name }).click();
      await page.getByLabel('Status').selectOption('planned');
      await page.getByRole('button', { name: 'Save', exact: true }).click();
    };
    await expect(page.locator('#topbar-heading')).toHaveText('Souvenirs');
    // Seeded list leaves room: yuzushu, sake and the bitters come to 1.51 L.
    await expect(meter).toContainText('1.51 L of 2.25 L');
    await expect(page.locator('.meter-fill.near, .meter-fill.over')).toHaveCount(0);
    // The gin fits, but uses the lot, so the page says nothing else will.
    await plan('Ki No Bi');
    await expect(meter).toContainText('2.21 L of 2.25 L');
    await expect(page.locator('.meter-fill.near')).toHaveCount(1);
    await expect(meter).toContainText('nothing else fits');
    // One more bottle blows it, and the page says that too.
    await plan('Shiso or sakura');
    await expect(meter).toContainText('2.71 L of 2.25 L');
    await expect(page.locator('.meter-fill.over')).toHaveCount(1);
    await expect(page.locator('#main')).toContainText('Over the limit');
    expect(errors).toEqual([]);
  });

  test('ticking something off marks it bought and stops it counting twice', async ({ page }) => {
    await boot(page, '#/souvenirs');
    const row = page.locator('.check', { hasText: 'Yuzu liqueur' }).first();
    await expect(row).not.toHaveClass(/done/);
    await row.locator('input[type=checkbox]').check();
    await expect(row).toHaveClass(/done/);
    // Bought still counts against the allowance: it is in your bag either way.
    await expect(page.locator('.card', { hasText: 'Duty-free alcohol' })).toContainText('1.51 L');
    const status = await page.evaluate((k) => JSON.parse(localStorage.getItem(k)).souvenirs.find((s) => s.id === 'sv1').status, TRIP_KEY);
    expect(status).toBe('bought');
  });

  test('a trip with no souvenirs has no Souvenirs page', async ({ page, isMobile }) => {
    await boot(page, '#/overview', { trip: 'bali' });
    await expect(page.locator('#brand-title')).toHaveText('Bali 2026');
    if (isMobile) await page.locator('#menu-btn').click();
    await expect(page.locator('.nav-link', { hasText: 'Souvenirs' })).toHaveCount(0);
    await page.goto('/#/souvenirs');
    await expect(page.locator('#topbar-heading')).toHaveText('Overview');
  });
});

test.describe('two trips in one app', () => {
  async function switchTo(page, label, isMobile) {
    if (isMobile) await page.locator('#menu-btn').click();
    await page.locator(`#trip-switch button:has-text("${label}")`).click();
    await expect(page.locator('#brand-title')).toContainText(label);
  }

  test('the switcher swaps the whole plan, and each trip keeps its own copy', async ({ page, isMobile }) => {
    const errors = await boot(page, '#/overview');
    await expect(page.locator('#brand-title')).toContainText('Japan');
    await switchTo(page, 'Bali', isMobile);
    await expect(page.locator('#brand-dates')).toHaveText('Wed 4 Nov to Wed 11 Nov');
    await expect(page.locator('#topbar-kicker')).toContainText('Bali 2026');
    await switchTo(page, 'Ubud', isMobile);
    await expect(page.locator('#brand-dates')).toHaveText('Wed 11 Nov to Sun 15 Nov');
    // Each trip is stored separately, so none of them can clobber another.
    const keys = await page.evaluate(() => Object.keys(localStorage).filter((k) => k.endsWith(':trip')).sort());
    expect(keys).toEqual(['t:bali:trip', 't:japan:trip', 't:ubud:trip']);
    await switchTo(page, 'Japan', isMobile);
    await expect(page.locator('#brand-dates')).toHaveText('Mon 8 Feb to Thu 25 Feb');
    expect(errors).toEqual([]);
  });

  test('a brand new device opens whichever trip the registry calls active', async ({ page }) => {
    const active = await (await fetch('http://localhost:8123/data/trips.json')).json().then((r) => r.active);
    const expected = (await (await fetch('http://localhost:8123/data/trips.json')).json()).trips.find((t) => t.id === active).name;
    page.on('pageerror', () => {});
    await page.route(/fonts\.googleapis\.com|fonts\.gstatic\.com|tile\.openstreetmap\.org/, (r) => r.abort());
    await page.goto('/#/overview');   // no boot(): nothing pins a trip
    await expect(page.locator('#brand-title')).toHaveText(expected);
  });

  test('every Bali view renders without JS errors or horizontal overflow', async ({ page }) => {
    const errors = await boot(page);
    await page.evaluate(() => localStorage.setItem('app:tripId', JSON.stringify('bali')));
    await page.reload();
    await expect(page.locator('#brand-title')).toHaveText('Bali 2026');
    for (const v of VIEWS) {
      await page.goto(`/#/${v}`);
      await page.waitForTimeout(150);
      await expect(page.locator('#main')).not.toBeEmpty();
      const [w, vw] = await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]);
      expect(w, `bali ${v} overflows horizontally`).toBeLessThanOrEqual(vw + 1);
    }
    expect(errors).toEqual([]);
  });

  test('a plan left alone by the old single-trip app is adopted as Japan', async ({ page }) => {
    // Planted before any app code runs, so the migration is what the app sees on
    // its very first load rather than something racing against it.
    await page.addInitScript(() => {
      if (localStorage.getItem('__seeded')) return;
      localStorage.setItem('__seeded', '1');
      localStorage.setItem('jp27:trip', JSON.stringify({ meta: { title: 'Legacy plan', start: '2027-02-08', end: '2027-02-17', updatedAt: '2099-01-01T00:00:00Z' }, days: [], flights: { confirmed: [], legs: [], lounges: [] }, stays: [], food: [], budget: [], checklist: [], places: [], questions: [] }));
      localStorage.setItem('jp27:meta', JSON.stringify({ dirty: true }));
      localStorage.setItem('jp27:settings', JSON.stringify({ owner: 'someone', repo: 'Japan', path: 'data/trip.json', theme: 'dark', showAllTrips: true }));
    });
    await boot(page, '#/overview', { seedSettings: false });
    await expect(page.locator('#brand-title')).toContainText('Japan');
    // The old copy is still the one in use, under the new per-trip key.
    const moved = await page.evaluate(() => JSON.parse(localStorage.getItem('t:japan:trip'))?.meta?.title);
    expect(moved).toBe('Legacy plan');
    const settings = await page.evaluate(() => JSON.parse(localStorage.getItem('app:settings')));
    expect(settings.owner).toBe('someone');
    expect(settings.theme).toBe('dark');
    expect(settings.paths.japan.file).toBe('data/trip.json');
  });
});

test.describe('sharing the link', () => {
  // A phone that has never touched Settings: this is what the group gets.
  async function asGuest(page, hash = '#/overview') {
    page.on('pageerror', () => {});
    await page.route(/fonts\.googleapis\.com|fonts\.gstatic\.com|tile\.openstreetmap\.org/, (r) => r.abort());
    await page.goto(`/${hash}`);
    await expect(page.locator('#topbar-heading')).not.toHaveText('');
  }

  test('a guest sees the group trip only, with no money and no flights', async ({ page, isMobile }) => {
    await asGuest(page);
    await expect(page.locator('#brand-title')).toHaveText('Bali 2026');
    if (isMobile) await page.locator('#menu-btn').click();
    // Bali is the only shared trip, so there is nothing to switch between.
    await expect(page.locator('#trip-switch')).toBeHidden();
    // The trip keeps no budget and no flights, so neither page exists at all.
    await expect(page.locator('.nav-link', { hasText: 'Budget' })).toHaveCount(0);
    await expect(page.locator('.nav-link', { hasText: 'Flights' })).toHaveCount(0);
    // The pages the group was promised are all there.
    for (const label of ['Plan', 'Go', 'Stays', 'Food', 'Checklists', 'Map', 'Decisions']) {
      await expect(page.locator('.nav-link', { hasText: label })).toHaveCount(1);
    }
    await expect(page.locator('.stat-label', { hasText: /Budget|Your share/ })).toHaveCount(0);
    // No prices on items or stays, and no flight numbers anywhere.
    await page.goto('/#/itinerary/2026-11-07');
    await expect(page.locator('.tl-title', { hasText: 'Speedboat to Nusa Penida' })).toBeVisible();
    await expect(page.locator('#main')).not.toContainText('Rp1,450,000');
    await page.goto('/#/stays');
    await expect(page.locator('.row', { hasText: 'Villa Bunia' })).toBeVisible();
    await expect(page.locator('#main')).not.toContainText('/nt');
    // Neither page is reachable by URL either.
    for (const hash of ['budget', 'flights']) {
      await page.goto(`/#/${hash}`);
      await expect(page.locator('#topbar-heading')).toHaveText('Overview');
    }
    // What the group does need is still there.
    await page.goto('/#/checklist');
    await expect(page.locator('.check').first()).toBeVisible();
    // The content check reads the stored plan rather than the rendered list,
    // because the default Open filter hides ticked items and this assertion
    // should not break the day somebody ticks the probe.
    expect(await page.evaluate(() => localStorage.getItem('t:bali:trip'))).toContain('International Driving Permit');
  });

  test('no flight numbers survive anywhere in the group plan', async ({ page }) => {
    await asGuest(page);
    const plan = await page.evaluate(() => localStorage.getItem('t:bali:trip'));
    for (const flight of ['JQ787', 'JQ37', 'JQ87']) expect(plan, `${flight} is still in the group plan`).not.toContain(flight);
    expect(JSON.parse(plan).flights.confirmed).toEqual([]);
    // And no dollar amounts from anyone's bookings.
    for (const amount of ['2,655', '522']) expect(plan).not.toContain(amount);
  });

  test('Ubud is private: invisible until this device asks for it', async ({ page, isMobile }) => {
    await asGuest(page, '#/settings');
    await expect(page.locator('#trip-switch')).toBeHidden();
    await page.getByLabel('Show my private trips').check();
    await page.locator('.card', { hasText: 'Show money' }).getByRole('button', { name: 'Save', exact: true }).click();
    if (isMobile) await page.locator('#menu-btn').click();
    await expect(page.locator('#trip-switch button', { hasText: 'Ubud' })).toHaveCount(1);
    await expect(page.locator('#trip-switch button', { hasText: 'Japan' })).toHaveCount(1);
  });

  test('a device holding a write token is yours, so it sees the private trips', async ({ page, isMobile }) => {
    page.on('pageerror', () => {});
    await page.route(/fonts\.googleapis\.com|fonts\.gstatic\.com|tile\.openstreetmap\.org|api\.github\.com/, (r) => r.abort());
    // A token, and nothing said either way about private trips.
    await page.addInitScript(() => localStorage.setItem('app:settings', JSON.stringify({ token: 'ghp_test', owner: 'connorjmccarthy', repo: 'Trips', branch: 'main' })));
    await page.goto('/#/overview');
    await expect(page.locator('#topbar-heading')).not.toHaveText('');
    if (isMobile) await page.locator('#menu-btn').click();
    await expect(page.locator('#trip-switch button', { hasText: 'Japan' })).toHaveCount(1);
    await expect(page.locator('#trip-switch button', { hasText: 'Ubud' })).toHaveCount(1);
  });

  test('turning it off explicitly beats holding a token', async ({ page }) => {
    page.on('pageerror', () => {});
    await page.route(/fonts\.googleapis\.com|fonts\.gstatic\.com|tile\.openstreetmap\.org|api\.github\.com/, (r) => r.abort());
    await page.addInitScript(() => localStorage.setItem('app:settings', JSON.stringify({ token: 'ghp_test', showAllTrips: false })));
    await page.goto('/#/overview');
    await expect(page.locator('#brand-title')).toHaveText('Bali 2026');
    await expect(page.locator('#trip-switch')).toBeHidden();
  });

  test('the Bali link does not show Dad his own trip, and the reverse', async ({ page, isMobile }) => {
    // Shared means shared with SOMEONE. Two audiences hold two links and
    // neither should see the other's plan.
    await asGuest(page);                                  // no ?for=, so the group link
    await expect(page.locator('#brand-title')).toHaveText('Bali 2026');
    if (isMobile) await page.locator('#menu-btn').click();
    await expect(page.locator('#trip-switch button', { hasText: 'Dad' })).toHaveCount(0);
    await expect(page.locator('#main')).not.toContainText('northern lights');
  });

  test("Dad's link shows Dad's trip and nothing else", async ({ page, isMobile }) => {
    page.on('pageerror', () => {});
    await page.route(/fonts\.googleapis\.com|fonts\.gstatic\.com|tile\.openstreetmap\.org|api\.github\.com/, (r) => r.abort());
    await page.goto('/?for=dad#/overview');
    await expect(page.locator('#brand-title')).toHaveText(/Dad/);
    if (isMobile) await page.locator('#menu-btn').click();
    for (const other of ['Bali', 'Japan', 'Ubud']) {
      await expect(page.locator('#trip-switch button', { hasText: other })).toHaveCount(0);
    }
    // and the device remembers, so the link only has to be right once
    await page.goto('/#/overview');
    await expect(page.locator('#brand-title')).toHaveText(/Dad/);
  });

  test('the money switch brings the budget back on a trip that keeps one', async ({ page, isMobile }) => {
    await asGuest(page, '#/settings');
    await page.getByLabel('Show money (Budget page, totals and prices)').check();
    await page.getByLabel('Show my private trips').check();
    await page.locator('.card', { hasText: 'Show money' }).getByRole('button', { name: 'Save', exact: true }).click();
    // Bali keeps no budget, so the switch does nothing for it.
    if (isMobile) await page.locator('#menu-btn').click();
    await expect(page.locator('.nav-link', { hasText: 'Budget' })).toHaveCount(0);
    // Japan does, so there it comes back.
    await page.locator('#trip-switch button:has-text("Japan")').click();
    await expect(page.locator('#brand-title')).toContainText('Japan');
    if (isMobile) await page.locator('#menu-btn').click();
    await expect(page.locator('.nav-link', { hasText: 'Budget' })).toHaveCount(1);
    await page.goto('/#/budget');
    await expect(page.locator('#topbar-heading')).toHaveText('Budget');
    // Nothing about the choice is written into the plan that syncs to GitHub.
    const plan = await page.evaluate(() => localStorage.getItem('t:japan:trip'));
    expect(plan).not.toContain('showBudget');
  });

  test('hiding the money does not delete it', async ({ page }) => {
    await boot(page, '#/itinerary/2027-02-13');
    await expect(page.locator('#main')).toContainText('¥1,800');
    await page.evaluate(() => { const s = JSON.parse(localStorage.getItem('app:settings')); s.showBudget = false; localStorage.setItem('app:settings', JSON.stringify(s)); });
    await page.reload();
    await expect(page.locator('.tl-title', { hasText: 'Nohi bus Takayama' })).toBeVisible();
    await expect(page.locator('#main')).not.toContainText('¥1,800');
    // Still in the data, just not on screen.
    const cost = await page.evaluate(() => JSON.parse(localStorage.getItem('t:japan:trip')).days.flatMap((d) => d.items).find((i) => i.id === 'c13b')?.cost);
    expect(cost).toBe(1800);
  });
});

test.describe('group costs and currencies', () => {
  test('a budget line can be split, and the share is what shows', async ({ page }) => {
    await boot(page, '#/budget');
    await page.getByRole('button', { name: '+ Add line' }).click();
    await page.getByLabel('What').fill('Test shared villa');
    await page.getByLabel('Amount').fill('500');
    await page.getByLabel('Split how many ways').fill('4');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    const row = page.locator('.row', { hasText: 'Test shared villa' }).first();
    await expect(row).toContainText('÷4');
    await expect(row).toContainText('A$500 ÷ 4');
    await expect(row.locator('.big')).toHaveText('A$125');
    await expect(page.locator('.stat-label').first()).toHaveText('Your share');
  });

  test('Japan still converts yen in the day list', async ({ page }) => {
    await boot(page, '#/itinerary/2027-02-13');
    // A ¥1,800 bus fare should carry its AUD equivalent beside it, not an empty bracket.
    await expect(page.locator('.tl-foot .mono', { hasText: '¥1,800' }).first()).toHaveText(/¥1,800 \(~A\$\d+\)/);
  });
});

test.describe('go mode', () => {
  test('shows one card per stop with directions, and Done clears a card for good', async ({ page }) => {
    const errors = await boot(page, '#/go/2027-02-13');
    const cards = page.locator('.go-card');
    const before = await cards.count();
    expect(before).toBeGreaterThan(3);
    await expect(page.locator('.go-counter')).toHaveText(`1 / ${before}`);
    const first = cards.first();
    await expect(first.locator('.go-title')).toContainText(/\S/);
    await expect(first.locator('a', { hasText: 'Directions' })).toHaveAttribute('href', /google\.com\/maps/);
    await expect(page.locator('.go-card.go-stay .go-title')).toContainText('Ootaya');
    const title = await first.locator('.go-title').textContent();
    await first.getByRole('button', { name: 'Done' }).click();
    await expect(cards).toHaveCount(before - 1);
    await expect(page.locator('.go-donelist summary')).toContainText('Done today (1)');
    await page.reload();
    await expect(page.locator('#topbar-heading')).toHaveText('Go');
    await expect(page.locator('.go-card')).toHaveCount(before - 1);
    expect(await page.locator('.go-card .go-title').first().textContent()).not.toBe(title);
    await page.locator('.go-donelist summary').click();
    await page.locator('.go-done-list').getByRole('button', { name: 'Undo' }).click();
    await expect(page.locator('.go-card')).toHaveCount(before);
    expect(errors).toEqual([]);
  });

  test('swiping a card up marks it done; arrows move through the deck', async ({ page }) => {
    await boot(page, '#/go/2027-02-13');
    const before = await page.locator('.go-card').count();
    await page.getByRole('button', { name: 'Next stop' }).click();
    await expect(page.locator('.go-counter')).toHaveText(`2 / ${before}`);
    await page.getByRole('button', { name: 'Previous stop' }).click();
    await expect(page.locator('.go-counter')).toHaveText(`1 / ${before}`);
    const card = page.locator('.go-card').first();
    const box = await card.locator('.go-title').boundingBox();
    const x = box.x + box.width / 2, y = box.y + box.height / 2;
    const opts = (cy) => ({ pointerId: 1, isPrimary: true, pointerType: 'touch', clientX: x, clientY: cy, bubbles: true });
    await card.dispatchEvent('pointerdown', opts(y));
    await card.dispatchEvent('pointermove', opts(y - 60));
    await card.dispatchEvent('pointermove', opts(y - 140));
    await card.dispatchEvent('pointerup', opts(y - 140));
    await expect(page.locator('.go-card')).toHaveCount(before - 1);
  });

  test('the two Takayama bookings show the right room on each night', async ({ page }) => {
    await boot(page, '#/go/2027-02-12');
    await expect(page.locator('.go-card.go-stay .go-title')).toContainText('Moon room');
    await page.goto(page.url().replace('#/go/2027-02-12', '#/go/2027-02-15'));
    await expect(page.locator('.go-card.go-stay .go-title')).toContainText('Sakura room');
    // The nights away are not in Takayama at all, so no hotel card should appear for them.
    await page.goto(page.url().replace('#/go/2027-02-15', '#/go/2027-02-14'));
    await expect(page.locator('.go-card.go-stay .go-title')).toContainText('Hirayu no Mori');
  });

  test('cards never print a literal null, and the notes stay readable on a phone', async ({ page, isMobile }) => {
    // node.append(null) stringifies to the text "null"; optional lines used to leak it.
    for (const [trip, date] of [['japan', '2027-02-13'], ['bali', '2026-11-11']]) {
      await page.goto('/');
      await page.evaluate((t) => localStorage.setItem('app:tripId', JSON.stringify(t)), trip);
      await page.goto(`/#/go/${date}`);
      await page.reload();
      await expect(page.locator('.go-card').first()).toBeVisible();
      const stray = await page.locator('#main').evaluate((n) => /<\/(?:div|button|span)>null</.test(n.innerHTML));
      expect(stray, `${trip} renders a stray null`).toBe(false);
      const notes = await page.locator('.go-card .go-notes').first().evaluate((n) => n.clientHeight);
      expect(notes, `${trip} notes area collapsed`).toBeGreaterThan(60);
      if (isMobile) {
        // The primary action has to sit above the tab bar without scrolling.
        const ok = await page.evaluate(() => document.querySelector('.go-done-btn').getBoundingClientRect().bottom <= document.querySelector('#tabbar').getBoundingClientRect().top + 1);
        expect(ok, `${trip} Done button is hidden behind the tab bar`).toBe(true);
      }
    }
  });

  test('picks the stop happening now', async ({ page }) => {
    await boot(page, '#/go');
    const r = await page.evaluate(async () => {
      const m = await import('/src/views/go.js');
      const items = [{ time: '09:00', endTime: '10:00' }, { time: '11:00' }, { time: '13:00', endTime: '15:00' }];
      return [m.nowIndex(items, '09:30'), m.nowIndex(items, '10:30'), m.nowIndex(items, '14:00'), m.nowIndex(items, '18:00'), m.nowIndex([], '12:00'), m.localNow({ meta: { start: '2027-02-08', end: '2027-02-17' } }, '2027-02-12').tz];
    });
    expect(r).toEqual([0, 1, 2, 2, -1, 'Asia/Tokyo']);
  });
});

test.describe('the day-by-day chart', () => {
  // Every bar used to render at its 2px min-height, on every trip: .bar-fill had
  // a percentage height and its flex parent had no definite height to resolve it
  // against. The chart looked like a row of dashes.
  for (const trip of ['japan', 'europe']) {
    test(`${trip}: bars have real heights, not a row of dashes`, async ({ page }) => {
      await boot(page, '#/budget', { trip });
      const fills = page.locator('.bar-fill');
      await expect(fills.first()).toBeVisible();
      const heights = await fills.evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().height)));
      expect(new Set(heights).size, 'every bar is the same height, so they have collapsed').toBeGreaterThan(2);
      expect(Math.max(...heights), 'the tallest bar barely leaves the baseline').toBeGreaterThan(40);
    });
  }

  test('a room is spread across its nights and still sums to the same money', async ({ page }) => {
    await boot(page, '#/budget');
    const r = await page.evaluate(async () => {
      const m = await import('/src/views/budget.js');
      const t = {
        meta: {},
        days: [], stays: [{ id: 's', status: 'planned', pricePerNightAud: 100, nights: 3, checkIn: '2027-02-10' }],
        flights: { confirmed: [], legs: [] },
      };
      const by = m.spendByDay(t, m.budgetLines(t));
      return { by, sum: Object.values(by).reduce((a, b) => a + b, 0), total: m.budgetSummary(t).total };
    });
    expect(Object.keys(r.by).sort()).toEqual(['2027-02-10', '2027-02-11', '2027-02-12']);
    expect(r.sum).toBe(300);
    expect(r.total).toBe(300);   // spreading it must not change the money
  });
});

test.describe("Dad's trip", () => {
  test('the plan spans the whole trip and nothing is priced twice', async ({ page }) => {
    await boot(page, '#/budget');
    const r = await page.evaluate(async () => {
      const m = await import('/src/views/budget.js');
      const t = await (await fetch('/data/europe.json')).json();
      const { total, lines } = m.budgetSummary(t);
      const byCat = {};
      for (const l of lines) (byCat[l.category] ||= []).push(l.source);
      return {
        days: t.days.length,
        first: t.days[0].date, last: t.days[t.days.length - 1].date,
        total: Math.round(total),
        // flights are priced on the plan only; beds on Stays only
        flightSources: [...new Set(byCat.Flights || [])].sort(),
        stackedBeds: [...new Set(byCat.Accommodation || [])].sort(),
        nights: t.stays.filter((x) => ['planned', 'booked'].includes(x.status) && x.checkIn).reduce((n, x) => n + x.nights, 0),
        londonNights: t.stays.filter((x) => x.town === 'London' && ['planned', 'booked'].includes(x.status)).reduce((n, x) => n + x.nights, 0),
        core: Math.round(total - m.budgetSummary(t).optional),
        optional: Math.round(m.budgetSummary(t).optional),
      };
    });
    expect(r.days).toBe(37);
    // 36 nights, each slept in exactly one bed. "27 nights at his daughter's"
    // was ten nights of wishful arithmetic and nothing caught it.
    expect(r.nights).toBe(36);
    expect(r.londonNights).toBe(16);
    expect([r.first, r.last]).toEqual(['2026-12-05', '2027-01-10']);
    expect(r.flightSources).toEqual(['itinerary']);
    expect(r.stackedBeds).toEqual(['stays']);
    // His budget is A$3-4k on top of the flights and cruise. The plan sits just
    // over it at about A$4,700, which is a decision on the Decisions page, not
    // an accident. If an edit pushes it past A$5,000 that is worth knowing.
    expect(r.total).toBeGreaterThan(3000);
    expect(r.total).toBeLessThan(5100);
    // The number that actually matters to him: what he cannot avoid spending.
    expect(r.core).toBeLessThanOrEqual(4100);
    expect(r.optional).toBeGreaterThan(500);
  });

  test('every day of the cruise says something, and the polar night is flagged', async ({ page }) => {
    await boot(page, '#/overview');
    const r = await page.evaluate(async () => {
      const t = await (await fetch('/data/europe.json')).json();
      const cruise = t.days.filter((d) => d.date >= '2026-12-12' && d.date <= '2026-12-21');
      return {
        n: cruise.length,
        blank: cruise.filter((d) => !d.items.length && !d.notes).map((d) => d.date),
        polar: t.days.some((d) => /polar night/i.test(d.notes || '')),
      };
    });
    expect(r.n).toBe(10);
    expect(r.blank, 'a day at sea with nothing on it').toEqual([]);
    expect(r.polar, 'nothing warns him the sun stops rising').toBe(true);
  });

  test('the Camino lands on the only days Ryanair flies, and every stage is there', async ({ page }) => {
    await boot(page, '#/overview');
    const r = await page.evaluate(async () => {
      const t = await (await fetch('/data/europe.json')).json();
      const walks = t.days.flatMap((d) => d.items.filter((i) => /^Walk /.test(i.title)).map(() => d.date));
      const fly = t.days.flatMap((d) => d.items.filter((i) => /Santiago de Compostela|Santiago to Stansted/.test(i.location || i.title) && i.type === 'flight').map(() => d.date));
      const santiagoNights = t.stays.filter((s) => s.town === 'Santiago de Compostela').reduce((n, s) => n + s.nights, 0);
      return { walks, fly, santiagoNights };
    });
    // Five stages, not six: the 29 km day through Melide is what buys the
    // second night in Santiago, and he must fly out on the Saturday.
    expect(r.walks).toEqual(['2027-01-03', '2027-01-04', '2027-01-05', '2027-01-06', '2027-01-07']);
    expect(r.santiagoNights, 'the rest day after the walk has gone').toBe(2);
    // fly holds both Santiago legs, so the return is the last one, not the first.
    const arrive = r.walks[r.walks.length - 1];
    const home = r.fly[r.fly.length - 1];
    const gap = (new Date(home) - new Date(arrive)) / 86400000;
    expect(gap, 'no rest day between walking in and flying out').toBeGreaterThanOrEqual(2);
    // Ryanair only flies Stansted-Santiago on Mon, Wed and Sat
    for (const d of r.fly) expect([1, 3, 6]).toContain(new Date(d).getUTCDay() || 7);
  });
});

test.describe('what has actually been paid', () => {
  test('paid lines add up to the card statement, and a booked flight is counted once', async ({ page }) => {
    await boot(page, '#/budget');
    const r = await page.evaluate(async () => {
      const m = await import('/src/views/budget.js');
      const t = await (await fetch('/data/trip.json')).json();   // the shipped plan
      const { total, booked, paid, lines } = m.budgetSummary(t);
      const flights = lines.filter((l) => l.category === 'Flights');
      const round = (n) => Math.round(n * 100) / 100;
      return {
        paid: round(paid),
        flights: round(flights.reduce((s, l) => s + l.aud, 0)),
        // a leg's chosen option and the ticket it became must not both appear
        // the only QF80 line left should be the forfeited part of the cancelled fare,
        // never the A$838.95 flight itself
        qf80: flights.filter((l) => /QF80/.test(l.label) && !/cancelled/i.test(l.label)).length,
        ws81: flights.filter((l) => /WS81/.test(l.label)).length,
        paidNotBooked: lines.filter((l) => l.paid && l.status !== 'booked').length,
        ordered: paid <= booked && booked <= total,
      };
    });
    expect(r.paid).toBeCloseTo(4405.90, 2);   // every paid thing, Japan and Canada
    expect(r.qf80).toBe(0);            // QF80 was cancelled on 5 Dec; it must be gone
    expect(r.ws81).toBe(1);            // and WS81 counted exactly once
    expect(r.paidNotBooked).toBe(0);   // paying for something implies booking it
    expect(r.ordered).toBe(true);
  });

  test('a plan with nothing paid reports zero, and counts a booked leg that has no ticket yet', async ({ page }) => {
    await boot(page, '#/budget');
    const r = await page.evaluate(async () => {
      const m = await import('/src/views/budget.js');
      const t = {
        meta: { jpyPerAud: 110 },
        stays: [{ id: 's', name: 'Somewhere', status: 'booked', pricePerNightAud: 100, nights: 2 }],
        // booked, but bookedAs points at a ticket that does not exist, so it still counts
        flights: { confirmed: [], legs: [{ id: 'l', name: 'Out', chosenOptionId: 'o', options: [{ id: 'o', label: 'X', cashAud: 300, status: 'booked', bookedAs: 'nope' }] }] },
      };
      const { total, booked, paid } = m.budgetSummary(t);
      return { total, booked, paid };
    });
    expect(r).toEqual({ total: 500, booked: 500, paid: 0 });
  });

  test('the Budget page shows what is paid against what is committed', async ({ page }) => {
    await boot(page, '#/budget');
    const tile = page.locator('.stat', { hasText: 'Paid so far' });
    await expect(tile).toBeVisible();
    await expect(tile.locator('.stat-sub')).toContainText('committed');
    // and a paid line says Paid rather than Booked
    await expect(page.locator('.row-title', { hasText: 'QF80' }).locator('.pill', { hasText: 'Paid' })).toBeVisible();
  });
});

test.describe('the Osaka hotel decision', () => {
  test('the Osaka hotel is picked once, and the arrival day names it', async ({ page }) => {
    // The hotel is chosen on Stays, but the arrival, the USJ morning and both
    // Thursday departures are written around it. Two picks, or a day that names
    // a different hotel, means the plan and the booking have drifted apart.
    // (build-seed.py carries the matching assertion for the itinerary text.)
    await boot(page, '#/stays');
    const osaka = page.locator('section.section', { has: page.getByRole('heading', { name: 'Osaka', exact: true }) });
    const chosen = osaka.locator('.row', { has: page.locator('.pill', { hasText: /^(Planned|Booked)$/ }) });
    await expect(chosen).toHaveCount(1);
    const picked = (await chosen.locator('.row-title').first().innerText()).split('\n')[0].trim();
    expect(picked.length).toBeGreaterThan(3);
    await page.goto('/#/go/2027-02-09');
    await expect(page.locator('.go-card').first()).toBeVisible();
    await expect(page.locator('#main')).toContainText(picked.split(',')[0]);
  });
});

test.describe('cash for Indonesia', () => {
  test('both Indonesian plans name a cash figure, and agree on where to get it', async ({ page }) => {
    // The question "how much cash do I bring" gets answered in three places:
    // the checklist, the arrival-day note and the paying guide. They have to
    // say the same thing, and none of them may send him to a Mandiri machine.
    await boot(page, '#/overview');
    const r = await page.evaluate(async () => {
      const grab = async (f) => await (await fetch(f)).json();
      const [bali, ubud] = [await grab('/data/bali.json'), await grab('/data/ubud.json')];
      const strings = (t) => JSON.stringify(t);
      const mandiri = strings(bali)
        .split(/(?<=\.)\s+/)
        .filter((s) => /Mandiri/.test(s));
      return {
        baliTodo: (bali.checklist || []).filter((c) => /^Cash: about Rp 2,000,000/.test(c.text)).length,
        ubudTodo: (ubud.checklist || []).filter((c) => /^Cash for Ubud: about Rp 2,300,000/.test(c.text)).length,
        baliArrivalHasNumber: /Rp 2,000,000 for the week/.test(strings(bali)),
        baliGuideHasNumber: /roughly Rp 2,000,000 a head in cash/.test(strings(bali)),
        ubudGuideNamesTheRoom: /put them on the room/.test(strings(ubud)),
        // every Mandiri mention is a warning, never a recommendation
        mandiriMentions: mandiri.length,
        mandiriAllWarnings: mandiri.every((s) => /avoid|skip/i.test(s)),
      };
    });
    expect(r.baliTodo).toBe(1);
    expect(r.ubudTodo).toBe(1);
    expect(r.baliArrivalHasNumber).toBe(true);
    expect(r.baliGuideHasNumber).toBe(true);
    expect(r.ubudGuideNamesTheRoom).toBe(true);
    expect(r.mandiriMentions).toBeGreaterThan(0);
    expect(r.mandiriAllWarnings).toBe(true);
  });

  test('the cash to-do is visible on the Bali checklist', async ({ page }) => {
    const errors = await boot(page, '#/checklist', { trip: 'bali' });
    const row = page.locator('.check-text', { hasText: 'Cash: about Rp 2,000,000' });
    await expect(row).toBeVisible();
    // and the note under it carries the breakdown, not just the headline
    await expect(row).toContainText('BCA or BNI');
    await expect(row).toContainText('AVOID MANDIRI');
    expect(errors).toEqual([]);
  });
});

test.describe('Montana, and a fifth trip in the switcher', () => {
  test('every trip in the registry is reachable from the sidebar, not clipped', async ({ page, isMobile }) => {
    // The switcher used to be a single flex row with overflow:hidden, so the
    // fifth trip was rendered, clipped, and unreachable. This catches that for
    // any number of trips rather than for five specifically.
    await boot(page, '#/overview', { trip: 'montana' });
    if (isMobile) await page.locator('#menu-btn').click();
    const registry = await page.evaluate(async () => (await (await fetch('/data/trips.json')).json()).trips.map((t) => t.id));
    const group = page.locator('[aria-label="Trip"]');
    await expect(group).toBeVisible();
    const buttons = group.locator('button');
    await expect(buttons).toHaveCount(registry.length);
    // every one must be inside its container, not cut off by an overflow rule
    const clipped = await group.evaluate((g) => {
      const box = g.getBoundingClientRect();
      return [...g.querySelectorAll('button')]
        .filter((b) => { const r = b.getBoundingClientRect(); return r.right > box.right + 1 || r.bottom > box.bottom + 1 || r.width < 8; })
        .map((b) => b.textContent.trim());
    });
    expect(clipped, 'these trip buttons are clipped out of the switcher').toEqual([]);
  });

  test('switching to Montana loads the Montana plan', async ({ page, isMobile }) => {
    await boot(page, '#/overview', { trip: 'japan' });
    if (isMobile) await page.locator('#menu-btn').click();
    await page.locator('[aria-label="Trip"] button', { hasText: 'Montana' }).click();
    await expect(page.locator('#brand-title')).toHaveText('Montana 2028');
    await expect(page.locator('#main')).toContainText('Bozeman');
  });

  test('every Montana view renders without errors and without overflow', async ({ page }) => {
    const errors = await boot(page, '#/overview', { trip: 'montana' });
    for (const v of VIEWS) {
      await page.goto(`/#/${v}`);
      await page.waitForTimeout(150);
      await expect(page.locator('#main')).not.toBeEmpty();
      const [w, vw] = await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]);
      expect(w, `${v} overflows horizontally`).toBeLessThanOrEqual(vw + 1);
    }
    expect(errors).toEqual([]);
  });

  test('activities are priced once, on the itinerary, not twice', async ({ page }) => {
    // The first cut of this plan priced Bridger, Big Sky and the park fee both
    // on the itinerary items and again as manual budget lines, which overstated
    // the trip by about A$990.
    await boot(page, '#/budget', { trip: 'montana' });
    const r = await page.evaluate(async () => {
      const t = await (await fetch('/data/montana.json')).json();
      const manualActivities = (t.budget || []).filter((b) => b.category === 'Activities' && b.status !== 'idea');
      const itemCosts = t.days.flatMap((d) => d.items).filter((i) => i.cost).length;
      return { manualActivities: manualActivities.map((b) => b.label), itemCosts };
    });
    expect(r.manualActivities).toEqual([]);
    expect(r.itemCosts).toBeGreaterThan(4);
  });

  test('the plan is honest that nothing is booked and the dates are provisional', async ({ page }) => {
    await boot(page, '#/overview', { trip: 'montana' });
    const r = await page.evaluate(async () => {
      const t = await (await fetch('/data/montana.json')).json();
      return {
        booked: [...(t.stays || []), ...(t.flights?.confirmed || [])].filter((x) => x.status === 'booked').length,
        provisional: /PROVISIONAL/i.test(t.meta.about),
      };
    });
    expect(r.booked).toBe(0);
    expect(r.provisional).toBe(true);
  });
});

test.describe('the Yokohama engraving, and the 9 Feb routing it rests on', () => {
  test('the decision is settled and the day is actually built that way', async ({ page }) => {
    await boot(page, '#/itinerary');
    const r = await page.evaluate(async () => {
      const t = await (await fetch('/data/trip.json')).json();
      const q = (t.questions || []).find((x) => /Yokohama/i.test(x.question));
      const day = t.days.find((d) => d.date === '2027-02-09');
      const text = day.items.map((i) => `${i.title} ${i.location || ''} ${i.notes || ''}`).join(' | ');
      const times = day.items.map((i) => i.time).filter(Boolean);
      return {
        resolved: q ? !!q.resolved : false,
        answered: q ? /Tuesday/i.test(q.answer || '') : false,
        // the two facts the whole detour depends on
        nexToYokohama: /Narita Express.*Yokohama/.test(text),
        nozomiFromShinYokohama: day.items.some((i) => /Nozomi Shin-Yokohama/.test(i.title)),
        engraving: day.items.some((i) => /engraving at Kanteibyo/i.test(i.title) && i.cost > 0),
        // and the things it cost him are genuinely gone from the day
        dropped: ['Nintendo OSAKA', 'Grenier', 'Ekiben', 'Nakazakicho and Tenma']
          .filter((x) => day.items.some((i) => i.title.includes(x))),
        // the evening that had to survive
        keepsHarukoma: day.items.some((i) => /Harukoma/.test(i.title)),
        keepsGyoza: day.items.some((i) => /Rock Lee/.test(i.title)),
        ordered: times.join() === [...times].sort().join(),
        todoDue: (t.checklist.find((c) => /engraver/i.test(c.text)) || {}).due,
        pins: (t.places || []).filter((x) => /Kanteibyo|Shin-Yokohama/.test(x.name)).length,
      };
    });
    expect(r.resolved).toBe(true);
    expect(r.answered).toBe(true);
    expect(r.nexToYokohama).toBe(true);
    expect(r.nozomiFromShinYokohama).toBe(true);
    expect(r.engraving).toBe(true);
    expect(r.dropped, 'these were traded away for Yokohama and should not still be on the 9th').toEqual([]);
    expect(r.keepsHarukoma).toBe(true);
    expect(r.keepsGyoza).toBe(true);
    expect(r.ordered).toBe(true);
    expect(r.todoDue).toBe('2027-01-20');
    expect(r.pins).toBe(2);
    // the day it rests on really is a Tuesday, and the engraver's day off really is the next day
    expect(new Date('2027-02-09T00:00:00Z').getUTCDay()).toBe(2);
    expect(new Date('2027-02-10T00:00:00Z').getUTCDay()).toBe(3);
  });

  test('the Plan page shows the Yokohama day when you open the 9th', async ({ page }) => {
    await boot(page, '#/itinerary');
    // the Plan page is a day-tab view and opens on the 8th, so select the 9th
    // the tab's text nodes run together ("Tue9Osaka"), so match the accessible name
    await page.getByRole('tab', { name: /^Tue 9\b/ }).click();
    const main = page.locator('#main');
    await expect(main).toContainText('Narita Express');
    await expect(main).toContainText('Yokohama');
    await expect(main).toContainText('Kanteibyo');
    // the day notes name the Nintendo store as the thing traded away, so the
    // check that it is gone as an ITEM lives in the data test above, not here.
  });
});

test.describe('Japan plus Banff', () => {
  test('the trip runs to 25 Feb and the cancelled flight is gone', async ({ page }) => {
    await boot(page, '#/flights');
    const r = await page.evaluate(async () => {
      const t = await (await fetch('/data/trip.json')).json();
      const codes = (t.flights.confirmed || []).map((f) => f.flight);
      return { start: t.meta.start, end: t.meta.end, codes,
        hasOld: codes.includes('QF80') || codes.includes('QF1256'), rates: t.meta.rates };
    });
    expect(r.start).toBe('2027-02-08');
    expect(r.end).toBe('2027-02-25');
    expect(r.hasOld, 'the Melbourne flight was cancelled and must not still be confirmed').toBe(false);
    expect(r.codes).toEqual(expect.arrayContaining(['WS81', 'AA1973', 'AA7']));
    expect(r.rates).toMatchObject({ USD: expect.any(Number), CAD: expect.any(Number) });
  });

  test('the 16th ends in Tokyo and the 17th leaves from Narita Terminal 1', async ({ page }) => {
    await boot(page, '#/itinerary');
    const r = await page.evaluate(async () => {
      const t = await (await fetch('/data/trip.json')).json();
      const av = t.variants.active;
      const on = (d) => t.days.find((x) => x.date === d).items
        .filter((i) => !i.variant || i.variant === av)
        .map((i) => `${i.title} ${i.location || ''} ${i.notes || ''}`).join(' | ');
      const d16 = on('2027-02-16'), d17 = on('2027-02-17');
      return {
        sixteenEndsInTokyo: /Hamacho/.test(d16) && !/QF80/.test(d16),
        seventeenHasWs81: /WS81/.test(d17),
        terminalOne: /TERMINAL 1/i.test(d17),
        // QF49 genuinely ARRIVES at T2 on 9 Feb, so only the departure side matters:
        // nothing dated the 16th or 17th, and no lounge entry, may still say T2
        straysT2: [d16, d17, JSON.stringify(t.flights.lounges || [])]
          .filter((x) => /Narita T2|NRT T2/.test(x)),
      };
    });
    expect(r.sixteenEndsInTokyo).toBe(true);
    expect(r.seventeenHasWs81).toBe(true);
    expect(r.terminalOne).toBe(true);
    expect(r.straysT2, 'the plan still routes somewhere to Narita Terminal 2').toEqual([]);
  });

  test('every night is slept exactly once, Japan and Canada', async ({ page }) => {
    await boot(page, '#/stays');
    const r = await page.evaluate(async () => {
      const t = await (await fetch('/data/trip.json')).json();
      const av = t.variants.active;
      const nights = {};
      for (const s of t.stays) {
        if (s.variant && s.variant !== av) continue;
        if (!['booked', 'planned'].includes(s.status)) continue;
        for (let d = new Date(s.checkIn + 'T00:00:00Z'); d < new Date(s.checkOut + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + 1)) {
          const k = d.toISOString().slice(0, 10);
          nights[k] = (nights[k] || 0) + 1;
        }
      }
      const inAir = ['2027-02-08', '2027-02-23', '2027-02-24'];
      const doubled = Object.entries(nights).filter(([, n]) => n > 1).map(([k]) => k);
      const missing = [];
      for (let d = new Date('2027-02-08T00:00:00Z'); d < new Date('2027-02-25T00:00:00Z'); d.setUTCDate(d.getUTCDate() + 1)) {
        const k = d.toISOString().slice(0, 10);
        if (!nights[k] && !inAir.includes(k)) missing.push(k);
      }
      return { doubled, missing, banff: (t.stays.find((s) => /Irwin/.test(s.name)) || {}).nights };
    });
    expect(r.doubled, 'two beds booked for the same night').toEqual([]);
    expect(r.missing, 'nights with nowhere to sleep').toEqual([]);
    expect(r.banff).toBe(6);
  });

  test('no personal data reaches the public plan', async ({ page }) => {
    // This repo is public. Booking references, addresses, phone numbers, emails
    // and card digits belong in the encrypted vault. These patterns match the
    // SHAPE of such data rather than any particular value, so the guard keeps
    // working for bookings made after this test was written.
    await boot(page, '#/overview');
    const hits = await page.evaluate(async () => {
      const blob = JSON.stringify(await (await fetch('/data/trip.json')).json());
      const patterns = {
        email: /[\w.+-]+@[\w-]+\.[a-z]{2,}/i,
        australianMobile: /\b0?4\d{2}[\s-]?\d{3}[\s-]?\d{3}\b/,
        cardTail: /ending\s*\d{3,4}/i,
        referenceWithAValue: /\b(?:booking (?:ref|reference)|reservation (?:no|number|code)|itinerary)\s*[#:]\s*[A-Z0-9]{5,}/i,
      };
      return Object.entries(patterns).filter(([, re]) => re.test(blob)).map(([k]) => k);
    });
    expect(hits, 'personal data found in the public plan; it belongs in the vault').toEqual([]);
  });
});

test.describe('guides follow the plan variant', () => {
  test('the Stays guide drops the Nozawa advice under Plan B and keeps it under Plan A', async ({ page }) => {
    // The guides were rendered unfiltered, so Plan A's advice on how to find a
    // room in a Japanese ski village stayed on the page after the skiing moved
    // to Banff. Everything else on that page already respected the variant.
    await boot(page, '#/stays');
    await expect(page.locator('#main')).toContainText('Banff');
    await expect(page.locator('#main')).not.toContainText('Booking.com looks empty');

    // flip to Plan A and the old guidance should come back rather than be lost
    await page.evaluate(() => {
      const k = 't:japan:trip';
      const t = JSON.parse(localStorage.getItem(k));
      t.variants.active = 'ski';
      localStorage.setItem(k, JSON.stringify(t));
    });
    await page.reload();
    await expect(page.locator('#main')).toContainText('Booking.com looks empty');
  });

  test('no live guide entry still talks about a plan that was abandoned', async ({ page }) => {
    await boot(page, '#/overview');
    const stale = await page.evaluate(async () => {
      const t = await (await fetch('/data/trip.json')).json();
      const av = t.variants.active;
      const live = (x) => !x.variant || x.variant === av;
      const out = [];
      for (const key of ['staysGuide', 'foodGuide', 'souvenirGuide']) {
        for (const g of t[key] || []) {
          if (live(g) && /Nozawa|Hakuba|Myoko|Iiyama/i.test(JSON.stringify(g))) out.push(`${key}: ${g.title}`);
        }
      }
      return out;
    });
    expect(stale, 'these guide entries belong to the abandoned ski plan').toEqual([]);
  });
});

test.describe('the date-line day reads in order', () => {
  test('17 Feb lists Japan before Canada even though the clock goes backwards', async ({ page }) => {
    await boot(page, '#/itinerary');
    await page.getByRole('tab', { name: /^Wed 17\b/ }).click();
    const titles = await page.locator('#main .row-title, #main .go-card h4, #main li').allInnerTexts().catch(() => []);
    const joined = (await page.locator('#main').innerText());
    const iNarita = joined.indexOf('WS81');
    const iCalgary = joined.indexOf('Calgary: border');
    expect(iNarita, 'the Narita departure should be on the page').toBeGreaterThan(-1);
    expect(iCalgary, 'the Calgary arrival should be on the page').toBeGreaterThan(-1);
    expect(iCalgary, 'Calgary must come after the flight that gets you there').toBeGreaterThan(iNarita);
  });

  test('no day anywhere shows its times running backwards without saying so', async ({ page }) => {
    await boot(page, '#/overview');
    const bad = await page.evaluate(async () => {
      const t = await (await fetch('/data/trip.json')).json();
      const out = [];
      for (const d of t.days) {
        const seq = [...d.items].sort((a, b) => ((a.sortAt || a.time || '99:99') < (b.sortAt || b.time || '99:99') ? -1 : 1));
        let high = '';
        for (const it of seq) {
          const tm = it.time || '';
          if (tm && high && tm < high && !it.sortAt) out.push(`${d.date}: ${it.title}`);
          if (tm > high) high = tm;
        }
      }
      return out;
    });
    expect(bad, 'these items read out of order and carry no sortAt').toEqual([]);
  });
});

test.describe('the USJ tickets, and the day they rewrote', () => {
  test('both tickets are recorded, and only the one with a price on it counts as paid', async ({ page }) => {
    await boot(page, '#/budget');
    const r = await page.evaluate(async () => {
      const t = await (await fetch('/data/trip.json')).json();
      const pass = (t.budget || []).find((b) => /Express Pass/i.test(b.label));
      const day = t.days.find((d) => d.date === '2027-02-10');
      const studio = day.items.find((i) => /Studio Pass/i.test(i.notes || ''));
      const ck8 = (t.checklist || []).find((c) => c.id === 'ck8');
      const ck36 = (t.checklist || []).find((c) => c.id === 'ck36');
      return {
        passAmount: pass?.amount, passCurrency: pass?.currency,
        passBooked: pass?.status === 'booked', passPaid: !!pass?.paid,
        // the Studio Pass price is an estimate, so it must NOT inflate the card total
        studioBooked: studio?.status === 'booked', studioPaid: !!studio?.paid,
        ck8done: !!ck8?.done, ck36: !!ck36,
      };
    });
    expect(r.passAmount).toBe(14800);
    expect(r.passCurrency).toBe('JPY');
    expect(r.passBooked).toBe(true);
    expect(r.passPaid).toBe(true);
    expect(r.studioBooked).toBe(true);
    expect(r.studioPaid, 'the Studio Pass price is still a guess, so it cannot be "paid"').toBe(false);
    expect(r.ck8done).toBe(true);
    expect(r.ck36, 'saving the e-tickets offline is its own to-do').toBe(true);
  });

  test('the 15:40 slot drives the day: no dawn start, nothing scrambling for a free ticket', async ({ page }) => {
    await boot(page, '#/itinerary');
    const r = await page.evaluate(async () => {
      const t = await (await fetch('/data/trip.json')).json();
      const day = t.days.find((d) => d.date === '2027-02-10');
      const text = day.items.map((i) => `${i.title} ${i.notes || ''}`).join(' | ');
      const times = day.items.map((i) => i.sortAt || i.time).filter(Boolean);
      const snw = day.items.find((i) => /SUPER NINTENDO WORLD/.test(i.title));
      return {
        first: times[0],
        ordered: times.every((v, k) => k === 0 || v >= times[k - 1]),
        snwTime: snw?.time,
        // the old plan told him to race the app at the gate; that advice is gone
        stillScrambling: /claim Super Nintendo World timed entry|within seconds/i.test(text),
        dawn: day.items.some((i) => (i.sortAt || i.time) < '08:00'),
        jaws: /TAKE JAWS/.test(text),
      };
    });
    expect(r.first).toBe('08:05');
    expect(r.ordered, 'the day must read top to bottom').toBe(true);
    expect(r.snwTime).toBe('15:40');
    expect(r.stillScrambling).toBe(false);
    expect(r.dawn).toBe(false);
    expect(r.jaws, 'February plus a 25 m soaking is a decision worth printing').toBe(true);
  });

  test('no ticket reference numbers reach the public repo', async ({ page }) => {
    await boot(page, '#/overview');
    const leaks = await page.evaluate(async () => {
      const raw = await (await fetch('/data/trip.json')).text();
      return [/\bUSJ-[A-Z0-9]{6,}\b/, /\bP:\d{4}\.\d+\.\d{6}\.\d{4}\b/]
        .filter((re) => re.test(raw)).map(String);
    });
    expect(leaks).toEqual([]);
  });

  test('the Plan page shows Wednesday built around the afternoon slot', async ({ page }) => {
    await boot(page, '#/itinerary');
    // the Plan page is a day-tab view that opens on the 8th, so select the 10th
    await page.getByRole('tab', { name: /^Wed 10\b/ }).click();
    const main = page.locator('#main');
    await expect(main).toContainText('SUPER NINTENDO WORLD');
    await expect(main).toContainText('15:40');
    // and the dawn start is gone from the page a reader actually looks at
    await expect(main).toContainText('08:05');
  });
});
