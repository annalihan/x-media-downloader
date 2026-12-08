'use strict';

(function attachGifConverter(globalScope) {
  const MAX_GIF_DURATION_MS = 30_000;
  const MAX_GIF_WIDTH = 540;
  const MAX_GIF_FRAMES = 180;

  function waitForEvent(target, name, errorMessage, timeoutMs = 20_000) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        cleanup();
        reject(new Error(errorMessage));
      }, timeoutMs);
      const onEvent = () => {
        cleanup();
        resolve();
      };
      const onError = () => {
        cleanup();
        reject(new Error(errorMessage));
      };
      const cleanup = () => {
        clearTimeout(timer);
        target.removeEventListener(name, onEvent);
        target.removeEventListener('error', onError);
      };
      target.addEventListener(name, onEvent, { once: true });
      target.addEventListener('error', onError, { once: true });
    });
  }

  function delay(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  async function seekVideo(video, seconds) {
    if (Math.abs(video.currentTime - seconds) < 0.001) return;
    const event = waitForEvent(video, 'seeked', 'Timed out while reading a GIF frame');
    video.currentTime = seconds;
    await event;
  }

  async function convertMp4ToGif({ url, width = MAX_GIF_WIDTH, fps = 10, onFrame }) {
    const video = document.createElement('video');
    video.crossOrigin = 'anonymous';
    video.muted = true;
    video.playsInline = true;
    video.preload = 'auto';
    video.src = url;
    video.load();
    await waitForEvent(video, 'loadedmetadata', 'Chrome could not decode this X media');

    const sourceWidth = video.videoWidth;
    const sourceHeight = video.videoHeight;
    if (!sourceWidth || !sourceHeight || !Number.isFinite(video.duration)) {
      throw new Error('The media has no readable video dimensions');
    }

    const durationMs = Math.min(video.duration * 1000, MAX_GIF_DURATION_MS);
    const targetWidth = Math.max(2, Math.min(Number(width) || MAX_GIF_WIDTH, sourceWidth));
    const targetHeight = Math.max(
      2,
      Math.round(((targetWidth / sourceWidth) * sourceHeight) / 2) * 2,
    );
    const frameDelay = Math.max(
      80,
      Math.ceil(durationMs / MAX_GIF_FRAMES),
      Math.round(1000 / Math.max(2, Math.min(12, fps))),
    );
    const frameCount = Math.min(MAX_GIF_FRAMES, Math.floor(durationMs / frameDelay));
    if (frameCount < 2) throw new Error('The media is too short to convert into a GIF');

    const canvas = document.createElement('canvas');
    canvas.width = Math.round(targetWidth / 2) * 2;
    canvas.height = targetHeight;
    const context = canvas.getContext('2d', { alpha: false, willReadFrequently: true });
    context.fillStyle = '#000';
    context.fillRect(0, 0, canvas.width, canvas.height);

    const frames = [];
    const metadata = {
      width: canvas.width,
      height: canvas.height,
      delay: frameDelay,
      frameCount,
      sourceWidth,
      sourceHeight,
      durationMs,
    };
    const yieldAfterFrame = () => delay(0);
    for (let index = 0; index < frameCount; index += 1) {
      const currentMs = index * frameDelay;
      await seekVideo(video, Math.min(video.duration, currentMs / 1000));
      context.drawImage(video, 0, 0, canvas.width, canvas.height);
      const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
      if (onFrame) {
        await onFrame(pixels, index, metadata);
      } else {
        frames.push(Array.from(pixels));
      }
      if (index % 4 === 3) await yieldAfterFrame();
    }

    const result = { ...metadata };
    if (!onFrame) result.frames = frames;
    return result;
  }

  async function sendChunkedGif({ url, filename, width, fps = 10 }) {
    const uploadId = crypto.randomUUID();
    let frameCount = 0;
    let metadata = null;
    metadata = await new Promise((resolve, reject) => {
      const probe = document.createElement('video');
      probe.crossOrigin = 'anonymous';
      probe.muted = true;
      probe.preload = 'metadata';
      probe.src = url;
      probe.addEventListener('loadedmetadata', () => {
        const durationMs = Math.min(probe.duration * 1000, MAX_GIF_DURATION_MS);
        const targetWidth = Math.max(2, Math.min(width || MAX_GIF_WIDTH, probe.videoWidth));
        const targetHeight = Math.max(
          2,
          Math.round(((targetWidth / probe.videoWidth) * probe.videoHeight) / 2) * 2,
        );
        const frameDelay = Math.max(
          80,
          Math.ceil(durationMs / MAX_GIF_FRAMES),
          Math.round(1000 / Math.max(2, Math.min(12, fps))),
        );
        if (probe.duration * 1000 > MAX_GIF_DURATION_MS + 1000) {
          reject(new Error('X GIF duration exceeds the 30-second conversion limit'));
          return;
        }
        resolve({
          width: Math.round(targetWidth / 2) * 2,
          height: targetHeight,
          delay: frameDelay,
          frameCount: Math.min(MAX_GIF_FRAMES, Math.floor(durationMs / frameDelay)),
        });
      }, { once: true });
      probe.addEventListener('error', () => reject(new Error('Chrome could not decode this X media')), { once: true });
      probe.load();
    });

    const started = await chrome.runtime.sendMessage({
      type: 'GIF_FRAME_UPLOAD',
      action: 'start',
      uploadId,
      filename,
      metadata,
    });
    if (!started?.ok) throw new Error(started?.error || 'Could not start the GIF encoder');

    const converted = await convertMp4ToGif({
      url,
      width: metadata.width,
      fps,
      onFrame: async (pixels, frameIndex, frameMetadata) => {
        metadata = frameMetadata;
        const result = await chrome.runtime.sendMessage({
          type: 'GIF_FRAME_UPLOAD',
          action: 'frame',
          uploadId,
          frameIndex,
          pixels,
        });
        if (!result?.ok) throw new Error(result?.error || 'GIF frame encoding failed');
        frameCount += 1;
      },
    });
    metadata = metadata || converted;
    const result = await chrome.runtime.sendMessage({
      type: 'GIF_FRAME_UPLOAD',
      action: 'finish',
      uploadId,
    });
    if (!result?.ok) throw new Error(result?.error || 'Could not finish the GIF');
    return { ...result, metadata, frameCount };
  }

  globalScope.XGifConverter = { convertMp4ToGif, sendChunkedGif };
})(globalThis);
