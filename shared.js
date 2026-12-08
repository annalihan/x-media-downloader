(function attachXMediaShared(globalScope) {
  'use strict';

  const SYNCDICATION_ENDPOINT = 'https://cdn.syndication.twimg.com/tweet-result';
  const VIDEO_HOSTS = new Set(['video.twimg.com']);

  function generateTweetToken(tweetId) {
    const token = ((Number(tweetId) / 1e15) * Math.PI)
      .toString(36)
      .replace(/(0+|\.)/g, '');
    return token || '';
  }

  function parsePostUrl(input, fallbackUrl = '') {
    let candidate = String(input || '').trim();
    if (!candidate && fallbackUrl) candidate = String(fallbackUrl).trim();
    if (!candidate) return null;

    if (/^\d+$/.test(candidate)) {
      return {
        postId: candidate,
        username: '',
        mediaIndex: 0,
        canonicalUrl: `https://x.com/i/status/${candidate}`,
      };
    }

    if (!/^[a-z][a-z\d+.-]*:\/\//i.test(candidate)) {
      candidate = `https://${candidate}`;
    }

    let parsed;
    try {
      parsed = new URL(candidate);
    } catch {
      return null;
    }

    const hostname = parsed.hostname.toLowerCase().replace(/^www\./, '');
    if (!['x.com', 'twitter.com', 'mobile.twitter.com'].includes(hostname)) {
      return null;
    }

    const segments = parsed.pathname.split('/').filter(Boolean);
    const statusIndex = segments.findIndex((segment) => /^(status|statuses)$/i.test(segment));
    if (statusIndex < 0 || !/^\d+$/.test(segments[statusIndex + 1] || '')) {
      return null;
    }

    const username = statusIndex > 0 ? segments[statusIndex - 1] : '';
    const postId = segments[statusIndex + 1];
    const mediaSegment = segments[statusIndex + 2];
    const mediaIndex = /^(video|photo)$/i.test(mediaSegment || '')
      ? Math.max(1, Number(segments[statusIndex + 3]) || 1)
      : 0;

    return {
      postId,
      username,
      mediaIndex,
      canonicalUrl: `https://x.com/${username || 'i'}/status/${postId}`,
    };
  }

  function normalizeTitle(value) {
    return String(value || '')
      .replace(/\s+/g, ' ')
      .replace(/[\\/:*?"<>|]/g, '')
      .trim()
      .slice(0, 72);
  }

  function resolutionFromUrl(url) {
    const match = String(url || '').match(/\/(\d{2,5})x(\d{2,5})\//);
    if (!match) return { width: 0, height: 0, pixels: 0 };
    const width = Number(match[1]);
    const height = Number(match[2]);
    return { width, height, pixels: width * height };
  }

  function bitrateFromUrl(url) {
    const match = String(url || '').match(/\/(\d{3,7})(?:\/|\.mp4)/);
    return match ? Number(match[1]) : 0;
  }

  function mediaKind(post, media) {
    const type = String((media && media.type) || post.type || '').toLowerCase();
    const originalType = String(media?.originalType || '').toLowerCase();
    if (originalType === 'animated_gif' || type === 'animated_gif' || type.includes('gif')) {
      return 'gif';
    }
    if (type === 'video' || type.includes('animated')) return 'video';
    return 'media';
  }

  function normalizeVariant(variant) {
    const url = String(variant?.url || variant?.src || '');
    if (!url) return null;
    const type = String(variant?.content_type || variant?.type || '').toLowerCase();
    const resolution = resolutionFromUrl(url);
    return {
      url,
      type,
      width: resolution.width,
      height: resolution.height,
      pixels: resolution.pixels,
      bitrate: Number(variant?.bitrate) || bitrateFromUrl(url),
      isMp4: type === 'video/mp4' || /\.mp4(?:\?|$)/i.test(url),
      isHls:
        type === 'application/x-mpegurl' || type === 'application/vnd.apple.mpegurl' || /\.m3u8(?:\?|$)/i.test(url),
    };
  }

  function bestVariant(media, maxHeight = Infinity) {
    const variants = (media?.variants || []).map(normalizeVariant).filter(Boolean);
    const mp4s = variants.filter((variant) => variant.isMp4);
    const eligible = mp4s.filter((variant) => !variant.height || variant.height <= maxHeight);
    const pool = eligible.length ? eligible : mp4s;
    return pool.sort(
      (left, right) =>
        right.pixels - left.pixels || right.bitrate - left.bitrate || right.width - left.width,
    )[0] || variants.find((variant) => variant.isHls) || null;
  }

  function normalizePostData(raw, target) {
    const tweet = raw?.data?.tweetResult?.result || raw?.data?.tweetResult || raw;
    if (!tweet) throw new Error('X returned no post data');

    const legacy = tweet.legacy || tweet;
    const user = tweet.core?.user_results?.result || tweet.user || raw?.user || {};
    const username =
      user.core?.screen_name || user.legacy?.screen_name || user.screen_name || target?.username || '';
    const displayName =
      user.core?.name || user.legacy?.name || user.name || username || 'X post';
    const postId = legacy.id_str || tweet.rest_id || target?.postId || '';

    let text = legacy.full_text || legacy.text || tweet.text || raw?.text || '';
    const noteText = tweet.note_tweet?.note_tweet_results?.result?.text;
    if (noteText) text = noteText;
    text = text.replace(/https:\/\/t\.co\/\w+/g, '').trim();

    let mediaDetails = [];
    const legacyMedia = legacy.extended_entities?.media || legacy.entities?.media || [];
    if (legacyMedia.length) {
      mediaDetails = legacyMedia
        .filter((item) => item.type === 'video' || item.type === 'animated_gif')
        .map((item) => ({
          type: item.type,
          poster: item.media_url_https || item.media_url || '',
          durationMs: Number(item.video_info?.duration_millis) || 0,
          variants: item.video_info?.variants || [],
          expandedUrl: item.expanded_url || '',
        }));
    }

    if (!mediaDetails.length && Array.isArray(raw?.mediaDetails)) {
      mediaDetails = raw.mediaDetails
        .filter((item) => item.type === 'video' || item.type === 'animated_gif')
        .map((item) => ({
          type: item.type,
          poster: item.media_url_https || item.media_url || '',
          durationMs: Number(item.video_info?.duration_millis) || 0,
          variants: item.video_info?.variants || [],
          expandedUrl: item.expanded_url || '',
        }));
    }

    if (!mediaDetails.length && raw?.video?.variants?.length) {
      mediaDetails = [
        {
          type: raw.type || 'video',
          poster: raw.video.poster || '',
          durationMs: Number(raw.video.durationMs) || 0,
          variants: raw.video.variants || [],
          expandedUrl: '',
        },
      ];
    }

    const media = mediaDetails
      .map((item, index) => {
        const best = bestVariant(item);
        return {
          key: `${postId}:${index}`,
          index,
          type: mediaKind({ type: item.type }, item),
          originalType: item.type,
          poster: item.poster,
          durationMs: item.durationMs,
          variants: (item.variants || []).map(normalizeVariant).filter(Boolean),
          best,
          width: best?.width || 0,
          height: best?.height || 0,
          expandedUrl: item.expandedUrl,
        };
      })
      .filter((item) => item.best);

    if (!media.length) {
      throw new Error('This post has no downloadable GIF or video');
    }

    return {
      postId,
      username,
      displayName,
      title: normalizeTitle(text) || `${displayName} ${postId}`,
      text,
      canonicalUrl: `https://x.com/${username || 'i'}/status/${postId}`,
      media,
      source: 'syndication',
    };
  }

  async function fetchWithTimeout(url, options = {}, timeoutMs = 15000) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await fetch(url, { ...options, signal: controller.signal });
    } finally {
      clearTimeout(timer);
    }
  }

  async function fetchPost(postId, username = '', lang = 'en') {
    const params = new URLSearchParams({
      id: postId,
      token: generateTweetToken(postId),
      lang,
    });
    const response = await fetchWithTimeout(`${SYNCDICATION_ENDPOINT}?${params}`, {
      credentials: 'omit',
      headers: { Accept: 'application/json' },
    });
    if (!response.ok) {
      throw new Error(`X media lookup failed (${response.status})`);
    }
    const raw = await response.json();
    return normalizePostData(raw, { postId, username });
  }

  async function fetchPageInfo(tabUrl = '', storedInfo = null, tabId = null) {
    if (storedInfo?.url === tabUrl && Date.now() - Number(storedInfo.timestamp) < 120_000) {
      return storedInfo;
    }
    if (tabId != null) {
      try {
        const message = await chrome.tabs.sendMessage(tabId, { type: 'XMD_PAGE_INFO' });
        if (message?.ok && message.page) {
          return { ...message.page, url: tabUrl, timestamp: Date.now() };
        }
      } catch {}
    }
    if (!tabUrl) return null;
    try {
      const response = await fetchWithTimeout(
        tabUrl,
        { credentials: 'omit', cache: 'no-store', headers: { Accept: 'text/html' } },
        12000,
      );
      if (!response.ok) return null;
      return parsePageInfo(await response.text(), tabUrl);
    } catch {
      return null;
    }
  }

  function parsePageInfo(html, url) {
    const target = parsePostUrl(url);
    if (!target) return null;
    const decoded = String(html || '').replace(/&amp;/g, '&').replace(/\\u0026/g, '&');
    const titleMatch =
      decoded.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)/i) ||
      decoded.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:title["']/i);
    const descriptionMatch =
      decoded.match(/<meta[^>]+property=["']og:description["'][^>]+content=["']([^"']+)/i) ||
      decoded.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:description["']/i);
    const imageMatch = decoded.match(
      /<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)/i,
    );
    const title = titleMatch?.[1] || '';
    const description = descriptionMatch?.[1] || '';
    return {
      ...target,
      text: description ? description.slice(0, 280) : title,
      poster: imageMatch?.[1] || '',
      title,
      url,
      timestamp: Date.now(),
    };
  }

  function filenameFor(post, media, extension = 'mp4') {
    const handle = normalizeTitle(post.username || 'x') || 'x';
    const title = normalizeTitle(post.text || post.title || 'media') || 'media';
    return `${handle}-${post.postId}-${media.index + 1}-${title}.${extension}`;
  }

  function outputExtension(media) {
    return media?.type === 'gif' ? 'gif' : 'mp4';
  }

  function formatDuration(durationMs) {
    if (!durationMs) return '';
    const seconds = Math.round(Number(durationMs) / 1000);
    return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
  }

  function formatBytes(bytes) {
    const value = Number(bytes);
    if (!Number.isFinite(value) || value <= 0) return '';
    const units = ['B', 'KB', 'MB', 'GB'];
    const unit = Math.min(Math.floor(Math.log(value) / Math.log(1024)), units.length - 1);
    const amount = value / 1024 ** unit;
    return `${amount.toFixed(unit === 0 ? 0 : amount >= 10 ? 0 : 1)} ${units[unit]}`;
  }

  function isVideoUrl(url) {
    try {
      const parsed = new URL(url);
      return VIDEO_HOSTS.has(parsed.hostname) && /\.(mp4|m3u8)(?:$|\?)/i.test(parsed.pathname);
    } catch {
      return false;
    }
  }

  const api = {
    SYNCDICATION_ENDPOINT,
    bestVariant,
    fetchPageInfo,
    fetchPost,
    filenameFor,
    formatBytes,
    formatDuration,
    generateTweetToken,
    isVideoUrl,
    normalizePostData,
    normalizeTitle,
    outputExtension,
    parsePageInfo,
    parsePostUrl,
    resolutionFromUrl,
  };

  globalScope.XMediaShared = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
