/** Global sound controls save immediately, independently of the mapping editor. */
(function (global) {
  'use strict';

  function bind({ api, dom, showToast }) {
    const { notificationSettings, playNotificationSound } = global.RemapadCS.Utils;
    const keys = Object.keys(notificationSettings());
    const toggle = dom.muteActivationToggle;
    const preset = dom.notificationSoundSelect;
    const volume = dom.notificationVolumeSlider;
    let readVersion = 0;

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
        preset.value = settings.notificationSound;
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
      playNotificationSound(preset.value, { volume: Number(volume.value) / 100 })
        .catch(() => showToast('Could not play the sound preview.'));
    }

    toggle.addEventListener('change', () => save({ muteActivation: !toggle.checked }));
    preset.addEventListener('change', () => {
      save({ notificationSound: preset.value });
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
