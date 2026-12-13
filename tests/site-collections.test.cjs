const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

function load() {
  const context = vm.createContext({
    URLSearchParams, structuredClone, location: { search: '' },
    setTimeout() {}, clearTimeout() {}, requestAnimationFrame() {},
    innerWidth: 1280, innerHeight: 720, getComputedStyle: () => ({ visibility: 'visible' })
  });
  context.window = context;
  for (const file of [
    'shared/navigation-mode.js', 'shared/site-collections.js',
    'options/modules/constants.js', 'options/modules/state-store.js',
    'content/modules/constants.js', 'content/modules/utils.js', 'content/modules/settings-store.js',
    'content/modules/site-policy.js', 'content/modules/navigation-controller.js'
  ]) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'), context, { filename: file });
  }
  return context;
}

test('the new presets have collection and search selectors without enabling site access', () => {
  const { RemapadSiteCollections: collections, RemapadOptions, RemapadCS } = load();
  const presets = collections.resolve();
  const { WEBSITE_MAPPINGS_DEFAULT } = RemapadCS.Constants;
  for (const site of ['retrogames.cc', 'google.com', 'youtube.com', 'twitch.tv', 'bing.com',
    'duckduckgo.com', 'itch.io', 'store.steampowered.com']) {
    assert.ok(RemapadOptions.Constants.FRIENDLY_NAMES[site]);
    assert.ok(presets[site].containerSelector && presets[site].itemSelector);
    assert.equal(presets[site].groupByRow, true);
    assert.ok(presets[site].searchInputSelector);
    assert.equal(WEBSITE_MAPPINGS_DEFAULT[site], undefined);
  }
  presets['youtube.com'].itemSelector = '.edited';
  assert.notEqual(collections.resolve()['youtube.com'].itemSelector, '.edited');
});

test('Settings and content agree on upgraded sites, custom selectors, deletion and storage reset', async () => {
  const { RemapadOptions: options, RemapadCS: content } = load();
  const data = { siteCollections: {
    'primevideo.com': { itemSelector: '.mine' },
    'google.com': { containerSelector: '.custom', itemSelector: 'a', searchInputSelector: '#mine' },
    'example.org': { searchInputSelector: '#q' }
  } };
  let writes = 0;
  const api = {
    storage: { local: {
      get: async () => structuredClone(data),
      set: async patch => { writes++; Object.assign(data, structuredClone(patch)); }
    } },
    runtime: { sendMessage: async () => ({ active: false }) }
  };
  const editor = options.StateStore.create({ api, constants: options.Constants });
  const page = content.SettingsStore.create({ api, constants: content.Constants, hostname: 'google.com' });
  async function reload() {
    assert.equal((await editor.load()).ok, true);
    assert.equal((await page.load()).isMapped, false);
    assert.deepEqual(page.getSettings().siteCollections, editor.getSettings().siteCollections);
    return editor.getSettings().siteCollections;
  }
  const sites = await reload();
  assert.equal(sites['netflix.com'], undefined);
  assert.equal(sites['primevideo.com'].itemSelector, '.mine');
  assert.ok(sites['primevideo.com'].containerSelector);
  assert.equal(sites['example.org'].searchInputSelector, '#q');
  assert.ok(sites['retrogames.cc']);
  assert.equal(sites['google.com'].containerSelector, '.custom');
  assert.ok(!sites['google.com'].groupByRow);
  const site = content.SitePolicy.create({ hostname: 'google.com', constants: content.Constants });
  assert.equal(site.getSearchConfig(page.getSettings()).inputSelector, '#mine');
  await editor.save();
  assert.equal(writes, 0);
  delete sites['youtube.com'];
  sites['retrogames.cc'].groupByRow = false;
  assert.equal((await editor.save()).ok, true);
  assert.equal(writes, 1);
  assert.equal(data.websiteMappings, undefined);
  const saved = await reload();
  assert.equal(saved['youtube.com'], undefined);
  assert.equal(saved['retrogames.cc'].groupByRow, false);
  delete data.siteCollections;
  const reset = await reload();
  assert.ok(reset['youtube.com'] && reset['netflix.com']);
  assert.equal(reset['example.org'], undefined);
});

function navigation() {
  const context = load();
  const { Constants, Utils, NavigationController, SitePolicy } = context.RemapadCS;
  const settings = { siteCollections: context.RemapadSiteCollections.resolve(), navSettings: Constants.DEFAULT_NAV_SETTINGS };
  const config = settings.siteCollections['retrogames.cc'];
  const sitePolicy = SitePolicy.create({ hostname: 'retrogames.cc', constants: Constants });
  const focus = [];
  const containers = [];
  function element(left = 0, top = 0, children = []) {
    return {
      left, top, children, classList: { add() {}, remove() {}, contains: () => false },
      getBoundingClientRect() {
        return { left: this.left, top: this.top, bottom: this.top + 30, width: 60, height: 30 };
      },
      getClientRects() { return this.hidden ? [] : [this.getBoundingClientRect()]; },
      getAttribute() {}, closest() {}, append() {}, appendChild() {}, remove() {}, scrollIntoView() {},
      setAttribute() {}, matches: () => true, querySelector: () => element(),
      querySelectorAll: () => children
    };
  }
  context.RemapadDOM = { replaceStaticChildren() {} };
  context.document = {
    body: element(), createElement: () => element(), createTextNode: text => text,
    querySelectorAll(selector) {
      if (selector === '[') throw new Error('Invalid selector');
      return selector === config.containerSelector ? containers : [];
    }
  };
  const controller = NavigationController.create({
    utils: Utils, sitePolicy,
    modalFocusManager: { getOpenModals: () => [] },
    domSimulator: { getFocusableElements: () => [fallback] },
    callbacks: {
      getSettings: () => settings, injectOverlayStyles() {}, getControllerFocusedElement: () => null,
      focusElement: item => focus.push(item), moveFocus: delta => focus.push(delta)
    }
  });
  const fallback = element(100, 100);
  return { controller, config, containers, element, focus, fallback, grid: settings.navSettings.collectionGrid };
}

test('visual rows skip hidden items, empty shelves and duplicates, and retain a column across short rows', () => {
  const { controller, containers, element, focus, grid } = navigation();
  const a = element(0, 50), b = element(100, 52), c = element(0, 100);
  const d = element(0, 150), e = element(100, 150), hidden = element(200, 150);
  hidden.hidden = true;
  const cards = [a, b, c, d, e, hidden];
  containers.push(element(), element(0, 0, cards), element(0, 0, [e]));
  assert.deepEqual(Array.from(controller.getCollectionRows(), row => row.items.length), [2, 1, 2]);
  for (const direction of ['right', 'right', 'down', 'down']) controller.executeSpatialNav(direction);
  assert.deepEqual(focus, [a, b, c, e]);
  grid.wrapItems = true;
  controller.executeCollectionNav('nav_next_item');
  assert.equal(focus.at(-1), d);
  cards.unshift(element(0, 0));
  controller.executeCollectionNav('nav_prev_collection');
  assert.equal(focus.at(-1), c);
  assert.equal(controller.activeCollectionIndex(), 2);
  controller.resetCollectionNavState();
  assert.equal(controller.activeItemIndex(), -1);
});

test('shelves keep their explicit row selection and support consecutive directional moves', () => {
  const { controller, config, containers, element, focus } = navigation();
  config.groupByRow = false;
  const a = element(), b = element(100), c = element(200);
  containers.push(element(0, 300, [a, b, c]));
  controller.executeCollectionNav('nav_next_collection');
  assert.equal(controller.activeItemIndex(), -1);
  controller.executeCollectionNav('nav_next_item');
  controller.executeSpatialNav('right');
  controller.executeSpatialNav('right');
  assert.deepEqual(focus, [a, b, c]);
});

test('Auto falls back on empty, incomplete or invalid collections and recovers after cards load', () => {
  const { controller, config, containers, element, focus, fallback } = navigation();
  controller.executeSpatialNav('down');
  assert.equal(focus.at(-1), fallback);
  config.containerSelector = '';
  controller.executeCollectionNav('nav_prev_item');
  assert.equal(focus.at(-1), -1);
  config.containerSelector = '[';
  controller.executeSpatialNav('right');
  assert.equal(focus.at(-1), fallback);
  config.containerSelector = '.results';
  const result = element();
  containers.push(element(0, 0, [result]));
  controller.executeSpatialNav('down');
  assert.equal(focus.at(-1), result);
});
