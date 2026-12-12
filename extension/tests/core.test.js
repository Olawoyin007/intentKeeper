/**
 * Tests for extension/core/classifier.js
 * Covers pure utility functions and the selector-building logic.
 */

const { hashContent, normalizeWhitespace, contentSignal, formatIntent, escapeHtml, buildSelector } = require('../core/classifier');

describe('hashContent', () => {
  test('same input produces same hash', () => {
    expect(hashContent('hello world')).toBe(hashContent('hello world'));
  });

  test('different inputs produce different hashes', () => {
    expect(hashContent('ragebait content')).not.toBe(hashContent('genuine content'));
  });

  test('returns a string', () => {
    expect(typeof hashContent('test')).toBe('string');
  });

  test('handles empty string', () => {
    expect(() => hashContent('')).not.toThrow();
  });

  test('handles unicode', () => {
    expect(() => hashContent('🔥💀🚨 breaking news')).not.toThrow();
    expect(hashContent('🔥 a')).not.toBe(hashContent('🔥 b'));
  });
});

describe('formatIntent', () => {
  test('formats all six v2 intents', () => {
    expect(formatIntent('ragebait')).toBe('Ragebait');
    expect(formatIntent('fearmongering')).toBe('Fear-mongering');
    expect(formatIntent('hype')).toBe('Hype');
    expect(formatIntent('engagement_bait')).toBe('Engagement Bait');
    expect(formatIntent('divisive')).toBe('Divisive');
    expect(formatIntent('genuine')).toBe('Genuine');
  });

  test('legacy intents merged in the 9->6 streamlining fall back to their raw string', () => {
    // clickbait -> hype, reaction_farming -> engagement_bait, neutral -> genuine.
    // These labels are no longer in the map; formatIntent returns them unchanged
    // rather than crashing, so any stale payload still renders something.
    expect(formatIntent('clickbait')).toBe('clickbait');
    expect(formatIntent('reaction_farming')).toBe('reaction_farming');
    expect(formatIntent('neutral')).toBe('neutral');
  });

  test('returns the raw string for unknown intents rather than crashing', () => {
    expect(formatIntent('unknown_future_intent')).toBe('unknown_future_intent');
  });
});

describe('escapeHtml', () => {
  test('escapes script tags', () => {
    expect(escapeHtml('<script>alert(1)</script>')).toBe('&lt;script&gt;alert(1)&lt;/script&gt;');
  });

  test('escapes ampersands', () => {
    expect(escapeHtml('cats & dogs')).toBe('cats &amp; dogs');
  });

  test('does not escape quotes - innerHTML only escapes <, >, &', () => {
    // div.textContent + div.innerHTML only escapes HTML structural characters,
    // not attribute-context characters like quotes. This is correct behaviour
    // for our use case (we're injecting into element content, not attributes).
    expect(escapeHtml('"hello"')).toBe('"hello"');
  });

  test('leaves plain text unchanged', () => {
    expect(escapeHtml('just some text')).toBe('just some text');
  });

  test('handles empty string', () => {
    expect(escapeHtml('')).toBe('');
  });
});

describe('normalizeWhitespace', () => {
  test('collapses internal runs of whitespace and newlines', () => {
    expect(normalizeWhitespace('a\n\n  b')).toBe('a b');
  });

  test('trims leading and trailing whitespace', () => {
    expect(normalizeWhitespace('  hello  ')).toBe('hello');
  });

  test('leaves an already-clean string unchanged', () => {
    expect(normalizeWhitespace('hello world')).toBe('hello world');
  });

  test('handles empty string', () => {
    expect(normalizeWhitespace('')).toBe('');
  });
});

describe('contentSignal', () => {
  // The minimum-signal skip in processItems compares this against MIN_CONTENT_LENGTH (20).

  test('strips adapter metadata brackets, keeps real text', () => {
    expect(contentSignal('[Author: SomeName] this is the real tweet body'))
      .toBe('this is the real tweet body');
  });

  test('strips multiple bracket tags (Reddit-style)', () => {
    expect(contentSignal('[r/news] [Flair: Politics] a genuine post title here'))
      .toBe('a genuine post title here');
  });

  test('strips URLs', () => {
    expect(contentSignal('check this https://t.co/abc123 out'))
      .toBe('check this out');
  });

  test('strips @handles', () => {
    expect(contentSignal('@alice @bob what do you all think'))
      .toBe('what do you all think');
  });

  test('a media-dominant post reduces to (near) nothing - it will be skipped', () => {
    // Video tweet with only author + video flag scraped: no readable content.
    const signal = contentSignal('[Author: SomeName] [Video tweet]');
    expect(signal).toBe('');
    expect(signal.length).toBeLessThan(20);
  });

  test('a real post stays above the skip threshold even with metadata', () => {
    const signal = contentSignal('[Author: X] [Context: reposted] the sky is falling and you should be very afraid');
    expect(signal.length).toBeGreaterThanOrEqual(20);
  });

  test('handles empty string', () => {
    expect(contentSignal('')).toBe('');
  });
});

describe('buildSelector', () => {
  const ATTR = 'data-intentkeeper-processed';

  test('single selector gets :not() appended', () => {
    const result = buildSelector('[data-testid="tweet"]', ATTR);
    expect(result).toBe(`[data-testid="tweet"]:not([${ATTR}])`);
  });

  test('each part of a comma-separated selector gets :not() - the multi-selector bug fix', () => {
    const base = 'ytd-rich-item-renderer, ytd-video-renderer, ytd-comment-thread-renderer';
    const result = buildSelector(base, ATTR);

    // Every part must have :not(), not just the last one
    result.split(',').forEach(part => {
      expect(part.trim()).toMatch(new RegExp(`:not\\(\\[${ATTR}\\]\\)$`));
    });
  });

  test('trims whitespace from each part', () => {
    const result = buildSelector('  foo  ,  bar  ', ATTR);
    expect(result).toBe(`foo:not([${ATTR}]), bar:not([${ATTR}])`);
  });

  test('all five YouTube selectors get filtered', () => {
    const youtubeBase = [
      'ytd-rich-item-renderer',
      'ytd-video-renderer',
      'ytd-compact-video-renderer',
      'ytd-watch-metadata',
      'ytd-comment-thread-renderer',
    ].join(', ');

    const result = buildSelector(youtubeBase, ATTR);
    const parts = result.split(',').map(s => s.trim());

    expect(parts).toHaveLength(5);
    parts.forEach(part => {
      expect(part).toContain(`:not([${ATTR}])`);
    });
  });
});

describe('GET_PAGE_SCAN - the message contract the popup depends on', () => {
  // The popup tests assert against a hand-written mock of this response, so
  // without this test renaming the message type or a response key on one side
  // only would fail nothing, and the feature would silently stop working.
  function handler() {
    jest.resetModules();
    chrome.runtime.onMessage.addListener.mockClear();
    require('../core/classifier.js');
    const calls = chrome.runtime.onMessage.addListener.mock.calls;
    return calls[calls.length - 1][0];
  }

  test('answers GET_PAGE_SCAN with the keys the popup reads', () => {
    const sendResponse = jest.fn();
    handler()({ type: 'GET_PAGE_SCAN' }, {}, sendResponse);

    expect(sendResponse).toHaveBeenCalledTimes(1);
    const reply = sendResponse.mock.calls[0][0];
    expect(Object.keys(reply).sort()).toEqual(
      ['classified', 'failed', 'mediaUnanalyzed', 'onPage', 'platform', 'skipped'].sort()
    );
  });

  test('reports no platform before init() has run', () => {
    // Fresh module: no adapter yet, so there is nothing to say and the popup
    // must stay silent rather than blame an adapter it has not seen.
    const sendResponse = jest.fn();
    handler()({ type: 'GET_PAGE_SCAN' }, {}, sendResponse);

    const reply = sendResponse.mock.calls[0][0];
    expect(reply.platform).toBeNull();
    expect(reply.onPage).toBe(0);
  });

  test('ignores messages it does not own', () => {
    const sendResponse = jest.fn();
    handler()({ type: 'SOMETHING_ELSE' }, {}, sendResponse);
    expect(sendResponse).not.toHaveBeenCalled();
  });
});
