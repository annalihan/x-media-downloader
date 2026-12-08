'use strict';

const { GIFEncoder, quantize, applyPalette } = globalThis.Gifenc;

const streams = new Map();

function addFrame(gif, pixels, data) {
  const width = Number(data.width);
  const height = Number(data.height);
  const format = width * height > 360_000 ? 'rgb444' : 'rgb565';
  const maxColors = width * height > 360_000 ? 96 : 128;
  const palette = quantize(pixels, maxColors, { format });
  const indexed = applyPalette(pixels, palette, format);
  gif.writeFrame(indexed, width, height, {
    palette,
    delay: Number(data.delay) || 100,
    repeat: 0,
  });
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.target !== 'offscreen') return false;
  if (message?.type === 'GIF_FRAME_UPLOAD' && message.action === 'start') {
    const data = message.payload;
    const stream = { data, gif: GIFEncoder() };
    streams.set(message.uploadId, stream);
    sendResponse({ ok: true });
    return false;
  }
  if (message?.type === 'GIF_FRAME_UPLOAD' && message.action === 'frame') {
    const stream = streams.get(message.uploadId);
    if (!stream) return false;
    try {
      const source = Array.isArray(message.pixels) ? message.pixels : Object.values(message.pixels);
      const pixels = new Uint8ClampedArray(source);
      addFrame(stream.gif, pixels, stream.data);
      sendResponse({ ok: true });
    } catch (error) {
      sendResponse({ ok: false, error: error.message });
    }
    return false;
  }
  if (message?.type === 'GIF_FRAME_UPLOAD' && message.action === 'finish') {
    const stream = streams.get(message.uploadId);
    if (!stream) return false;
    try {
      stream.gif.finish();
      const bytes = stream.gif.bytes();
      const blob = new Blob([bytes], { type: 'image/gif' });
      const objectUrl = URL.createObjectURL(blob);
      streams.delete(message.uploadId);
      sendResponse({ ok: true, objectUrl, size: bytes.length });
    } catch (error) {
      sendResponse({ ok: false, error: error.message });
    }
    return false;
  }
  if (message?.type !== 'ENCODE_GIF_IN_OFFSCREEN') return false;
  sendResponse({ ok: false, error: 'Legacy body-message encoding is disabled' });
  return false;
});
