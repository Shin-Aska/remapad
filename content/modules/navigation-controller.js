/**
 * Remapad — Navigation Controller
 * MV3-compatible classic script; exposed via window.RemapadCS.NavigationController.
 * Manages collection-aware and spatial DOM navigation, the collection HUD,
 * candidate scoring/beam geometry, and strategy selection/reset.
 */

(function (global) {
  'use strict';

  function create({ utils, domSimulator, modalFocusManager, sitePolicy, callbacks }) {
    const {
      clampIndex,
      rectCenter,
      centerDistance,
      isDirectionalMove,
      isInBeam,
      primaryEdgeDistance,
      orthogonalEdgeDistance,
      anchorDistance,
      isVisibleElement
    } = utils;

    // Keep the selected element across reflows and lazy insertions. Row numbers
    // and columns are computed from the current layout on each navigation press.
    let activeCollectionIndex = -1;
    let activeItemIndex = -1;
    let activeCollectionEl = null;
    let activeItemEl = null;
    let preferredInlineX = null;
    let cnavHudElement = null;
    let cnavHudTimeout = null;

    function getCollectionConfig() {
      return sitePolicy.getCollectionConfig(callbacks.getSettings());
    }

    function getCollectionContainers(config = getCollectionConfig()) {
      if (!config?.containerSelector) return [];
      return Array.from(document.querySelectorAll(config.containerSelector)).filter(
        el => !el.closest('.remapad-hud-container, .remapad-quick-map, .remapad-tutorial') && isVisibleElement(el)
      );
    }

    function getCollectionItems(container, config = getCollectionConfig()) {
      if (!config?.itemSelector || !container) return [];
      return Array.from(container.querySelectorAll(config.itemSelector)).filter(isVisibleElement);
    }

    // A shelf is already a row. A responsive grid (or a vertical results list)
    // needs to be split where adjacent cards cease to overlap vertically.
    function getCollectionRows(config = getCollectionConfig()) {
      if (!config?.containerSelector || !config.itemSelector) return [];
      const threshold = callbacks.getSettings().navSettings.collectionGrid.rowOverlapThreshold ?? 0.5;
      const rows = [];
      const seen = new Set();
      for (const container of getCollectionContainers(config)) {
        const items = getCollectionItems(container, config).filter(item => {
          if (seen.has(item)) return false;
          seen.add(item);
          return true;
        });
        if (!items.length) continue;
        if (!config.groupByRow) {
          rows.push({ container, items });
          continue;
        }
        let first;
        for (const item of items) {
          const rect = item.getBoundingClientRect();
          const overlap = first && Math.min(first.bottom, rect.bottom) - Math.max(first.top, rect.top);
          if (!first || overlap <= 0 || overlap < Math.min(first.height, rect.height) * threshold) {
            rows.push({ container: null, items: [] });
            first = rect;
          }
          rows[rows.length - 1].items.push(item);
        }
      }
      return rows;
    }

    function navigationRows() {
      const { strategy } = callbacks.getSettings().navSettings;
      if (strategy !== 'auto' && strategy !== 'collection') return [];
      try {
        return getCollectionRows();
      } catch (error) {
        console.warn('[Remapad CS] Invalid collection selectors:', error);
        return [];
      }
    }

    function setActiveCollectionEl(el) {
      if (activeCollectionEl === el) return;
      activeCollectionEl?.classList.remove('remapad-active-collection');
      activeCollectionEl = el;
      activeCollectionEl?.classList.add('remapad-active-collection');
    }

    function findClosestCollectionIndex(rows) {
      const viewportMid = global.innerHeight / 2;
      let closestIdx = 0;
      let closestDist = Infinity;
      for (const [index, row] of rows.entries()) {
        const rect = (row.container || row.items[0]).getBoundingClientRect();
        // Start at the first visible result on lists and grids.
        if (!row.container && rect.top >= 0 && rect.top < global.innerHeight) return index;
        const dist = Math.abs(rect.top + rect.height / 2 - viewportMid);
        if (dist < closestDist) { closestDist = dist; closestIdx = index; }
      }
      return closestIdx;
    }

    function isActiveCollectionValid(rows = navigationRows()) {
      if (activeItemEl) {
        const index = rows.findIndex(row => row.items.includes(activeItemEl));
        if (index !== -1) {
          activeCollectionIndex = index;
          activeItemIndex = rows[index].items.indexOf(activeItemEl);
          return true;
        }
      }
      if (!activeCollectionEl) return false;
      activeCollectionIndex = rows.findIndex(row => row.container === activeCollectionEl);
      activeItemIndex = -1;
      return activeCollectionIndex !== -1;
    }

    function computeNextItemIndex(items, currentIndex, direction, wrap) {
      const next = direction === 'right' ? currentIndex + 1 : currentIndex - 1;
      if (wrap) {
        return (next + items.length) % items.length;
      }
      return clampIndex(next, 0, items.length - 1);
    }

    function findNearestItemInRow(targetItems, preferredX) {
      let bestIndex = 0;
      let bestScore = Infinity;

      targetItems.forEach((item, idx) => {
        const rect = item.getBoundingClientRect();
        const center = rectCenter(rect);
        const score = Math.abs(center.x - preferredX);
        if (score < bestScore) {
          bestScore = score;
          bestIndex = idx;
        }
      });

      return bestIndex;
    }

    function getCollectionLabel(containerEl) {
      if (!containerEl) return '';
      const labelEl = containerEl.querySelector(
        '[aria-label], h2, h3, h4, [data-title], .row-header, .lolomoRowHeader, .title'
      );
      const text = (labelEl?.getAttribute('aria-label') || labelEl?.textContent || '').trim();
      return text.length > 40 ? text.slice(0, 40) + '…' : text;
    }

    // The collection HUD is created lazily, updated in place while active, and
    // auto-hidden after a short idle delay. It relies on overlay styles for
    // its CSS classes.
    function showCNavHUD(collectionIndex, collectionCount, itemIndex, itemCount, collectionLabel) {
      callbacks.injectOverlayStyles();

      if (!cnavHudElement) {
        cnavHudElement = document.createElement('div');
        cnavHudElement.className = 'remapad-cnav-hud';
        cnavHudElement.setAttribute('role', 'status');
        cnavHudElement.setAttribute('aria-live', 'polite');
        document.body.appendChild(cnavHudElement);
        requestAnimationFrame(() => cnavHudElement?.classList.add('visible'));
      }

      RemapadDOM.replaceStaticChildren(cnavHudElement, `
        <div class="remapad-cnav-left">
          <svg class="remapad-cnav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><line x1="3" y1="6" x2="3.01" y2="6"/><line x1="3" y1="12" x2="3.01" y2="12"/><line x1="3" y1="18" x2="3.01" y2="18"/></svg>
        </div>
        <div class="remapad-cnav-right"></div>
      `);
      const left = cnavHudElement.querySelector('.remapad-cnav-left');
      const right = cnavHudElement.querySelector('.remapad-cnav-right');

      const rowPosition = document.createElement('span');
      rowPosition.className = 'remapad-cnav-pos';
      rowPosition.append(
        document.createTextNode(`Row ${collectionIndex + 1} `),
        Object.assign(document.createElement('span'), { className: 'remapad-cnav-of', textContent: 'of' }),
        document.createTextNode(` ${collectionCount}`)
      );
      left.appendChild(rowPosition);
      if (collectionLabel) {
        const label = document.createElement('span');
        label.className = 'remapad-cnav-label';
        label.textContent = collectionLabel;
        left.appendChild(label);
      }

      const MAX_DOTS = 12;
      if (itemCount > 0 && itemIndex >= 0) {
        const dotCount = Math.min(itemCount, MAX_DOTS);
        const dotActive = itemCount <= MAX_DOTS
          ? itemIndex
          : Math.round((itemIndex / (itemCount - 1)) * (MAX_DOTS - 1));
        const dots = document.createElement('div');
        dots.className = 'remapad-cnav-dots';
        for (let i = 0; i < dotCount; i++) {
          const dot = document.createElement('span');
          dot.className = `remapad-cnav-dot${i === dotActive ? ' active' : ''}`;
          dots.appendChild(dot);
        }
        right.appendChild(dots);
      }

      if (itemIndex >= 0 && itemCount > 0) {
        const itemPosition = document.createElement('span');
        itemPosition.className = 'remapad-cnav-item';
        itemPosition.append(
          document.createTextNode(`Item ${itemIndex + 1} `),
          Object.assign(document.createElement('span'), { className: 'remapad-cnav-of', textContent: 'of' }),
          document.createTextNode(` ${itemCount}`)
        );
        right.appendChild(itemPosition);
      } else if (itemCount > 0) {
        const itemHint = document.createElement('span');
        itemHint.className = 'remapad-cnav-item remapad-cnav-item--hint';
        itemHint.textContent = `${itemCount} item${itemCount !== 1 ? 's' : ''}`;
        right.appendChild(itemHint);
      }

      clearTimeout(cnavHudTimeout);
      cnavHudTimeout = setTimeout(() => hideCNavHUD(), 2500);
    }

    function hideCNavHUD(immediate = false) {
      clearTimeout(cnavHudTimeout);
      cnavHudTimeout = null;
      if (!cnavHudElement) return;
      if (immediate) {
        cnavHudElement.remove();
        cnavHudElement = null;
        return;
      }
      cnavHudElement.classList.remove('visible');
      const el = cnavHudElement;
      cnavHudElement = null;
      setTimeout(() => el.remove(), 400);
    }

    function clearActiveItem() {
      if (activeItemEl?.classList.contains('remapad-hover')) {
        activeItemEl.classList.remove('remapad-hover');
        domSimulator.dispatchHoverEvents(activeItemEl, false);
      }
      activeItemEl = null;
      activeItemIndex = -1;
    }

    function activateCollectionItem(rows, rowIndex, index, keepColumn = false) {
      const row = rows[rowIndex];
      const item = row.items[index];
      clearActiveItem();
      activeCollectionIndex = rowIndex;
      activeItemIndex = index;
      activeItemEl = item;
      setActiveCollectionEl(row.container);
      if (!keepColumn || preferredInlineX === null) {
        preferredInlineX = rectCenter(item.getBoundingClientRect()).x;
      }

      const focusTarget = item.matches('a,button,input,[tabindex]') ? item
        : item.querySelector('a,button,input,[tabindex]:not([tabindex="-1"])');
      if (focusTarget) {
        callbacks.focusElement(focusTarget);
      } else {
        item.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'nearest' });
        domSimulator.dispatchHoverEvents(item, true);
        item.classList.add('remapad-hover');
      }

      const label = row.container ? getCollectionLabel(row.container)
        : (item.getAttribute('aria-label') || item.textContent || '').trim().slice(0, 40);
      showCNavHUD(rowIndex, rows.length, index, row.items.length, label);
    }

    function executeCollectionNav(action) {
      const rows = navigationRows();
      const forward = action === 'nav_next_collection' || action === 'nav_next_item';
      if (!rows.length) {
        resetCollectionNavState();
        callbacks.moveFocus(forward ? 1 : -1);
        return;
      }

      const moveRow = action === 'nav_next_collection' || action === 'nav_prev_collection';
      const direction = moveRow ? (forward ? 'down' : 'up') : (forward ? 'right' : 'left');
      // Dedicated row actions select an entire shelf until an item is chosen.
      // A visual row has no DOM container, so focus an actual card instead.
      if (moveRow && rows[0].container) {
        const index = isActiveCollectionValid(rows)
          ? clampIndex(activeCollectionIndex + (forward ? 1 : -1), 0, rows.length - 1)
          : findClosestCollectionIndex(rows);
        const { container, items } = rows[index];
        clearActiveItem();
        activeCollectionIndex = index;
        preferredInlineX = null;
        setActiveCollectionEl(container);
        container.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'nearest' });
        showCNavHUD(index, rows.length, -1, items.length, getCollectionLabel(container));
        return;
      }

      executeCollectionSpatialNav(direction, rows);
    }

    function executeCollectionSpatialNav(direction, rows) {
      const { wrapRows, wrapItems } = callbacks.getSettings().navSettings.collectionGrid;
      const valid = isActiveCollectionValid(rows);
      const index = valid ? activeCollectionIndex : findClosestCollectionIndex(rows);
      const items = rows[index].items;

      if (!valid || activeItemIndex === -1) {
        const first = direction === 'left' || direction === 'up' ? items.length - 1 : 0;
        activateCollectionItem(rows, index, first);
        return;
      }

      if (direction === 'left' || direction === 'right') {
        const next = computeNextItemIndex(items, activeItemIndex, direction, wrapItems);
        if (next !== activeItemIndex) activateCollectionItem(rows, index, next);
        return;
      }

      if (direction === 'up' || direction === 'down') {
        let target = index + (direction === 'down' ? 1 : -1);
        if (wrapRows) target = (target + rows.length) % rows.length;
        if (target < 0 || target >= rows.length || target === index) return;
        const next = findNearestItemInRow(rows[target].items, preferredInlineX);
        activateCollectionItem(rows, target, next, true);
      }
    }

    function getSpatialCandidates(scopeSource) {
      const focusables = domSimulator.getFocusableElements();
      const mediaCards = Array.from(document.querySelectorAll(
        '[data-testid="card"], [data-testid*="title" i], .title-card, .title-card-container'
      )).filter(el => isVisibleElement(el) && !el.closest('.remapad-hud-container, .remapad-quick-map, .remapad-tutorial'));

      const modal = modalFocusManager.getOpenModals()[0];
      let all = [...focusables, ...mediaCards];
      if (modal) {
        all = all.filter(el => modal.contains(el) || el === modal);
      }

      const seen = new Set();
      const candidates = [];
      for (const el of all) {
        if (seen.has(el) || el === scopeSource) continue;
        seen.add(el);
        candidates.push(el);
      }
      return candidates;
    }

    function pickInitialCandidate(sourceRect, candidates, direction) {
      const viewportMidX = global.innerWidth / 2;
      const viewportMidY = global.innerHeight / 2;
      let best = null;
      let bestScore = Infinity;

      candidates.forEach(candidate => {
        const rect = candidate.getBoundingClientRect();
        const center = rectCenter(rect);
        const dx = center.x - viewportMidX;
        const dy = center.y - viewportMidY;

        const inRequestedHalf =
          (direction === 'up' && dy < 0) ||
          (direction === 'down' && dy > 0) ||
          (direction === 'left' && dx < 0) ||
          (direction === 'right' && dx > 0);

        let score = Math.hypot(dx, dy);
        if (inRequestedHalf) score -= 200;

        if (score < bestScore) {
          bestScore = score;
          best = candidate;
        }
      });

      return best;
    }

    function pickBestCandidate(sourceRect, candidates, direction, preferredInline) {
      const nav = callbacks.getSettings().navSettings;
      const penalty = nav.collectionGrid.lateralPenalty ?? 3;
      const orthogonalWeight = 2;
      let best = null;
      let bestScore = Infinity;

      candidates.forEach(candidate => {
        const rect = candidate.getBoundingClientRect();
        if (!isDirectionalMove(direction, sourceRect, rect)) return;

        const inBeam = isInBeam(direction, sourceRect, rect);
        const primaryGap = primaryEdgeDistance(direction, sourceRect, rect);
        const orthogonalGap = orthogonalEdgeDistance(direction, sourceRect, rect);
        const anchorOffset = preferredInline !== null && preferredInline !== undefined
          ? anchorDistance(direction, rect, preferredInline)
          : 0;
        const cDist = centerDistance(sourceRect, rect);

        let score;
        if (inBeam) {
          score = primaryGap * 1000 + anchorOffset * 100 + cDist;
        } else {
          score = (primaryGap + orthogonalWeight * orthogonalGap) * 1000 + cDist;
        }
        score += penalty * orthogonalGap;

        if (score < bestScore) {
          bestScore = score;
          best = candidate;
        }
      });

      return best;
    }

    function executeDomSpatialNav(direction) {
      const controllerFocusedElement = callbacks.getControllerFocusedElement();
      const source = controllerFocusedElement || document.activeElement || document.body;
      const sourceIsBody = source === document.body || source === document.documentElement;
      const sourceRect = source.getBoundingClientRect();
      const candidates = getSpatialCandidates(source);
      if (!candidates.length) return;

      let best;
      if (sourceIsBody) {
        best = pickInitialCandidate(sourceRect, candidates, direction);
      } else {
        best = pickBestCandidate(sourceRect, candidates, direction, null);
      }
      if (!best) return;

      const focusTarget = best.matches('a,button,[tabindex]')
        ? best
        : best.querySelector('a,button,[tabindex]:not([tabindex="-1"])');
      if (focusTarget) {
        callbacks.focusElement(focusTarget);
      } else {
        const previousFocusedElement = callbacks.getControllerFocusedElement();
        previousFocusedElement?.classList.remove('remapad-controller-focus');
        domSimulator.dispatchHoverEvents(previousFocusedElement, false);
        domSimulator.dispatchHoverEvents(best, true);
        best.classList.add('remapad-controller-focus');
        best.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' });
        callbacks.setControllerFocusedElement(best);
      }
    }

    function executeSpatialNav(direction) {
      const nav = callbacks.getSettings().navSettings;
      const rows = navigationRows();
      if (rows.length) {
        executeCollectionSpatialNav(direction, rows);
        return;
      }

      // A preset may only apply on some routes, or cards may still be loading.
      resetCollectionNavState();
      if (nav.strategy === 'dom-order') {
        callbacks.moveFocus(direction === 'down' || direction === 'right' ? 1 : -1);
      } else {
        executeDomSpatialNav(direction);
      }
    }

    function resetCollectionNavState() {
      clearActiveItem();
      setActiveCollectionEl(null);
      activeCollectionIndex = -1;
      preferredInlineX = null;
      hideCNavHUD(true);
    }

    return {
      executeCollectionNav,
      executeSpatialNav,
      resetCollectionNavState,
      hideCNavHUD,
      getCollectionConfig,
      getCollectionRows,
      getCollectionContainers,
      getCollectionItems,
      isActiveCollectionValid,
      activeCollectionIndex: () => activeCollectionIndex,
      activeItemIndex: () => activeItemIndex
    };
  }

  global.RemapadCS = global.RemapadCS || {};
  global.RemapadCS.NavigationController = { create };
})(typeof window !== 'undefined' ? window : globalThis);
