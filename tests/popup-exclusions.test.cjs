const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

async function popupFixture(initialRules, navigationStatus, tabStatus = { active: true }) {
  const elements = new Map();
  const data = {
    globalEnabled: true,
    websiteMappings: { 'test.example': { 13: 'scroll_down' } },
    siteExclusions: initialRules,
  };
  let storageChanged;
  let opened = 0;
  const document = {
    getElementById(id) {
      if (id === 'shortcuts-grid') return null;
      if (!elements.has(id)) {
        elements.set(id, {
          style: {}, classList: { add() {}, remove() {} },
          listeners: {},
          addEventListener(name, listener) { this.listeners[name] = listener; },
          setAttribute() {},
        });
      }
      return elements.get(id);
    },
  };
  const chrome = {
    tabs: {
      query: async () => [{ id: 1, url: 'https://test.example/watch' }],
      sendMessage: async () => tabStatus,
      create: async () => { opened += 1; },
    },
    permissions: { contains: async () => true },
    storage: {
      local: {
        get: async keys => Object.fromEntries(keys.filter(key => key in data).map(key => [key, data[key]])),
      },
      onChanged: { addListener(listener) { storageChanged = listener; } },
    },
    runtime: {
      getURL: file => 'moz-extension://fixture/' + file,
      sendMessage(message, callback) {
        if (message.type === 'GET_AUTOPLAY_STATUS') return callback(null);
        return navigationStatus();
      },
    },
  };
  const context = vm.createContext({ chrome, document, window: { addEventListener() {}, close() {} }, URL, URLSearchParams, console, setInterval: () => 1 });
  for (const file of ['shared/site-exclusions.js', 'popup/popup.js']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'), context, { filename: file });
  }
  const flush = () => new Promise(resolve => setImmediate(resolve));
  await flush();
  return {
    elements,
    opened: () => opened,
    async change(rules) {
      const oldValue = data.siteExclusions;
      data.siteExclusions = rules;
      storageChanged({ siteExclusions: { oldValue, newValue: rules } }, 'local');
      await flush();
    },
  };
}

const rule = '*://test.example/*';
test('popup identifies Gamepad Passthrough and still honors site exclusions', async () => {
  const { elements, change } = await popupFixture([], async () => ({
    success: true, enabled: true, requestedEnabled: true, hasBroad: true
  }), { active: true, gamepadPassthrough: true, profileCount: 2 });
  assert.equal(elements.get('mapping-status-badge').textContent, 'Gamepad Passthrough');
  assert.match(elements.get('navigation-status').textContent, /Only Profile Shortcuts/);
  await change([rule]);
  assertExcluded(elements);
});

function assertExcluded(elements) {
  assert.equal(elements.get('mapping-status-badge').textContent, 'Excluded in settings');
  assert.equal(elements.get('site-toggle').checked, false);
  assert.equal(elements.get('site-toggle').disabled, true);
  assert.equal(elements.get('customize-site-btn').disabled, true);
}

test('an excluded tab is shown as excluded before the navigation broker responds', async () => {
  const { elements, opened } = await popupFixture([rule], () => new Promise(() => {}));
  assertExcluded(elements);
  // The click handler must also honor the rule when called directly.
  await elements.get('customize-site-btn').listeners.click();
  assert.equal(opened(), 0);
});

test('popup reflects new and removed exclusions even if the navigation broker fails', async () => {
  const { elements, change } = await popupFixture([], () => Promise.reject(new Error('broker unavailable')));
  assert.equal(elements.get('site-toggle').disabled, false);
  await change([rule]);
  assertExcluded(elements);
  assert.match(elements.get('navigation-status').textContent, /^Excluded/);
  await change([]);
  assert.equal(elements.get('site-toggle').checked, true);
  assert.equal(elements.get('site-toggle').disabled, false);
  assert.equal(elements.get('customize-site-btn').disabled, false);
  assert.equal(elements.get('mapping-status-badge').textContent, '1 mapped controls');
});

test('a late navigation response cannot overwrite a newly added exclusion', async () => {
  let completeNavigationStatus;
  const { elements, change } = await popupFixture([], () => new Promise(resolve => {
    completeNavigationStatus = resolve;
  }));
  await change([rule]);
  completeNavigationStatus({ success: true, enabled: true, requestedEnabled: true, hasBroad: true });
  await new Promise(resolve => setImmediate(resolve));
  assertExcluded(elements);
  assert.match(elements.get('navigation-status').textContent, /^Excluded/);
});
