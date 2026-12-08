'use strict';

(() => {
  const MEDIA_PREFIX = 'https://video.twimg.com/';
  const mediaUrls = new Set();
  let lastSignature = '';

  function remember(url) {
    if (typeof url !== 'string' || !url.startsWith(MEDIA_PREFIX)) return;
    if (!/\.(mp4|m3u8)(?:$|\?)/i.test(url)) return;
    mediaUrls.add(url);
    if (mediaUrls.size > 30) mediaUrls.delete(mediaUrls.values().next().value);
  }

  function scanEntries() {
    for (const entry of performance.getEntriesByType('resource')) remember(entry.name);
    const signature = [...mediaUrls].join('|');
    if (!signature || signature === lastSignature) return;
    lastSignature = signature;
    document.documentElement.dataset.xmdMediaUrls = signature;
  }

  const originalFetch = window.fetch;
  if (typeof originalFetch === 'function') {
    window.fetch = function patchedFetch(input) {
      try {
        const url = typeof input === 'string' ? input : input?.url;
        remember(url);
      } catch {}
      return originalFetch.apply(this, arguments);
    };
  }

  const originalOpen = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function patchedOpen(_method, url) {
    try {
      remember(String(url));
    } catch {}
    return originalOpen.apply(this, arguments);
  };

  new PerformanceObserver(scanEntries).observe({ type: 'resource', buffered: true });
  window.addEventListener('load', scanEntries, { once: true });
  setInterval(scanEntries, 2500);
})();
