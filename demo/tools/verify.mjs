#!/usr/bin/env node
/**
 * verify.mjs - headless verification for the Aria of Sorrow castle map demo.
 *
 * Starts a static server for demo/ on port 8123, opens the page in the system
 * Chrome through the DevTools Protocol, waits for window.__DEMO_READY__,
 * saves a 1600x1000 screenshot, checks that the canvas actually contains
 * rendered content, and prints a machine-readable JSON report to stdout.
 *
 * Zero npm dependencies: Node >= 22 provides global fetch/WebSocket; Chrome is
 * driven directly over CDP. The server, the temporary Chrome profile and the
 * browser process are always cleaned up. Exit code is 1 on FAIL.
 *
 * Usage:
 *   node demo/tools/verify.mjs
 *   node demo/tools/verify.mjs --port 8123 --timeout 20000
 *   node demo/tools/verify.mjs --root /tmp/mock-demo --out /tmp/mock.png
 */

import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import zlib from 'node:zlib';
import { spawn } from 'node:child_process';

const WIDTH = 1600;
const HEIGHT = 1000;
const DEFAULT_PORT = 8123;
const DEFAULT_READY_TIMEOUT_MS = 20000;
const GLOBAL_TIMEOUT_MS = 120000;
const SETTLE_MS = 600;

const NON_BG_MIN_RATIO = 0.05;
const MAJOR_COLOR_MIN_COUNT = 6;
const MAJOR_COLOR_MIN_SHARE = 0.002;

const USAGE = `Usage: node demo/tools/verify.mjs [options]

Options:
  --port <n>        static server port (default: ${DEFAULT_PORT})
  --timeout <ms>    __DEMO_READY__ timeout (default: ${DEFAULT_READY_TIMEOUT_MS})
  --root <dir>      directory to serve (default: demo/)
  --out <file>      screenshot path (default: demo/screenshot.png)
  --chrome <path>   Chrome binary (default: system Google Chrome)
  --help            show this help

Output: a single JSON object on stdout; progress and diagnostics on stderr.
Exit code: 0 = PASS, 1 = FAIL.
`;

const SCRIPT_DIR = import.meta.dirname;
const DEMO_DIR = path.resolve(SCRIPT_DIR, '..');

let cdp = null;
let chromeProc = null;
let profileDir = null;
let server = null;
let cleanedUp = false;
let finished = false;
let chromeStderr = '';

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function round4(value) {
  return Math.round(value * 10000) / 10000;
}

function parseArgs(argv) {
  const opts = {
    port: DEFAULT_PORT,
    timeoutMs: DEFAULT_READY_TIMEOUT_MS,
    root: null,
    out: null,
    chrome: null,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const eq = arg.indexOf('=');
    const key = arg.startsWith('--') && eq !== -1 ? arg.slice(0, eq) : arg;
    const inlineValue = arg.startsWith('--') && eq !== -1 ? arg.slice(eq + 1) : undefined;
    const takeValue = () => {
      if (inlineValue !== undefined) return inlineValue;
      i += 1;
      if (i >= argv.length) throw new Error(`参数 ${key} 缺少值`);
      return argv[i];
    };
    switch (key) {
      case '--port':
        opts.port = Number(takeValue());
        break;
      case '--timeout':
      case '--timeout-ms':
        opts.timeoutMs = Number(takeValue());
        break;
      case '--root':
        opts.root = takeValue();
        break;
      case '--out':
        opts.out = takeValue();
        break;
      case '--chrome':
        opts.chrome = takeValue();
        break;
      case '--help':
      case '-h':
        opts.help = true;
        break;
      default:
        throw new Error(`未知参数: ${arg}`);
    }
  }
  if (!Number.isInteger(opts.port) || opts.port < 0 || opts.port > 65535) {
    throw new Error(`--port 无效: ${opts.port}`);
  }
  if (!Number.isFinite(opts.timeoutMs) || opts.timeoutMs <= 0) {
    throw new Error(`--timeout 无效: ${opts.timeoutMs}`);
  }
  return opts;
}

// ---------------------------------------------------------------------------
// Static server
// ---------------------------------------------------------------------------

const MIME_TYPES = new Map([
  ['.html', 'text/html; charset=utf-8'],
  ['.htm', 'text/html; charset=utf-8'],
  ['.js', 'text/javascript; charset=utf-8'],
  ['.mjs', 'text/javascript; charset=utf-8'],
  ['.json', 'application/json; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'],
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.gif', 'image/gif'],
  ['.svg', 'image/svg+xml'],
  ['.ico', 'image/x-icon'],
  ['.wasm', 'application/wasm'],
  ['.glb', 'model/gltf-binary'],
  ['.gltf', 'model/gltf+json'],
  ['.bin', 'application/octet-stream'],
  ['.txt', 'text/plain; charset=utf-8'],
  ['.md', 'text/markdown; charset=utf-8'],
]);

function contentTypeFor(filePath) {
  return MIME_TYPES.get(path.extname(filePath).toLowerCase()) || 'application/octet-stream';
}

function createStaticServer(rootDir) {
  return http.createServer(async (req, res) => {
    try {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405, { Allow: 'GET, HEAD' });
        res.end('Method Not Allowed');
        return;
      }
      let pathname;
      try {
        pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
      } catch {
        res.writeHead(400);
        res.end('Bad Request');
        return;
      }
      if (pathname === '/favicon.ico') {
        res.writeHead(204);
        res.end();
        return;
      }
      let relative = pathname.replace(/^\/+/, '');
      if (relative === '' || relative.endsWith('/')) {
        relative = path.join(relative, 'index.html');
      }
      const filePath = path.resolve(rootDir, relative);
      if (filePath !== rootDir && !filePath.startsWith(rootDir + path.sep)) {
        res.writeHead(403);
        res.end('Forbidden');
        return;
      }
      let stat;
      try {
        stat = await fsp.stat(filePath);
      } catch {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not Found');
        return;
      }
      if (stat.isDirectory()) {
        res.writeHead(301, { Location: `${pathname}/` });
        res.end();
        return;
      }
      res.writeHead(200, {
        'Content-Type': contentTypeFor(filePath),
        'Content-Length': stat.size,
        'Cache-Control': 'no-store',
      });
      if (req.method === 'HEAD') {
        res.end();
        return;
      }
      const stream = fs.createReadStream(filePath);
      stream.on('error', () => res.destroy());
      stream.pipe(res);
    } catch {
      if (!res.headersSent) res.writeHead(500);
      res.end('Internal Server Error');
    }
  });
}

function listen(serverInstance, port) {
  return new Promise((resolve, reject) => {
    const onError = (error) => {
      serverInstance.off('listening', onListening);
      reject(error);
    };
    const onListening = () => {
      serverInstance.off('error', onError);
      resolve();
    };
    serverInstance.once('error', onError);
    serverInstance.once('listening', onListening);
    serverInstance.listen(port, '127.0.0.1');
  });
}

// ---------------------------------------------------------------------------
// Chrome discovery / lifecycle
// ---------------------------------------------------------------------------

function findChromePath(explicitPath) {
  const candidates = [
    explicitPath,
    process.env.CHROME_PATH,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ].filter(Boolean);
  for (const candidate of candidates) {
    try {
      if (fs.statSync(candidate).isFile()) return candidate;
    } catch {
      // try next
    }
  }
  return null;
}

async function readDevToolsPort(dir, timeoutMs, getSpawnError = () => null) {
  const portFile = path.join(dir, 'DevToolsActivePort');
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const text = await fsp.readFile(portFile, 'utf8');
      const port = Number(text.split(/\r?\n/)[0]);
      if (Number.isInteger(port) && port > 0) return port;
    } catch {
      // not written yet
    }
    const spawnError = getSpawnError();
    if (spawnError) throw new Error(`无法启动 Chrome: ${spawnError.message}`);
    if (chromeProc && chromeProc.exitCode !== null) {
      throw new Error(`Chrome 提前退出(code ${chromeProc.exitCode})`);
    }
    await sleep(100);
  }
  throw new Error(`Chrome 未在 ${timeoutMs}ms 内写出 DevToolsActivePort`);
}

async function findPageWebSocket(port, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let lastError = '未找到 page target';
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/json/list`, {
        signal: AbortSignal.timeout(2000),
      });
      if (response.ok) {
        const targets = await response.json();
        const page = targets.find((target) => target.type === 'page' && target.webSocketDebuggerUrl);
        if (page) return page.webSocketDebuggerUrl;
      }
    } catch (error) {
      lastError = error.message;
    }
    await sleep(100);
  }
  throw new Error(`无法连接 Chrome DevTools: ${lastError}`);
}

function waitForExit(child, timeoutMs) {
  if (!child || child.exitCode !== null) return Promise.resolve(true);
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), timeoutMs);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve(true);
    });
  });
}

async function cleanup() {
  if (cleanedUp) return;
  cleanedUp = true;
  try {
    cdp?.close();
  } catch {
    // ignore
  }
  cdp = null;

  if (chromeProc && chromeProc.exitCode === null) {
    try {
      process.kill(-chromeProc.pid, 'SIGTERM');
    } catch {
      try {
        chromeProc.kill('SIGTERM');
      } catch {
        // ignore
      }
    }
    let exited = await waitForExit(chromeProc, 3000);
    if (!exited) {
      try {
        process.kill(-chromeProc.pid, 'SIGKILL');
      } catch {
        try {
          chromeProc.kill('SIGKILL');
        } catch {
          // ignore
        }
      }
      await waitForExit(chromeProc, 2000);
    }
  }
  chromeProc = null;

  if (profileDir) {
    try {
      await fsp.rm(profileDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch {
      // best effort
    }
    profileDir = null;
  }

  if (server) {
    try {
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(() => resolve()));
    } catch {
      // ignore
    }
    server = null;
  }
}

// ---------------------------------------------------------------------------
// Minimal CDP client (global WebSocket, text frames)
// ---------------------------------------------------------------------------

class CdpConnection {
  constructor(socket) {
    this.socket = socket;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
    this.closed = false;
    socket.addEventListener('message', (event) => this.#onMessage(event));
    socket.addEventListener('close', () => this.#onClose());
    socket.addEventListener('error', () => {
      // The close event carries the actionable failure.
    });
  }

  static connect(url, timeoutMs = 10000) {
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(url);
      const timer = setTimeout(() => {
        try {
          socket.close();
        } catch {
          // ignore
        }
        reject(new Error('连接 DevTools WebSocket 超时'));
      }, timeoutMs);
      socket.addEventListener(
        'open',
        () => {
          clearTimeout(timer);
          resolve(new CdpConnection(socket));
        },
        { once: true },
      );
      socket.addEventListener(
        'error',
        () => {
          clearTimeout(timer);
          reject(new Error('DevTools WebSocket 连接失败'));
        },
        { once: true },
      );
    });
  }

  on(method, callback) {
    if (!this.listeners.has(method)) this.listeners.set(method, []);
    this.listeners.get(method).push(callback);
  }

  send(method, params = {}, timeoutMs = 30000) {
    if (this.closed) return Promise.reject(new Error('DevTools 连接已关闭'));
    const id = this.nextId;
    this.nextId += 1;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP 命令超时: ${method}`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }

  close() {
    try {
      this.socket.close();
    } catch {
      // ignore
    }
  }

  #onMessage(event) {
    let message;
    try {
      const text = typeof event.data === 'string' ? event.data : Buffer.from(event.data).toString('utf8');
      message = JSON.parse(text);
    } catch {
      return;
    }
    if (message.id !== undefined) {
      const pending = this.pending.get(message.id);
      if (!pending) return;
      this.pending.delete(message.id);
      if (message.error) {
        const suffix = message.error.data ? `: ${message.error.data}` : '';
        pending.reject(new Error(`${message.error.message}${suffix}`));
      } else {
        pending.resolve(message.result);
      }
      return;
    }
    if (message.method) {
      const callbacks = this.listeners.get(message.method);
      if (!callbacks) return;
      for (const callback of callbacks) {
        try {
          callback(message.params);
        } catch {
          // listener errors must not break the connection
        }
      }
    }
  }

  #onClose() {
    this.closed = true;
    for (const pending of this.pending.values()) {
      pending.reject(new Error('DevTools 连接已关闭'));
    }
    this.pending.clear();
  }
}

async function evaluate(expression, { awaitPromise = false, timeoutMs = 15000 } = {}) {
  const response = await cdp.send(
    'Runtime.evaluate',
    { expression, returnByValue: true, awaitPromise, userGesture: false },
    timeoutMs,
  );
  if (response.exceptionDetails) {
    const details = response.exceptionDetails;
    const text = details.exception?.description || details.text || 'unknown error';
    throw new Error(`页面求值异常: ${text}`);
  }
  return response.result?.value;
}

// Functions below are stringified and evaluated inside the page. They must stay
// self-contained (no references to module scope).

function readDemoStateInPage() {
  const canvas = document.getElementById('scene-canvas');
  let cssWidth = null;
  let cssHeight = null;
  if (canvas) {
    const rect = canvas.getBoundingClientRect();
    cssWidth = rect.width;
    cssHeight = rect.height;
  }
  const rawStats = window.__demoStats;
  const stats =
    rawStats && typeof rawStats === 'object'
      ? {
          cells: typeof rawStats.cells === 'number' ? rawStats.cells : null,
          rooms: typeof rawStats.rooms === 'number' ? rawStats.rooms : null,
          drawCalls: typeof rawStats.drawCalls === 'number' ? rawStats.drawCalls : null,
        }
      : null;
  let error = null;
  if (typeof window.__DEMO_ERROR__ === 'string' && window.__DEMO_ERROR__ !== '') {
    error = window.__DEMO_ERROR__;
  } else if (window.__DEMO_ERROR__ !== undefined && window.__DEMO_ERROR__ !== null) {
    error = String(window.__DEMO_ERROR__);
  }
  return {
    ready: window.__DEMO_READY__ === true,
    error,
    stats,
    canvas: canvas
      ? {
          width: canvas.width,
          height: canvas.height,
          cssWidth,
          cssHeight,
          dpr: window.devicePixelRatio || 1,
        }
      : null,
    title: document.title,
  };
}

async function readCanvasHistogramInPage() {
  const canvas = document.getElementById('scene-canvas');
  if (!canvas) return { ok: false, error: '#scene-canvas 不存在' };
  const width = canvas.width | 0;
  const height = canvas.height | 0;
  if (!width || !height) return { ok: false, error: `canvas 尺寸为 0 (${width}x${height})` };

  const sample = (context, w, h) => {
    const pixels = context.getImageData(0, 0, w, h).data;
    const step = Math.max(1, Math.round(Math.sqrt((w * h) / 250000)));
    const counts = new Map();
    let sampled = 0;
    let transparent = 0;
    for (let y = 0; y < h; y += step) {
      for (let x = 0; x < w; x += step) {
        const index = (y * w + x) * 4;
        sampled += 1;
        if (pixels[index + 3] < 8) {
          transparent += 1;
          continue;
        }
        const key = ((pixels[index] >> 4) << 8) | ((pixels[index + 1] >> 4) << 4) | (pixels[index + 2] >> 4);
        counts.set(key, (counts.get(key) || 0) + 1);
      }
    }
    const hist = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 64);
    return { ok: true, width, height, sampled, transparent, hist };
  };

  // A 2D canvas can be read directly; a WebGL canvas keeps its context, so
  // getContext('2d') returns null and the drawing buffer is copied instead.
  const direct = canvas.getContext('2d');
  if (direct) {
    try {
      return sample(direct, width, height);
    } catch (error) {
      return { ok: false, error: String(error && error.message ? error.message : error) };
    }
  }

  return await new Promise((resolve) => {
    let settled = false;
    const finish = (value) => {
      if (!settled) {
        settled = true;
        resolve(value);
      }
    };
    const run = () => {
      try {
        const scratch = document.createElement('canvas');
        scratch.width = width;
        scratch.height = height;
        const context = scratch.getContext('2d', { willReadFrequently: true });
        if (!context) {
          finish({ ok: false, error: '无法创建 2D canvas' });
          return;
        }
        context.drawImage(canvas, 0, 0);
        finish(sample(context, width, height));
      } catch (error) {
        finish({ ok: false, error: String(error && error.message ? error.message : error) });
      }
    };
    requestAnimationFrame(() => requestAnimationFrame(run));
    setTimeout(() => finish({ ok: false, error: '读取 canvas 像素超时(可能没有渲染帧)' }), 2000);
  });
}

function readCanvasRectInPage() {
  const canvas = document.getElementById('scene-canvas');
  if (!canvas) return null;
  const rect = canvas.getBoundingClientRect();
  return {
    x: rect.x,
    y: rect.y,
    width: rect.width,
    height: rect.height,
    dpr: window.devicePixelRatio || 1,
  };
}

const STATE_EXPR = `(${readDemoStateInPage.toString()})()`;
const CANVAS_PIXELS_EXPR = `(${readCanvasHistogramInPage.toString()})()`;
const CANVAS_RECT_EXPR = `(${readCanvasRectInPage.toString()})()`;
const TWO_FRAMES_EXPR =
  'new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))';

// ---------------------------------------------------------------------------
// PNG decoding / pixel analysis
// ---------------------------------------------------------------------------

function readPngSize(buffer) {
  if (!buffer || buffer.length < 24) return null;
  if (buffer.readUInt32BE(0) !== 0x89504e47 || buffer.readUInt32BE(4) !== 0x0d0a1a0a) return null;
  if (buffer.toString('ascii', 12, 16) !== 'IHDR') return null;
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

function decodePng(buffer) {
  const signatureOk =
    buffer.length > 8 && buffer.readUInt32BE(0) === 0x89504e47 && buffer.readUInt32BE(4) === 0x0d0a1a0a;
  if (!signatureOk) throw new Error('不是 PNG 文件');

  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  const idatChunks = [];

  while (offset + 12 <= buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString('ascii', offset + 4, offset + 8);
    const data = buffer.subarray(offset + 8, offset + 8 + length);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
      interlace = data[12];
    } else if (type === 'IDAT') {
      idatChunks.push(data);
    } else if (type === 'IEND') {
      break;
    }
    offset += 12 + length;
  }

  if (!width || !height) throw new Error('PNG 缺少有效 IHDR');
  if (bitDepth !== 8) throw new Error(`不支持的 PNG 位深: ${bitDepth}`);
  if (interlace !== 0) throw new Error('不支持隔行 PNG');
  const channelsByType = { 0: 1, 2: 3, 4: 2, 6: 4 };
  const channels = channelsByType[colorType];
  if (!channels) throw new Error(`不支持的 PNG 颜色类型: ${colorType}`);

  const raw = zlib.inflateSync(Buffer.concat(idatChunks));
  const stride = width * channels;
  const rgba = Buffer.alloc(width * height * 4);
  let previous = Buffer.alloc(stride);
  let inputOffset = 0;

  for (let y = 0; y < height; y += 1) {
    if (inputOffset + 1 + stride > raw.length) throw new Error('PNG 数据长度不足');
    const filter = raw[inputOffset];
    inputOffset += 1;
    const line = raw.subarray(inputOffset, inputOffset + stride);
    inputOffset += stride;
    const current = Buffer.alloc(stride);
    for (let i = 0; i < stride; i += 1) {
      const left = i >= channels ? current[i - channels] : 0;
      const up = previous[i];
      const upLeft = i >= channels ? previous[i - channels] : 0;
      let value = line[i];
      switch (filter) {
        case 0:
          break;
        case 1:
          value += left;
          break;
        case 2:
          value += up;
          break;
        case 3:
          value += (left + up) >> 1;
          break;
        case 4: {
          const estimate = left + up - upLeft;
          const distLeft = Math.abs(estimate - left);
          const distUp = Math.abs(estimate - up);
          const distUpLeft = Math.abs(estimate - upLeft);
          value += distLeft <= distUp && distLeft <= distUpLeft ? left : distUp <= distUpLeft ? up : upLeft;
          break;
        }
        default:
          throw new Error(`PNG 行过滤类型无效: ${filter}`);
      }
      current[i] = value & 0xff;
    }
    const rowOffset = y * width * 4;
    for (let x = 0; x < width; x += 1) {
      const source = x * channels;
      const target = rowOffset + x * 4;
      if (colorType === 6) {
        rgba[target] = current[source];
        rgba[target + 1] = current[source + 1];
        rgba[target + 2] = current[source + 2];
        rgba[target + 3] = current[source + 3];
      } else if (colorType === 2) {
        rgba[target] = current[source];
        rgba[target + 1] = current[source + 1];
        rgba[target + 2] = current[source + 2];
        rgba[target + 3] = 255;
      } else if (colorType === 0) {
        rgba[target] = current[source];
        rgba[target + 1] = current[source];
        rgba[target + 2] = current[source];
        rgba[target + 3] = 255;
      } else {
        rgba[target] = current[source];
        rgba[target + 1] = current[source];
        rgba[target + 2] = current[source];
        rgba[target + 3] = current[source + 1];
      }
    }
    previous = current;
  }
  return { width, height, rgba };
}

function histogramFromRgba(rgba, width, height) {
  const step = Math.max(1, Math.round(Math.sqrt((width * height) / 250000)));
  const counts = new Map();
  let sampled = 0;
  let transparent = 0;
  for (let y = 0; y < height; y += step) {
    for (let x = 0; x < width; x += step) {
      const index = (y * width + x) * 4;
      sampled += 1;
      if (rgba[index + 3] < 8) {
        transparent += 1;
        continue;
      }
      const key = ((rgba[index] >> 4) << 8) | ((rgba[index + 1] >> 4) << 4) | (rgba[index + 2] >> 4);
      counts.set(key, (counts.get(key) || 0) + 1);
    }
  }
  const hist = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 64);
  return { hist, sampled, transparent, width, height };
}

function bucketHex(key) {
  const red = ((key >> 8) & 0xf) * 17;
  const green = ((key >> 4) & 0xf) * 17;
  const blue = (key & 0xf) * 17;
  return `#${[red, green, blue].map((value) => value.toString(16).padStart(2, '0')).join('')}`;
}

function analyzeHistogram({ hist, sampled, transparent, width, height, source }) {
  if (!Number.isFinite(sampled) || sampled <= 0) {
    throw new Error('没有采样到任何像素');
  }
  const entries = hist
    .map(([key, count]) => ({ key, count, share: count / sampled, color: bucketHex(key) }))
    .sort((a, b) => b.count - a.count);
  const top = entries[0] || null;
  // A dominant flat color is treated as the page background; when the view is
  // a mosaic with no dominant color, only fully transparent pixels count as
  // background.
  const topIsBackground = Boolean(top) && top.share >= 0.2;
  const backgroundPixels = transparent + (topIsBackground ? top.count : 0);
  const nonBackgroundRatio = (sampled - backgroundPixels) / sampled;
  const majorColors = entries.filter(
    (entry) => !(topIsBackground && entry.key === top.key) && entry.share >= MAJOR_COLOR_MIN_SHARE,
  );

  const reasons = [];
  if (nonBackgroundRatio <= NON_BG_MIN_RATIO) {
    reasons.push(`非背景像素占比 ${(nonBackgroundRatio * 100).toFixed(2)}% 未超过 5%`);
  }
  if (majorColors.length < MAJOR_COLOR_MIN_COUNT) {
    reasons.push(
      `主要区域色只有 ${majorColors.length} 种(要求至少 ${MAJOR_COLOR_MIN_COUNT} 种,单色占比门槛 ${(MAJOR_COLOR_MIN_SHARE * 100).toFixed(1)}%)`,
    );
  }

  return {
    pass: reasons.length === 0,
    source,
    width,
    height,
    sampledPixels: sampled,
    transparentRatio: round4(transparent / sampled),
    backgroundBucketShare: top ? round4(top.share) : 0,
    backgroundIncludesTopBucket: topIsBackground,
    nonBackgroundRatio: round4(nonBackgroundRatio),
    majorColorCount: majorColors.length,
    majorColors: majorColors.slice(0, 12).map((entry) => ({ color: entry.color, share: round4(entry.share) })),
    topColors: entries.slice(0, 12).map((entry) => ({ color: entry.color, share: round4(entry.share) })),
    thresholds: {
      nonBackgroundRatioMin: NON_BG_MIN_RATIO,
      majorColorCountMin: MAJOR_COLOR_MIN_COUNT,
      majorColorShareMin: MAJOR_COLOR_MIN_SHARE,
    },
    reasons,
  };
}

// ---------------------------------------------------------------------------
// Verification
// ---------------------------------------------------------------------------

function describeRemoteObject(object) {
  if (!object) return '';
  if (Object.prototype.hasOwnProperty.call(object, 'value')) {
    return typeof object.value === 'string' ? object.value : JSON.stringify(object.value);
  }
  if (object.unserializableValue !== undefined) return String(object.unserializableValue);
  return object.description || object.type || '';
}

async function startBrowser(checks, opts) {
  const chromePath = findChromePath(opts.chrome);
  if (!chromePath) {
    checks.chrome = {
      pass: false,
      reasons: ['找不到 Chrome(可用 --chrome 或 CHROME_PATH 指定)'],
    };
    return false;
  }

  try {
    profileDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'cvaos-demo-verify-'));
  } catch (error) {
    checks.chrome = { pass: false, reasons: [`无法创建临时 Chrome 配置目录: ${error.message}`] };
    return false;
  }

  chromeProc = spawn(
    chromePath,
    [
      '--headless=new',
      '--remote-debugging-port=0',
      `--user-data-dir=${profileDir}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-background-networking',
      '--disable-component-update',
      '--disable-sync',
      '--disable-default-apps',
      '--mute-audio',
      '--hide-scrollbars',
      // Allow software WebGL fallback on machines without a usable GPU
      // instead of failing context creation.
      '--enable-unsafe-swiftshader',
      '--window-size=1600,1000',
      '--force-device-scale-factor=1',
      'about:blank',
    ],
    { detached: true, stdio: ['ignore', 'ignore', 'pipe'] },
  );

  let spawnError = null;
  chromeProc.on('error', (error) => {
    spawnError = error;
  });

  chromeProc.stderr.on('data', (chunk) => {
    chromeStderr = (chromeStderr + chunk.toString()).slice(-8000);
  });

  try {
    const devtoolsPort = await readDevToolsPort(profileDir, 15000, () => spawnError);
    const wsUrl = await findPageWebSocket(devtoolsPort, 10000);
    cdp = await CdpConnection.connect(wsUrl, 10000);
  } catch (error) {
    checks.chrome = {
      pass: false,
      path: chromePath,
      reasons: [`启动 Chrome/CDP 失败: ${error.message}`],
      stderrTail: chromeStderr.split(/\r?\n/).slice(-20).join('\n'),
    };
    return false;
  }

  checks.chrome = { pass: true, path: chromePath, reasons: [] };
  return true;
}

async function captureScreenshot(checks, outPath) {
  try {
    const response = await cdp.send(
      'Page.captureScreenshot',
      { format: 'png', fromSurface: true, captureBeyondViewport: false },
      60000,
    );
    const buffer = Buffer.from(response.data, 'base64');
    await fsp.mkdir(path.dirname(outPath), { recursive: true });
    await fsp.writeFile(outPath, buffer);
    const size = readPngSize(buffer);
    const dimensionsOk = Boolean(size) && size.width === WIDTH && size.height === HEIGHT;
    const reasons = [];
    if (!size) {
      reasons.push('截图不是有效 PNG');
    } else if (!dimensionsOk) {
      reasons.push(`截图尺寸 ${size.width}x${size.height} 不是要求的 ${WIDTH}x${HEIGHT}`);
    }
    checks.screenshot = {
      pass: reasons.length === 0,
      path: outPath,
      bytes: buffer.length,
      width: size?.width ?? null,
      height: size?.height ?? null,
      reasons,
    };
    return buffer;
  } catch (error) {
    checks.screenshot = { pass: false, path: outPath, reasons: [`截图失败: ${error.message}`] };
    return null;
  }
}

async function analyzeCanvas(checks) {
  checks.pixel = { pass: false, reasons: [] };
  let canvasRead = null;
  let canvasReadError = null;
  try {
    canvasRead = await evaluate(CANVAS_PIXELS_EXPR, { awaitPromise: true, timeoutMs: 20000 });
  } catch (error) {
    canvasReadError = error.message;
  }

  let analysis = null;
  let readFailureReason = null;

  if (canvasRead?.ok && canvasRead.sampled > 0 && canvasRead.transparent < canvasRead.sampled) {
    analysis = analyzeHistogram({ ...canvasRead, source: 'canvas' });
  } else {
    readFailureReason =
      canvasRead?.error ||
      canvasReadError ||
      (canvasRead ? 'canvas 像素全部透明(WebGL 缓冲区可能已被清空)' : 'canvas 像素读取失败');
    // Fallback: analyze the screenshot clipped to the canvas rect. The
    // compositor result is reliable even when the WebGL buffer cannot be
    // copied from the page.
    try {
      const rect = await evaluate(CANVAS_RECT_EXPR, { timeoutMs: 5000 });
      if (!rect || rect.width <= 0 || rect.height <= 0) throw new Error('canvas 可见区域为空');
      const left = Math.max(0, Math.floor(rect.x));
      const top = Math.max(0, Math.floor(rect.y));
      const right = Math.min(WIDTH, Math.ceil(rect.x + rect.width));
      const bottom = Math.min(HEIGHT, Math.ceil(rect.y + rect.height));
      const clipWidth = right - left;
      const clipHeight = bottom - top;
      if (clipWidth <= 0 || clipHeight <= 0) throw new Error('canvas 不在视口内');
      const clipShot = await cdp.send(
        'Page.captureScreenshot',
        {
          format: 'png',
          fromSurface: true,
          captureBeyondViewport: false,
          clip: { x: left, y: top, width: clipWidth, height: clipHeight, scale: 1 },
        },
        60000,
      );
      const decoded = decodePng(Buffer.from(clipShot.data, 'base64'));
      const histogram = histogramFromRgba(decoded.rgba, decoded.width, decoded.height);
      analysis = analyzeHistogram({ ...histogram, source: 'screenshot' });
    } catch (error) {
      checks.pixel.reasons.push(`读取 canvas 像素失败: ${readFailureReason};截图回退也失败: ${error.message}`);
    }
  }

  if (analysis) {
    checks.pixel = {
      ...analysis,
      reasons: analysis.reasons,
      canvasReadError: readFailureReason,
    };
  }
}

async function run(opts, result) {
  const checks = result.checks;

  const indexPath = path.join(result.root, 'index.html');
  const dataPath = path.join(result.root, 'data', 'castle.json');
  const indexExists = fs.existsSync(indexPath);
  const dataExists = fs.existsSync(dataPath);
  checks.preflight = {
    pass: indexExists && dataExists,
    root: result.root,
    indexHtml: indexExists,
    castleJson: dataExists,
    reasons: [],
  };
  if (!indexExists) checks.preflight.reasons.push(`缺少 ${indexPath}`);
  if (!dataExists) {
    checks.preflight.reasons.push(`缺少 ${dataPath}(先运行 python3 -I demo/tools/export_data.py)`);
  }
  if (!checks.preflight.pass) return;

  server = createStaticServer(result.root);
  try {
    await listen(server, opts.port);
    checks.server = { pass: true, port: opts.port, root: result.root, reasons: [] };
  } catch (error) {
    checks.server = { pass: false, port: opts.port, reasons: [`启动静态 server 失败: ${error.message}`] };
    server = null;
    return;
  }

  if (!(await startBrowser(checks, opts))) return;

  const consoleErrors = result.consoleErrors;
  const pageErrors = result.pageErrors;
  const networkFailures = result.networkFailures;
  const seenConsole = new Set();
  const seenPageErrors = new Set();
  const seenNetwork = new Set();
  const requestUrls = new Map();
  let loadMs = null;
  let navigationStartedAt = Date.now();

  const recordConsoleError = (entry) => {
    const text = String(entry.text || '').slice(0, 4000);
    if (!text || /favicon\.ico/i.test(text) || /favicon\.ico/i.test(entry.url || '')) return;
    const dedupeKey = `${entry.source}|${text}|${entry.url || ''}`;
    if (seenConsole.has(dedupeKey)) return;
    seenConsole.add(dedupeKey);
    consoleErrors.push({ ...entry, text });
  };

  const recordNetworkFailure = (kind, detail, url) => {
    const key = `${kind}|${detail}|${url}`;
    if (seenNetwork.has(key)) return;
    seenNetwork.add(key);
    networkFailures.push({ kind, detail, url });
  };

  cdp.on('Runtime.consoleAPICalled', (params) => {
    if (params.type !== 'error' && params.type !== 'assert') return;
    const text = (params.args || []).map(describeRemoteObject).join(' ');
    const frame = params.stackTrace?.callFrames?.[0];
    recordConsoleError({
      source: 'console',
      level: params.type,
      text,
      url: frame?.url || '',
      line: frame?.lineNumber ?? null,
      column: frame?.columnNumber ?? null,
    });
  });

  cdp.on('Log.entryAdded', ({ entry }) => {
    if (!entry || entry.level !== 'error') return;
    recordConsoleError({
      source: entry.source || 'log',
      level: 'error',
      text: entry.text,
      url: entry.url || '',
      line: entry.lineNumber ?? null,
    });
  });

  cdp.on('Runtime.exceptionThrown', ({ exceptionDetails }) => {
    const exception = exceptionDetails?.exception;
    const text = String(exception?.description || exceptionDetails?.text || 'Uncaught exception').slice(0, 4000);
    const dedupeKey = `${text}|${exceptionDetails?.url || ''}|${exceptionDetails?.lineNumber ?? ''}`;
    if (seenPageErrors.has(dedupeKey)) return;
    seenPageErrors.add(dedupeKey);
    pageErrors.push({
      text,
      url: exceptionDetails?.url || '',
      line: exceptionDetails?.lineNumber ?? null,
      column: exceptionDetails?.columnNumber ?? null,
    });
  });

  cdp.on('Network.requestWillBeSent', ({ requestId, request }) => {
    requestUrls.set(requestId, request?.url || '');
  });

  cdp.on('Network.responseReceived', ({ response }) => {
    if (response && typeof response.status === 'number' && response.status >= 400) {
      recordNetworkFailure('http', `HTTP ${response.status}`, response.url);
    }
  });

  cdp.on('Network.loadingFailed', ({ requestId, errorText, canceled }) => {
    if (canceled || errorText === 'net::ERR_ABORTED') return;
    recordNetworkFailure('network', errorText, requestUrls.get(requestId) || '');
  });

  cdp.on('Page.loadEventFired', () => {
    if (loadMs === null) loadMs = Date.now() - navigationStartedAt;
  });

  try {
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Log.enable');
    await cdp.send('Network.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: WIDTH,
      height: HEIGHT,
      deviceScaleFactor: 1,
      mobile: false,
    });
  } catch (error) {
    checks.ready = { pass: false, reasons: [`初始化 CDP 失败: ${error.message}`] };
    return;
  }

  navigationStartedAt = Date.now();
  let navigation = null;
  try {
    navigation = await cdp.send('Page.navigate', { url: result.url }, 20000);
  } catch (error) {
    checks.ready = { pass: false, reasons: [`页面导航失败: ${error.message}`] };
  }

  let state = null;
  let readyElapsedMs = null;
  if (navigation && !navigation.errorText) {
    const deadline = Date.now() + opts.timeoutMs;
    while (Date.now() < deadline) {
      try {
        state = await evaluate(STATE_EXPR, { timeoutMs: 5000 });
      } catch {
        state = null;
      }
      if (state && (state.ready || state.error)) break;
      await sleep(150);
    }
    if (state?.ready) readyElapsedMs = Date.now() - navigationStartedAt;
  }

  checks.ready = {
    pass: false,
    url: result.url,
    timeoutMs: opts.timeoutMs,
    elapsedMs: readyElapsedMs,
    error: state?.error ?? null,
    reasons: [],
  };
  if (navigation?.errorText) {
    checks.ready.reasons.push(`页面导航失败: ${navigation.errorText}`);
  } else if (state?.error) {
    checks.ready.reasons.push(`页面报告错误 window.__DEMO_ERROR__: ${state.error}`);
  } else if (!state?.ready) {
    checks.ready.reasons.push(`等待 window.__DEMO_READY__ 超时(${opts.timeoutMs}ms)`);
  } else {
    checks.ready.pass = true;
  }

  if (navigation && !navigation.errorText) {
    if (checks.ready.pass) {
      await sleep(SETTLE_MS);
      try {
        await evaluate(TWO_FRAMES_EXPR, { awaitPromise: true, timeoutMs: 5000 });
      } catch {
        // Rendering already had time to settle; a missed rAF is not fatal.
      }
      try {
        const refreshed = await evaluate(STATE_EXPR, { timeoutMs: 5000 });
        if (refreshed) state = refreshed;
      } catch {
        // Keep the state collected before the settle delay.
      }
      if (state?.error && checks.ready.pass) {
        checks.ready.pass = false;
        checks.ready.reasons.push(`页面在 ready 之后报告错误 window.__DEMO_ERROR__: ${state.error}`);
      }
    }
    await captureScreenshot(checks, result.outPath);
  }

  const canvas = state?.canvas || null;
  const canvasPass = Boolean(canvas) && canvas.width > 0 && canvas.height > 0;
  checks.canvas = {
    pass: canvasPass,
    selector: '#scene-canvas',
    width: canvas?.width ?? null,
    height: canvas?.height ?? null,
    cssWidth: canvas?.cssWidth ?? null,
    cssHeight: canvas?.cssHeight ?? null,
    dpr: canvas?.dpr ?? null,
    reasons: [],
  };
  if (!canvas) {
    checks.canvas.reasons.push('找不到 #scene-canvas');
  } else if (!canvasPass) {
    checks.canvas.reasons.push(`canvas 尺寸无效: ${canvas.width}x${canvas.height}`);
  }

  const stats = state?.stats || null;
  const statsReasons = [];
  if (!stats) {
    statsReasons.push('window.__demoStats 未定义或不是对象');
  } else {
    for (const [key, label] of [
      ['cells', 'cell 数'],
      ['rooms', '房间数'],
      ['drawCalls', 'draw call 数'],
    ]) {
      const value = stats[key];
      if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
        statsReasons.push(`__demoStats.${key}(${label})无效: ${JSON.stringify(value)}`);
      }
    }
  }
  checks.stats = {
    pass: statsReasons.length === 0,
    cells: stats?.cells ?? null,
    rooms: stats?.rooms ?? null,
    drawCalls: stats?.drawCalls ?? null,
    reasons: statsReasons,
  };

  if (checks.canvas.pass) {
    await analyzeCanvas(checks);
  } else {
    checks.pixel = { pass: false, reasons: ['canvas 不存在或尺寸无效,无法检查像素'] };
  }

  const consoleReasons = [];
  if (consoleErrors.length > 0) {
    const preview = consoleErrors
      .slice(0, 3)
      .map((entry) => entry.text.replace(/\s+/g, ' ').slice(0, 200))
      .join(' | ');
    consoleReasons.push(`浏览器 console error ${consoleErrors.length} 条: ${preview}`);
  }
  checks.console = { pass: consoleErrors.length === 0, errorCount: consoleErrors.length, reasons: consoleReasons };

  const pageErrorReasons = [];
  if (pageErrors.length > 0) {
    const preview = pageErrors
      .slice(0, 3)
      .map((entry) => entry.text.replace(/\s+/g, ' ').slice(0, 200))
      .join(' | ');
    pageErrorReasons.push(`页面未捕获异常 ${pageErrors.length} 条: ${preview}`);
  }
  checks.pageErrors = { pass: pageErrors.length === 0, count: pageErrors.length, reasons: pageErrorReasons };

  if (!checks.screenshot) {
    checks.screenshot = { pass: false, path: result.outPath, reasons: ['未能截图'] };
  }

  result.metrics = {
    readyElapsedMs: checks.ready.elapsedMs,
    loadMs,
    cells: checks.stats.cells,
    rooms: checks.stats.rooms,
    drawCalls: checks.stats.drawCalls,
    canvas: {
      width: checks.canvas.width,
      height: checks.canvas.height,
      cssWidth: checks.canvas.cssWidth,
      cssHeight: checks.canvas.cssHeight,
      dpr: checks.canvas.dpr,
    },
    pixel: checks.pixel.pass === undefined
      ? null
      : {
          source: checks.pixel.source ?? null,
          nonBackgroundRatio: checks.pixel.nonBackgroundRatio ?? null,
          majorColorCount: checks.pixel.majorColorCount ?? null,
        },
  };
}

function buildResult(opts) {
  return {
    status: 'FAIL',
    timestamp: new Date().toISOString(),
    url: `http://127.0.0.1:${opts.port}/`,
    root: opts.root,
    outPath: opts.out,
    checks: {},
    metrics: null,
    consoleErrors: [],
    pageErrors: [],
    networkFailures: [],
    failures: [],
    durationMs: null,
  };
}

function finalize(result) {
  const failures = [];
  for (const [name, check] of Object.entries(result.checks)) {
    if (check && check.pass === false) {
      const reasons = check.reasons && check.reasons.length > 0 ? check.reasons : ['检查失败'];
      for (const reason of reasons) failures.push(`${name}: ${reason}`);
    }
  }
  result.failures = failures;
  result.status = failures.length === 0 ? 'PASS' : 'FAIL';
  result.durationMs = Date.now() - Number(result.startedAt);
  delete result.startedAt;
  return result;
}

async function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`${error.message}\n\n${USAGE}`);
    process.exit(2);
  }
  if (opts.help) {
    process.stdout.write(USAGE);
    return;
  }

  const root = opts.root ? path.resolve(process.cwd(), opts.root) : DEMO_DIR;
  const outPath = opts.out ? path.resolve(process.cwd(), opts.out) : path.join(DEMO_DIR, 'screenshot.png');
  const result = buildResult({ ...opts, root, out: outPath });
  result.startedAt = Date.now();

  const watchdog = setTimeout(async () => {
    if (finished) return;
    finished = true;
    result.checks.watchdog = {
      pass: false,
      reasons: [`验证总超时(${GLOBAL_TIMEOUT_MS}ms)`],
    };
    await cleanup();
    const finalized = finalize(result);
    process.stdout.write(`${JSON.stringify(finalized, null, 2)}\n`);
    process.exit(1);
  }, GLOBAL_TIMEOUT_MS);

  try {
    process.stderr.write(`[verify] root=${root}\n`);
    await run(opts, result);
  } catch (error) {
    result.checks.script = { pass: false, reasons: [`验证脚本异常: ${error.stack || error.message}`] };
  } finally {
    finished = true;
    clearTimeout(watchdog);
    await cleanup();
  }

  const finalized = finalize(result);
  process.stdout.write(`${JSON.stringify(finalized, null, 2)}\n`);
  process.exitCode = finalized.status === 'PASS' ? 0 : 1;
  // The WebSocket/server handles should be gone after cleanup; keep the exit
  // prompt even if a stray handle survives.
  setTimeout(() => process.exit(process.exitCode), 50).unref();
}

process.on('SIGINT', async () => {
  if (finished) process.exit(130);
  finished = true;
  await cleanup();
  process.exit(130);
});

process.on('SIGTERM', async () => {
  if (finished) process.exit(143);
  finished = true;
  await cleanup();
  process.exit(143);
});

await main();
