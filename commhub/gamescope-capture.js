'use strict';

const { execFileSync, spawn } = require('child_process');

const MAX_REMAINDER_BYTES = 4 * 1024 * 1024;

function isBitmapMostlyBlack(buf, width, height) {
  if (!buf || buf.length < 4 || !Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return true;
  }
  const totalPixels = Math.min(Math.floor(buf.length / 4), Math.floor(width) * Math.floor(height));
  if (totalPixels <= 0) return true;
  const targetSamples = Math.min(200, totalPixels);
  const step = Math.max(1, Math.floor(totalPixels / targetSamples));
  let sampled = 0;
  let dark = 0;
  for (let px = 0; px < totalPixels && sampled < targetSamples; px += step) {
    const off = px * 4;
    if (off + 2 >= buf.length) break;
    const maxCh = Math.max(buf[off], buf[off + 1], buf[off + 2]);
    if (maxCh < 12) dark += 1;
    sampled += 1;
  }
  if (sampled === 0) return true;
  return (dark / sampled) >= 0.97;
}

function isNativeImageMostlyBlack(nativeImg) {
  try {
    if (!nativeImg || typeof nativeImg.isEmpty !== 'function' || nativeImg.isEmpty()) {
      return true;
    }
    const size = typeof nativeImg.getSize === 'function' ? nativeImg.getSize() : { width: 0, height: 0 };
    const bmp = typeof nativeImg.toBitmap === 'function' ? nativeImg.toBitmap() : null;
    return isBitmapMostlyBlack(bmp, size && size.width, size && size.height);
  } catch {
    return true;
  }
}

function extractJpegFrames(buffer) {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer || []);
  const frames = [];
  let offset = 0;

  while (offset < buf.length - 1) {
    let soi = -1;
    for (let i = offset; i < buf.length - 1; i += 1) {
      if (buf[i] === 0xff && buf[i + 1] === 0xd8) {
        soi = i;
        break;
      }
    }
    if (soi === -1) {
      return { frames, remainder: Buffer.alloc(0) };
    }

    let eoi = -1;
    for (let j = soi + 2; j < buf.length - 1; j += 1) {
      if (buf[j] === 0xff && buf[j + 1] === 0xd9) {
        eoi = j + 2;
        break;
      }
    }
    if (eoi === -1) {
      let rem = buf.subarray(soi);
      if (rem.length > MAX_REMAINDER_BYTES) {
        let lastSoi = -1;
        for (let k = rem.length - 2; k >= 1; k -= 1) {
          if (rem[k] === 0xff && rem[k + 1] === 0xd8) {
            lastSoi = k;
            break;
          }
        }
        rem = lastSoi >= 0 ? rem.subarray(lastSoi) : Buffer.alloc(0);
      }
      return { frames, remainder: Buffer.from(rem) };
    }

    frames.push(Buffer.from(buf.subarray(soi, eoi)));
    offset = eoi;
  }

  const tail = offset < buf.length && buf[offset] === 0xff ? Buffer.from(buf.subarray(offset)) : Buffer.alloc(0);
  return { frames, remainder: tail };
}

function parseGamescopePipeWireNodeFromDump(jsonText, { allowAnyNonWebcam = false } = {}) {
  if (!jsonText || typeof jsonText !== 'string') return null;
  let data;
  try {
    data = JSON.parse(jsonText);
  } catch {
    return null;
  }
  if (!Array.isArray(data)) return null;

  const videoNodes = [];
  for (const obj of data) {
    if (!obj || obj.type !== 'PipeWire:Interface:Node') continue;
    const props = (obj.info && obj.info.props) || {};
    const mediaClass = String(props['media.class'] || '');
    if (!mediaClass.includes('Video/Source') && !mediaClass.includes('Stream/Output/Video')) {
      continue;
    }
    const id = obj.id !== undefined && obj.id !== null ? String(obj.id) : '';
    if (!id) continue;
    const nodeName = String(props['node.name'] || '');
    const nodeDesc = String(props['node.description'] || '');
    const appName = String(props['application.name'] || '');
    const combined = `${nodeName} ${nodeDesc} ${appName}`;
    videoNodes.push({
      id,
      name: nodeDesc || nodeName || appName || `PipeWire Video ${id}`,
      combined,
      mediaClass
    });
  }

  for (const n of videoNodes) {
    if (/gamescope/i.test(n.combined)) {
      return { id: n.id, name: n.name, isGamescope: true };
    }
  }

  if (allowAnyNonWebcam) {
    for (const n of videoNodes) {
      if (!n.mediaClass.includes('Video/Source')) continue;
      if (/v4l2|webcam|camera|uvc|integrated/i.test(n.combined)) continue;
      return { id: n.id, name: n.name, isGamescope: false };
    }
  }

  return null;
}

function hasCommand(cmd) {
  if (!cmd || typeof cmd !== 'string') return false;
  try {
    execFileSync('which', [cmd], { stdio: 'ignore', timeout: 1000 });
    return true;
  } catch {
    return false;
  }
}

function hasGstVaapi() {
  try {
    execFileSync('gst-inspect-1.0', ['vaapipostproc'], { stdio: 'ignore', timeout: 1200 });
    return true;
  } catch {
    return false;
  }
}

function detectGamescopePipeWireNode({ allowAnyNonWebcam = false } = {}) {
  try {
    const out = execFileSync('pw-dump', [], {
      encoding: 'utf8',
      timeout: 2500,
      maxBuffer: 8 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'ignore']
    });
    return parseGamescopePipeWireNodeFromDump(out, { allowAnyNonWebcam });
  } catch {
    return null;
  }
}

function buildGstreamerPipelineArgs({
  nodeId = null,
  width = 1280,
  height = 720,
  fps = 20,
  quality = 72,
  useVaapi = false
} = {}) {
  const w = Math.max(320, Math.min(1920, Math.round(Number(width) || 1280)));
  const h = Math.max(180, Math.min(1080, Math.round(Number(height) || 720)));
  const rate = Math.max(5, Math.min(60, Math.round(Number(fps) || 20)));
  const q = Math.max(30, Math.min(95, Math.round(Number(quality) || 72)));

  const args = ['-q', 'pipewiresrc'];
  if (nodeId !== null && nodeId !== undefined && String(nodeId).trim() !== '') {
    args.push(`path=${String(nodeId).trim()}`);
  }
  args.push('do-timestamp=true');

  if (useVaapi) {
    args.push('!', 'vaapipostproc', '!', `video/x-raw,width=${w},height=${h}`);
  } else {
    args.push('!', 'videoconvert', '!', 'videoscale', '!', `video/x-raw,width=${w},height=${h}`);
  }

  args.push(
    '!', 'videorate',
    '!', `video/x-raw,framerate=${rate}/1`,
    '!', 'jpegenc', `quality=${q}`,
    '!', 'fdsink', 'fd=1'
  );
  return args;
}

function createGamescopeCapturer({
  width = 1280,
  height = 720,
  fps = 20,
  quality = 72,
  allowAnyNonWebcam = false,
  onFrame = null,
  onExit = null,
  onError = null
} = {}) {
  if (!hasCommand('gst-launch-1.0')) {
    return {
      ok: false,
      error: 'Brak gst-launch-1.0 w systemie (wymagany do przechwytywania Gamescope PipeWire)',
      start: async () => ({
        ok: false,
        error: 'Brak gst-launch-1.0 w systemie (wymagany do przechwytywania Gamescope PipeWire)'
      }),
      stop: () => {}
    };
  }

  let child = null;
  let stopped = false;
  let killTimer = null;
  let remainder = Buffer.alloc(0);
  let frameCount = 0;
  let lastStderr = '';
  let activeStrategy = '';
  let activeNodeName = '';

  function cleanupChild() {
    if (killTimer) {
      clearTimeout(killTimer);
      killTimer = null;
    }
    const proc = child;
    child = null;
    remainder = Buffer.alloc(0);
    if (!proc) return;
    try {
      proc.removeAllListeners();
      if (proc.stdout) proc.stdout.removeAllListeners();
      if (proc.stderr) proc.stderr.removeAllListeners();
    } catch {}
    try {
      if (!proc.killed && proc.exitCode === null) {
        proc.kill('SIGTERM');
        killTimer = setTimeout(() => {
          killTimer = null;
          try {
            if (proc.exitCode === null) proc.kill('SIGKILL');
          } catch {}
        }, 500);
        if (killTimer.unref) killTimer.unref();
      }
    } catch {}
  }

  function stop() {
    if (stopped) return;
    stopped = true;
    cleanupChild();
  }

  function buildEnv() {
    const env = { ...process.env };
    if (!env.XDG_RUNTIME_DIR && typeof process.getuid === 'function') {
      env.XDG_RUNTIME_DIR = `/run/user/${process.getuid()}`;
    }
    return env;
  }

  function tryStrategy(strategy) {
    return new Promise((resolve) => {
      if (stopped) {
        resolve({ ok: false, error: 'Zatrzymano przechwytywanie' });
        return;
      }

      let settled = false;
      remainder = Buffer.alloc(0);
      lastStderr = '';
      frameCount = 0;

      const args = buildGstreamerPipelineArgs({
        nodeId: strategy.nodeId,
        width,
        height,
        fps,
        quality,
        useVaapi: strategy.useVaapi
      });

      let proc;
      try {
        proc = spawn('gst-launch-1.0', args, {
          stdio: ['ignore', 'pipe', 'pipe'],
          env: buildEnv()
        });
      } catch (err) {
        resolve({ ok: false, error: (err && err.message) || 'Nie udało się uruchomić gst-launch-1.0' });
        return;
      }

      child = proc;
      activeStrategy = strategy.label;
      activeNodeName = strategy.nodeName;

      const firstFrameTimer = setTimeout(() => {
        if (settled) return;
        settled = true;
        cleanupChild();
        resolve({
          ok: false,
          error: lastStderr || `Timeout oczekiwania na klatkę Gamescope (${strategy.label})`
        });
      }, 2500);
      if (firstFrameTimer.unref) firstFrameTimer.unref();

      const finishFail = (msg) => {
        if (settled) return;
        settled = true;
        clearTimeout(firstFrameTimer);
        cleanupChild();
        resolve({ ok: false, error: msg });
      };

      proc.stdout.on('data', (chunk) => {
        if (stopped || !chunk || !chunk.length) return;
        const combined = remainder.length > 0 ? Buffer.concat([remainder, chunk]) : chunk;
        const parsed = extractJpegFrames(combined);
        remainder = parsed.remainder;
        if (parsed.frames.length > 0) {
          for (const frame of parsed.frames) {
            frameCount += 1;
            if (!settled) {
              settled = true;
              clearTimeout(firstFrameTimer);
              resolve({ ok: true, nodeName: activeNodeName, strategy: activeStrategy });
            }
            if (typeof onFrame === 'function') {
              try { onFrame(frame); } catch {}
            }
          }
        }
      });

      proc.stderr.on('data', (chunk) => {
        const text = String(chunk || '').trim();
        if (text) lastStderr = text.slice(-300);
      });

      proc.on('error', (err) => {
        const msg = (err && err.message) || 'Błąd procesu gst-launch-1.0';
        if (!settled) {
          finishFail(msg);
        } else if (!stopped && typeof onError === 'function') {
          try { onError(msg); } catch {}
        }
      });

      proc.on('exit', (code, signal) => {
        if (!settled) {
          finishFail(lastStderr || `gst-launch-1.0 zakończony (code=${code}, signal=${signal})`);
          return;
        }
        const wasStopped = stopped;
        child = null;
        remainder = Buffer.alloc(0);
        if (!wasStopped && typeof onExit === 'function') {
          try { onExit({ code, signal, stderr: lastStderr, frameCount }); } catch {}
        }
      });
    });
  }

  async function start() {
    if (stopped) return { ok: false, error: 'Capturer został zatrzymany' };
    const node = detectGamescopePipeWireNode({ allowAnyNonWebcam });
    const strategies = [];

    if (node && node.id) {
      strategies.push({
        label: `pipewiresrc-node-${node.id}`,
        nodeId: node.id,
        nodeName: node.name || 'Gamescope PipeWire',
        useVaapi: false
      });
      if (hasGstVaapi()) {
        strategies.push({
          label: `pipewiresrc-node-${node.id}-vaapi`,
          nodeId: node.id,
          nodeName: node.name || 'Gamescope PipeWire',
          useVaapi: true
        });
      }
    }

    if (allowAnyNonWebcam) {
      strategies.push({
        label: 'pipewiresrc-default',
        nodeId: null,
        nodeName: 'Ekran gry (Gamescope PipeWire)',
        useVaapi: false
      });
    }

    if (strategies.length === 0) {
      return { ok: false, error: 'Nie wykryto strumienia wideo Gamescope w PipeWire' };
    }

    let lastErr = 'Nie udało się uruchomić przechwytywania Gamescope PipeWire';
    for (const strat of strategies) {
      if (stopped) break;
      const res = await tryStrategy(strat);
      if (res.ok) return res;
      lastErr = res.error || lastErr;
    }
    return { ok: false, error: lastErr };
  }

  return {
    ok: true,
    start,
    stop,
    isRunning: () => Boolean(child && !stopped)
  };
}

module.exports = {
  isBitmapMostlyBlack,
  isNativeImageMostlyBlack,
  extractJpegFrames,
  parseGamescopePipeWireNodeFromDump,
  hasCommand,
  detectGamescopePipeWireNode,
  buildGstreamerPipelineArgs,
  createGamescopeCapturer
};
