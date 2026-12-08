'use strict';

(() => {
  const shared = globalThis.XMediaShared;
  if (!shared) return;

  const registry = new Map();
  let scanTimer = 0;
  let toastTimer = 0;
  let showPageButton = true;

  function postIdFromArticle(article) {
    const ownLinks = [...article.querySelectorAll('a[href*="/status/"]')]
      .map((link) => new URL(link.href, location.href))
      .filter((url) => url.hostname.endsWith('x.com') || url.hostname.endsWith('twitter.com'));
    const timeLink = ownLinks.find((url) => {
      const parent = url.closest('a');
      return parent?.querySelector('time') || /\d{1,2}:\d{2}/.test(parent?.textContent || '');
    });
    if (timeLink) return timeLink.pathname.match(/\/status\/(\d+)/)?.[1] || '';
    const links = ownLinks.map((url) => url.pathname.match(/\/status\/(\d+)/)?.[1]).filter(Boolean);
    if (links.length) return links[0];
    const hashMatch = location.pathname.match(/\/status\/(\d+)/);
    return hashMatch?.[1] || '';
  }

  function posterFor(article) {
    const poster = article.querySelector('video[poster]')?.poster || '';
    if (poster) return poster.replace('&amp;', '&');
    const image = [...article.querySelectorAll('img')].find((img) => /pbs\.twimg\.com/.test(img.src));
    return image?.src || '';
  }

  function usernameFromArticle(article) {
    const link = article.querySelector('a[href^="/"][href*="/status/"]');
    const match = link?.getAttribute('href')?.match(/^\/([^/]+)\/status\//);
    return match?.[1] || '';
  }

  function remember(article, postId, host) {
    if (!postId || !host) return;
    const key = `${postId}:${host.mediaIndex || 0}`;
    const existing = registry.get(key);
    if (existing) {
      existing.article = article;
      existing.host = host.container;
      return;
    }
    registry.set(key, {
      key,
      article,
      host: host.container,
      postId,
      mediaIndex: host.mediaIndex || 0,
    });
  }

  function createButton(postId, mediaIndex) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'xmd-post-download';
    button.setAttribute('aria-label', 'Download this X video or GIF');
    button.title = '下载最高画质';
    button.innerHTML = '<span class="xmd-post-download__icon" aria-hidden="true"></span><span>下载</span>';
    button.hidden = !showPageButton;
    button.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      triggerDownload(button, postId, mediaIndex);
    });
    return button;
  }

  function attachButton(entry) {
    if (!entry.host?.isConnected) return;
    let button = entry.host.querySelector(':scope > .xmd-post-download');
    if (!button) {
      button = createButton(entry.postId, entry.mediaIndex);
      if (getComputedStyle(entry.host).position === 'static') {
        entry.host.classList.add('xmd-media-host');
      }
      entry.host.append(button);
    }
  }

  function isInsideNestedArticle(article, node) {
    const parent = node.parentElement?.closest('article');
    return parent && parent !== article;
  }

  function scan() {
    scanTimer = 0;
    for (const article of document.querySelectorAll('article')) {
      if (isInsideNestedArticle(document, article) && article.parentElement?.closest('article')) {
        continue;
      }
      const hosts = [...article.querySelectorAll('video')]
        .filter((video) => !isInsideNestedArticle(article, video))
        .map((video, index) => {
          const container =
            video.closest('[data-testid="videoComponent"]') ||
            video.closest('[class*="overflow-hidden"]') ||
            video.parentElement;
          return { video, container, mediaIndex: index };
        })
        .filter((item) => item.container);
      if (!hosts.length) continue;
      const postId = postIdFromArticle(article);
      if (!postId) continue;
      for (const host of hosts) {
        remember(article, postId, host);
        const key = `${postId}:${host.mediaIndex}`;
        attachButton(registry.get(key));
      }
    }

    for (const [key, entry] of registry) {
      if (!entry.host?.isConnected) {
        registry.delete(key);
        continue;
      }
      attachButton(entry);
    }
  }

  function scheduleScan() {
    if (scanTimer) return;
    scanTimer = setTimeout(scan, 120);
  }

  function showToast(message, tone = 'neutral') {
    let toast = document.querySelector('.xmd-toast');
    if (!toast) {
      toast = document.createElement('div');
      toast.className = 'xmd-toast';
      document.documentElement.append(toast);
    }
    toast.textContent = message;
    toast.dataset.tone = tone;
    toast.classList.add('xmd-toast--visible');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toast.classList.remove('xmd-toast--visible'), 4200);
  }

  async function triggerDownload(button, postId, mediaIndex) {
    if (button.dataset.busy === 'true') return;
    button.dataset.busy = 'true';
    button.classList.add('xmd-post-download--busy');
    const label = button.querySelector('span:last-child');
    const previous = label?.textContent;
    if (label) label.textContent = '解析中';

    try {
      const resolved = await chrome.runtime.sendMessage({
        type: 'RESOLVE_POST',
        url: `https://x.com/${entryUsername(postId)}/status/${postId}`,
      });
      if (!resolved?.ok) throw new Error(resolved?.error || '无法解析帖子');
      const post = resolved.post;
      const media = post.media[mediaIndex] || post.media[0];
      if (!media?.best?.url) throw new Error('没有找到可下载的 MP4 地址');
      const extension = shared.outputExtension(media);
      const filename = shared.filenameFor(post, media, extension);
      if (label) label.textContent = '下载中';
      let response;
      if (media.type === 'gif') {
        if (label) label.textContent = '转 GIF 中';
        showToast('正在逐帧转换为 GIF，请稍候…');
        response = await XGifConverter.sendChunkedGif({
          url: media.best.url,
          filename,
        });
      } else {
        response = await chrome.runtime.sendMessage({
          type: 'DOWNLOAD_MEDIA',
          payload: { url: media.best.url, filename },
        });
      }
      if (!response?.ok) throw new Error(response?.error || '下载任务创建失败');
    } catch (error) {
      showToast(`下载失败：${error.message}`, 'error');
    } finally {
      button.dataset.busy = 'false';
      button.classList.remove('xmd-post-download--busy');
      if (label) label.textContent = previous || '下载';
    }
  }

  function entryUsername(postId) {
    for (const entry of registry.values()) {
      if (entry.postId !== postId) continue;
      const username = usernameFromArticle(entry.article);
      if (username) return username;
    }
    return 'i';
  }

  function pagePostInfo() {
    const mainArticle = document.querySelector('article');
    const target = shared.parsePostUrl(location.href);
    if (!target) return null;
    const text =
      mainArticle
        ?.querySelector('[data-testid="tweetText"]')
        ?.textContent?.trim() ||
      mainArticle?.querySelector('[class*="letterforms"]')?.textContent?.trim() ||
      '';
    const videos = [...document.querySelectorAll('article video')]
      .filter((video) => !video.closest('article')?.parentElement?.closest('article'))
      .map((video) => video.currentSrc || video.src)
      .filter(Boolean);
    return {
      ...target,
      text,
      videos,
      poster: posterFor(mainArticle || document.querySelector('article') || document) || '',
    };
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type === 'XMD_SCAN_PAGE') {
      scan();
      sendResponse({ ok: true, count: registry.size });
      return false;
    }
    if (message?.type === 'XMD_PAGE_INFO') {
      sendResponse({ ok: true, page: pagePostInfo() });
      return false;
    }
    if (message?.type === 'XMD_DOWNLOAD_PAGE_MEDIA') {
      triggerDownloadByRequest(message.postId, message.mediaIndex || 0)
        .then(() => sendResponse({ ok: true }))
        .catch((error) => sendResponse({ ok: false, error: error.message }));
      return true;
    }
    if (message?.type === 'DOWNLOAD_FINISHED') {
      showToast('已开始保存视频', 'success');
      return false;
    }
    if (message?.type === 'DOWNLOAD_FAILED') {
      showToast(`下载失败：${message.error}`, 'error');
      return false;
    }
    return false;
  });

  async function triggerDownloadByRequest(postId, mediaIndex) {
    const entry = registry.get(`${postId}:${mediaIndex}`);
    if (!entry) throw new Error('The download button is not ready yet');
    const button = entry.host?.querySelector(':scope > .xmd-post-download');
    if (!button) throw new Error('The download button is not ready yet');
    await triggerDownload(button, postId, mediaIndex);
  }

  const observer = new MutationObserver(scheduleScan);
  observer.observe(document.documentElement, { childList: true, subtree: true });
  window.addEventListener('popstate', scheduleScan);
  chrome.storage.sync.get({ showPageButton: true }, (stored) => {
    showPageButton = Boolean(stored.showPageButton);
    for (const button of document.querySelectorAll('.xmd-post-download')) {
      button.hidden = !showPageButton;
    }
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'sync' || !changes.showPageButton) return;
    showPageButton = Boolean(changes.showPageButton.newValue);
    for (const button of document.querySelectorAll('.xmd-post-download')) {
      button.hidden = !showPageButton;
    }
  });
  scan();
  const pageInfo = pagePostInfo();
  if (pageInfo) {
    chrome.storage.session
      .set({ pageInfo: { ...pageInfo, timestamp: Date.now() } })
      .catch(() => {});
  }
})();
