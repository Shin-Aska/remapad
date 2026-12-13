/** Global sound controls save immediately, independently of the mapping editor. */
(function (global) {
  'use strict';

  function bind({ api, dom, showToast }) {
    const { notificationSettings, playNotificationSound } = global.RemapadCS.Utils;
    const defaults = notificationSettings();
    const keys = Object.keys(defaults);
    const toggle = dom.muteActivationToggle;
    const preset = dom.notificationSoundSelect;
    const volume = dom.notificationVolumeSlider;
    let readVersion = 0;
    let sound = defaults.notificationSound;
    let previewOnly = false;

    function showPreset() {
      preset.value = toggle.checked || previewOnly ? sound : '__muted__';
      dom.testSoundBtn.disabled = preset.value === '__muted__';
    }

    function showVolume() {
      dom.notificationVolumeVal.textContent = volume.value + '%';
    }

    async function refresh() {
      const version = ++readVersion;
      try {
        const data = await api.storage.local.get(keys);
        if (version !== readVersion) return;
        const settings = notificationSettings(data);
        toggle.checked = !settings.muteActivation;
        // Keep a muted user's preview selection through its own storage update.
        if (toggle.checked || data.notificationSound !== sound) previewOnly = false;
        sound = settings.notificationSound;
        showPreset();
        volume.value = settings.notificationVolume;
        showVolume();
      } catch (error) {
        showToast('Could not load notification settings. ' + error.message);
      }
    }

    // A quick on/off can return to the original value before the first write
    // resolves. Send each edit, even when it matches the last loaded value.
    async function save(patch) {
      ++readVersion;
      try {
        await api.storage.local.set(patch);
      } catch (error) {
        showToast('Could not save notification settings. ' + error.message);
        await refresh();
      }
    }

    function preview() {
      if (preset.value === '__muted__') return;
      playNotificationSound(preset.value, { volume: Number(volume.value) / 100 })
        .catch(() => showToast('Could not play the sound preview.'));
    }

    function onToggle() {
      previewOnly = false;
      showPreset();
      save({ muteActivation: !toggle.checked });
    }

    toggle.addEventListener('change', onToggle);
    preset.addEventListener('change', () => {
      if (preset.value === '__muted__') {
        toggle.checked = false;
        onToggle();
        return;
      }
      sound = preset.value;
      previewOnly = !toggle.checked;
      showPreset();
      save({ notificationSound: sound });
      if (toggle.checked) preview();
    });
    volume.addEventListener('input', showVolume);
    volume.addEventListener('change', () => {
      save({ notificationVolume: Number(volume.value) });
      if (toggle.checked) preview();
    });
    dom.testSoundBtn.addEventListener('click', preview);
    api.storage.onChanged.addListener((changes, area) => {
      if (area === 'local' && keys.some(key => changes[key])) refresh();
    });
    return refresh();
  }

  global.RemapadOptions.NotificationSettings = { bind };
})(window);
