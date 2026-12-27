'use strict';

const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const net = require('net');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const DEFAULT_CDP_HOST = '127.0.0.1';
const DEFAULT_CDP_PORT = 19222;
const BRIDGE_LOG_PATH = path.join(os.homedir(), '.config', 'commhub', 'spotify-gamepad.log');
const STEAM_KB_DEBOUNCE_MS = 650;
const ALLOWED_CDP_KEYS = {
  Escape: { key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 },
  Enter: { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 },
  Space: { key: ' ', code: 'Space', windowsVirtualKeyCode: 32 },
  Tab: { key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 },
  ArrowUp: { key: 'ArrowUp', code: 'ArrowUp', windowsVirtualKeyCode: 38 },
  ArrowDown: { key: 'ArrowDown', code: 'ArrowDown', windowsVirtualKeyCode: 40 },
  ArrowLeft: { key: 'ArrowLeft', code: 'ArrowLeft', windowsVirtualKeyCode: 37 },
  ArrowRight: { key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 }
};

let lastSteamKbAt = 0;
const activeDaemonsByPort = new Map();

function logBridgeEvent(msg) {
  try {
    fs.mkdirSync(path.dirname(BRIDGE_LOG_PATH), { recursive: true });
    const line = `[${new Date().toISOString()}] ${String(msg || '')}\n`;
    fs.appendFileSync(BRIDGE_LOG_PATH, line, 'utf8');
  } catch {}
}

function readBridgeLogTail(maxLines = 15) {
  try {
    if (!fs.existsSync(BRIDGE_LOG_PATH)) return [];
    const raw = fs.readFileSync(BRIDGE_LOG_PATH, 'utf8');
    const lines = raw.split(/\r?\n/).filter(Boolean);
    return lines.slice(-Math.max(1, Math.min(80, Number(maxLines) || 15)));
  } catch {
    return [];
  }
}

function isSteamKeyboardEnv(env = process.env) {
  const e = env && typeof env === 'object' ? env : {};
  return Boolean(
    e.SteamGamepadUI === '1' ||
    (e.GAMESCOPE_WAYLAND_DISPLAY && String(e.GAMESCOPE_WAYLAND_DISPLAY).trim()) ||
    (e.SteamAppId && String(e.SteamAppId).trim()) ||
    (e.SteamGameId && String(e.SteamGameId).trim()) ||
    (e.SteamTenfoot && String(e.SteamTenfoot).trim()) ||
    (e.SteamOverlayGameId && String(e.SteamOverlayGameId).trim())
  );
}

function openSteamKeyboardOnHost({ env = process.env, now = Date.now() } = {}) {
  if (!isSteamKeyboardEnv(env)) return false;
  if (now - lastSteamKbAt < STEAM_KB_DEBOUNCE_MS) return false;
  lastSteamKbAt = now;

  const trySpawn = (cmd, args) => {
    try {
      const child = spawn(cmd, args, { detached: true, stdio: 'ignore' });
      child.on('error', () => {
        if (cmd === 'steam') {
          trySpawn('xdg-open', ['steam://open/keyboard']);
        }
      });
      child.unref();
      return true;
    } catch {
      return false;
    }
  };

  const ok = trySpawn('steam', ['-ifrunning', 'steam://open/keyboard']) || trySpawn('xdg-open', ['steam://open/keyboard']);
  if (ok) {
    logBridgeEvent('open-keyboard dispatched via host steam://open/keyboard');
  }
  return ok;
}

function buildCdpInputCommands(payload) {
  if (!payload || typeof payload !== 'object') return [];
  const action = String(payload.action || '').trim();
  const x = Math.max(0, Math.round(Number(payload.x) || 0));
  const y = Math.max(0, Math.round(Number(payload.y) || 0));

  if (action === 'move') {
    return [
      {
        method: 'Input.dispatchMouseEvent',
        params: { type: 'mouseMoved', x, y, pointerType: 'mouse' }
      }
    ];
  }

  if (action === 'click') {
    const clickCount = Number(payload.clickCount) === 2 ? 2 : 1;
    return [
      {
        method: 'Input.dispatchMouseEvent',
        params: { type: 'mouseMoved', x, y, pointerType: 'mouse' }
      },
      {
        method: 'Input.dispatchMouseEvent',
        params: { type: 'mousePressed', x, y, button: 'left', clickCount, pointerType: 'mouse' }
      },
      {
        method: 'Input.dispatchMouseEvent',
        params: { type: 'mouseReleased', x, y, button: 'left', clickCount, pointerType: 'mouse' }
      }
    ];
  }

  if (action === 'right-click') {
    return [
      {
        method: 'Input.dispatchMouseEvent',
        params: { type: 'mouseMoved', x, y, pointerType: 'mouse' }
      },
      {
        method: 'Input.dispatchMouseEvent',
        params: { type: 'mousePressed', x, y, button: 'right', clickCount: 1, pointerType: 'mouse' }
      },
      {
        method: 'Input.dispatchMouseEvent',
        params: { type: 'mouseReleased', x, y, button: 'right', clickCount: 1, pointerType: 'mouse' }
      }
    ];
  }

  if (action === 'wheel') {
    const deltaX = Math.round(Number(payload.deltaX) || 0);
    const deltaY = Math.round(Number(payload.deltaY) || 0);
    return [
      {
        method: 'Input.dispatchMouseEvent',
        params: { type: 'mouseWheel', x, y, deltaX, deltaY }
      }
    ];
  }

  if (action === 'key') {
    const keyName = String(payload.key || '').trim();
    const spec = ALLOWED_CDP_KEYS[keyName];
    if (!spec) return [];
    return [
      {
        method: 'Input.dispatchKeyEvent',
        params: {
          type: 'rawKeyDown',
          key: spec.key,
          code: spec.code,
          windowsVirtualKeyCode: spec.windowsVirtualKeyCode,
          nativeVirtualKeyCode: spec.windowsVirtualKeyCode
        }
      },
      {
        method: 'Input.dispatchKeyEvent',
        params: {
          type: 'keyUp',
          key: spec.key,
          code: spec.code,
          windowsVirtualKeyCode: spec.windowsVirtualKeyCode,
          nativeVirtualKeyCode: spec.windowsVirtualKeyCode
        }
      }
    ];
  }

  return [];
}

function parseCdpTargets(jsonText) {
  if (!jsonText || typeof jsonText !== 'string') return null;
  let arr;
  try {
    arr = JSON.parse(jsonText);
  } catch {
    return null;
  }
  if (!Array.isArray(arr)) return null;
  const pages = arr.filter((t) => {
    if (!t || typeof t !== 'object') return false;
    if (t.type !== 'page' && t.type !== 'app') return false;
    const ws = String(t.webSocketDebuggerUrl || '');
    const url = String(t.url || '');
    if (!ws || !ws.startsWith('ws://')) return false;
    if (url.startsWith('devtools://')) return false;
    return true;
  });
  if (pages.length === 0) return null;
  const preferred = pages.find((t) => /xpui|spotify/i.test(`${t.url || ''} ${t.title || ''}`));
  return preferred || pages[0];
}

function encodeWsFrame(opcode, payloadBuf, { maskKey = null } = {}) {
  const payload = Buffer.isBuffer(payloadBuf) ? payloadBuf : Buffer.from(String(payloadBuf || ''), 'utf8');
  const len = payload.length;
  const mask = Buffer.isBuffer(maskKey) && maskKey.length === 4 ? maskKey : crypto.randomBytes(4);

  let header;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 0x80 | len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 0x80 | 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 0x80 | 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }

  const masked = Buffer.alloc(len);
  for (let i = 0; i < len; i += 1) {
    masked[i] = payload[i] ^ mask[i & 3];
  }
  return Buffer.concat([header, mask, masked]);
}

function encodeWsTextFrame(text, { maskKey = null } = {}) {
  return encodeWsFrame(0x01, Buffer.from(String(text || ''), 'utf8'), { maskKey });
}

function encodeWsPongFrame(payloadBuf) {
  return encodeWsFrame(0x0a, payloadBuf || Buffer.alloc(0));
}

function decodeWsFrames(buf) {
  const frames = [];
  let offset = 0;
  const total = buf ? buf.length : 0;

  while (offset + 2 <= total) {
    const b0 = buf[offset];
    const b1 = buf[offset + 1];
    const opcode = b0 & 0x0f;
    const isMasked = (b1 & 0x80) !== 0;
    let payloadLen = b1 & 0x7f;
    let pos = offset + 2;

    if (payloadLen === 126) {
      if (pos + 2 > total) break;
      payloadLen = buf.readUInt16BE(pos);
      pos += 2;
    } else if (payloadLen === 127) {
      if (pos + 8 > total) break;
      const bigLen = buf.readBigUInt64BE(pos);
      if (bigLen > BigInt(64 * 1024 * 1024)) {
        break;
      }
      payloadLen = Number(bigLen);
      pos += 8;
    }

    let maskKey = null;
    if (isMasked) {
      if (pos + 4 > total) break;
      maskKey = buf.subarray(pos, pos + 4);
      pos += 4;
    }

    if (pos + payloadLen > total) break;
    let payload = buf.subarray(pos, pos + payloadLen);
    if (maskKey) {
      const unmasked = Buffer.alloc(payloadLen);
      for (let i = 0; i < payloadLen; i += 1) {
        unmasked[i] = payload[i] ^ maskKey[i & 3];
      }
      payload = unmasked;
    }
    frames.push({
      fin: (b0 & 0x80) !== 0,
      opcode,
      payload
    });
    offset = pos + payloadLen;
  }

  return {
    frames,
    remainder: buf ? buf.subarray(offset) : Buffer.alloc(0)
  };
}

function httpGetText(host, port, reqPath, timeoutMs = 1500) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host, port, path: reqPath, method: 'GET', timeout: timeoutMs }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        resolve({ status: res.statusCode || 0, body: Buffer.concat(chunks).toString('utf8') });
      });
    });
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error('CDP HTTP timeout')));
    req.end();
  });
}

function buildSpotifyGamepadScript() {
  return `(function () {
  if (window.__commhubSpotifyGamepadInstalled) {
    return 'already_installed';
  }
  window.__commhubSpotifyGamepadInstalled = true;

  const REPEAT_INITIAL_MS = 300;
  const REPEAT_INTERVAL_MS = 120;
  const STICK_DEADZONE = 0.48;
  const CURSOR_DEADZONE = 0.16;
  const SCROLL_DEADZONE = 0.22;
  const CURSOR_MAX_STEP = 16;

  const FOCUS_SEL = [
    'button:not([disabled])',
    'a[href]',
    '[role="button"]:not([aria-disabled="true"])',
    '[role="menuitem"]:not([aria-disabled="true"])',
    '[role="row"]',
    '[role="option"]',
    '[role="tab"]',
    'input:not([type="hidden"]):not([disabled])',
    'textarea:not([disabled])',
    '[tabindex]:not([tabindex="-1"])'
  ].join(',');

  let focusedEl = null;
  let savedOutline = '';
  let savedOutlineOffset = '';
  let savedShadow = '';
  let rafId = null;
  let prevButtons = [];
  let lastDir = '';
  let lastDirAt = 0;
  let dirRepeatStarted = false;
  let hintBar = null;
  let hintVisible = true;
  let padSeen = false;

  let cursorEl = null;
  let cursorVisible = false;
  let cursorX = Math.round((window.innerWidth || 1280) / 2);
  let cursorY = Math.round((window.innerHeight || 800) / 2);
  let lastCursorMoveTs = 0;
  let lastSyntheticMoveTs = 0;
  let lastScrollTs = 0;
  let lastClickTs = 0;
  let lastClickX = 0;
  let lastClickY = 0;

  function hasCdpBinding() {
    return typeof window.__commhubCdpInput === 'function';
  }

  function sendCdpInput(payload) {
    if (!hasCdpBinding()) return false;
    try {
      window.__commhubCdpInput(JSON.stringify(payload));
      return true;
    } catch {
      return false;
    }
  }

  function ensureCursorEl() {
    if (cursorEl && cursorEl.parentNode) return cursorEl;
    const el = document.createElement('div');
    el.id = 'commhub-sp-cursor';
    el.style.position = 'fixed';
    el.style.left = cursorX + 'px';
    el.style.top = cursorY + 'px';
    el.style.width = '22px';
    el.style.height = '22px';
    el.style.zIndex = '2147483647';
    el.style.pointerEvents = 'none';
    el.style.display = 'none';
    el.style.filter = 'drop-shadow(0 2px 4px rgba(0, 0, 0, 0.7))';
    el.innerHTML = '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M4 3L20 11.2L12.6 13.1L10.4 20.5L4 3Z" fill="#1DB954" stroke="#FFFFFF" stroke-width="1.8" stroke-linejoin="round"/></svg>';
    if (document.body) {
      document.body.appendChild(el);
    }
    cursorEl = el;
    return el;
  }

  function ensureHintBar() {
    if (hintBar && hintBar.parentNode) return hintBar;
    const bar = document.createElement('div');
    bar.setAttribute('data-commhub-gp-hint', '1');
    bar.style.position = 'fixed';
    bar.style.left = '50%';
    bar.style.bottom = '10px';
    bar.style.transform = 'translateX(-50%)';
    bar.style.zIndex = '2147483646';
    bar.style.padding = '5px 14px';
    bar.style.borderRadius = '999px';
    bar.style.background = 'rgba(18, 18, 24, 0.90)';
    bar.style.border = '1px solid rgba(29, 185, 84, 0.65)';
    bar.style.color = '#f0f0f5';
    bar.style.fontFamily = 'system-ui, sans-serif';
    bar.style.fontSize = '12px';
    bar.style.fontWeight = '600';
    bar.style.letterSpacing = '0.2px';
    bar.style.pointerEvents = 'none';
    bar.style.boxShadow = '0 4px 16px rgba(0, 0, 0, 0.45)';
    bar.style.whiteSpace = 'nowrap';
    bar.textContent = '🎮 Pad CommHub podpięty — naciśnij przycisk lub rusz prawym drążkiem/panelem (Select = ukryj)';
    if (document.body) {
      document.body.appendChild(bar);
    }
    hintBar = bar;
    return bar;
  }

  function updateHintText() {
    const bar = ensureHintBar();
    if (!bar) return;
    if (!padSeen) {
      bar.textContent = '🎮 Pad CommHub podpięty — naciśnij przycisk lub rusz prawym drążkiem/panelem (Select = ukryj)';
    } else if (cursorVisible) {
      bar.textContent = '🖱️ Kursor: Prawy drążek/panel Ruch • A/RT LPM • LT PPM • Lewy Y Przewiń • Y Play • X Klawiatura/Szukaj';
    } else {
      bar.textContent = '🎮 Pad: D-Pad Nawigacja • Prawy drążek Kursor • A Wybierz • Y Play • LB/RB Utwór • X Szukaj • B Wstecz';
    }
  }

  function updateHintVisibility() {
    const bar = ensureHintBar();
    if (!bar) return;
    updateHintText();
    bar.style.display = hintVisible ? 'block' : 'none';
  }

  function clearFocusVisual() {
    if (!focusedEl) return;
    try {
      focusedEl.style.outline = savedOutline;
      focusedEl.style.outlineOffset = savedOutlineOffset;
      focusedEl.style.boxShadow = savedShadow;
    } catch {}
    focusedEl = null;
  }

  function hideVirtualCursor() {
    if (!cursorVisible) return;
    cursorVisible = false;
    const el = ensureCursorEl();
    if (el) el.style.display = 'none';
    updateHintText();
  }

  function showVirtualCursor() {
    const el = ensureCursorEl();
    if (!el) return;
    const becameVisible = !cursorVisible;
    cursorVisible = true;
    clearFocusVisual();
    el.style.left = Math.round(cursorX) + 'px';
    el.style.top = Math.round(cursorY) + 'px';
    el.style.display = 'block';
    if (becameVisible) updateHintText();
  }

  function setFocusVisual(el) {
    if (!el || el === focusedEl) return;
    hideVirtualCursor();
    clearFocusVisual();
    focusedEl = el;
    try {
      savedOutline = el.style.outline || '';
      savedOutlineOffset = el.style.outlineOffset || '';
      savedShadow = el.style.boxShadow || '';
      el.style.outline = '2px solid #1DB954';
      el.style.outlineOffset = '2px';
      el.style.boxShadow = '0 0 0 4px rgba(29, 185, 84, 0.28)';
      el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    } catch {}
  }

  function isVisible(el) {
    if (!el || !el.getBoundingClientRect) return false;
    const r = el.getBoundingClientRect();
    if (r.width < 12 || r.height < 12) return false;
    if (r.bottom < -40 || r.right < -40 || r.top > window.innerHeight + 40 || r.left > window.innerWidth + 40) {
      return false;
    }
    const cs = window.getComputedStyle(el);
    if (!cs || cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0) return false;
    return true;
  }

  function getActiveOverlay() {
    const overlays = document.querySelectorAll('[role="menu"], [data-testid="context-menu"], [role="dialog"]');
    let top = null;
    for (let i = 0; i < overlays.length; i += 1) {
      const ov = overlays[i];
      if (!isVisible(ov)) continue;
      top = ov;
    }
    return top;
  }

  function getCandidates() {
    const root = getActiveOverlay() || document;
    const list = [];
    const seen = new Set();
    const els = root.querySelectorAll(FOCUS_SEL);
    for (let i = 0; i < els.length; i += 1) {
      const el = els[i];
      if (seen.has(el) || !isVisible(el)) continue;
      seen.add(el);
      const r = el.getBoundingClientRect();
      list.push({ el, rect: r });
    }
    return list;
  }

  function moveFocus(dir) {
    const cands = getCandidates();
    if (cands.length === 0) return;
    const overlay = getActiveOverlay();
    const inScope = focusedEl && focusedEl.isConnected && isVisible(focusedEl) && (!overlay || overlay.contains(focusedEl));
    if (!inScope) {
      const starter = overlay
        ? cands[0]
        : (cands.find((c) => c.rect.left >= 180 && c.rect.top >= 50) || cands[0]);
      setFocusVisual(starter.el);
      return;
    }
    const cur = focusedEl.getBoundingClientRect();
    const cx = cur.left + cur.width / 2;
    const cy = cur.top + cur.height / 2;
    let best = null;
    let bestScore = Infinity;

    for (let i = 0; i < cands.length; i += 1) {
      const item = cands[i];
      if (item.el === focusedEl) continue;
      const r = item.rect;
      const tx = r.left + r.width / 2;
      const ty = r.top + r.height / 2;
      const dx = tx - cx;
      const dy = ty - cy;

      if (dir === 'right' && dx <= 6) continue;
      if (dir === 'left' && dx >= -6) continue;
      if (dir === 'down' && dy <= 6) continue;
      if (dir === 'up' && dy >= -6) continue;

      const primary = dir === 'left' || dir === 'right' ? Math.abs(dx) : Math.abs(dy);
      const ortho = dir === 'left' || dir === 'right' ? Math.abs(dy) : Math.abs(dx);
      const score = primary + ortho * 2.2;
      if (score < bestScore) {
        bestScore = score;
        best = item.el;
      }
    }

    if (best) {
      setFocusVisual(best);
    } else if (dir === 'down' || dir === 'up') {
      scrollNearest(dir === 'down' ? 280 : -280);
    }
  }

  function scrollAtPoint(x, y, dy) {
    let cur = document.elementFromPoint(x, y) || focusedEl || document.body;
    while (cur && cur !== document.documentElement) {
      const cs = window.getComputedStyle(cur);
      if ((cs.overflowY === 'auto' || cs.overflowY === 'scroll') && cur.scrollHeight > cur.clientHeight + 8) {
        cur.scrollTop += dy;
        return true;
      }
      cur = cur.parentElement;
    }
    window.scrollBy(0, dy);
    return true;
  }

  function scrollNearest(dy) {
    if (cursorVisible) {
      if (sendCdpInput({ action: 'wheel', x: cursorX, y: cursorY, deltaX: 0, deltaY: Math.round(dy) })) {
        return;
      }
      scrollAtPoint(cursorX, cursorY, dy);
      return;
    }
    scrollAtPoint(window.innerWidth / 2, window.innerHeight / 2, dy);
  }

  function clickSelector(sel) {
    const el = document.querySelector(sel);
    if (el) {
      el.click();
      return true;
    }
    return false;
  }

  function isEditableElement(el) {
    if (!el || el === document.body || el === document.documentElement) return false;
    if (el.disabled || el.readOnly) return false;
    const tag = (el.tagName || '').toUpperCase();
    if (tag === 'TEXTAREA') return true;
    if (tag === 'INPUT') {
      const type = String(el.type || 'text').toLowerCase();
      return !['checkbox', 'radio', 'button', 'submit', 'reset', 'file', 'range', 'color', 'hidden', 'image'].includes(type);
    }
    return Boolean(el.isContentEditable);
  }

  function dispatchDomMouseMove(x, y) {
    try {
      const target = document.elementFromPoint(x, y) || document.body;
      if (!target) return;
      if (typeof PointerEvent === 'function') {
        target.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, cancelable: true, clientX: x, clientY: y, pointerType: 'mouse' }));
      }
      target.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, cancelable: true, clientX: x, clientY: y }));
    } catch {}
  }

  function clickUnderCursor(rightClick) {
    const x = Math.round(cursorX);
    const y = Math.round(cursorY);
    const now = performance.now();
    lastSyntheticMoveTs = now;

    const target = document.elementFromPoint(x, y);
    if (rightClick) {
      if (sendCdpInput({ action: 'right-click', x, y })) return;
      if (target) {
        target.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 2 }));
      }
      return;
    }

    const row = target && target.closest ? target.closest('[role="row"], [data-testid="tracklist-row"]') : null;
    const insideInteractive = target && target.closest ? target.closest('button, a[href], input, textarea, [role="slider"]') : null;
    const isRapidRepeat = (now - lastClickTs < 350) && Math.hypot(x - lastClickX, y - lastClickY) < 16;
    const clickCount = (isRapidRepeat || (row && !insideInteractive)) ? 2 : 1;
    lastClickTs = now;
    lastClickX = x;
    lastClickY = y;

    if (sendCdpInput({ action: 'click', x, y, clickCount })) return;
    if (target) {
      try { target.click(); } catch {}
      if (clickCount === 2) {
        try {
          target.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true, clientX: x, clientY: y, view: window }));
        } catch {}
      }
    }
  }

  function activateFocused() {
    if (cursorVisible) {
      clickUnderCursor(false);
      return;
    }
    if (!focusedEl || !focusedEl.isConnected) {
      moveFocus('right');
      return;
    }
    if (isEditableElement(focusedEl)) {
      try { focusedEl.focus(); } catch {}
      return;
    }
    const isRow = focusedEl.getAttribute('role') === 'row' || focusedEl.getAttribute('data-testid') === 'tracklist-row';
    if (isRow) {
      const playBtn = focusedEl.querySelector('button[aria-label*="Odtwórz" i], button[aria-label*="Play" i]');
      if (playBtn) {
        try { playBtn.click(); } catch {}
        return;
      }
      const r = focusedEl.getBoundingClientRect();
      const tx = Math.round(r.left + Math.min(r.width / 2, 160));
      const ty = Math.round(r.top + r.height / 2);
      if (sendCdpInput({ action: 'click', x: tx, y: ty, clickCount: 2 })) return;
      try { focusedEl.click(); } catch {}
      try { focusedEl.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true, view: window })); } catch {}
      return;
    }
    try { focusedEl.click(); } catch {}
  }

  function handleBack() {
    const active = document.activeElement;
    if (isEditableElement(active)) {
      try { active.blur(); } catch {}
      return;
    }
    const overlay = getActiveOverlay();
    if (overlay) {
      const closeBtn = overlay.querySelector('button[aria-label*="Close" i], button[aria-label*="Zamknij" i]');
      if (closeBtn) {
        closeBtn.click();
        return;
      }
      if (sendCdpInput({ action: 'key', key: 'Escape' })) return;
      try { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); } catch {}
      return;
    }
    if (clickSelector('[data-testid="top-bar-back-button"]')) return;
    if (sendCdpInput({ action: 'key', key: 'Escape' })) return;
    try {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    } catch {}
    try { history.back(); } catch {}
  }

  function handleXButton() {
    if (isEditableElement(document.activeElement)) {
      sendCdpInput({ action: 'open-keyboard' });
      return;
    }
    focusSearch();
  }

  function focusSearch() {
    const inp = document.querySelector('[data-testid="search-input"], input[role="searchbox"], input[type="search"]');
    if (inp) {
      setFocusVisual(inp);
      try { inp.focus(); } catch {}
      return;
    }
    const navSearch = document.querySelector('a[href="/search"], a[href*="/search"], button[aria-label*="Szukaj" i], button[aria-label*="Search" i]');
    if (navSearch) {
      navSearch.click();
      setTimeout(() => {
        const inp2 = document.querySelector('[data-testid="search-input"], input[role="searchbox"], input[type="search"]');
        if (inp2) {
          setFocusVisual(inp2);
          try { inp2.focus(); } catch {}
        }
      }, 250);
    }
  }

  function accelCursor(axis) {
    const a = Math.abs(axis);
    if (a <= CURSOR_DEADZONE) return 0;
    const norm = (a - CURSOR_DEADZONE) / (1 - CURSOR_DEADZONE);
    const speed = (0.35 * norm + 0.65 * norm * norm) * CURSOR_MAX_STEP;
    return Math.sign(axis) * speed;
  }

  function isInteractive() {
    return !document.hidden && document.hasFocus();
  }

  function stopPolling() {
    if (rafId !== null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
    lastDir = '';
    dirRepeatStarted = false;
  }

  function tick(now) {
    rafId = null;
    if (!isInteractive()) return;

    const pads = navigator.getGamepads ? navigator.getGamepads() : [];
    const pad = Array.prototype.find.call(pads || [], (p) => p && p.connected);
    if (pad) {
      if (!padSeen) {
        padSeen = true;
        updateHintText();
      }
      const btns = pad.buttons || [];
      const justPressed = (idx) => Boolean(btns[idx] && btns[idx].pressed) && !prevButtons[idx];

      // Right Stick / Right Touchpad (gamepad mode): smooth virtual cursor with real CDP hover
      const rx = pad.axes && pad.axes.length > 2 ? pad.axes[2] : 0;
      const ry = pad.axes && pad.axes.length > 3 ? pad.axes[3] : 0;
      const stepX = accelCursor(rx);
      const stepY = accelCursor(ry);
      if (stepX !== 0 || stepY !== 0) {
        cursorX = Math.max(2, Math.min((window.innerWidth || 1280) - 2, cursorX + stepX));
        cursorY = Math.max(2, Math.min((window.innerHeight || 800) - 2, cursorY + stepY));
        showVirtualCursor();
        if (now - lastCursorMoveTs >= 16) {
          lastCursorMoveTs = now;
          lastSyntheticMoveTs = now;
          if (!sendCdpInput({ action: 'move', x: Math.round(cursorX), y: Math.round(cursorY) })) {
            dispatchDomMouseMove(Math.round(cursorX), Math.round(cursorY));
          }
        }
      }

      if (justPressed(0)) activateFocused();
      if (justPressed(1)) handleBack();
      if (justPressed(2)) handleXButton();
      if (justPressed(3)) clickSelector('[data-testid="control-button-playpause"]');
      if (justPressed(4)) clickSelector('[data-testid="control-button-skip-back"]');
      if (justPressed(5)) clickSelector('[data-testid="control-button-skip-forward"]');
      if (justPressed(9)) clickSelector('[data-testid="home-button"], a[href="/"]');
      if (justPressed(8)) {
        hintVisible = !hintVisible;
        updateHintVisibility();
      }

      // RT (7) / R3 (11): LPM when cursor visible; LT (6): PPM when cursor visible
      if (justPressed(7) || justPressed(11)) {
        if (cursorVisible) clickUnderCursor(false);
        else if (justPressed(7)) scrollNearest(220);
      }
      if (justPressed(6)) {
        if (cursorVisible) clickUnderCursor(true);
        else scrollNearest(-220);
      }

      const ax = pad.axes && pad.axes[0] ? pad.axes[0] : 0;
      const ay = pad.axes && pad.axes[1] ? pad.axes[1] : 0;

      // Left Stick Y / Left Touchpad Y scrolls smoothly when virtual cursor is visible
      if (cursorVisible && Math.abs(ay) > SCROLL_DEADZONE) {
        if (now - lastScrollTs >= 36) {
          lastScrollTs = now;
          scrollNearest(ay * 48);
        }
      }

      let dir = '';
      if (btns[12] && btns[12].pressed) dir = 'up';
      else if (btns[13] && btns[13].pressed) dir = 'down';
      else if (btns[14] && btns[14].pressed) dir = 'left';
      else if (btns[15] && btns[15].pressed) dir = 'right';
      else if (!cursorVisible) {
        if (ay < -STICK_DEADZONE) dir = 'up';
        else if (ay > STICK_DEADZONE) dir = 'down';
        else if (ax < -STICK_DEADZONE) dir = 'left';
        else if (ax > STICK_DEADZONE) dir = 'right';
      }

      if (dir) {
        const waitMs = dir !== lastDir ? 0 : (dirRepeatStarted ? REPEAT_INTERVAL_MS : REPEAT_INITIAL_MS);
        if (dir !== lastDir || now - lastDirAt >= waitMs) {
          moveFocus(dir);
          dirRepeatStarted = dir === lastDir;
          lastDir = dir;
          lastDirAt = now;
        }
      } else {
        lastDir = '';
        dirRepeatStarted = false;
      }

      prevButtons = btns.map((b) => Boolean(b && b.pressed));
    }

    rafId = requestAnimationFrame(tick);
  }

  function startPolling() {
    if (rafId !== null || !isInteractive()) return;
    const pads = navigator.getGamepads ? navigator.getGamepads() : [];
    const pad = Array.prototype.find.call(pads || [], (p) => p && p.connected);
    if (pad && pad.buttons) {
      prevButtons = pad.buttons.map((b) => Boolean(b && b.pressed));
    }
    updateHintVisibility();
    rafId = requestAnimationFrame(tick);
  }

  function onRealMouseMove(e) {
    if (performance.now() - lastSyntheticMoveTs < 140) return;
    if (!e || typeof e.clientX !== 'number' || typeof e.clientY !== 'number') return;
    if (Math.hypot(e.clientX - cursorX, e.clientY - cursorY) <= 3) return;
    cursorX = e.clientX;
    cursorY = e.clientY;
    hideVirtualCursor();
    clearFocusVisual();
  }

  window.addEventListener('mousemove', onRealMouseMove, { passive: true });
  window.addEventListener('pointerdown', (e) => {
    if (performance.now() - lastSyntheticMoveTs < 140) return;
    if (e && typeof e.clientX === 'number' && typeof e.clientY === 'number') {
      cursorX = e.clientX;
      cursorY = e.clientY;
    }
    hideVirtualCursor();
    clearFocusVisual();
  }, { passive: true });

  // Edge swipe right from left edge goes back on Steam Deck touchscreen
  let touchStartX = 0;
  let touchStartY = 0;
  window.addEventListener('touchstart', (e) => {
    hideVirtualCursor();
    clearFocusVisual();
    if (e && e.touches && e.touches.length === 1) {
      touchStartX = e.touches[0].clientX;
      touchStartY = e.touches[0].clientY;
    }
  }, { passive: true });
  window.addEventListener('touchend', (e) => {
    if (!e || !e.changedTouches || e.changedTouches.length !== 1) return;
    const dx = e.changedTouches[0].clientX - touchStartX;
    const dy = e.changedTouches[0].clientY - touchStartY;
    if (touchStartX < 48 && dx > 75 && Math.abs(dy) < 55) {
      handleBack();
    }
  }, { passive: true });

  window.addEventListener('wheel', () => {
    if (performance.now() - lastScrollTs < 100) return;
    clearFocusVisual();
  }, { passive: true });

  window.addEventListener('focus', startPolling);
  window.addEventListener('blur', stopPolling);
  window.addEventListener('gamepadconnected', () => {
    try { window.focus(); } catch {}
    startPolling();
  });
  document.addEventListener('visibilitychange', () => {
    if (isInteractive()) startPolling();
    else stopPolling();
  });

  try { window.focus(); } catch {}
  startPolling();
  return 'installed';
})();`;
}

function attachSpotifyCdpSession(wsUrl, {
  timeoutMs = 5000,
  keepAlive = true,
  unrefSocket = false,
  onClose = null
} = {}) {
  return new Promise((resolve, reject) => {
    let parsed;
    try {
      parsed = new URL(wsUrl);
    } catch (err) {
      reject(err);
      return;
    }
    const host = parsed.hostname === 'localhost' ? '127.0.0.1' : parsed.hostname;
    const port = Number(parsed.port) || DEFAULT_CDP_PORT;
    const wsPath = `${parsed.pathname}${parsed.search || ''}`;
    const wsKey = crypto.randomBytes(16).toString('base64');
    const origin = `http://${DEFAULT_CDP_HOST}:${port}`;

    let settled = false;
    let upgraded = false;
    let closed = false;
    let buffer = Buffer.alloc(0);
    let textChunks = [];
    let nextId = 1;
    let evalReqId = -1;

    const sock = net.createConnection({ host, port });
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        closed = true;
        try { sock.destroy(); } catch {}
        reject(new Error('CDP WebSocket timeout'));
      }
    }, timeoutMs);

    function sendCdp(method, params = {}) {
      if (closed) return -1;
      const id = nextId++;
      const frame = encodeWsTextFrame(JSON.stringify({ id, method, params }));
      try {
        sock.write(frame);
      } catch {}
      return id;
    }

    function closeSession() {
      if (closed) return;
      closed = true;
      clearTimeout(timer);
      try { sock.destroy(); } catch {}
    }

    function handleClosed(reason) {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(new Error(reason || 'CDP WebSocket closed before response'));
      }
      if (!closed) {
        closed = true;
      }
      if (typeof onClose === 'function') {
        try { onClose(reason || 'closed'); } catch {}
      }
    }

    sock.on('error', (err) => handleClosed((err && err.message) || 'CDP socket error'));
    sock.on('close', () => handleClosed('CDP socket closed'));

    sock.on('connect', () => {
      const headers = [
        `GET ${wsPath} HTTP/1.1`,
        `Host: ${host}:${port}`,
        'Upgrade: websocket',
        'Connection: Upgrade',
        `Origin: ${origin}`,
        `Sec-WebSocket-Key: ${wsKey}`,
        'Sec-WebSocket-Version: 13',
        '',
        ''
      ].join('\r\n');
      sock.write(headers);
    });

    sock.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      if (!upgraded) {
        const sepIdx = buffer.indexOf('\r\n\r\n');
        if (sepIdx === -1) return;
        const head = buffer.subarray(0, sepIdx).toString('ascii');
        if (!/^HTTP\/1\.1\s+101\b/i.test(head)) {
          handleClosed(`CDP WebSocket upgrade failed: ${head.split('\r\n')[0] || 'unknown'}`);
          return;
        }
        upgraded = true;
        buffer = buffer.subarray(sepIdx + 4);
        if (keepAlive) {
          sendCdp('Runtime.enable');
          sendCdp('Runtime.addBinding', { name: '__commhubCdpInput' });
        }
        evalReqId = sendCdp('Runtime.evaluate', {
          expression: buildSpotifyGamepadScript(),
          returnByValue: true,
          awaitPromise: false
        });
      }

      const decoded = decodeWsFrames(buffer);
      buffer = decoded.remainder;
      for (const frame of decoded.frames) {
        if (frame.opcode === 0x09) {
          try { sock.write(encodeWsPongFrame(frame.payload)); } catch {}
          continue;
        }
        if (frame.opcode === 0x08) {
          closeSession();
          handleClosed('CDP WebSocket close frame');
          return;
        }
        if (frame.opcode === 0x01) {
          textChunks = [frame.payload];
        } else if (frame.opcode === 0x00 && textChunks.length > 0) {
          textChunks.push(frame.payload);
        } else {
          continue;
        }
        if (!frame.fin) continue;
        const text = Buffer.concat(textChunks).toString('utf8');
        textChunks = [];
        let json = null;
        try {
          json = JSON.parse(text);
        } catch {
          continue;
        }

        if (json && json.method === 'Runtime.bindingCalled' && json.params && json.params.name === '__commhubCdpInput') {
          let data = null;
          try {
            data = JSON.parse(String(json.params.payload || '{}'));
          } catch {}
          if (data && data.action === 'open-keyboard') {
            openSteamKeyboardOnHost();
          } else if (data) {
            const cmds = buildCdpInputCommands(data);
            for (const c of cmds) {
              sendCdp(c.method, c.params);
            }
          }
          continue;
        }

        if (json && json.id === evalReqId && !settled) {
          settled = true;
          clearTimeout(timer);
          if (json.error) {
            closeSession();
            reject(new Error(json.error.message || 'CDP evaluate error'));
            return;
          }
          const val = json.result && json.result.result ? json.result.result.value : 'ok';
          if (!keepAlive) {
            closeSession();
          } else if (unrefSocket && typeof sock.unref === 'function') {
            sock.unref();
          }
          resolve({
            ok: true,
            injected: true,
            status: String(val || 'ok'),
            trustedInput: Boolean(keepAlive),
            close: closeSession
          });
        }
      }
    });
  });
}

async function isCdpAvailable({ host = DEFAULT_CDP_HOST, port = DEFAULT_CDP_PORT, timeoutMs = 800 } = {}) {
  try {
    const res = await httpGetText(host, port, '/json/list', timeoutMs);
    return res.status === 200 && Boolean(parseCdpTargets(res.body));
  } catch {
    return false;
  }
}

async function waitAndAttachCdp({
  host = DEFAULT_CDP_HOST,
  port = DEFAULT_CDP_PORT,
  waitMs = 15000,
  pollMs = 700,
  keepAlive = true,
  unrefSocket = false,
  onClose = null
} = {}) {
  const deadline = Date.now() + Math.max(500, Number(waitMs) || 15000);
  let lastError = 'Spotify CDP endpoint unavailable';

  while (Date.now() < deadline) {
    try {
      const res = await httpGetText(host, port, '/json/list', 1200);
      if (res.status === 200) {
        const target = parseCdpTargets(res.body);
        if (target && target.webSocketDebuggerUrl) {
          const sess = await attachSpotifyCdpSession(target.webSocketDebuggerUrl, {
            timeoutMs: 5000,
            keepAlive,
            unrefSocket,
            onClose
          });
          return {
            ...sess,
            targetTitle: String(target.title || ''),
            targetUrl: String(target.url || '')
          };
        }
        lastError = 'Oczekiwanie na stronę Spotify CEF...';
      }
    } catch (err) {
      lastError = (err && err.message) || 'CDP error';
    }
    await new Promise((r) => setTimeout(r, pollMs));
  }

  return { ok: false, injected: false, error: lastError };
}

async function injectGamepadIntoSpotify({
  host = DEFAULT_CDP_HOST,
  port = DEFAULT_CDP_PORT,
  waitMs = 15000,
  pollMs = 700
} = {}) {
  const res = await waitAndAttachCdp({ host, port, waitMs, pollMs, keepAlive: false });
  if (res.ok) {
    logBridgeEvent(`injected (${res.status}) into "${res.targetTitle || res.targetUrl || 'Spotify'}" on port ${port}`);
  } else {
    logBridgeEvent(`failed after ${waitMs}ms on port ${port}: ${res.error}`);
  }
  return res;
}

async function startSpotifyGamepadDaemon({
  host = DEFAULT_CDP_HOST,
  port = DEFAULT_CDP_PORT,
  waitMs = 35000,
  pollMs = 700,
  unrefSocket = false
} = {}) {
  const existing = activeDaemonsByPort.get(port);
  if (existing && !existing.stopped) {
    return { ok: true, injected: true, status: 'daemon_already_active', trustedInput: true, done: existing.done };
  }

  let resolveDone = null;
  const done = new Promise((r) => { resolveDone = r; });
  const state = { stopped: false, session: null, done };
  activeDaemonsByPort.set(port, state);

  const finishDaemon = () => {
    if (state.stopped) return;
    state.stopped = true;
    activeDaemonsByPort.delete(port);
    if (resolveDone) resolveDone();
  };

  const attachLoop = async (currentWaitMs) => {
    if (state.stopped) return { ok: false, injected: false, error: 'stopped' };
    const res = await waitAndAttachCdp({
      host,
      port,
      waitMs: currentWaitMs,
      pollMs,
      keepAlive: true,
      unrefSocket,
      onClose: (reason) => {
        if (state.stopped) return;
        logBridgeEvent(`daemon disconnected (${reason}) on port ${port}; checking Spotify...`);
        const retryTimer = setTimeout(async () => {
          if (state.stopped) return;
          const stillUp = await isCdpAvailable({ host, port, timeoutMs: 900 });
          if (stillUp) {
            attachLoop(8000).catch(() => finishDaemon());
          } else {
            logBridgeEvent(`daemon exiting: Spotify closed on port ${port}`);
            finishDaemon();
          }
        }, 1200);
        if (unrefSocket && typeof retryTimer.unref === 'function') {
          retryTimer.unref();
        }
      }
    });
    if (res.ok) {
      state.session = res;
      logBridgeEvent(`daemon attached (trustedInput=${res.trustedInput}, status=${res.status}) into "${res.targetTitle || res.targetUrl || 'Spotify'}" on port ${port}`);
    } else {
      logBridgeEvent(`daemon failed after ${currentWaitMs}ms on port ${port}: ${res.error}`);
      finishDaemon();
    }
    return res;
  };

  const first = await attachLoop(waitMs);
  return { ...first, done };
}

if (require.main === module) {
  const args = process.argv.slice(2);
  let port = DEFAULT_CDP_PORT;
  let waitMs = 20000;
  let daemonMode = false;
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--port' && args[i + 1]) {
      port = Number.parseInt(args[i + 1], 10) || DEFAULT_CDP_PORT;
      i += 1;
    } else if (args[i] === '--wait' && args[i + 1]) {
      waitMs = Number.parseInt(args[i + 1], 10) || 20000;
      i += 1;
    } else if (args[i] === '--daemon') {
      daemonMode = true;
    }
  }

  if (daemonMode) {
    startSpotifyGamepadDaemon({ port, waitMs, unrefSocket: false })
      .then(async (res) => {
        if (res.ok) {
          console.log(`[CommHub Spotify Gamepad] daemon active (${res.targetTitle || res.targetUrl || 'Spotify'})`);
          await res.done;
          process.exit(0);
        } else {
          console.error(`[CommHub Spotify Gamepad] ${res.error}`);
          process.exit(1);
        }
      })
      .catch((err) => {
        console.error('[CommHub Spotify Gamepad] Error:', err && err.message ? err.message : err);
        process.exit(1);
      });
  } else {
    injectGamepadIntoSpotify({ port, waitMs })
      .then((res) => {
        if (res.ok) {
          console.log(`[CommHub Spotify Gamepad] ${res.status} (${res.targetTitle || res.targetUrl || 'Spotify'})`);
          process.exit(0);
        } else {
          console.error(`[CommHub Spotify Gamepad] ${res.error}`);
          process.exit(1);
        }
      })
      .catch((err) => {
        console.error('[CommHub Spotify Gamepad] Error:', err && err.message ? err.message : err);
        process.exit(1);
      });
  }
}

module.exports = {
  DEFAULT_CDP_HOST,
  DEFAULT_CDP_PORT,
  BRIDGE_LOG_PATH,
  logBridgeEvent,
  readBridgeLogTail,
  isSteamKeyboardEnv,
  openSteamKeyboardOnHost,
  buildCdpInputCommands,
  parseCdpTargets,
  encodeWsTextFrame,
  encodeWsPongFrame,
  decodeWsFrames,
  buildSpotifyGamepadScript,
  attachSpotifyCdpSession,
  startSpotifyGamepadDaemon,
  isCdpAvailable,
  injectGamepadIntoSpotify
};
