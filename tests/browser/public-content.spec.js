import { test, expect } from '@playwright/test';
import { PRODUCTS } from '../../src/constants/products.js';
import { DEFAULT_CONSENT_WORDING } from '../../src/utils/consentWordingStore.js';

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

test('follows changes to the system colour scheme, including forms and the basket', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto('/my-details');
  const shell = page.locator('.SiteShell');
  const input = page.locator('.FormInput').first();
  await expect(input).toBeVisible();
  const lightBackground = await shell.evaluate((element) => getComputedStyle(element).backgroundColor);
  await expect(input).toHaveCSS('background-color', 'rgb(255, 255, 255)');

  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(shell).toHaveCSS('background-color', 'rgb(12, 25, 38)');
  await expect(input).toHaveCSS('background-color', 'rgb(27, 43, 60)');
  await expect(input).toHaveCSS('color', 'rgb(226, 237, 248)');
  await expect(page.locator('html')).toHaveCSS('color-scheme', 'dark');
  await page.getByRole('button', { name: /basket/i }).first().click();
  await expect(page.locator('.CartPanel')).toHaveCSS('background-color', 'rgb(27, 43, 60)');
  await expect(page.locator('.CartTitle')).toHaveCSS('color', 'rgb(226, 237, 248)');

  await page.emulateMedia({ colorScheme: 'light' });
  await expect(shell).toHaveCSS('background-color', lightBackground);
  await expect(page.locator('.CartPanel')).toHaveCSS('background-color', 'rgb(255, 255, 255)');
});

test('dark mode keeps shop and page content readable', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.goto('/membership');
  const card = page.locator('.shop_product_tile').first();
  await expect(card).toBeVisible();
  const contrast = await card.evaluate((element) => {
    const luminance = (color) => {
      const channels = color.match(/[\d.]+/g).slice(0, 3).map((value) => {
        const channel = Number(value) / 255;
        return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
      });
      return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
    };
    const background = luminance(getComputedStyle(element).backgroundColor);
    return ['.product_heading_bold', '.shop_product_description'].map((selector) => {
      const foreground = luminance(getComputedStyle(element.querySelector(selector)).color);
      return (Math.max(foreground, background) + 0.05) / (Math.min(foreground, background) + 0.05);
    });
  });
  expect(contrast[0]).toBeGreaterThanOrEqual(4.5);
  expect(contrast[1]).toBeGreaterThanOrEqual(4.5);
  await page.goto('/everything-else');
  await expect(page.getByRole('heading', { name: 'Everything Else', exact: true })).toHaveCSS('color', 'rgb(226, 237, 248)');
  await expect(page.locator('.EverythingElseFaqItem').first()).toHaveCSS('background-color', 'rgb(27, 43, 60)');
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
    .toHaveAttribute('href', 'https://canoeingresults.com/wp-content/uploads/2024/07/197407-Kayak-Magazine-Jul-74.pdf');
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
