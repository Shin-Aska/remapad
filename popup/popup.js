/**
 * Remapad Popup — Dashboard Controller JS
 */

'use strict';

const api = typeof chrome !== 'undefined' ? chrome : browser;

// ─── Constants & Default Settings ────────────────────────────────────────────

const DEFAULT_PROFILE = {
  "0": "click",
  "1": "back",
  "2": "fullscreen",
  "3": "search",
  "4": "seek_backward",
  "5": "seek_forward",
  "6": "volume_down",
  "7": "volume_up",
  "8": "toggle_play",
  "9": "toggle_hud",
  "10": "none",
  "11": "none",
  "12": "scroll_up",
  "13": "scroll_down",
  "14": "scroll_left",
  "15": "scroll_right"
};

const WEBSITE_MAPPINGS_DEFAULT = {
  'netflix.com':    { ...DEFAULT_PROFILE },
  'primevideo.com': { ...DEFAULT_PROFILE },
};

function getSiteOriginPatterns(domain) {
  return [`*://${domain}/*`, `*://www.${domain}/*`];
}

function hasSitePermission(domain) {
  return api.permissions.contains({ origins: getSiteOriginPatterns(domain) });
}

function createGlobeIcon(size) {
  const namespace = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(namespace, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.style.width = `${size}px`;
  svg.style.height = `${size}px`;
  svg.style.color = 'var(--on-surface-variant)';

  const circle = document.createElementNS(namespace, 'circle');
  circle.setAttribute('cx', '12');
  circle.setAttribute('cy', '12');
  circle.setAttribute('r', '10');

  const equator = document.createElementNS(namespace, 'line');
  equator.setAttribute('x1', '2');
  equator.setAttribute('y1', '12');
  equator.setAttribute('x2', '22');
  equator.setAttribute('y2', '12');

  const meridian = document.createElementNS(namespace, 'path');
  meridian.setAttribute('d', 'M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z');

  svg.append(circle, equator, meridian);
  return svg;
}

// ─── State ────────────────────────────────────────────────────────────────────

let currentHostname = '';
let currentUrl = '';
let siteExcluded = false;
let currentTabId = null;
let legacyProfiles = {};
let navigationMappings = {};
let navigationModeStatus = null;
let workerActive = null;
let statusRevision = 0;
let settings = {
  iconStyle: 'auto',
  websiteMappings: { ...WEBSITE_MAPPINGS_DEFAULT },
  defaultMapping: { ...DEFAULT_PROFILE },
  enabledSites: {}, // host -> bool
  globalEnabled: true
};

// ─── DOM Elements ─────────────────────────────────────────────────────────────

const globalToggle        = document.getElementById('global-toggle');
const siteToggle          = document.getElementById('site-toggle');
const mappingStatusBadge  = document.getElementById('mapping-status-badge');
const autoplayStatusBadge = document.getElementById('autoplay-status-badge');
const customizeSiteBtn    = document.getElementById('customize-site-btn');
const siteDomainEl        = document.getElementById('site-domain');
const controllerNameEl    = document.getElementById('controller-name');
const batteryInfoEl       = document.getElementById('battery-info');
const batteryTextEl       = document.getElementById('battery-text');
const statusBadgeEl      = document.getElementById('status-badge');
const statusDotEl        = document.getElementById('status-dot');
const statusTextEl       = document.getElementById('status-text');
const openOptionsBtn     = document.getElementById('open-options-btn');
const activeIndicator    = document.getElementById('global-active-indicator');
const activeTabCard      = document.getElementById('active-tab-card');
const navigationLabel    = document.getElementById('navigation-status');

// ─── Load Settings & Active Tab ────────────────────────────────────────────────

async function init() {
  try {
    // 1. Get active tab
    const [tab] = await api.tabs.query({ active: true, currentWindow: true });
    if (tab && tab.url && tab.url.startsWith('http')) {
      currentTabId = Number.isInteger(tab.id) ? tab.id : null;
      currentUrl = tab.url;
      currentHostname = new URL(currentUrl).hostname.replace(/^www\./, '');
      siteDomainEl.textContent = currentHostname;
    } else {
      currentTabId = null;
      currentHostname = '';
      siteDomainEl.textContent = 'No active streaming site';
      siteToggle.disabled = true;
      customizeSiteBtn.disabled = true;
      activeTabCard.style.opacity = '0.5';
    }

    // 2. Load storage settings
    const data = await api.storage.local.get([
      'iconStyle', 'websiteMappings', 'defaultMapping', 'profiles', 'enabledSites', 'globalEnabled', 'navigationModeWebsiteMappings', RemapadSiteExclusions.STORAGE_KEY
    ]);

    siteExcluded = RemapadSiteExclusions.isExcluded(currentUrl, data[RemapadSiteExclusions.STORAGE_KEY]);
    navigationMappings = data.navigationModeWebsiteMappings || {};
    if (data.iconStyle) settings.iconStyle = data.iconStyle;
    if (data.websiteMappings && Object.keys(data.websiteMappings).length > 0) {
      settings.websiteMappings = data.websiteMappings;
    } else {
      settings.websiteMappings = { ...WEBSITE_MAPPINGS_DEFAULT };
    }
    if (data.defaultMapping) settings.defaultMapping = data.defaultMapping;
    if (data.profiles) legacyProfiles = data.profiles;
    if (data.enabledSites) settings.enabledSites = data.enabledSites;
    if (data.globalEnabled !== undefined) settings.globalEnabled = data.globalEnabled;

    // 3. Render Shortcuts
    renderShortcuts();

    // 4. Update UI checkboxes
    globalToggle.checked = settings.globalEnabled;
    if (currentHostname) {
      siteToggle.checked = settings.enabledSites[currentHostname] !== false;
    }

    updateActiveIndicators();
    loadAutoplayStatus();
    refreshNavigationStatus();
  } catch (e) {
    console.error('[Remapad Popup] Init error:', e);
  }
}

async function loadAutoplayStatus() {
  try {
    const response = await new Promise(resolve => {
      api.runtime.sendMessage({ type: 'GET_AUTOPLAY_STATUS' }, resolve);
    });
    if (!response || response.error || !response.status) {
      renderAutoplayStatus(null);
      return;
    }
    renderAutoplayStatus(response.status);
  } catch (e) {
    console.error('[Remapad Popup] Autoplay status error:', e);
    renderAutoplayStatus(null);
  }
}

function renderAutoplayStatus(status) {
  if (!status) {
    autoplayStatusBadge.textContent = 'Unavailable';
    autoplayStatusBadge.style.background = 'rgba(255,255,255,0.06)';
    autoplayStatusBadge.style.color = 'var(--on-surface-variant)';
    return;
  }

  const audioBlocked = status.audio === 'blocked' || status.mediaelement === 'disallowed';
  const videoBlocked = status.video === 'blocked' || status.mediaelement === 'disallowed';
  const anyBlocked = audioBlocked || videoBlocked;
  const mutedOnly = status.mediaelement === 'allowed-muted' && !anyBlocked;

  if (anyBlocked) {
    autoplayStatusBadge.textContent = audioBlocked && videoBlocked ? 'Audio + Video blocked' : audioBlocked ? 'Audio blocked' : 'Video blocked';
    autoplayStatusBadge.style.background = 'rgba(229, 9, 20, 0.15)';
    autoplayStatusBadge.style.color = '#e50914';
  } else if (mutedOnly) {
    autoplayStatusBadge.textContent = 'Muted only';
    autoplayStatusBadge.style.background = 'rgba(255, 193, 7, 0.15)';
    autoplayStatusBadge.style.color = '#ffc107';
  } else {
    autoplayStatusBadge.textContent = 'Allowed';
    autoplayStatusBadge.style.background = 'rgba(76, 175, 80, 0.15)';
    autoplayStatusBadge.style.color = '#4caf50';
  }
}

function updateActiveIndicators() {
  siteToggle.disabled = !currentHostname || siteExcluded;
  if (currentHostname) siteToggle.checked = !siteExcluded && settings.enabledSites[currentHostname] !== false;
  const siteActive = currentHostname && !siteExcluded && settings.enabledSites[currentHostname] !== false;
  const totalActive = settings.globalEnabled && siteActive && workerActive === true;

  if (totalActive) {
    activeIndicator.classList.add('active');
    activeIndicator.title = 'Active on this page';
  } else {
    activeIndicator.classList.remove('active');
    activeIndicator.title = !settings.globalEnabled ? 'Disabled globally' : !siteActive ? 'Disabled on this site' : 'Site controls are not active';
  }

  // Update Mapping Status Badge
  if (siteExcluded) {
    mappingStatusBadge.textContent = 'Excluded in settings';
    mappingStatusBadge.style.background = '';
    mappingStatusBadge.style.color = '';
    customizeSiteBtn.disabled = true;
    navigationLabel.textContent = 'Excluded in Settings → Miscellaneous Options.';
    return;
  }
  if (currentHostname) {
    customizeSiteBtn.disabled = false;
    const usesNavigation = navigationModeStatus?.enabled;
    const navigationSet = usesNavigation && navigationMappings[currentHostname];
    const hasCustom = !!navigationSet || settings.websiteMappings[currentHostname] !== undefined;
    if (usesNavigation) {
      const count = navigationModeStatus.profileCount || navigationSet?.profiles?.length;
      mappingStatusBadge.textContent = totalActive && navigationModeStatus.gamepadPassthrough
        ? 'Gamepad Passthrough'
        : navigationSet && count ? `${count} navigation profiles` : 'Navigation defaults';
      customizeSiteBtn.textContent = `Edit navigation profiles for ${currentHostname}`;
      customizeSiteBtn.setAttribute('aria-label', customizeSiteBtn.textContent);
      return;
    }
    if (hasCustom) {
      const storedMapping = settings.websiteMappings[currentHostname];
      const mapping = typeof storedMapping === 'string'
        ? legacyProfiles[storedMapping] || settings.defaultMapping
        : storedMapping;
      const mappedCount = mapping && typeof mapping === 'object'
        ? Object.values(mapping).filter(action => action && action !== 'none').length
        : 0;
      mappingStatusBadge.textContent = `${mappedCount} mapped controls`;
      mappingStatusBadge.style.background = 'rgba(0, 168, 225, 0.15)';
      mappingStatusBadge.style.color = '#00a8e1';
      customizeSiteBtn.textContent = `Edit mapping for ${currentHostname}`;
      customizeSiteBtn.setAttribute('aria-label', `Edit mapping for ${currentHostname}`);
    } else {
      mappingStatusBadge.textContent = 'No site mapping yet';
      mappingStatusBadge.style.background = 'rgba(255,255,255,0.06)';
      mappingStatusBadge.style.color = 'var(--on-surface)';
      customizeSiteBtn.textContent = `Create mapping for ${currentHostname}`;
      customizeSiteBtn.setAttribute('aria-label', `Create mapping for ${currentHostname}`);
    }
  }
}

// ─── UI Actions / Listeners ───────────────────────────────────────────────────

globalToggle.addEventListener('change', async () => {
  settings.globalEnabled = globalToggle.checked;
  await api.storage.local.set({ globalEnabled: settings.globalEnabled });
  updateActiveIndicators();
});

siteToggle.addEventListener('change', async () => {
  if (!currentHostname || siteExcluded) return;
  settings.enabledSites[currentHostname] = siteToggle.checked;
  await api.storage.local.set({ enabledSites: settings.enabledSites });
  updateActiveIndicators();
});

customizeSiteBtn.addEventListener('click', async () => {
  if (!currentHostname || siteExcluded) return;

  customizeSiteBtn.disabled = true;
  try {
    const hasMapping = settings.websiteMappings[currentHostname] !== undefined;
    const hasNavigationMapping = !!navigationMappings[currentHostname];
    const usesNavigation = !!navigationModeStatus?.enabled;
    const canEditMapping = usesNavigation || hasNavigationMapping || (hasMapping && await hasSitePermission(currentHostname));
    const params = new URLSearchParams();
    params.set(canEditMapping ? 'site' : 'addSite', currentHostname);
    if (usesNavigation || (hasNavigationMapping && !hasMapping)) {
      params.set('environment', 'navigation');
    }
    if (!canEditMapping && currentTabId !== null) {
      params.set('sourceTabId', String(currentTabId));
    }
    const url = api.runtime.getURL('options/options.html') + '?' + params.toString();
    await api.tabs.create({ url });
    window.close();
  } catch (error) {
    console.error('[Remapad Popup] Unable to open site mapping:', error);
    customizeSiteBtn.disabled = false;
    mappingStatusBadge.textContent = 'Unable to open settings';
    mappingStatusBadge.style.background = 'rgba(229, 9, 20, 0.15)';
    mappingStatusBadge.style.color = '#e50914';
  }
});

// Configure Options
const triggerOptions = () => {
  api.runtime.openOptionsPage();
  window.close();
};

openOptionsBtn.addEventListener('click', triggerOptions);

const popupReportIssueBtn = document.getElementById('popup-report-issue-btn');
if (popupReportIssueBtn) {
  popupReportIssueBtn.addEventListener('click', () => {
    const gamepads = navigator.getGamepads ? navigator.getGamepads() : [];
    const connectedGp = [...gamepads].find(g => g && g.connected);
    const controllerName = connectedGp ? (connectedGp.id || '') : '';

    const params = new URLSearchParams();
    params.set('tab', 'report-issues');
    if (currentHostname) {
      params.set('page', currentHostname);
    }
    if (controllerName) {
      params.set('controller', controllerName);
    }

    const url = api.runtime.getURL('options/options.html') + '?' + params.toString();
    api.tabs.create({ url });
    window.close();
  });
}

// Dynamic Shortcut Launching
function renderShortcuts() {
  const grid = document.getElementById('shortcuts-grid');
  if (!grid) return;
  grid.replaceChildren();

  const domains = Object.keys(settings.websiteMappings);
  if (domains.length === 0) {
    RemapadDOM.replaceStaticChildren(grid, `
      <div style="grid-column:1/-1;text-align:center;padding:12px 0;color:var(--on-surface-variant);font-size:12px;font-family:var(--font-body)">
        No shortcuts configured.
      </div>
    `);
    return;
  }

  domains.forEach(domain => {
    const badge = document.createElement('div');
    badge.className = 'shortcut-badge';
    badge.style.display = 'flex';
    badge.style.alignItems = 'center';
    badge.style.justifyContent = 'center';
    badge.style.padding = '0';
    badge.style.overflow = 'hidden';
    badge.title = domain;

    badge.appendChild(createGlobeIcon(20));

    badge.addEventListener('click', () => {
      const url = domain.startsWith('http') ? domain : `https://${domain}`;
      api.tabs.create({ url });
      window.close();
    });

    grid.appendChild(badge);
  });
}

// ─── Gamepad Polling & Visual Input Tester ───────────────────────────────────

let pollInterval = null;

function startPolling() {
  if (pollInterval) return;
  pollInterval = setInterval(pollGamepads, 50);
}

function stopPolling() {
  if (pollInterval) {
    clearInterval(pollInterval);
    pollInterval = null;
  }
}

function pollGamepads() {
  const gamepads = navigator.getGamepads ? navigator.getGamepads() : [];
  const gp = [...gamepads].find(g => g && g.connected);

  if (gp) {
    // 1. Update Connection Info
    const rawName = gp.id.split('(')[0].trim() || 'Controller';
    controllerNameEl.textContent = rawName.length > 20 ? rawName.slice(0, 20) + '…' : rawName;
    
    statusBadgeEl.className = 'status-badge connected';
    statusDotEl.className   = 'status-dot pulse';
    statusTextEl.textContent = 'CONNECTED';

    // 2. Poll inputs & trigger live tags highlight
    gp.buttons.forEach((btn, idx) => {
      const tag = document.querySelector(`.input-tag[data-btn="${idx}"]`);
      if (tag) {
        if (btn.pressed || btn.value > 0.5) {
          tag.classList.add('active');
        } else {
          tag.classList.remove('active');
        }
      }
    });
  } else {
    // Disconnected state
    controllerNameEl.textContent = 'No Controller Detected';
    statusBadgeEl.className = 'status-badge disconnected';
    statusDotEl.className   = 'status-dot';
    statusTextEl.textContent = 'DISCONNECTED';
    batteryInfoEl.style.display = 'none';

    // Clear all highlights
    document.querySelectorAll('.input-tag').forEach(tag => tag.classList.remove('active'));
  }
}

// Listen to standard connection events
window.addEventListener('gamepadconnected', () => {
  startPolling();
});

window.addEventListener('gamepaddisconnected', () => {
  pollGamepads(); // will clear state
});

// ─── Boot ─────────────────────────────────────────────────────────────────────

(async () => {
  await init();
  startPolling(); // poll gamepad immediately
})();

// Browse is opened by the background broker, which determines the trusted source.
document.getElementById('browse-btn').addEventListener('click', async () => {
  const label = document.getElementById('navigation-status');
  try {
    const result = await api.runtime.sendMessage({type:'OPEN_BROWSE'});
    if (!result || result.success === false || result.error) throw new Error('Unavailable');
    window.close();
  } catch (_) { label.textContent = 'Could not open Browse. Try again.'; }
});
async function refreshNavigationStatus() {
  const generation = ++statusRevision;
  const label = navigationLabel;
  try {
    const stored = await api.storage.local.get([
      'globalEnabled', 'enabledSites', 'navigationModeWebsiteMappings', RemapadSiteExclusions.STORAGE_KEY
    ]);
    if (generation !== statusRevision) return;

    const wasExcluded = siteExcluded;
    navigationMappings = stored.navigationModeWebsiteMappings || {};
    settings.globalEnabled = stored.globalEnabled !== false;
    settings.enabledSites = stored.enabledSites || {};
    siteExcluded = RemapadSiteExclusions.isExcluded(currentUrl, stored[RemapadSiteExclusions.STORAGE_KEY]);
    globalToggle.checked = settings.globalEnabled;
    if (siteExcluded || wasExcluded) workerActive = false;
    updateActiveIndicators();
    if (siteExcluded) return;
    if (wasExcluded) label.textContent = 'Checking site controls…';

    const mode = await api.runtime.sendMessage({type: 'NAVIGATION_MODE_STATUS'});
    let ready = null;
    if (currentTabId) {
      try { ready = await api.tabs.sendMessage(currentTabId, {type: 'GET_REMAPAD_STATUS'}); }
      catch (_) { /* The page may need refresh or be restricted. */ }
    }
    if (generation !== statusRevision) return;

    navigationModeStatus = mode?.success ? { ...mode, profileCount: ready?.profileCount, gamepadPassthrough: ready?.gamepadPassthrough } : null;
    workerActive = ready?.active === true;
    updateActiveIndicators();
    if (!mode?.success || !mode.requestedEnabled) {
      label.textContent = 'Browse URLs and search with your controller.';
    } else if (!mode.enabled || !mode.hasBroad) {
      label.textContent = 'Navigation Mode needs website access. Open Settings to finish setup.';
    } else if (!settings.globalEnabled) {
      label.textContent = 'Navigation Mode is paused globally.';
    } else if (currentHostname && settings.enabledSites[currentHostname] === false) {
      label.textContent = 'Navigation Mode is paused on this site.';
    } else if (!currentTabId) {
      label.textContent = 'Browse is available; this page cannot use site controls.';
    } else if (workerActive && ready.gamepadPassthrough) {
      label.textContent = 'The site receives gamepad input directly. Only Profile Shortcuts are active.';
    } else {
      label.textContent = workerActive
        ? 'Navigation Mode is ready on this site.'
        : 'Navigation Mode is enabled. Refresh this site to activate controls.';
    }
  } catch (_) {
    if (generation !== statusRevision) return;
    workerActive = false;
    updateActiveIndicators();
    if (!siteExcluded) label.textContent = 'Browse URLs and search with your controller.';
  }
}
api.storage.onChanged.addListener((_changes, area) => {
  if (area === 'local') refreshNavigationStatus();
});
