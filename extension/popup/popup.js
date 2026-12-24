// Cross-browser shim: Firefox exposes promise-based extension APIs on `browser`;
// Chrome MV3 exposes them on `chrome`. Alias so this file uses promise-based `browser.*`.
globalThis.browser = globalThis.browser || globalThis.chrome;

/**
 * IntentKeeper Popup Script
 *
 * All API calls routed through background worker to avoid CORS/PNA issues.
 */

// Intent keys that have per-intent toggles in the popup
const INTENT_KEYS = ['ragebait', 'fearmongering', 'hype', 'engagement_bait', 'divisive'];

// Settings elements
const elements = {
  enabled: document.getElementById('enabled'),
  showTags: document.getElementById('showTags'),
  blurRagebait: document.getElementById('blurRagebait'),
  hideEngagementBait: document.getElementById('hideEngagementBait'),
  threshold: document.getElementById('threshold'),
  thresholdValue: document.getElementById('thresholdValue'),
  status: document.getElementById('status'),
  statusText: document.getElementById('status-text'),
  pageScan: document.getElementById('page-scan')
};

/**
 * Load settings from storage
 */
async function loadSettings() {
  const stored = await browser.storage.local.get('intentkeeper_settings');
  const settings = stored.intentkeeper_settings || {};

  elements.enabled.checked = settings.enabled !== false;
  elements.showTags.checked = settings.showTags !== false;
  // === true, not !== false: with the default now off, an absent key means off
  elements.blurRagebait.checked = settings.blurRagebait === true;
  elements.hideEngagementBait.checked = settings.hideEngagementBait === true;

  const threshold = Math.round((settings.manipulationThreshold || 0.6) * 100);
  elements.threshold.value = threshold;
  elements.thresholdValue.textContent = `${threshold}%`;

  // Per-intent toggles (default all enabled)
  const intentEnabled = settings.intentEnabled || {};
  for (const key of INTENT_KEYS) {
    const el = document.getElementById(`intent-${key}`);
    if (el) el.checked = intentEnabled[key] !== false;
  }
}

/**
 * Save settings to storage
 */
async function saveSettings() {
  const intentEnabled = {};
  for (const key of INTENT_KEYS) {
    const el = document.getElementById(`intent-${key}`);
    if (el) intentEnabled[key] = el.checked;
  }

  const settings = {
    enabled: elements.enabled.checked,
    showTags: elements.showTags.checked,
    blurRagebait: elements.blurRagebait.checked,
    hideEngagementBait: elements.hideEngagementBait.checked,
    manipulationThreshold: parseInt(elements.threshold.value) / 100,
    intentEnabled
  };

  await browser.storage.local.set({ intentkeeper_settings: settings });
}

/**
 * Check API health via background worker.
 * Wraps sendMessage in a 5s timeout - MV3 service workers can be dormant
 * and Chrome sometimes fails to wake them, leaving sendMessage hanging forever.
 */
async function checkHealth() {
  try {
    const timeout = new Promise((_, reject) =>
      setTimeout(() => reject(new Error('timeout')), 5000)
    );
    const data = await Promise.race([
      browser.runtime.sendMessage({ type: 'CHECK_HEALTH' }),
      timeout
    ]);

    if (data && data.status === 'ok') {
      elements.status.className = 'status connected';
      elements.statusText.textContent = `Connected (${data.model})`;
    } else if (data && data.ollama_connected === false) {
      elements.status.className = 'status disconnected';
      elements.statusText.textContent = 'Ollama not connected';
    } else {
      elements.status.className = 'status disconnected';
      elements.statusText.textContent = 'Server not running';
    }
  } catch (e) {
    elements.status.className = 'status disconnected';
    elements.statusText.textContent = 'Server not running';
  }
}

// Event listeners
elements.enabled.addEventListener('change', saveSettings);
elements.showTags.addEventListener('change', saveSettings);
elements.blurRagebait.addEventListener('change', saveSettings);
elements.hideEngagementBait.addEventListener('change', saveSettings);

for (const key of INTENT_KEYS) {
  const el = document.getElementById(`intent-${key}`);
  if (el) el.addEventListener('change', saveSettings);
}

elements.threshold.addEventListener('input', () => {
  elements.thresholdValue.textContent = `${elements.threshold.value}%`;
});
elements.threshold.addEventListener('change', saveSettings);

// --- Corrections (Phase 6.5) ---

async function loadCorrectionsCount() {
  const stored = await browser.storage.local.get('ik_corrections');
  const count = (stored.ik_corrections || []).length;
  const countEl = document.getElementById('corrections-count');
  const descEl = document.getElementById('corrections-desc');
  if (countEl) countEl.textContent = count;
  if (descEl) {
    descEl.textContent = count === 0
      ? 'Hover a tag and click ✏️ to correct it'
      : `${count} correction${count === 1 ? '' : 's'} teaching your preferences`;
  }
}

document.getElementById('clear-corrections').addEventListener('click', async () => {
  await browser.storage.local.remove('ik_corrections');
  await loadCorrectionsCount();
});

// --- Allowlist (Phase 6.2) ---

async function loadAllowlist() {
  const stored = await browser.storage.local.get('ik_allowlist');
  const list = stored.ik_allowlist || [];
  const listEl = document.getElementById('allowlist-list');
  const emptyEl = document.getElementById('allowlist-empty');
  listEl.innerHTML = '';

  if (list.length === 0) {
    emptyEl.style.display = '';
    return;
  }
  emptyEl.style.display = 'none';

  for (const handle of list) {
    const row = document.createElement('div');
    row.style.cssText = 'display:flex;justify-content:space-between;align-items:center;padding:3px 0;';
    const span = document.createElement('span');
    span.style.cssText = 'font-size:11px;color:#9090b0;';
    span.textContent = handle;
    const btn = document.createElement('button');
    btn.dataset.handle = handle;
    btn.style.cssText = 'background:none;border:none;color:#555568;cursor:pointer;font-size:10px;padding:2px 4px;';
    btn.textContent = 'Remove';
    row.appendChild(span);
    row.appendChild(btn);
    row.querySelector('button').addEventListener('click', async (e) => {
      const h = e.currentTarget.dataset.handle;
      const s = await browser.storage.local.get('ik_allowlist');
      const updated = (s.ik_allowlist || []).filter(x => x !== h);
      await browser.storage.local.set({ ik_allowlist: updated });
      await loadAllowlist();
    });
    listEl.appendChild(row);
  }
}

document.getElementById('allowlist-add').addEventListener('click', async () => {
  const input = document.getElementById('allowlist-input');
  const raw = input.value.trim().toLowerCase();
  if (!raw) return;
  // Normalize: strip leading @ or u/
  const handle = raw.replace(/^@/, '').replace(/^u\//, '');
  if (!handle) return;
  const stored = await browser.storage.local.get('ik_allowlist');
  const list = stored.ik_allowlist || [];
  if (!list.includes(handle)) {
    list.push(handle);
    await browser.storage.local.set({ ik_allowlist: list });
  }
  input.value = '';
  await loadAllowlist();
});

document.getElementById('allowlist-input').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') document.getElementById('allowlist-add').click();
});

// Initialize. Guarded so importing this file under Node (Jest) doesn't fire the
// initial load calls before a test has set up the DOM / mocks; the browser popup
// (no `module`) runs them as before.
if (typeof module === 'undefined') {
  loadSettings();
  checkHealth();
  loadCorrectionsCount();
  loadAllowlist();
  loadPageScan();
}

// Expose functions for testing in Node (Jest). No-op in the browser popup.
if (typeof module !== 'undefined') {
  module.exports = {
    loadSettings,
    saveSettings,
    checkHealth,
    loadCorrectionsCount,
    loadAllowlist,
    INTENT_KEYS,
    loadPageScan,
  };
}


/**
 * Ask the current page what its adapter can see, and say so.
 *
 * This is the one place that can tell you an adapter has gone blind. When a
 * platform renames the selector we hang off, the page simply stops being
 * tagged - which looks exactly like a feed with nothing worth flagging.
 *
 * The status badge cannot carry it: it fades on a timer the 3s rescan keeps
 * resetting, and a settings page, a Shorts tab and a dead adapter all match
 * nothing, so it sat there crying wolf about working adapters. The popup is
 * read on demand, so none of that applies.
 *
 * Asked on demand, counted from the DOM at that moment. Nothing is stored and
 * nothing leaves the machine.
 */
async function loadPageScan() {
  if (!elements.pageScan) return;
  try {
    const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
    if (!tab || tab.id == null) return;

    const scan = await browser.tabs.sendMessage(tab.id, { type: 'GET_PAGE_SCAN' });
    if (!scan) return;

    elements.pageScan.hidden = false;
    elements.pageScan.className = 'page-scan';

    if (scan.disabled) {
      // The commonest state for someone opening the popup to look. A blank
      // panel here reads as the feature being broken.
      elements.pageScan.textContent =
        'intentKeeper is off. Posts on this page are not being read.';
      return;
    }

    if (scan.error) {
      // The selector code itself threw - which is adapter breakage, and the
      // thing this panel exists to surface.
      elements.pageScan.className = 'page-scan blind';
      elements.pageScan.textContent =
        `This page could not be scanned: ${scan.error}. The adapter may need updating.`;
      return;
    }

    if (!scan.platform) {
      // Enabled, but this page was loaded while it was off: init() bailed
      // early and nothing re-runs it when the toggle flips, so nothing is
      // being read and the user has no way to know.
      elements.pageScan.className = 'page-scan blind';
      elements.pageScan.textContent =
        'This page has not been scanned. Reload it to start reading posts.';
      return;
    }

    if (scan.onPage === 0) {
      // Stated as what was seen, not as a diagnosis: a settings page and a
      // broken adapter look identical from here, and only you can tell which.
      elements.pageScan.className = 'page-scan blind';
      elements.pageScan.textContent =
        `No ${scan.platform} posts recognised on this page. Normal on settings `
        + `and profile pages, and on a feed that is still loading; if it keeps `
        + `saying this on a loaded feed, the adapter may need updating.`;
      return;
    }

    // Additive, not first-match-wins. Ordering these as branches meant one
    // stale failure outranked two hundred successes for the life of the page,
    // and the vision-model hint could only ever fire on a feed that was 100%
    // media - a dead branch on any real page.
    const parts = [];
    if (scan.classified > 0) parts.push(`${scan.classified} classified`);
    if (scan.failed > 0) parts.push(`${scan.failed} failed`);
    if (scan.mediaUnanalyzed > 0) parts.push(`${scan.mediaUnanalyzed} media not analysed`);
    if (scan.skipped > 0) parts.push(`${scan.skipped} skipped`);

    const pending = scan.onPage - scan.classified - scan.failed
      - scan.mediaUnanalyzed - scan.skipped;
    if (pending > 0) parts.push(`${pending} pending`);

    elements.pageScan.textContent = `${scan.onPage} posts on this page: ${parts.join(', ')}`;

    if (scan.mediaUnanalyzed > 0) {
      // A configuration answer, not a fault - and it has to survive alongside
      // classified posts, because most feeds are a mixture.
      elements.pageScan.textContent +=
        '. Set OLLAMA_VISION_MODEL to include the media ones.';
    }
  } catch (e) {
    // Usually benign: no content script on this tab - a new tab, a different
    // site, or the page loaded before the extension did. Logged because this
    // is the extension's first use of browser.tabs, and a permission problem
    // here would be indistinguishable from the benign case: a panel that
    // never appears.
    if (typeof console !== 'undefined') {
      console.debug('IntentKeeper: page scan unavailable -', e && e.message);
    }
  }
}
