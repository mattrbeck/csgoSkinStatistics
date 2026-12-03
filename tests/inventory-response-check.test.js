/**
 * What analyzeInventory accepts as an inventory, and where a copy of one is kept.
 *
 * It used to decide "this was a success" by sniffing the parsed body for `.error`. That trusted
 * the server to describe every failure in one shape. Any other error body - MVC's RFC-9110
 * ProblemDetails for a missing/blank `steamid`, a JSON error page from a proxy - carries no
 * `.error`, so it slipped past the check and was treated as an inventory (and reported as "No CS2
 * items found"). The status is what decides now, so the page is right whatever shape the body has.
 *
 * The page also used to keep its own copy of each response in sessionStorage. It keeps none now:
 * the server marks a fresh inventory `Cache-Control: private, max-age=...` and the browser's HTTP
 * cache does the replaying. That is asserted from the other side, in InventoryEndpointTests; here
 * we only check that the page asks every time and stores nothing.
 *
 * This drives the real analyzeInventory (exported for tests) with an injected `elements` and a
 * fetch mock.
 */

const inventory = require('../wwwroot/inventory.js');

function fakeEl() {
  return {
    style: {},
    textContent: '',
    value: '',
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    setAttribute() {},
  };
}

function makeElements() {
  const el = {};
  for (const k of [
    'button', 'cancelButton', 'errorDisplay', 'status', 'inventoryStatus',
    'inventoryContainer', 'inventorySummary', 'loadingMessage', 'progressFill',
    'progressText', 'textbox',
  ]) {
    el[k] = fakeEl();
  }
  return el;
}

// Answers /api/profile as a non-success (so the profile handler no-ops and needs no DOM) and
// /api/inventory with the given status/body.
function mockFetch(status, body) {
  global.fetch = jest.fn((url) => {
    if (url.includes('/api/profile')) {
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ success: 0 }) });
    }
    if (url.includes('/api/inventory')) {
      return Promise.resolve({ ok: status >= 200 && status < 300, status, json: () => Promise.resolve(body) });
    }
    return Promise.resolve({ ok: false, status: 404, json: () => Promise.resolve(null) });
  });
}

const cachedKeys = () =>
  Object.keys(sessionStorage).filter(k => k.startsWith('inv:'));

describe('what counts as an inventory response', () => {
  let elements;

  beforeEach(() => {
    sessionStorage.clear();
    elements = makeElements();
    inventory.__setElements(elements);
  });

  test('a ProblemDetails 400 is reported as a failed request', async () => {
    // Exactly what MVC returns for a missing/blank `steamid`: no `error` field anywhere.
    mockFetch(400, {
      type: 'https://tools.ietf.org/html/rfc9110#section-15.5.1',
      title: 'One or more validation errors occurred.',
      status: 400,
      errors: { steamid: ['The steamid field is required.'] },
      traceId: '00-abc-def-00',
    });

    await inventory.analyzeInventory('someone');

    expect(cachedKeys()).toEqual([]);
    // And the user is told the request failed, not "No CS2 items found in inventory".
    expect(elements.errorDisplay.textContent).toBe('Request failed (400)');
  });

  test("the API's own { error } body is surfaced", async () => {
    mockFetch(400, { error: 'Inventory is private or user does not exist' });

    await inventory.analyzeInventory('someone-else');

    expect(cachedKeys()).toEqual([]);
    expect(elements.errorDisplay.textContent).toBe('Inventory is private or user does not exist');
  });

  test('a 200 that is not an inventory payload is rejected', async () => {
    // e.g. an interstitial or login page that happens to parse as JSON.
    mockFetch(200, { some: 'other json' });

    await inventory.analyzeInventory('third');

    expect(cachedKeys()).toEqual([]);
    expect(elements.errorDisplay.textContent).toBe('Invalid response from server');
  });

  test('the page keeps no copy of its own: every lookup asks, and the HTTP cache decides', async () => {
    // An empty-but-valid inventory: a genuine success that stops short of the render path.
    mockFetch(200, { success: 1, total: 0, steamid: '76561198000000001', csgo_items: [] });

    await inventory.analyzeInventory('fourth');
    await inventory.analyzeInventory('fourth');

    const asked = global.fetch.mock.calls.filter(([url]) => url.includes('/api/inventory'));
    expect(asked).toHaveLength(2);
    // Same URL both times, which is what lets the browser answer the second from its cache.
    expect(asked[0][0]).toBe(asked[1][0]);
    expect(cachedKeys()).toEqual([]);
  });
});
