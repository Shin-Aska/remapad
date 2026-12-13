const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

function load(files, globals = {}) {
  const context = vm.createContext({ structuredClone, btoa, ...globals });
  context.window = context;
  for (const file of ['content/modules/utils.js', 'shared/site-collections.js', ...files]) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'), context, { filename: file });
  }
  return context;
}

function controls() {
  return {
    muteActivationToggle: new EventTarget(),
    notificationSoundSelect: new EventTarget(),
    notificationVolumeSlider: new EventTarget(),
    notificationVolumeVal: {},
    testSoundBtn: new EventTarget()
  };
}

const flush = () => new Promise(resolve => setImmediate(resolve));

test('quick on/off saves both edits and other Settings tabs follow the stored choices', async () => {
  const context = load(['options/modules/notification-settings.js'], { RemapadOptions: {} });
  const data = { muteActivation: true, notificationSound: 'coin', notificationVolume: 31 };
  const writes = [];
  const listeners = [];
  const api = { storage: {
    onChanged: { addListener: listener => listeners.push(listener) },
    local: {
      get: async () => ({ ...data }),
      async set(patch) {
        writes.push({ ...patch });
        await flush();
        Object.assign(data, patch);
        const changes = Object.fromEntries(Object.entries(patch).map(([key, newValue]) => [key, { newValue }]));
        for (const listener of listeners) listener(changes, 'local');
      }
    }
  } };
  const first = controls();
  const second = controls();
  for (const dom of [first, second]) {
    await context.RemapadOptions.NotificationSettings.bind({ api, dom, showToast: assert.fail });
  }
  first.muteActivationToggle.checked = true;
  first.muteActivationToggle.dispatchEvent(new Event('change'));
  first.muteActivationToggle.checked = false;
  first.muteActivationToggle.dispatchEvent(new Event('change'));
  await flush();
  assert.deepEqual(writes, [{ muteActivation: false }, { muteActivation: true }]);
  assert.equal(data.muteActivation, true);
  assert.equal(second.muteActivationToggle.checked, false);
  assert.equal(second.notificationSoundSelect.value, '__muted__');
  assert.equal(data.notificationSound, 'coin');

  await api.storage.local.set({ muteActivation: false, notificationSound: 'pop', notificationVolume: 0 });
  await flush();
  for (const dom of [first, second]) {
    assert.equal(dom.muteActivationToggle.checked, true);
    assert.equal(dom.notificationSoundSelect.value, 'pop');
    assert.equal(dom.notificationVolumeVal.textContent, '0%');
  }

  first.notificationSoundSelect.value = '__muted__';
  first.notificationSoundSelect.dispatchEvent(new Event('change'));
  await flush();
  assert.deepEqual(writes.at(-1), { muteActivation: true });
  assert.equal(second.notificationSoundSelect.value, '__muted__');
  assert.equal(second.muteActivationToggle.checked, false);
  assert.equal(second.testSoundBtn.disabled, true);
  second.muteActivationToggle.checked = true;
  second.muteActivationToggle.dispatchEvent(new Event('change'));
  await flush();
  assert.equal(first.notificationSoundSelect.value, 'pop');
  assert.equal(first.notificationVolumeVal.textContent, '0%');
});

test('muted edits stay quiet, explicit Preview works, and rejected writes restore the saved value', async () => {
  const context = load(['options/modules/notification-settings.js'], { RemapadOptions: {} });
  const previews = [];
  const messages = [];
  context.RemapadCS.Utils.playNotificationSound = async (preset, options) => previews.push([preset, options.volume]);
  const data = {};
  const api = { storage: {
    onChanged: { addListener() {} },
    local: {
      get: async () => data,
      async set(patch) {
        if ('muteActivation' in patch) throw new Error('Storage unavailable');
        Object.assign(data, patch);
      }
    }
  } };
  const dom = controls();
  await context.RemapadOptions.NotificationSettings.bind({ api, dom, showToast: message => messages.push(message) });
  assert.equal(dom.muteActivationToggle.checked, false);
  assert.equal(dom.notificationSoundSelect.value, '__muted__');
  assert.equal(dom.testSoundBtn.disabled, true);
  dom.testSoundBtn.dispatchEvent(new Event('click'));
  assert.deepEqual(previews, []);
  dom.notificationSoundSelect.value = 'chime';
  dom.notificationSoundSelect.dispatchEvent(new Event('change'));
  assert.equal(dom.testSoundBtn.disabled, false);
  dom.notificationVolumeSlider.value = '27';
  dom.notificationVolumeSlider.dispatchEvent(new Event('change'));
  assert.deepEqual(data, { notificationSound: 'chime', notificationVolume: 27 });
  assert.deepEqual(previews, []);
  dom.testSoundBtn.dispatchEvent(new Event('click'));
  assert.deepEqual(previews, [['chime', 0.27]]);
  dom.muteActivationToggle.checked = true;
  dom.muteActivationToggle.dispatchEvent(new Event('change'));
  await flush();
  assert.equal(dom.muteActivationToggle.checked, false);
  assert.match(messages[0], /Storage unavailable/);
});

test('fresh and cleared content settings are muted, preserving stored opt-in and zero volume', async () => {
  const context = load(['shared/navigation-mode.js', 'content/modules/settings-store.js']);
  let data = {};
  const store = context.RemapadCS.SettingsStore.create({
    constants: { DEFAULT_NAV_SETTINGS: {} },
    hostname: 'test.example',
    api: {
      storage: { local: { get: async () => data } },
      runtime: { sendMessage: async () => ({ active: true }) }
    }
  });
  await store.load();
  const settings = store.getSettings();
  assert.equal(settings.muteActivation, true);
  data = { muteActivation: false, notificationSound: 'protocol', notificationVolume: 0 };
  await store.load();
  assert.equal(settings.muteActivation, false);
  assert.equal(settings.notificationSound, 'protocol');
  assert.equal(settings.notificationVolume, 0);
  data = {};
  await store.load();
  assert.equal(settings.muteActivation, true);
  assert.equal(settings.notificationSound, 'access_point');
  assert.equal(settings.notificationVolume, 50);
});

function probe(settings, getSources) {
  const media = [];
  const document = {
    createElement(type) {
      return {
        type, setAttribute() {}, addEventListener() {}, appendChild() {},
        async play() { media.push(this); }
      };
    }
  };
  const context = load(['content/modules/autoplay-service.js'], { document, navigator: {}, setTimeout() {} });
  const service = context.RemapadCS.AutoplayService.create({
    utils: { ...context.RemapadCS.Utils, getNotificationAudioSources: getSources },
    getSettings: () => settings
  });
  return { service, media };
}

test('default, muted and zero-volume probes only play silent PCM once per document', async () => {
  for (const settings of [{}, { muteActivation: true }, { muteActivation: false, notificationVolume: 0 }]) {
    const { service, media } = probe(settings, assert.fail);
    await Promise.all([service.checkAutoplayPolicy(), service.checkAutoplayPolicy()]);
    assert.deepEqual(media.map(el => el.type), ['audio', 'video']);
    for (const el of media) {
      assert.equal(el.muted, true);
      assert.equal(el.volume, 0);
      const pcm = Buffer.from(el.src.split(',')[1], 'base64').subarray(44);
      assert.ok(pcm.length > 0 && pcm.every(byte => byte === 0));
    }
  }
});

test('a mute during source loading or playback silences an opted-in chime', async () => {
  for (const duringLoad of [true, false]) {
    const settings = { muteActivation: false, notificationVolume: 23, notificationSound: 'protocol' };
    const { service, media } = probe(settings, async preset => {
      assert.equal(preset, 'protocol');
      return ['sound.ogg'];
    });
    const loading = service.checkAutoplayPolicy();
    if (duringLoad) service.silenceActivation();
    await loading;
    const audio = media[0];
    if (!duringLoad) {
      assert.equal(audio.muted, false);
      assert.equal(audio.volume, 0.23);
      service.silenceActivation();
    }
    assert.equal(audio.muted, true);
    assert.equal(audio.volume, 0);
  }
});

test('a pending mapped-site click cannot trigger playback after switching to Navigation Mode', async () => {
  const settings = { navigationMode: false };
  const { service } = probe(settings, assert.fail);
  const pending = service.checkAutoplayAndWarn(assert.fail, assert.fail);
  settings.navigationMode = true;
  await pending;
  assert.equal(service.isWarningShown(), false);
});

function tutorialFixture(iconStyle = 'xbox') {
  const elements = new Map();
  const windowCapture = new Map();
  function element() {
    return {
      style: {}, dataset: {}, classList: { contains: () => true, add() {} },
      contains: child => [...elements.values()].includes(child),
      setAttribute() {}, append() {}, appendChild() {}, before() {}, replaceChildren() {}, remove() {},
      addEventListener() {}, removeEventListener() {}, scrollIntoView() {}, focus() {},
      getBoundingClientRect: () => ({ top: 1, left: 1, width: 10, height: 10 }),
      querySelector(selector) {
        if (!elements.has(selector)) elements.set(selector, element());
        return elements.get(selector);
      }
    };
  }
  const document = { ...element(), createElement: element, createTextNode: element, getElementById: () => null, body: element() };
  const context = load(['shared/navigation-mode.js', 'content/modules/tutorial-controller.js', 'options/modules/options-tutorial.js'], {
    document, Event, setTimeout, clearTimeout, requestAnimationFrame: fn => fn(),
    addEventListener(type, handler, capture) {
      if (capture) windowCapture.set(type, handler);
    },
    removeEventListener(type, handler, capture) {
      if (capture && windowCapture.get(type) === handler) windowCapture.delete(type);
    },
    RemapadDOM: { replaceStaticChildren() {} }
  });
  const data = {};
  const writes = [];
  const listeners = [];
  const api = { storage: {
    local: {
      get: async () => ({ ...data }),
      set: async patch => writes.push({ ...patch })
    },
    onChanged: { addListener: listener => listeners.push(listener) }
  } };
  const settings = context.RemapadCS.Utils.notificationSettings();
  const previews = [];
  context.RemapadCS.Utils.playNotificationSound = async (preset, options) => previews.push([preset, options.volume]);
  const site = context.RemapadCS.TutorialController.create({
    api, constants: { GLYPHS: context.RemapadNavigationMode.CONTROLLER_GLYPHS }, utils: context.RemapadCS.Utils,
    overlayStyles: { inject() {} },
    callbacks: {
      getIconStyle: () => iconStyle, getActiveProfile: () => ({}),
      getSettings: () => settings, isSiteActive: () => true
    }
  });
  const options = context.RemapadOptions.OptionsTutorial.create({ api, showToast: assert.fail });
  options.bindResetControls({});
  function change(patch) {
    Object.assign(data, patch);
    const changes = Object.fromEntries(Object.entries(patch).map(([key, newValue]) => [key, { newValue }]));
    site.onStorageChanged(changes);
    for (const listener of listeners) listener(changes, 'local');
  }
  function control(tagName, attribute) {
    const selector = '[' + attribute + ']';
    return Object.assign(document.querySelector(selector), {
      tagName: tagName.toUpperCase(),
      dispatchEvent(event) { dispatch(event.type, this); },
      closest(tags) { return tags.split(/,\s*/).includes(tagName) ? this : null; },
      matches: query => query === selector,
      hasAttribute: name => name === attribute
    });
  }
  // Simulate a page cancelling the event at the document unless the tutorial
  // gets it at the window first. Native controls need their default actions.
  function dispatch(type, target) {
    let stopped = false;
    windowCapture.get(type)?.({
      type, target,
      preventDefault() { assert.fail('Native control behavior was cancelled'); },
      stopImmediatePropagation() { stopped = true; }
    });
    return stopped;
  }
  return { site, options, change, data, writes, previews, document, windowCapture, control, dispatch };
}

test('Next advances before document capture can swallow the click and leaves page buttons alone', async () => {
  const { site, document, windowCapture, control, dispatch } = tutorialFixture();
  await site.showIfNeeded();
  const step = document.querySelector('.remapad-tutorial-eyebrow');
  const next = control('button', 'data-remapad-tutorial-next');
  assert.equal(dispatch('click', { ...next }), false);
  assert.match(step.textContent, /1\/6$/);
  assert.equal(dispatch('click', next), true);
  assert.match(step.textContent, /2\/6$/);
  await site.close({ remember: false });
  assert.equal(windowCapture.size, 0);
});

test('tutorial protects native sound and volume interactions and only saves committed changes', async () => {
  const { site, document, control, dispatch, writes, windowCapture } = tutorialFixture();
  await site.showIfNeeded();
  for (let step = 0; step < 4; step++) site.handleButtonPress(15);
  const sound = control('select', 'data-remapad-activation-sound');
  const volume = control('input', 'data-remapad-activation-volume');
  const preview = control('button', 'data-remapad-activation-preview');
  assert.equal(sound.value, '__muted__');
  assert.equal(preview.disabled, true);
  for (const target of [sound, volume]) {
    for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) {
      assert.equal(dispatch(type, target), true);
      assert.equal(dispatch(type, { ...target }), false);
    }
  }
  assert.deepEqual(writes, []);
  sound.value = 'chime';
  dispatch('input', sound);
  dispatch('change', sound);
  assert.equal(preview.disabled, false);
  volume.value = '34';
  dispatch('input', volume);
  assert.equal(document.querySelector('[data-remapad-activation-volume-output]').textContent, '34%');
  assert.deepEqual(writes, [{ muteActivation: false, notificationSound: 'chime' }]);
  dispatch('change', volume);
  sound.value = '__muted__';
  dispatch('change', sound);
  assert.equal(preview.disabled, true);
  assert.deepEqual(writes.slice(1), [{ notificationVolume: 34 }, { muteActivation: true }]);
  await site.close({ remember: false });
  assert.equal(windowCapture.size, 0);
});

test('the indicated gamepad button previews only the selected tutorial sound without saving or advancing', async () => {
  for (const [style, button, glyph] of [
    ['xbox', 2, 'X'], ['playstation', 2, '□'], ['nintendo', 2, 'Y'], ['retro8bitdo', 3, 'X']
  ]) {
    const { site, document, control, previews, writes } = tutorialFixture(style);
    await site.showIfNeeded();
    const hint = document.querySelector('.remapad-tutorial-gamepad-hint');
    assert.doesNotMatch(hint.textContent, /preview/);
    for (let step = 0; step < 4; step++) site.handleButtonPress(15);
    assert.ok(hint.textContent.includes(`${glyph} preview`), style);
    const sound = control('select', 'data-remapad-activation-sound');
    const volume = control('input', 'data-remapad-activation-volume');
    site.handleButtonPress(button);
    assert.deepEqual(previews, []);
    site.handleButtonPress(12);
    assert.equal(sound.value, 'pop');
    volume.value = '37';
    assert.deepEqual(previews, []);
    assert.equal(site.handleButtonPress(button), true);
    assert.deepEqual(previews, [['pop', 0.37]]);
    assert.deepEqual(writes, [{ muteActivation: false, notificationSound: 'pop' }]);
    const step = document.querySelector('.remapad-tutorial-eyebrow');
    assert.match(step.textContent, /5\/6$/);
    site.handleButtonPress(0);
    assert.match(step.textContent, /6\/6$/);
    site.handleButtonPress(button);
    assert.equal(previews.length, 1);
    await site.close({ remember: false });
  }
});

test('other tabs update the open sound step and dismiss only the tour that just finished', async () => {
  const { site, options, change, writes, document } = tutorialFixture();
  await Promise.all([site.showIfNeeded(), options.showIfNeeded()]);
  assert.ok(site.isVisible() && options.isVisible());
  change({ muteActivation: false, notificationSound: 'pop', notificationVolume: 23 });
  assert.equal(document.querySelector('[data-remapad-activation-sound]').value, 'pop');
  assert.equal(document.querySelector('[data-remapad-activation-volume-output]').textContent, '23%');
  change({ muteActivation: true });
  assert.equal(document.querySelector('[data-remapad-activation-sound]').value, '__muted__');
  assert.equal(document.querySelector('[data-remapad-activation-preview]').disabled, true);
  change({ siteTutorialVersion: 3, siteTutorialOutcome: 'completed' });
  assert.equal(site.isVisible(), false);
  assert.equal(options.isVisible(), true);
  change({ optionsTutorialVersion: 1, optionsTutorialOutcome: 'skipped' });
  assert.equal(options.isVisible(), false);
  assert.deepEqual(writes, []);
});

test('a stale startup read cannot reopen either tour after another tab skips it', async () => {
  const { site, options, change } = tutorialFixture();
  const loading = Promise.all([site.showIfNeeded(), options.showIfNeeded()]);
  change({ siteTutorialVersion: 3, optionsTutorialVersion: 1 });
  await loading;
  assert.equal(site.isVisible(), false);
  assert.equal(options.isVisible(), false);
});

test('an old site tutorial is eligible once and current or newer legacy markers suppress it', async () => {
  const { site, data, writes } = tutorialFixture();
  for (const version of [3, 4, 2]) {
    data.siteTutorialVersions = { 'other.example': version };
    await site.showIfNeeded();
    assert.equal(site.isVisible(), version === 2);
  }
  await site.close();
  assert.deepEqual(writes, [{ siteTutorialVersion: 3, siteTutorialOutcome: 'skipped' }]);
});

test('a superseded startup probes once and waits for the tutorial before showing a blocked-policy warning', async () => {
  for (const onboarding of [true, false]) {
    let storageChanged;
    let finishCheck;
    let visible = false;
    let probes = 0;
    let warnings = 0;
    const tutorialCheck = new Promise(resolve => { finishCheck = resolve; });
    const tutorial = {
      showIfNeeded: () => tutorialCheck, isVisible: () => visible, onStorageChanged() {}
    };
    const autoplay = {
      async checkAutoplayPolicy() { probes++; return { mediaelement: 'disallowed' }; },
      isWarningShown: () => warnings > 0, formatAutoplayWarning() {},
      showAutoplayWarning() { warnings++; }
    };
    const controller = { create: () => ({ update() {} }) };
    load(['shared/navigation-mode.js', 'shared/site-exclusions.js', 'content/modules/settings-store.js', 'content/content_script.js'], {
      RemapadCS: {
        Constants: { DEFAULT_NAV_SETTINGS: {} },
        OverlayStyles: controller, HudController: controller, NavigationController: controller, CursorController: controller,
        TutorialController: { create: () => tutorial }, AutoplayService: { create: () => autoplay }
      },
      chrome: {
        storage: { local: { get: async () => ({}) }, onChanged: { addListener(fn) { storageChanged = fn; } } },
        runtime: { onMessage: { addListener() {} }, sendMessage: async () => ({ active: true }) }
      },
      location: new URL('https://test.example/'), URL, navigator: {}, addEventListener() {},
      document: { hidden: true, documentElement: { setAttribute() {} }, addEventListener() {}, dispatchEvent() {} },
      CustomEvent: class {}, setInterval() {}
    });
    storageChanged({ iconStyle: { newValue: 'auto' } }, 'local');
    await flush();
    assert.equal(probes, 1);
    assert.equal(warnings, 0);
    visible = onboarding;
    finishCheck();
    await flush();
    storageChanged({ iconStyle: { newValue: 'xbox' } }, 'local');
    await flush();
    assert.equal(probes, 1);
    assert.equal(warnings, onboarding ? 0 : 1);
  }
});

async function navigationPlayback({ show = true, policy = 'allowed-muted' } = {}) {
  class Video {
    paused = true;
    attempts = 0;
    click() {}
    dispatchEvent() {}
    play() {
      this.attempts++;
      if (this.error) return Promise.reject({ name: this.error });
      this.paused = false;
    }
    pause() { this.paused = true; }
  }
  const video = new Video();
  const audio = new Video();
  const warnings = [];
  const requests = [];
  let executeAction, click;
  const autoplay = {
    checkAutoplayPolicy: async () => ({ mediaelement: policy }),
    isWarningShown: () => warnings.length > 0,
    formatAutoplayWarning: () => ({ title: 'Policy warning' }),
    showAutoplayWarning: notice => warnings.push(notice)
  };
  const document = {
    documentElement: { setAttribute() {} }, addEventListener() {}, dispatchEvent() {},
    querySelector: selector => selector === '#audio' ? audio : video
  };
  load([
    'shared/navigation-mode.js', 'shared/site-exclusions.js', 'content/modules/constants.js',
    'content/modules/settings-store.js', 'content/modules/dom-simulator.js', 'content/content_script.js'
  ], {
    RemapadCS: {
      HudController: { create({ callbacks }) { executeAction = callbacks.executeAction; return { update() {} }; } },
      CursorController: { create({ callbacks }) { click = callbacks.activateElementAsClick; return {}; } },
      OverlayStyles: { create: () => ({ inject() {} }) }, NavigationController: { create: () => ({}) },
      TutorialController: { create: () => ({ showIfNeeded: async () => {}, isVisible: () => false }) },
      AutoplayService: { create: () => autoplay }
    },
    chrome: {
      storage: { local: { get: async () => ({}) }, onChanged: { addListener() {} } },
      runtime: {
        onMessage: { addListener() {} },
        async sendMessage({ type }) {
          requests.push(type);
          if (type === 'GET_NAVIGATION_STATUS') return { active: true, navigationMode: true };
          if (type === 'GET_NAVIGATION_PROFILE') {
            const profile = { profileId: 1, name: 'Standard', bindings: {} };
            return { success: true, profile, profileId: 1, profileSet: { profiles: [profile] } };
          }
          if (type === 'CLAIM_NAVIGATION_AUTOPLAY_WARNING') return { show };
        }
      }
    },
    location: new URL('https://test.example/'), URL, navigator: {}, addEventListener() {}, document,
    HTMLVideoElement: Video, CustomEvent: class {}, MouseEvent: class {}, KeyboardEvent: class {}, setInterval() {}
  });
  await flush();
  return { video, audio, executeAction, click, warnings, requests };
}

test('Navigation Mode ignores a muted-only policy, unrelated clicks, successful playback, pauses and non-policy errors', async () => {
  const { video, executeAction, click, warnings, requests } = await navigationPlayback();
  click({ click() {}, dispatchEvent() {} }, 0, 0);
  assert.equal(video.attempts, 0);
  video.click = () => { video.paused = false; };
  click(video, 0, 0);
  assert.equal(video.paused, false, 'keep playback started by the site click handler');
  video.pause();
  executeAction('toggle_play');
  assert.equal(video.paused, false);
  executeAction('toggle_play');
  assert.equal(video.paused, true);
  video.error = 'AbortError';
  executeAction('toggle_play');
  await flush();
  assert.equal(video.attempts, 2);
  assert.deepEqual(warnings, []);
  assert.equal(requests.includes('CLAIM_NAVIGATION_AUTOPLAY_WARNING'), false);
});

test('Navigation Mode tries playback even on retries and warns only for a real permission failure', async () => {
  for (const source of ['toggle_play', 'cursor', 'toggle-media']) {
    const { video, audio, executeAction, click, warnings, requests } = await navigationPlayback({ policy: 'allowed' });
    const target = source === 'toggle-media' ? audio : video;
    target.error = 'NotAllowedError';
    const attempt = () => {
      if (source === 'cursor') click(video, 0, 0);
      else if (source === 'toggle-media') executeAction('dom_action:' + encodeURIComponent(JSON.stringify({ operation: source, selector: '#audio' })));
      else executeAction(source);
    };
    attempt();
    attempt();
    await flush();
    assert.equal(target.attempts, 2);
    assert.equal(requests.filter(type => type === 'CLAIM_NAVIGATION_AUTOPLAY_WARNING').length, 1);
    assert.equal(warnings.length, 1);
    assert.equal(warnings[0].compact, true);
  }
  const { video, executeAction, warnings } = await navigationPlayback({ show: false });
  video.error = 'NotAllowedError';
  executeAction('toggle_play');
  await flush();
  assert.equal(video.attempts, 1);
  assert.deepEqual(warnings, []);
});
