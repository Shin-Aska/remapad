# Notification settings and recurring alerts

[Issue #2](https://gitlab.com/ShinAska/remapad/-/work_items/2) describes settings
that appeared to revert and alerts that returned. The review omitted the affected
version, alert type and steps, so its exact cause remains unknown. Tests found
the following reproducible cases.

## Reproduction and fixes

1. **A rapid toggle lost the last edit in 1.0.5.** Start muted in Miscellaneous
   Options. Switch the activation sound on and immediately off, then reload
   Settings. The switch could come back on. This reproduced with two clicks in
   one event loop turn. The second edit matched the previous saved snapshot
   while the first write was pending. The controls now write each changed key
   directly. Saving a mapping leaves sound preferences alone.
2. **Open tabs showed old values in 1.0.4 and 1.0.5.** Open Settings and the
   activation step on two mapped tabs. Choose a preset, change the volume and
   mute in one tutorial. The other tabs still showed the old values until
   reload. All open controls now follow local storage changes.
3. **Skipped tours stayed visible in other tabs in both releases.** Open the
   same tour twice, then skip or finish one copy. The other copy could still
   record a different outcome. A saved completion now dismisses all copies of
   that tour, including one waiting for its initial storage read.
4. **A blocked-autoplay warning covered Skip.** In a 1280 × 720 Chromium
   viewport with restricted autoplay, open the website tutorial and try to
   click Skip on the sound step. The warning intercepted the click. When the
   tutorial is visible, Remapad defers the warning to a blocked playback
   attempt.

## Defaults and dismissal

The autoplay check can run before a person reaches the sound step. To avoid a
surprise chime, an absent `muteActivation` now means muted, including on upgrade.
An explicit `false` keeps sound enabled. The stored preset and volume survive
muting, including zero volume. A muted probe uses silent samples and zero
playback volume. **Preview** in Settings plays the chosen sound on request.

| Surface | When it can return |
| --- | --- |
| Website tutorial | Once per tutorial version across all mapped sites, or after a reset. A current or newer legacy per-site completion counts globally. |
| Settings tour | Once per Settings tour version, or after its own reset. |
| Activation chime | On a new active document when enabled, subject to browser playback policy. Tab switches and storage updates do not replay it. |
| Mapped-site autoplay warning | At most once per document. Dismiss it with the close button or wait seven seconds. |
| Browser Navigation Mode playback notice | Only when the browser denies a controller playback attempt. The four-second notice appears at most once per site per browser session, including across tabs and reloads. |
| Mapping migration offers | Each eligible offer is handled once. See [Browser Navigation Mode](../README.md#browser-navigation-mode). |
| Save messages and runtime errors | Temporary feedback for a specific action. Repeating the action can produce another message. |

## Validation

In Browser Navigation Mode, check that loading a restricted page and opening
the popup leave the page clear. Test Play/Pause, a direct video click with the
virtual cursor and a custom **Play / pause media** action. Only a `NotAllowedError`
from the requested playback should trigger a notice. Pausing, successful muted
playback and interrupted playback stay quiet. After a denial, try again in a
second tab on the same site, then on a different site. Only the new site should
show a notice. Remapad keeps the hostname in extension session storage for this
check and does not save it in settings.

Tests used clean profiles on Windows, local pages served under a mapped host
and builds from the 1.0.4 and 1.0.5 tags. Firefox Developer Edition 162.0
exercised both ways to mute, changes in multiple tabs, reloads, navigation,
browser restarts, skipping and completing both tours, resets, legacy versions,
and manual and automatic warning dismissal. The upgrade test installed 1.0.4,
then 1.0.5, then a local copy of the branch with a test-only higher version.
The saved preferences and tour outcomes persisted. Ordinary reloads and
restarts did not independently reproduce a lost setting.

Chromium 139.0.7258.5 ran both unpacked Chrome and Edge builds against local
fixtures. The browser checks used headless sessions. Automated tests inspect
the audio data, mute flag and playback volume. No physical audio output or
controller was required for these checks.

Run the regression suite with `node --test tests/*.test.cjs`.
