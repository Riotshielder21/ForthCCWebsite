import { PUBLIC_ROUTES, PRIVATE_ROUTES, resolveRoute } from './routes.js';
import { isStaleBuildError } from './staleBuild.js';

export const CLIENT_ERROR_KINDS = ['javascript', 'promise', 'page-render', 'asset-load', 'auth-network', 'api-network', 'api-server'];
export const CLIENT_ERROR_PAGES = [...Object.keys(PUBLIC_ROUTES), ...Object.keys(PRIVATE_ROUTES), 'order-lookup', 'not-found'];

export function clientErrorKind(error, fallback = 'javascript') {
  if (error?.code === 'auth/network-request-failed' || error?.cause?.code === 'auth/network-request-failed') return 'auth-network';
  if (isStaleBuildError(error)) return 'asset-load';
  return fallback;
}

// Connectivity faults on the visitor's side; real API outages are caught by the uptime checks instead.
const NETWORK_KINDS = new Set(['asset-load', 'auth-network', 'api-network']);
const PAGE_ALWAYS_OPEN = { leaves: () => 0, offline: () => false, hidden: () => false };

/**
 * Reports wait briefly so a failure caused by leaving or reloading the page (including the reload that fetches a new
 * deploy) is dropped. Network failures are also dropped while the browser is offline or the tab is in the background.
 */
export function createClientErrorReporter({ send, location = () => globalThis.location.href, now = Date.now, logger = console,
  pageState = PAGE_ALWAYS_OPEN, delayMs = 0, wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)) }) {
  const sent = new Map();
  let count = 0;
  return async (kind) => {
    if (!CLIENT_ERROR_KINDS.includes(kind)) throw new Error('Unknown browser error category.');
    const leaves = pageState.leaves();
    const ignorable = () => pageState.leaves() !== leaves || (NETWORK_KINDS.has(kind) && (pageState.offline() || pageState.hidden()));
    if (ignorable()) return;
    const page = resolveRoute(location()).page;
    const key = `${kind}:${page}`;
    const time = now();
    if (count >= 10 || (sent.has(key) && time - sent.get(key) < 60000)) return;
    const previous = sent.get(key);
    sent.set(key, time);
    count += 1;
    if (delayMs) await wait(delayMs);
    if (ignorable()) {
      if (previous === undefined) sent.delete(key); else sent.set(key, previous);
      count -= 1;
      return;
    }
    try {
      await send({ kind, page });
    } catch {
      logger.warn('Browser error report could not be delivered.');
    }
  };
}

// Privacy tools routinely block Google Analytics and reCAPTCHA scripts; only the site's own files show a broken release.
const siteFile = (element, origin) => {
  try {
    return new URL(element.src || element.href, origin).origin === origin;
  } catch {
    return true;
  }
};

// Extensions and other sites' scripts surface as opaque "Script error." events or files from another origin.
const thirdPartyError = (event, origin) => (!event.error && /^Script error\.?$/i.test(event.message || ''))
  || (event.filename ? !siteFile({ src: event.filename }, origin) : false);

/** `recover` may reload the page for an error from an old deploy; a successful reload replaces the report. */
export function installClientErrorListeners(target, report, { recover = () => false } = {}) {
  const onError = (event) => {
    const resource = event.target && event.target !== target;
    if (resource && (!['SCRIPT', 'LINK'].includes(event.target.tagName) || !siteFile(event.target, target.location?.origin))) return;
    if (!resource && thirdPartyError(event, target.location?.origin)) return;
    if (!resource && recover(event.error)) return;
    void report(resource ? 'asset-load' : clientErrorKind(event.error));
  };
  const onRejection = (event) => {
    // Our code and Firebase reject with error objects; bare values such as reCAPTCHA's "Timeout" come from third parties.
    if (event.reason === null || typeof event.reason !== 'object') return;
    if (recover(event.reason)) return;
    void report(clientErrorKind(event.reason, 'promise'));
  };
  target.addEventListener('error', onError, true);
  target.addEventListener('unhandledrejection', onRejection);
  return () => {
    target.removeEventListener('error', onError, true);
    target.removeEventListener('unhandledrejection', onRejection);
  };
}
