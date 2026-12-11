import { test, expect } from '@playwright/test';
import { PRODUCTS } from '../fixtures/products.js';
import { DEFAULT_CONSENT_WORDING } from '../../src/utils/consentWordingStore.js';
import { DEFAULT_TIMETABLE, publicTimetable } from '../../src/utils/timetable.js';

const publishedWording = Object.fromEntries(Object.entries(DEFAULT_CONSENT_WORDING).map(([key, statement]) => [
  key,
  { label: statement.label, body: statement.body }
]));

test.beforeEach(async ({ page }) => {
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url());
    return url.origin === 'http://127.0.0.1:4175' ? route.fallback() : route.abort();
  });
  await page.route('**/api/**', (route) => {
    const path = new URL(route.request().url()).pathname;
    const responses = {
      '/api/availability': { products: PRODUCTS, availability: {} },
      '/api/consent-wording': publishedWording,
      '/api/client-errors': { accepted: true },
      '/api/notices/mode': { live: true },
      '/api/membership-names': { names: [], exists: false },
      '/api/timetable': { days: [] }
    };
    return route.fulfill({ json: responses[path] || { tiers: [], rules: [] } });
  });
  await page.route('**/content/pages/*.json', (route) => route.fulfill({ json: {} }));
});

test('returning to a page loads published edits without a full reload', async ({ page }) => {
  let title = 'Original published heading';
  let requests = 0;
  await page.route('**/content/pages/home.json', (route) => {
    requests += 1;
    return route.fulfill({ json: { welcomeTitle: title } });
  });

  await page.goto('/');
  await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible();
  await page.evaluate(() => { window.navigationTestMarker = 'same-document'; });
  await page.locator('a[href="/membership"]').first().click();
  await expect(page).toHaveURL(/\/membership$/);
  title = 'Updated published heading';
  await page.getByRole('link', { name: 'Go to home page', exact: true }).click();

  await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible();
  expect(requests).toBeGreaterThanOrEqual(2);
  expect(await page.evaluate(() => window.navigationTestMarker)).toBe('same-document');
});

test('both published home booking links fit above the fold at 390 × 844', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.unroute('**/content/pages/*.json');
  await page.goto('/');
  await expect(page.locator('.PageBannerCredit')).toHaveText('Photo: Forth Canoe Club');
  const hero = page.locator('.HomeHero');
  const consent = page.getByRole('region', { name: 'Google Analytics choice' });
  const humanitix = hero.getByRole('link', { name: 'Public · Humanitix Open Night dates', exact: true });
  const club = hero.getByRole('link', { name: 'Club website Membership & Events', exact: true });
  const humanitixUrl = 'https://events.humanitix.com/host/forth-canoe-club';
  const actions = [
    [humanitix, humanitixUrl],
    [club, '/membership']
  ];
  for (const [link, href] of actions) {
    await expect(link).toHaveAttribute('href', href);
    await expect(link).toBeInViewport({ ratio: 1 });
    const box = await link.boundingBox();
    expect(box.y + box.height).toBeLessThan((await consent.boundingBox()).y);
  }
  expect(await page.evaluate(() => window.scrollY)).toBe(0);

  await club.click();
  await expect(page).toHaveURL(/\/membership$/);
  await expect(page.getByRole('heading', { name: 'Membership and Events' })).toBeVisible();

  await page.goto('/beginners');
  await expect(page.getByRole('link', { name: 'See all dates', exact: true })).toHaveAttribute('href', humanitixUrl);
  await expect(page.getByRole('link', { name: 'Browse courses and events', exact: true })).toHaveAttribute('href', '/membership');
});

test('Our Mission shows a compact, inverted donation button to the right of the Charity Register', async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 900 });
  await page.unroute('**/content/pages/*.json');
  await page.goto('/');
  const mission = page.locator('.main_tile[data-tile-id="mission"]');
  const donate = mission.getByRole('link', { name: 'Donate to Access Project', exact: true });
  const register = mission.getByRole('link', { name: 'View on Charity Register', exact: true });
  await expect(donate).toHaveAttribute('href', '/access-project-donate');
  await expect(register).toHaveAttribute('href', /oscr\.org\.uk\/.*SC050275$/);
  await expect(page.getByRole('link', { name: 'Donate to Access Project', exact: true })).toHaveCount(1);
  const donateBox = await donate.boundingBox();
  const registerBox = await register.boundingBox();
  expect(registerBox.x + registerBox.width).toBeLessThan(donateBox.x);
  expect(donateBox.y).toBeLessThan(registerBox.y + registerBox.height);
  expect(donateBox.height).toBeLessThanOrEqual(registerBox.height);
  const registerColors = await register.evaluate((link) => {
    const { color, backgroundColor } = window.getComputedStyle(link);
    return { color, backgroundColor };
  });
  await expect(donate).toHaveCSS('background-color', registerColors.color);
  await expect(donate).toHaveCSS('color', registerColors.backgroundColor);
  await donate.click();
  await expect(page).toHaveURL(/\/access-project-donate$/);
  await expect(page.getByRole('heading', { name: 'Donate to the Access Project', exact: true })).toBeVisible();
});

const SDI_CHECKOUT = 'https://link.justgiving.com/v1/campaign/donate/campaignGuid/4ee38311-1ab2-4066-b4e1-8370b81906ae';

test('on a phone, the donation page takes ad visits to a pre-filled checkout without appearing in menus', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/access-project-donate?utm_source=google&utm_medium=cpc');
  await expect(page).toHaveTitle('Donate to the Access Project | Forth Canoe Club SCIO');
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', 'https://forthcanoeclub.co.uk/access-project-donate');
  await expect(page.getByRole('heading', { name: 'Why we need your help now', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '£25', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('button', { name: 'Donate £25 now', exact: true }).first()).toBeInViewport({ ratio: 1 });
  await page.getByRole('button', { name: 'Open menu' }).click();
  await expect(page.getByRole('navigation', { name: 'Site menu' }).locator('a[href="/access-project-donate"]')).toHaveCount(0);
  await page.getByRole('button', { name: 'Close menu' }).click();
  await page.getByRole('button', { name: 'No thanks' }).click();

  const other = page.getByRole('textbox', { name: 'Other amount (£)' });
  await other.fill('1');
  await expect(page.getByRole('alert')).toHaveText('Enter an amount between £2 and £100,000.');
  await expect(page.getByRole('button', { name: 'Donate now', exact: true }).first()).toBeDisabled();
  await other.fill('15.50');
  await page.route(`${SDI_CHECKOUT}?**`, (route) => route.fulfill({ contentType: 'text/html', body: '<h1>JustGiving checkout</h1>' }));
  await page.getByRole('button', { name: 'Donate £15.50 now', exact: true }).last().click();
  await expect(page).toHaveURL((url) => url.href.startsWith(SDI_CHECKOUT));
  const checkout = new URL(page.url());
  expect(checkout.searchParams.get('amount')).toBe('15.50');
  expect(checkout.searchParams.get('exitUrl')).toBe('http://127.0.0.1:4175/access-project-thank-you?jgDonationId=JUSTGIVING-DONATION-ID');

  await page.goto('/access-project-thank-you?jgDonationId=1234567');
  await expect(page.getByRole('heading', { name: 'Thank you for supporting the Access Project', exact: true })).toBeVisible();
  await expect(page.getByText('JustGiving donation reference: 1234567')).toBeVisible();
  await expect(page).toHaveURL(/\/access-project-thank-you$/);
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', 'noindex, nofollow');
});

test('on a desktop, checkout opens in a JustGiving window over the page and hands the thank-you back', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/access-project-donate');
  await page.getByRole('button', { name: 'No thanks' }).click();
  await page.getByRole('button', { name: '£50', exact: true }).click();
  await page.context().route(`${SDI_CHECKOUT}?**`, (route) => route.fulfill({ contentType: 'text/html', body: '<h1>JustGiving checkout</h1>' }));
  const [checkout] = await Promise.all([page.waitForEvent('popup'), page.getByRole('button', { name: 'Donate £50 now' }).first().click()]);
  expect(new URL(checkout.url()).searchParams.get('amount')).toBe('50.00');
  const dialog = page.getByRole('dialog', { name: 'Your secure checkout is open' });
  await expect(dialog).toContainText('Finish your £50 donation');

  await checkout.close();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('status')).toContainText('closed before your donation finished');

  const [again] = await Promise.all([page.waitForEvent('popup'), page.getByRole('button', { name: 'Donate £50 now' }).first().click()]);
  await again.waitForLoadState();
  const closed = again.waitForEvent('close');
  // JustGiving's exitUrl redirect is a page-initiated navigation, which keeps the link back to this page.
  await again.evaluate(() => { window.location.href = 'http://127.0.0.1:4175/access-project-thank-you?jgDonationId=987654'; });
  await closed;
  await expect(page.getByRole('heading', { name: 'Thank you for supporting the Access Project', exact: true })).toBeVisible();
  await expect(page.getByText('JustGiving donation reference: 987654')).toBeVisible();
});

test('published discipline, About and sponsorship actions lead to their next steps', async ({ page }) => {
  await page.unroute('**/content/pages/*.json');
  await page.route('**/api/timetable', (route) => route.fulfill({ json: { days: publicTimetable(DEFAULT_TIMETABLE) } }));
  await page.goto('/disciplines');
  const tiles = page.locator('.discipline_tile_grid');
  for (const id of ['slalom', 'polo', 'sprint']) {
    await expect(tiles.locator(`[data-tile-id="${id}"]`).getByRole('link', { name: 'See timetable' })).toHaveAttribute('href', '#timetable');
  }
  for (const id of ['whitewater', 'touring', 'surf', 'canoe']) {
    await expect(tiles.locator(`[data-tile-id="${id}"]`).getByRole('link', { name: 'Ask to join WhatsApp' })).toHaveAttribute('href', '/contact-us');
  }
  await page.getByRole('button', { name: 'No thanks' }).click();
  await tiles.getByRole('link', { name: 'See timetable' }).first().click();
  await expect(page).toHaveURL(/\/disciplines#timetable$/);
  await expect(page.getByRole('heading', { name: 'Weekly timetable' })).toBeInViewport();

  await page.goto('/about');
  const closing = page.locator('section[data-tile-id="get-involved"]');
  await expect(closing.getByRole('link', { name: 'Join', exact: true })).toHaveAttribute('href', '/membership');
  await expect(closing.getByRole('link', { name: 'Volunteer', exact: true })).toHaveAttribute('href', '/volunteering');
  await expect(closing.getByRole('link', { name: 'Donate', exact: true })).toHaveAttribute('href', /justgiving\.com\/campaign\/forth-access-project$/);

  await page.goto('/access-project');
  await expect(page.getByRole('link', { name: 'Become a Sponsor' })).toHaveAttribute('href', '/contact-us');
  await expect(page.getByRole('link', { name: /Donate/ })).toHaveAttribute('href', /justgiving\.com\/campaign\/forth-access-project$/);
});

test('the Everything Else heading fits on narrow screens', async ({ page }) => {
  await page.setViewportSize({ width: 280, height: 800 });
  await page.goto('/everything-else');
  const heading = page.getByRole('heading', { name: 'Everything Else', exact: true });
  await expect(heading).toBeVisible();
  expect((await heading.boundingBox()).height).toBeLessThan(72);
  expect(await heading.evaluate((element) => element.scrollWidth)).toBeLessThanOrEqual(
    await heading.evaluate((element) => element.clientWidth)
  );
});

test('Everything Else is in the site menu and its tabs work with keyboard navigation', async ({ page }) => {
  await page.goto('/everything-else');

  await expect(page.getByRole('heading', { name: 'Everything Else', exact: true })).toBeVisible();
  await expect(page.getByRole('tab', { name: 'FAQ', exact: true })).toHaveAttribute('aria-selected', 'true');
  await page.getByText('How do I try paddling with the club?', { exact: true }).click();
  await expect(page.getByRole('link', { name: 'Beginners page', exact: true })).toBeVisible();
  await page.getByText('How does club night work?', { exact: true }).click();
  await expect(page.getByRole('link', { name: 'weekly timetable', exact: true })).toHaveAttribute('href', '/disciplines');

  const historyTab = page.getByRole('tab', { name: 'History', exact: true });
  await historyTab.click();
  await expect(page).toHaveURL(/\/everything-else#history$/);
  await expect(page.getByRole('heading', { name: 'Club History', exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Allan Sharples photo collection', exact: true }))
    .toHaveAttribute('href', 'https://www.canoeingphotos.com/Photo-Collections/Allan-Sharples-Collection');

  const magazineTab = page.getByRole('tab', { name: 'Kayak Magazine', exact: true });
  await historyTab.press('ArrowRight');
  await expect(magazineTab).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('link', { name: 'July (No. 1)', exact: true }))
    .toHaveAttribute('href', '/documents/history/197407-Kayak-Magazine-Jul-74.pdf');
  await magazineTab.press('Home');
  await expect(page.getByRole('tab', { name: 'FAQ', exact: true })).toHaveAttribute('aria-selected', 'true');

  await page.getByRole('button', { name: 'Open menu' }).click();
  await expect(page.getByRole('navigation', { name: 'Site menu' }).getByRole('link', { name: 'Everything Else', exact: true })).toBeVisible();

  await page.goto('/faq');
  await expect(page).toHaveURL(/\/everything-else#faq$/);
  await expect(page.getByRole('tab', { name: 'FAQ', exact: true })).toHaveAttribute('aria-selected', 'true');
  await page.goto('/history');
  await expect(page).toHaveURL(/\/everything-else#history$/);
  await expect(page.getByRole('tab', { name: 'History', exact: true })).toHaveAttribute('aria-selected', 'true');
  await page.goto('/magazine');
  await expect(page).toHaveURL(/\/everything-else#magazine$/);
  await expect(page.getByRole('tab', { name: 'Kayak Magazine', exact: true })).toHaveAttribute('aria-selected', 'true');

  await page.goto('/disciplines');
  await expect(page.getByRole('heading', { name: 'Supported and adaptive paddling', exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Contact the Supported Paddling coordinator', exact: true })).toHaveAttribute('href', '/contact-us#support');
  await expect(page.getByRole('link', { name: 'Learn about the Access Project', exact: true })).toHaveAttribute('href', '/access-project');
});

for (const width of [390, 1280]) {
  test(`published History timeline presents readable source scans at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.route('**/content/pages/everything-else.json', (route) => route.continue());
    await page.goto('/history');
    const history = page.getByRole('tabpanel', { name: 'History' });
    const headings = history.getByRole('heading', { level: 3 });
    await expect(headings.first()).toHaveText('A regatta, a club, a name. The Oldest in the World?');
    await expect(headings.last()).toHaveText('A place to learn on the Union Canal');
    const regattaEvidence = await history.locator('[data-tile-id="aberdour-regatta"] p').textContent();
    expect(regattaEvidence).toMatch(/twenty-seventh.*first would be in 1858.*fifteenth.*thirtieth/s);
    await expect(history.getByRole('link', { name: 'The Scotsman, 25 March 1873, p. 7' })).toHaveAttribute('href', /18730325&page=0007&article=110$/);
    await expect(history.getByRole('link', { name: 'Forth newsletter, January 1974, printed p. 7' })).toHaveAttribute('href', /Jan-74\.pdf#page=9$/);
    const scans = history.getByRole('img');
    await expect(scans).toHaveCount(2);
    for (const scan of await scans.all()) {
      await scan.scrollIntoViewIfNeeded();
      await expect.poll(() => scan.evaluate((img) => img.complete && img.naturalWidth > 0)).toBe(true);
      const { displayed, original } = await scan.evaluate((img) => ({
        displayed: img.clientWidth / img.clientHeight, original: img.naturalWidth / img.naturalHeight
      }));
      expect(displayed).toBeCloseTo(original, 1);
    }
    expect(await page.locator('html').evaluate((root) => root.scrollWidth)).toBeLessThanOrEqual(width);
  });
}

test('the 1858 regatta age uses the current year without changing published history copy', async ({ page }) => {
  const historyBody = 'An independently edited account of the club.';
  await page.route('**/content/pages/everything-else.json', (route) => route.fulfill({ json: { historyBody } }));
  for (const [year, age] of [[2026, 168], [2030, 172]]) {
    await page.clock.setFixedTime(new Date(`${year}-06-01T12:00:00Z`));
    await page.goto('/history');
    const history = page.getByRole('tabpanel', { name: 'History' });
    await expect(history.getByText(`The Aberdour regatta of 1858 was ${age} years ago,`, { exact: false })).toBeVisible();
    await expect(history.locator('[data-content-field="historyBody"]')).toHaveText(historyBody);
  }
});

test('the locally hosted club issues are available from the history and magazine', async ({ page, request }) => {
  await page.route('**/content/pages/everything-else.json', (route) => route.continue());
  await page.goto('/history');
  const history = page.getByRole('tabpanel', { name: 'History' });
  const localLinks = await history.locator('a[href^="/documents/history/"]').evaluateAll((links) => links.map((link) => link.getAttribute('href')));
  expect(new Set(localLinks.map((href) => href.split('#')[0])).size).toBe(7);
  for (const href of new Set(localLinks.map((link) => link.split('#')[0]))) {
    const response = await request.get(href);
    expect(response.ok()).toBe(true);
    expect(response.headers()['content-type']).toContain('application/pdf');
    expect((await response.body()).subarray(0, 5).toString()).toBe('%PDF-');
  }
  await page.getByRole('tab', { name: 'Kayak Magazine' }).click();
  await expect(page.getByRole('link', { name: 'July (No. 1)', exact: true }))
    .toHaveAttribute('href', '/documents/history/197407-Kayak-Magazine-Jul-74.pdf');
  await expect(page.getByRole('link', { name: 'July', exact: true }))
    .toHaveAttribute('href', /^https:\/\/canoeingresults\.com\//);
});

test('a banner shows its larger fallback while the full-resolution image loads', async ({ page }) => {
  let releaseFull;
  const fullReady = new Promise((resolve) => { releaseFull = resolve; });
  const image = (width) => `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${width / 2}"><rect width="100%" height="100%" fill="blue"/></svg>`;
  await page.route('**/images/banner-fallback.jpg', (route) => route.fulfill({ contentType: 'image/svg+xml', body: image(960) }));
  await page.route('**/images/banner-full.webp', async (route) => {
    await fullReady;
    await route.fulfill({ contentType: 'image/svg+xml', body: image(2560) });
  });
  await page.route('**/content/pages/home.json', (route) => route.fulfill({ json: { banner: {
    imageUrl: '/images/banner-fallback.jpg',
    sources: [{ url: '/images/banner-full.webp', width: 2560, height: 1280 }],
    placeholder: 'data:image/png;base64,AAAA'
  } } }));
  await page.goto('/');
  const banner = page.locator('.PageBannerImage');
  await expect(banner).toHaveJSProperty('naturalWidth', 960);
  await expect(banner).not.toHaveClass(/ResponsiveImagePreview/);
  releaseFull();
  await expect(banner).toHaveJSProperty('naturalWidth', 2560);
});

test('a banner keeps its fallback if the full-resolution image cannot load', async ({ page }) => {
  await page.route('**/images/banner-fallback.jpg', (route) => route.fulfill({
    contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="960" height="480"/>'
  }));
  await page.route('**/images/banner-full.webp', (route) => route.abort());
  await page.route('**/content/pages/home.json', (route) => route.fulfill({ json: { banner: {
    imageUrl: '/images/banner-fallback.jpg', sources: [{ url: '/images/banner-full.webp', width: 2560, height: 1280 }]
  } } }));
  await page.goto('/');
  await expect(page.locator('.PageBannerImage')).toHaveJSProperty('naturalWidth', 960);
});

test('offline readiness does not show a notice online, but an offline warning still appears', async ({ page, context }) => {
  await page.addInitScript(() => {
    const worker = { postMessage: (_message, ports) => { window.offlineStatusChecked = true; ports[0].postMessage({ ready: true }); } };
    Object.defineProperty(window.navigator, 'serviceWorker', { value: {
      controller: worker, register: async () => ({ addEventListener() {} }), addEventListener() {}, removeEventListener() {}
    } });
  });
  await page.goto('/about');
  await expect.poll(() => page.evaluate(() => window.offlineStatusChecked)).toBe(true);
  await expect(page.getByText('Public pages saved for offline reading.', { exact: false })).toHaveCount(0);
  await context.setOffline(true);
  await expect(page.getByText('You are offline.', { exact: false })).toBeVisible();
});

test('the shop offers only products loaded on this visit, and pauses buying while offline', async ({ page, context }) => {
  const saved = { ...PRODUCTS.find((product) => product.id === 'membership-adult'), name: 'Saved adult membership' };
  await page.addInitScript((products) => {
    localStorage.setItem('fcc-public-products', JSON.stringify(products));
  }, [saved]);
  let failing = true;
  await page.route('**/api/availability', (route) => route.fulfill(failing
    ? { status: 503, json: { error: 'Temporarily unavailable' } }
    : { json: { products: [{ ...saved, name: 'Live adult membership' }], availability: {} } }));

  await page.goto('/membership');
  await expect(page.getByText('Prices and availability could not be checked', { exact: false }).first()).toBeVisible();
  await expect(page.getByRole('button', { name: /to basket$/ })).toHaveCount(0);
  failing = false;
  await page.getByRole('button', { name: 'Try again', exact: true }).click();

  const add = page.getByRole('button', { name: 'Add Live adult membership to basket', exact: true });
  await expect(add).toBeVisible();
  await expect(page.getByRole('button', { name: 'Retry availability', exact: true })).toHaveCount(0);
  await add.click();

  await context.setOffline(true);
  await expect(page.getByText('You are offline. Reconnect to see what is on sale and to buy.', { exact: true }).first()).toBeVisible();
  await expect(add).toHaveCount(0);
  await page.getByRole('button', { name: 'Open basket, 1 item', exact: true }).click();
  const checkout = page.getByRole('button', { name: 'Checkout', exact: true });
  await expect(checkout).toBeDisabled();
  await context.setOffline(false);
  await expect(checkout).toBeEnabled();
});

test('basket billing details appear below the club-year selector at narrow and wide widths', async ({ page }) => {
  await page.clock.install({ time: new Date('2027-01-15T12:00:00Z') });
  await page.route('**/api/renewals/example', (route) => route.fulfill({ json: {
    email: 'alex@example.test', renewalYear: 2027, billingMode: 'monthly',
    items: [{ id: 'gold-sub', lineId: 'gold', clubYearChoice: 'next' }],
    people: [{ id: 'alex', firstName: 'Alex', lastName: 'Example', dob: '1990-01-01', returning: true, lineIds: ['gold'] }]
  } }));
  await page.goto('/membership?renew=example');
  const card = page.locator('.CartItemCard').filter({ hasText: 'GOLD SUBSCRIPTION' });
  const selector = card.getByRole('combobox', { name: 'Club year for GOLD SUBSCRIPTION' });
  const details = card.locator('.CartItemMeta');
  await expect(details).toContainText('£30.00 a month from 1 Mar 2027 until you cancel');

  for (const width of [390, 1200]) {
    await page.setViewportSize({ width, height: 800 });
    for (const mode of ['Monthly', 'Club Year / Annual']) {
      await page.getByRole('button', { name: mode, exact: true }).click();
      const selectBox = await selector.boundingBox();
      const detailsBox = await details.boundingBox();
      const cardBox = await card.boundingBox();
      expect(detailsBox.y).toBeGreaterThanOrEqual(selectBox.y + selectBox.height);
      expect(detailsBox.x + detailsBox.width).toBeLessThanOrEqual(cardBox.x + cardBox.width);
    }
  }
});

test('retrying changed consent wording clears ticks given to the old wording', async ({ page }) => {
  let failing = true;
  await page.route('**/api/consent-wording', (route) => route.fulfill(failing
    ? { status: 503, json: { error: 'Temporarily unavailable' } }
    : { json: { ...publishedWording, disclaimer: { label: 'I accept the updated statement', body: 'Updated participation wording.' } } }));

  await page.goto('/membership');
  const membership = PRODUCTS.find((product) => product.id === 'membership-adult');
  await page.getByRole('button', { name: `Add ${membership.name} to basket`, exact: true }).click();
  await page.getByRole('button', { name: 'Open basket, 1 item', exact: true }).click();
  await page.getByRole('button', { name: 'Checkout', exact: true }).click();
  await page.getByRole('textbox', { name: 'Receipt email', exact: true }).fill('browser-test@example.test');
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  const oldStatement = page.getByRole('checkbox', { name: publishedWording.disclaimer.label, exact: true });
  await oldStatement.check();
  await expect(oldStatement).toBeChecked();
  const photo = page.getByRole('checkbox', { name: publishedWording.photoVideo.label, exact: true });
  await photo.check();

  failing = false;
  await page.getByRole('button', { name: 'Retry consent wording', exact: true }).click();
  await expect(page.getByRole('checkbox', { name: 'I accept the updated statement', exact: true })).not.toBeChecked();
  await expect(photo).not.toBeChecked();
  await expect(page.getByRole('button', { name: 'Retry consent wording', exact: true })).toHaveCount(0);
});
