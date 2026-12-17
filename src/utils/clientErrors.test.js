import test from 'node:test';
import assert from 'node:assert/strict';
import { clientErrorKind, createClientErrorReporter, installClientErrorListeners } from './clientErrors.js';

test('browser reports contain only fixed categories and route IDs, never URL parameters or error data', async () => {
  const reports = [];
  const report = createClientErrorReporter({ send: async (body) => reports.push(body),
    location: () => 'https://club.test/order/private-token?email=personal@example.com#secret' });
  await report('page-render');
  assert.deepEqual(reports, [{ kind: 'page-render', page: 'order-lookup' }]);
  assert.equal(clientErrorKind({ code: 'auth/network-request-failed', message: 'personal@example.com' }), 'auth-network');
  assert.equal(clientErrorKind(new Error('Failed to fetch dynamically imported module: /private')), 'asset-load');
  assert.equal(clientErrorKind(new Error('personal@example.com'), 'page-render'), 'page-render');
  await assert.rejects(report('personal@example.com'), /Unknown/);
});

test('browser reports deduplicate for a minute and cap each page session at ten', async () => {
  const reports = [];
  let time = 1000;
  const report = createClientErrorReporter({ send: async (body) => reports.push(body), now: () => time, location: () => 'https://club.test/' });
  await report('javascript');
  await report('javascript');
  assert.equal(reports.length, 1);
  for (let i = 0; i < 20; i++) { time += 60000; await report('javascript'); }
  assert.equal(reports.length, 10);
});

test('failed reporting logs a fixed warning without recursion or personal error messages', async () => {
  const warnings = [];
  const report = createClientErrorReporter({ send: async () => { throw new Error('personal@example.com'); },
    location: () => 'https://club.test/', logger: { warn: (message) => warnings.push(message) } });
  await report('api-network');
  assert.deepEqual(warnings, ['Browser error report could not be delivered.']);
});

test('global listeners capture script and promise errors, skip images and blocked third-party scripts, and can be removed', () => {
  const listeners = new Map();
  const target = { location: { origin: 'https://club.test' }, addEventListener: (name, callback) => listeners.set(name, callback),
    removeEventListener: (name, callback) => { assert.equal(listeners.get(name), callback); listeners.delete(name); } };
  const reports = [];
  const cleanup = installClientErrorListeners(target, (kind) => reports.push(kind));
  listeners.get('error')({ target, error: new Error('private message') });
  listeners.get('error')({ target: { tagName: 'SCRIPT', src: 'https://club.test/assets/page.js' } });
  listeners.get('error')({ target: { tagName: 'SCRIPT', src: 'https://www.googletagmanager.com/gtag/js?id=G-TEST' } });
  listeners.get('error')({ target: { tagName: 'IMG' } });
  listeners.get('unhandledrejection')({ reason: { code: 'auth/network-request-failed' } });
  assert.deepEqual(reports, ['javascript', 'asset-load', 'auth-network']);
  cleanup();
  assert.equal(listeners.size, 0);
});

test('reports are dropped when the page is left during the delay or a network fault happens offline or in the background', async () => {
  const reports = [];
  const state = { leaves: 0, offline: false, hidden: false };
  let release;
  const report = createClientErrorReporter({ send: async (body) => reports.push(body.kind), location: () => 'https://club.test/',
    delayMs: 3000, wait: () => new Promise((resolve) => { release = resolve; }),
    pageState: { leaves: () => state.leaves, offline: () => state.offline, hidden: () => state.hidden } });
  const leaving = report('api-network');
  state.leaves += 1;
  release();
  await leaving;
  state.offline = true;
  await report('auth-network');
  state.offline = false; state.hidden = true;
  await report('asset-load');
  const inBackground = report('javascript');
  release();
  await inBackground;
  state.hidden = false;
  const delivered = report('api-network');
  release();
  await delivered;
  assert.deepEqual(reports, ['javascript', 'api-network']);
});

test('listeners skip third-party script errors and bare rejections, and let a stale-deploy reload replace the report', () => {
  const listeners = new Map();
  const target = { location: { origin: 'https://club.test' }, addEventListener: (name, callback) => listeners.set(name, callback) };
  const reports = [];
  const recovered = [];
  installClientErrorListeners(target, (kind) => reports.push(kind),
    { recover: (error) => /dynamically imported module/.test(error?.message) && recovered.push(error) > 0 });
  listeners.get('error')({ target, message: 'Script error.', error: null });
  listeners.get('error')({ target, filename: 'chrome-extension://abc/content.js', error: new Error('extension') });
  listeners.get('error')({ target, filename: 'https://club.test/assets/index.js', error: new Error('ours') });
  listeners.get('unhandledrejection')({ reason: 'Timeout' });
  listeners.get('unhandledrejection')({ reason: null });
  listeners.get('unhandledrejection')({ reason: new TypeError('Failed to fetch dynamically imported module: /assets/a.js') });
  listeners.get('unhandledrejection')({ reason: new Error('ours') });
  assert.deepEqual(reports, ['javascript', 'promise']);
  assert.equal(recovered.length, 1);
});
