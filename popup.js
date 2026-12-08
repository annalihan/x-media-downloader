'use strict';

(() => {
  const shared = globalThis.XMediaShared;
  if (!shared) return;

  const elements = {
    bestQuality: document.querySelector('#bestQuality'),
    downloadAll: document.querySelector('#downloadAll'),
    displayName: document.querySelector('#displayName'),
    durationBadge: document.querySelector('#durationBadge'),
    emptyState: document.querySelector('#emptyState'),
    errorMessage: document.querySelector('#errorMessage'),
    errorState: document.querySelector('#errorState'),
    loadingState: document.querySelector('#loadingState'),
    maxQuality: document.querySelector('#maxQuality'),
    mediaBadge: document.querySelector('#mediaBadge'),
    mediaList: document.querySelector('#mediaList'),
    openX: document.querySelector('#openX'),
    postCard: document.querySelector('#postCard'),
    postText: document.querySelector('#postText'),
    postUrl: document.querySelector('#postUrl'),
    poster: document.querySelector('#poster'),
    qualityBadge: document.querySelector('#qualityBadge'),
    resetSettings: document.querySelector('#resetSettings'),
    resultSection: document.querySelector('#resultSection'),
    settingsPanel: document.querySelector('#settingsPanel'),
    settingsToggle: document.querySelector('#settingsToggle'),
    showPageButton: document.querySelector('#showPageButton'),
    sourceStatus: document.querySelector('#sourceStatus'),
    sourceSubmit: document.querySelector('#sourceSubmit'),
    scanCount: document.querySelector('#scanCount'),
    scanPage: document.querySelector('#scanPage'),
    sourceTitle: document.querySelector('#sourceTitle'),
    useCurrent: document.querySelector('#useCurrent'),
    username: document.querySelector('#username'),
  };

  const DEFAULT_SETTINGS = { bestQuality: true, maxQuality: 720, showPageButton: true };
  let settings = { ...DEFAULT_SETTINGS };
  let currentPost = null;
  let currentPage = null;
  let requestSerial = 0;

  function setState(state, error = '') {
    elements.loadingState.hidden = state !== 'loading';
    elements.postCard.hidden = state !== 'ready';
    elements.emptyState.hidden = state !== 'empty';
    elements.errorState.hidden = state !== 'error';
    elements.errorMessage.textContent = error;
    elements.resultSection.setAttribute('aria-busy', String(state === 'loading'));
    elements.downloadAll.disabled = state === 'loading' || !currentPost;
    elements.sourceSubmit.disabled = state === 'loading';
    if (state === 'ready') elements.sourceStatus.dataset.status = 'ready';
    else if (state === 'error') elements.sourceStatus.dataset.status = 'error';
    else elements.sourceStatus.dataset.status = 'pending';
  }

  function setStatus(message, tone = '') {
    const target = document.querySelector('#downloadStatus');
    target.textContent = message;
    target.style.color = tone === 'error' ? 'var(--red)' : tone === 'success' ? 'var(--green)' : '';
  }

  function chooseVariant(_post, media) {
    if (settings.bestQuality) return shared.bestVariant(media);
    return shared.bestVariant(media, Number(settings.maxQuality) || 720);
  }

  function resolutionLabel(variant) {
    if (!variant) return 'MP4';
    if (variant.width && variant.height) return `${Math.min(variant.width, variant.height)}p`;
    return 'MP4';
  }

  function filenameFor(post, media, variant) {
    const filename = shared.filenameFor(post, media);
    if (!variant?.width) return filename;
    return filename.replace(/(\.mp4)$/i, `-${resolutionLabel(variant)}$1`);
  }

  function renderPost(post) {
    currentPost = post;
    const firstMedia = post.media[0];
    const firstVariant = chooseVariant(post, firstMedia) || firstMedia?.best;
    elements.sourceTitle.textContent = `@${post.username || 'X'} 的帖子`;
    elements.postUrl.value = post.canonicalUrl;
    elements.displayName.textContent = post.displayName || post.username || 'X';
    elements.username.textContent = post.username ? `@${post.username}` : `#${post.postId}`;
    elements.postText.textContent = post.text || '视频帖子';
    elements.postText.title = post.canonicalUrl;
    elements.mediaBadge.textContent = firstMedia?.type === 'gif' ? 'GIF' : 'VIDEO';
    elements.durationBadge.textContent = shared.formatDuration(firstMedia?.durationMs);
    elements.qualityBadge.textContent = `${resolutionLabel(firstVariant)} · ${post.media.length} 个媒体`;
    elements.poster.src = firstMedia?.poster || '';
    elements.poster.hidden = !firstMedia?.poster;
    const avatarInitial = (post.displayName || post.username || 'X').trim().charAt(0).toUpperCase();
    const avatar = document.querySelector('#avatar');
    avatar.dataset.initial = avatarInitial;
    avatar.style.backgroundImage = '';
    renderMediaRows(post);
    setState('ready');
    setStatus('已解析 · 最高画质自动选择', 'success');
  }

  function renderMediaRows(post) {
    elements.mediaList.replaceChildren();
    post.media.forEach((media) => {
      const row = document.createElement('div');
      row.className = 'media-row';

      const info = document.createElement('div');
      info.className = 'media-row__info';
      const title = document.createElement('strong');
      title.textContent = media.type === 'gif' ? `GIF ${media.index + 1} · 自动转 GIF` : `视频 ${media.index + 1}`;
      const detail = document.createElement('span');
      const selected = chooseVariant(post, media) || media.best;
      detail.textContent = [
        selected?.width && selected?.height ? `${selected.width}×${selected.height}` : '',
        shared.formatDuration(media.durationMs),
        selected?.bitrate ? `${Math.round(selected.bitrate / 1000)} kbps` : '',
      ]
        .filter(Boolean)
        .join(' · ');
      info.append(title, detail);

      const select = document.createElement('select');
      select.className = 'quality-select';
      select.setAttribute('aria-label', `选择媒体 ${media.index + 1} 的画质`);
      const mp4Variants = media.variants
        .filter((variant) => variant.isMp4)
        .sort((left, right) => right.pixels - left.pixels || right.bitrate - left.bitrate);
      const uniqueVariants = mp4Variants.filter((variant, index, variants) => {
        const label = resolutionLabel(variant);
        return variants.findIndex((item) => resolutionLabel(item) === label) === index;
      });
      for (const variant of uniqueVariants) {
        const option = document.createElement('option');
        option.value = variant.url;
        option.textContent = resolutionLabel(variant);
        option.selected = variant.url === selected?.url;
        select.append(option);
      }

      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'download-one';
      button.setAttribute('aria-label', `下载媒体 ${media.index + 1}`);
      button.title = '下载这个媒体';
      button.innerHTML = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 2v8m-3-3 3 3 3-3M3 13.5h10"/></svg>';
      button.addEventListener('click', async () => {
        const variant = media.variants.find((item) => item.url === select.value) || selected;
        await downloadOne(post, media, variant, button);
      });

      row.append(info, select, button);
      elements.mediaList.append(row);
    });
  }

  async function downloadOne(post, media, variant, button) {
    if (!variant?.url || button.dataset.busy === 'true') return;
    button.dataset.busy = 'true';
    setStatus('正在创建下载任务…');
    try {
      const response = media.type === 'gif'
        ? await downloadAsGif(post, media, variant)
        : await chrome.runtime.sendMessage({
            type: 'DOWNLOAD_MEDIA',
            payload: { url: variant.url, filename: filenameFor(post, media, variant) },
          });
      if (!response?.ok) throw new Error(response?.error || '下载任务创建失败');
      setStatus(`已开始下载 ${resolutionLabel(variant)}`, 'success');
    } catch (error) {
      setStatus(error.message, 'error');
    } finally {
      button.dataset.busy = 'false';
    }
  }

  async function downloadAsGif(post, media, variant) {
    setStatus('正在逐帧转换为 GIF…');
    const result = await XGifConverter.sendChunkedGif({
      url: variant.url,
      filename: filenameFor(post, media, variant).replace(/\.mp4$/i, '.gif'),
    });
    return result;
  }

  function requestActiveTab() {
    return new Promise((resolve, reject) => {
      chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
        if (chrome.runtime.lastError) {
          reject(new Error(chrome.runtime.lastError.message));
          return;
        }
        resolve(tabs[0] || null);
      });
    });
  }

  function sendTabMessage(tabId, message) {
    return new Promise((resolve) => {
      chrome.tabs.sendMessage(tabId, message, (response) => {
        if (chrome.runtime.lastError) resolve(null);
        else resolve(response || null);
      });
    });
  }

  async function scanCurrentPage() {
    const tab = await requestActiveTab();
    if (!tab?.id || tab.url?.startsWith('chrome-extension://')) return;
    const response = await sendTabMessage(tab.id, { type: 'XMD_SCAN_PAGE' });
    elements.scanCount.textContent = response?.count ? `${response.count} 个媒体` : '未发现媒体';
  }

  async function inspectActivePage({ resolve = true } = {}) {
    const serial = ++requestSerial;
    currentPage = null;
    currentPost = null;
    setState('loading');
    elements.sourceTitle.textContent = '正在读取帖子…';
    try {
      const tab = await requestActiveTab();
      if (!tab?.id) throw new Error('没有可读取的活动标签页');
      if (tab.url?.startsWith('chrome-extension://')) {
        throw new Error('请先在 X 帖子标签页打开扩展弹窗');
      }
      const pageInfo = await sendTabMessage(tab.id, { type: 'XMD_PAGE_INFO' });
      currentPage = pageInfo?.page || null;
      const target = shared.parsePostUrl(tab.url || '', currentPage?.canonicalUrl || '');
      if (!target) {
        if (serial !== requestSerial) return;
        elements.sourceTitle.textContent = '等待 X 帖子';
        elements.postUrl.value = '';
        setState('empty');
        setStatus('打开 X 帖子或粘贴链接后下载');
        return;
      }
      elements.postUrl.value = target.canonicalUrl;
      if (!currentPage) {
        const stored = await chrome.storage.session
          .get('pageInfo')
          .then((data) => data.pageInfo || null);
        currentPage = await shared.fetchPageInfo(tab.url || '', stored, tab.id);
        if (currentPage) await chrome.storage.session.set({ pageInfo: currentPage });
      }
      if (currentPage?.url && currentPage.url !== tab.url) currentPage = null;
      currentPage = { ...target, ...(currentPage || {}), tabId: tab.id };
      if (!resolve) {
        if (serial === requestSerial) setState('empty');
        return;
      }
      elements.sourceTitle.textContent = '正在解析最高画质…';
      const response = await chrome.runtime.sendMessage({
        type: 'RESOLVE_POST',
        url: target.canonicalUrl,
      });
      if (serial !== requestSerial) return;
      if (!response?.ok) throw new Error(response?.error || '无法读取帖子媒体');
      renderPost(response.post);
    } catch (error) {
      if (serial !== requestSerial) return;
      elements.sourceTitle.textContent = '解析失败';
      setState('error', error.message);
      setStatus(error.message, 'error');
    }
  }

  async function resolveUrl(input = '') {
    const serial = ++requestSerial;
    const target = shared.parsePostUrl(input, currentPage?.canonicalUrl || '');
    if (!target) {
      setStatus('这不是有效的 X 帖子链接', 'error');
      setState('error', '请粘贴类似 https://x.com/用户名/status/123456 的链接。');
      return;
    }
    currentPost = null;
    elements.postUrl.value = target.canonicalUrl;
    elements.sourceTitle.textContent = '正在解析最高画质…';
    setState('loading');
    try {
      const response = await chrome.runtime.sendMessage({
        type: 'RESOLVE_POST',
        url: target.canonicalUrl,
      });
      if (serial !== requestSerial) return;
      if (!response?.ok) throw new Error(response?.error || '无法读取帖子媒体');
      currentPage = { ...target, ...(currentPage || {}) };
      renderPost(response.post);
    } catch (error) {
      if (serial !== requestSerial) return;
      elements.sourceTitle.textContent = '解析失败';
      setState('error', error.message);
      setStatus(error.message, 'error');
    }
  }

  async function downloadAll() {
    if (!currentPost || elements.downloadAll.disabled) return;
    elements.downloadAll.disabled = true;
    const original = elements.downloadAll.innerHTML;
    elements.downloadAll.textContent = '创建中';
    try {
      let sent = 0;
      for (const media of currentPost.media) {
        const variant = chooseVariant(currentPost, media) || media.best;
        if (!variant) continue;
        const response = media.type === 'gif'
          ? await downloadAsGif(currentPost, media, variant)
          : await chrome.runtime.sendMessage({
              type: 'DOWNLOAD_MEDIA',
              payload: { url: variant.url, filename: filenameFor(currentPost, media, variant) },
            });
        if (!response?.ok) throw new Error(response?.error || '下载任务创建失败');
        sent += 1;
      }
      setStatus(`已创建 ${sent} 个下载任务`, 'success');
    } catch (error) {
      setStatus(error.message, 'error');
    } finally {
      elements.downloadAll.innerHTML = original;
      elements.downloadAll.disabled = false;
    }
  }

  async function loadSettings() {
    const stored = await chrome.storage.sync.get(DEFAULT_SETTINGS);
    settings = { ...DEFAULT_SETTINGS, ...stored };
    const params = new URLSearchParams(location.search);
    const requestedUrl = params.get('url');
    if (requestedUrl) elements.postUrl.value = requestedUrl;
    elements.bestQuality.checked = settings.bestQuality;
    elements.maxQuality.value = String(settings.maxQuality);
    elements.maxQuality.disabled = settings.bestQuality;
    elements.showPageButton.checked = settings.showPageButton;
  }

  async function saveSettings() {
    settings = {
      bestQuality: elements.bestQuality.checked,
      maxQuality: Number(elements.maxQuality.value) || 720,
      showPageButton: elements.showPageButton.checked,
    };
    elements.maxQuality.disabled = settings.bestQuality;
    await chrome.storage.sync.set(settings);
    if (currentPost) renderPost(currentPost);
  }

  elements.settingsToggle.addEventListener('click', () => {
    const expanded = elements.settingsToggle.getAttribute('aria-expanded') === 'true';
    elements.settingsToggle.setAttribute('aria-expanded', String(!expanded));
    elements.settingsPanel.hidden = expanded;
  });

  elements.useCurrent.addEventListener('click', () => inspectActivePage({ resolve: true }));
  elements.downloadAll.addEventListener('click', downloadAll);
  elements.scanPage.addEventListener('click', scanCurrentPage);
  document.querySelector('#sourceForm').addEventListener('submit', (event) => {
    event.preventDefault();
    resolveUrl(elements.postUrl.value);
  });
  elements.postUrl.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      resolveUrl(elements.postUrl.value);
    }
  });
  elements.bestQuality.addEventListener('change', saveSettings);
  elements.maxQuality.addEventListener('change', saveSettings);
  elements.showPageButton.addEventListener('change', saveSettings);
  elements.resetSettings.addEventListener('click', async () => {
    settings = { ...DEFAULT_SETTINGS };
    await chrome.storage.sync.set(settings);
    elements.bestQuality.checked = true;
    elements.maxQuality.value = '720';
    elements.maxQuality.disabled = true;
    elements.showPageButton.checked = true;
    if (currentPost) renderPost(currentPost);
  });
  elements.openX.addEventListener('click', () => chrome.tabs.create({ url: 'https://x.com/home' }));
  elements.postText.addEventListener('click', () => {
    if (currentPost?.canonicalUrl) chrome.tabs.create({ url: currentPost.canonicalUrl });
  });

  (async () => {
    await loadSettings();
    if (elements.postUrl.value) await resolveUrl(elements.postUrl.value);
    else await inspectActivePage({ resolve: true });
  })();
})();
