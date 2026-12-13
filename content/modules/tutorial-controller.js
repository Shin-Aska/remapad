/**
 * Remapad — Injected Site Tutorial
 * A small, mapping-aware onboarding dialog. It is shown once across all sites and
 * consumes controller input while open so tutorial navigation cannot also act
 * on the underlying site.
 */

(function (global) {
  'use strict';

  // Bump when onboarding content changes so existing users see the revised
  // guidance once.
  const TUTORIAL_VERSION = 3;
  const STORAGE_KEY = 'siteTutorialVersion';
  const OUTCOME_STORAGE_KEY = 'siteTutorialOutcome';
  const LEGACY_STORAGE_KEY = 'siteTutorialVersions';
  const CONTROL_EVENTS = ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click', 'input', 'change'];
  const ACTIVATION_SOUND_OPTIONS = [
    { value: '__muted__', label: 'No notification (Muted)' },
    { value: 'access_point', label: 'Access Point' },
    { value: 'protocol', label: 'Protocol Notification' },
    { value: 'probe', label: 'Probe Triad' },
    { value: 'chime', label: 'Sparkling Chime' },
    { value: 'coin', label: 'Retro Arcade Coin' },
    { value: 'success', label: 'Victory Flourish' },
    { value: 'click', label: 'Tactile Click' },
    { value: 'alert', label: 'Warning Alert' },
    { value: 'pop', label: 'Bubble Pop' }
  ];

  function hasSeenTutorial(version, legacyVersions) {
    return version >= TUTORIAL_VERSION ||
      Object.values(legacyVersions || {}).some(value => value >= TUTORIAL_VERSION);
  }

  function create({ api, hostname, constants, utils, overlayStyles, callbacks }) {
    const { GLYPHS, ACTION_LABELS } = constants;
    let tutorialElement = null;
    let activeStep = 0;
    let restoreFocusElement = null;
    let showCheckPromise = null;
    let progressRevision = 0;
    let closePromise = null;
    let showUsageChoice = false;
    let openingSetup = false;

    function isVisible() {
      return Boolean(tutorialElement);
    }

    function getGlyph(button) {
      const glyphs = GLYPHS[callbacks.getIconStyle()] || GLYPHS.playstation;
      return glyphs[String(button)] || String(button);
    }

    function findMappedButton(action) {
      const profile = callbacks.getActiveProfile();
      return Object.keys(profile).find(button => profile[button] === action);
    }

    function formatActionLabel(action) {
      if (!action || action === 'none') return 'Unmapped';
      if (action.startsWith('click_element:')) return 'Select page control';
      if (action.startsWith('hover_element:')) return 'Hover page control';
      if (action.startsWith('focus_element:')) return 'Focus page control';
      if (action.startsWith('press_key:')) return `Key: ${action.substring('press_key:'.length)}`;
      if (action.startsWith('dom_action:')) return 'Custom page action';
      return ACTION_LABELS[action] || action.replaceAll('_', ' ');
    }

    function getStickMode(stickName) {
      const config = callbacks.getSettings().navSettings?.[stickName];
      if (!config?.enabled || config.mode === 'disabled') return 'disabled';
      const labels = {
        cursor: 'virtual cursor',
        navigate: 'page navigation',
        scroll: 'scrolling'
      };
      return labels[config.mode] || config.mode;
    }

    function getControllerName() {
      const names = {
        xbox: 'Xbox',
        playstation: 'PlayStation',
        nintendo: 'Nintendo',
        steamdeck: 'Steam Deck',
        retro8bitdo: '8BitDo FC30/NES30',
        n64: 'N64'
      };
      const style = callbacks.getControllerStyle?.() || callbacks.getIconStyle();
      return names[style] || 'your';
    }

    function buildSteps() {
      const guideButton = findMappedButton('toggle_hud');
      const guideGlyph = getGlyph(guideButton ?? 9);
      const leftMode = getStickMode('leftStick');
      const rightMode = getStickMode('rightStick');
      const controllerName = getControllerName();
      const compactRetro = (callbacks.getControllerStyle?.() || callbacks.getIconStyle()) === 'retro8bitdo';

      return [
        {
          eyebrow: 'How navigation works',
          title: compactRetro ? 'The D-pad is your navigation control' : 'Two thumbsticks, two simple jobs',
          body: compactRetro
            ? `The FC30/NES30 reports its D-pad through the left analog axes, so Remapad uses it for ${leftMode}. Its directions remain navigation input instead of mappable buttons.`
            : `By default, the left thumbstick moves a virtual cursor and the right thumbstick scrolls. On this site they are currently set to ${leftMode} and ${rightMode}. You can adjust their mode, cursor speed, and deadzone in Remapad’s navigation settings.`
        },
        {
          eyebrow: 'Current site mapping',
          title: `Select what you want on ${hostname}`,
          body: `These are the four face-button actions in this site’s active mapping. The labels below use the detected ${controllerName} layout.`
        },
        {
          eyebrow: 'Controller layouts',
          title: 'Different symbols, same button positions',
          body: compactRetro
            ? 'Remapad detected the original FC30/NES30 compact layout, including its legacy face-button slots. Other controllers keep their usual Xbox, PlayStation, or Nintendo symbols.'
            : 'Remapad detects the connected controller and swaps the guide symbols automatically. Xbox uses A/B/X/Y, PlayStation uses ✕/○/□/△, and Nintendo uses B/A/Y/X.'
        },
        {
          eyebrow: 'Review or edit',
          title: 'Open the Navigation Guide',
          body: compactRetro && guideButton === undefined
            ? 'The compact default uses every practical physical button, so the Navigation Guide is left unmapped. Open Remapad from the extension menu whenever you want to review or edit this site.'
            : guideButton !== undefined
            ? `Press ${guideGlyph} (Start/Menu) to open this site’s Navigation Guide, press D-pad Left twice to highlight Edit, then press ${getGlyph(0)} to select it.`
            : `This site does not currently have Navigation Guide mapped. Open Remapad from the extension menu and assign it to ${getGlyph(9)} (Start/Menu), then highlight Edit in the guide.`
        },
        {
          eyebrow: 'Activation notification',
          title: 'Choose an optional activation sound',
          body: 'Sound is off by default. Choose a chime to hear when Remapad loads on an active site. You can change it later under Miscellaneous Options → Play probe sound on activation.',
          visualClass: 'remapad-tutorial-visual--activation',
          activation: true,
          previewButton: compactRetro ? 3 : 2
        },
        ...(showUsageChoice ? [{
          eyebrow: 'Browser setup',
          title: 'How do you want to use Remapad?',
          chooseUsage: true
        }] : [])
      ];
    }

    function appendLabeledValue(parent, wrapperTag, valueTag, value, label) {
      const wrapper = document.createElement(wrapperTag);
      const valueElement = document.createElement(valueTag);
      valueElement.textContent = value;
      const labelElement = document.createElement('small');
      labelElement.textContent = label;
      wrapper.append(valueElement, labelElement);
      parent.appendChild(wrapper);
    }

    function renderStepVisual(stepIndex, visual) {
      visual.replaceChildren();
      if (stepIndex === 0) {
        if ((callbacks.getControllerStyle?.() || callbacks.getIconStyle()) === 'retro8bitdo') {
          const dpad = document.createElement('div');
          dpad.className = 'remapad-tutorial-dpad';
          dpad.setAttribute('aria-label', 'D-pad reported as analog axes');
          for (const glyph of ['↑', '←', '•', '→', '↓']) {
            const direction = document.createElement('i');
            direction.textContent = glyph;
            dpad.appendChild(direction);
          }
          visual.appendChild(dpad);
          return;
        }
        const sticks = document.createElement('div');
        sticks.className = 'remapad-tutorial-sticks';
        sticks.setAttribute('aria-label', 'Thumbstick controls');
        for (const [glyph, label] of [['LS', 'Virtual cursor'], ['RS', 'Scroll']]) {
          const stick = document.createElement('span');
          const glyphElement = document.createElement('i');
          glyphElement.textContent = glyph;
          const labelElement = document.createElement('strong');
          labelElement.textContent = label;
          stick.append(glyphElement, labelElement);
          sticks.appendChild(stick);
        }
        visual.appendChild(sticks);
      } else if (stepIndex === 1) {
        const mappings = document.createElement('div');
        mappings.className = 'remapad-tutorial-mappings';
        const profile = callbacks.getActiveProfile();
        const faceButtons = (callbacks.getControllerStyle?.() || callbacks.getIconStyle()) === 'retro8bitdo'
          ? ['0', '1', '3', '4']
          : ['0', '1', '2', '3'];
        for (const button of faceButtons) {
          const mapping = document.createElement('div');
          mapping.className = 'remapad-tutorial-mapping';
          const key = document.createElement('kbd');
          key.textContent = getGlyph(button);
          const label = document.createElement('span');
          label.textContent = formatActionLabel(profile[button]);
          mapping.append(key, label);
          mappings.appendChild(mapping);
        }
        visual.appendChild(mappings);
      } else if (stepIndex === 2) {
        const layouts = document.createElement('div');
        layouts.className = 'remapad-tutorial-layouts';
        layouts.setAttribute('aria-label', 'Controller face-button layouts');
        const compactRetro = (callbacks.getControllerStyle?.() || callbacks.getIconStyle()) === 'retro8bitdo';
        const layoutRows = compactRetro
          ? [
            ['Xbox', ['A', 'B', 'X', 'Y']],
            ['PlayStation', ['✕', '○', '□', '△']],
            ['FC30/NES30', ['B', 'A', 'X', 'Y']]
          ]
          : [
            ['Xbox', ['A', 'B', 'X', 'Y']],
            ['PlayStation', ['✕', '○', '□', '△']],
            ['Nintendo', ['B', 'A', 'Y', 'X']]
          ];
        for (const [name, glyphs] of layoutRows) {
          const row = document.createElement('span');
          const heading = document.createElement('strong');
          heading.textContent = name;
          row.appendChild(heading);
          glyphs.forEach(glyph => {
            const item = document.createElement('i');
            item.textContent = glyph;
            row.appendChild(item);
          });
          layouts.appendChild(row);
        }
        visual.appendChild(layouts);
      } else if (stepIndex === 3) {
        const flow = document.createElement('div');
        flow.className = 'remapad-tutorial-edit-flow';
        flow.setAttribute('aria-label', 'Open guide, highlight Edit, and confirm');
        const guideButton = findMappedButton('toggle_hud');
        if ((callbacks.getControllerStyle?.() || callbacks.getIconStyle()) === 'retro8bitdo' && guideButton === undefined) {
          appendLabeledValue(flow, 'span', 'kbd', 'EXT', 'Open Remapad');
          visual.appendChild(flow);
          return;
        }
        appendLabeledValue(flow, 'span', 'kbd', getGlyph(guideButton ?? 9), 'Open guide');
        const firstArrow = document.createElement('b');
        firstArrow.textContent = '→';
        flow.appendChild(firstArrow);
        appendLabeledValue(flow, 'span', 'kbd', '← ×2', 'Highlight Edit');
        const secondArrow = document.createElement('b');
        secondArrow.textContent = '→';
        flow.appendChild(secondArrow);
        appendLabeledValue(flow, 'span', 'kbd', getGlyph(0), 'Confirm');
        visual.appendChild(flow);
      } else {
        const activation = document.createElement('div');
        activation.className = 'remapad-tutorial-activation';
        const soundLabel = document.createElement('label');
        const soundText = document.createElement('span');
        soundText.textContent = 'Activation sound';
        const select = document.createElement('select');
        select.dataset.remapadActivationSound = '';
        ACTIVATION_SOUND_OPTIONS.forEach(option => {
          const item = document.createElement('option');
          item.value = option.value;
          item.textContent = option.label;
          select.appendChild(item);
        });
        soundLabel.append(soundText, select);

        const row = document.createElement('div');
        row.className = 'remapad-tutorial-activation-row';
        const preview = document.createElement('button');
        preview.type = 'button';
        preview.dataset.remapadActivationPreview = '';
        preview.textContent = '▶ Preview';
        const volumeLabel = document.createElement('label');
        const volumeText = document.createElement('span');
        volumeText.append(document.createTextNode('Volume '));
        const output = document.createElement('output');
        output.dataset.remapadActivationVolumeOutput = '';
        volumeText.appendChild(output);
        const slider = document.createElement('input');
        slider.type = 'range';
        slider.min = '0';
        slider.max = '100';
        slider.dataset.remapadActivationVolume = '';
        volumeLabel.append(volumeText, slider);
        row.append(preview, volumeLabel);

        const status = document.createElement('p');
        status.className = 'remapad-tutorial-activation-status';
        status.dataset.remapadActivationStatus = '';
        status.setAttribute('role', 'status');
        status.setAttribute('aria-live', 'polite');
        activation.append(soundLabel, row, status);
        visual.appendChild(activation);
        syncActivationControls();
      }
    }

    function renderUsageChoices(before) {
      const group = document.createElement('div');
      group.className = 'remapad-tutorial-usage';
      for (const [value, title, detail] of [
        ['site', 'Control mapped websites', 'Control playback and navigate sites like Netflix and Prime Video.'],
        ['browser', 'Navigate the browser', 'Switch tabs and open websites with your controller. Requires all-sites access.']
      ]) {
        const choice = document.createElement('button');
        choice.type = 'button';
        choice.dataset.remapadUsage = value;
        const label = document.createElement('strong');
        label.textContent = title;
        const description = document.createElement('span');
        description.textContent = detail;
        choice.append(label, description);
        group.appendChild(choice);
      }
      const status = document.createElement('p');
      status.dataset.remapadUsageStatus = '';
      status.setAttribute('role', 'status');
      group.appendChild(status);
      before.before(group);
    }

    function render() {
      if (!tutorialElement) return;
      const steps = buildSteps();
      const step = steps[activeStep];
      RemapadDOM.replaceStaticChildren(tutorialElement, `
        <div class="remapad-tutorial-card">
          <button type="button" class="remapad-tutorial-skip" data-remapad-tutorial-close>Skip</button>
          <div class="remapad-tutorial-visual"></div>
          <p class="remapad-tutorial-eyebrow"></p>
          <h2 id="remapad-tutorial-title"></h2>
          <p class="remapad-tutorial-copy"></p>
          <div class="remapad-tutorial-controls">
            <button type="button" class="remapad-tutorial-back" data-remapad-tutorial-prev>Back</button>
            <div class="remapad-tutorial-dots"></div>
            <button type="button" class="remapad-tutorial-next" data-remapad-tutorial-next></button>
          </div>
          <p class="remapad-tutorial-gamepad-hint"></p>
        </div>`);

      const visual = tutorialElement.querySelector('.remapad-tutorial-visual');
      const copy = tutorialElement.querySelector('.remapad-tutorial-copy');
      const next = tutorialElement.querySelector('[data-remapad-tutorial-next]');
      if (step.chooseUsage) {
        tutorialElement.querySelector('.remapad-tutorial-card').classList.add('remapad-tutorial-card--usage');
        visual.remove();
        copy.remove();
        renderUsageChoices(tutorialElement.querySelector('.remapad-tutorial-controls'));
        next.hidden = true;
      } else {
        if (step.visualClass) visual.classList.add(step.visualClass);
        renderStepVisual(activeStep, visual);
        copy.textContent = step.body;
      }
      tutorialElement.querySelector('.remapad-tutorial-eyebrow').textContent = `${step.eyebrow} · ${activeStep + 1}/${steps.length}`;
      tutorialElement.querySelector('#remapad-tutorial-title').textContent = step.title;
      tutorialElement.querySelector('[data-remapad-tutorial-prev]').disabled = activeStep === 0;
      next.textContent = activeStep === steps.length - 1 ? 'Done' : 'Next';
      const dpadHint = step.chooseUsage ? 'D-pad ↑ ↓ to choose · ← back'
        : step.activation ? `D-pad ↑ ↓ sound · ${getGlyph(step.previewButton)} preview` : 'D-pad ← → to browse';
      tutorialElement.querySelector('.remapad-tutorial-gamepad-hint').textContent = `${dpadHint} · ${getGlyph(0)} confirm · ${getGlyph(1)} close`;

      const dots = tutorialElement.querySelector('.remapad-tutorial-dots');
      steps.forEach((_, index) => {
        const dot = document.createElement('button');
        dot.type = 'button';
        dot.className = `remapad-tutorial-dot${index === activeStep ? ' active' : ''}`;
        dot.dataset.remapadTutorialStep = String(index);
        dot.setAttribute('aria-label', `Go to tutorial step ${index + 1}`);
        if (index === activeStep) dot.setAttribute('aria-current', 'step');
        dots.appendChild(dot);
      });

      (step.chooseUsage ? tutorialElement.querySelector('[data-remapad-usage]') : next).focus({ preventScroll: true });
    }

    function setActivationStatus(message) {
      const status = tutorialElement?.querySelector('[data-remapad-activation-status]');
      if (status) status.textContent = message;
    }

    function syncActivationControls() {
      const select = tutorialElement?.querySelector('[data-remapad-activation-sound]');
      if (!select) return;
      const settings = utils.notificationSettings(callbacks.getSettings());
      select.value = settings.muteActivation ? '__muted__' : settings.notificationSound;
      tutorialElement.querySelector('[data-remapad-activation-preview]').disabled = settings.muteActivation;
      tutorialElement.querySelector('[data-remapad-activation-volume]').value = settings.notificationVolume;
      tutorialElement.querySelector('[data-remapad-activation-volume-output]').textContent = settings.notificationVolume + '%';
      setActivationStatus(settings.muteActivation
        ? 'Activation notification is muted.'
        : 'This choice applies to every mapped website.');
    }

    function onStorageChanged(changes) {
      if (hasSeenTutorial(changes[STORAGE_KEY]?.newValue, changes[LEGACY_STORAGE_KEY]?.newValue)) {
        // A different tab may finish while our progress read is still pending.
        ++progressRevision;
        close({ remember: false });
      }
      if (changes.muteActivation || changes.notificationSound || changes.notificationVolume) {
        const settings = callbacks.getSettings();
        for (const key of ['muteActivation', 'notificationSound', 'notificationVolume']) {
          if (changes[key]) settings[key] = changes[key].newValue;
        }
        Object.assign(settings, utils.notificationSettings(settings));
        syncActivationControls();
      }
    }

    async function saveActivationSettings(choice, volume) {
      const currentSettings = callbacks.getSettings();
      const patch = {};
      if (choice !== undefined) {
        patch.muteActivation = choice === '__muted__';
        if (choice !== '__muted__') patch.notificationSound = choice;
      }
      if (volume !== undefined) {
        patch.notificationVolume = Math.max(0, Math.min(100, volume));
      }
      try {
        await api.storage.local.set(patch);
        setActivationStatus((patch.muteActivation ?? currentSettings.muteActivation)
          ? 'No notification selected. Activation sound is now muted.'
          : 'Activation notification saved globally.');
      } catch (error) {
        console.warn('[Remapad CS] Unable to save activation notification:', error);
        syncActivationControls();
        setActivationStatus('Could not save that choice. Try again in Settings.');
      }
    }

    function previewActivationSound() {
      const choice = tutorialElement.querySelector('[data-remapad-activation-sound]').value;
      if (choice === '__muted__') {
        setActivationStatus('Choose a sound before previewing.');
        return;
      }
      setActivationStatus('Playing preview…');
      const volume = Number(tutorialElement.querySelector('[data-remapad-activation-volume]').value);
      utils.playNotificationSound(choice, { volume: volume / 100 }).then(() => {
        setActivationStatus('Preview played. This choice applies globally.');
      }).catch(error => {
        console.warn('[Remapad CS] Unable to preview activation notification:', error);
        setActivationStatus('Your browser blocked the preview, but the setting was saved.');
      });
    }

    function cycleActivationChoice(direction) {
      const select = tutorialElement?.querySelector('[data-remapad-activation-sound]');
      if (!select) return;
      const currentIndex = ACTIVATION_SOUND_OPTIONS.findIndex(option => option.value === select.value);
      const nextIndex = (currentIndex + direction + ACTIVATION_SOUND_OPTIONS.length) % ACTIVATION_SOUND_OPTIONS.length;
      select.value = ACTIVATION_SOUND_OPTIONS[nextIndex].value;
      select.dispatchEvent(new Event('change', { bubbles: true }));
    }

    function move(direction) {
      if (!tutorialElement) return;
      const lastStep = buildSteps().length - 1;
      const nextStep = Math.max(0, Math.min(lastStep, activeStep + direction));
      if (nextStep === activeStep) return;
      activeStep = nextStep;
      render();
    }

    async function markSeen(outcome) {
      try {
        await api.storage.local.set({
          [STORAGE_KEY]: TUTORIAL_VERSION,
          [OUTCOME_STORAGE_KEY]: outcome
        });
      } catch (error) {
        console.warn('[Remapad CS] Unable to save tutorial progress:', error);
        callbacks.showRuntimeError('Could not save tutorial progress. The tutorial may appear again.');
      }
    }

    async function close({ remember = true, outcome = 'skipped' } = {}) {
      if (!tutorialElement) return;
      if (remember) {
        if (closePromise) return closePromise;
        tutorialElement.setAttribute('aria-busy', 'true');
        const actionButton = tutorialElement.querySelector(
          outcome === 'skipped'
            ? '[data-remapad-tutorial-close]'
            : '[data-remapad-tutorial-next]'
        );
        if (actionButton) {
          actionButton.disabled = true;
          actionButton.textContent = outcome === 'skipped' ? 'Skipping…' : 'Saving…';
        }
        closePromise = markSeen(outcome);
        await closePromise;
        closePromise = null;
        if (!tutorialElement) return;
      }
      for (const type of CONTROL_EVENTS) global.removeEventListener(type, onControlEvent, true);
      document.removeEventListener('keydown', onKeyDown, true);
      tutorialElement.remove();
      tutorialElement = null;
      const focusTarget = restoreFocusElement;
      restoreFocusElement = null;
      if (focusTarget?.isConnected) focusTarget.focus?.({ preventScroll: true });
    }

    function finishOrAdvance() {
      const steps = buildSteps();
      if (activeStep < steps.length - 1) {
        move(1);
      } else if (!steps[activeStep].chooseUsage) {
        close({ outcome: 'completed' });
      }
    }

    function moveUsageFocus(direction) {
      const choices = [...tutorialElement.querySelectorAll('[data-remapad-usage]')];
      const current = choices.indexOf(document.activeElement);
      const index = current < 0 ? 0 : (current + direction + choices.length) % choices.length;
      choices[index]?.focus();
    }

    async function openNavigationSetup() {
      const dialog = tutorialElement;
      const status = dialog.querySelector('[data-remapad-usage-status]');
      openingSetup = true;
      dialog.setAttribute('aria-busy', 'true');
      status.textContent = 'Opening Navigation Mode setup…';
      try {
        const response = await api.runtime.sendMessage({ type: 'OPEN_NAVIGATION_MODE_SETUP' });
        if (!response?.success) throw new Error(response?.error || 'Could not open Navigation Mode setup. Try again.');
        if (tutorialElement === dialog) await close({ outcome: 'completed' });
      } catch (error) {
        status.textContent = error.message;
      } finally {
        openingSetup = false;
        dialog.removeAttribute('aria-busy');
      }
    }

    function onControlEvent(event) {
      const control = event.target.closest?.('button, select, input, label');
      if (!control || !tutorialElement?.contains(control)) return;
      // A page can cancel the press that opens a native select or starts a
      // slider drag. Keep those events local without cancelling their defaults.
      event.stopImmediatePropagation();
      if (control.disabled || openingSetup || closePromise) return;
      if (event.type === 'click' && control.tagName === 'BUTTON') onButtonClick(control);
      else if (event.type === 'change') onChange(event);
      else if (event.type === 'input') onInput(event);
    }

    function onButtonClick(button) {
      if (button.dataset.remapadUsage === 'site') {
        close({ outcome: 'completed' });
      } else if (button.dataset.remapadUsage === 'browser') {
        openNavigationSetup();
      } else if (button.hasAttribute('data-remapad-tutorial-close')) {
        close();
      } else if (button.hasAttribute('data-remapad-tutorial-next')) {
        finishOrAdvance();
      } else if (button.hasAttribute('data-remapad-tutorial-prev')) {
        move(-1);
      } else if (button.hasAttribute('data-remapad-activation-preview')) {
        previewActivationSound();
      } else if (button.hasAttribute('data-remapad-tutorial-step')) {
        activeStep = Number(button.dataset.remapadTutorialStep);
        render();
      }
    }

    function onChange(event) {
      if (event.target.matches('[data-remapad-activation-sound]')) {
        const choice = event.target.value;
        const previewButton = tutorialElement?.querySelector('[data-remapad-activation-preview]');
        if (previewButton) previewButton.disabled = choice === '__muted__';
        saveActivationSettings(choice);
      } else if (event.target.matches('[data-remapad-activation-volume]')) {
        saveActivationSettings(undefined, Number(event.target.value));
      }
    }

    function onInput(event) {
      if (!event.target.matches('[data-remapad-activation-volume]')) return;
      const output = tutorialElement?.querySelector('[data-remapad-activation-volume-output]');
      if (output) output.textContent = `${event.target.value}%`;
    }

    function onKeyDown(event) {
      if (!tutorialElement) return;
      const handledKeys = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Enter', ' ', 'Escape'];
      if (!handledKeys.includes(event.key)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (openingSetup || closePromise) return;
      const step = buildSteps()[activeStep];
      if (step.chooseUsage) {
        if (event.key === 'ArrowUp' || event.key === 'ArrowDown') moveUsageFocus(event.key === 'ArrowUp' ? -1 : 1);
        else if (event.key === 'ArrowLeft') move(-1);
        else if (event.key === 'Escape') close();
        else if (event.key === 'Enter' || event.key === ' ') {
          const button = event.target.closest('button');
          if (tutorialElement.contains(button)) button.click();
        }
        return;
      }
      if (event.target.matches('[data-remapad-activation-sound]') &&
          (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
        cycleActivationChoice(event.key === 'ArrowUp' ? -1 : 1);
        return;
      }
      if (event.target.matches('[data-remapad-activation-volume]') &&
          event.key.startsWith('Arrow')) {
        const direction = event.key === 'ArrowDown' || event.key === 'ArrowLeft' ? -1 : 1;
        event.target.value = String(Math.max(0, Math.min(100, Number(event.target.value) + direction * 5)));
        event.target.dispatchEvent(new Event('input', { bubbles: true }));
        event.target.dispatchEvent(new Event('change', { bubbles: true }));
        return;
      }
      if (step.activation && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
        cycleActivationChoice(event.key === 'ArrowUp' ? -1 : 1);
        return;
      }
      if (step.activation && (event.key === 'Enter' || event.key === ' ') &&
          event.target.matches('[data-remapad-activation-preview]')) {
        if (!event.repeat) previewActivationSound();
        return;
      }
      if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') move(-1);
      else if (event.key === 'ArrowRight' || event.key === 'ArrowDown') move(1);
      else if (event.key === 'Escape') close();
      else finishOrAdvance();
    }

    function handleButtonPress(button) {
      if (!tutorialElement) return false;
      if (openingSetup || closePromise) return true;
      const step = buildSteps()[activeStep];
      if (step.chooseUsage) {
        if (button === 12 || button === 13) moveUsageFocus(button === 12 ? -1 : 1);
        else if (button === 14) move(-1);
        else if (button === 0 && document.activeElement?.matches('[data-remapad-usage]')) document.activeElement.click();
        else if (button === 1 || button === 9) close();
        return true;
      }
      if (step.activation && button === step.previewButton) previewActivationSound();
      else if (step.activation && button === 12) cycleActivationChoice(-1);
      else if (step.activation && button === 13) cycleActivationChoice(1);
      else if (button === 12 || button === 14) move(-1);
      else if (button === 13 || button === 15) move(1);
      else if (button === 0) finishOrAdvance();
      else if (button === 1 || button === 9) close();
      return true;
    }

    async function showIfNeeded() {
      if (tutorialElement || showCheckPromise || !callbacks.isSiteActive()) return;
      const revision = progressRevision;
      showCheckPromise = (async () => {
        try {
          const data = await api.storage.local.get([STORAGE_KEY, LEGACY_STORAGE_KEY]);
          if (revision !== progressRevision || !callbacks.isSiteActive() ||
              hasSeenTutorial(data[STORAGE_KEY], data[LEGACY_STORAGE_KEY])) return;

          overlayStyles.inject();
          restoreFocusElement = document.activeElement;
          showUsageChoice = !callbacks.getSettings().navigationMode;
          activeStep = 0;
          tutorialElement = document.createElement('div');
          tutorialElement.className = 'remapad-tutorial';
          tutorialElement.setAttribute('role', 'dialog');
          tutorialElement.setAttribute('aria-modal', 'true');
          tutorialElement.setAttribute('aria-labelledby', 'remapad-tutorial-title');
          document.body.appendChild(tutorialElement);
          for (const type of CONTROL_EVENTS) global.addEventListener(type, onControlEvent, true);
          document.addEventListener('keydown', onKeyDown, true);
          render();
        } catch (error) {
          console.warn('[Remapad CS] Unable to load tutorial progress:', error);
        } finally {
          showCheckPromise = null;
        }
      })();
      return showCheckPromise;
    }

    return {
      showIfNeeded,
      onStorageChanged,
      handleButtonPress,
      isVisible,
      close
    };
  }

  global.RemapadCS = global.RemapadCS || {};
  global.RemapadCS.TutorialController = { create };
})(typeof window !== 'undefined' ? window : globalThis);
