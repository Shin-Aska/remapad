/**
 * Remapad — Content Script
 * MV3-compatible classic script (not ES modules). Imports modules from the
 * global `window.RemapadCS` namespace and owns polling, action dispatch, the
 * Quick Map picker state machine, keyboard trigger wiring, and aggregate teardown.
 */

;(function () {
  'use strict';

  // Duplicate injection guard: bail early if this bundle runs again in the
  // same document, rather than double-wiring listeners, polling, and overlay DOM.
  if (window.__remapadInjected) return;
  window.__remapadInjected = true;

  const api = typeof chrome !== 'undefined' ? chrome : browser;

  // ─── Constants & Settings ──────────────────────────────────────────────────

  // Lazy lookup of the shared namespace populated by manifest-ordered scripts.
  // Each module is created here with callbacks the module invokes; ownership of
  // the state those callbacks read remains in this file.
  const CS = window.RemapadCS || {};

  const {
    POLL_INTERVAL_MS,
    DEADZONE,
    AXIS_REPEAT_DELAY_MS,
    MAX_DOM_ACTION_PAYLOAD_LENGTH,
    DEFAULT_NAV_SETTINGS,
    DEFAULT_PROFILE,
    RETRO_8BITDO_DEFAULT_PROFILE,
    N64_DEFAULT_PROFILE,
    GLYPHS,
    DOM_ACTION_OPERATIONS,
    TOGGLEABLE_DOM_ATTRIBUTES,
    SITE_SEARCH_CONFIGS,
    FULLSCREEN_CONTROL_SELECTOR,
    WEBSITE_MAPPINGS_DEFAULT,
    SITE_COLLECTIONS_DEFAULT,
    CONTROLLER_STYLE_PATTERNS
  } = CS.Constants || {};

  const {
    clampIndex,
    escapeHtml,
    escapeCssIdentifier,
    escapeCssString,
    isVisibleElement,
    getElementArea,
    safeQuerySelector,
    isRemapadElement,
    getKeyboardCode,
    getLegacyKeyCode,
    dispatchKeyEvent,
    rectCenter,
    centerDistance,
    isDirectionalMove,
    isInBeam,
    primaryEdgeDistance,
    orthogonalEdgeDistance,
    anchorDistance,
    createWavProbeDataUrl
  } = CS.Utils || {};

  const messagingClient = CS.MessagingClient?.create(api);
  const controllerStyle = CS.ControllerStyle?.create(CONTROLLER_STYLE_PATTERNS);
  const currentHostname = location.hostname.replace(/^www\./, '');
  const settingsStore = CS.SettingsStore?.create({ api, constants: CS.Constants, hostname: currentHostname, pageUrl: location.href });
  const sitePolicy = CS.SitePolicy?.create({ constants: CS.Constants, hostname: currentHostname });
  const domSimulator = CS.DomSimulator?.create({ utils: CS.Utils, constants: CS.Constants, messagingClient, onPlaybackBlocked });
  const overlayStyles = CS.OverlayStyles.create();
  const autoplayService = CS.AutoplayService?.create({ utils: CS.Utils, getSettings: () => settings });
  const modalFocusManager = CS.ModalFocusManager?.create({ utils: CS.Utils });
  let hudController;
  let tutorialController;
  let navigationController;
  let cursorController;

  // ─── State ──────────────────────────────────────────────────────────────────

  let settings = settingsStore.getSettings();
  let activeProfile = settingsStore.getActiveProfile();

  const chordDetector = RemapadNavigationMode.createChordDetector();
  let modeNeutral = false;
  let modeSwitchPending = false;
  let initGeneration = 0;
  let initQueue = Promise.resolve();
  let initialized = false;
  let prevButtonStates = [];
  let axisTimers = {};
  let axisRepeatCounts = { left: 0, right: 0 };
  let axisLastDirections = { left: null, right: null };
  let gamepadConnected = false;
  let controllerFocusedElement = null;
  let quickMapElement = null;
  let quickMapState = null;
  let quickMapHighlightedElement = null;
  let quickMapPickerListening = false;
  let quickMapSuppressClick = false;
  let quickMapSuppressPointerUp = false;
  let gamepadEventListenersAttached = false;
  let keyboardOpenTarget = null;
  let keyboardFocusSetupDone = false;
  let keyboardIgnoreFocusTarget = null;
  let keyboardIgnoreFocusUntil = 0;
  let siteMappingActive = false;
  let activePageListenersAttached = false;
  let activeGamepadIndex = null;
  let activeGamepadId = null;
  let activeControllerStyle = null;
  const gamepadSnapshots = new Map();

  function resolveIconStyle() {
    return controllerStyle.resolve(settings.iconStyle);
  }

  function isSiteEnabled() {
    if (!siteMappingActive) return false;
    if (!settings.globalEnabled) return false;
    return settings.enabledSites[currentHostname] !== false;
  }

  function isGamepadPassthrough() {
    return settings.navigationMode && settings.navigationProfileId === RemapadNavigationMode.GAMEPAD_PASSTHROUGH.profileId;
  }

  function isSiteActive() {
    return isSiteEnabled() && !isGamepadPassthrough();
  }

  let checkedMappingMigration = false;
  async function maybeOfferMappingMigration() {
    if (checkedMappingMigration || !isSiteActive() || settings.navigationMode ||
        tutorialController?.isVisible() || document.hidden || !document.hasFocus()) return;
    checkedMappingMigration = true;
    try {
      const result = await api.runtime.sendMessage({ type: 'OFFER_MAPPING_MIGRATION_ON_SITE' });
      if (!result?.success || result.deferred) checkedMappingMigration = false;
    } catch (_) {
      checkedMappingMigration = false;
    }
  }

  // ─── Initialisation ─────────────────────────────────────────────────────────

  function init() {
    const generation = ++initGeneration;
    initQueue = initQueue.catch(() => {}).then(() => initialise(generation));
    return initQueue;
  }

  async function initialise(generation) {
    if (generation !== initGeneration) return;
    try {
      // Settings and active profile are loaded asynchronously from extension
      // storage; controllers are only created once because they register DOM
      // and their callbacks close over mutable state owned here.
      const { isMapped } = await settingsStore.load();
      if (generation !== initGeneration) return;

      settings = settingsStore.getSettings();
      activeProfile = settingsStore.getActiveProfile();
      siteMappingActive = isMapped;

      if (!hudController) {
        hudController = CS.HudController.create({
          utils: CS.Utils,
          constants: CS.Constants,
          overlayStyles,
          callbacks: {
            getActiveProfile: getEffectiveProfile,
            getIconStyle: resolveIconStyle,
            getControllerStyle: () => activeControllerStyle,
            getSettings: () => settings,
            openSiteMapping: () => messagingClient.openSiteMapping(),
            openBrowse: () => messagingClient.openBrowse(),
            executeAction
          }
        });
      }

      if (!navigationController) {
        navigationController = CS.NavigationController.create({
          utils: CS.Utils,
          domSimulator,
          modalFocusManager,
          sitePolicy,
          callbacks: {
            getSettings: () => settings,
            injectOverlayStyles: () => overlayStyles.inject(),
            focusElement: element => {
              if (focusElement(element)) cursorController.suspendForNavigation();
            },
            moveFocus,
            getControllerFocusedElement: () => controllerFocusedElement,
            setControllerFocusedElement: element => {
              controllerFocusedElement = element;
            }
          }
        });
      }

      if (!tutorialController) {
        tutorialController = CS.TutorialController.create({
          api,
          hostname: currentHostname,
          constants: CS.Constants,
          utils: CS.Utils,
          overlayStyles,
          callbacks: {
            getSettings: () => settings,
            getActiveProfile: getEffectiveProfile,
            getIconStyle: resolveIconStyle,
            getControllerStyle: () => activeControllerStyle,
            showRuntimeError,
            isSiteActive
          }
        });
      }

      if (!cursorController) {
        cursorController = CS.CursorController.create({
          utils: CS.Utils,
          constants: CS.Constants,
          domSimulator,
          callbacks: {
            getSettings: () => settings,
            isQuickMapOpen: () => Boolean(quickMapElement),
            beginModalFocusTracking,
            focusNewModalAfterClick,
            activateElementAsClick
          }
        });
      }

      // A storage event can supersede the initial read before it completes.
      const firstLoad = !initialized;
      initialized = true;
      if (isSiteEnabled() && isGamepadPassthrough()) {
        removeHUD(false);
        setupGamepadPolling();
      } else if (isSiteActive()) {
        setupActivePageListeners();
        setupGamepadPolling();
        document.dispatchEvent(new CustomEvent('remapad:activate'));
        document.documentElement.setAttribute('data-remapad-active', 'true');
        hudController.update();
        const tutorialCheck = tutorialController.showIfNeeded();
        tutorialCheck.then(maybeOfferMappingMigration);
        if (firstLoad) checkInitialAutoplay(tutorialCheck);
      } else {
        removeHUD(true);
      }
    } catch (e) {
      console.warn('[Remapad CS] Init failed:', e);
    }
  }

  async function checkInitialAutoplay(tutorialCheck) {
    // Both modes use the probe for the popup and the optional activation sound.
    // Only mapped-site mode reports a restriction before an actual play attempt.
    const navigationMode = settings.navigationMode;
    const [status] = await Promise.all([autoplayService.checkAutoplayPolicy(), tutorialCheck]);
    if (navigationMode || settings.navigationMode || !isSiteActive() || tutorialController.isVisible()) return;
    if (status.mediaelement !== 'allowed' && !autoplayService.isWarningShown()) {
      autoplayService.showAutoplayWarning(autoplayService.formatAutoplayWarning(status), overlayStyles.inject);
    }
  }

  let requestedPlaybackNotice = false;
  function canShowPlaybackNotice() {
    return settings.navigationMode && isSiteActive() && !document.hidden && !tutorialController.isVisible();
  }

  async function onPlaybackBlocked() {
    if (requestedPlaybackNotice || !canShowPlaybackNotice()) return;
    requestedPlaybackNotice = true;
    let result;
    try {
      result = await api.runtime.sendMessage({ type: 'CLAIM_NAVIGATION_AUTOPLAY_WARNING' });
    } catch (_) {
      requestedPlaybackNotice = false;
      return;
    }
    if (!result?.show || !canShowPlaybackNotice()) return;
    autoplayService.showAutoplayWarning({
      title: 'Playback blocked',
      message: 'Click Play on the page, then try again.',
      compact: true
    }, overlayStyles.inject);
  }

  // Storage changes from the options page / popup re-run init(). Existing
  // controllers retain their instances while callback-backed state refreshes.
  api.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if ((changes.muteActivation && changes.muteActivation.newValue !== false) || changes.notificationVolume?.newValue === 0) {
      autoplayService.silenceActivation();
    }
    tutorialController?.onStorageChanged(changes);
    const exclusionChange = changes[RemapadSiteExclusions.STORAGE_KEY];
    if (exclusionChange && RemapadSiteExclusions.isExcluded(location.href, exclusionChange.newValue)) {
      deactivatePage();
      return;
    }
    init();
  });

  // ─── Polling & Gamepad processing ───────────────────────────────────────────

  let pollInterval = null;

  function setupGamepadPolling() {
    if (pollInterval) clearInterval(pollInterval);

    // Browser gamepad events are unreliable for continuous state, so register
    // them only for connection/disconnection logging while the interval poll
    // drives actual input processing.
    if (!gamepadEventListenersAttached) {
      window.addEventListener('gamepadconnected', onGamepadConnect);
      window.addEventListener('gamepaddisconnected', onGamepadDisconnect);
      gamepadEventListenersAttached = true;
    }

    pollInterval = setInterval(pollGamepads, POLL_INTERVAL_MS);
    pollGamepads();
  }

  function onGamepadConnect(e) {
    console.log('[Remapad CS] Gamepad connected:', e.gamepad.id);
    gamepadConnected = true;
  }

  function onGamepadDisconnect(e) {
    console.log('[Remapad CS] Gamepad disconnected');
    gamepadConnected = false;
    if (settings.navigationMode && e.gamepad.index === activeGamepadIndex) {
      resetModeInput();
      activeGamepadIndex = null;
      activeGamepadId = null;
      gamepadSnapshots.clear();
    }
    hudController?.hide();
  }

  function getGamepadInputActivity(gamepad) {
    const previous = gamepadSnapshots.get(gamepad.index);
    const buttons = gamepad.buttons.map(button => button.pressed || button.value > 0.5);
    const axes = [...gamepad.axes];
    gamepadSnapshots.set(gamepad.index, { id: gamepad.id, buttons, axes });

    // The first pressed button may be what makes Chromium expose the device.
    if (!previous || previous.id !== gamepad.id) return buttons.some(Boolean) ? 2 : 0;

    const buttonPressed = buttons.some((pressed, index) => pressed && !previous.buttons[index]);
    if (buttonPressed) return 2;
    const axisDelta = Math.max(0, ...axes.map((axis, index) => Math.abs(axis - (previous.axes[index] ?? axis))));
    return axisDelta > 0.08 ? axisDelta : 0;
  }

  function selectActiveGamepad(gamepads) {
    const connected = [...gamepads].filter(gamepad => gamepad && gamepad.connected);
    if (!connected.length) {
      if (settings.navigationMode && activeGamepadIndex !== null) resetModeInput();
      activeGamepadIndex = null;
      activeGamepadId = null;
      gamepadSnapshots.clear();
      return null;
    }

    // Chromium may expose duplicate Windows gamepad entries. Compare samples
    // so a disconnected device with a non-zero resting axis cannot win merely
    // because it occupies an earlier Gamepad API slot.
    const connectedIndexes = new Set(connected.map(gamepad => gamepad.index));
    for (const index of gamepadSnapshots.keys()) {
      if (!connectedIndexes.has(index)) gamepadSnapshots.delete(index);
    }
    const producingInput = connected
      .map(gamepad => ({ gamepad, activity: getGamepadInputActivity(gamepad) }))
      .reduce((best, candidate) => candidate.activity > best.activity ? candidate : best, { gamepad: null, activity: 0 })
      .gamepad;
    const previous = connected.find(gamepad => gamepad.index === activeGamepadIndex && gamepad.id === activeGamepadId);
    const preferred = producingInput
      || previous
      || connected.find(gamepad => !/^unknown gamepad/i.test(gamepad.id))
      || connected[0];

    if (preferred.index !== activeGamepadIndex || preferred.id !== activeGamepadId) {
      if (settings.navigationMode) resetModeInput();
      activeGamepadIndex = preferred.index;
      activeGamepadId = preferred.id;
      prevButtonStates = [];
      chordDetector.reset(settings.navigationMode);
    }
    return preferred;
  }

  function pollGamepads() {
    const gamepads = navigator.getGamepads ? navigator.getGamepads() : [];
    const gp = selectActiveGamepad(gamepads);

    if (gp) {
      gamepadConnected = true;
      processGamepad(gp);
    } else {
      if (gamepadConnected) {
        gamepadConnected = false;
        activeControllerStyle = null;
        hudController?.hide();
      }
    }
  }

  function processGamepad(gp) {
    if (!isSiteEnabled()) return;
    if (settings.navigationMode && (!document.hasFocus() || document.hidden)) {
      resetModeInput();
      return;
    }

    const previous = controllerStyle.getDetected();
    const previousActiveStyle = activeControllerStyle;
    activeControllerStyle = controllerStyle.detect(gp.id);
    controllerStyle.update(gp.id);
    if (activeControllerStyle !== previousActiveStyle && hudController?.isVisible()) {
      hudController.update();
    }
    if (controllerStyle.getDetected() !== previous && settings.iconStyle === 'auto') {
      if (typeof RemapadKeyboard !== 'undefined' && RemapadKeyboard.isOpen()) {
        const glyphs = GLYPHS[resolveIconStyle()] || GLYPHS.playstation;
        RemapadKeyboard.setShortcutGlyphs({
          confirm: glyphs['2'],
          cancel: glyphs['1'],
          backspace: glyphs['3']
        });
      }
    }

    // Buttons and HAT switch D-Pad axes
    const b12 = gp.buttons[12] ? Boolean(gp.buttons[12].pressed) : false;
    const b13 = gp.buttons[13] ? Boolean(gp.buttons[13].pressed) : false;
    const b14 = gp.buttons[14] ? Boolean(gp.buttons[14].pressed) : false;
    const b15 = gp.buttons[15] ? Boolean(gp.buttons[15].pressed) : false;

    let dpadLeft = b14;
    let dpadRight = b15;
    let dpadUp = b12;
    let dpadDown = b13;

    // Standard-mapped controllers expose the D-pad as buttons 12–15. Only
    // DragonRise/N64 adapters use the explicit fallback pair below; scanning
    // arbitrary axes would incorrectly turn stick movement into D-pad input.
    if (gp.mapping !== 'standard' && controllerStyle.detect(gp.id) === 'n64') {
      const axes = gp.axes || [];
      const rawHorizontalAxis = axes.length >= 6 ? axes[5] : axes.length >= 4 ? axes[2] : 0;
      const rawVerticalAxis = axes.length >= 6 ? axes[4] : axes.length >= 4 ? axes[3] : 0;
      const horizontalAxis = !settings.navigationMode || (Number.isFinite(rawHorizontalAxis) && Math.abs(rawHorizontalAxis) <= 1) ? rawHorizontalAxis : 0;
      const verticalAxis = !settings.navigationMode || (Number.isFinite(rawVerticalAxis) && Math.abs(rawVerticalAxis) <= 1) ? rawVerticalAxis : 0;
      const HIGH_THRESHOLD = 0.8;
      dpadLeft = dpadLeft || horizontalAxis < -HIGH_THRESHOLD;
      dpadRight = dpadRight || horizontalAxis > HIGH_THRESHOLD;
      dpadUp = dpadUp || verticalAxis < -HIGH_THRESHOLD;
      dpadDown = dpadDown || verticalAxis > HIGH_THRESHOLD;
    }

    const dpadState = {
      up: dpadUp,
      down: dpadDown,
      left: dpadLeft,
      right: dpadRight
    };

    for (let idx = 0; idx < 16; idx++) {
      let isPressed = false;
      if (idx === 12) isPressed = dpadState.up;
      else if (idx === 13) isPressed = dpadState.down;
      else if (idx === 14) isPressed = dpadState.left;
      else if (idx === 15) isPressed = dpadState.right;
      else {
        const btn = gp.buttons[idx];
        isPressed = btn ? (Boolean(btn.pressed) || btn.value > 0.5) : false;
      }

      const wasPressed = prevButtonStates[idx] || false;

      if (!settings.navigationMode && isPressed && !wasPressed) {
        onButtonPress(idx);
      } else if (!settings.navigationMode && !isPressed && wasPressed) {
        onButtonRelease(idx);
      }
      prevButtonStates[idx] = isPressed;
    }

    let bufferedStick = null;
    if (settings.navigationMode) {
      // Gate before sampling or dispatch. A profile request may take many
      // polls, and held buttons/sticks must never reach the replacement map.
      const layout = RemapadNavigationMode.shortcutLayout(gp);
      const shortcutButtons = RemapadNavigationMode.sampleShortcutButtons(gp, layout);
      if (modeNeutral || modeSwitchPending) {
        const neutral = RemapadNavigationMode.areInputsNeutral(shortcutButtons, gp, settings.navSettings, layout, DEADZONE);
        if (!modeSwitchPending && neutral) {
          modeNeutral = false;
          chordDetector.reset();
        }
        return;
      }
      const shortcuts = RemapadNavigationMode.resolveProfileShortcuts(settings.navigationProfileSet.profileShortcuts, layout);
      const result = chordDetector.sample(shortcutButtons, shortcuts, performance.now());
      if (result.openBrowse) {
        resetModeInput();
        messagingClient.openBrowse();
        return;
      }
      if (result.closeTab) {
        resetModeInput();
        messagingClient.browserAction('close_tab');
        return;
      }
      if (result.direction) {
        switchNavigationProfile(result.direction);
        return;
      }
      // The game receives all inputs directly. Only held Profile Shortcuts
      // above may trigger Remapad while this profile is selected.
      if (isGamepadPassthrough()) return;
      // FC30/NES30 directions are axis controls outside shortcuts.
      result.actions.forEach(id => { if (layout !== 'retro8bitdo' || id < 12) onButtonPress(id); });
      result.releases.forEach(id => { if (layout !== 'retro8bitdo' || id < 12) onButtonRelease(id); });
      if (modeSwitchPending || modeNeutral) return;
      bufferedStick = RemapadNavigationMode.bufferedDpadStick(gp, layout, shortcutButtons, chordDetector);
    }

    // Tutorial is modal: button presses are routed above and axes must not
    // scroll, navigate, or move a cursor on the underlying site while it is open.
    if (tutorialController?.isVisible()) {
      cursorController.hide('left');
      cursorController.hide('right');
      return;
    }

    const nav = settings.navSettings;

    if (nav?.enabled && siteMappingActive) {
      const leftMode = nav.leftStick?.mode;
      const rightMode = nav.rightStick?.mode;
      const leftX = bufferedStick === 'left' ? 0 : gp.axes[0];
      const leftY = bufferedStick === 'left' ? 0 : gp.axes[1];
      const rightX = bufferedStick === 'right' ? 0 : gp.axes[2];
      const rightY = bufferedStick === 'right' ? 0 : gp.axes[3];

      if (leftMode === 'cursor') {
        cursorController.update('left', leftX || 0, leftY || 0);
      } else {
        cursorController.hide('left');
        handleStick(leftX, leftY, 'left', nav);
      }

      if (rightMode === 'cursor') {
        cursorController.update('right', rightX || 0, rightY || 0);
      } else {
        cursorController.hide('right');
        handleStick(rightX, rightY, 'right', nav);
      }
    } else {
      cursorController.hide('left');
      cursorController.hide('right');
    }
  }

  function handleStick(x, y, stickId, nav) {
    if (quickMapElement) return;
    const stickConfig = stickId === 'left' ? nav.leftStick : nav.rightStick;
    if (!stickConfig?.enabled) return;

    const mode = stickConfig.mode;
    if (mode === 'disabled') return;

    const deadzone = stickConfig.deadzone ?? DEADZONE;
    x = x || 0;
    y = y || 0;
    if (Math.hypot(x, y) <= deadzone) {
      const timerKey = `axis_${stickId}`;
      if (axisTimers[timerKey]) {
        clearTimeout(axisTimers[timerKey]);
        delete axisTimers[timerKey];
      }
      if (axisLastDirections[stickId] !== null) {
        axisLastDirections[stickId] = null;
        axisRepeatCounts[stickId] = 0;
      }
      return;
    }

    // HUD mode: keep legacy D-pad/left-stick navigation behaviour while visible
    if (hudController?.isVisible() && stickId === 'left') {
      const timerKey = `axis_${stickId}`;
      if (!axisTimers[timerKey]) {
        onStickMove(x, y);
        axisTimers[timerKey] = setTimeout(() => delete axisTimers[timerKey], AXIS_REPEAT_DELAY_MS);
      }
      return;
    }

    // Virtual keyboard mode: route stick axes to keyboard focus navigation.
    // Left stick mirrors D-pad/scroll directions; right stick mirrors the focus
    // next/prev behavior used by DOM-order navigation.
    if (typeof RemapadKeyboard !== 'undefined' && RemapadKeyboard.isOpen()) {
      const timerKey = `axis_${stickId}`;
      if (!axisTimers[timerKey]) {
        if (stickId === 'left') {
          onStickMove(x, y);
        } else {
          onFocusStickMove(y);
        }
        axisTimers[timerKey] = setTimeout(() => delete axisTimers[timerKey], AXIS_REPEAT_DELAY_MS);
      }
      return;
    }

    const direction = resolveStickDirection(x, y, stickConfig.directionMode);
    let action = nav.axisMap?.[direction]?.action;
    const axisBelongsToStick = nav.axisMap?.[direction]?.stick === stickId;

    if (!axisBelongsToStick || !action || action === 'none') {
      action = getDefaultStickAction(direction, mode);
      if (!action || action === 'none') return;
    }

    const timerKey = `axis_${stickId}`;
    if (axisTimers[timerKey]) return;

    if (mode === 'navigate') {
      executeAction(action);
    } else if (mode === 'scroll') {
      executeScrollAction(action, stickConfig.scrollAmountPx ?? 150);
    }

    axisLastDirections[stickId] = direction;
    axisRepeatCounts[stickId] += 1;

    const baseDelay = stickConfig.repeatDelayMs ?? AXIS_REPEAT_DELAY_MS;
    const accel = stickConfig.repeatAcceleration;
    const repeats = axisRepeatCounts[stickId];
    let delay = baseDelay;
    if (accel && repeats > 0) {
      delay = Math.max(80, baseDelay - Math.min(repeats, 5) * ((baseDelay - 80) / 5));
    }

    axisTimers[timerKey] = setTimeout(() => {
      delete axisTimers[timerKey];
    }, delay);
  }

  function getDefaultStickAction(direction, mode) {
    if (mode === 'scroll') {
      return `scroll_${direction}`;
    }
    if (mode === 'navigate') {
      return `nav_${direction}`;
    }
    return 'none';
  }

  function resolveStickDirection(x, y, directionMode) {
    if (directionMode === '8-way') {
      const angle = Math.atan2(-y, x);
      const octant = Math.round((angle + Math.PI) / (Math.PI / 4)) % 8;
      return ['left', 'up-left', 'up', 'up-right', 'right', 'down-right', 'down', 'down-left'][octant];
    }
    // dominant-axis (default)
    if (Math.abs(y) >= Math.abs(x)) {
      return y < 0 ? 'up' : 'down';
    }
    return x < 0 ? 'left' : 'right';
  }

  function executeScrollAction(action, scrollAmountPx) {
    const scrollBy = (el, top, left) => el.scrollBy({ top, left, behavior: 'smooth' });
    switch (action) {
      case 'scroll_up':
        scrollBy(domSimulator.getScrollableElement(), -scrollAmountPx, 0);
        dispatchKeyEvent(document.activeElement || document.body, 'ArrowUp', 'ArrowUp');
        break;
      case 'scroll_down':
        scrollBy(domSimulator.getScrollableElement(), scrollAmountPx, 0);
        dispatchKeyEvent(document.activeElement || document.body, 'ArrowDown', 'ArrowDown');
        break;
      case 'scroll_left':
        scrollBy(domSimulator.getScrollableElement(), 0, -scrollAmountPx);
        dispatchKeyEvent(document.activeElement || document.body, 'ArrowLeft', 'ArrowLeft');
        break;
      case 'scroll_right':
        scrollBy(domSimulator.getScrollableElement(), 0, scrollAmountPx);
        dispatchKeyEvent(document.activeElement || document.body, 'ArrowRight', 'ArrowRight');
        break;
      case 'nav_up':
        scrollBy(domSimulator.getScrollableElement(), -scrollAmountPx, 0);
        break;
      case 'nav_down':
        scrollBy(domSimulator.getScrollableElement(), scrollAmountPx, 0);
        break;
      case 'nav_left':
        scrollBy(domSimulator.getScrollableElement(), 0, -scrollAmountPx);
        break;
      case 'nav_right':
        scrollBy(domSimulator.getScrollableElement(), 0, scrollAmountPx);
        break;
    }
  }

  function translateButtonIndex(rawBtnIdx) {
    const style = resolveIconStyle();
    if (style === 'steamdeck') {
      // Only X (2) and Y (3) buttons are swapped on Steam Deck Gamepad API
      if (rawBtnIdx === 2) return 3;
      if (rawBtnIdx === 3) return 2;
    }
    return rawBtnIdx;
  }

  function getEffectiveProfile() {
    const style = activeControllerStyle;
    if (settings.navigationMode) {
      const seeded = Object.keys(DEFAULT_PROFILE).every(key => activeProfile[key] === (key === '6' ? 'prev_tab' : key === '7' ? 'next_tab' : DEFAULT_PROFILE[key]));
      if (seeded && style === 'retro8bitdo') return { ...RETRO_8BITDO_DEFAULT_PROFILE, 6: 'prev_tab', 7: 'next_tab' };
      if (seeded && style === 'n64') return { ...N64_DEFAULT_PROFILE, 6: 'prev_tab', 7: 'next_tab' };
      return activeProfile;
    }
    const isUnmodifiedDefault = activeProfile && Object.keys(DEFAULT_PROFILE)
      .every(button => activeProfile[button] === DEFAULT_PROFILE[button]);
    if (style === 'retro8bitdo' && isUnmodifiedDefault) return RETRO_8BITDO_DEFAULT_PROFILE;
    if (style === 'n64' && isUnmodifiedDefault) return N64_DEFAULT_PROFILE;
    return activeProfile;
  }

  // ─── Action Dispatcher ─────────────────────────────────────────────────────

  // Input precedence (highest to lowest): tutorial, virtual keyboard, Quick Map
  // picker, HUD navigation, active profile mappings. The Start button may also
  // open Quick Map when explicitly mapped to `open_options`.
  function onButtonPress(rawBtnIdx) {
    if (!isSiteActive()) return false;
    if (settings.navigationMode && (modeNeutral || modeSwitchPending)) return false;

    const btnIdx = translateButtonIndex(rawBtnIdx);
    const profile = getEffectiveProfile();

    if (tutorialController?.handleButtonPress(btnIdx)) return false;

    const keyboardOpen = typeof RemapadKeyboard !== 'undefined' && RemapadKeyboard.isOpen();
    if (keyboardOpen) {
      if (btnIdx === 12) { RemapadKeyboard.moveFocus('up'); return false; }
      if (btnIdx === 13) { RemapadKeyboard.moveFocus('down'); return false; }
      if (btnIdx === 14) { RemapadKeyboard.moveFocus('left'); return false; }
      if (btnIdx === 15) { RemapadKeyboard.moveFocus('right'); return false; }
      if (btnIdx === 0) { RemapadKeyboard.activateFocus(); return false; }
      if (btnIdx === 1) { RemapadKeyboard.close(false); return false; }
      if (btnIdx === 2) { RemapadKeyboard.close(true); return false; }
      if (btnIdx === 3) { RemapadKeyboard.pressBackspace(); return false; }
    }

    if (quickMapElement) {
      if (btnIdx === 9) {
        closeQuickMap();
      } else {
        selectQuickMapButton(btnIdx);
      }
      return false;
    }

    if (hudController?.handleButtonPress(btnIdx)) return false;

    const action = profile[btnIdx.toString()];
    if (!action || action === 'none') return false;

    if (btnIdx === 9 && action === 'open_options') {
      openQuickMap();
      return false;
    }

    executeAction(action);
    return true;
  }

  function onButtonRelease(rawBtnIdx) {
    if (!isSiteActive()) return;
    if (tutorialController?.isVisible()) return;
    if (quickMapElement) return;

    const btnIdx = translateButtonIndex(rawBtnIdx);
    const profile = getEffectiveProfile();

    const action = profile[btnIdx.toString()];
    if (!action) return;

    if (action.startsWith('hover_element:')) {
      const selector = action.substring('hover_element:'.length);
      const el = safeQuerySelector(selector);
      if (el) {
        const mouseOutEvent = new MouseEvent('mouseout', { bubbles: true, cancelable: true, view: window });
        const mouseLeaveEvent = new MouseEvent('mouseleave', { bubbles: true, cancelable: true, view: window });
        el.dispatchEvent(mouseOutEvent);
        el.dispatchEvent(mouseLeaveEvent);
        el.classList.remove('remapad-hover');
      }
    }
  }

  function onStickMove(x, y) {
    if (quickMapElement) return;

    if (typeof RemapadKeyboard !== 'undefined' && RemapadKeyboard.isOpen()) {
      if (Math.abs(y) > DEADZONE || Math.abs(x) > DEADZONE) {
        if (Math.abs(y) > Math.abs(x)) {
          RemapadKeyboard.moveFocus(y < 0 ? 'up' : 'down');
        } else {
          RemapadKeyboard.moveFocus(x < 0 ? 'left' : 'right');
        }
      }
      return;
    }

    if (hudController?.handleStickMove(x)) return;

    if (Math.abs(y) > Math.abs(x)) {
      executeAction(y < -DEADZONE ? 'scroll_up' : 'scroll_down');
    } else {
      executeAction(x < -DEADZONE ? 'scroll_left' : 'scroll_right');
    }
  }

  function onFocusStickMove(y) {
    if (quickMapElement) return;

    if (typeof RemapadKeyboard !== 'undefined' && RemapadKeyboard.isOpen()) {
      if (Math.abs(y) > DEADZONE) {
        RemapadKeyboard.moveFocus(y < 0 ? 'up' : 'down');
      }
      return;
    }

    executeAction(y < -DEADZONE ? 'focus_prev' : 'focus_next');
  }

  function executeAction(action) {
    if (!isSiteActive()) return;
    if (settings.navigationMode && (modeNeutral || modeSwitchPending)) return;
    if (action === 'next_profile' || action === 'prev_profile') {
      if (settings.navigationMode) switchNavigationProfile(action === 'next_profile' ? 'next' : 'previous');
      return;
    }
    console.log('[Remapad CS] Executing action:', action);

    if (typeof RemapadKeyboard !== 'undefined' && RemapadKeyboard.isOpen()) {
      switch (action) {
        case 'scroll_up':
        case 'nav_up':
        case 'focus_up':
          RemapadKeyboard.moveFocus('up');
          return;
        case 'scroll_down':
        case 'nav_down':
        case 'focus_down':
          RemapadKeyboard.moveFocus('down');
          return;
        case 'scroll_left':
        case 'nav_left':
        case 'focus_left':
          RemapadKeyboard.moveFocus('left');
          return;
        case 'scroll_right':
        case 'nav_right':
        case 'focus_right':
          RemapadKeyboard.moveFocus('right');
          return;
        case 'click':
        case 'select':
          RemapadKeyboard.activateFocus();
          return;
        case 'back':
        case 'backspace':
          RemapadKeyboard.close(false);
          return;
      }
    }

    if (action === 'toggle_hud') {
      hudController?.toggle();
      return;
    }

    // Collection navigation actions
    if (action === 'nav_next_collection' || action === 'nav_prev_collection' ||
        action === 'nav_next_item' || action === 'nav_prev_item') {
      navigationController.executeCollectionNav(action);
      return;
    }

    // Spatial navigation directions
    if (action === 'nav_up' || action === 'nav_down' ||
        action === 'nav_left' || action === 'nav_right') {
      const direction = action.substring('nav_'.length);
      navigationController.executeSpatialNav(direction);
      return;
    }

    // Complex custom actions
    if (action.startsWith('click_element:')) {
      const selector = action.substring('click_element:'.length);
      const el = safeQuerySelector(selector);
      if (el) {
        const modalFocusState = beginModalFocusTracking();
        el.click();
        el.focus?.();
        focusNewModalAfterClick(modalFocusState);
      } else {
        console.warn('[Remapad CS] Selector not found for click:', selector);
      }
      return;
    }

    if (action.startsWith('hover_element:')) {
      const selector = action.substring('hover_element:'.length);
      const el = safeQuerySelector(selector);
      if (el) {
        const mouseOverEvent = new MouseEvent('mouseover', { bubbles: true, cancelable: true, view: window });
        const mouseEnterEvent = new MouseEvent('mouseenter', { bubbles: true, cancelable: true, view: window });
        el.dispatchEvent(mouseOverEvent);
        el.dispatchEvent(mouseEnterEvent);
        el.classList.add('remapad-hover');
      } else {
        console.warn('[Remapad CS] Selector not found for hover:', selector);
      }
      return;
    }

    if (action.startsWith('dom_action:')) {
      domSimulator.executeDomAction(action.substring('dom_action:'.length), {
        beginModalFocusTracking,
        focusNewModalAfterClick,
        focusElement
      });
      return;
    }

    if (action.startsWith('press_key:')) {
      const fullKey = action.substring('press_key:'.length);
      const parts = fullKey.split('+');
      let key = fullKey.endsWith('+') ? '+' : parts[parts.length - 1];
      if (key === 'Space') key = ' ';
      if (key === 'Plus') key = '+';

      dispatchKeyEvent(document.activeElement || document.body, key, getKeyboardCode(key), {
        ctrlKey: parts.includes('Ctrl'),
        altKey: parts.includes('Alt'),
        shiftKey: parts.includes('Shift'),
        metaKey: parts.includes('Meta')
      });
      return;
    }

    if (action.startsWith('focus_element:')) {
      const selector = action.substring('focus_element:'.length);
      const el = safeQuerySelector(selector);
      if (el) {
        focusElement(el);
      } else {
        console.warn('[Remapad CS] Selector not found for focus:', selector);
      }
      return;
    }

    // Browser-level actions are handled by background worker
    const browserActions = ['next_tab', 'prev_tab', 'close_tab', 'open_options', 'toggle_window_fullscreen'];
    if (action === 'browse_remapad' || action === 'open_browse') { messagingClient.openBrowse(); return; }
    if (browserActions.includes(action)) {
      messagingClient.browserAction(action);
      return;
    }

    // Tab-level actions handled directly in DOM
    const video = document.querySelector('video');

    switch (action) {
      case 'click': {
        if (cursorController.hasActiveTarget()) {
          cursorController.click();
          break;
        }
        const el = document.activeElement;
        if (el && el !== document.body) {
          const modalFocusState = beginModalFocusTracking();
          el.click();
          focusNewModalAfterClick(modalFocusState);
        } else {
          dispatchKeyEvent(document.body, 'Enter', 'Enter');
        }
        break;
      }
      case 'back': {
        performBackAction();
        break;
      }
      case 'search': {
        const nav = settings.navSettings;
        const searchCursor = nav?.rightStick?.mode === 'cursor'
          ? 'right'
          : nav?.leftStick?.mode === 'cursor'
            ? 'left'
            : 'right';
        sitePolicy.openSearch(settings, {
          pointAt: element => cursorController.pointAt(searchCursor, element),
          press: (element, point) => {
            const targetPoint = point || cursorController.pointAt(searchCursor, element);
            if (!targetPoint) return;
            domSimulator.ensureWindowFocus();
            domSimulator.simulateClickAt(element, targetPoint.x, targetPoint.y, { keepHover: true });
          }
        }).catch(error => {
          console.warn('[Remapad CS] Unable to open search:', error);
        });
        break;
      }
      case 'focus_next': {
        moveFocus(1);
        break;
      }
      case 'focus_prev': {
        moveFocus(-1);
        break;
      }
      case 'toggle_play': {
        if (video) {
          domSimulator.toggleMediaElement(video);
        } else {
          dispatchKeyEvent(document.body, ' ', 'Space');
        }
        break;
      }
      case 'fullscreen': {
        domSimulator.toggleFullscreen();
        break;
      }
      case 'scroll_up': {
        domSimulator.getScrollableElement().scrollBy({ top: -150, behavior: 'smooth' });
        dispatchKeyEvent(document.activeElement || document.body, 'ArrowUp', 'ArrowUp');
        break;
      }
      case 'scroll_down': {
        domSimulator.getScrollableElement().scrollBy({ top: 150, behavior: 'smooth' });
        dispatchKeyEvent(document.activeElement || document.body, 'ArrowDown', 'ArrowDown');
        break;
      }
      case 'scroll_left': {
        domSimulator.getScrollableElement().scrollBy({ left: -150, behavior: 'smooth' });
        dispatchKeyEvent(document.activeElement || document.body, 'ArrowLeft', 'ArrowLeft');
        break;
      }
      case 'scroll_right': {
        domSimulator.getScrollableElement().scrollBy({ left: 150, behavior: 'smooth' });
        dispatchKeyEvent(document.activeElement || document.body, 'ArrowRight', 'ArrowRight');
        break;
      }
      case 'volume_up': {
        if (video) video.volume = Math.min(1, video.volume + 0.1);
        break;
      }
      case 'volume_down': {
        if (video) video.volume = Math.max(0, video.volume - 0.1);
        break;
      }
      case 'seek_forward': {
        dispatchKeyEvent(document.activeElement || document.body, 'ArrowRight', 'ArrowRight');
        break;
      }
      case 'seek_backward': {
        dispatchKeyEvent(document.activeElement || document.body, 'ArrowLeft', 'ArrowLeft');
        break;
      }
    }
  }

  // ─── Helpers ───────────────────────────────────────────────────────────────

  function performBackAction() {
    if (sitePolicy.navigateNetflixHome()) return;

    const modal = modalFocusManager.getOpenModals()[0];
    if (modal && modalFocusManager.closeModal(modal, { getControllerFocusedElement: () => controllerFocusedElement, focusElement, resetNavigationState })) return;

    resetNavigationState();
    history.back();
  }

  function beginModalFocusTracking() {
    return modalFocusManager.beginTracking({ getControllerFocusedElement: () => controllerFocusedElement });
  }

  function focusNewModalAfterClick(state) {
    modalFocusManager.focusNewModalAfterClick(state, { focusElement, resetNavigationState });
  }

  function stopModalFocusObserver() {
    modalFocusManager.stopObserver();
  }

  function resetNavigationState() {
    controllerFocusedElement?.classList.remove('remapad-controller-focus');
    controllerFocusedElement = null;
    navigationController?.resetCollectionNavState();
  }

  function moveFocus(direction) {
    const elements = domSimulator.getFocusableElements();
    if (!elements.length) return;

    const currentIndex = elements.indexOf(document.activeElement);
    const startIndex = currentIndex === -1
      ? direction > 0 ? 0 : elements.length - 1
      : (currentIndex + direction + elements.length) % elements.length;
    for (let offset = 0; offset < elements.length; offset += 1) {
      const index = (startIndex + offset * direction + elements.length) % elements.length;
      if (focusElement(elements[index])) return;
    }
  }

  function focusElement(el) {
    el.focus({ preventScroll: true });
    if (document.activeElement !== el) return false;

    controllerFocusedElement?.classList.remove('remapad-controller-focus');
    el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'smooth' });
    el.classList.add('remapad-controller-focus');
    controllerFocusedElement = el;
    return true;
  }

  // ─── Quick Map ──────────────────────────────────────────────────────────────

  // State machine: button → action → pick → review. Capture-phase pointer
  // listeners suppress the real click/pointerup so the page control can be
  // chosen without activating it. `quickMapSuppressClick` /
  // `quickMapSuppressPointerUp` are one-shot gates reset after each pick.
  function openQuickMap() {
    if (!isSiteActive()) return;
    if (quickMapElement) return;

    overlayStyles.inject();
    quickMapState = { phase: 'button', button: null, action: null, selector: null, target: null };
    quickMapElement = document.createElement('section');
    quickMapElement.className = 'remapad-quick-map';
    quickMapElement.setAttribute('role', 'dialog');
    quickMapElement.setAttribute('aria-modal', 'true');
    quickMapElement.setAttribute('aria-labelledby', 'remapad-quick-map-title');
    quickMapElement.tabIndex = -1;
    quickMapElement.addEventListener('click', onQuickMapClick);
    document.addEventListener('keydown', onQuickMapKeyDown, true);
    document.body.appendChild(quickMapElement);
    renderQuickMap();
    quickMapElement.focus({ preventScroll: true });
  }

  function closeQuickMap() {
    stopQuickMapPicker();
    document.removeEventListener('keydown', onQuickMapKeyDown, true);
    quickMapHighlightedElement?.classList.remove('remapad-picker-target');
    quickMapHighlightedElement = null;
    quickMapElement?.remove();
    quickMapElement = null;
    quickMapState = null;
  }

  function selectQuickMapButton(btnIdx) {
    if (!quickMapState) return;

    stopQuickMapPicker();
    quickMapState = {
      phase: 'action',
      button: String(btnIdx),
      action: null,
      selector: null,
      target: null
    };
    renderQuickMap();
  }

  function startQuickMapPicker(action) {
    if (!quickMapState || quickMapState.button === null) return;
    if (settings.navigationMode && ['next_profile', 'prev_profile'].includes(action)) {
      quickMapState = { ...quickMapState, phase: 'review', action, selector: null, target: null };
      renderQuickMap();
      return;
    }

    quickMapState = { ...quickMapState, phase: 'pick', action, selector: null, target: null };
    quickMapPickerListening = true;
    quickMapSuppressClick = false;
    quickMapSuppressPointerUp = false;
    document.addEventListener('pointermove', onQuickMapPointerMove, true);
    document.addEventListener('pointerdown', onQuickMapPointerDown, true);
    document.addEventListener('pointerup', onQuickMapPointerUp, true);
    document.addEventListener('click', onQuickMapClickCapture, true);
    renderQuickMap();
  }

  function stopQuickMapPicker() {
    quickMapPickerListening = false;
    quickMapSuppressClick = false;
    quickMapSuppressPointerUp = false;
    document.removeEventListener('pointermove', onQuickMapPointerMove, true);
    document.removeEventListener('pointerdown', onQuickMapPointerDown, true);
    document.removeEventListener('pointerup', onQuickMapPointerUp, true);
    document.removeEventListener('click', onQuickMapClickCapture, true);
  }

  function onQuickMapPointerMove(event) {
    if (!quickMapPickerListening) return;
    highlightQuickMapCandidate(getQuickMapCandidate(event.target));
  }

  function onQuickMapPointerDown(event) {
    if (!quickMapPickerListening || !event.isTrusted) return;

    const target = getQuickMapCandidate(event.target);
    if (!target) return;

    event.preventDefault();
    event.stopImmediatePropagation();
    quickMapSuppressClick = true;
    quickMapSuppressPointerUp = true;

    const selector = getStableSelector(target);
    if (!selector) {
      quickMapState = { ...quickMapState, message: 'That target is not uniquely identifiable. Choose a control with a label or test id.' };
      renderQuickMap();
      return;
    }

    quickMapPickerListening = false;
    document.removeEventListener('pointermove', onQuickMapPointerMove, true);
    document.removeEventListener('pointerdown', onQuickMapPointerDown, true);
    quickMapState = { ...quickMapState, phase: 'review', selector, target, message: null };
    highlightQuickMapCandidate(target);
    renderQuickMap();
  }

  function onQuickMapClickCapture(event) {
    if (!quickMapSuppressClick) return;

    quickMapSuppressClick = false;
    if (isRemapadElement(event.target)) return;

    event.preventDefault();
    event.stopImmediatePropagation();
  }

  function onQuickMapPointerUp(event) {
    if (!quickMapSuppressPointerUp) return;

    quickMapSuppressPointerUp = false;
    if (isRemapadElement(event.target)) return;

    event.preventDefault();
    event.stopImmediatePropagation();
  }

  function onQuickMapClick(event) {
    if (!event.isTrusted) return;

    event.stopPropagation();

    const actionButton = event.target.closest('[data-remapad-action]');
    if (actionButton) {
      startQuickMapPicker(actionButton.dataset.remapadAction);
      return;
    }

    if (event.target.closest('[data-remapad-save]')) {
      saveQuickMap();
      return;
    }

    if (event.target.closest('[data-remapad-cancel]')) {
      closeQuickMap();
    }
  }

  function onQuickMapKeyDown(event) {
    if (event.key !== 'Escape') return;

    event.preventDefault();
    event.stopImmediatePropagation();
    closeQuickMap();
  }

  function renderQuickMap() {
    if (!quickMapElement || !quickMapState) return;

    const glyphs = GLYPHS[resolveIconStyle()] || GLYPHS.playstation;
    const glyph = quickMapState.button === null ? '' : glyphs[quickMapState.button] || quickMapState.button;

    RemapadDOM.replaceStaticChildren(quickMapElement, `
      <header class="remapad-quick-map-header">
        <div>
          <p class="remapad-quick-map-kicker"></p>
          <h2 id="remapad-quick-map-title">Map a page control</h2>
        </div>
        <button type="button" class="remapad-quick-map-close" data-remapad-cancel aria-label="Cancel Quick Map">×</button>
      </header>
      <div class="remapad-quick-map-body"></div>
      <p class="remapad-quick-map-live" role="status" aria-live="polite"></p>
      <footer class="remapad-quick-map-footer">
        <button type="button" class="remapad-quick-map-cancel" data-remapad-cancel>Cancel</button>
        <button type="button" class="remapad-quick-map-save" data-remapad-save>Save</button>
      </footer>`);
    quickMapElement.querySelector('.remapad-quick-map-kicker').textContent = `QUICK MAP · ${currentHostname}`;
    quickMapElement.querySelector('.remapad-quick-map-live').textContent = quickMapState.message || '';
    quickMapElement.querySelector('[data-remapad-save]').disabled = quickMapState.phase !== 'review';
    const body = quickMapElement.querySelector('.remapad-quick-map-body');
    const instruction = document.createElement('p');
    instruction.className = 'remapad-quick-map-instruction';
    const selectedButton = () => {
      if (quickMapState.button === null) return null;
      const button = document.createElement('span');
      button.className = 'remapad-quick-map-button';
      button.textContent = glyph;
      return button;
    };

    if (quickMapState.phase === 'button') {
      instruction.textContent = 'Press the controller button to map. Press Start to cancel.';
      body.appendChild(instruction);
    } else if (quickMapState.phase === 'action') {
      const button = selectedButton();
      if (button) instruction.appendChild(button);
      instruction.append(document.createTextNode(' Choose what the button should do.'));
      const actions = document.createElement('div');
      actions.className = 'remapad-quick-map-actions';
      actions.setAttribute('role', 'group');
      actions.setAttribute('aria-label', 'Choose an action');
      const choices = [['click', 'Click'], ['focus', 'Focus'], ['hover', 'Hover']];
      if (settings.navigationMode) choices.push(['next_profile', 'Swap to Next Profile'], ['prev_profile', 'Swap to Previous Profile']);
      for (const [action, label] of choices) {
        const actionButton = document.createElement('button');
        actionButton.type = 'button';
        actionButton.className = 'remapad-quick-map-action';
        actionButton.dataset.remapadAction = action;
        actionButton.textContent = label;
        actions.appendChild(actionButton);
      }
      body.append(instruction, actions);
    } else if (quickMapState.phase === 'pick') {
      const button = selectedButton();
      if (button) instruction.appendChild(button);
      instruction.append(document.createTextNode(' Move over a page control, then press it. It will not activate.'));
      const hint = document.createElement('p');
      hint.className = 'remapad-quick-map-hint';
      hint.textContent = 'Start cancels. Remapad controls are ignored.';
      body.append(instruction, hint);
    } else {
      const button = selectedButton();
      if (button) instruction.appendChild(button);
      const actionLabel = CS.Constants.ACTION_LABELS[quickMapState.action];
      instruction.append(document.createTextNode(actionLabel ? ` ${actionLabel} ready.` : ` ${quickMapState.action} target ready.`));
      const selector = document.createElement('code');
      selector.className = 'remapad-quick-map-selector';
      selector.textContent = quickMapState.selector;
      body.append(instruction, selector);
    }
  }

  function getQuickMapCandidate(target) {
    if (!(target instanceof Element) || isRemapadElement(target)) return null;

    let candidate = target;
    for (let depth = 0; candidate && depth < 6; depth += 1, candidate = candidate.parentElement) {
      if (candidate.id || candidate.hasAttribute('data-uia') || candidate.hasAttribute('data-testid') ||
          candidate.hasAttribute('data-test') || candidate.hasAttribute('aria-label')) {
        return candidate;
      }
    }
    return target;
  }

  function highlightQuickMapCandidate(target) {
    if (quickMapHighlightedElement === target) return;
    quickMapHighlightedElement?.classList.remove('remapad-picker-target');
    quickMapHighlightedElement = target;
    quickMapHighlightedElement?.classList.add('remapad-picker-target');
  }

  function getStableSelector(el) {
    if (!(el instanceof Element) || el === document.body || el === document.documentElement) return null;

    if (el.id) {
      const selector = `#${escapeCssIdentifier(el.id)}`;
      if (isUniqueSelector(selector, el)) return selector;
    }

    for (const attribute of ['data-uia', 'data-testid', 'data-test', 'aria-label']) {
      const value = el.getAttribute(attribute);
      if (!value) continue;
      const selector = `${el.localName}[${attribute}="${escapeCssString(value)}"]`;
      if (isUniqueSelector(selector, el)) return selector;
    }

    return getStructuralSelector(el);
  }

  function getStructuralSelector(el) {
    const parts = [];
    let node = el;

    for (let depth = 0; node && node !== document.body && depth < 6; depth += 1, node = node.parentElement) {
      const tag = node.localName;
      const siblings = Array.from(node.parentElement?.children || []).filter(sibling => sibling.localName === tag);
      const index = siblings.indexOf(node) + 1;
      if (!tag || index < 1) return null;

      parts.unshift(`${tag}:nth-of-type(${index})`);
      const selector = `body > ${parts.join(' > ')}`;
      if (isUniqueSelector(selector, el)) return selector;
    }

    return null;
  }

  function isUniqueSelector(selector, el) {
    try {
      const matches = document.querySelectorAll(selector);
      return matches.length === 1 && matches[0] === el;
    } catch (_) {
      return false;
    }
  }

  async function saveQuickMap() {
    if (!quickMapState || quickMapState.button === null || !quickMapState.action) return;

    const { action, button, selector } = quickMapState;
    const profileAction = settings.navigationMode && ['next_profile', 'prev_profile'].includes(action);
    if (!profileAction && (!selector || !['click', 'focus', 'hover'].includes(action))) return;
    const actionValue = profileAction ? action : `${action}_element:${selector}`;
    try {
      const effectiveProfile = getEffectiveProfile();
      const profileTemplate = effectiveProfile === activeProfile ? null : effectiveProfile;
      activeProfile = await settingsStore.saveButtonMapping(button, actionValue, profileTemplate);
      settings = settingsStore.getSettings();
      hudController?.update();
      closeQuickMap();
    } catch (error) {
      console.warn('[Remapad CS] Quick Map save failed:', error);
      quickMapState = { ...quickMapState, message: 'Unable to save this mapping. Please try again.' };
      renderQuickMap();
    }
  }

  // ─── Keyboard trigger helpers ──────────────────────────────────────────────

  function getEffectiveKeyboardTriggerMode() {
    const siteMode = settings.siteKeyboardTriggerModes?.[currentHostname];
    if (siteMode === 'focus' || siteMode === 'click' || siteMode === 'both' || siteMode === 'disabled') return siteMode;
    return settings.keyboardTriggerMode || 'both';
  }

  function getEffectiveKeyboardTriggerSelectors() {
    const siteSelectors = settings.siteKeyboardTriggerSelectors?.[currentHostname];
    if (Array.isArray(siteSelectors)) return siteSelectors;
    return settings.keyboardTriggerSelectors || [];
  }

  function matchesCustomTriggerSelector(el) {
    const selectors = getEffectiveKeyboardTriggerSelectors();
    if (!selectors.length) return false;
    for (const selector of selectors) {
      if (typeof selector !== 'string') continue;
      try {
        if (el.matches(selector)) return true;
      } catch (e) {
        console.warn('[Remapad CS] Invalid keyboard trigger selector:', selector, e);
      }
    }
    return false;
  }

  function isKeyboardTrigger(el) {
    if (!el) return false;
    if (typeof RemapadKeyboard !== 'undefined' && RemapadKeyboard.isEditableElement(el)) return true;
    return matchesCustomTriggerSelector(el);
  }

  function isKeyboardContextActive() {
    if (!settings.keyboardEnabled || typeof RemapadKeyboard === 'undefined') return false;
    return isSiteActive();
  }

  function maybeOpenKeyboard(el, x, y) {
    if (!isKeyboardContextActive()) return false;
    const mode = getEffectiveKeyboardTriggerMode();
    if (mode === 'disabled') return false;
    if (!isKeyboardTrigger(el)) return false;

    // Determine trigger source: click (cursor) or focus
    const isClickTrigger = x !== null && x !== undefined;
    if (isClickTrigger && mode !== 'click' && mode !== 'both') return false;
    if (!isClickTrigger && mode !== 'focus' && mode !== 'both') return false;

    // Prevent re-opening keyboard on the same element
    if (keyboardOpenTarget === el) return true;

    keyboardOpenTarget = el;
    resolveKeyboardLayout().then(layoutId => {
      if (keyboardOpenTarget !== el || !isKeyboardContextActive()) return;
      const glyphs = GLYPHS[resolveIconStyle()] || GLYPHS.playstation;
      const shortcutGlyphs = {
        confirm: glyphs['2'],
        cancel: glyphs['1'],
        backspace: glyphs['3']
      };
      RemapadKeyboard.open(el, {
        layoutId,
        layouts: settings.customKeyboardLayouts,
        shortcutGlyphs,
        onClose: (target, confirmed) => {
          keyboardOpenTarget = null;
          if (target) {
            keyboardIgnoreFocusTarget = target;
            keyboardIgnoreFocusUntil = Date.now() + 300;
          }
          if (target && confirmed && isClickTrigger) {
            domSimulator.simulateClickAt(target, x, y);
          }
        }
      });
    });
    return true;
  }

  function onKeyboardFocusIn(event) {
    const mode = getEffectiveKeyboardTriggerMode();
    if (mode !== 'focus' && mode !== 'both') return;
    const target = event.target;
    if (!target || target.closest('.remapad-keyboard-overlay')) return;
    if (target === keyboardIgnoreFocusTarget && Date.now() < keyboardIgnoreFocusUntil) return;
    maybeOpenKeyboard(target, null, null);
  }

  function setupKeyboardFocusTrigger() {
    if (keyboardFocusSetupDone) return;
    keyboardFocusSetupDone = true;
    document.addEventListener('focusin', onKeyboardFocusIn, true);
  }

  function removeKeyboardFocusTrigger() {
    if (!keyboardFocusSetupDone) return;
    document.removeEventListener('focusin', onKeyboardFocusIn, true);
    keyboardFocusSetupDone = false;
  }

  function resolveNavigatorLayout() {
    const raw = (navigator.language || '').toLowerCase().trim();
    if (!raw) return null;
    const base = raw.split(/[-_]/)[0];
    return RemapadLanguageDetector?.LANG_TO_LAYOUT?.[raw]
      || RemapadLanguageDetector?.LANG_TO_LAYOUT?.[base]
      || null;
  }

  async function resolveKeyboardLayout() {
    const siteLayout = settings.siteKeyboardLayouts?.[currentHostname];
    if (siteLayout && siteLayout !== 'auto') return siteLayout;

    if (settings.keyboardAutoDetect) {
      const layout = resolveNavigatorLayout();
      if (layout) return layout;
    }

    return settings.keyboardLayout || 'qwerty';
  }

  function activateElementAsClick(el, x, y) {
    if (!isSiteActive()) return;
    const mode = getEffectiveKeyboardTriggerMode();
    if (mode === 'click' || mode === 'both') {
      if (maybeOpenKeyboard(el, x, y)) return;
    }
    // A page may handle the simulated click itself. In Navigation Mode, never
    // toggle an unrelated video just because it is the only one on the page.
    const videoTarget = settings.navigationMode && el instanceof HTMLVideoElement;
    const wasPaused = videoTarget && el.paused;
    domSimulator.ensureWindowFocus();
    domSimulator.simulateClickAt(el, x, y);
    simulateKeyboardActivate(el);
    if (settings.navigationMode) {
      if (videoTarget && el.paused === wasPaused) domSimulator.toggleMediaElement(el);
      return;
    }
    const video = domSimulator.findVideoUnderPoint(x, y, cursorController.getElements());
    if (video) {
      autoplayService.checkAutoplayAndWarn(() => domSimulator.toggleMediaElement(video), overlayStyles.inject);
    }
  }

  function simulateKeyboardActivate(el) {
    if (el.focus && typeof el.focus === 'function' && el.tabIndex !== -1) {
      focusElement(el);
    }
    const keyOpts = {
      bubbles: true,
      cancelable: true,
      view: window,
      key: 'Enter',
      code: 'Enter',
      keyCode: 13,
      which: 13,
      composed: true
    };
    el.dispatchEvent(new KeyboardEvent('keydown', keyOpts));
    el.dispatchEvent(new KeyboardEvent('keyup', keyOpts));
  }

  // ─── Aggregate teardown ─────────────────────────────────────────────────────

  function stopGamepadPolling() {
    if (pollInterval) {
      clearInterval(pollInterval);
      pollInterval = null;
    }
    if (gamepadEventListenersAttached) {
      window.removeEventListener('gamepadconnected', onGamepadConnect);
      window.removeEventListener('gamepaddisconnected', onGamepadDisconnect);
      gamepadEventListenersAttached = false;
    }
    Object.values(axisTimers).forEach(timer => clearTimeout(timer));
    axisTimers = {};
    axisRepeatCounts = { left: 0, right: 0 };
    axisLastDirections = { left: null, right: null };
    prevButtonStates = [];
    gamepadConnected = false;
    activeGamepadIndex = null;
    activeGamepadId = null;
    activeControllerStyle = null;
    gamepadSnapshots.clear();
  }

  function onPageHide() {
    closeQuickMap();
    stopModalFocusObserver();
    resetNavigationState();
  }

  function onPageResize() {
    cursorController?.handleResize();
  }

  function onRuntimeMessage(msg, _sender, sendResponse) {
    if (!isSiteActive()) return false;

    if (msg?.type === 'COUNT_SELECTORS') {
      const { containerSelector, itemSelector, searchTriggerSelector, searchInputSelector } = msg;
      let containerCount = 0;
      let itemCount = 0;
      let searchTriggerCount = 0;
      let searchInputCount = 0;
      let error = null;
      try {
        const containers = containerSelector
          ? Array.from(document.querySelectorAll(containerSelector))
          : [];
        containerCount = containers.filter(el => isVisibleElement(el)).length;
        if (containerSelector && itemSelector) {
          containers.forEach(c => {
            itemCount += Array.from(c.querySelectorAll(itemSelector)).filter(el => isVisibleElement(el)).length;
          });
        }
        if (searchTriggerSelector) {
          searchTriggerCount = Array.from(document.querySelectorAll(searchTriggerSelector))
            .filter(el => isVisibleElement(el)).length;
        }
        if (searchInputSelector) {
          searchInputCount = Array.from(document.querySelectorAll(searchInputSelector))
            .filter(el => isVisibleElement(el)).length;
        }
      } catch (e) {
        error = e.message;
      }
      sendResponse({ containerCount, itemCount, searchTriggerCount, searchInputCount, error });
      return true;
    }

    if (msg?.type === 'GET_AUTOPLAY_STATUS') {
      autoplayService.checkAutoplayPolicy().then(status => {
        sendResponse({ status });
      });
      return true;
    }
    return false;
  }

  function setupActivePageListeners() {
    setupKeyboardFocusTrigger();
    if (activePageListenersAttached) return;
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('resize', onPageResize);
    api.runtime.onMessage.addListener(onRuntimeMessage);
    activePageListenersAttached = true;
  }

  function removeActivePageListeners() {
    removeKeyboardFocusTrigger();
    if (!activePageListenersAttached) return;
    window.removeEventListener('pagehide', onPageHide);
    window.removeEventListener('resize', onPageResize);
    api.runtime.onMessage.removeListener(onRuntimeMessage);
    activePageListenersAttached = false;
  }

  // Passthrough keeps shortcut polling. Clearing the active flag lets the
  // page read native pads and receive connection events, including through
  // listeners registered before switching profiles.
  function removeHUD(stopPolling = true) {
    autoplayService.silenceActivation();
    tutorialController?.close({ remember: false });
    closeQuickMap();
    stopModalFocusObserver();
    if (typeof RemapadKeyboard !== 'undefined' && RemapadKeyboard.isOpen()) {
      RemapadKeyboard.close(false);
    }
    keyboardOpenTarget = null;
    removeActivePageListeners();
    document.documentElement.removeAttribute('data-remapad-active');
    document.dispatchEvent(new CustomEvent(stopPolling ? 'remapad:deactivate' : 'remapad:passthrough'));
    resetNavigationState();
    cursorController?.remove();
    hudController?.remove();
    overlayStyles.remove();
    document.getElementById('remapad-autoplay-warning')?.remove();
    if (stopPolling) stopGamepadPolling();
  }

  function switchNavigationProfile(direction) {
    if (!settings.navigationMode || modeSwitchPending || modeNeutral) return;
    resetModeInput();
    modeSwitchPending = true;
    api.runtime.sendMessage({ type: 'SWITCH_NAVIGATION_PROFILE', direction })
      .then(async response => {
        if (!response?.success) throw new Error(response?.error || 'Unable to switch profiles.');
        await init();
        if (settings.navigationMode) showRuntimeError('Active profile: ' + settings.navigationProfileName);
      })
      .catch(showRuntimeError)
      .finally(() => { modeSwitchPending = false; });
  }

  function resetModeInput() {
    prevButtonStates.forEach((pressed, id) => { if (pressed) onButtonRelease(id); });
    prevButtonStates = [];
    modeNeutral = true;
    chordDetector.reset(true);
    Object.values(axisTimers).forEach(timer => clearTimeout(timer));
    axisTimers = {};
    axisRepeatCounts = { left: 0, right: 0 };
    axisLastDirections = { left: null, right: null };
    cursorController?.hide('left');
    cursorController?.hide('right');
  }

  function showRuntimeError(error) {
    if (!isSiteEnabled()) return;
    let status = document.getElementById('remapad-runtime-status');
    if (!status) { status = document.createElement('div'); status.id = 'remapad-runtime-status'; status.setAttribute('role', 'status'); status.style.cssText = 'position:fixed;bottom:90px;left:20px;z-index:2147483647;background:#222;color:white;padding:12px;border-radius:8px;pointer-events:none'; document.documentElement.append(status); }
    status.textContent = error?.message || String(error);
    setTimeout(() => status.remove(), 6000);
  }
  function deactivatePage() {
    ++initGeneration;
    siteMappingActive = false;
    resetModeInput();
    removeHUD(true);
    document.getElementById('remapad-runtime-status')?.remove();
  }

  document.addEventListener('remapad:runtime-error', event => showRuntimeError(event.detail));
  api.runtime.onMessage.addListener((message, _sender, respond) => {
    if (message?.type === 'GET_REMAPAD_STATUS') {
      const active = isSiteEnabled();
      respond({
        active,
        gamepadPassthrough: active && isGamepadPassthrough(),
        profileCount: settings.navigationMode ? settings.navigationProfileSet.profiles.length : 0
      });
      return false;
    }
    if (message?.type !== 'REMAPAD_RUNTIME_STATUS') return;
    if (!message.active) deactivatePage();
    else init();
  });
  window.addEventListener('blur', () => { if (settings.navigationMode) resetModeInput(); });
  window.addEventListener('focus', maybeOfferMappingMigration);

  // ─── Boot ───────────────────────────────────────────────────────────────────

  init();
})();
