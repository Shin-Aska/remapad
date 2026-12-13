/** Editable collection presets shared by Settings and the isolated content script. */
(function (global) {
  'use strict';

  // These are page selectors only. A preset never grants access or adds a mapping.
  const defaults = {
    'netflix.com': {
      containerSelector: '.lolomoRow',
      itemSelector: '.title-card-container',
      searchTriggerSelector: '.searchTab, [data-uia="search-tab"]',
      searchInputSelector: 'input[type="search"], input[data-uia*="search" i]'
    },
    'primevideo.com': {
      containerSelector: '[data-testid="grid-lockup"], ._1h3rtFr, .wv_A6',
      itemSelector: '[data-testid="card"], ._1t8qyG2, .P2TLe',
      searchTriggerSelector: 'button[aria-label*="search" i], [data-testid*="search" i][role="button"]',
      searchInputSelector: '[data-testid="search-field"] input, .nav-search-field input, input[type="search"]'
    },
    'retrogames.cc': {
      containerSelector: '.content .list-group',
      itemSelector: '.item .post-des h6 a[href]',
      groupByRow: true,
      searchTriggerSelector: 'li.search > .fa-search',
      searchInputSelector: '#search-bar input[name="q"], .content input[name="q"]'
    },
    'google.com': {
      containerSelector: '#search, #rso, form[role="search"]',
      itemSelector: 'a[href]:has(h3), input[name="btnK"], input[name="btnI"]',
      groupByRow: true,
      searchInputSelector: 'textarea[name="q"], input[name="q"]:not([type="hidden"])'
    },
    'youtube.com': {
      containerSelector: 'ytd-rich-grid-renderer, ytd-item-section-renderer, ytd-playlist-video-list-renderer, ytd-watch-next-secondary-results-renderer',
      itemSelector: 'a#video-title[href], a#video-title-link[href], yt-lockup-view-model h3 a[href], ytd-compact-video-renderer a#thumbnail[href], a[href^="/shorts/"][class*="shortsLockupViewModelHostEndpoint"]',
      groupByRow: true,
      searchTriggerSelector: 'ytd-masthead #search-button',
      searchInputSelector: 'input[name="search_query"], #search-input input, input#search'
    },
    'twitch.tv': {
      containerSelector: 'main',
      itemSelector: 'a[data-a-target="preview-card-image-link"], a[data-a-target="tw-box-art-card-link"]',
      groupByRow: true,
      searchInputSelector: '[data-a-target="search-input"], input[type="search"]'
    },
    'bing.com': {
      containerSelector: '#b_results',
      itemSelector: 'li.b_algo h2 a[href]',
      groupByRow: true,
      searchInputSelector: '#sb_form_q, input[name="q"]'
    },
    'duckduckgo.com': {
      containerSelector: '[data-testid="mainline"], #links, .results',
      itemSelector: 'a[data-testid="result-title-a"], a.result__a',
      groupByRow: true,
      searchInputSelector: 'input[name="q"], textarea[name="q"]'
    },
    'itch.io': {
      containerSelector: '.game_grid_widget, .featured_game_grid_widget',
      itemSelector: '.game_cell a.title[href]',
      groupByRow: true,
      searchInputSelector: 'input.search_input, input[name="q"]'
    },
    'store.steampowered.com': {
      containerSelector: '#search_resultsRows, .tab_content',
      itemSelector: 'a.search_result_row, a.tab_item',
      groupByRow: true,
      searchInputSelector: '#store_nav_search_term, #term, input[type="search"]'
    }
  };

  function resolve(stored) {
    const collections = structuredClone(defaults);
    if (!stored || typeof stored !== 'object' || Array.isArray(stored)) return collections;

    // Older versions saved a full list with only these two presets. Their
    // absence means the user removed them before explicit removals existed.
    for (const site of ['netflix.com', 'primevideo.com']) {
      if (!Object.hasOwn(stored, site)) delete collections[site];
    }
    for (const [site, config] of Object.entries(stored)) {
      if (config === null) {
        delete collections[site];
      } else if (typeof config === 'object' && !Array.isArray(config)) {
        // Keep pre-existing custom rows intact when their site gains a preset.
        collections[site] = { ...collections[site], ...config };
        if (config.containerSelector !== undefined && config.groupByRow === undefined) {
          delete collections[site].groupByRow;
        }
      }
    }
    return collections;
  }

  function serialize(collections) {
    const saved = { ...collections };
    for (const site of Object.keys(defaults)) {
      if (!Object.hasOwn(collections, site)) saved[site] = null;
    }
    return saved;
  }

  global.RemapadSiteCollections = { defaults, resolve, serialize };
})(globalThis);
