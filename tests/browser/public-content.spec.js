import { test, expect } from '@playwright/test';
import { PRODUCTS } from '../fixtures/products.js';
import { DEFAULT_CONSENT_WORDING } from '../../src/utils/consentWordingStore.js';
import { DEFAULT_TIMETABLE, publicTimetable } from '../../src/utils/timetable.js';
import { DEFAULT_VOLUNTEER_BENEFITS } from '../../src/utils/volunteering.js';
import { blankPerson } from '../../src/utils/checkout.js';
import { checkoutWording } from '../../src/utils/consents.js';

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

test('a migration volunteer rate follows one chosen household subscription on a phone', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.clock.setFixedTime(new Date('2026-12-18T12:00:00Z'));
  const token = `${'a'.repeat(64)}.${'b'.repeat(64)}`;
  const person = (id, firstName, lineId) => ({ ...blankPerson(id), firstName, lastName: 'Example', dob: '1990-01-01',
    phone: '07911 123456', email: 'payer@example.test', address: '1 Test Street', postcode: 'EH1 1AA', swimming: 'confident',
    emergencyContact: { name: 'Taylor Example', relationship: 'Friend', phone: '07911 123457' },
    disclaimerAccepted: true, lineIds: [lineId] });
  const draft = { savedAt: new Date('2026-12-18T12:00:00Z').getTime(), email: 'payer@example.test', isAnnual: false,
    cart: [{ id: 'gold-sub', lineId: 'gold-one' }, { id: 'gold-sub', lineId: 'gold-two' }],
    people: [person('p1', 'Alex', 'gold-one'), person('p2', 'Morgan', 'gold-two')], wording: checkoutWording() };
  await page.addInitScript(({ token, draft }) => {
    window.sessionStorage.setItem('fcc-subscription-replacement', token);
    window.sessionStorage.setItem('fcc-subscription-replacement-billing', 'monthly');
    window.sessionStorage.setItem('fcc-checkout-draft', JSON.stringify(draft));
  }, { token, draft });
  await page.route('**/api/volunteer-benefits', (route) => route.fulfill({ json: { tiers: DEFAULT_VOLUNTEER_BENEFITS } }));
  await page.route('**/api/subscription-replacement/offer', (route) => route.fulfill(route.request().postDataJSON().confirmNewEmail
    ? { json: { productId: 'gold-sub', interval: 'month', hours: 40, year: 2026, newEmail: true } }
    : { status: 409, json: { error: 'This is not the email your invitation was sent to.', code: 'new-email' } }));
  await page.route('**/api/subscription-replacement/details', (route) => route.fulfill({ json: {
    productIds: ['gold-sub'], interval: 'month', hours: 40, year: 2026,
    credit: { interval: 'month', paidPence: 1500, paidUntil: '2026-12-28T00:00:00.000Z', unusedDays: 10, yearDays: 365, cardOnly: false, firstChargeAt: null }
  } }));
  await page.goto('/checkout');
  await expect(page.getByRole('heading', { name: 'Your receipt email' })).toBeVisible();
  await expect(page.getByText('Step 1 of 5')).toBeVisible();
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  for (const name of ['Alex', 'Morgan']) {
    await expect(page.getByLabel('First name')).toHaveValue(name);
    await page.locator('.PolicyTick input[type="checkbox"]').first().check();
    await page.getByRole('button', { name: 'Next', exact: true }).click();
  }
  await expect(page.getByRole('heading', { name: 'Who are the add-ons for?' })).toBeVisible();
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  await expect(page.getByText('This is not the email your invitation was sent to.')).toBeVisible();
  await page.getByLabel(/I am the subscriber and want to use payer@example\.test/).check();
  await expect(page.getByText('Using payer@example.test for your new subscription. We will let the original billing email know.')).toBeVisible();
  const select = page.getByLabel('Apply the replacement to');
  await expect(select).toBeVisible();
  await expect(page.getByText(/does not sign them up as a volunteer/)).toBeVisible();
  await select.selectOption('gold-two');
  const rows = page.locator('.ReviewItem');
  await expect(rows.nth(0)).toContainText('£30.00 a month');
  await expect(rows.nth(1)).toContainText('£15.00 a month');
  await select.selectOption('gold-one');
  await expect(rows.nth(0)).toContainText('£15.00 a month');
  await expect(rows.nth(1)).toContainText('£30.00 a month');
  // The replaced line shows today's price after credit (10 days of £15 × 12 over 365 = £4.93 off the £9.00 part month).
  await expect(rows.nth(0).locator('.ReviewPrice')).toHaveText('£4.07');
  const other = (await rows.nth(1).locator('.ReviewPrice').innerText()).replace('£', '');
  await expect(page.locator('.CartSummaryTotal')).toHaveText(`Total £${(4.07 + Number(other)).toFixed(2)}`);
  await expect(page.getByText('Credit: £4.93 (10 days at £15.00 a month)')).toBeVisible();
  expect(await select.evaluate((element) => element.scrollWidth)).toBeLessThanOrEqual(await select.evaluate((element) => element.clientWidth));
});

test('a replacement invitation link opens its own basket with the credit, once', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-12-20T12:00:00Z'));
  const token = `${'c'.repeat(64)}.${'d'.repeat(64)}`;
  await page.route('**/api/subscription-replacement/details', (route) => route.fulfill({ json: {
    productIds: ['gold-sub'], interval: 'year',
    credit: { interval: 'year', paidPence: 15500, paidUntil: '2027-03-15T00:00:00.000Z', unusedDays: 84, cardOnly: true,
      firstChargeAt: '2027-03-01T00:00:00.000Z', coveredDays: 14, nextYearDays: 366 }
  } }));
  await page.goto(`/membership#replace=${token}&amp;item=gold-sub&amp;billing=annual`);
  const linkBasket = page.getByRole('dialog', { name: 'Your subscription replacement' });
  for (const point of ['Original cost: £155.00 a year', 'Paid until 15 March 2027: 84 days remaining', '14 days in the new club year from 1 March 2027',
    'Credit: £8.26 (14 days at £216.00 a year)', 'Cost for next year: £207.74 on 1 March 2027 (£216.00 less credit)']) {
    await expect(linkBasket.getByText(point, { exact: true })).toBeVisible();
  }
  await expect(linkBasket.getByRole('heading', { name: 'GOLD SUBSCRIPTION' })).toBeVisible();
  await expect(linkBasket.getByText('Up £61.00 a year from your current £155.00 a year')).toBeVisible();
  await expect(page).toHaveURL(/\/membership$/);
  expect(await page.evaluate(() => window.sessionStorage.getItem('fcc-subscription-replacement'))).toBe(token);

  await linkBasket.getByRole('button', { name: 'Add other items' }).click();
  await expect(linkBasket).toHaveCount(0);
  await page.getByRole('button', { name: /^Open basket/ }).click();
  const basket = page.getByRole('dialog', { name: 'Your Basket' });
  await expect(basket.getByText('Billing follows your replacement link: yearly')).toBeVisible();
  await expect(basket.locator('.CartItemCard').filter({ hasText: 'GOLD SUBSCRIPTION' })).toHaveCount(0);
  await basket.getByRole('button', { name: 'Back to your replacement' }).click();
  await expect(linkBasket).toBeVisible();

  await linkBasket.getByRole('button', { name: 'Add other items' }).click();
  await page.reload();
  await expect(linkBasket.getByRole('heading', { name: 'GOLD SUBSCRIPTION' })).toBeVisible();
  page.once('dialog', (dialog) => dialog.accept());
  await linkBasket.getByRole('button', { name: 'Not now – remove this from my basket' }).click();
  await expect(linkBasket).toHaveCount(0);
  expect(await page.evaluate(() => window.sessionStorage.getItem('fcc-subscription-replacement'))).toBeNull();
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

test('homepage shortcuts replace duplicate hero booking buttons at 390 × 844', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.unroute('**/content/pages/*.json');
  await page.goto('/');
  const hero = page.locator('.HomeHero');
  const consent = page.getByRole('region', { name: 'Google Analytics choice' });
  const humanitixUrl = 'https://events.humanitix.com/host/forth-canoe-club';
  const heroLinks = [hero.locator(`a[href="${humanitixUrl}"]`), hero.locator('a[href="/membership"]')];
  for (const link of heroLinks) {
    await expect(link).toHaveCount(1);
    await expect(link).toBeHidden();
  }
  const shortcuts = page.getByRole('navigation', { name: 'Homepage shortcuts' });
  const membership = shortcuts.getByRole('link', { name: 'Membership', exact: true });
  const beginners = shortcuts.getByRole('link', { name: 'Beginners', exact: true });
  for (const link of [membership, beginners]) {
    await expect(link).toBeInViewport({ ratio: 1 });
    const box = await link.boundingBox();
    expect(box.y + box.height).toBeLessThan((await consent.boundingBox()).y);
  }
  expect(await page.evaluate(() => window.scrollY)).toBe(0);

  await membership.click();
  await expect(page).toHaveURL(/\/membership$/);

  await page.goto('/');
  await beginners.click();
  await expect(page).toHaveURL(/\/beginners$/);
  await expect(page.locator(`main a[href="${humanitixUrl}"]`).first()).toBeVisible();
  await expect(page.locator('main a[href="/membership"]').first()).toBeVisible();

  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/');
  await expect(shortcuts).toHaveCount(0);
  for (const link of heroLinks) await expect(link).toBeVisible();
});

test('contact page links every published email and loads Google Maps only on request', async ({ page }) => {
  const mapRequests = [];
  await page.route('https://www.google.com/maps**', (route) => {
    mapRequests.push(route.request().url());
    return route.fulfill({ contentType: 'text/html', body: '<p>Map</p>' });
  });
  await page.unroute('**/content/pages/*.json');
  await page.goto('/contact-us');
  for (const address of ['secretary', 'commodore', 'safeguarding', 'treasurer', 'safety', 'jack.watt', 'comp.rep', 'supported.paddling']) {
    await expect(page.locator(`main a[href="mailto:${address}@forthcanoeclub.co.uk"]`).first()).toBeVisible();
  }
  await expect(page.getByRole('link', { name: 'Facebook' })).toHaveAttribute('href', 'https://www.facebook.com/forth.canoeclub');
  await expect(page.getByRole('link', { name: 'Instagram' })).toHaveAttribute('href', 'https://www.instagram.com/forthcanoeclub');

  await expect(page.locator('main iframe')).toHaveCount(0);
  expect(mapRequests).toEqual([]);
  await page.getByRole('button', { name: 'Show interactive map' }).click();
  await expect(page.locator('main iframe')).toHaveAttribute('src', /^https:\/\/www\.google\.com\/maps\?q=Forth%20Canoe%20Club.*&output=embed$/);
  await expect.poll(() => mapRequests.length).toBe(1);
});

test('Our Mission shows a compact, inverted donation button to the right of the Charity Register', async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 900 });
  await page.unroute('**/content/pages/*.json');
  await page.goto('/');
  const mission = page.locator('.main_tile[data-tile-id="mission"]');
  const donate = mission.locator('a[href="/access-project-donate"]');
  const register = mission.locator('a[href*="oscr.org.uk"]');
  await expect(register).toHaveAttribute('href', /oscr\.org\.uk\/.*SC050275$/);
  await expect(page.locator('main a[href="/access-project-donate"]')).toHaveCount(1);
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
  await expect(page.locator('#donate-heading')).toBeVisible();
});

const SDI_CHECKOUT = 'https://link.justgiving.com/v1/campaign/donate/campaignGuid/4ee38311-1ab2-4066-b4e1-8370b81906ae';
const amountOption = (page, pounds) => page.locator('.DonationAmountOption').filter({ hasText: new RegExp(`^£${pounds}$`) });

test('on a phone, the donation page takes ad visits to a pre-filled checkout without appearing in menus', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/access-project-donate?utm_source=google&utm_medium=cpc');
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', 'https://forthcanoeclub.co.uk/access-project-donate');
  await expect(amountOption(page, 25)).toHaveAttribute('aria-pressed', 'true');
  const donate = page.locator('.DonateNowAction');
  await expect(donate.first()).toBeInViewport({ ratio: 1 });
  await page.getByRole('button', { name: 'Open menu' }).click();
  await expect(page.getByRole('navigation', { name: 'Site menu' }).locator('a[href="/access-project-donate"]')).toHaveCount(0);
  await page.getByRole('button', { name: 'Close menu' }).click();
  await page.getByRole('button', { name: 'No thanks' }).click();

  const other = page.locator('.DonationOtherAmount input');
  await other.fill('1');
  await expect(other).toHaveAttribute('aria-invalid', 'true');
  await expect(donate.first()).toBeDisabled();
  await other.fill('15.50');
  await page.route(`${SDI_CHECKOUT}?**`, (route) => route.fulfill({ contentType: 'text/html', body: '<h1>JustGiving checkout</h1>' }));
  await donate.last().click();
  await expect(page).toHaveURL((url) => url.href.startsWith(SDI_CHECKOUT));
  const checkout = new URL(page.url());
  expect(checkout.searchParams.get('amount')).toBe('15.50');
  expect(checkout.searchParams.get('exitUrl')).toBe('http://127.0.0.1:4175/access-project-thank-you?amount=15.50&jgDonationId=JUSTGIVING-DONATION-ID');

  await page.goto('/access-project-thank-you?amount=15.50&jgDonationId=1234567');
  await expect(page.locator('#donation-thanks-heading')).toBeVisible();
  await expect(page.locator('main')).toContainText('1234567');
  await expect(page).toHaveURL(/\/access-project-thank-you$/);
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', 'noindex, nofollow');
});

test('on a desktop, checkout opens in a JustGiving window over the page and hands the thank-you back', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/access-project-donate');
  await page.getByRole('button', { name: 'No thanks' }).click();
  await amountOption(page, 50).click();
  await page.context().route(`${SDI_CHECKOUT}?**`, (route) => route.fulfill({ contentType: 'text/html', body: '<h1>JustGiving checkout</h1>' }));
  const donate = page.locator('.DonateNowAction').first();
  const [checkout] = await Promise.all([page.waitForEvent('popup'), donate.click()]);
  expect(new URL(checkout.url()).searchParams.get('amount')).toBe('50.00');
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('£50');

  await checkout.close();
  await expect(dialog).toBeHidden();
  await expect(page.locator('section[aria-labelledby="donate-heading"]').getByRole('status')).toBeVisible();

  const [again] = await Promise.all([page.waitForEvent('popup'), donate.click()]);
  await again.waitForLoadState();
  const closed = again.waitForEvent('close');
  // JustGiving's exitUrl redirect is a page-initiated navigation, which keeps the link back to this page.
  await again.evaluate(() => { window.location.href = 'http://127.0.0.1:4175/access-project-thank-you?jgDonationId=987654'; });
  await closed;
  await expect(page.locator('#donation-thanks-heading')).toBeVisible();
  await expect(page.locator('main')).toContainText('987654');
});

test('published discipline, About and sponsorship actions lead to their next steps', async ({ page }) => {
  await page.unroute('**/content/pages/*.json');
  await page.route('**/api/timetable', (route) => route.fulfill({ json: { days: publicTimetable(DEFAULT_TIMETABLE) } }));
  await page.goto('/disciplines');
  const tiles = page.locator('.discipline_tile_grid');
  for (const id of ['slalom', 'polo', 'sprint']) {
    await expect(tiles.locator(`[data-tile-id="${id}"] a[href="#timetable"]`)).toHaveCount(1);
  }
  for (const id of ['whitewater', 'touring', 'surf', 'canoe']) {
    await expect(tiles.locator(`[data-tile-id="${id}"] button`)).toHaveText('Join WhatsApp chat');
  }
  await tiles.locator('[data-tile-id="whitewater"] button').click();
  const whatsappDialog = page.getByRole('dialog', { name: 'Join the WhatsApp community' });
  await expect(whatsappDialog).toContainText('private and for members');
  await expect(whatsappDialog).toContainText('welcome email after you purchased membership');
  await expect(whatsappDialog.getByRole('link', { name: 'Contact us' })).toHaveAttribute('href', '/contact-us');
  await whatsappDialog.getByRole('button', { name: 'Close WhatsApp information' }).press('Escape');
  await expect(whatsappDialog).toBeHidden();
  await page.getByRole('button', { name: 'No thanks' }).click();
  await tiles.locator('a[href="#timetable"]').first().click();
  await expect(page).toHaveURL(/\/disciplines#timetable$/);
  await expect(page.locator('#timetable')).toBeInViewport();
  await expect(page.locator('main a[href="/contact-us#support"]').first()).toBeVisible();
  await expect(page.locator('main a[href="/access-project"]').first()).toBeVisible();

  await page.goto('/about');
  const closing = page.locator('section[data-tile-id="get-involved"]');
  await expect(closing.locator('a[href="/membership"]')).toHaveCount(1);
  await expect(closing.locator('a[href="/volunteering"]')).toHaveCount(1);
  await expect(closing.locator('a[href$="justgiving.com/campaign/forth-access-project"]')).toHaveCount(1);

  await page.goto('/access-project');
  await expect(page.locator('[data-link-field="sponsorUrl"]')).toHaveAttribute('href', '/contact-us');
  await expect(page.locator('[data-link-field="donateUrl"]')).toHaveAttribute('href', /justgiving\.com\/campaign\/forth-access-project$/);
});

test('a discipline label image replaces only its own tile label with a full-width 16:9 crop', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 800 });
  const imageUrl = '/crest-blue-logo.png';
  await page.route('**/content/pages/disciplines.json', (route) => route.fulfill({ json: { tileLayout: [
    { id: 'slalom', group: 'tiles', type: 'existing', imageUrl, alt: 'Slalom gates' },
    { id: 'polo', group: 'tiles', type: 'existing' }
  ] } }));
  await page.goto('/disciplines');

  const slalom = page.locator('[data-tile-id="slalom"]');
  const image = slalom.getByRole('img', { name: 'Slalom gates' });
  const title = slalom.getByRole('heading', { name: 'Slalom' });
  await expect(image).toHaveAttribute('src', imageUrl);
  await expect.poll(() => image.evaluate((img) => img.complete && img.naturalWidth > 0)).toBe(true);
  await expect(image).toHaveCSS('object-fit', 'cover');
  await expect(slalom.getByText('Discipline', { exact: true })).toHaveCount(0);
  await expect(slalom.getByRole('link', { name: 'See timetable' })).toBeVisible();
  await expect(page.locator('[data-tile-id="polo"]').getByText('Discipline', { exact: true })).toBeVisible();

  for (const width of [320, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    const cardBox = await slalom.locator('.main_tile').boundingBox();
    const imageBox = await image.boundingBox();
    const titleBox = await title.boundingBox();
    expect(imageBox.width).toBeCloseTo(cardBox.width - 2, 0);
    expect(imageBox.width / imageBox.height).toBeCloseTo(16 / 9, 2);
    expect(imageBox.y).toBeCloseTo(cardBox.y + 1, 0);
    expect(imageBox.y + imageBox.height).toBeLessThan(titleBox.y);
    expect(titleBox.x).toBeGreaterThan(imageBox.x);
  }
});

test('public page headings wrap between words on narrow phones', async ({ page }) => {
  for (const width of [280, 320]) {
    await page.setViewportSize({ width, height: 800 });
    for (const [path, title] of [['/beginners', 'Beginners'], ['/membership', 'Membership and Events']]) {
      await page.goto(path);
      const heading = page.getByRole('heading', { level: 1, name: title, exact: true });
      await expect(heading).toBeVisible();
      const { linesPerWord, fits } = await heading.evaluate((element) => {
        const text = element.firstChild;
        const bounds = element.getBoundingClientRect();
        const range = element.ownerDocument.createRange();
        const words = Array.from(text.textContent.matchAll(/\S+/g), ({ 0: word, index }) => {
          range.setStart(text, index);
          range.setEnd(text, index + word.length);
          return Array.from(range.getClientRects());
        });
        return {
          linesPerWord: words.map((rects) => rects.length),
          fits: words.flat().every((rect) => rect.left >= bounds.left - 1 && rect.right <= bounds.right + 1)
        };
      });
      expect(linesPerWord, `${title} at ${width}px`).toEqual(title.split(' ').map(() => 1));
      expect(fits, `${title} fits at ${width}px`).toBe(true);
    }
  }
});

test('the Everything Else heading fits on narrow screens', async ({ page }) => {
  await page.setViewportSize({ width: 280, height: 800 });
  await page.goto('/everything-else');
  const heading = page.getByRole('heading', { level: 1 });
  await expect(heading).toBeVisible();
  expect((await heading.boundingBox()).height).toBeLessThan(72);
  expect(await heading.evaluate((element) => element.scrollWidth)).toBeLessThanOrEqual(
    await heading.evaluate((element) => element.clientWidth)
  );
});

test('Everything Else is in the site menu and its tabs work with keyboard navigation', async ({ page }) => {
  await page.goto('/everything-else');
  const tab = (id) => page.locator(`#everything-else-tab-${id}`);
  const panel = page.getByRole('tabpanel');

  await expect(tab('faq')).toHaveAttribute('aria-selected', 'true');
  const firstQuestion = panel.locator('details').first();
  await firstQuestion.locator('summary').click();
  await expect(firstQuestion).toHaveAttribute('open', '');

  await tab('history').click();
  await expect(page).toHaveURL(/\/everything-else#history$/);
  await expect(panel.locator('[data-years-since-regatta]')).toBeVisible();

  await tab('history').press('ArrowRight');
  await expect(tab('magazine')).toHaveAttribute('aria-selected', 'true');
  await expect(panel.locator('[data-years-since-regatta]')).toHaveCount(0);
  await expect(panel.locator('a[href^="/documents/history/"]').first()).toBeVisible();
  await tab('magazine').press('Home');
  await expect(tab('faq')).toHaveAttribute('aria-selected', 'true');

  await page.getByRole('button', { name: 'Open menu' }).click();
  await expect(page.getByRole('navigation', { name: 'Site menu' }).locator('a[href="/everything-else"]')).toBeVisible();

  for (const id of ['faq', 'history', 'magazine']) {
    await page.goto(`/${id}`);
    await expect(page).toHaveURL(new RegExp(`/everything-else#${id}$`));
    await expect(tab(id)).toHaveAttribute('aria-selected', 'true');
  }
});

for (const width of [390, 1280]) {
  test(`published History timeline presents readable source scans at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.route('**/content/pages/everything-else.json', (route) => route.continue());
    await page.goto('/history');
    const scans = page.getByRole('tabpanel').getByRole('img');
    await expect(scans.first()).toBeVisible();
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
    const history = page.getByRole('tabpanel');
    await expect(history.locator('[data-years-since-regatta]')).toHaveText(String(age));
    await expect(history.locator('[data-content-field="historyBody"]')).toHaveText(historyBody);
  }
});

test('the locally hosted club issues are available from the history and magazine', async ({ page, request }) => {
  await page.route('**/content/pages/everything-else.json', (route) => route.continue());
  await page.goto('/history');
  const panel = page.getByRole('tabpanel');
  await expect(panel.locator('a[href^="/documents/history/"]').first()).toBeVisible();
  const localLinks = await panel.locator('a[href^="/documents/history/"]').evaluateAll((links) => links.map((link) => link.getAttribute('href')));
  const files = new Set(localLinks.map((href) => href.split('#')[0]));
  expect(files.size).toBeGreaterThan(0);
  for (const href of files) {
    const response = await request.get(href);
    expect(response.ok()).toBe(true);
    expect(response.headers()['content-type']).toContain('application/pdf');
    expect((await response.body()).subarray(0, 5).toString()).toBe('%PDF-');
  }
  await page.locator('#everything-else-tab-magazine').click();
  await expect(panel.locator('a[href^="/documents/history/"]').first()).toBeVisible();
  await expect(panel.locator('a[href^="https://canoeingresults.com/"]').first()).toBeVisible();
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

test('one click adds the selected bundle and its sizes survive reload into checkout review', async ({ page }) => {
  const tee = { id: 'tee', name: 'Club tee', category: 'MERCHANDISE', type: 'merchandise', basePrice: 20,
    description: 'Club shirt', variants: [{ size: 'S', stock: 1 }, { size: 'M', stock: 1 }] };
  const voucher = PRODUCTS.find((item) => item.type === 'voucher');
  const bundle = { id: 'welcome-bundle', name: 'Welcome pack', category: 'BUNDLES', type: 'bundle', basePrice: 10,
    description: 'Two items together', bundleTerm: 'annual', bundleItems: [tee.id, voucher.id] };
  await page.route('**/api/availability', (route) => route.fulfill({ json: { products: [tee, voucher, bundle], availability: {} } }));
  await page.goto('/membership');
  await page.getByRole('button', { name: 'BUNDLES', exact: true }).click();
  await page.getByRole('combobox', { name: 'Club tee size' }).selectOption('M');
  await page.getByRole('button', { name: 'Add Welcome pack to basket', exact: true }).click();
  await page.reload();
  await page.getByRole('button', { name: 'Open basket, 1 item', exact: true }).click();
  await expect(page.getByText('Club tee (M), Course place voucher', { exact: true })).toBeVisible();
  await expect(page.getByText('Total: £70.00', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Checkout', exact: true }).click();
  await page.getByRole('textbox', { name: 'Receipt email', exact: true }).fill('bundle@example.test');
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  await expect(page.getByText('Welcome pack (annual bundle)', { exact: true })).toBeVisible();
  await expect(page.getByText('Club tee (M)', { exact: true })).toBeVisible();
  await expect(page.getByText('Includes a £10.00 bundle discount on the first payment.', { exact: true })).toBeVisible();
});

test('a bundle gift can be bought and redeemed in the mobile basket without recurring payments', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const tee = { id: 'gift-tee', name: 'Gift shirt', category: 'MERCHANDISE', type: 'merchandise', pricingMode: 'fixed',
    basePrice: 20, variants: [{ size: 'M', stock: 2 }] };
  const mug = { ...tee, id: 'gift-mug', name: 'Gift mug', basePrice: 10, variants: [{ size: 'Standard', stock: 2 }] };
  const bundle = { id: 'gift-pack', name: 'Gift pack', category: 'BUNDLES', type: 'bundle', basePrice: 5,
    description: 'Two gifts together', bundleTerm: 'annual', bundleItems: [tee.id, mug.id], bundleGiftEnabled: true };
  const giftCode = `FCC-GIFT-${'A'.repeat(32)}`;
  await page.route('**/api/availability', (route) => route.fulfill({ json: { products: [tee, mug, bundle], availability: {} } }));
  await page.route('**/api/bundle-gifts/offer', (route) => {
    expect(route.request().postDataJSON()).toEqual({ code: giftCode });
    return route.fulfill({ json: { bundle: { ...bundle, bundleRecurring: false } } });
  });
  await page.goto('/membership');
  await page.getByRole('button', { name: 'BUNDLES', exact: true }).click();
  await page.getByRole('button', { name: 'Buy Gift pack as a gift', exact: true }).click();
  await page.getByRole('button', { name: 'Open basket, 1 item', exact: true }).click();
  await expect(page.getByText('Total: £25.00', { exact: true })).toBeVisible();
  await expect(page.getByText(/A gift code will be emailed after payment/)).toBeVisible();
  await page.getByRole('button', { name: 'Checkout', exact: true }).click();
  await page.getByRole('textbox', { name: 'Receipt email', exact: true }).fill('gift-buyer@example.test');
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  await expect(page.getByText(/Gift code valid for 12 months, emailed after payment/)).toBeVisible();
  await page.getByRole('button', { name: 'Back to basket', exact: true }).click();
  await page.getByRole('button', { name: 'Clear basket', exact: true }).click({ trial: true });
  page.once('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: 'Clear basket', exact: true }).click();
  await page.goto('/about');
  await page.goto(`/membership#gift=${giftCode}`);

  const basket = page.getByRole('dialog', { name: 'Your Basket' });
  const code = basket.getByRole('textbox', { name: 'Discount or bundle code' });
  await expect(basket.getByText('Basket is empty')).toBeVisible();
  await expect(code).toHaveValue(giftCode);
  await code.fill(` ${giftCode.toLowerCase()} `);
  await basket.getByRole('button', { name: 'Apply', exact: true }).click();
  await expect(page.getByText('Total: £0.00', { exact: true })).toBeVisible();
  await expect(page.getByText(/gift redemption, no renewal/)).toBeVisible();
  await page.reload();
  await page.getByRole('button', { name: 'Open basket, 1 item', exact: true }).click();
  await expect(page.getByText('Total: £0.00', { exact: true })).toBeVisible();
});

test('the mobile basket uses one code field and keeps annual renewal wording short', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.clock.install({ time: new Date('2026-12-20T12:00:00Z') });
  const membership = PRODUCTS.find((product) => product.id === 'membership-adult');
  await page.route('**/api/discount-codes/validate', (route) => {
    expect(route.request().postDataJSON()).toEqual({ code: 'WINTER20' });
    return route.fulfill({ json: { valid: true, label: 'Winter offer', type: 'multiplier', discountValue: 0.2, productIds: [membership.id] } });
  });
  await page.route('**/api/bundle-gifts/offer', (route) => route.fulfill({ status: 409, json: { error: 'This gift code has expired.' } }));
  await page.goto('/membership');
  await page.getByRole('button', { name: `Add ${membership.name} to basket`, exact: true }).click();
  await page.getByRole('button', { name: 'Open basket, 1 item', exact: true }).click();

  const basket = page.getByRole('dialog', { name: 'Your Basket' });
  const code = basket.getByRole('textbox', { name: 'Discount or bundle code' });
  const apply = basket.getByRole('button', { name: 'Apply', exact: true });
  await expect(basket.getByRole('textbox')).toHaveCount(1);
  await expect(code).toBeInViewport({ ratio: 1 });
  await expect(apply).toBeInViewport({ ratio: 1 });
  await expect(basket.getByText('Recurring 1st March annually', { exact: true })).toBeVisible();
  await expect(basket.getByText('Then £25.00 a year from 1 Mar 2027 until you cancel', { exact: true })).toBeVisible();

  await code.fill(' winter20 ');
  await code.press('Enter');
  const total = basket.getByText('Total: £20.00', { exact: true });
  await expect(total).toBeVisible();

  await code.fill(`FCC-GIFT-${'B'.repeat(32)}`);
  await apply.click();
  await expect(basket.getByRole('alert')).toHaveText('This gift code has expired.');
  await expect(total).toBeVisible();
});

test('a renewal link opens its own basket with the club year and billing fixed by the link', async ({ page }) => {
  await page.clock.install({ time: new Date('2027-01-15T12:00:00Z') });
  await page.route('**/api/renewals/example', (route) => route.fulfill({ json: {
    email: 'alex@example.test', renewalYear: 2027, billingMode: 'monthly',
    items: [{ id: 'gold-sub', lineId: 'gold', clubYearChoice: 'next' },
      { id: 'membership-adult', lineId: 'member', clubYearChoice: 'next', previousPrice: { paidPence: 1500, fullPence: 2000, interval: 'clubYear' } }],
    people: [{ id: 'alex', firstName: 'Alex', lastName: 'Example', dob: '1990-01-01', returning: true, lineIds: ['gold', 'member'] }]
  } }));
  await page.goto('/membership?renew=example');
  const linkBasket = page.getByRole('dialog', { name: 'Your renewal' });
  const membership = linkBasket.locator('.CartItemCard').filter({ hasText: 'CLUB MEMBERSHIP — ADULT' });
  await expect(membership.getByText('Last year: £15.00 (full price £20.00)')).toBeVisible();
  await expect(membership.getByText('Next year: £25.00, then £25.00 a year from 1 March 2028')).toBeVisible();
  await expect(membership.getByText('Up £5.00 a year on this year\'s full price')).toBeVisible();
  await expect(linkBasket.getByText('£30.00 a month from 1 Mar 2027 until you cancel').first()).toBeVisible();
  await expect(linkBasket.getByRole('combobox')).toHaveCount(0);
  await expect(linkBasket.getByRole('button', { name: 'Monthly', exact: true })).toHaveCount(0);
  await expect(linkBasket.getByRole('button', { name: 'Continue to renew' })).toBeEnabled();
});

test('basket billing details appear below the club-year selector at narrow and wide widths', async ({ page }) => {
  await page.clock.install({ time: new Date('2027-01-15T12:00:00Z') });
  await page.goto('/membership');
  await page.getByRole('button', { name: 'Add GOLD SUBSCRIPTION to basket', exact: true }).click();
  await page.getByRole('button', { name: 'Open basket, 1 item', exact: true }).click();
  const card = page.locator('.CartItemCard').filter({ hasText: 'GOLD SUBSCRIPTION' });
  const selector = card.getByRole('combobox', { name: 'Club year for GOLD SUBSCRIPTION' });
  const details = card.locator('.CartItemMeta');
  await expect(details).toBeVisible();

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

test('new members get Sex and Paddle Scotland Number fields without required markers', async ({ page }) => {
  await page.goto('/membership');
  const membership = PRODUCTS.find((product) => product.id === 'membership-adult');
  await page.getByRole('button', { name: `Add ${membership.name} to basket`, exact: true }).click();
  await page.getByRole('button', { name: 'Open basket, 1 item', exact: true }).click();
  await page.getByRole('button', { name: 'Checkout', exact: true }).click();
  await page.getByRole('textbox', { name: 'Receipt email', exact: true }).fill('member@example.test');
  await page.getByRole('button', { name: 'Next', exact: true }).click();

  const number = page.getByRole('textbox', { name: 'Paddle Scotland Number', exact: true });
  await expect(number).toHaveAttribute('type', 'text');
  await expect(number).not.toHaveAttribute('required', '');
  await expect(number.locator('..')).toHaveText('Paddle Scotland Number');
  await expect(page.getByRole('textbox', { name: 'First name', exact: true }).locator('..')).toHaveText('First name *');
  const sex = page.getByRole('combobox', { name: 'Sex', exact: true });
  await expect(sex).not.toHaveAttribute('required', '');
  await expect(sex.getByRole('option')).toHaveText(['Choose', 'Male', 'Female', 'Other', 'Prefer not to say']);
  await expect(sex).toHaveValue('');
  await sex.selectOption({ label: 'Prefer not to say' });
  await expect(sex).toHaveValue('prefer-not-to-say');
});

test('checkout recovers a membership by email code and can request staff help', async ({ page }) => {
  let lookup;
  let help;
  await page.route('**/api/membership-recovery', (route) => {
    lookup = route.request().postDataJSON();
    return route.fulfill({ json: { found: true, hint: 's***@example.test', token: 'a'.repeat(64) } });
  });
  await page.route('**/api/membership-recovery/verify', (route) => route.fulfill({ json: {
    success: true, email: 'sam@example.test', recoveryToken: 'a'.repeat(64)
  } }));
  await page.route('**/api/membership-recovery/help', (route) => {
    help = route.request().postDataJSON();
    return route.fulfill({ json: { success: true } });
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/membership');
  const membership = PRODUCTS.find((product) => product.id === 'membership-adult');
  await page.getByRole('button', { name: `Add ${membership.name} to basket`, exact: true }).click();
  await page.getByRole('button', { name: 'Open basket, 1 item', exact: true }).click();
  await page.getByRole('button', { name: 'Checkout', exact: true }).click();
  await page.getByRole('textbox', { name: 'Receipt email', exact: true }).fill('receipt@example.test');
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  const recovery = page.locator('details').filter({ has: page.locator('summary').filter({ hasText: 'Find my membership' }) }).first();
  await recovery.locator('summary').click();
  await recovery.getByLabel('First name', { exact: true }).fill('Sam');
  await recovery.getByLabel('Last name', { exact: true }).fill('Lee');
  await recovery.getByLabel('Date of birth', { exact: true }).fill('1990-01-02');
  await recovery.getByLabel('Membership number, if known').fill('12345');
  await recovery.getByRole('button', { name: 'Find my membership', exact: true }).click();
  expect(lookup.number).toBe('12345');
  await expect(recovery.getByText('We sent a code to s***@example.test.')).toBeVisible();
  await recovery.getByLabel('Six-digit code').fill('123456');
  await recovery.getByRole('button', { name: 'Verify code' }).click();
  await expect(recovery.getByText('Membership email verified.')).toBeVisible();
  await expect(page.getByRole('textbox', { name: /^Membership email/ })).toHaveValue('sam@example.test');
  await recovery.getByRole('button', { name: 'Verify again' }).click();
  await recovery.getByRole('button', { name: 'I need help accessing this membership' }).click();
  await expect(recovery.getByLabel('Email for the club to contact you')).toHaveValue('receipt@example.test');
  await recovery.getByRole('button', { name: 'Request help' }).click();
  await expect(recovery.getByText('Your request has been sent to the club. We will contact you to check your details.')).toBeVisible();
  expect(help.contactEmail).toBe('receipt@example.test');
  for (const width of [390, 1200]) {
    await page.setViewportSize({ width, height: 844 });
    expect(await page.evaluate(() => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth)).toBe(true);
  }
});

test('verified returning members are not asked to re-enter Sex or their Paddle Scotland number', async ({ page }) => {
  await page.route('**/api/membership-names', async (route) => {
    const body = route.request().postDataJSON();
    return route.fulfill({ json: { exists: true, names: body.dob ? [{
      firstName: 'Alex', lastName: 'Member', needsContactReview: true,
      prefill: { disclaimer: true, disclaimerChanged: false, photoConsent: false, photoChanged: false, notices: {} }
    }] : [] } });
  });
  await page.goto('/membership');
  const membership = PRODUCTS.find((product) => product.id === 'membership-adult');
  await page.getByRole('button', { name: `Add ${membership.name} to basket`, exact: true }).click();
  await page.getByRole('button', { name: 'Open basket, 1 item', exact: true }).click();
  await page.getByRole('button', { name: 'Checkout', exact: true }).click();
  await page.getByRole('textbox', { name: 'Receipt email', exact: true }).fill('member@example.test');
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  await page.getByRole('textbox', { name: 'Date of birth', exact: true }).first().fill('1990-01-01');
  await page.getByRole('button', { name: 'Check', exact: true }).click();
  await page.getByRole('button', { name: 'Alex Member', exact: true }).click();

  await expect(page.getByRole('combobox', { name: 'Sex', exact: true })).toHaveCount(0);
  await expect(page.getByRole('textbox', { name: /Paddle Scotland.*Number/i })).toHaveCount(0);
  await expect(page.getByText('Please check your contact and emergency details in', { exact: false })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Next', exact: true })).toBeEnabled();
});

test('My details explains its uses and sign-in requirements', async ({ page }) => {
  await page.goto('/my-details');
  await expect(page.getByRole('heading', { name: 'My details' })).toBeVisible();
  await expect(page.getByRole('listitem')).toHaveText([
    'View your current purchases',
    'Request to stop subscription payments',
    'Give or withdraw photo and video consent',
    'Update your phone number, address, emergency contact or email address'
  ]);
  await expect(page.getByText('Sign in with the email address you used to join or buy and your date of birth.', { exact: false })).toBeVisible();
  await expect(page.getByRole('link', { name: 'secretary@forthcanoeclub.co.uk' })).toHaveAttribute('href', 'mailto:secretary@forthcanoeclub.co.uk');
});

test('My details explains its uses and sign-in requirements', async ({ page }) => {
  await page.goto('/my-details');
  await expect(page.getByRole('heading', { name: 'My details' })).toBeVisible();
  await expect(page.getByRole('listitem')).toHaveText([
    'View your current purchases',
    'Request to stop subscription payments',
    'Give or withdraw photo and video consent',
    'Update your phone number, address, emergency contact or email address'
  ]);
  await expect(page.getByText('Sign in with the email address you used to join or buy and your date of birth.', { exact: false })).toBeVisible();
  await expect(page.getByRole('link', { name: 'secretary@forthcanoeclub.co.uk' })).toHaveAttribute('href', 'mailto:secretary@forthcanoeclub.co.uk');
});

test('My details explains its uses and sign-in requirements', async ({ page }) => {
  await page.goto('/my-details');
  await expect(page.getByRole('heading', { name: 'My details' })).toBeVisible();
  await expect(page.getByRole('listitem')).toHaveText([
    'View your current purchases',
    'Request to stop subscription payments',
    'Give or withdraw photo and video consent',
    'Update your phone number, address, emergency contact or email address'
  ]);
  await expect(page.getByText('Sign in with the email address you used to join or buy and your date of birth.', { exact: false })).toBeVisible();
  await expect(page.getByRole('link', { name: 'secretary@forthcanoeclub.co.uk' })).toHaveAttribute('href', 'mailto:secretary@forthcanoeclub.co.uk');
});

test('members can change or clear their Sex answer in My details, including JustGo records', async ({ page }) => {
  let sex = 'other';
  await page.addInitScript(() => window.sessionStorage.setItem('fcc-email-session-details', JSON.stringify({
    token: 'verified-household-contact',
    expiresAt: Date.now() + 60000
  })));
  const household = () => ({
    id: 'HH-MEMBER', contactName: 'Alex Member', email: 'alex@example.test', justgo: true,
    people: [{ memberId: 'M0001', firstName: 'Alex', lastName: 'Member', junior: false, sex, membership: 'Active member', photoConsent: null }]
  });
  await page.route('**/api/my-details', (route) => route.fulfill({ json: {
    email: 'alex@example.test', households: [household()], purchases: [], monthlyPayments: []
  } }));
  await page.route('**/api/my-details/HH-MEMBER/sex/M0001', async (route) => {
    sex = route.request().postDataJSON().sex;
    return route.fulfill({ json: { success: true, changed: true, household: household() } });
  });

  await page.goto('/my-details');
  const answer = page.getByRole('combobox', { name: 'Sex for Alex Member', exact: true });
  await expect(answer).toHaveValue('other');
  await answer.selectOption('female');
  await expect(answer).toHaveValue('female');
  await expect(page.getByRole('status')).toContainText('Sex answer saved');
  await answer.selectOption('');
  await expect(answer).toHaveValue('');
  await expect(page.getByRole('status')).toContainText('Sex answer saved');
});

test('imported members see consent and non-blocking contact prompts in My details', async ({ page }) => {
  await page.addInitScript(() => window.sessionStorage.setItem('fcc-email-session-details', JSON.stringify({
    token: 'verified-household-contact', expiresAt: Date.now() + 60000
  })));
  await page.route('**/api/my-details', (route) => route.fulfill({ json: {
    email: 'alex@example.test', purchases: [], monthlyPayments: [], households: [{
      id: 'HH-MEMBER', contactName: 'Alex Member', email: 'alex@example.test', phone: '07911123456', address: '1 Test Road', postcode: 'EH1 1AA',
      justgo: false, emergencyContact: { name: 'Bo', relationship: 'Friend', phone: '' },
      people: [{ memberId: 'M0001', firstName: 'Alex', lastName: 'Member', junior: false, sex: '', membership: 'Active member',
        photoConsent: null, needsConsents: true, needsContactReview: true, emergencyContact: { name: 'Bo', relationship: 'Friend', phone: '' } }]
    }]
  } }));
  await page.goto('/my-details');
  await expect(page.getByText('Please check and update your contact and emergency details.')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Consents for Alex Member' })).toBeVisible();
  await expect(page.getByRole('checkbox', { name: publishedWording.disclaimer.label })).not.toBeChecked();
  await expect(page.getByRole('radio', { name: 'Yes', exact: true })).not.toBeChecked();
  await expect(page.getByRole('radio', { name: 'No', exact: true })).not.toBeChecked();
  await expect(page.getByRole('button', { name: 'Save consent answers' })).toBeDisabled();
  await expect(page.getByRole('heading', { name: 'Emergency contact for Alex Member' })).toBeVisible();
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
