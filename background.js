'use strict';

importScripts('shared.js', 'gifenc-browser.js');

const activeDownloads = new Map();
const gifUploads = new Map();
let offscreenJob = Promise.resolve();

function safeFilename(value) {
  return String(value || '')
    .replace(/[\\/:*?"<>|]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function uniqueFilename(filename) {
  const part = filename.split('.').pop();
  const stem = filename.slice(0, -(part.length + 1));
  const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 12);
  return `${stem}-${stamp}.${part}`;
}

async function inlineFetch(dataUrl) {
  const response = await fetch(dataUrl);
  if (!response.ok) throw new Error(`Could not read the page media (${response.status})`);
  const blob = await response.blob();
  if (!blob.size) throw new Error('The page media was empty');
  return blob;
}

async function directFetch(url) {
  const response = await fetch(url, {
    credentials: 'omit',
    cache: 'default',
    headers: { Accept: 'video/mp4,video/*;q=0.9,*/*;q=0.5' },
  });
  if (!response.ok) throw new Error(`Media download failed (${response.status})`);
  const blob = await response.blob();
  if (!blob.size) throw new Error('Media download was empty');
  return blob;
}

async function beginDownloadBlob(blob, filename) {
  const objectUrl = URL.createObjectURL(blob);
  try {
    await chrome.downloads.download({
      url: objectUrl,
      filename,
      saveAs: false,
      conflictAction: 'uniquify',
    });
  } finally {
    setTimeout(() => URL.revokeObjectURL(objectUrl), 60_000);
  }
}

async function downloadMedia(payload) {
  const { url, dataUrl, filename } = payload || {};
  if (!url || !filename) throw new Error('Missing media URL or filename');
  const normalizedName = uniqueFilename(safeFilename(filename));

  try {
    const blob = dataUrl ? await inlineFetch(dataUrl) : await directFetch(url);
    await beginDownloadBlob(blob, normalizedName);
    return { ok: true, method: dataUrl ? 'page' : 'direct' };
  } catch (primaryError) {
    try {
      await chrome.downloads.download({
        url,
        filename: normalizedName,
        saveAs: false,
        conflictAction: 'uniquify',
      });
      return { ok: true, method: 'browser', fallback: primaryError.message };
    } catch (fallbackError) {
      throw new Error(`${primaryError.message}. ${fallbackError.message}`);
    }
  }
}

async function hasOffscreenDocument() {
  if (!chrome.runtime.getContexts) return false;
  const contexts = await chrome.runtime.getContexts({
    contextTypes: ['OFFSCREEN_DOCUMENT'],
    documentUrls: [chrome.runtime.getURL('offscreen.html')],
  });
  return contexts.length > 0;
}

async function ensureOffscreenDocument() {
  if (await hasOffscreenDocument()) return;
  await chrome.offscreen.createDocument({
    url: 'offscreen.html',
    reasons: ['BLOBS'],
    justification: 'Convert X media to animated GIF files locally',
  });
}

async function encodeGifInOffscreen(payload) {
  await ensureOffscreenDocument();
  const result = await chrome.runtime.sendMessage({
    type: 'ENCODE_GIF_IN_OFFSCREEN',
    payload,
  });
  if (!result?.ok) throw new Error(result?.error || 'GIF encoding failed');
  return result;
}

async function handleGifUpload(message) {
  const { action, uploadId } = message;
  if (action === 'start') {
    if (!uploadId) throw new Error('Missing GIF upload id');
    const upload = { filename: message.filename, nextFrame: 0, downloadId: null };
    gifUploads.set(uploadId, upload);
    await ensureOffscreenDocument();
    const result = await chrome.runtime.sendMessage({
      type: 'GIF_FRAME_UPLOAD',
      target: 'offscreen',
      action: 'start',
      uploadId,
      payload: message.metadata,
    });
    if (!result?.ok) throw new Error(result?.error || 'Could not start the GIF encoder');
    return { ok: true };
  }
  const upload = gifUploads.get(uploadId);
  if (!upload) throw new Error('GIF upload session not found');
  if (action === 'frame') {
    const result = await chrome.runtime.sendMessage({
      type: 'GIF_FRAME_UPLOAD',
      target: 'offscreen',
      action: 'frame',
      uploadId,
      pixels: message.pixels,
    });
    if (!result?.ok) throw new Error(result?.error || 'GIF frame encoding failed');
    return { ok: true };
  }
  if (action === 'finish') {
    const result = await chrome.runtime.sendMessage({
      type: 'GIF_FRAME_UPLOAD',
      target: 'offscreen',
      action: 'finish',
      uploadId,
    });
    if (!result?.ok) throw new Error(result?.error || 'Could not finish the GIF');
    const downloadId = await chrome.downloads.download({
      url: result.objectUrl,
      filename: upload.filename,
      saveAs: false,
      conflictAction: 'uniquify',
    });
    upload.downloadId = downloadId;
    return { ok: true, downloadId, size: result.size };
  }
  throw new Error('Unknown GIF upload action');
}

async function downloadAnimatedGif(payload) {
  const filename = uniqueFilename(safeFilename(payload.filename)).replace(/\.mp4$/i, '.gif');
  const encoded = await encodeGifInOffscreen(payload.gif);
  const downloadId = await chrome.downloads.download({
    url: encoded.objectUrl,
    filename,
    saveAs: false,
    conflictAction: 'uniquify',
  });
  return { ok: true, method: 'gif', size: encoded.size, downloadId };
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.target === 'offscreen') return false;

  if (message?.type === 'DOWNLOAD_MEDIA') {
    const tabId = sender.tab?.id ?? message.tabId ?? -1;
    const job = downloadMedia(message.payload)
      .then((result) => {
        if (tabId >= 0) {
          chrome.tabs.sendMessage(tabId, { type: 'DOWNLOAD_FINISHED', ...result }).catch(() => {});
        }
        if (message.tabId && message.tabId !== tabId) {
          chrome.tabs.sendMessage(message.tabId, { type: 'DOWNLOAD_FINISHED', ...result }).catch(() => {});
        }
        return result;
      })
      .catch((error) => {
        if (tabId >= 0) {
          chrome.tabs.sendMessage(tabId, { type: 'DOWNLOAD_FAILED', error: error.message }).catch(() => {});
        }
        throw error;
      });
    activeDownloads.set(message.payload?.filename || crypto.randomUUID(), job);
    job.finally(() => activeDownloads.clear()).catch(() => {});
    sendResponse({ ok: true, queued: true });
    return false;
  }

  if (message?.type === 'DOWNLOAD_GIF') {
    const tabId = sender.tab?.id ?? message.tabId ?? -1;
    downloadAnimatedGif(message.payload)
      .then((result) => {
        if (tabId >= 0) {
          chrome.tabs.sendMessage(tabId, { type: 'DOWNLOAD_FINISHED', ...result }).catch(() => {});
        }
        if (message.tabId && message.tabId !== tabId) {
          chrome.tabs.sendMessage(message.tabId, { type: 'DOWNLOAD_FINISHED', ...result }).catch(() => {});
        }
        return result;
      })
      .catch((error) => {
        if (tabId >= 0) {
          chrome.tabs.sendMessage(tabId, { type: 'DOWNLOAD_FAILED', error: error.message }).catch(() => {});
        }
        throw error;
      });
    sendResponse({ ok: true, queued: true });
    return false;
  }

  if (message?.type === 'RESOLVE_POST') {
    const target = XMediaShared.parsePostUrl(message.url, message.fallbackUrl);
    if (!target) {
      sendResponse({ ok: false, error: 'Open or paste an X post URL first' });
      return false;
    }
    XMediaShared.fetchPost(target.postId, target.username)
      .then((post) => sendResponse({ ok: true, post }))
      .catch((error) => sendResponse({ ok: false, error: error.message }));
    return true;
  }

  if (message?.type === 'GIF_FRAME_UPLOAD') {
    handleGifUpload(message)
      .then((result) => sendResponse(result))
      .catch((error) => sendResponse({ ok: false, error: error.message }));
    return true;
  }

  return false;
});
