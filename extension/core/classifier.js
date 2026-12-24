// Cross-browser shim: Firefox exposes promise-based extension APIs on `browser`;
// Chrome MV3 exposes them on `chrome`. Alias so this file uses promise-based `browser.*`.
globalThis.browser = globalThis.browser || globalThis.chrome;

/**
 * IntentKeeper Core - Shared Classification Engine
 *
 * Platform-agnostic classification pipeline. Each platform adapter
 * provides DOM selectors and content extractors; this module handles
 * everything else: settings, cache, batch API calls, visual treatments,
 * and the MutationObserver loop.
 *
 * Adapter interface:
 *   {
 *     platform: string,                   // 'twitter', 'youtube', etc.
 *     baseSelector: string,               // CSS selector for content items
 *     extractText(element): string,       // Extract classifiable text
 *     getContentElement(element): Element|null  // Element to blur (null = whole item)
 *   }
 *
 * Usage (from a platform script):
 *   IntentKeeperCore.init(adapter)
 */

const PROCESSED_ATTR = 'data-intentkeeper-processed';
const INTENT_ATTR = 'data-intentkeeper-intent';

// Minimum content length to bother classifying (matches server MIN_CONTENT_LENGTH)
const MIN_CONTENT_LENGTH = 20;

// Max items to send in one batch
const MAX_CONCURRENT = 5;

// Max cache entries before LRU eviction
const MAX_CACHE_SIZE = 1000;

// Content hash -> ClassificationResult
const classificationCache = new Map();

// Guard against concurrent processItems() re-entry
let isProcessing = false;

// Flag: new items arrived while a batch was in-flight
let pendingReprocess = false;

// Counts for status badge diagnostics
let foundCount = 0;
let classifiedCount = 0;

// The adapter this page is running, so the popup's answer can name it.
let activeAdapter = null;

// Whether the server has a vision model configured (reported by /health).
// When false, media-dominant posts are marked "not analyzed yet" rather than
// judged from scraped metadata. Flipped on once a vision model is plugged in.
let visionAvailable = false;

// Answers the popup's question about this page. Request-response only: the
// popup asks when the user opens it, and nothing is written down. A badge
// cannot carry this - it has a fade timer and a 3s rescan racing each other,
// and on a page that legitimately has no posts it would sit there crying wolf.
if (typeof browser !== 'undefined' && browser.runtime?.onMessage) {
  browser.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message?.type === 'GET_PAGE_SCAN') {
      try {
        if (!settings.enabled) {
          sendResponse({ platform: null, disabled: true });
          return false;
        }
        // Counted now, from the DOM, not accumulated: accumulated state needed
        // resetting on navigation, which only YouTube reports.
        // Scoped to the adapter's own elements and skipping hidden subtrees -
        // YouTube keeps the home feed in the DOM behind [hidden] after you
        // open a video, and counting it reported the previous page.
        const els = activeAdapter
          ? Array.from(document.querySelectorAll(activeAdapter.baseSelector))
              .filter((el) => !el.closest('[hidden]'))
          : [];
        const outcome = (v) => els.filter((el) => el.getAttribute(PROCESSED_ATTR) === v).length;
        sendResponse({
          platform: activeAdapter ? activeAdapter.platform : null,
          onPage: els.length,
          classified: outcome('true'),
          failed: outcome('failed'),
          mediaUnanalyzed: outcome('media-unanalyzed'),
          // Deliberate outcomes, not pending ones: thin text and allowlisted
          // authors. Without these they read as "none classified yet" forever.
          skipped: outcome('skipped') + outcome('allowed'),
        });
      } catch (e) {
        // The selector code itself failed - which is adapter breakage, and
        // exactly what this feature exists to surface. Report it rather than
        // letting the port close and look like an unsupported tab.
        sendResponse({ platform: null, error: (e && e.message) || String(e) });
      }
    }
    return false;
  });
}

// Debug logger - only logs when debug._enabled is true
const debug = {
  _enabled: false,
  log: (...args) => { if (debug._enabled) console.log('IntentKeeper:', ...args); },
  error: (...args) => console.error('IntentKeeper:', ...args),
  warn: (...args) => { if (debug._enabled) console.warn('IntentKeeper:', ...args); },
};

// Settings (loaded from storage, kept in sync via onChanged)
let settings = {
  enabled: true,
  showTags: true,
  blurRagebait: false,   // tag-only default - see KNOWN_LIMITS.md
  hideEngagementBait: false,
  manipulationThreshold: 0.6,
  intentEnabled: {
    ragebait: true,
    fearmongering: true,
    hype: true,
    engagement_bait: true,
    divisive: true
  }
};

// --- Utilities ---

/**
 * djb2 hash for cache keys - fast with good distribution for strings.
 */
function hashContent(str) {
  let hash = 5381;
  for (let i = 0; i < str.length; i++) {
    hash = ((hash << 5) + hash) + str.charCodeAt(i);
    hash = hash & hash; // Convert to 32-bit integer
  }
  return hash.toString(36);
}

function escapeHtml(str) {
  const div = document.createElement('div');
  div.textContent = str;
  return div.innerHTML;
}

/**
 * Collapse internal runs of whitespace/newlines to a single space and trim.
 * Keeps cache keys stable and length checks meaningful across platforms.
 */
function normalizeWhitespace(str) {
  return str.replace(/\s+/g, ' ').trim();
}

/**
 * Strip out everything that carries no readable content - adapter metadata
 * (`[Author: X]`, `[r/news]`, `[Video tweet]`), URLs, and @handles - and return
 * what's left. Used only to decide whether a post has enough real text to be
 * worth classifying; the full text (handles and all) is still what gets sent to
 * the classifier when a post is not skipped. Media-dominant posts scrape down to
 * mostly metadata, so this is what the minimum-signal skip in processItems tests.
 */
function contentSignal(str) {
  return str
    .replace(/\[[^\]]*\]/g, ' ')      // adapter metadata brackets
    .replace(/https?:\/\/\S+/g, ' ')  // URLs
    .replace(/@\w+/g, ' ')            // @handles / mentions
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Human-readable label for each intent, including YouTube-specific intents
 * added in Phase 3.
 */
function formatIntent(intent) {
  const labels = {
    ragebait: 'Ragebait',
    fearmongering: 'Fear-mongering',
    hype: 'Hype',
    engagement_bait: 'Engagement Bait',
    divisive: 'Divisive',
    genuine: 'Genuine',
  };
  return labels[intent] || intent;
}

// --- Settings ---

async function loadSettings() {
  try {
    const stored = await browser.storage.local.get('intentkeeper_settings');
    if (stored.intentkeeper_settings) {
      settings = { ...settings, ...stored.intentkeeper_settings };
    }
  } catch (e) {
    debug.log('Using default settings');
  }
}

// React to settings/allowlist changes without requiring a page reload
browser.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  if (changes.intentkeeper_settings) {
    const newSettings = changes.intentkeeper_settings.newValue;
    if (newSettings) {
      settings = { ...settings, ...newSettings };
      debug.log('Settings updated');
    }
  }
  if (changes.ik_allowlist) {
    allowlist = new Set(changes.ik_allowlist.newValue || []);
    debug.log('Allowlist updated', allowlist.size, 'entries');
  }
});

// --- Allowlist (Phase 6.2) ---

const ALLOWLIST_KEY = 'ik_allowlist';

// In-memory Set for O(1) lookup during processItems()
let allowlist = new Set();

async function loadAllowlist() {
  try {
    const stored = await browser.storage.local.get(ALLOWLIST_KEY);
    allowlist = new Set(stored[ALLOWLIST_KEY] || []);
  } catch (e) {
    debug.log('Failed to load allowlist');
  }
}

// --- Corrections (Phase 6.5) ---

const CORRECTIONS_KEY = 'ik_corrections';
const MAX_CORRECTIONS = 100;
const ALL_INTENTS = ['ragebait', 'fearmongering', 'hype', 'engagement_bait', 'divisive', 'genuine'];

async function saveCorrection(snippet, originalIntent, correctedIntent) {
  try {
    const stored = await browser.storage.local.get(CORRECTIONS_KEY);
    const corrections = stored[CORRECTIONS_KEY] || [];
    corrections.push({
      snippet: snippet.slice(0, 200),
      originalIntent,
      correctedIntent,
      timestamp: Date.now(),
    });
    // LRU: keep most recent MAX_CORRECTIONS
    if (corrections.length > MAX_CORRECTIONS) corrections.splice(0, corrections.length - MAX_CORRECTIONS);
    await browser.storage.local.set({ [CORRECTIONS_KEY]: corrections });
    debug.log(`Correction saved: ${originalIntent} -> ${correctedIntent}`);
  } catch (e) {
    debug.error('Failed to save correction', e);
  }
}

async function getCorrectionsCount() {
  try {
    const stored = await browser.storage.local.get(CORRECTIONS_KEY);
    return (stored[CORRECTIONS_KEY] || []).length;
  } catch (e) {
    return 0;
  }
}

async function clearCorrections() {
  await browser.storage.local.remove(CORRECTIONS_KEY);
}

/**
 * Show a small correction picker dropdown below the given tag element.
 * Dismisses if the user clicks outside or selects an intent.
 */
function showCorrectionPicker(tag, content, originalIntent) {
  // Remove any existing picker
  document.querySelectorAll('.ik-correction-picker').forEach(p => p.remove());

  const picker = document.createElement('div');
  picker.className = 'ik-correction-picker';
  picker.innerHTML = `
    <div class="ik-cp-label">This is actually:</div>
    ${ALL_INTENTS.filter(i => i !== originalIntent).map(i =>
      `<button class="ik-cp-btn" data-intent="${i}">${escapeHtml(formatIntent(i))}</button>`
    ).join('')}
    <button class="ik-cp-btn ik-cp-cancel">Cancel</button>
  `;

  // Position below the tag
  const rect = tag.getBoundingClientRect();
  picker.style.top = `${rect.bottom + window.scrollY + 4}px`;
  picker.style.left = `${rect.left + window.scrollX}px`;
  document.body.appendChild(picker);

  picker.querySelectorAll('.ik-cp-btn[data-intent]').forEach(btn => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const correctedIntent = btn.dataset.intent;
      await saveCorrection(content, originalIntent, correctedIntent);
      // Update tag visually to confirmed state
      tag.classList.add('ik-corrected');
      tag.title = `You corrected this to: ${formatIntent(correctedIntent)}`;
      picker.remove();
    });
  });

  picker.querySelector('.ik-cp-cancel').addEventListener('click', (e) => {
    e.stopPropagation();
    picker.remove();
  });

  // Click outside closes picker
  const dismiss = (e) => {
    if (!picker.contains(e.target)) {
      picker.remove();
      document.removeEventListener('click', dismiss);
    }
  };
  setTimeout(() => document.addEventListener('click', dismiss), 0);
}

// --- Cache ---

function cacheResult(content, result) {
  const cacheKey = hashContent(content);
  classificationCache.set(cacheKey, result);
  // LRU eviction: Map preserves insertion order, so oldest key is first
  if (classificationCache.size > MAX_CACHE_SIZE) {
    const firstKey = classificationCache.keys().next().value;
    classificationCache.delete(firstKey);
  }
}

function getCached(content) {
  const cacheKey = hashContent(content);
  return classificationCache.get(cacheKey) || null;
}

// --- API ---

/**
 * Classify a batch of items via the background service worker.
 * Each item is { content: string, mediaUrls: string[] }.
 * Returns a Map of content -> ClassificationResult.
 * Cache hits are served immediately; only uncached items go to the API.
 */
async function classifyBatch(batchItems, platform) {
  const results = new Map();
  const uncached = [];

  for (const item of batchItems) {
    const cached = getCached(item.content);
    if (cached) {
      results.set(item.content, cached);
    } else {
      uncached.push(item);
    }
  }

  if (uncached.length === 0) return results;

  try {
    const items = uncached.map(({ content, mediaUrls }) => ({
      content,
      source: platform,
      ...(mediaUrls && mediaUrls.length > 0 ? { media_urls: mediaUrls } : {})
    }));
    const batchResults = await browser.runtime.sendMessage({
      type: 'CLASSIFY_BATCH',
      items
    });

    if (batchResults && Array.isArray(batchResults)) {
      for (let i = 0; i < uncached.length; i++) {
        const result = batchResults[i];
        if (result) {
          cacheResult(uncached[i].content, result);
          results.set(uncached[i].content, result);
        }
      }
    }
  } catch (e) {
    debug.error('Batch classification failed', e.message || e);
  }

  return results;
}

// --- Visual Treatments ---

// Low-confidence threshold (Phase 6.4 spec): below this, the label is muted and
// gets a "?" suffix. High confidence needs no constant - it's the default treatment.
const CONFIDENCE_LOW = 0.65;

function applyTag(element, intent, confidence, content) {
  const tag = document.createElement('div');
  const uncertain = confidence < CONFIDENCE_LOW;
  tag.className = `intentkeeper-tag intentkeeper-tag-${intent}${uncertain ? ' intentkeeper-tag--uncertain' : ''}`;
  const label = escapeHtml(formatIntent(intent));
  tag.innerHTML = `&#x1f6e1;&#xfe0f; ${label}${uncertain ? ' ?' : ''}<span class="ik-correct-btn" title="Correct this label">&#x270F;&#xFE0F;</span>`;
  tag.title = `Classified as ${label} (confidence: ${(confidence * 100).toFixed(0)}%)`;
  element.style.position = 'relative';
  element.insertBefore(tag, element.firstChild);

  tag.querySelector('.ik-correct-btn').addEventListener('click', (e) => {
    e.stopPropagation();
    showCorrectionPicker(tag, content, intent);
  });
}

/**
 * Mark a media-dominant post as not yet analyzed. The post is mostly image or
 * video with too little text to classify, and no vision model is configured to
 * read the media - so intentKeeper makes no manipulation judgement and says so
 * plainly, rather than guessing from scraped metadata. Honest placeholder until
 * a vision model is plugged in (OLLAMA_VISION_MODEL). Respects the tag toggle:
 * with tags off it just marks the item processed so it is not re-scanned.
 */
function applyNotAnalyzed(element) {
  element.setAttribute(PROCESSED_ATTR, 'media-unanalyzed');
  if (!settings.showTags) return;
  const tag = document.createElement('div');
  tag.className = 'intentkeeper-tag intentkeeper-tag--unanalyzed';
  tag.textContent = 'Media - not analyzed yet';
  tag.title = 'This post is mostly image or video. No vision model is configured, so it has not been judged.';
  element.style.position = 'relative';
  element.insertBefore(tag, element.firstChild);
}

/**
 * Blur the content area within an element, with a reveal button.
 *
 * Uses adapter.getContentElement() to find the sub-element to blur.
 * Uses optional adapter.getBlurContainer() to find where to anchor the overlay.
 * If getBlurContainer is not defined (or returns null), the overlay covers
 * the whole item element (Twitter behaviour). When defined, the overlay is
 * scoped to a sub-container - e.g. just the thumbnail on a YouTube card,
 * leaving the title visible but the image obscured.
 */
function applyBlur(element, intent, reasoning, confidence, adapter) {
  const overlay = document.createElement('div');
  overlay.className = 'intentkeeper-overlay';
  const uncertain = confidence < CONFIDENCE_LOW;
  const label = escapeHtml(formatIntent(intent));
  const confidenceNote = uncertain
    ? `<span class="intentkeeper-confidence intentkeeper-confidence--low">Low confidence (${(confidence * 100).toFixed(0)}%)</span>`
    : '';
  overlay.innerHTML = `
    <div class="intentkeeper-warning">
      <span class="intentkeeper-icon">&#x1f6e1;&#xfe0f;</span>
      <span class="intentkeeper-label">${label}${uncertain ? ' ?' : ''}</span>
      ${confidenceNote}
      <span class="intentkeeper-reason">${escapeHtml(reasoning)}</span>
      <button class="intentkeeper-reveal">Show anyway</button>
    </div>
  `;

  const contentEl = adapter.getContentElement(element);
  if (contentEl) {
    contentEl.classList.add('intentkeeper-blurred');
  }

  // Overlay anchors to the blur container if the adapter provides one,
  // otherwise falls back to the whole item element.
  const blurContainer = adapter.getBlurContainer
    ? (adapter.getBlurContainer(element) || element)
    : element;

  blurContainer.style.position = 'relative';
  blurContainer.style.overflow = 'hidden';
  blurContainer.appendChild(overlay);

  overlay.querySelector('.intentkeeper-reveal').addEventListener('click', (e) => {
    e.stopPropagation();
    if (contentEl) contentEl.classList.remove('intentkeeper-blurred');
    overlay.remove();
  });
}

function applyHide(element, intent) {
  element.classList.add('intentkeeper-hidden');

  const showBar = document.createElement('div');
  showBar.className = 'intentkeeper-hidden-bar';
  showBar.innerHTML = `
    <span>&#x1f6e1;&#xfe0f; Hidden: ${escapeHtml(formatIntent(intent))}</span>
    <button class="intentkeeper-show">Show</button>
  `;

  element.parentNode.insertBefore(showBar, element);

  showBar.querySelector('.intentkeeper-show').addEventListener('click', () => {
    element.classList.remove('intentkeeper-hidden');
    showBar.remove();
  });
}

function applyTreatment(element, classification, adapter, content) {
  if (!classification) return;

  const { intent, action, manipulation_score, confidence, reasoning } = classification;

  element.setAttribute(PROCESSED_ATTR, 'true');
  element.setAttribute(INTENT_ATTR, intent);
  classifiedCount++;
  updateStatusBadge();

  // Phase 6.1: per-intent kill switch - pass through with no treatment if disabled
  const intentEnabled = settings.intentEnabled || {};
  if (intentEnabled[intent] === false) {
    return;
  }

  if (settings.showTags) {
    applyTag(element, intent, confidence, content || '');
  }

  if (manipulation_score >= settings.manipulationThreshold) {
    if (action === 'blur' && settings.blurRagebait) {
      applyBlur(element, intent, reasoning, confidence, adapter);
    } else if (action === 'hide' && settings.hideEngagementBait) {
      applyHide(element, intent);
    }
  }
}

// --- Processing Pipeline ---

/**
 * Build a querySelectorAll-compatible selector that excludes already-processed
 * items. Applies :not() to each comma-separated part individually so that
 * multi-selector baseSelectors (e.g. YouTube's five ytd-* types) are all
 * filtered - not just the last one.
 */
function buildSelector(baseSelector, processedAttr) {
  return baseSelector
    .split(',')
    .map(s => `${s.trim()}:not([${processedAttr}])`)
    .join(', ');
}

/**
 * Find all unprocessed items on the page, extract their text via the adapter,
 * classify in batches of MAX_CONCURRENT, and apply visual treatments.
 *
 * Guarded against concurrent re-entry: if new items arrive while a batch is
 * in-flight, they're queued for an immediate follow-up pass.
 */
async function processItems(adapter) {
  if (!settings.enabled) return;

  if (isProcessing) {
    pendingReprocess = true;
    return;
  }

  isProcessing = true;
  try {
    updateStatusBadge('scanning');
    const selector = buildSelector(adapter.baseSelector, PROCESSED_ATTR);
    const items = Array.from(document.querySelectorAll(selector));

    const itemData = [];
    for (const item of items) {
      const text = normalizeWhitespace(adapter.extractText(item));
      const mediaUrls = adapter.extractMediaUrls ? adapter.extractMediaUrls(item) : [];
      // A post scrapes down to mostly metadata/handles/URLs has too little real
      // text to classify on words alone. What we do then depends on the media:
      const hasSignal = contentSignal(text).length >= MIN_CONTENT_LENGTH;
      const mediaOnly = !hasSignal && mediaUrls.length > 0;

      if (!hasSignal && !mediaOnly) {
        // Thin text and no media: genuinely nothing to classify. Silent skip.
        // Empty string means the element is still loading (lazy render) - leave
        // it unmarked so the next observer pass can pick it up.
        if (text.length > 0) {
          item.setAttribute(PROCESSED_ATTR, 'skipped');
        }
        continue;
      }

      if (mediaOnly && !visionAvailable) {
        // Image/video post with too little text, and no vision model configured
        // to actually read the media. Don't fabricate a verdict from scraped
        // alt-text/metadata - mark it honestly as "not analyzed yet". When a
        // vision model is plugged in (visionAvailable), this branch is skipped
        // and the post flows through to be classified with image context.
        applyNotAnalyzed(item);
        continue;
      }

      // Skip classification for allowlisted authors
      if (adapter.extractAuthor) {
        const author = adapter.extractAuthor(item);
        if (author && allowlist.has(author)) {
          item.setAttribute(PROCESSED_ATTR, 'allowed');
          continue;
        }
      }
      item.classList.add('intentkeeper-classifying');
      foundCount++;
      itemData.push({ item, text, mediaUrls });
    }

    for (let i = 0; i < itemData.length; i += MAX_CONCURRENT) {
      const batch = itemData.slice(i, i + MAX_CONCURRENT);
      const batchItems = batch.map(d => ({ content: d.text, mediaUrls: d.mediaUrls }));
      const results = await classifyBatch(batchItems, adapter.platform);

      for (const { item, text } of batch) {
        item.classList.remove('intentkeeper-classifying');
        const classification = results.get(text) || null;
        if (classification) {
          applyTreatment(item, classification, adapter, text);
        } else {
          item.setAttribute(PROCESSED_ATTR, 'failed');
          updateStatusBadge();
        }
      }
    }
  } finally {
    isProcessing = false;

    if (pendingReprocess) {
      pendingReprocess = false;
      processItems(adapter);
    }
  }
}

// --- Status Badge ---

function createStatusBadge(platform, connected) {
  const existing = document.getElementById('intentkeeper-status-badge');
  if (existing) existing.remove();

  const badge = document.createElement('div');
  badge.id = 'intentkeeper-status-badge';
  if (!connected) badge.classList.add('ik-disconnected');

  const label = platform.charAt(0).toUpperCase() + platform.slice(1);
  badge.innerHTML = `
    <span class="ik-dot"></span>
    <span class="ik-label">&#x1f6e1;&#xfe0f; ${label}</span>
    <span class="ik-count"></span>
  `;
  document.body.appendChild(badge);

  if (connected) {
    badge._hideTimer = setTimeout(() => badge.classList.add('ik-faded'), 4000);
  }
  return badge;
}

function updateStatusBadge(state) {
  const badge = document.getElementById('intentkeeper-status-badge');
  if (!badge) return;
  const countEl = badge.querySelector('.ik-count');
  if (countEl) {
    if (state === 'scanning') {
      countEl.textContent = '· scanning...';
    } else if (foundCount > 0 && classifiedCount === 0) {
      // Items found but nothing classified - likely API issue
      countEl.textContent = `· ${foundCount} found, 0 classified`;
      badge.classList.add('ik-warn');
    } else if (classifiedCount > 0) {
      countEl.textContent = `· ${classifiedCount} classified`;
      badge.classList.remove('ik-warn');
    } else {
      countEl.textContent = '';
    }
  }
  badge.classList.remove('ik-faded');
  clearTimeout(badge._hideTimer);
  // Don't auto-hide if there's a warning
  if (!badge.classList.contains('ik-warn')) {
    badge._hideTimer = setTimeout(() => badge.classList.add('ik-faded'), 3000);
  }
}

function setupObserver(adapter) {
  const observer = new MutationObserver(() => {
    // 200ms debounce balances responsiveness with avoiding excessive calls
    clearTimeout(window.intentkeeperTimeout);
    window.intentkeeperTimeout = setTimeout(() => processItems(adapter), 200);
  });

  observer.observe(document.body, {
    childList: true,
    subtree: true,
    // Also watch text node changes - catches platforms that update existing
    // elements' text content (e.g. YouTube recycling card elements on scroll)
    characterData: true
  });

  // Periodic fallback scan every 3s. Catches any items the MutationObserver
  // missed (e.g. content rendered via requestAnimationFrame after mutations).
  setInterval(() => processItems(adapter), 3000);
}

// --- Public API ---

// Expose utility functions for testing in Node (Jest/jsdom)
if (typeof module !== 'undefined') {
  module.exports = { hashContent, normalizeWhitespace, contentSignal, formatIntent, escapeHtml, buildSelector };
}

window.IntentKeeperCore = {
  async init(adapter) {
    debug.log(`Initializing [${adapter.platform}]...`);

    await loadSettings();
    await loadAllowlist();

    if (!settings.enabled) {
      debug.log('Disabled');
      return;
    }

    let connected = false;
    try {
      const health = await browser.runtime.sendMessage({ type: 'CHECK_HEALTH' });
      if (!health || health.status === 'disconnected') {
        debug.error('API not available');
        createStatusBadge(adapter.platform, false);
        return;
      }
      connected = true;
      visionAvailable = !!health.vision;
      debug.log(`API connected (model: ${health.model}, vision: ${visionAvailable})`);
    } catch (e) {
      debug.error('Cannot connect to background worker', e.message || e);
      createStatusBadge(adapter.platform, false);
      return;
    }

    createStatusBadge(adapter.platform, connected);
    // Only now: past the enabled check, past the health check, and about to
    // scan. Before this point the popup has nothing true to say about the
    // page, and saying it anyway blamed the adapter for a disabled extension
    // or an unreachable server.
    activeAdapter = adapter;
    processItems(adapter);
    setupObserver(adapter);

    // Optional SPA navigation hook - platform adapters implement this
    // to reset counts and re-scan after client-side navigation completes.
    if (adapter.setupNavigation) {
      adapter.setupNavigation(() => {
        foundCount = 0;
        classifiedCount = 0;
        processItems(adapter);
      });
    }

    debug.log(`Active [${adapter.platform}]`);
  }
};
