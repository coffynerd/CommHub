'use strict';

const { ipcRenderer, webFrame } = require('electron');

const serviceInfo = ipcRenderer.sendSync('service:identify-sync') || {
  id: 'unknown',
  name: 'Messenger',
  type: 'generic',
  url: ''
};

function generateBridgeToken() {
  try {
    if (globalThis.crypto && typeof globalThis.crypto.getRandomValues === 'function') {
      const bytes = new Uint8Array(16);
      globalThis.crypto.getRandomValues(bytes);
      return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    }
  } catch {}
  return `${Date.now().toString(16)}${Math.random().toString(16).slice(2)}`;
}

const bridgeToken = generateBridgeToken();
const avatarDataCache = new Map();

function sleepMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isIgnoredAvatarUrl(url) {
  if (!url || typeof url !== 'string') return true;
  if (/emoji\.php|rsrc\.php|static\.xx\.fbcdn\.net\/images\/emoji/i.test(url)) return true;
  if (url.startsWith('data:image/svg+xml')) return true;
  return false;
}

function imageElementToDataUrl(img) {
  try {
    if (!img || !img.src || isIgnoredAvatarUrl(img.src)) return null;
    const src = img.src;
    if (src.startsWith('data:image/')) return src;
    if (avatarDataCache.has(src)) return avatarDataCache.get(src);
    if (!img.complete || img.naturalWidth < 24 || img.naturalHeight < 24) return null;

    const canvas = document.createElement('canvas');
    canvas.width = 64;
    canvas.height = 64;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, 0, 0, 64, 64);
    const dataUrl = canvas.toDataURL('image/png');
    if (avatarDataCache.size > 200) {
      const firstKey = avatarDataCache.keys().next().value;
      avatarDataCache.delete(firstKey);
    }
    avatarDataCache.set(src, dataUrl);
    return dataUrl;
  } catch {
    return null;
  }
}

const sentAvatarSrcCache = new Set();

function extractBestAvatar(container) {
  if (!container) return { avatarDataUrl: null, avatarSrc: null };
  let bestArea = 0;
  let bestDataUrl = null;
  let bestSrc = null;

  const imgs = container.querySelectorAll('img');
  for (const img of imgs) {
    const src = img.currentSrc || img.src || '';
    if (isIgnoredAvatarUrl(src)) continue;
    const rect = img.getBoundingClientRect();
    const w = rect.width || img.naturalWidth || 0;
    const h = rect.height || img.naturalHeight || 0;
    if (w < 26 || h < 26) continue;
    const area = w * h;
    if (area > bestArea) {
      bestArea = area;
      if (src && sentAvatarSrcCache.has(src)) {
        bestDataUrl = null;
      } else {
        bestDataUrl = imageElementToDataUrl(img);
        if (src && bestDataUrl) {
          if (sentAvatarSrcCache.size >= 250) {
            const oldest = sentAvatarSrcCache.values().next().value;
            sentAvatarSrcCache.delete(oldest);
          }
          sentAvatarSrcCache.add(src);
        }
      }
      bestSrc = /^https?:\/\//i.test(src) ? src : null;
    }
  }

  const svgImgs = container.querySelectorAll('svg image, image');
  for (const svgImg of svgImgs) {
    const href =
      svgImg.getAttribute('href') ||
      svgImg.getAttribute('xlink:href') ||
      (svgImg.href && svgImg.href.baseVal) ||
      '';
    if (isIgnoredAvatarUrl(href)) continue;
    const rect = svgImg.getBoundingClientRect();
    const w = rect.width || Number.parseFloat(svgImg.getAttribute('width') || '0') || 0;
    const h = rect.height || Number.parseFloat(svgImg.getAttribute('height') || '0') || 0;
    if (w < 26 || h < 26) continue;
    const area = w * h;
    if (area >= bestArea) {
      bestArea = area;
      if (href.startsWith('data:image/')) {
        bestDataUrl = href;
      } else if (/^https?:\/\//i.test(href)) {
        bestSrc = href;
      }
    }
  }

  return { avatarDataUrl: bestDataUrl, avatarSrc: bestSrc };
}

function injectMainWorldNotificationBridge() {
  const code = `
    (function() {
      const TOKEN = ${JSON.stringify(bridgeToken)};
      if (window.__commhubBridgeInstalled) return;
      window.__commhubBridgeInstalled = true;

      const notifMap = new Map();
      let seq = 0;

      function imgUrlToDataUrl(url) {
        return new Promise((resolve) => {
          if (!url || typeof url !== 'string') { resolve(null); return; }
          if (url.startsWith('data:image/')) { resolve(url); return; }
          try {
            const img = new Image();
            if (!url.startsWith('blob:') && !url.startsWith(window.location.origin)) {
              img.crossOrigin = 'anonymous';
            }
            const timer = setTimeout(() => resolve(null), 1500);
            img.onload = () => {
              clearTimeout(timer);
              try {
                const c = document.createElement('canvas');
                c.width = 96;
                c.height = 96;
                const ctx = c.getContext('2d');
                ctx.drawImage(img, 0, 0, 96, 96);
                resolve(c.toDataURL('image/png'));
              } catch {
                resolve(null);
              }
            };
            img.onerror = () => {
              clearTimeout(timer);
              resolve(null);
            };
            img.src = url;
          } catch {
            resolve(null);
          }
        });
      }

      function dispatchCaptured(notifId, title, options, instance) {
        if (instance) {
          notifMap.set(notifId, instance);
          if (notifMap.size > 100) {
            const oldest = notifMap.keys().next().value;
            notifMap.delete(oldest);
          }
        }
        const opts = options || {};
        const rawIcon = typeof (opts.icon || opts.image) === 'string' ? (opts.icon || opts.image) : '';
        const iconUrl = /^https?:\/\//i.test(rawIcon) ? rawIcon : null;
        imgUrlToDataUrl(rawIcon).then((iconDataUrl) => {
          window.postMessage({
            __commhubBridge: TOKEN,
            kind: 'notification',
            payload: {
              notifId,
              title: String(title || ''),
              body: String(opts.body || ''),
              tag: String(opts.tag || ''),
              iconDataUrl,
              iconUrl,
              timestamp: Date.now()
            }
          }, '*');
        });
      }

      const NativeNotification = window.Notification;

      class CommHubNotification {
        constructor(title, options = {}) {
          this.title = String(title || '');
          this.body = String(options.body || '');
          this.icon = options.icon || '';
          this.tag = options.tag || '';
          this.data = options.data;
          this.onclick = null;
          this.onclose = null;
          this.onerror = null;
          this.onshow = null;
          this._listeners = new Map();
          this._id = 'n_' + Date.now() + '_' + (++seq);

          dispatchCaptured(this._id, this.title, options, this);

          setTimeout(() => {
            if (typeof this.onshow === 'function') {
              try { this.onshow(new Event('show')); } catch {}
            }
            const showListeners = this._listeners.get('show');
            if (showListeners) {
              for (const fn of showListeners) {
                try { fn.call(this, new Event('show')); } catch {}
              }
            }
          }, 0);
        }

        addEventListener(type, fn) {
          if (typeof fn !== 'function') return;
          if (!this._listeners.has(type)) this._listeners.set(type, new Set());
          this._listeners.get(type).add(fn);
        }

        removeEventListener(type, fn) {
          const set = this._listeners.get(type);
          if (set) set.delete(fn);
        }

        dispatchEvent(ev) {
          if (!ev || !ev.type) return true;
          const prop = this['on' + ev.type];
          if (typeof prop === 'function') {
            try { prop.call(this, ev); } catch {}
          }
          const set = this._listeners.get(ev.type);
          if (set) {
            for (const fn of set) {
              try { fn.call(this, ev); } catch {}
            }
          }
          return true;
        }

        close() {
          if (typeof this.onclose === 'function') {
            try { this.onclose(new Event('close')); } catch {}
          }
        }

        static get permission() { return 'granted'; }
        static get maxActions() { return NativeNotification && NativeNotification.maxActions ? NativeNotification.maxActions : 2; }
        static requestPermission(cb) {
          if (typeof cb === 'function') {
            try { cb('granted'); } catch {}
          }
          return Promise.resolve('granted');
        }
      }

      try {
        Object.defineProperty(window, 'Notification', {
          value: CommHubNotification,
          writable: true,
          configurable: true
        });
      } catch {
        window.Notification = CommHubNotification;
      }

      if (window.ServiceWorkerRegistration && ServiceWorkerRegistration.prototype) {
        const origShow = ServiceWorkerRegistration.prototype.showNotification;
        ServiceWorkerRegistration.prototype.showNotification = function(title, options = {}) {
          const id = 'sw_' + Date.now() + '_' + (++seq);
          dispatchCaptured(id, title, options, null);
          if (typeof origShow === 'function') {
            return Promise.resolve();
          }
          return Promise.resolve();
        };
      }

      // Electron lacks Chrome's WebAuthn Passkey dialog UI; hide PublicKeyCredential and fail fast on publicKey requests
      try {
        Object.defineProperty(window, 'PublicKeyCredential', {
          value: undefined,
          writable: true,
          configurable: true
        });
      } catch {
        try { window.PublicKeyCredential = undefined; } catch {}
      }
      if (navigator.credentials) {
        try {
          const origGet = typeof navigator.credentials.get === 'function'
            ? navigator.credentials.get.bind(navigator.credentials)
            : null;
          const origCreate = typeof navigator.credentials.create === 'function'
            ? navigator.credentials.create.bind(navigator.credentials)
            : null;
          navigator.credentials.get = function(options) {
            if (options && options.publicKey) {
              return Promise.reject(new DOMException('WebAuthn passkeys are not supported in Electron', 'NotAllowedError'));
            }
            return origGet ? origGet(options) : Promise.resolve(null);
          };
          navigator.credentials.create = function(options) {
            if (options && options.publicKey) {
              return Promise.reject(new DOMException('WebAuthn passkeys are not supported in Electron', 'NotAllowedError'));
            }
            return origCreate ? origCreate(options) : Promise.resolve(null);
          };
        } catch {}
      }

      // Hidden-window hydration shim: Meta Comet (Messenger) & WhatsApp Web stall on splash
      // when BrowserWindow starts hidden (show: false) because visibilityState is 'hidden'
      // and Chromium stops BeginMainFrame (requestAnimationFrame never fires).
      const hiddenDesc =
        Object.getOwnPropertyDescriptor(Document.prototype, 'hidden') ||
        Object.getOwnPropertyDescriptor(document, 'hidden');
      const visDesc =
        Object.getOwnPropertyDescriptor(Document.prototype, 'visibilityState') ||
        Object.getOwnPropertyDescriptor(document, 'visibilityState');
      const nativeHiddenGet = hiddenDesc && typeof hiddenDesc.get === 'function' ? hiddenDesc.get : null;
      const nativeVisGet = visDesc && typeof visDesc.get === 'function' ? visDesc.get : null;

      let commhubHydrated = false;
      let commhubLowPower = ${JSON.stringify(Boolean(serviceInfo.lowPower))};
      let commhubVoiceActive = ${JSON.stringify(Boolean(serviceInfo.voiceActive))};
      const bootTs = Date.now();
      let boostUntil = 0;
      let visChangeTimer = null;

      function getNativeHidden() {
        try {
          if (nativeHiddenGet) return Boolean(nativeHiddenGet.call(document));
        } catch {}
        return false;
      }

      function getNativeVis() {
        try {
          if (nativeVisGet) return String(nativeVisGet.call(document));
        } catch {}
        return 'visible';
      }

      function shouldSpoofVisible() {
        return !commhubHydrated && getNativeHidden() && (Date.now() - bootTs) < 180000;
      }

      try {
        Object.defineProperty(Document.prototype, 'hidden', {
          configurable: true,
          get: function() { return shouldSpoofVisible() ? false : getNativeHidden(); }
        });
      } catch {
        try {
          Object.defineProperty(document, 'hidden', {
            configurable: true,
            get: function() { return shouldSpoofVisible() ? false : getNativeHidden(); }
          });
        } catch {}
      }

      try {
        Object.defineProperty(Document.prototype, 'visibilityState', {
          configurable: true,
          get: function() { return shouldSpoofVisible() ? 'visible' : getNativeVis(); }
        });
      } catch {
        try {
          Object.defineProperty(document, 'visibilityState', {
            configurable: true,
            get: function() { return shouldSpoofVisible() ? 'visible' : getNativeVis(); }
          });
        } catch {}
      }

      const nativeRAF = typeof window.requestAnimationFrame === 'function' ? window.requestAnimationFrame.bind(window) : null;
      const nativeCAF = typeof window.cancelAnimationFrame === 'function' ? window.cancelAnimationFrame.bind(window) : null;
      let rafSeq = 1;
      const rafEntries = new Map();

      function commhubRAF(cb) {
        if (typeof cb !== 'function') return 0;
        const id = rafSeq++;
        const entry = { done: false, nativeId: 0, timerId: 0 };
        const run = (ts) => {
          if (entry.done) return;
          entry.done = true;
          rafEntries.delete(id);
          if (entry.nativeId && nativeCAF) {
            try { nativeCAF(entry.nativeId); } catch {}
          }
          if (entry.timerId) {
            clearTimeout(entry.timerId);
            entry.timerId = 0;
          }
          const perfTs = (typeof ts === 'number' && ts >= 0)
            ? ts
            : ((typeof performance !== 'undefined' && typeof performance.now === 'function') ? performance.now() : Date.now());
          cb(perfTs);
        };
        rafEntries.set(id, entry);
        if (nativeRAF) {
          try {
            entry.nativeId = nativeRAF(run);
          } catch {
            entry.nativeId = 0;
          }
        }
        if (!nativeRAF || getNativeHidden()) {
          const delay = (!commhubHydrated || Date.now() < boostUntil || commhubVoiceActive || !commhubLowPower) ? 33 : 250;
          entry.timerId = setTimeout(() => run(), delay);
        }
        return id;
      }

      function commhubCAF(id) {
        const entry = rafEntries.get(id);
        if (!entry) {
          if (nativeCAF) {
            try { nativeCAF(id); } catch {}
          }
          return;
        }
        entry.done = true;
        rafEntries.delete(id);
        if (entry.nativeId && nativeCAF) {
          try { nativeCAF(entry.nativeId); } catch {}
        }
        if (entry.timerId) {
          clearTimeout(entry.timerId);
          entry.timerId = 0;
        }
      }

      try {
        Object.defineProperty(window, 'requestAnimationFrame', {
          value: commhubRAF,
          writable: true,
          configurable: true
        });
      } catch {
        try { window.requestAnimationFrame = commhubRAF; } catch {}
      }
      try {
        Object.defineProperty(window, 'cancelAnimationFrame', {
          value: commhubCAF,
          writable: true,
          configurable: true
        });
      } catch {
        try { window.cancelAnimationFrame = commhubCAF; } catch {}
      }

      if (typeof window.requestIdleCallback === 'function') {
        const nativeRIC = window.requestIdleCallback.bind(window);
        const nativeCIC = typeof window.cancelIdleCallback === 'function' ? window.cancelIdleCallback.bind(window) : null;
        let ricSeq = 1;
        const ricEntries = new Map();

        const commhubRIC = function(cb, options) {
          if (typeof cb !== 'function') return 0;
          if (!(getNativeHidden() && (!commhubHydrated || Date.now() < boostUntil || commhubVoiceActive || !commhubLowPower))) {
            return nativeRIC(cb, options);
          }
          const id = ricSeq++;
          const entry = { done: false, nativeId: 0, timerId: 0 };
          const run = (deadline) => {
            if (entry.done) return;
            entry.done = true;
            ricEntries.delete(id);
            if (entry.nativeId && nativeCIC) {
              try { nativeCIC(entry.nativeId); } catch {}
            }
            if (entry.timerId) {
              clearTimeout(entry.timerId);
              entry.timerId = 0;
            }
            cb(deadline || { didTimeout: true, timeRemaining: function() { return 12; } });
          };
          ricEntries.set(id, entry);
          try {
            entry.nativeId = nativeRIC(run, options);
          } catch {
            entry.nativeId = 0;
          }
          entry.timerId = setTimeout(() => run({ didTimeout: true, timeRemaining: function() { return 12; } }), 60);
          return id;
        };

        const commhubCIC = function(id) {
          const entry = ricEntries.get(id);
          if (!entry) {
            if (nativeCIC) {
              try { nativeCIC(id); } catch {}
            }
            return;
          }
          entry.done = true;
          ricEntries.delete(id);
          if (entry.nativeId && nativeCIC) {
            try { nativeCIC(entry.nativeId); } catch {}
          }
          if (entry.timerId) {
            clearTimeout(entry.timerId);
            entry.timerId = 0;
          }
        };

        try {
          Object.defineProperty(window, 'requestIdleCallback', {
            value: commhubRIC,
            writable: true,
            configurable: true
          });
        } catch {
          try { window.requestIdleCallback = commhubRIC; } catch {}
        }
        try {
          Object.defineProperty(window, 'cancelIdleCallback', {
            value: commhubCIC,
            writable: true,
            configurable: true
          });
        } catch {
          try { window.cancelIdleCallback = commhubCIC; } catch {}
        }
      }

      // Gamescope PipeWire -> CSP-safe Blob/ImageBitmap/Canvas getDisplayMedia bridge
      const gamescopeShare = {
        armedUntil: 0,
        active: false,
        canvas: null,
        ctx: null,
        stream: null,
        track: null,
        lastBytes: null,
        lastDrawTs: 0,
        decoding: false,
        pendingBytes: null,
        keepAliveTimer: null,
        width: 1280,
        height: 720,
        fps: 20
      };

      function stopGamescopeCanvasShare(notifyHost) {
        if (gamescopeShare.keepAliveTimer) {
          clearInterval(gamescopeShare.keepAliveTimer);
          gamescopeShare.keepAliveTimer = null;
        }
        const wasActive = gamescopeShare.active;
        gamescopeShare.active = false;
        gamescopeShare.armedUntil = 0;
        gamescopeShare.pendingBytes = null;
        const tr = gamescopeShare.track;
        gamescopeShare.track = null;
        gamescopeShare.stream = null;
        if (tr) {
          try {
            if (tr.__commhubOrigStop) tr.__commhubOrigStop();
            else tr.stop();
          } catch {}
        }
        if (notifyHost && wasActive) {
          window.postMessage({ __commhubBridge: TOKEN, kind: 'gamescope-share-ended' }, '*');
        }
      }

      function decodeAndDrawGamescopeFrame(bytes) {
        if (!bytes || !gamescopeShare.canvas || !gamescopeShare.ctx) return;
        if (gamescopeShare.decoding) {
          gamescopeShare.pendingBytes = bytes;
          return;
        }
        gamescopeShare.decoding = true;
        try {
          const blob = new Blob([bytes], { type: 'image/jpeg' });
          if (typeof createImageBitmap === 'function') {
            createImageBitmap(blob).then((bmp) => {
              try {
                if (gamescopeShare.ctx && gamescopeShare.canvas) {
                  gamescopeShare.ctx.drawImage(bmp, 0, 0, gamescopeShare.width, gamescopeShare.height);
                  gamescopeShare.lastDrawTs = Date.now();
                }
              } catch {}
              try { bmp.close(); } catch {}
              gamescopeShare.decoding = false;
              if (gamescopeShare.pendingBytes) {
                const next = gamescopeShare.pendingBytes;
                gamescopeShare.pendingBytes = null;
                decodeAndDrawGamescopeFrame(next);
              }
            }).catch(() => {
              gamescopeShare.decoding = false;
              gamescopeShare.pendingBytes = null;
            });
            return;
          }
        } catch {}
        gamescopeShare.decoding = false;
      }

      if (navigator.mediaDevices && typeof navigator.mediaDevices.getDisplayMedia === 'function') {
        const origGetDisplayMedia = navigator.mediaDevices.getDisplayMedia.bind(navigator.mediaDevices);
        navigator.mediaDevices.getDisplayMedia = function() {
          if (Date.now() < gamescopeShare.armedUntil) {
            gamescopeShare.armedUntil = 0;
            stopGamescopeCanvasShare(false);
            const canvas = document.createElement('canvas');
            canvas.width = gamescopeShare.width;
            canvas.height = gamescopeShare.height;
            const ctx = canvas.getContext('2d');
            if (ctx) {
              ctx.fillStyle = '#11111b';
              ctx.fillRect(0, 0, canvas.width, canvas.height);
            }
            gamescopeShare.canvas = canvas;
            gamescopeShare.ctx = ctx;
            if (gamescopeShare.lastBytes) {
              decodeAndDrawGamescopeFrame(gamescopeShare.lastBytes);
            }
            const stream = canvas.captureStream(gamescopeShare.fps);
            const track = stream.getVideoTracks()[0] || null;
            gamescopeShare.stream = stream;
            gamescopeShare.track = track;
            gamescopeShare.active = true;
            gamescopeShare.lastDrawTs = Date.now();
            if (track) {
              track.addEventListener('ended', () => {
                stopGamescopeCanvasShare(true);
              });
              const origStop = track.stop.bind(track);
              track.__commhubOrigStop = origStop;
              track.stop = function() {
                origStop();
                stopGamescopeCanvasShare(true);
              };
            }
            gamescopeShare.keepAliveTimer = setInterval(() => {
              if (!gamescopeShare.active) return;
              if (gamescopeShare.lastBytes && Date.now() - gamescopeShare.lastDrawTs > 900) {
                decodeAndDrawGamescopeFrame(gamescopeShare.lastBytes);
              }
            }, 1000);
            return Promise.resolve(stream);
          }
          return origGetDisplayMedia.apply(this, arguments);
        };
      }

      window.addEventListener('message', (event) => {
        if (event.source !== window || !event.data || event.data.__commhubCtrl !== TOKEN) {
          return;
        }
        if (event.data.kind === 'hydrated') {
          const next = Boolean(event.data.value);
          const prev = commhubHydrated;
          commhubHydrated = next;
          if (!next) {
            if (visChangeTimer) {
              clearTimeout(visChangeTimer);
              visChangeTimer = null;
            }
          } else if (!prev && getNativeHidden()) {
            if (visChangeTimer) clearTimeout(visChangeTimer);
            visChangeTimer = setTimeout(() => {
              visChangeTimer = null;
              if (commhubHydrated && getNativeHidden()) {
                try { document.dispatchEvent(new Event('visibilitychange')); } catch {}
              }
            }, 2000);
          }
        } else if (event.data.kind === 'boost') {
          const ms = Math.min(30000, Math.max(1000, Number(event.data.ms) || 5000));
          boostUntil = Math.max(boostUntil, Date.now() + ms);
        } else if (event.data.kind === 'power-mode') {
          if (typeof event.data.lowPower === 'boolean') commhubLowPower = event.data.lowPower;
          if (typeof event.data.voiceActive === 'boolean') commhubVoiceActive = event.data.voiceActive;
        } else if (event.data.kind === 'gamescope-arm') {
          const ttlMs = Math.min(30000, Math.max(3000, Number(event.data.ttlMs) || 15000));
          gamescopeShare.width = Math.max(320, Math.min(1920, Number(event.data.width) || 1280));
          gamescopeShare.height = Math.max(180, Math.min(1080, Number(event.data.height) || 720));
          gamescopeShare.fps = Math.max(5, Math.min(60, Number(event.data.fps) || 20));
          gamescopeShare.armedUntil = Date.now() + ttlMs;
        } else if (event.data.kind === 'gamescope-frame') {
          if (event.data.bytes) {
            gamescopeShare.lastBytes = event.data.bytes;
            if (gamescopeShare.active || Date.now() < gamescopeShare.armedUntil) {
              decodeAndDrawGamescopeFrame(event.data.bytes);
            }
          }
        } else if (event.data.kind === 'gamescope-stop') {
          stopGamescopeCanvasShare(false);
        }
      });

      window.__commhubTriggerNotif = function(notifId) {
        const inst = notifMap.get(notifId);
        if (!inst) return false;
        try {
          window.focus();
          const ev = new Event('click');
          if (typeof inst.onclick === 'function') {
            inst.onclick(ev);
          }
          inst.dispatchEvent(ev);
          return true;
        } catch {
          return false;
        }
      };
    })();
  `;

  webFrame.executeJavaScript(code, true).catch(() => {});
}

window.addEventListener('message', (event) => {
  if (event.source !== window || !event.data || event.data.__commhubBridge !== bridgeToken) {
    return;
  }
  if (event.data.kind === 'gamescope-share-ended') {
    ipcRenderer.send('service:gamescope-share-ended');
    return;
  }
  if (event.data.kind === 'notification' && event.data.payload) {
    ipcRenderer.send('service:notification', {
      service: serviceInfo.id,
      ...event.data.payload
    });
    const txt = `${event.data.payload.title || ''} ${event.data.payload.body || ''}`;
    if (CALL_CONTEXT_RE.test(txt) && !CALL_MISSED_RE.test(txt)) {
      setTimeout(checkAndReportCall, 150);
    }
  }
});

// Inject before page scripts run as soon as document starts
injectMainWorldNotificationBridge();

function parseTitleUnreadCount() {
  const title = document.title || '';
  const m = title.match(/^\s*[\(\[](\d+)[\)\]]/);
  return m ? Number.parseInt(m[1], 10) || 0 : 0;
}

const IGNORED_UI_CHAT_NAME_RE = /^(czaty|czat|chats?|wiadomości|wiadomosci|messages?|wszystkie|all|nieprzeczytane|unread|ulubione|favorites?|skrzynka|inbox|archiwum|archive|prośby|prosby|requests?|marketplace|społeczności|spolecznosci|communities|nowy czat|new chat|przypięte|przypiete|pinned|ostatnie|recent|menu|status|kanały|kanaly|połączenia|polaczenia|calls?)$/i;
const ONLINE_STATUS_RE = /^(?:status:\s*)?(?:aktywn[yae](?:\(a\)|\/a|-a)?\s+teraz|active\s+now|dostępn[yae]|online)$/i;
const IDLE_STATUS_RE = /^(?:status:\s*)?(?:zaraz\s+wracam|idle|away|nieobecn[yae]|aktywn[yae](?:\(a\)|\/a|-a)?\s+\d+\s*(?:sek\.?|s|min\.?|m|godz\.?|g|h|d|dni|tyg\.?|w)\s*temu|active\s+\d+\s*[smhdw]\s*ago)$/i;
const DND_STATUS_RE = /^(?:status:\s*)?(?:nie\s+przeszkadzać|do\s+not\s+disturb|zajęt[yae]|busy)$/i;
const OFFLINE_STATUS_RE = /^(?:status:\s*)?(?:niedostępn[yae]|offline|niewidoczn[yae]|invisible)$/i;
const MESSENGER_META_LINE_RE = /^(?:·|•|\d+\s*(?:sek\.?|s|min\.?|m|godz\.?|g|h|d|dni|tyg\.?|w)|wczoraj|yesterday|dzisiaj|today|\d{1,2}:\d{2}|wyciszon[yae]|muted|nieprzeczytan[yae]|unread)$/i;

function classifyStatusLine(line) {
  const s = String(line || '').trim();
  if (!s) return '';
  if (ONLINE_STATUS_RE.test(s)) return 'online';
  if (IDLE_STATUS_RE.test(s)) return 'idle';
  if (DND_STATUS_RE.test(s)) return 'dnd';
  if (OFFLINE_STATUS_RE.test(s)) return 'offline';
  return '';
}

function parseWhatsAppState() {
  const titleUnread = parseTitleUnreadCount();
  const chats = [];
  let badgeSum = 0;

  const side = document.querySelector('#pane-side, [data-testid="chat-list"], [aria-label*="Lista czatów" i], [aria-label*="Chat list" i]');
  if (side) {
    let rawRows = Array.from(side.querySelectorAll('[role="listitem"]'));
    if (!rawRows.length) rawRows = Array.from(side.querySelectorAll('[role="row"]'));
    if (!rawRows.length) rawRows = Array.from(side.querySelectorAll('[data-testid="cell-frame-container"]'));

    const sortedRows = rawRows
      .map((el) => ({ el, rect: el.getBoundingClientRect() }))
      .filter((item) => item.rect.height > 0 && item.rect.width > 0)
      .sort((a, b) => a.rect.top - b.rect.top);

    const seenNames = new Set();
    for (let i = 0; i < sortedRows.length && chats.length < 30; i += 1) {
      const row = sortedRows[i].el;
      const titleSpans = Array.from(row.querySelectorAll('span[title]'))
        .map((s) => (s.getAttribute('title') || '').trim())
        .filter(Boolean);

      const chatName = titleSpans[0] || '';
      if (!chatName || IGNORED_UI_CHAT_NAME_RE.test(chatName) || seenNames.has(chatName)) continue;
      seenNames.add(chatName);

      const preview = titleSpans.length > 1 ? titleSpans[titleSpans.length - 1] : '';

      let unreadCount = 0;
      const ariaBadges = row.querySelectorAll('span[aria-label], div[aria-label]');
      for (const el of ariaBadges) {
        const al = (el.getAttribute('aria-label') || '').trim();
        if (!/(?:unread|nieprzeczytan)/i.test(al)) continue;
        const um = al.match(/(\d+)\s*(?:unread|nieprzeczytan)/i);
        if (um) {
          unreadCount = Math.max(unreadCount, Number.parseInt(um[1], 10) || 1);
        } else {
          const txtNum = Number.parseInt((el.textContent || '').trim(), 10);
          unreadCount = Math.max(unreadCount, Number.isFinite(txtNum) && txtNum > 0 ? txtNum : 1);
        }
      }

      if (!unreadCount) {
        const badgeEl = row.querySelector('[data-testid="icon-unread-count"]');
        if (badgeEl) {
          const n = Number.parseInt((badgeEl.textContent || '').trim(), 10);
          unreadCount = Number.isFinite(n) && n > 0 ? n : 1;
        }
      }

      if (unreadCount > 0) badgeSum += unreadCount;

      const { avatarDataUrl, avatarSrc } = extractBestAvatar(row);

      chats.push({
        service: serviceInfo.id,
        chatId: chatName,
        chatName,
        preview: preview.slice(0, 120),
        unreadCount,
        listIndex: chats.length,
        avatarDataUrl,
        avatarSrc
      });
    }
  }

  return {
    service: serviceInfo.id,
    unreadCount: Math.max(titleUnread, badgeSum),
    chats
  };
}

function parseMessengerState() {
  const titleUnread = parseTitleUnreadCount();
  const chats = [];
  let unreadChats = 0;

  const rawLinks = Array.from(document.querySelectorAll('a[href*="/t/"]'));
  const sortedLinks = rawLinks
    .map((el) => ({ el, rect: el.getBoundingClientRect() }))
    .filter((item) => item.rect.height >= 28 && item.rect.width >= 110)
    .sort((a, b) => a.rect.top - b.rect.top);

  const seenIds = new Set();

  for (let i = 0; i < sortedLinks.length && chats.length < 30; i += 1) {
    const a = sortedLinks[i].el;
    const href = a.getAttribute('href') || '';
    const pathMatch = href.match(/(\/(?:messages\/)?(?:e2ee\/)?t\/[^/?#]+)/);
    const chatId = pathMatch ? pathMatch[1] : href;
    if (!chatId || /\/t\/?$/.test(chatId) || seenIds.has(chatId)) continue;

    const rawLines = (a.innerText || '')
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);

    let status = '';
    for (const l of rawLines) {
      const cls = classifyStatusLine(l);
      if (cls) {
        status = cls;
        break;
      }
    }

    const textLines = rawLines.filter((l) => !classifyStatusLine(l) && !MESSENGER_META_LINE_RE.test(l));

    let chatName = textLines[0] || '';
    if (!chatName) {
      const ariaRaw = (a.getAttribute('aria-label') || '')
        .replace(/^(?:aktywn[yae](?:\(a\)|\/a|-a)?\s+teraz|active\s+now)\s*[,·•\-–]?\s*/i, '')
        .replace(/\s*[,·•\-–]?\s*(?:aktywn[yae](?:\(a\)|\/a|-a)?\s+teraz|active\s+now)$/i, '')
        .trim();
      chatName = ariaRaw;
    }
    chatName = chatName.trim().slice(0, 60);
    if (!chatName || IGNORED_UI_CHAT_NAME_RE.test(chatName) || classifyStatusLine(chatName)) continue;
    seenIds.add(chatId);

    const preview = (textLines[1] || '').slice(0, 120);

    let isUnread = false;
    const rowContainer = a.closest('[role="row"], [role="listitem"], [role="gridcell"], div') || a;
    if (!status) {
      const stEl = rowContainer.querySelector('[aria-label*="Aktywn" i], [aria-label*="Active now" i]');
      if (stEl) {
        const stAria = (stEl.getAttribute('aria-label') || '').trim();
        status = /teraz|now/i.test(stAria) ? 'online' : 'idle';
      } else {
        const greenDots = rowContainer.querySelectorAll('span, div');
        for (let gd = 0; gd < greenDots.length && gd < 25; gd += 1) {
          const el = greenDots[gd];
          const rect = el.getBoundingClientRect();
          if (rect.width >= 6 && rect.width <= 16 && rect.height >= 6 && rect.height <= 16) {
            const bg = window.getComputedStyle(el).backgroundColor || '';
            if (
              bg === 'rgb(49, 162, 76)' ||
              bg === 'rgb(66, 183, 42)' ||
              bg === 'rgb(33, 192, 99)' ||
              bg === 'rgb(36, 178, 76)'
            ) {
              status = 'online';
              break;
            }
          }
        }
      }
    }
    const aria = ((a.getAttribute('aria-label') || '') + ' ' + (rowContainer.getAttribute('aria-label') || '')).toLowerCase();
    if (/unread|nieprzeczytan|nieprzeczytana|new message/.test(aria)) {
      isUnread = true;
    }
    if (!isUnread) {
      if (rowContainer.querySelector('[aria-label*="unread" i], [aria-label*="nieprzeczytan" i], [aria-label*="Oznacz jako przeczytan" i], [aria-label*="Mark as read" i]')) {
        isUnread = true;
      }
    }
    if (!isUnread && preview) {
      const spans = a.querySelectorAll('span');
      for (const sp of spans) {
        const txt = (sp.textContent || '').trim();
        if (!txt || txt === chatName) continue;
        if (txt === preview || preview.startsWith(txt)) {
          const fw = Number.parseInt(window.getComputedStyle(sp).fontWeight || '400', 10);
          if (fw >= 600) {
            isUnread = true;
            break;
          }
        }
      }
    }
    if (!isUnread) {
      const dots = rowContainer.querySelectorAll('span, div');
      for (let d = 0; d < dots.length && d < 25; d += 1) {
        const el = dots[d];
        const rect = el.getBoundingClientRect();
        if (rect.width >= 6 && rect.width <= 14 && rect.height >= 6 && rect.height <= 14) {
          const bg = window.getComputedStyle(el).backgroundColor || '';
          if (
            bg === 'rgb(0, 132, 255)' ||
            bg === 'rgb(8, 102, 255)' ||
            bg === 'rgb(0, 100, 224)' ||
            bg === 'rgb(10, 124, 255)'
          ) {
            isUnread = true;
            break;
          }
        }
      }
    }

    const unreadCount = isUnread ? 1 : 0;
    if (unreadCount > 0) unreadChats += 1;

    const { avatarDataUrl, avatarSrc } = extractBestAvatar(rowContainer);

    chats.push({
      service: serviceInfo.id,
      chatId,
      chatName,
      preview,
      status,
      unreadCount,
      listIndex: chats.length,
      avatarDataUrl,
      avatarSrc
    });
  }

  return {
    service: serviceInfo.id,
    unreadCount: Math.max(titleUnread, unreadChats),
    chats
  };
}

function parseTeamsState() {
  const titleUnread = parseTitleUnreadCount();
  const chats = [];
  let unreadChats = 0;

  let rawItems = Array.from(document.querySelectorAll('[data-tid="chat-list-item"]'));
  if (!rawItems.length) {
    rawItems = Array.from(document.querySelectorAll('[role="treeitem"], [data-tid="list-item"]'));
  }

  const sortedItems = rawItems
    .map((el) => ({ el, rect: el.getBoundingClientRect() }))
    .filter((item) => item.rect.height > 18 && item.rect.width > 60)
    .sort((a, b) => a.rect.top - b.rect.top);

  const seenKeys = new Set();
  for (let i = 0; i < sortedItems.length && chats.length < 30; i += 1) {
    const item = sortedItems[i].el;
    const titleEl = item.querySelector('[data-tid="chat-list-item-title"], [id^="chat-header-"]');
    const lines = (item.innerText || '')
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l && !/^(\d{1,2}:\d{2}|wczoraj|yesterday|dzisiaj|today)$/i.test(l));

    let chatName = titleEl ? (titleEl.textContent || '').trim() : (lines[0] || '');
    if (!chatName) {
      const aria = (item.getAttribute('aria-label') || '').trim();
      if (aria) chatName = aria.split(',')[0].trim();
    }
    chatName = chatName.slice(0, 60);
    if (!chatName || IGNORED_UI_CHAT_NAME_RE.test(chatName)) continue;

    const chatId =
      item.getAttribute('data-conv-id') ||
      item.getAttribute('data-tid-id') ||
      item.getAttribute('id') ||
      chatName;

    const dedup = chatName.toLowerCase();
    if (seenKeys.has(dedup)) continue;
    seenKeys.add(dedup);

    const prevEl = item.querySelector('[data-tid="chat-list-item-preview"]');
    const preview = (prevEl ? (prevEl.textContent || '').trim() : (lines[1] || '')).slice(0, 120);

    let isUnread = false;
    if (item.getAttribute('data-unread') === 'true') {
      isUnread = true;
    }
    const ariaFull = (item.getAttribute('aria-label') || '').toLowerCase();
    if (!isUnread && /unread|nieprzeczytan/.test(ariaFull)) {
      isUnread = true;
    }
    if (!isUnread && item.querySelector('[data-tid*="unread" i], [aria-label*="unread" i], [aria-label*="nieprzeczytan" i]')) {
      isUnread = true;
    }
    if (!isUnread && prevEl) {
      const fw = Number.parseInt(window.getComputedStyle(prevEl).fontWeight || '400', 10);
      if (fw >= 600) isUnread = true;
    }

    const unreadCount = isUnread ? 1 : 0;
    if (unreadCount > 0) unreadChats += 1;

    const { avatarDataUrl, avatarSrc } = extractBestAvatar(item);

    chats.push({
      service: serviceInfo.id,
      chatId,
      chatName,
      preview,
      unreadCount,
      listIndex: chats.length,
      avatarDataUrl,
      avatarSrc
    });
  }

  return {
    service: serviceInfo.id,
    unreadCount: Math.max(titleUnread, unreadChats),
    chats
  };
}

function cleanDiscordServerName(raw) {
  let s = String(raw || '').trim();
  s = s.replace(/^(?:nieprzeczytane wiadomości|unread messages?|\d+\s+wzmian(?:ka|ki|ek)?|\d+\s+mentions?)[,\s]*/i, '');
  s = s.replace(/^(?:wyciszony|muted)[,\s]*/i, '');
  return s.trim().slice(0, 80);
}

async function readDiscordFiberInfo() {
  try {
    const script = `(() => {
      try {
        const result = { guilds: {}, voiceChannels: {} };
        const getFiber = (el) => {
          if (!el) return null;
          const keys = Object.keys(el);
          for (let i = 0; i < keys.length; i += 1) {
            if (keys[i].startsWith('__reactFiber$') || keys[i].startsWith('__reactInternalInstance$')) {
              return el[keys[i]];
            }
          }
          return null;
        };
        const getProps = (el) => {
          if (!el) return null;
          const keys = Object.keys(el);
          for (let i = 0; i < keys.length; i += 1) {
            if (keys[i].startsWith('__reactProps$')) {
              return el[keys[i]];
            }
          }
          return null;
        };
        const gNodes = document.querySelectorAll('[data-list-item-id^="guildsnav___"]');
        for (let i = 0; i < gNodes.length; i += 1) {
          const el = gNodes[i];
          const gid = (el.getAttribute('data-list-item-id') || '').replace(/^guildsnav___/, '').trim();
          if (!/^\\d+$/.test(gid)) continue;
          let node = getFiber(el);
          for (let hop = 0; node && hop < 10; hop += 1, node = node.return) {
            const p = node.memoizedProps;
            if (p && p.guild && p.guild.name) {
              result.guilds[gid] = String(p.guild.name).slice(0, 80);
              break;
            }
          }
          if (!result.guilds[gid]) {
            const rp = getProps(el);
            if (rp && rp.guild && rp.guild.name) {
              result.guilds[gid] = String(rp.guild.name).slice(0, 80);
            }
          }
        }
        const cNodes = document.querySelectorAll('[data-list-item-id^="channels___"]');
        for (let i = 0; i < cNodes.length; i += 1) {
          const el = cNodes[i];
          const cid = (el.getAttribute('data-list-item-id') || '').replace(/^channels___/, '').trim();
          if (!/^\\d+$/.test(cid)) continue;
          let ch = null;
          let node = getFiber(el);
          for (let hop = 0; node && hop < 12; hop += 1, node = node.return) {
            const p = node.memoizedProps;
            if (p && p.channel && p.channel.id && (p.channel.type === 2 || p.channel.type === 13)) {
              ch = p.channel;
              break;
            }
            if (p && p.channel && String(p.channel.id) === cid && typeof p.channel.type === 'number') {
              if (p.channel.type === 2 || p.channel.type === 13) ch = p.channel;
              break;
            }
          }
          if (!ch) {
            const rp = getProps(el);
            if (rp && rp.channel && (rp.channel.type === 2 || rp.channel.type === 13)) {
              ch = rp.channel;
            }
          }
          if (ch) {
            result.voiceChannels[cid] = {
              id: String(ch.id || cid),
              guildId: String(ch.guild_id || ''),
              name: String(ch.name || '').slice(0, 80),
              type: ch.type
            };
          }
        }
        return result;
      } catch (e) {
        return null;
      }
    })()`;
    return await webFrame.executeJavaScript(script, true);
  } catch {
    return null;
  }
}

function parseDiscordState(fiberInfo = null) {
  let titleUnread = parseTitleUnreadCount();

  const chats = [];
  let unreadChats = 0;

  const rawLinks = Array.from(document.querySelectorAll('a[href*="/channels/@me/"]'));
  const sortedLinks = rawLinks
    .map((el) => ({ el, rect: el.getBoundingClientRect() }))
    .filter((item) => item.rect.height > 16 && item.rect.width > 40)
    .sort((a, b) => a.rect.top - b.rect.top);

  const seenIds = new Set();
  for (let i = 0; i < sortedLinks.length && chats.length < 30; i += 1) {
    const a = sortedLinks[i].el;
    const href = a.getAttribute('href') || '';
    const m = href.match(/(\/channels\/@me\/[^/?#]+)/);
    const chatId = m ? m[1] : href;
    if (!chatId || /\/@me\/?$/.test(chatId) || seenIds.has(chatId)) continue;
    seenIds.add(chatId);

    const nameNode = a.querySelector('[class*="name" i], [class*="title" i]');
    const lines = (a.innerText || '')
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    let chatName = nameNode ? (nameNode.textContent || '').trim() : (lines[0] || '');
    if (!chatName) {
      const aria = (a.getAttribute('aria-label') || '').trim();
      chatName = aria.split(',')[0].trim();
    }
    chatName = chatName.slice(0, 60);
    if (!chatName || IGNORED_UI_CHAT_NAME_RE.test(chatName)) continue;

    const subNode = a.querySelector('[class*="subtext" i], [class*="activity" i]');
    const preview = (subNode ? (subNode.textContent || '').trim() : (lines[1] || '')).slice(0, 120);

    const row = a.closest('li, [role="listitem"], [class*="channel" i]') || a;
    let unreadCount = 0;
    const badgeEl = row.querySelector('[class*="numberBadge" i], [aria-label*="unread" i], [aria-label*="nieprzeczytan" i]');
    if (badgeEl) {
      const br = badgeEl.getBoundingClientRect();
      if (br.width > 0 && br.height > 0) {
        const n = Number.parseInt((badgeEl.textContent || '').trim(), 10);
        unreadCount = Number.isFinite(n) && n > 0 ? n : 1;
      }
    }
    if (unreadCount > 0) unreadChats += unreadCount;

    const { avatarDataUrl, avatarSrc } = extractBestAvatar(row);
    let status = '';
    try {
      const statusParts = [];
      if (row.getAttribute('aria-label')) statusParts.push(row.getAttribute('aria-label'));
      for (const se of row.querySelectorAll('[aria-label]')) {
        const av = se.getAttribute('aria-label');
        if (av) statusParts.push(av);
        if (statusParts.length >= 6) break;
      }
      const statusText = statusParts.join(' ');
      if (/online|dostępn/i.test(statusText)) status = 'online';
      else if (/idle|zaraz wracam/i.test(statusText)) status = 'idle';
      else if (/do not disturb|nie przeszkadzać/i.test(statusText)) status = 'dnd';
      else if (/offline|niewidoczn/i.test(statusText)) status = 'offline';
      if (!status) {
        const rects = row.querySelectorAll('svg rect[fill]');
        for (let ri = 0; ri < rects.length && ri < 12; ri += 1) {
          const fill = String(rects[ri].getAttribute('fill') || '').trim().toLowerCase();
          if (fill === '#23a55a' || fill === '#43b581') { status = 'online'; break; }
          if (fill === '#f0b232' || fill === '#faa61a') { status = 'idle'; break; }
          if (fill === '#f23f43' || fill === '#f04747') { status = 'dnd'; break; }
          if (fill === '#80848e' || fill === '#747f8d') { status = 'offline'; break; }
        }
      }
    } catch {}
    chats.push({
      service: serviceInfo.id,
      chatId,
      chatName,
      preview,
      status,
      unreadCount,
      listIndex: chats.length,
      avatarDataUrl,
      avatarSrc
    });
  }

  const disconnectBtn = findDiscordVoiceButton('leave');
  const muteBtn = findDiscordVoiceButton('mute');
  const deafBtn = findDiscordVoiceButton('deafen');
  const camBtn = findDiscordVoiceButton('camera');
  const stopShareBtn = findDiscordVoiceButton('stop_share');

  let voiceChannel = '';
  let voiceChannelId = '';
  if (disconnectBtn) {
    const connBar = disconnectBtn.closest('[class*="wrapper" i], [class*="container" i], section') || document;
    const chLink = connBar.querySelector('a[href*="/channels/"]');
    if (chLink) {
      voiceChannel = (chLink.textContent || '').trim().slice(0, 40);
      const chHref = chLink.getAttribute('href') || '';
      const idM = chHref.match(/\/channels\/[^/]+\/(\d+)/);
      if (idM) voiceChannelId = idM[1];
    }
  }

  // Current account (bottom-left user panel)
  let currentAccount = null;
  const userPanel = document.querySelector('section[aria-label*="User" i], [class*="panels" i]');
  if (userPanel) {
    const titleNode = userPanel.querySelector('[class*="panelTitleContainer" i], [class*="nameTag" i] [class*="defaultColor" i], [class*="nameTag" i] [class*="title" i], [class*="title" i]');
    const handleNode = userPanel.querySelector('[class*="panelSubtextContainer" i], [class*="subtext" i], [class*="nameTag" i] [class*="subtext" i]');
    const accImg = userPanel.querySelector('img[src*="avatars/"], img[class*="avatar" i]');
    const accName = titleNode ? (titleNode.textContent || '').split('\n')[0].trim().slice(0, 60) : '';
    let accHandle = '';
    if (handleNode) {
      const leaf = handleNode.querySelector('[class*="hovered" i], [class*="default" i], span') || handleNode;
      accHandle = (leaf.textContent || '').split('\n')[0].trim().replace(/(?:Dostępny|Zaraz wracam|Nie przeszkadzać|Niewidoczny|Online|Idle|Do Not Disturb|Invisible)$/i, '').trim().slice(0, 60);
    }
    if (accName) {
      currentAccount = {
        name: accName,
        handle: accHandle || accName,
        avatarUrl: accImg ? (accImg.getAttribute('src') || '') : ''
      };
    }
  }

  // Current guild ID & name
  const pathMatch = (window.location.pathname || '').match(/^\/channels\/(@me|\d+)/);
  const currentGuildId = pathMatch ? pathMatch[1] : '';
  const fiberGuilds = (fiberInfo && fiberInfo.guilds) || {};
  const fiberVcs = (fiberInfo && fiberInfo.voiceChannels) || {};
  let currentGuildName = (currentGuildId && fiberGuilds[currentGuildId]) ? fiberGuilds[currentGuildId] : '';
  if (!currentGuildName && currentGuildId && currentGuildId !== '@me') {
    const hdr = document.querySelector('nav[aria-label] header h1, nav[aria-label] header h2, header h1, header h2, nav[aria-label] header [class*="name" i]');
    if (hdr) {
      currentGuildName = cleanDiscordServerName(hdr.textContent || '');
    }
  }

  // Server rail
  const servers = [];
  const seenGuilds = new Set();
  const guildNodes = Array.from(document.querySelectorAll('[data-list-item-id^="guildsnav___"]'));
  for (const gn of guildNodes) {
    const rawId = gn.getAttribute('data-list-item-id') || '';
    const gid = rawId.replace(/^guildsnav___/, '').trim();
    if (!gid || !/^\d+$/.test(gid) || seenGuilds.has(gid)) continue;
    seenGuilds.add(gid);
    const imgEl = gn.querySelector('img');
    const ariaRaw = (gn.getAttribute('aria-label') || gn.getAttribute('data-dnd-name') || '').trim();
    const cleanedAria = cleanDiscordServerName(ariaRaw);
    const cleanName = (fiberGuilds[gid] || cleanedAria || (imgEl ? cleanDiscordServerName(imgEl.getAttribute('alt') || '') : '') || cleanDiscordServerName(gn.innerText || '') || gid).slice(0, 80);
    const active = gid === currentGuildId || gn.getAttribute('aria-selected') === 'true';
    servers.push({
      guildId: gid,
      name: cleanName,
      iconSrc: imgEl ? (imgEl.getAttribute('src') || '') : '',
      active
    });
  }
  if (!currentGuildName && currentGuildId && currentGuildId !== '@me') {
    const activeSrv = servers.find((s) => s.guildId === currentGuildId);
    if (activeSrv) currentGuildName = activeSrv.name;
  }

  // Voice channels inside current guild sidebar (tag-agnostic: supports <div>, <a>, with or without href)
  const voiceChannels = [];
  if (currentGuildId && currentGuildId !== '@me') {
    const seenCh = new Set();
    const chNodes = Array.from(document.querySelectorAll('[data-list-item-id^="channels___"]'));
    for (const el of chNodes) {
      const rawId = el.getAttribute('data-list-item-id') || '';
      const cid = rawId.replace(/^channels___/, '').trim();
      if (!cid || !/^\d+$/.test(cid) || seenCh.has(cid)) continue;

      const row = el.closest('li, [role="listitem"]') || el.parentElement || el;
      const fvc = fiberVcs[cid] || null;
      const aria = (
        el.getAttribute('aria-label') ||
        (row ? row.getAttribute('aria-label') : '') ||
        ''
      ).trim();
      const hasOpenChatBtn = Boolean(row && row.querySelector('[aria-label*="Otwórz czat" i], [aria-label*="Open Chat" i]'));
      const voiceUserEls = row ? Array.from(row.querySelectorAll('[class*="voiceUser" i], [class*="list_" i] [class*="username" i]')) : [];
      const isVoice = Boolean(fvc) ||
        /voice|głos|stage|scen/i.test(aria) ||
        hasOpenChatBtn ||
        voiceUserEls.length > 0;
      if (!isVoice) continue;

      seenCh.add(cid);
      const nameNode = el.querySelector('[class*="name" i], [class*="title" i]') || (row ? row.querySelector('[class*="name" i]') : null);
      let chName = (fvc && fvc.name) ||
        (row ? (row.getAttribute('data-dnd-name') || '').trim() : '') ||
        (nameNode ? (nameNode.textContent || '').trim() : '') ||
        '';
      if (!chName && aria) {
        chName = aria.replace(/\s*\((?:voice|stage|kanał głosowy|głosowy|scena)[^)]*\)/i, '').split(',')[0].trim();
      }
      if (!chName) {
        chName = ((el.innerText || '').split('\n')[0] || '').trim();
      }
      chName = chName.slice(0, 80);
      if (!chName) continue;

      const users = [];
      for (const vu of voiceUserEls) {
        const uNameEl = vu.querySelector('[class*="username" i]') || vu;
        const uName = (uNameEl.textContent || '').trim().slice(0, 40);
        if (uName && !users.includes(uName)) users.push(uName);
        if (users.length >= 6) break;
      }
      voiceChannels.push({
        id: cid,
        guildId: (fvc && fvc.guildId) || currentGuildId,
        guildName: currentGuildName || currentGuildId,
        name: chName,
        href: `/channels/${(fvc && fvc.guildId) || currentGuildId}/${cid}`,
        usersCount: users.length,
        users
      });
    }

    // Merge any voice channels found in React fiber that were not matched above
    for (const cid of Object.keys(fiberVcs)) {
      if (seenCh.has(cid)) continue;
      const fvc = fiberVcs[cid];
      if (!fvc || !fvc.name) continue;
      const gId = fvc.guildId || currentGuildId;
      if (gId !== currentGuildId) continue;
      seenCh.add(cid);
      voiceChannels.push({
        id: cid,
        guildId: gId,
        guildName: currentGuildName || gId,
        name: fvc.name,
        href: `/channels/${gId}/${cid}`,
        usersCount: 0,
        users: []
      });
    }
  }

  const deafened = readDiscordToggleState(deafBtn, 'deafen');
  const muted = deafened || readDiscordToggleState(muteBtn, 'mute');
  const voiceState = {
    inVoice: Boolean(disconnectBtn),
    voiceChannel,
    voiceChannelId,
    muted,
    deafened,
    camera: readDiscordToggleState(camBtn, 'camera'),
    streaming: Boolean(stopShareBtn),
    currentAccount,
    currentGuildId,
    currentGuildName,
    servers,
    voiceChannels
  };

  return {
    service: serviceInfo.id,
    unreadCount: Math.max(titleUnread, unreadChats),
    chats,
    voiceState
  };
}

// =========================================================================
// INCOMING CALL DETECTION (Discord / Messenger / WhatsApp / MS Teams / Generic)
// Unicode-safe boundaries (/iu) so Polish diacritics (odrzuć, dołącz, połączenie) match!
// =========================================================================
const CALL_ACCEPT_RE = /(?<![\p{L}\p{N}])(odbierz|odbierz rozmowę|odbierz rozmowe|dołącz|dolacz|zaakceptuj|akceptuj|połącz|polacz|accept|answer|join call|dołącz do rozmowy|odbierz połączenie|odbierz z dźwiękiem|odbierz z kamerą|accept with audio|accept with video|call-accept|video-call-accept|phone-accept|call-answer)(?![\p{L}\p{N}])/iu;
const CALL_ACCEPT_STRONG_RE = /(?<![\p{L}\p{N}])(odbierz|odbierz rozmow[ęe]|odbierz połączeni[ea]|odbierz z dźwiękiem|odbierz z kamerą|join call|dołącz do rozmowy|answer call|accept call|accept with audio|accept with video|call-accept|video-call-accept|phone-accept|call-answer)(?![\p{L}\p{N}])/iu;
const CALL_ACCEPT_AUDIO_RE = /(?<![\p{L}\p{N}])(odbierz z dźwiękiem|accept with audio|odbierz głos|answer audio|audio only)(?![\p{L}\p{N}])/iu;
const CALL_REJECT_RE = /(?<![\p{L}\p{N}])(odrzuć|odrzuc|zignoruj|ignoruj|zakończ|zakoncz|rozłącz|rozlacz|zamknij|decline|reject|ignore|zakończ połączenie|odrzuć połączenie|dismiss|hang up|hangup|call-decline|call-reject|decline-call|phone-decline|end-call)(?![\p{L}\p{N}])/iu;
const CALL_REJECT_STRONG_RE = /(?<![\p{L}\p{N}])(odrzuć|odrzuc|odrzuć połączenie|zakończ połączenie|rozłącz|rozlacz|decline|reject|hang up|hangup|call-decline|call-reject|decline-call|phone-decline|end-call)(?![\p{L}\p{N}])/iu;
const CALL_CONTEXT_RE = /(?<![\p{L}\p{N}])(połączenie przychodzące|przychodzące połączenie|rozmowa głosowa|rozmowa wideo|incoming\s+(voice\s+|video\s+)?call|dzwoni|is calling|ringing|połączenie głosowe|połączenie wideo|voice call|video call)(?![\p{L}\p{N}])/iu;
const CALL_MISSED_RE = /(?<![\p{L}\p{N}])(nieodebrane|missed|zakończone|ended|odrzucone|declined|canceled|anulowane)(?![\p{L}\p{N}])/iu;
const MEDIA_VIEWER_LABEL_RE = /(?<![\p{L}\p{N}])(pobierz|download|przekaż|forward|powiększ|pomniejsz|zoom|obróć|rotate|gwiazdka|star|oznacz gwiazdką|przejdź do wiadomości|go to message)(?![\p{L}\p{N}])/iu;

function isMediaViewerContainer(container) {
  if (!container) return false;
  try {
    const viewerSel = '[data-testid*="media-viewer" i], [data-testid*="image-viewer" i], [data-testid*="lightbox" i]';
    if (typeof container.matches === 'function' && container.matches(viewerSel)) return true;
    if (typeof container.closest === 'function' && container.closest(viewerSel)) return true;
    if (typeof container.querySelector === 'function' && container.querySelector(viewerSel)) return true;
    const txt = String(container.innerText || '');
    if (CALL_CONTEXT_RE.test(txt) && !CALL_MISSED_RE.test(txt)) return false;
    const btns = typeof getCallInteractiveElements === 'function' ? getCallInteractiveElements(container) : [];
    for (let i = 0; i < btns.length; i += 1) {
      const lbl = getCallButtonLabel(btns[i]);
      if (lbl && MEDIA_VIEWER_LABEL_RE.test(lbl)) return true;
    }
  } catch {}
  return false;
}
const CALL_CONTAINER_SELECTORS = [
  '[role="dialog"]',
  '[role="alertdialog"]',
  '[data-animate-modal-popup="true"]',
  '[role="region"]',
  '[role="status"]',
  '[data-tid*="call-toast" i]',
  '[data-tid*="incoming-call" i]',
  '[data-testid*="incoming-call" i]',
  '[class*="incomingCall" i]',
  '[class*="incoming-call" i]',
  '[class*="callModal" i]',
  '[class*="call-modal" i]',
  '[class*="callToast" i]',
  '[class*="ringing" i]'
];

function isVisibleCallEl(el) {
  if (!el || typeof el.getBoundingClientRect !== 'function') return false;
  try {
    const r = el.getBoundingClientRect();
    if (r.width <= 4 || r.height <= 4) return false;
    const st = window.getComputedStyle(el);
    if (!st || st.display === 'none' || st.visibility === 'hidden' || Number.parseFloat(st.opacity || '1') <= 0.01) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

function getCallButtonLabel(el) {
  if (!el) return '';
  const parts = [
    el.getAttribute('aria-label') || '',
    el.getAttribute('title') || '',
    el.getAttribute('data-tid') || '',
    el.getAttribute('data-testid') || '',
    el.getAttribute('data-icon') || '',
    (el.innerText || el.textContent || '').trim().slice(0, 80)
  ];
  try {
    const inner = el.querySelectorAll('span[data-icon], svg[data-icon], svg[aria-label]');
    let i = 0;
    for (const ch of inner) {
      if (i++ >= 6) break;
      parts.push(
        ch.getAttribute('data-icon') || '',
        ch.getAttribute('aria-label') || '',
        ch.getAttribute('title') || ''
      );
    }
  } catch {}
  return parts.filter(Boolean).join(' ');
}

function _parseRgb(str) {
  const m = String(str || '').match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*([\d.]+))?\s*\)/i);
  if (!m) return null;
  const a = m[4] !== undefined ? Number.parseFloat(m[4]) : 1;
  if (a <= 0.15) return null;
  return [Number.parseInt(m[1], 10), Number.parseInt(m[2], 10), Number.parseInt(m[3], 10)];
}

function classifyButtonColor(el) {
  try {
    const candidates = [el];
    if (el.firstElementChild) candidates.push(el.firstElementChild);
    if (typeof el.querySelectorAll === 'function') {
      const desc = el.querySelectorAll('div, span, svg, path');
      let added = 0;
      for (const d of desc) {
        if (added >= 6) break;
        candidates.push(d);
        added += 1;
      }
    }
    for (const node of candidates) {
      if (!node) continue;
      let rgb = null;
      try {
        const st = window.getComputedStyle(node);
        rgb = _parseRgb(st && st.backgroundColor);
        if (!rgb && st && st.fill && st.fill !== 'none') {
          rgb = _parseRgb(st.fill);
        }
      } catch {}
      if (!rgb) continue;
      const [r, g, b] = rgb;
      if (g >= 135 && g > r + 35 && g > b + 15) return 'green';
      if (r >= 175 && r > g + 55 && r > b + 45) return 'red';
    }
  } catch {}
  return null;
}

function findFallbackSingleCallButton(act) {
  try {
    const allBtns = getCallInteractiveElements(document);
    const re = act === 'reject' ? CALL_REJECT_RE : CALL_ACCEPT_RE;
    const otherRe = act === 'reject' ? CALL_ACCEPT_RE : CALL_REJECT_RE;
    const wantCol = act === 'reject' ? 'red' : 'green';
    let best = null;
    let bestScore = 0;

    for (const btn of allBtns) {
      let score = 0;
      const lbl = getCallButtonLabel(btn);
      if (lbl && re.test(lbl) && !otherRe.test(lbl)) score += 3;
      if (classifyButtonColor(btn) === wantCol) score += 2;
      if (score === 0) continue;

      let cur = btn.parentElement;
      let inCompact = false;
      let hasCallCtx = false;
      for (let d = 0; cur && d < 6; d++) {
        try {
          const r = cur.getBoundingClientRect();
          if (r.width <= 760 && r.height <= 560) inCompact = true;
          const txt = String(cur.innerText || '');
          if (CALL_CONTEXT_RE.test(txt) && !CALL_MISSED_RE.test(txt)) {
            hasCallCtx = true;
            break;
          }
        } catch {}
        cur = cur.parentElement;
      }
      if (hasCallCtx) score += 4;
      else if (inCompact) score += 1;
      if (score >= 4 && score > bestScore) {
        best = btn;
        bestScore = score;
      }
    }
    return best;
  } catch {}
  return null;
}

function collectVisibleCallDomSnapshot() {
  const out = [];
  try {
    const allBtns = getCallInteractiveElements(document);
    for (const btn of allBtns) {
      if (out.length >= 15) break;
      let bg = '';
      let rect = null;
      try {
        bg = String(window.getComputedStyle(btn).backgroundColor || '');
      } catch {}
      try {
        const r = btn.getBoundingClientRect();
        rect = `${Math.round(r.left)},${Math.round(r.top)} ${Math.round(r.width)}x${Math.round(r.height)}`;
      } catch {}
      const lbl = getCallButtonLabel(btn).replace(/\s+/g, ' ').trim().slice(0, 60);
      if (!lbl && (!bg || bg === 'rgba(0, 0, 0, 0)')) continue;
      out.push({
        tag: String(btn.tagName || '').toLowerCase(),
        role: btn.getAttribute ? (btn.getAttribute('role') || '') : '',
        label: lbl,
        bg,
        rect
      });
    }
  } catch {}
  return out;
}

function extractCallerNameFromContainer(container) {
  if (!container) return '';
  const candidates = container.querySelectorAll('h1, h2, h3, h4, strong, [class*="name" i], [class*="caller" i], [class*="title" i], [data-tid*="title" i]');
  for (const el of candidates) {
    if (!isVisibleCallEl(el)) continue;
    let txt = String(el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
    if (!txt || txt.length > 80) continue;
    txt = txt
      .replace(/(?<![\p{L}\p{N}])(połączenie przychodzące|przychodzące połączenie(\s+głosowe|\s+wideo)?|rozmowa głosowa|rozmowa wideo|incoming\s+(voice\s+|video\s+)?call|is calling(\.{3}|…)?|dzwoni(\.{3}|…)?|połączenie wideo|połączenie głosowe|video call|voice call|audio call)(?![\p{L}\p{N}])/giu, '')
      .replace(/[•\-–—|:]+\s*$/g, '')
      .replace(/^\s*[•\-–—|:]+/g, '')
      .trim();
    if (txt && txt.length >= 2 && !CALL_ACCEPT_RE.test(txt) && !CALL_REJECT_RE.test(txt)) {
      return txt.slice(0, 64);
    }
  }
  const fallbackLines = String(container.innerText || '')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length >= 2 && l.length <= 64);
  for (const line of fallbackLines) {
    if (CALL_ACCEPT_RE.test(line) || CALL_REJECT_RE.test(line)) continue;
    const cleaned = line
      .replace(/(?<![\p{L}\p{N}])(połączenie przychodzące|przychodzące połączenie(\s+głosowe|\s+wideo)?|rozmowa głosowa|rozmowa wideo|incoming\s+(voice\s+|video\s+)?call|is calling(\.{3}|…)?|dzwoni(\.{3}|…)?|połączenie wideo|połączenie głosowe|video call|voice call|audio call)(?![\p{L}\p{N}])/giu, '')
      .trim();
    if (cleaned.length >= 2) return cleaned.slice(0, 64);
  }
  return '';
}

function buildCallResultFromPair(container, acceptEl, rejectEl, acceptAudioEl) {
  const fullText = `${container ? (container.innerText || '') : ''} ${container ? (container.getAttribute('aria-label') || '') : ''}`;
  const isVideo = /(?<![\p{L}\p{N}])(video|wideo|kamera|camera)(?![\p{L}\p{N}])/iu.test(fullText) && !acceptAudioEl;
  const callerName = extractCallerNameFromContainer(container) || (serviceInfo.name || serviceInfo.id || 'Kontakt');
  let avatarSrc = null;
  if (container) {
    const imgs = container.querySelectorAll('img');
    for (const img of imgs) {
      if (img.src && /^https?:|^data:image\//.test(img.src) && (img.naturalWidth === 0 || img.naturalWidth >= 24)) {
        avatarSrc = img.src;
        break;
      }
    }
  }
  return {
    active: true,
    source: 'dom',
    callerName,
    callType: isVideo ? 'video' : 'audio',
    avatarSrc,
    acceptEl,
    rejectEl
  };
}

function _commonAncestor(a, b, maxDepth = 8) {
  const seen = new Set();
  let cur = a;
  let d = 0;
  while (cur && d <= maxDepth) {
    seen.add(cur);
    cur = cur.parentElement;
    d += 1;
  }
  cur = b;
  d = 0;
  while (cur && d <= maxDepth) {
    if (seen.has(cur)) return cur;
    cur = cur.parentElement;
    d += 1;
  }
  return null;
}

const CALL_INTERACTIVE_SELECTOR = 'button, [role="button"], a[role="button"], [aria-label][tabindex], [title][tabindex], [data-testid*="call" i], span[data-icon*="call" i], svg[data-icon*="call" i]';

const CALL_CONTAINER_ROLES = new Set(['dialog', 'alertdialog', 'group', 'region', 'status', 'banner']);

function getCallInteractiveElements(root) {
  if (!root || typeof root.querySelectorAll !== 'function') return [];
  const out = [];
  const seen = new Set();
  let list;
  try {
    list = root.querySelectorAll(CALL_INTERACTIVE_SELECTOR);
  } catch {
    try {
      list = root.querySelectorAll('button, [role="button"], a[role="button"]');
    } catch {
      return [];
    }
  }
  for (const raw of list) {
    if (!raw) continue;
    const rawTag = String(raw.tagName || '').toUpperCase();
    let el = raw;
    if ((rawTag === 'SPAN' || rawTag === 'SVG' || rawTag === 'PATH') && typeof raw.closest === 'function') {
      el = raw.closest('button, [role="button"], [tabindex], a') || raw;
    }
    if (seen.has(el) || !isVisibleCallEl(el)) continue;
    const tag = String(el.tagName || '').toUpperCase();
    const role = el.getAttribute ? String(el.getAttribute('role') || '').toLowerCase() : '';
    if (CALL_CONTAINER_ROLES.has(role)) continue;
    const tabIdx = el.getAttribute ? el.getAttribute('tabindex') : null;
    if (tabIdx === '-1' && tag !== 'BUTTON' && role !== 'button') continue;
    try {
      const r = el.getBoundingClientRect();
      if (r.width > 340 || r.height > 160) continue;
    } catch {}
    // Never treat an outer wrapper containing nested buttons as a button itself
    try {
      if (typeof el.querySelector === 'function' && el.querySelector('button, [role="button"]')) {
        continue;
      }
    } catch {}
    seen.add(el);
    out.push(el);
  }
  return out;
}

function _findPairInContainer(container) {
  if (typeof isMediaViewerContainer === 'function' && isMediaViewerContainer(container)) {
    return null;
  }
  const buttons = getCallInteractiveElements(container);
  if (buttons.length < 2) return null;

  let acceptAudioEl = null;
  let acceptAnyEl = null;
  let rejectEl = null;
  let greenEl = null;
  let redEl = null;

  for (const btn of buttons) {
    const lbl = getCallButtonLabel(btn);
    if (lbl) {
      if (!rejectEl && CALL_REJECT_RE.test(lbl) && !CALL_ACCEPT_RE.test(lbl)) {
        rejectEl = btn;
      } else if (CALL_ACCEPT_RE.test(lbl) && !CALL_REJECT_RE.test(lbl)) {
        if (!acceptAudioEl && CALL_ACCEPT_AUDIO_RE.test(lbl)) {
          acceptAudioEl = btn;
        }
        if (!acceptAnyEl) {
          acceptAnyEl = btn;
        }
      }
    }
    if (!greenEl || !redEl) {
      const col = classifyButtonColor(btn);
      if (col === 'green' && !greenEl) greenEl = btn;
      if (col === 'red' && !redEl) redEl = btn;
    }
  }

  const acceptEl = acceptAudioEl || acceptAnyEl;
  if (acceptEl && rejectEl && acceptEl !== rejectEl) {
    const accStrong = CALL_ACCEPT_STRONG_RE.test(getCallButtonLabel(acceptEl));
    const rejStrong = CALL_REJECT_STRONG_RE.test(getCallButtonLabel(rejectEl));
    const txt = String(container.innerText || '');
    if ((!accStrong || !rejStrong) && !(CALL_CONTEXT_RE.test(txt) && !CALL_MISSED_RE.test(txt))) {
      return null;
    }
    return buildCallResultFromPair(container, acceptEl, rejectEl, acceptAudioEl);
  }
  if (greenEl && redEl && greenEl !== redEl) {
    const txt = String(container.innerText || '');
    if (CALL_CONTEXT_RE.test(txt) && !CALL_MISSED_RE.test(txt)) {
      return buildCallResultFromPair(container, greenEl, redEl, null);
    }
  }
  return null;
}

function findIncomingCallInfo() {
  try {
    // Tier 1: Explicit dialogs / call containers
    const containers = [];
    const seen = new Set();
    for (const sel of CALL_CONTAINER_SELECTORS) {
      let list;
      try {
        list = document.querySelectorAll(sel);
      } catch {
        continue;
      }
      for (const el of list) {
        if (!seen.has(el) && isVisibleCallEl(el)) {
          seen.add(el);
          containers.push(el);
        }
      }
    }
    for (const container of containers) {
      const found = _findPairInContainer(container);
      if (found) return found;
    }

    // Tier 2: Document-wide Accept+Reject pair scan (handles obfuscated WhatsApp/Meta DOM)
    const allBtns = getCallInteractiveElements(document);
    const acceptCands = [];
    const rejectCands = [];
    for (const btn of allBtns) {
      const lbl = getCallButtonLabel(btn);
      if (!lbl) continue;
      if (CALL_REJECT_RE.test(lbl) && !CALL_ACCEPT_RE.test(lbl)) {
        rejectCands.push(btn);
      } else if (CALL_ACCEPT_RE.test(lbl) && !CALL_REJECT_RE.test(lbl)) {
        acceptCands.push({ el: btn, isAudio: CALL_ACCEPT_AUDIO_RE.test(lbl) });
      }
    }
    for (const acc of acceptCands) {
      const ar = acc.el.getBoundingClientRect();
      const acx = ar.left + ar.width / 2;
      const acy = ar.top + ar.height / 2;
      for (const rej of rejectCands) {
        if (rej === acc.el) continue;
        const rr = rej.getBoundingClientRect();
        const dist = Math.hypot(acx - (rr.left + rr.width / 2), acy - (rr.top + rr.height / 2));
        if (dist > 520) continue;
        const anc = _commonAncestor(acc.el, rej, 8);
        if (!anc) continue;
        if (typeof isMediaViewerContainer === 'function' && isMediaViewerContainer(anc)) continue;
        const ancR = anc.getBoundingClientRect();
        const ancTxt = String(anc.innerText || '');
        const accStrong = CALL_ACCEPT_STRONG_RE.test(getCallButtonLabel(acc.el));
        const rejStrong = CALL_REJECT_STRONG_RE.test(getCallButtonLabel(rej));
        const hasCtx = CALL_CONTEXT_RE.test(ancTxt) && !CALL_MISSED_RE.test(ancTxt);
        if ((!accStrong || !rejStrong) && !hasCtx) continue;
        if ((ancR.width <= 760 && ancR.height <= 560) || hasCtx) {
          return buildCallResultFromPair(anc, acc.el, rej, acc.isAudio ? acc.el : null);
        }
      }
    }

    // Tier 3: WhatsApp/Meta compact icon-only green+red button container with call context text
    for (const btn of allBtns) {
      if (classifyButtonColor(btn) !== 'green') continue;
      const gr = btn.getBoundingClientRect();
      const gcx = gr.left + gr.width / 2;
      const gcy = gr.top + gr.height / 2;
      for (const other of allBtns) {
        if (other === btn || classifyButtonColor(other) !== 'red') continue;
        const or = other.getBoundingClientRect();
        const dist = Math.hypot(gcx - (or.left + or.width / 2), gcy - (or.top + or.height / 2));
        if (dist > 420) continue;
        const anc = _commonAncestor(btn, other, 6);
        if (!anc) continue;
        const ancR = anc.getBoundingClientRect();
        if (ancR.width > 700 || ancR.height > 420) continue;
        const ancTxt = String(anc.innerText || '');
        if (CALL_CONTEXT_RE.test(ancTxt) && !CALL_MISSED_RE.test(ancTxt)) {
          return buildCallResultFromPair(anc, btn, other, null);
        }
      }
    }
  } catch {}
  return null;
}

function serializeIncomingCall(info) {
  if (!info || !info.active) return null;
  return {
    active: true,
    source: 'dom',
    callerName: info.callerName || '',
    callType: info.callType === 'video' ? 'video' : 'audio',
    avatarSrc: info.avatarSrc || null
  };
}

let lastReportedCallSig = '';
function checkAndReportCall() {
  const raw = findIncomingCallInfo();
  const serialized = serializeIncomingCall(raw);
  const sig = serialized ? `${serialized.callerName}|${serialized.callType}|${serialized.avatarSrc || ''}` : '';
  if (sig !== lastReportedCallSig) {
    lastReportedCallSig = sig;
    ipcRenderer.send('service:call-state', {
      service: serviceInfo.id,
      incomingCall: serialized
    });
  }
}

async function handleIncomingCallAction(callAction, notifId = '') {
  const act = String(callAction || '').toLowerCase();
  const retryDelays = [0, 220, 450];
  let info = null;
  let triedNotif = false;

  for (let i = 0; i < retryDelays.length; i++) {
    if (retryDelays[i] > 0) await sleepMs(retryDelays[i]);
    info = findIncomingCallInfo();
    if (info) break;
    if (i === 0 && act === 'accept' && notifId && !triedNotif) {
      triedNotif = true;
      try {
        await webFrame.executeJavaScript(
          `window.__commhubTriggerNotif ? window.__commhubTriggerNotif(${JSON.stringify(notifId)}) : false`,
          true
        );
      } catch {}
    }
  }

  let targetBtn = info ? (act === 'reject' ? info.rejectEl : info.acceptEl) : null;
  let usedSingleFallback = false;
  if (!targetBtn) {
    targetBtn = findFallbackSingleCallButton(act);
    usedSingleFallback = Boolean(targetBtn);
  }
  const btnLabel = targetBtn ? getCallButtonLabel(targetBtn).slice(0, 80) : '';
  let clickedMainWorld = false;
  let usedTrustedFallback = false;
  let usedSimFallback = false;
  let stillRinging = Boolean(info || targetBtn);

  if (targetBtn) {
    // Primary: execute click in page main world with userGesture=true (React/Meta handlers)
    try {
      clickedMainWorld = await dispatchMainWorldClick(targetBtn);
    } catch {
      clickedMainWorld = false;
    }
    await sleepMs(180);
    stillRinging = Boolean(findIncomingCallInfo());

    // Fallback 1: trusted native input click only if call overlay is still ringing
    if (stillRinging) {
      try {
        usedTrustedFallback = await trustedClickElement(targetBtn);
      } catch {
        usedTrustedFallback = false;
      }
      await sleepMs(150);
      stillRinging = Boolean(findIncomingCallInfo());
    }

    // Fallback 2: synthetic DOM click sequence only if call overlay is still ringing
    if (stillRinging) {
      usedSimFallback = simulateClick(targetBtn);
      await sleepMs(120);
      stillRinging = Boolean(findIncomingCallInfo());
    }
  }

  try {
    const logPayload = {
      service: serviceInfo.id,
      action: act,
      found: Boolean(targetBtn),
      usedSingleFallback,
      btnLabel,
      clickedMainWorld,
      usedTrustedFallback,
      usedSimFallback,
      stillRinging
    };
    if (!targetBtn || stillRinging) {
      logPayload.domSnapshot = collectVisibleCallDomSnapshot();
    }
    ipcRenderer.send('service:call-log', logPayload);
  } catch {}

  setTimeout(checkAndReportCall, 350);
  setTimeout(scrapeAndSendState, 600);
  return Boolean(targetBtn) && (clickedMainWorld || usedTrustedFallback || usedSimFallback);
}

let isChatCommandBusy = false;
let lastSentScrapeSig = '';
let lastSentScrapeTs = 0;
let lastPostedHydrated = false;

function notifyMainWorldHydrated(value) {
  try {
    window.postMessage({ __commhubCtrl: bridgeToken, kind: 'hydrated', value: Boolean(value) }, '*');
  } catch {}
}

function boostMainWorldRaf(ms = 6000) {
  try {
    window.postMessage({ __commhubCtrl: bridgeToken, kind: 'boost', ms }, '*');
  } catch {}
}

async function scrapeAndSendState() {
  if (isChatCommandBusy) return;
  try {
    let state;
    if (serviceInfo.type === 'whatsapp') {
      state = parseWhatsAppState();
    } else if (serviceInfo.type === 'messenger') {
      state = parseMessengerState();
    } else if (serviceInfo.type === 'teams') {
      state = parseTeamsState();
    } else if (serviceInfo.type === 'discord') {
      const fiberInfo = await readDiscordFiberInfo();
      state = parseDiscordState(fiberInfo);
    } else {
      state = {
        service: serviceInfo.id,
        unreadCount: parseTitleUnreadCount(),
        chats: []
      };
    }
    const callInfo = serializeIncomingCall(findIncomingCallInfo());
    state.incomingCall = callInfo;
    state.loggedIn = detectLoggedIn(state.chats || []);
    if (Boolean(state.loggedIn) !== lastPostedHydrated) {
      lastPostedHydrated = Boolean(state.loggedIn);
      notifyMainWorldHydrated(lastPostedHydrated);
    }
    const authState = detectAuthState(state.chats || []);
    state.authRequired = authState.authRequired;
    state.authReason = authState.authReason;
    state.debug = collectDomDebugProbe(state.chats || []);
    lastReportedCallSig = callInfo ? `${callInfo.callerName}|${callInfo.callType}|${callInfo.avatarSrc || ''}` : '';

    const sig = JSON.stringify([
      state.loggedIn,
      state.authRequired,
      state.authReason,
      state.debug.host,
      state.debug.pathname,
      state.debug.readyState,
      state.unreadCount || 0,
      lastReportedCallSig,
      (state.chats || []).map((c) => [c.chatId || '', c.chatName || '', c.preview || '', c.status || '', c.unreadCount || 0]),
      state.voiceState ? [
        state.voiceState.inVoice,
        state.voiceState.voiceChannelId || '',
        state.voiceState.muted,
        state.voiceState.deafened,
        state.voiceState.currentGuildId || '',
        Array.isArray(state.voiceState.servers) ? state.voiceState.servers.length : 0,
        Array.isArray(state.voiceState.voiceChannels) ? state.voiceState.voiceChannels.map((v) => `${v.id}:${v.usersCount || 0}`) : []
      ] : null
    ]);
    const now = Date.now();
    if (sig === lastSentScrapeSig && (now - lastSentScrapeTs) < 30000) {
      return;
    }
    lastSentScrapeSig = sig;
    lastSentScrapeTs = now;
    ipcRenderer.send('service:state', state);
  } catch {
    // ignore transient DOM errors
  }
}

function simulateClick(el) {
  if (!el) return false;
  try {
    el.scrollIntoView({ block: 'nearest' });
  } catch {}
  try {
    if (typeof el.focus === 'function') el.focus();
    if (el.tagName === 'A' && typeof el.click === 'function') {
      el.click();
      return true;
    }
    const opts = { bubbles: true, cancelable: true, view: window };
    if (typeof PointerEvent === 'function') {
      el.dispatchEvent(new PointerEvent('pointerdown', opts));
    }
    el.dispatchEvent(new MouseEvent('mousedown', opts));
    if (typeof PointerEvent === 'function') {
      el.dispatchEvent(new PointerEvent('pointerup', opts));
    }
    el.dispatchEvent(new MouseEvent('mouseup', opts));
    if (typeof el.click === 'function') {
      el.click();
    } else {
      el.dispatchEvent(new MouseEvent('click', opts));
    }
    return true;
  } catch {
    return false;
  }
}

function matchNameScore(candidate, query) {
  if (!candidate || !query) return 0;
  const c = candidate.trim().toLowerCase();
  const q = query.trim().toLowerCase();
  if (c === q) return 3;
  if (c.startsWith(q)) return 2;
  if (c.includes(q) || q.includes(c)) return 1;
  return 0;
}

async function trustedClickElement(el) {
  if (!el) return false;
  try {
    el.scrollIntoView({ block: 'center', inline: 'nearest' });
  } catch {}
  await sleepMs(60);
  try {
    const rect = el.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      const x = rect.left + rect.width / 2;
      const y = rect.top + rect.height / 2;
      const ok = await ipcRenderer.invoke('service:trusted-click', { x, y });
      if (ok) return true;
    }
  } catch {}
  return simulateClick(el);
}

function extractMessengerThreadId(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  const m = s.match(/\/t\/([^/?#]+)/);
  if (m && m[1]) return m[1].replace(/\/+$/, '');
  return s.replace(/^\/?(?:messages\/)?(?:e2ee\/)?t\/?/, '').split(/[?#]/)[0].replace(/\/+$/, '');
}

function isVisibleAuthEl(el) {
  if (!el || typeof el.getBoundingClientRect !== 'function') return false;
  try {
    const r = el.getBoundingClientRect();
    if (r.width <= 12 || r.height <= 12) return false;
    const st = window.getComputedStyle(el);
    if (!st || st.display === 'none' || st.visibility === 'hidden' || Number.parseFloat(st.opacity || '1') <= 0.05) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

function detectMessengerBlocker() {
  const pathname = (window.location.pathname || '').toLowerCase();
  if (pathname.startsWith('/login')) {
    return 'Messenger wymaga zalogowania w oknie CommHub';
  }
  const pwInput = document.querySelector('form input[type="password"]');
  if (pwInput && isVisibleAuthEl(pwInput)) {
    return 'Messenger wymaga zalogowania w oknie CommHub';
  }
  const pinInput = document.querySelector(
    'input[maxlength="6"], input[inputmode="numeric"][autocomplete*="one-time" i], [aria-label*="PIN" i] input'
  );
  if (pinInput) {
    const r = pinInput.getBoundingClientRect();
    if (r.width > 0 && r.height > 0) {
      return 'Messenger prosi o kod PIN szyfrowania — otwórz CommHub i wpisz PIN';
    }
  }
  const dialogs = Array.from(document.querySelectorAll('[role="dialog"]'));
  for (const dlg of dialogs) {
    const r = dlg.getBoundingClientRect();
    if (r.width < 120 || r.height < 80) continue;
    const txt = (dlg.innerText || '').slice(0, 400);
    if (/wprowadź\s+kod\s+pin|enter\s+your\s+pin|przywróć\s+histori|restore\s+chat\s+history/i.test(txt)) {
      return 'Messenger prosi o kod PIN szyfrowania — otwórz CommHub i wpisz PIN';
    }
  }
  return '';
}

async function activateMessengerLink(linkEl) {
  if (!linkEl) return false;
  const href = linkEl.getAttribute('href') || '';
  const targetTid = extractMessengerThreadId(href);
  const isNavigated = () =>
    Boolean(targetTid && extractMessengerThreadId(window.location.pathname) === targetTid);
  try {
    linkEl.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  } catch {}
  await dispatchMainWorldClick(linkEl);
  for (let i = 0; i < 6; i += 1) {
    await sleepMs(35);
    if (isNavigated()) return true;
  }
  await trustedClickElement(linkEl);
  for (let i = 0; i < 6; i += 1) {
    await sleepMs(35);
    if (isNavigated()) return true;
  }
  try {
    if (typeof linkEl.focus === 'function') linkEl.focus();
    if (typeof linkEl.click === 'function') linkEl.click();
  } catch {}
  await sleepMs(120);
  return isNavigated();
}

async function openMessengerChat(chatId, chatName) {
  const allLinks = Array.from(document.querySelectorAll('a[href*="/t/"]'));
  const wideLinks = allLinks
    .map((el) => ({ el, rect: el.getBoundingClientRect() }))
    .filter((item) => item.rect.height >= 28 && item.rect.width >= 110)
    .sort((a, b) => a.rect.top - b.rect.top)
    .map((item) => item.el);
  const visibleLinks = wideLinks.length > 0
    ? wideLinks
    : allLinks
        .map((el) => ({ el, rect: el.getBoundingClientRect() }))
        .filter((item) => item.rect.height > 0 && item.rect.width > 0)
        .sort((a, b) => a.rect.top - b.rect.top)
        .map((item) => item.el);

  const targetTid = extractMessengerThreadId(chatId);
  if (targetTid) {
    const byId =
      visibleLinks.find((a) => extractMessengerThreadId(a.getAttribute('href') || '') === targetTid) ||
      allLinks.find((a) => {
        const r = a.getBoundingClientRect();
        return r.width >= 110 && extractMessengerThreadId(a.getAttribute('href') || '') === targetTid;
      }) ||
      allLinks.find((a) => extractMessengerThreadId(a.getAttribute('href') || '') === targetTid);
    if (byId) return activateMessengerLink(byId);
  }

  if (chatName) {
    let bestEl = null;
    let bestScore = 0;
    for (const a of visibleLinks) {
      const firstLine = ((a.innerText || '').split('\n')[0] || a.getAttribute('aria-label') || '').trim();
      const score = matchNameScore(firstLine, chatName);
      if (score > bestScore) {
        bestScore = score;
        bestEl = a;
      }
    }
    if (bestEl) return activateMessengerLink(bestEl);

    const searchInput = document.querySelector('input[type="search"], input[aria-label*="Search" i], input[aria-label*="Szukaj" i]');
    if (searchInput) {
      await trustedClickElement(searchInput);
      const typed = await ipcRenderer.invoke('service:trusted-clear-and-type', { text: chatName });
      if (!typed) {
        searchInput.focus();
        const nativeSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
        if (nativeSetter) nativeSetter.call(searchInput, chatName);
        else searchInput.value = chatName;
        searchInput.dispatchEvent(new Event('input', { bubbles: true }));
      }
      await sleepMs(600);
      const resLinks = Array.from(document.querySelectorAll('a[href*="/t/"], [role="option"]'));
      for (const el of resLinks) {
        if (matchNameScore(el.innerText || el.getAttribute('aria-label') || '', chatName) > 0) {
          if (el.tagName === 'A') {
            await activateMessengerLink(el);
          } else {
            await trustedClickElement(el);
          }
          break;
        }
      }
      return true;
    }
  }
  return false;
}

async function dispatchMainWorldClick(el) {
  if (!el) return false;
  try {
    el.setAttribute('data-commhub-click', '1');
    const ok = await webFrame.executeJavaScript(`
      (function() {
        const target = document.querySelector('[data-commhub-click="1"]');
        if (!target) return false;
        target.removeAttribute('data-commhub-click');
        try { target.scrollIntoView({ block: 'center', inline: 'nearest' }); } catch {}
        const r = target.getBoundingClientRect();
        const cx = Math.round(r.left + r.width / 2);
        const cy = Math.round(r.top + r.height / 2);
        const base = { bubbles: true, cancelable: true, composed: true, view: window, clientX: cx, clientY: cy, button: 0, buttons: 1 };
        try { target.focus(); } catch {}
        if (typeof PointerEvent === 'function') {
          target.dispatchEvent(new PointerEvent('pointerdown', base));
        }
        target.dispatchEvent(new MouseEvent('mousedown', base));
        if (typeof PointerEvent === 'function') {
          target.dispatchEvent(new PointerEvent('pointerup', { ...base, buttons: 0 }));
        }
        target.dispatchEvent(new MouseEvent('mouseup', { ...base, buttons: 0 }));
        if (typeof target.click === 'function') target.click();
        else target.dispatchEvent(new MouseEvent('click', { ...base, buttons: 0 }));
        return true;
      })();
    `, true);
    return Boolean(ok);
  } catch {
    try { el.removeAttribute('data-commhub-click'); } catch {}
    return simulateClick(el);
  }
}

function getWhatsAppActiveChatName() {
  const hdr = document.querySelector('#main header');
  if (!hdr) return '';
  const titleEl = hdr.querySelector('span[title], [data-testid="conversation-info-header-chat-title"] span, [dir="auto"]');
  return titleEl ? (titleEl.getAttribute('title') || titleEl.textContent || '').trim() : '';
}

async function openWhatsAppChat(chatName) {
  if (!chatName) return false;
  if (matchNameScore(getWhatsAppActiveChatName(), chatName) >= 2) {
    return true;
  }

  const findBestRowMatch = () => {
    const side = document.querySelector('#pane-side') || document;
    let rows = Array.from(side.querySelectorAll('[role="listitem"]'));
    if (!rows.length) rows = Array.from(side.querySelectorAll('[role="row"]'));
    if (!rows.length) rows = Array.from(side.querySelectorAll('[data-testid="cell-frame-container"]'));

    const sorted = rows
      .map((el) => ({ el, rect: el.getBoundingClientRect() }))
      .filter((item) => item.rect.height > 0 && item.rect.width > 0)
      .sort((a, b) => a.rect.top - b.rect.top);

    let best = null;
    let bestScore = 0;
    for (const { el: row } of sorted) {
      const spans = Array.from(row.querySelectorAll('span[title]'));
      for (const sp of spans) {
        const name = (sp.getAttribute('title') || '').trim();
        const score = matchNameScore(name, chatName);
        if (score > bestScore) {
          bestScore = score;
          best = { row, titleEl: sp };
        }
      }
    }
    return best;
  };

  const tryOpenRow = async (match) => {
    if (!match) return false;
    const clickTarget = match.titleEl || match.row;
    await trustedClickElement(clickTarget);
    for (let i = 0; i < 4; i += 1) {
      await sleepMs(40);
      if (matchNameScore(getWhatsAppActiveChatName(), chatName) > 0) {
        return true;
      }
    }
    const container =
      match.row.querySelector('[role="gridcell"], [data-testid="cell-frame-container"], [tabindex="-1"]') ||
      match.row;
    await dispatchMainWorldClick(match.titleEl || container);
    for (let i = 0; i < 3; i += 1) {
      await sleepMs(40);
      if (matchNameScore(getWhatsAppActiveChatName(), chatName) > 0) {
        return true;
      }
    }
    await trustedClickElement(container);
    for (let i = 0; i < 3; i += 1) {
      await sleepMs(40);
      if (matchNameScore(getWhatsAppActiveChatName(), chatName) > 0) {
        return true;
      }
    }
    return matchNameScore(getWhatsAppActiveChatName(), chatName) > 0;
  };

  const directMatch = findBestRowMatch();
  if (directMatch && await tryOpenRow(directMatch)) {
    return true;
  }

  // Fallback via WhatsApp search box using trusted Chromium input events
  const searchBox = document.querySelector(
    '[data-testid="chat-list-search"], [contenteditable="true"][data-tab="3"], [role="textbox"][aria-label*="Szukaj" i], [role="textbox"][aria-label*="Search" i], div[data-lexical-editor="true"]'
  );
  if (searchBox) {
    await trustedClickElement(searchBox);
    await ipcRenderer.invoke('service:trusted-clear-and-type', { text: chatName });
    await sleepMs(700);
    const searchMatch = findBestRowMatch();
    let switched = false;
    if (searchMatch) {
      switched = await tryOpenRow(searchMatch);
    }
    await sleepMs(250);
    const clearBtn = document.querySelector(
      '[data-testid="search-refreshed-clear-btn"], button[aria-label*="Anuluj" i], button[aria-label*="Cancel" i], button[aria-label*="Wróć" i], button[aria-label*="Back" i]'
    );
    if (clearBtn) {
      await trustedClickElement(clearBtn);
    }
    return switched;
  }
  return false;
}

async function openTeamsChat(chatId, chatName) {
  let items = Array.from(document.querySelectorAll('[data-tid="chat-list-item"], [role="treeitem"], [data-tid="list-item"]'))
    .map((el) => ({ el, rect: el.getBoundingClientRect() }))
    .filter((i) => i.rect.height > 18 && i.rect.width > 60)
    .sort((a, b) => a.rect.top - b.rect.top)
    .map((i) => i.el);

  if (!items.length) {
    const chatRailBtn = document.querySelector('[data-tid="app-bar-chat"], button[aria-label*="Czat" i], button[aria-label*="Chat" i]');
    if (chatRailBtn) {
      await trustedClickElement(chatRailBtn);
      await sleepMs(400);
      items = Array.from(document.querySelectorAll('[data-tid="chat-list-item"], [role="treeitem"], [data-tid="list-item"]'))
        .map((el) => ({ el, rect: el.getBoundingClientRect() }))
        .filter((i) => i.rect.height > 18 && i.rect.width > 60)
        .sort((a, b) => a.rect.top - b.rect.top)
        .map((i) => i.el);
    }
  }

  if (chatId) {
    const byId = items.find((el) => {
      const cid = el.getAttribute('data-conv-id') || el.getAttribute('data-tid-id') || el.getAttribute('id') || '';
      return cid && cid === chatId;
    });
    if (byId) {
      const ok = await trustedClickElement(byId);
      if (ok) return true;
      return dispatchMainWorldClick(byId);
    }
  }

  if (chatName) {
    let bestEl = null;
    let bestScore = 0;
    for (const el of items) {
      const tEl = el.querySelector('[data-tid="chat-list-item-title"], [id^="chat-header-"]');
      const name = tEl ? (tEl.textContent || '').trim() : ((el.innerText || '').split('\n')[0] || '').trim();
      const score = matchNameScore(name, chatName);
      if (score > bestScore) {
        bestScore = score;
        bestEl = el;
      }
    }
    if (bestEl) {
      await trustedClickElement(bestEl);
      await dispatchMainWorldClick(bestEl);
      return true;
    }

    const searchInput = document.querySelector(
      'input[data-tid="AUTOSUGGEST_INPUT"], input#ms-searchux-input, input[placeholder*="Szukaj" i], input[placeholder*="Search" i]'
    );
    if (searchInput) {
      await trustedClickElement(searchInput);
      await ipcRenderer.invoke('service:trusted-clear-and-type', { text: chatName });
      await sleepMs(650);
      const options = Array.from(document.querySelectorAll('[role="option"], [data-tid*="search-result"]'));
      for (const opt of options) {
        if (matchNameScore(opt.innerText || opt.getAttribute('aria-label') || '', chatName) > 0) {
          await trustedClickElement(opt);
          break;
        }
      }
      return true;
    }
  }
  return false;
}

async function runTeamsMeetingAction(action) {
  const act = String(action || '').toLowerCase();
  const selectors = {
    mute: '[data-tid="microphone-button"], button[aria-label*="mikrofon" i], button[aria-label*="wycisz" i], button[aria-label*="mute" i], button[aria-label*="unmute" i]',
    camera: '[data-tid="video-button"], button[aria-label*="kamer" i], button[aria-label*="camera" i], button[aria-label*="wideo" i]',
    hand: '[data-tid="raise-hand-button"], button[aria-label*="ręk" i], button[aria-label*="dłoń" i], button[aria-label*="hand" i]',
    leave: '[data-tid="hangup-button"], button[aria-label*="opuść" i], button[aria-label*="rozłącz" i], button[aria-label*="leave" i], button[aria-label*="hang up" i]'
  };
  const sel = selectors[act];
  if (sel) {
    const btn = document.querySelector(sel);
    if (btn) {
      const ok = await trustedClickElement(btn);
      if (ok) return true;
      return dispatchMainWorldClick(btn);
    }
  }
  return ipcRenderer.invoke('service:teams-shortcut', { action: act });
}

async function openDiscordChat(chatId, chatName) {
  const links = Array.from(document.querySelectorAll('a[href*="/channels/"]'))
    .map((el) => ({ el, rect: el.getBoundingClientRect() }))
    .filter((item) => item.rect.height > 12 && item.rect.width > 30)
    .sort((a, b) => a.rect.top - b.rect.top)
    .map((item) => item.el);

  const activateDiscordLink = async (el) => {
    try { el.scrollIntoView({ block: 'center', inline: 'nearest' }); } catch {}
    try { el.click(); } catch {}
    await sleepMs(120);
    const href = el.getAttribute('href') || '';
    if (href && window.location.pathname.includes(href)) return true;
    await dispatchMainWorldClick(el);
    return true;
  };

  if (chatId) {
    const byId = links.find((a) => (a.getAttribute('href') || '').includes(chatId));
    if (byId) return activateDiscordLink(byId);
  }

  if (chatName) {
    let bestEl = null;
    let bestScore = 0;
    for (const a of links) {
      const nameNode = a.querySelector('[class*="name" i], [class*="title" i]');
      const label = nameNode ? (nameNode.textContent || '').trim() : ((a.innerText || '').split('\n')[0] || '').trim();
      const score = matchNameScore(label, chatName);
      if (score > bestScore) {
        bestScore = score;
        bestEl = a;
      }
    }
    if (bestEl) return activateDiscordLink(bestEl);

    // Fallback: Discord Quick Switcher (Ctrl+K)
    await ipcRenderer.invoke('service:discord-quick-switch', { text: chatName });
    await sleepMs(450);
    const options = Array.from(document.querySelectorAll('[role="option"], [class*="result" i]'));
    for (const opt of options) {
      if (matchNameScore(opt.innerText || opt.getAttribute('aria-label') || '', chatName) > 0) {
        await dispatchMainWorldClick(opt);
        return true;
      }
    }
    return true;
  }
  return false;
}

async function clickDiscordGuild(guildId, guildName) {
  let target = null;
  if (guildId === '@me') {
    target = document.querySelector('[data-list-item-id="guildsnav___home"]');
  } else if (guildId) {
    target = document.querySelector(`[data-list-item-id="guildsnav___${guildId}"]`);
  }
  if (!target && guildName) {
    const nodes = Array.from(document.querySelectorAll('[data-list-item-id^="guildsnav___"]'));
    let bestScore = 0;
    for (const n of nodes) {
      const lbl = (n.getAttribute('aria-label') || n.getAttribute('data-dnd-name') || '').split(',')[0].trim();
      const score = matchNameScore(lbl, guildName);
      if (score > bestScore) {
        bestScore = score;
        target = n;
      }
    }
  }
  if (!target) return false;
  try { target.scrollIntoView({ block: 'center', inline: 'nearest' }); } catch {}
  try { target.click(); } catch {}
  await dispatchMainWorldClick(target);
  return true;
}

async function joinDiscordVoiceChannel({ guildId, channelId, channelName } = {}) {
  const findChannelLink = () => {
    if (channelId) {
      const byData = document.querySelector(`[data-list-item-id="channels___${channelId}"]`);
      if (byData) return byData;
      const byHref = document.querySelector(`a[href$="/${channelId}"], a[href*="/channels/"][href*="/${channelId}"]`);
      if (byHref) return byHref;
    }
    if (channelName) {
      const nodes = Array.from(document.querySelectorAll('[data-list-item-id^="channels___"], a[href^="/channels/"]'));
      let bestEl = null;
      let bestScore = 0;
      for (const el of nodes) {
        const row = el.closest('li, [role="listitem"]') || el.parentElement || el;
        const aria = (el.getAttribute('aria-label') || (row ? row.getAttribute('aria-label') : '') || '').trim();
        const nameNode = el.querySelector('[class*="name" i], [class*="title" i]');
        const label = (row ? (row.getAttribute('data-dnd-name') || '').trim() : '') || (nameNode ? (nameNode.textContent || '').trim() : '') || ((el.innerText || '').split('\n')[0] || '').trim();
        const isVoice = /voice|głos|stage|scen/i.test(aria) || Boolean(row && (row.querySelector('[aria-label*="Otwórz czat" i], [aria-label*="Open Chat" i]') || row.querySelector('[class*="voiceUser" i]')));
        const score = matchNameScore(label, channelName) + (isVoice ? 10 : 0);
        if (matchNameScore(label, channelName) > 0 && score > bestScore) {
          bestScore = score;
          bestEl = el;
        }
      }
      return bestEl;
    }
    return null;
  };

  let link = findChannelLink();
  if (!link && guildId) {
    const clickedGuild = await clickDiscordGuild(guildId, '');
    if (clickedGuild) {
      for (let i = 0; i < 16; i += 1) {
        await sleepMs(150);
        link = findChannelLink();
        if (link) break;
      }
    }
  }

  const clickJoinButtonIfPresent = async () => {
    const joinBtn = Array.from(document.querySelectorAll('button')).find((b) =>
      /^(join voice|dołącz do kanału głosowego|join channel|dołącz)$/i.test((b.textContent || '').trim()) ||
      /join voice|dołącz do kanału głosowego/i.test(b.getAttribute('aria-label') || '')
    );
    if (joinBtn) {
      await dispatchMainWorldClick(joinBtn);
      return true;
    }
    return false;
  };

  let joined = false;
  if (link) {
    const targetEl = link.matches('a, [role="button"], button') ? link : (link.querySelector('a, [role="button"], button') || link);
    try { targetEl.scrollIntoView({ block: 'center', inline: 'nearest' }); } catch {}
    await dispatchMainWorldClick(targetEl);
    await sleepMs(280);
    let vs = null;
    try { vs = scrapeDiscordVoiceState(); } catch {}
    if (!vs || !vs.inVoice) {
      const clickedJoin = await clickJoinButtonIfPresent();
      if (!clickedJoin) {
        await trustedClickElement(targetEl);
        await sleepMs(300);
        await clickJoinButtonIfPresent();
      }
    }
    joined = true;
  } else if (channelName) {
    await ipcRenderer.invoke('service:discord-quick-switch', { text: `!${channelName}` });
    await sleepMs(500);
    const options = Array.from(document.querySelectorAll('[role="option"], [class*="result" i]'));
    let bestOpt = null;
    let bestScore = 0;
    for (const opt of options) {
      const s = matchNameScore(opt.innerText || opt.getAttribute('aria-label') || '', channelName);
      if (s > bestScore) {
        bestScore = s;
        bestOpt = opt;
      }
    }
    if (bestOpt) {
      await dispatchMainWorldClick(bestOpt);
      joined = true;
    }
  }

  setTimeout(scrapeAndSendState, 300);
  setTimeout(scrapeAndSendState, 1100);
  return joined;
}

async function callDiscordContact({ chatId, chatName } = {}) {
  if (!/^\/channels\/@me/.test(window.location.pathname || '')) {
    await clickDiscordGuild('@me', '');
    await sleepMs(450);
  }
  if (chatId || chatName) {
    await openDiscordChat(chatId, chatName);
    await sleepMs(550);
  }
  const callBtn = document.querySelector(
    'button[aria-label*="Start Voice Call" i], button[aria-label*="Rozpocznij rozmowę głosową" i], button[aria-label*="Zadzwoń" i], button[aria-label*="Join Call" i], button[aria-label*="Dołącz do rozmowy" i], [role="button"][aria-label*="Start Voice Call" i], [role="button"][aria-label*="Rozpocznij rozmowę głosową" i]'
  );
  let called = false;
  if (callBtn) {
    called = await dispatchMainWorldClick(callBtn);
    await sleepMs(200);
    let vs = null;
    try { vs = scrapeDiscordVoiceState(); } catch {}
    if ((!vs || !vs.inVoice) && callBtn.isConnected) {
      await trustedClickElement(callBtn);
      called = true;
    }
  }
  setTimeout(scrapeAndSendState, 600);
  setTimeout(scrapeAndSendState, 1400);
  return called;
}

function parseSpotifyAriaAndTitle({ ariaLabel = '', title = '', connectText = '' } = {}) {
  let track = '';
  let artist = '';
  let device = '';

  const aria = String(ariaLabel || '').trim();
  if (aria) {
    const mPl = aria.match(/^Teraz\s+odtwarzane:\s*(.+?)\s*(?:wykonawcy|–|—|-|,?\s*wykonawca:)\s*(.+)$/i);
    const mEn = !mPl ? aria.match(/^Now\s+playing:\s*(.+?)\s+by\s+(.+)$/i) : null;
    const hit = mPl || mEn;
    if (hit) {
      track = String(hit[1] || '').trim();
      artist = String(hit[2] || '').trim();
    }
  }

  const rawTitle = String(title || '').replace(/\s*[-|]\s*Spotify.*$/i, '').trim();
  if ((!track || !artist) && rawTitle && !/^(?:Spotify(?:\s*[–—-]\s*.*)?|Web\s+Player|Odtwarzacz\s+internetowy)$/i.test(rawTitle)) {
    const tm = rawTitle.match(/^(.+?)\s*[•·]\s*(.+)$/);
    if (tm) {
      if (!track) track = String(tm[1] || '').trim();
      if (!artist) artist = String(tm[2] || '').trim();
    }
  }

  const conn = String(connectText || '').replace(/\s+/g, ' ').trim();
  if (conn) {
    const stripped = conn.replace(/^(?:Odtwarzanie\s+na|Słuchasz\s+na|Listening\s+on|Playing\s+on)\s*:?\s*/i, '').trim();
    if (stripped && stripped.length <= 60 && stripped !== conn) {
      device = stripped;
    } else if (/^(?:Odtwarzanie\s+na|Słuchasz\s+na|Listening\s+on|Playing\s+on)/i.test(conn)) {
      device = conn.slice(0, 60);
    }
  }

  return {
    track: track.slice(0, 100),
    artist: artist.slice(0, 100),
    device: device.slice(0, 60)
  };
}

function parseSpotifyState() {
  const footer = document.querySelector('footer[data-testid="now-playing-bar"], [data-testid="now-playing-bar"], footer') || document;
  const widget = footer.querySelector('[data-testid="now-playing-widget"]');
  const connectEl =
    footer.querySelector('[data-testid="connect-bar"], [class*="ConnectBar" i], [aria-label*="Listening on" i], [aria-label*="Odtwarzanie na" i], [aria-label*="Słuchasz na" i]') ||
    document.querySelector('[data-testid="connect-bar"], [class*="ConnectBar" i]');
  const connectRaw = connectEl
    ? String(connectEl.getAttribute('aria-label') || connectEl.innerText || connectEl.textContent || '').trim()
    : '';
  const mediaMeta = (typeof navigator !== 'undefined' && navigator.mediaSession && navigator.mediaSession.metadata)
    ? navigator.mediaSession.metadata
    : null;
  const parsedFallback = parseSpotifyAriaAndTitle({
    ariaLabel: widget ? String(widget.getAttribute('aria-label') || '') : '',
    title: String(document.title || ''),
    connectText: connectRaw
  });

  const trackEl =
    footer.querySelector('[data-testid="context-item-info-title"] a, [data-testid="context-item-info-title"], [data-testid="context-item-link"]') ||
    footer.querySelector('[data-testid="now-playing-widget"] a[href^="/track/"], [data-testid="now-playing-widget"] a[href^="/episode/"], [data-testid="now-playing-widget"] a[href^="/album/"]');
  let track = trackEl ? String(trackEl.textContent || '').trim().slice(0, 100) : '';
  if (!track && mediaMeta && mediaMeta.title) track = String(mediaMeta.title).trim().slice(0, 100);
  if (!track && parsedFallback.track) track = parsedFallback.track;

  const artistEls = Array.from(
    footer.querySelectorAll('[data-testid="context-item-info-subtitles"] a, [data-testid="context-item-info-artist"], [data-testid="now-playing-widget"] a[href^="/artist/"]')
  );
  let artist = artistEls.map((a) => String(a.textContent || '').trim()).filter(Boolean).join(', ').slice(0, 100);
  if (!artist) {
    const subEl = footer.querySelector('[data-testid="context-item-info-subtitles"]');
    if (subEl) artist = String(subEl.textContent || '').trim().slice(0, 100);
  }
  if (!artist && mediaMeta && mediaMeta.artist) artist = String(mediaMeta.artist).trim().slice(0, 100);
  if (!artist && parsedFallback.artist) artist = parsedFallback.artist;

  const device = parsedFallback.device || '';
  const playBtn = footer.querySelector('[data-testid="control-button-playpause"]') || document.querySelector('[data-testid="control-button-playpause"]');
  const playLabel = playBtn ? String(playBtn.getAttribute('aria-label') || '') : '';
  const msState = (typeof navigator !== 'undefined' && navigator.mediaSession && navigator.mediaSession.playbackState)
    ? String(navigator.mediaSession.playbackState)
    : '';
  const playing =
    /pause|wstrzymaj|pauza/i.test(playLabel) ||
    msState === 'playing' ||
    Boolean(device && track && playLabel && !/^(play|odtwórz|wznów)/i.test(playLabel.trim()));

  const posEl = footer.querySelector('[data-testid="playback-position"]') || document.querySelector('[data-testid="playback-position"]');
  const durEl = footer.querySelector('[data-testid="playback-duration"]') || document.querySelector('[data-testid="playback-duration"]');
  const muteBtn = footer.querySelector('[data-testid="volume-bar-toggle-mute-button"]') || document.querySelector('[data-testid="volume-bar-toggle-mute-button"]');
  const muteLabel = muteBtn ? String(muteBtn.getAttribute('aria-label') || '') : '';
  const muted = /unmute|wyłącz\s+wyciszenie|włącz\s+dźwięk/i.test(muteLabel);
  const likedBtn = document.querySelector(
    '[data-testid="now-playing-widget"] button[aria-checked="true"][aria-label*="Remove" i], [data-testid="now-playing-widget"] button[aria-checked="true"][aria-label*="Usuń" i]'
  );
  const playlists = [];
  const seenHref = new Set();
  const candidates = Array.from(
    document.querySelectorAll('nav [role="listitem"], [data-testid="rootlist-item"], a[href^="/playlist/"], a[href^="/collection/tracks"], a[href^="/album/"]')
  );
  for (const el of candidates) {
    if (playlists.length >= 12) break;
    const link = el.tagName === 'A' ? el : el.querySelector('a[href^="/playlist/"], a[href^="/collection/tracks"], a[href^="/album/"]');
    const href = link ? String(link.getAttribute('href') || '').trim() : '';
    const rawText = String(el.innerText || el.getAttribute('aria-label') || '').trim();
    const lines = rawText.split(/\n+/).map((l) => l.trim()).filter(Boolean);
    const name = (lines[0] || '').slice(0, 60);
    if (!name || name.length < 2) continue;
    const key = href || name.toLowerCase();
    if (seenHref.has(key)) continue;
    seenHref.add(key);
    playlists.push({
      id: key.replace(/[^a-zA-Z0-9/_-]+/g, '_').slice(0, 48),
      name,
      subtitle: (lines[1] || '').slice(0, 60),
      href
    });
  }
  return {
    service: serviceInfo.id,
    unreadCount: 0,
    chats: [],
    spotifyState: {
      playing,
      track,
      artist,
      device,
      progress: posEl ? String(posEl.textContent || '').trim().slice(0, 16) : '',
      duration: durEl ? String(durEl.textContent || '').trim().slice(0, 16) : '',
      muted,
      liked: Boolean(likedBtn),
      playlists
    }
  };
}

async function runSpotifyAction(action, params = {}) {
  const act = String(action || '').trim().toLowerCase();
  const clickTestId = async (sel) => {
    const btn = document.querySelector(sel);
    if (!btn) return false;
    const ok = await dispatchMainWorldClick(btn);
    setTimeout(() => { lastSentScrapeSig = ''; scrapeAndSendState(); }, 250);
    setTimeout(() => { lastSentScrapeSig = ''; scrapeAndSendState(); }, 900);
    return ok;
  };
  if (act === 'play_pause') return clickTestId('[data-testid="control-button-playpause"]');
  if (act === 'next') return clickTestId('[data-testid="control-button-skip-forward"]');
  if (act === 'prev') return clickTestId('[data-testid="control-button-skip-back"]');
  if (act === 'toggle_mute') return clickTestId('[data-testid="volume-bar-toggle-mute-button"]');
  if (act === 'toggle_like') {
    return clickTestId(
      '[data-testid="now-playing-widget"] button[aria-label*="Save to Your Library" i], [data-testid="now-playing-widget"] button[aria-label*="Zapisz w Bibliotece" i], [data-testid="now-playing-widget"] button[aria-label*="Remove from Your Library" i], [data-testid="now-playing-widget"] button[aria-label*="Usuń z Biblioteki" i], [data-testid="add-button"]'
    );
  }
  if (act === 'open_playlist') {
    const href = String((params && params.href) || '').trim();
    const name = String((params && params.name) || '').trim().toLowerCase();
    let target = null;
    if (href) {
      target = document.querySelector(`a[href="${href.replace(/"/g, '')}"]`);
    }
    if (!target && name) {
      const items = Array.from(document.querySelectorAll('nav [role="listitem"], [data-testid="rootlist-item"], a[href^="/playlist/"], a[href^="/album/"], a[href^="/collection/tracks"]'));
      target = items.find((el) => String(el.innerText || el.getAttribute('aria-label') || '').toLowerCase().includes(name)) || null;
    }
    if (target) {
      await dispatchMainWorldClick(target);
      await sleepMs(650);
      const playBig = document.querySelector('[data-testid="action-bar-row"] [data-testid="play-button"], main [data-testid="play-button"]');
      if (playBig) {
        await dispatchMainWorldClick(playBig);
      }
      setTimeout(() => { lastSentScrapeSig = ''; scrapeAndSendState(); }, 450);
      return true;
    }
  }
  return false;
}

async function switchDiscordAccount({ accountName } = {}) {
  const trigger = document.querySelector(
    '[class*="panels" i] [class*="avatarWrapper" i], [class*="panels" i] button[aria-label*="Set Status" i], [class*="panels" i] button[aria-label*="Ustaw status" i]'
  );
  if (!trigger) return false;
  try { trigger.click(); } catch {}
  await dispatchMainWorldClick(trigger);
  await sleepMs(350);

  const items = Array.from(document.querySelectorAll('[role="menuitem"]'));
  const switchItem = items.find((el) =>
    /switch account|przełącz kont/i.test(el.innerText || el.getAttribute('aria-label') || '')
  );
  if (!switchItem) return false;
  try { switchItem.click(); } catch {}
  await dispatchMainWorldClick(switchItem);

  if (accountName) {
    await sleepMs(400);
    const candidates = Array.from(document.querySelectorAll('[role="menuitem"], [role="button"], button'));
    let bestEl = null;
    let bestScore = 0;
    for (const c of candidates) {
      const score = matchNameScore(c.innerText || c.getAttribute('aria-label') || '', accountName);
      if (score > bestScore) {
        bestScore = score;
        bestEl = c;
      }
    }
    if (bestEl) {
      try { bestEl.click(); } catch {}
      await dispatchMainWorldClick(bestEl);
    }
  }
  setTimeout(scrapeAndSendState, 600);
  return true;
}

const DISCORD_VOICE_SELECTORS = {
  mute: 'button[aria-label*="Mute" i], button[aria-label*="Unmute" i], button[aria-label*="Wycisz" i], button[aria-label*="Odcisz" i], button[aria-label*="Wyłącz wyciszenie" i], button[aria-label*="Włącz mikrofon" i]',
  deafen: 'button[aria-label*="Deafen" i], button[aria-label*="Undeafen" i], button[aria-label*="Wyłącz dźwięk" i], button[aria-label*="Włącz dźwięk" i], button[aria-label*="Ogłusz" i], button[aria-label*="Wyłącz ogłuszenie" i], button[aria-label*="Odgłusz" i]',
  camera: 'button[aria-label*="Turn On Camera" i], button[aria-label*="Turn Off Camera" i], button[aria-label*="Włącz kamer" i], button[aria-label*="Wyłącz kamer" i]',
  leave: 'button[aria-label*="Disconnect" i], button[aria-label*="Rozłącz" i]',
  stop_share: 'button[aria-label*="Stop Streaming" i], button[aria-label*="Zatrzymaj transmisj" i], button[aria-label*="Zakończ transmisj" i]',
  start_share: 'button[aria-label*="Share Your Screen" i], button[aria-label*="Udostępnij ekran" i], button[aria-label*="Udostępnij swój ekran" i]'
};

const DISCORD_EXCLUDE_NON_SELF_RE = /kanał|channel|serwer|server|powiadom|notification|soundboard|tablic|czat|chat/i;

function findDiscordVoiceButton(kind) {
  const sel = DISCORD_VOICE_SELECTORS[kind];
  if (!sel) return null;
  const isSelfControl = kind === 'mute' || kind === 'deafen';
  const pickFrom = (root) => {
    if (!root) return null;
    const list = Array.from(root.querySelectorAll(sel));
    for (const el of list) {
      const lbl = String(el.getAttribute('aria-label') || '');
      if (isSelfControl && DISCORD_EXCLUDE_NON_SELF_RE.test(lbl)) continue;
      return el;
    }
    return null;
  };
  const panels = Array.from(
    document.querySelectorAll('section[aria-label*="User" i], section[aria-label*="Użytkownik" i], [class*="panels" i]')
  );
  for (const panel of panels) {
    const found = pickFrom(panel);
    if (found) return found;
  }
  return pickFrom(document);
}

function readDiscordToggleState(btn, kind) {
  if (!btn) return false;
  const ariaChecked = btn.getAttribute('aria-checked');
  const ariaPressed = btn.getAttribute('aria-pressed');
  const dataState = String(btn.getAttribute('data-state') || '').toLowerCase();
  const label = String(btn.getAttribute('aria-label') || '');

  const labelIndicatesActive =
    kind === 'mute'
      ? /\b(unmute|odcisz|wyłącz\s+wyciszenie|włącz\s+mikrofon)\b/i.test(label)
      : kind === 'deafen'
        ? /\b(undeafen|włącz\s+dźwięk|wyłącz\s+ogłuszenie|odgłusz)\b/i.test(label)
        : kind === 'camera'
          ? /\b(turn\s+off|wyłącz\s+kamer)\b/i.test(label)
          : false;

  if (ariaChecked === 'true' || ariaPressed === 'true' || dataState === 'checked') {
    return true;
  }
  if (ariaChecked === 'false' || ariaPressed === 'false') {
    return labelIndicatesActive;
  }
  if (labelIndicatesActive) {
    return true;
  }
  if (
    kind === 'mute' &&
    /\b(mute|wycisz)\b/i.test(label) &&
    !/\b(unmute|odcisz|wyłącz\s+wyciszenie)\b/i.test(label)
  ) {
    return false;
  }
  if (
    kind === 'deafen' &&
    /\b(deafen|ogłusz|wyłącz\s+dźwięk)\b/i.test(label) &&
    !/\b(undeafen|odgłusz|wyłącz\s+ogłuszenie|włącz\s+dźwięk)\b/i.test(label)
  ) {
    return false;
  }
  if (kind === 'camera' && /\b(turn\s+on|włącz\s+kamer)\b/i.test(label)) {
    return false;
  }

  try {
    if (btn.querySelector('[class*="strikethrough" i], [class*="slash" i]')) {
      return true;
    }
    if (/redGlow|muted|deafened/i.test(String(btn.className || ''))) {
      return true;
    }
  } catch {}
  return false;
}

function getDiscordButtonSig(kind) {
  const b = findDiscordVoiceButton(kind);
  if (!b) return 'none';
  return `${b.getAttribute('aria-checked') || ''}|${b.getAttribute('aria-pressed') || ''}|${b.getAttribute('aria-label') || ''}`;
}

async function runDiscordAction(action, params = {}) {
  const act = String(action || '').toLowerCase();

  if (act === 'join_voice') {
    return joinDiscordVoiceChannel(params);
  }
  if (act === 'call_contact') {
    return callDiscordContact(params);
  }
  if (act === 'open_server' || act === 'scan_server') {
    const targetGuildId = String(params.guildId || '').trim();
    const ok = await clickDiscordGuild(targetGuildId, params.guildName || '');
    for (let i = 0; i < 11; i += 1) {
      await sleepMs(200);
      let vcsCount = 0;
      try {
        vcsCount = scrapeDiscordVoiceChannels().length;
      } catch {}
      if (vcsCount > 0) break;
      if (targetGuildId && (window.location.pathname || '').includes(`/channels/${targetGuildId}`) && i >= 3) {
        break;
      }
    }
    lastSentScrapeSig = '';
    scrapeAndSendState();
    return ok;
  }
  if (act === 'switch_account') {
    return switchDiscordAccount(params);
  }

  if (!DISCORD_VOICE_SELECTORS[act]) return false;

  const btn = findDiscordVoiceButton(act);
  if (!btn) return false;

  const beforeSig = act === 'leave'
    ? String(Boolean(findDiscordVoiceButton('leave')))
    : getDiscordButtonSig(act);

  const ok = await dispatchMainWorldClick(btn);

  if (act === 'start_share') {
    let confirmed = false;
    for (const delayMs of [500, 1200, 2200]) {
      setTimeout(async () => {
        if (confirmed) return;
        const buttons = Array.from(document.querySelectorAll('button'));
        const goLive = buttons.find((b) =>
          /^(go live|rozpocznij transmisj[eę]|udostępnij|share)$/i.test((b.textContent || '').trim())
        );
        if (goLive) {
          confirmed = true;
          await dispatchMainWorldClick(goLive);
        }
        lastSentScrapeSig = '';
        setTimeout(scrapeAndSendState, 800);
        setTimeout(scrapeAndSendState, 2200);
      }, delayMs);
    }
  } else {
    if (act === 'mute' || act === 'deafen' || act === 'camera' || act === 'leave') {
      await sleepMs(120);
      const afterSig = act === 'leave'
        ? String(Boolean(findDiscordVoiceButton('leave')))
        : getDiscordButtonSig(act);
      if (afterSig === beforeSig && btn.isConnected) {
        await trustedClickElement(btn);
      }
    }
    lastSentScrapeSig = '';
    setTimeout(() => { lastSentScrapeSig = ''; scrapeAndSendState(); }, 160);
    setTimeout(() => { lastSentScrapeSig = ''; scrapeAndSendState(); }, 500);
    setTimeout(() => { lastSentScrapeSig = ''; scrapeAndSendState(); }, 1050);
  }
  return ok;
}

async function openFirstUnreadChat() {
  if (serviceInfo.type === 'whatsapp') {
    const parsed = parseWhatsAppState();
    const first = parsed.chats.find((c) => c.unreadCount > 0);
    if (first) return openWhatsAppChat(first.chatName);
  } else if (serviceInfo.type === 'messenger') {
    const parsed = parseMessengerState();
    const first = parsed.chats.find((c) => c.unreadCount > 0);
    if (first) return openMessengerChat(first.chatId, first.chatName);
  } else if (serviceInfo.type === 'teams') {
    const parsed = parseTeamsState();
    const first = parsed.chats.find((c) => c.unreadCount > 0);
    if (first) return openTeamsChat(first.chatId, first.chatName);
  } else if (serviceInfo.type === 'discord') {
    const parsed = parseDiscordState();
    const first = parsed.chats.find((c) => c.unreadCount > 0);
    if (first) return openDiscordChat(first.chatId, first.chatName);
  }
  return false;
}

function detectLoggedIn(chats) {
  const hasChats = Array.isArray(chats) && chats.length > 0;
  const host = (window.location.hostname || '').toLowerCase();
  const pathname = (window.location.pathname || '').toLowerCase();
  try {
    if (serviceInfo.type === 'whatsapp') {
      const hasMain = Boolean(document.querySelector('#pane-side, [data-testid="chat-list"], #main, [aria-label*="Lista czatów" i], [aria-label*="Chat list" i]'));
      const hasQr = Boolean(document.querySelector('canvas[aria-label*="Scan" i], canvas[aria-label*="Zeskanuj" i], [data-testid="qrcode"]'));
      return (hasChats || hasMain) && !hasQr;
    }
    if (serviceInfo.type === 'messenger') {
      const hasPw = Boolean(document.querySelector('form input[type="password"]'));
      if (hasPw) return false;
      return hasChats || Boolean(document.querySelector('a[href*="/t/"], [aria-label*="Czaty" i], [aria-label*="Chats" i]'));
    }
    if (serviceInfo.type === 'discord') {
      if (pathname.startsWith('/login') || pathname.startsWith('/register')) return false;
      return hasChats || Boolean(document.querySelector('[data-list-item-id^="guildsnav___"], [class*="panels" i] [class*="avatarWrapper" i], a[href^="/channels/"]'));
    }
    if (serviceInfo.type === 'teams') {
      if (host.includes('login.microsoftonline.com') || host.includes('login.live.com')) return false;
      return hasChats || Boolean(document.querySelector('[data-tid="chat-list-item"], [data-tid="app-bar-chat"], [data-tid="me-control-avatar"]'));
    }
    if (serviceInfo.type === 'spotify') {
      if (host.includes('accounts.spotify.com')) return false;
      if (document.querySelector('[data-testid="login-button"]')) return false;
      return Boolean(document.querySelector('[data-testid="user-widget-link"], [data-testid="now-playing-widget"], [data-testid="control-button-playpause"]'));
    }
    if (hasChats) return true;
    const hasPw = Boolean(document.querySelector('input[type="password"]'));
    if (hasPw) return false;
    if (/\/(login|signin|sign-in|auth)(\/|$)/i.test(pathname)) return false;
    return true;
  } catch {
    return hasChats;
  }
}

function detectAuthState(chats = []) {
  if (Array.isArray(chats) && chats.length > 0) {
    return { authRequired: false, authReason: '' };
  }
  if (detectLoggedIn(chats)) {
    return { authRequired: false, authReason: '' };
  }
  const host = (window.location.hostname || '').toLowerCase();
  const pathname = (window.location.pathname || '').toLowerCase();
  try {
    if (serviceInfo.type === 'whatsapp') {
      const hasSide = Boolean(document.querySelector('#pane-side, [data-testid="chat-list"], #main'));
      const qrEl = document.querySelector('canvas[aria-label*="Scan" i], canvas[aria-label*="Zeskanuj" i], [data-testid="qrcode"]');
      if (qrEl && isVisibleAuthEl(qrEl) && !hasSide) {
        return { authRequired: true, authReason: 'Zeskanuj kod QR w CommHub' };
      }
      return { authRequired: false, authReason: '' };
    }
    if (serviceInfo.type === 'messenger') {
      if (pathname.startsWith('/login')) {
        return { authRequired: true, authReason: 'Zaloguj się w CommHub' };
      }
      const pw = document.querySelector('form input[type="password"]');
      if (pw && isVisibleAuthEl(pw)) {
        return { authRequired: true, authReason: 'Zaloguj się w CommHub' };
      }
      const blocker = detectMessengerBlocker();
      if (blocker) {
        return { authRequired: true, authReason: blocker };
      }
      return { authRequired: false, authReason: '' };
    }
    if (serviceInfo.type === 'discord') {
      if (pathname.startsWith('/login') || pathname.startsWith('/register')) {
        return { authRequired: true, authReason: 'Zaloguj się w CommHub' };
      }
      const pw = document.querySelector('form input[type="password"]');
      if (pw && isVisibleAuthEl(pw)) {
        return { authRequired: true, authReason: 'Zaloguj się w CommHub' };
      }
      return { authRequired: false, authReason: '' };
    }
    if (serviceInfo.type === 'teams') {
      if (host.includes('login.microsoftonline.com') || host.includes('login.live.com')) {
        return { authRequired: true, authReason: 'Zaloguj się w CommHub' };
      }
      const pw = document.querySelector('form input[type="password"]');
      if (pw && isVisibleAuthEl(pw)) {
        return { authRequired: true, authReason: 'Zaloguj się w CommHub' };
      }
      return { authRequired: false, authReason: '' };
    }
    if (serviceInfo.type === 'spotify') {
      if (host.includes('accounts.spotify.com')) {
        return { authRequired: true, authReason: 'Zaloguj się do Spotify w CommHub' };
      }
      const loginBtn = document.querySelector('[data-testid="login-button"]');
      if (loginBtn && isVisibleAuthEl(loginBtn)) {
        return { authRequired: true, authReason: 'Zaloguj się do Spotify w CommHub' };
      }
      return { authRequired: false, authReason: '' };
    }
    const pw = document.querySelector('input[type="password"]');
    if (pw && isVisibleAuthEl(pw)) {
      return { authRequired: true, authReason: 'Wymaga logowania' };
    }
    if (/\/(login|signin|sign-in|auth)(\/|$)/i.test(pathname)) {
      return { authRequired: true, authReason: 'Wymaga logowania' };
    }
    return { authRequired: false, authReason: '' };
  } catch {
    return { authRequired: false, authReason: '' };
  }
}

function collectDomDebugProbe(chats = []) {
  try {
    const pwNodes = Array.from(document.querySelectorAll('form input[type="password"], input[type="password"]'));
    const pwVisible = pwNodes.some((el) => isVisibleAuthEl(el));
    const qrNodes = Array.from(document.querySelectorAll('canvas[aria-label*="Scan" i], canvas[aria-label*="Zeskanuj" i], [data-testid="qrcode"]'));
    const qrVisible = qrNodes.some((el) => isVisibleAuthEl(el));
    const msgLinks = Array.from(document.querySelectorAll('a[href*="/t/"]'));
    const msgLinksWide = msgLinks.filter((el) => {
      try {
        const r = el.getBoundingClientRect();
        return r.width >= 110 && r.height >= 28;
      } catch {
        return false;
      }
    }).length;
    const headings = [];
    for (const h of document.querySelectorAll('h1, h2, [role="heading"]')) {
      if (headings.length >= 2) break;
      if (!isVisibleAuthEl(h)) continue;
      const txt = (h.innerText || h.textContent || '').replace(/\s+/g, ' ').trim();
      if (txt && txt.length >= 2) {
        headings.push(txt.slice(0, 80));
      }
    }
    const rawBodyText = ((document.body && (document.body.innerText || document.body.textContent)) || '')
      .replace(/\s+/g, ' ')
      .trim();
    const hasChats = Array.isArray(chats) && chats.length > 0;
    return {
      host: String(window.location.hostname || ''),
      pathname: String(window.location.pathname || '').slice(0, 120),
      readyState: String(document.readyState || ''),
      visibilityState: String(document.visibilityState || ''),
      hidden: Boolean(document.hidden),
      bodyLen: rawBodyText.length,
      bodyTextSample: hasChats ? '' : rawBodyText.slice(0, 140),
      viewport: { w: window.innerWidth || 0, h: window.innerHeight || 0 },
      chatsScraped: hasChats ? chats.length : 0,
      hasPasswordInput: { total: pwNodes.length, visible: pwVisible },
      hasQrCanvas: { total: qrNodes.length, visible: qrVisible },
      hasPaneSide: Boolean(document.querySelector('#pane-side, [data-testid="chat-list"], #main')),
      messengerLinksTotal: msgLinks.length,
      messengerLinksWide: msgLinksWide,
      headings
    };
  } catch {
    return {
      host: String(window.location.hostname || ''),
      pathname: String(window.location.pathname || '').slice(0, 120),
      readyState: String(document.readyState || ''),
      viewport: { w: 0, h: 0 },
      chatsScraped: Array.isArray(chats) ? chats.length : 0,
      headings: []
    };
  }
}

function getMediaPlaceholder(el) {
  if (!el) return '';
  if (el.querySelector('audio, [data-testid="audio-play"], [aria-label*="voice message" i], [aria-label*="wiadomość głosowa" i]')) {
    return '[Wiadomość głosowa]';
  }
  if (el.querySelector('video, [data-testid="media-state-video"]')) {
    return '[Wideo]';
  }
  if (el.querySelector('img[src^="blob:"], img[src*="scontent"], img[src*="cdn.discordapp.com/attachments"], [data-testid="image-thumb"]')) {
    return '[Zdjęcie]';
  }
  if (el.querySelector('[data-testid="document-thumb"], a[download]')) {
    return '[Plik]';
  }
  if (el.querySelector('[class*="embed" i], [class*="attachment" i]')) {
    return '[Załącznik]';
  }
  return '';
}

function isLikelyAvatarImage(img, rect) {
  if (!img || !rect) return true;
  if (img.closest('[data-testid*="avatar" i], [class*="avatar" i], [role="img"][aria-label*="avatar" i]')) {
    return true;
  }
  const alt = ((img.getAttribute('alt') || '') + ' ' + (img.getAttribute('aria-label') || '')).trim();
  if (/przeczytano|wyświetlono|seen\s+by|delivered|zdjęcie profilowe|profile\s+(photo|picture)|avatar/i.test(alt)) {
    return true;
  }
  const src = img.currentSrc || img.src || '';
  if (/static\.xx\.fbcdn\.net\/images\/emoji|\/emoji\/|rsrc\.php|twemoji/i.test(src)) {
    return true;
  }
  const isSmallSquare = Math.abs(rect.width - rect.height) <= 8 && rect.width <= 96;
  if (isSmallSquare) {
    try {
      const checkRound = (el) => {
        if (!el) return false;
        const br = String(window.getComputedStyle(el).borderRadius || '').trim();
        if (br.includes('50%') || br.includes('999')) return true;
        const px = Number.parseFloat(br);
        return Number.isFinite(px) && px >= rect.width / 2 - 3;
      };
      if (checkRound(img) || checkRound(img.parentElement)) return true;
    } catch {}
  }
  return false;
}

function hasContentPhoto(node) {
  if (!node) return false;
  const imgs = node.querySelectorAll('img');
  for (let i = 0; i < imgs.length; i += 1) {
    const img = imgs[i];
    const rect = img.getBoundingClientRect();
    if (rect.width < 72 || rect.height < 72) continue;
    if (isLikelyAvatarImage(img, rect)) continue;
    return true;
  }
  return false;
}

function extractMessageImages(node, maxImages = 3) {
  if (!node || maxImages <= 0) return [];
  const imgs = Array.from(node.querySelectorAll('img'));
  if (!imgs.length) return [];
  const seen = new Set();
  const out = [];
  for (let i = 0; i < imgs.length && out.length < maxImages; i += 1) {
    const img = imgs[i];
    const rect = img.getBoundingClientRect();
    // Strictly require RENDERED size (prevents 14px/28px HiDPI avatars from matching!)
    if (rect.width < 72 || rect.height < 72) continue;
    if (img.complete && img.naturalWidth > 0 && (img.naturalWidth < 48 || img.naturalHeight < 48)) {
      continue;
    }
    if (isLikelyAvatarImage(img, rect)) continue;
    const alt = (img.getAttribute('alt') || '').trim();
    if (img.classList.contains('emoji') || (alt.length > 0 && alt.length <= 2 && rect.width <= 80)) {
      continue;
    }
    const src = img.currentSrc || img.src || '';
    if (!src || seen.has(src)) continue;
    seen.add(src);
    if (src.startsWith('data:image/')) {
      out.push({ dataUrl: src });
      continue;
    }
    try {
      const nw = img.naturalWidth || Math.round(rect.width);
      const nh = img.naturalHeight || Math.round(rect.height);
      if (nw > 0 && nh > 0 && img.complete) {
        const scale = nw > 480 ? 480 / nw : 1;
        const cw = Math.max(1, Math.round(nw * scale));
        const ch = Math.max(1, Math.round(nh * scale));
        const canvas = document.createElement('canvas');
        canvas.width = cw;
        canvas.height = ch;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, cw, ch);
        const dataUrl = canvas.toDataURL('image/jpeg', 0.78);
        if (dataUrl && dataUrl.startsWith('data:image/')) {
          out.push({ dataUrl });
          continue;
        }
      }
    } catch {
      // Cross-origin tainted canvas: let main.js fetch with session cookies
    }
    if (/^https?:\/\//i.test(src)) {
      out.push({ src });
    }
  }
  return out;
}

function attachImagesBudget(messages, maxTotal = 12) {
  let remaining = maxTotal;
  for (let i = messages.length - 1; i >= 0 && remaining > 0; i -= 1) {
    const m = messages[i];
    if (!m._node) continue;
    const imgs = extractMessageImages(m._node, Math.min(3, remaining));
    if (imgs.length > 0) {
      m.images = imgs;
      remaining -= imgs.length;
      if (m.text === '[Zdjęcie]' || m.text === '[Załącznik]') {
        m.text = '';
      }
    }
    delete m._node;
  }
  for (let i = 0; i < messages.length; i += 1) {
    if (messages[i]._node) delete messages[i]._node;
  }
  return messages;
}

function findContentPhotoEl(node) {
  if (!node || typeof node.querySelectorAll !== 'function') return null;
  const imgs = node.querySelectorAll('img');
  for (let i = 0; i < imgs.length; i += 1) {
    const img = imgs[i];
    const rect = img.getBoundingClientRect();
    if (rect.width < 72 || rect.height < 72) continue;
    if (isLikelyAvatarImage(img, rect)) continue;
    return img;
  }
  return null;
}

function isTimestampOrDateOnly(rawText) {
  const empty = { kind: 'none', time: '', dateLabel: '', datePart: '', isSelfHint: false };
  if (rawText == null) return empty;
  const cleaned = String(rawText)
    .replace(/[\u200B-\u200F\u202A-\u202E\uFEFF]/g, '')
    .replace(/\u00A0/g, ' ')
    .trim();
  if (!cleaned || cleaned.length > 96) return empty;

  const extractTime = (s) => {
    const m = s.match(/\b(\d{1,2}:\d{2}(?:\s*[ap]\.?m\.?)?)\b/i);
    return m ? m[1].replace(/\s+/g, ' ').trim() : '';
  };

  const stripTrailingTime = (s) =>
    s
      .replace(/(?:[,\s•·\-–]+|\s+(?:o|at)\s+)?\d{1,2}:\d{2}(?:\s*[ap]\.?m\.?)?\s*$/i, '')
      .replace(/[,\s•·\-–]+$/g, '')
      .trim();

  const classifySingleLine = (line) => {
    const s = String(line || '').replace(/\s+/g, ' ').trim();
    if (!s) return empty;
    const isSelfHint = /^(wysłałeś|wysłałaś|you\s+sent)(?:\s|$|[,:•·])/i.test(s);

    // Pure time (e.g. "20:15", "8:15 PM", "o 20:15")
    if (/^(?:(?:o|at)\s+)?\d{1,2}:\d{2}(?:\s*[ap]\.?m\.?)?$/i.test(s)) {
      const time = extractTime(s);
      return { kind: 'time', time, dateLabel: '', datePart: '', isSelfHint: false };
    }

    // Status-only phrases (PL + EN), optionally with time
    if (
      /^(?:wysłano|wyświetlono(?:\s+(?:przez\s+.{1,36}|o\s+\d{1,2}:\d{2}))?|przeczytano|dostarczono|wysłana|sent|seen(?:\s+by\s+.{1,36})?|delivered|aktywn[yae](?:\(a\)|\/a|-a)?(?:\s+teraz)?|active\s+now|pisze(?:\.\.\.|…)?|typing(?:\.\.\.|…)?|odpowiedz|reply|więcej|more|edytowano|edited)(?:\s*(?:[•·,]|o|at)\s*\d{1,2}:\d{2}(?:\s*[ap]\.?m\.?)?)?$/i.test(s) ||
      /^(?:wysłałeś|wysłałaś|you\s+sent)(?:\s+(?:zdjęcie|zdjęcia|wideo|film|plik|załącznik|wiadomość\s+głosową|naklejkę|gif|a\s+photo|photos|a\s+video|a\s+file|an\s+attachment|a\s+voice\s+message|a\s+sticker|a\s+gif))?(?:\s*(?:[•·,]|o|at)\s*\d{1,2}:\d{2}(?:\s*[ap]\.?m\.?)?)?$/i.test(s)
    ) {
      return { kind: 'status', time: extractTime(s), dateLabel: '', datePart: '', isSelfHint };
    }

    // Relative dates: Dzisiaj, Dziś, Wczoraj, Przedwczoraj, Today, Yesterday (+ optional time)
    if (
      /^(?:dzisiaj|dziś|wczoraj|przedwczoraj|today|yesterday)(?:(?:[,\s•·\-–]+|\s+(?:o|at)\s+)\d{1,2}:\d{2}(?:\s*[ap]\.?m\.?)?)?$/i.test(s)
    ) {
      const time = extractTime(s);
      const datePart = stripTrailingTime(s) || s;
      return { kind: 'date', time, dateLabel: s, datePart, isSelfHint: false };
    }

    // Weekday (+ optional date or time): pon., wt., śr., czw., pt., sob., niedz., Mon..Sun
    if (
      /^(?:pon\.?|poniedziałek|wt\.?|wtorek|śr\.?|środa|czw\.?|czwartek|pt\.?|piątek|sob\.?|sobota|niedz\.?|ndz\.?|niedziela|mon\.?|monday|tue\.?|tues\.?|tuesday|wed\.?|wednesday|thu\.?|thur\.?|thurs\.?|thursday|fri\.?|friday|sat\.?|saturday|sun\.?|sunday)(?:\s+\d{1,2}[./]\d{1,2})?(?:(?:[,\s•·\-–]+|\s+(?:o|at)\s+)\d{1,2}:\d{2}(?:\s*[ap]\.?m\.?)?)?$/i.test(s)
    ) {
      const time = extractTime(s);
      const datePart = stripTrailingTime(s) || s;
      return { kind: 'date', time, dateLabel: s, datePart, isSelfHint: false };
    }

    // Day + month name (+ optional year & time): "26 gru", "26 gru, 20:15", "26 grudnia 2026, 20:15", "26 Dec 19:40"
    const monthRe = '(?:sty(?:czeń|cznia|\\.)?|lut(?:y|ego|\\.)?|mar(?:zec|ca|\\.)?|kwi(?:ecień|etnia|\\.)?|maj(?:a)?|cze(?:rwiec|rwca|\\.)?|lip(?:iec|ca|\\.)?|sie(?:rpień|rpnia|\\.)?|wrz(?:esień|eśnia|\\.)?|paź(?:dziernik|dziernika|\\.)?|lis(?:topad|topada|\\.)?|gru(?:dzień|dnia|\\.)?|jan(?:uary|\\.)?|feb(?:ruary|\\.)?|mar(?:ch|\\.)?|apr(?:il|\\.)?|may|jun(?:e|\\.)?|jul(?:y|\\.)?|aug(?:ust|\\.)?|sep(?:t|tember|\\.)?|oct(?:ober|\\.)?|nov(?:ember|\\.)?|dec(?:ember|\\.)?)';
    const dayMonthRe = new RegExp(`^\\d{1,2}\\.?\\s+${monthRe}(?:\\s+\\d{4})?(?:(?:[,\\s•·\\-–]+|\\s+(?:o|at)\\s+)\\d{1,2}:\\d{2}(?:\\s*[ap]\\.?m\\.?)?)?$`, 'i');
    const monthDayRe = new RegExp(`^${monthRe}\\s+\\d{1,2}(?:,?\\s+\\d{4})?(?:(?:[,\\s•·\\-–]+|\\s+(?:o|at)\\s+)\\d{1,2}:\\d{2}(?:\\s*[ap]\\.?m\\.?)?)?$`, 'i');
    if (dayMonthRe.test(s) || monthDayRe.test(s)) {
      const time = extractTime(s);
      const datePart = stripTrailingTime(s) || s;
      return { kind: 'date', time, dateLabel: s, datePart, isSelfHint: false };
    }

    // Numeric dates: 26.12.2026, 26.12.2026, 20:15, 2026-12-26, 12/26/2026
    if (
      /^(?:\d{1,2}[./-]\d{1,2}[./-]\d{2,4}|\d{4}-\d{2}-\d{2})(?:(?:[,\s•·\-–]+|\s+(?:o|at)\s+)\d{1,2}:\d{2}(?:\s*[ap]\.?m\.?)?)?$/i.test(s)
    ) {
      const time = extractTime(s);
      const datePart = stripTrailingTime(s) || s;
      return { kind: 'date', time, dateLabel: s, datePart, isSelfHint: false };
    }

    return empty;
  };

  const lines = cleaned.split(/\r?\n+/).map((l) => l.trim()).filter(Boolean);
  if (lines.length === 0) return empty;
  if (lines.length === 1) return classifySingleLine(lines[0]);

  let hasDate = false;
  let hasTime = false;
  let time = '';
  let dateLabel = '';
  let datePart = '';
  let isSelfHint = false;
  for (let i = 0; i < lines.length; i += 1) {
    const res = classifySingleLine(lines[i]);
    if (res.kind === 'none') return empty;
    if (res.isSelfHint) isSelfHint = true;
    if (res.time && !time) time = res.time;
    if (res.kind === 'date') {
      hasDate = true;
      if (!dateLabel) dateLabel = res.dateLabel;
      if (!datePart) datePart = res.datePart;
    } else if (res.kind === 'time') {
      hasTime = true;
    }
  }
  if (hasDate) return { kind: 'date', time, dateLabel, datePart, isSelfHint };
  if (hasTime) return { kind: 'time', time, dateLabel: '', datePart: '', isSelfHint };
  return { kind: 'status', time, dateLabel: '', datePart: '', isSelfHint };
}

function stripTrailingEmbeddedTime(rawText, existingTime = '') {
  const src = String(rawText || '').replace(/[\u200B-\u200F\u202A-\u202E\uFEFF]/g, '');
  let time = String(existingTime || '').trim();
  const lines = src.split(/\r?\n/);
  while (lines.length > 0 && !lines[lines.length - 1].trim()) {
    lines.pop();
  }
  if (lines.length >= 2) {
    while (lines.length >= 2) {
      const tail = lines[lines.length - 1].trim();
      const cls = isTimestampOrDateOnly(tail);
      if (cls.kind === 'time' || cls.kind === 'status') {
        if (!time && cls.time) time = cls.time;
        lines.pop();
        while (lines.length > 0 && !lines[lines.length - 1].trim()) {
          lines.pop();
        }
      } else {
        break;
      }
    }
  }
  return {
    text: lines.join('\n').trim(),
    time
  };
}

function postProcessScrapedMessages(rawMessages, opts = {}) {
  const src = Array.isArray(rawMessages) ? rawMessages : [];
  const activeChatLow = String(opts.activeChat || '').trim().toLowerCase();
  const out = [];
  let pendingDateLabel = '';
  let pendingTime = '';
  let lastDateLabel = '';

  const isPlaceholderOnly = (t) => /^\[(zdjęcie|załącznik)\]$/i.test(String(t || '').trim());

  for (let i = 0; i < src.length; i += 1) {
    const raw = src[i];
    if (!raw || typeof raw !== 'object') continue;
    const images = Array.isArray(raw.images) ? raw.images.filter(Boolean) : [];
    const hasImages = images.length > 0;
    const cleaned = stripTrailingEmbeddedTime(raw.text || '', raw.time || '');
    let text = cleaned.text;
    let time = cleaned.time;
    let outgoing = Boolean(raw.outgoing);
    let sender = outgoing ? 'Ty' : String(raw.sender || '').trim();

    if (!outgoing && sender) {
      if (/^(ty|you)$/i.test(sender) || isTimestampOrDateOnly(sender).kind !== 'none') {
        sender = '';
      }
    }

    const ts = isTimestampOrDateOnly(text);

    // Case 1: no images and row is timestamp/date/status divider
    if (!hasImages && (raw.isDateDivider || ts.kind !== 'none')) {
      if (ts.kind === 'time') {
        const prev = out.length > 0 ? out[out.length - 1] : null;
        if (prev && !prev.time && ts.time) {
          prev.time = ts.time;
        } else if (ts.time) {
          pendingTime = ts.time;
        }
        continue;
      }
      if (ts.kind === 'date' || raw.isDateDivider) {
        const prev = out.length > 0 ? out[out.length - 1] : null;
        const dPart = ts.datePart || ts.dateLabel || text;
        if (prev && prev.images && prev.images.length > 0 && !prev.time && ts.time) {
          prev.time = ts.time;
          if (dPart && dPart.toLowerCase() !== lastDateLabel.toLowerCase()) {
            if (!prev.dateLabel) prev.dateLabel = dPart;
            lastDateLabel = dPart;
          }
          continue;
        }
        if (dPart) pendingDateLabel = dPart;
        if (ts.time) pendingTime = ts.time;
        continue;
      }
      if (ts.kind === 'status') {
        const prev = out.length > 0 ? out[out.length - 1] : null;
        if (prev && ts.time && !prev.time) prev.time = ts.time;
        if (prev && ts.isSelfHint && prev.images && prev.images.length > 0 && !prev.text) {
          prev.outgoing = true;
          prev.sender = 'Ty';
        }
        continue;
      }
    }

    // Case 2: row has image(s) and its text is solely timestamp/date/status
    if (hasImages && ts.kind !== 'none') {
      if (!time && ts.time) time = ts.time;
      if (ts.kind === 'date' && ts.datePart && !pendingDateLabel) {
        pendingDateLabel = ts.datePart;
      }
      if (ts.isSelfHint) {
        outgoing = true;
        sender = 'Ty';
      }
      text = '';
    }

    // Drop completely empty non-image messages
    if (!hasImages && !text) continue;

    // Case 3: merge duplicate [Zdjęcie] placeholder + actual image on same side
    const prev = out.length > 0 ? out[out.length - 1] : null;
    if (
      prev &&
      prev.outgoing === outgoing &&
      !prev.images.length &&
      isPlaceholderOnly(prev.text) &&
      hasImages
    ) {
      prev.images = images;
      prev.text = isPlaceholderOnly(text) ? '' : text;
      if (!prev.time && time) prev.time = time;
      if (!prev.sender && sender) prev.sender = sender;
      if (!prev.dateLabel && pendingDateLabel && pendingDateLabel.toLowerCase() !== lastDateLabel.toLowerCase()) {
        prev.dateLabel = pendingDateLabel;
        lastDateLabel = pendingDateLabel;
      }
      pendingDateLabel = '';
      pendingTime = '';
      continue;
    }
    if (
      prev &&
      prev.outgoing === outgoing &&
      prev.images.length > 0 &&
      !hasImages &&
      isPlaceholderOnly(text)
    ) {
      if (!prev.time && time) prev.time = time;
      continue;
    }

    let dateLabel = String(raw.dateLabel || '').trim();
    if (!dateLabel && pendingDateLabel) {
      if (pendingDateLabel.toLowerCase() !== lastDateLabel.toLowerCase()) {
        dateLabel = pendingDateLabel;
        lastDateLabel = pendingDateLabel;
      }
      pendingDateLabel = '';
    } else if (dateLabel) {
      lastDateLabel = dateLabel;
      pendingDateLabel = '';
    }

    if (!time && pendingTime) {
      time = pendingTime;
      pendingTime = '';
    } else if (time && pendingTime) {
      pendingTime = '';
    }

    out.push({
      id: raw.id || `m_${out.length}`,
      sender,
      text: text.slice(0, 1200),
      time,
      dateLabel,
      outgoing,
      images
    });
  }

  // Group detection & incoming author propagation
  const distinctIncoming = new Set();
  const distinctNonActive = new Set();
  for (let i = 0; i < out.length; i += 1) {
    const m = out[i];
    if (m.outgoing) continue;
    const sLow = String(m.sender || '').trim().toLowerCase();
    if (!sLow || sLow === 'rozmówca' || sLow === 'użytkownik') continue;
    distinctIncoming.add(sLow);
    if (!activeChatLow || sLow !== activeChatLow) {
      distinctNonActive.add(sLow);
    }
  }
  const detectedGroup = Boolean(opts.isGroup) || distinctNonActive.size >= 1 || distinctIncoming.size >= 2;

  let lastIncomingSender = '';
  for (let i = 0; i < out.length; i += 1) {
    const m = out[i];
    if (m.outgoing) {
      m.sender = 'Ty';
      lastIncomingSender = '';
    } else if (m.sender && m.sender.toLowerCase() !== 'rozmówca' && m.sender.toLowerCase() !== 'użytkownik') {
      if (detectedGroup && activeChatLow && m.sender.toLowerCase() === activeChatLow && lastIncomingSender) {
        m.sender = lastIncomingSender;
      } else {
        lastIncomingSender = m.sender;
      }
    } else {
      m.sender = lastIncomingSender || String(opts.activeChat || '').trim() || 'Rozmówca';
    }
  }

  return { messages: out, isGroup: detectedGroup };
}

function isFlexEndHorizontal(el, stopAt) {
  let cur = el;
  let steps = 0;
  while (cur && cur !== stopAt && steps < 5) {
    try {
      const cs = typeof window !== 'undefined' && typeof window.getComputedStyle === 'function'
        ? window.getComputedStyle(cur)
        : null;
      if (cs) {
        const fd = String(cs.flexDirection || 'row').toLowerCase();
        const isCol = fd.startsWith('column');
        const jc = String(cs.justifyContent || '').toLowerCase();
        const ai = String(cs.alignItems || '').toLowerCase();
        const as = String(cs.alignSelf || '').toLowerCase();
        if (!isCol && (jc === 'flex-end' || jc === 'end' || jc === 'right')) {
          return true;
        }
        if (isCol && (ai === 'flex-end' || ai === 'end')) {
          return true;
        }
        if (as === 'flex-end' || as === 'end') {
          const parentCs = cur.parentElement && typeof window.getComputedStyle === 'function'
            ? window.getComputedStyle(cur.parentElement)
            : null;
          if (parentCs && String(parentCs.flexDirection || 'row').toLowerCase().startsWith('column')) {
            return true;
          }
        }
      }
    } catch {}
    cur = cur.parentElement;
    steps += 1;
  }
  return false;
}

function detectWhatsAppOutgoing(node, listRect, dataId = '') {
  if (!node) return false;
  const did = String(dataId || '').trim();

  // 1. Explicit data-id prefix
  if (/^true_/i.test(did)) return true;
  if (/^false_/i.test(did)) return false;

  // 2. Explicit classes
  const hasClass = (el, cls) => Boolean(el && el.classList && typeof el.classList.contains === 'function' && el.classList.contains(cls));
  const safeClosest = (el, sel) => (el && typeof el.closest === 'function' ? el.closest(sel) : null);
  const safeQS = (el, sel) => (el && typeof el.querySelector === 'function' ? el.querySelector(sel) : null);
  const safeQSA = (el, sel) => (el && typeof el.querySelectorAll === 'function' ? Array.from(el.querySelectorAll(sel)) : []);

  if (hasClass(node, 'message-out') || safeClosest(node, '.message-out') || safeQS(node, '.message-out')) {
    return true;
  }
  if (hasClass(node, 'message-in') || safeClosest(node, '.message-in') || safeQS(node, '.message-in')) {
    return false;
  }

  // 3. Delivery / tail icons (never count icons inside quoted message preview)
  const outIconSel =
    '[data-icon="tail-out"], [data-icon="msg-check"], [data-icon="msg-dblcheck"], [data-icon="msg-time"], ' +
    '[data-icon="status-check"], [data-icon="status-dblcheck"], [data-icon*="dblcheck" i], ' +
    '[data-testid="msg-dblcheck"], [data-testid="msg-check"], [data-testid="status-dblcheck"], [data-testid="status-check"], ' +
    '[aria-label*="Przeczytano" i], [aria-label*="Dostarczono" i], [aria-label*="Wysłano" i], ' +
    '[aria-label*="Oczekuje" i], [aria-label*="Read" i], [aria-label*="Delivered" i]';
  const outIcons = safeQSA(node, outIconSel);
  for (let i = 0; i < outIcons.length; i += 1) {
    if (!safeClosest(outIcons[i], '[data-testid="quoted-message"]')) {
      return true;
    }
  }
  const inTail = safeQS(node, '[data-icon="tail-in"]');
  if (inTail && !safeClosest(inTail, '[data-testid="quoted-message"]')) {
    return false;
  }

  // 4. Inner bubble/content geometry (NEVER measure full-width [role="row"])
  const contentEl =
    safeQS(node, '[data-testid="msg-container"], [data-pre-plain-text], .copyable-text, .selectable-text, [data-testid="msg-text"]') ||
    (typeof findContentPhotoEl === 'function' ? findContentPhotoEl(node) : null);

  if (contentEl && listRect && listRect.width > 180) {
    let bubbleBox = null;
    let cur = contentEl;
    let steps = 0;
    while (cur && cur !== node && steps < 6) {
      if (typeof cur.getBoundingClientRect === 'function') {
        const r = cur.getBoundingClientRect();
        if (r.width > 0 && r.width < listRect.width * 0.86) {
          bubbleBox = r;
        }
      }
      cur = cur.parentElement;
      steps += 1;
    }
    if (bubbleBox) {
      const leftGap = bubbleBox.left - listRect.left;
      const rightGap = listRect.right - bubbleBox.right;
      const bCenter = bubbleBox.left + bubbleBox.width / 2;
      const listCenter = listRect.left + listRect.width / 2;
      if (bCenter > listCenter + 12 || (rightGap < 120 && leftGap > rightGap + 30)) {
        return true;
      }
      if (bCenter < listCenter - 12 || (leftGap < 120 && rightGap > leftGap + 30)) {
        return false;
      }
    }
  }

  // 5. WhatsApp outgoing green bubble background (dark #005C4B/#144D37 or light #D9FDD3/#DCF8C6)
  {
    let cur = contentEl || node;
    let steps = 0;
    while (cur && steps < 6) {
      try {
        const cs = typeof window !== 'undefined' && typeof window.getComputedStyle === 'function'
          ? window.getComputedStyle(cur)
          : null;
        if (cs && cs.backgroundColor) {
          const m = String(cs.backgroundColor).match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*([\d.]+))?\s*\)/i);
          if (m) {
            const r = Number(m[1]);
            const g = Number(m[2]);
            const b = Number(m[3]);
            const a = m[4] !== undefined ? Number(m[4]) : 1;
            if (a >= 0.2 && g >= 60 && (g - r) >= 18 && (g - b) >= 8) {
              return true;
            }
          }
        }
      } catch {}
      if (cur === node) break;
      cur = cur.parentElement;
      steps += 1;
    }
  }

  // 6. CSS horizontal flex-end / end / right alignment
  if (contentEl && typeof isFlexEndHorizontal === 'function' && isFlexEndHorizontal(contentEl, node)) {
    return true;
  }

  return false;
}

function scrapeWhatsAppMessages(limit = 25) {
  const main = document.querySelector('#main');
  if (!main) return { activeChat: '', isGroup: false, messages: [] };
  const activeChat = getWhatsAppActiveChatName();
  const listEl = main.querySelector('[role="application"], [role="grid"], [data-testid="conversation-panel-messages"]') || main;
  const listRect = listEl.getBoundingClientRect();

  const hasGroupJid = Boolean(main.querySelector('[data-id*="@g.us"]'));
  const headerSub = String(main.querySelector('header span[title]')?.getAttribute('title') || '').trim();
  const isGroup =
    hasGroupJid ||
    /,\s*/.test(headerSub) ||
    /\b(grupy|grupa|group|członk|uczestni|members)\b/i.test(headerSub);

  let nodes = Array.from(main.querySelectorAll('[role="row"]')).filter(
    (r) => !r.querySelector('[role="row"]')
  );
  if (!nodes.length) {
    nodes = Array.from(main.querySelectorAll('div.message-in, div.message-out')).filter(
      (r) => !r.querySelector('div.message-in, div.message-out')
    );
  }

  const messages = [];
  const seenDataIds = new Set();
  const jidToSender = new Map();
  let lastIncomingSender = '';
  let lastIncomingJid = '';
  const slice = nodes.slice(-Math.max(1, limit * 3));

  for (let i = 0; i < slice.length; i += 1) {
    const node = slice[i];
    const dataIdEl = node.hasAttribute('data-id')
      ? node
      : (node.querySelector('[data-id]') || node.closest('[data-id]'));
    const dataId = dataIdEl ? String(dataIdEl.getAttribute('data-id') || '').trim() : '';
    const hasPhoto = hasContentPhoto(node);
    const hasMsgContainer =
      Boolean(dataId) ||
      node.classList.contains('message-in') ||
      node.classList.contains('message-out') ||
      Boolean(node.querySelector('.message-in, .message-out, [data-pre-plain-text], .selectable-text, [data-testid="msg-text"], [data-testid="msg-container"]')) ||
      hasPhoto;

    if (!hasMsgContainer) {
      const divText = String(node.innerText || node.textContent || '').trim();
      const ts = isTimestampOrDateOnly(divText);
      if (ts.kind === 'date') {
        messages.push({
          id: `wa_div_${i}`,
          sender: '',
          text: divText,
          time: ts.time || '',
          outgoing: false,
          isDateDivider: true,
          images: []
        });
      }
      continue;
    }

    if (dataId && seenDataIds.has(dataId)) continue;
    if (dataId) seenDataIds.add(dataId);

    const outgoing = detectWhatsAppOutgoing(node, listRect, dataId);

    let senderJid = '';
    if (dataId.includes('@g.us')) {
      const parts = dataId.split('_');
      if (parts.length >= 4) senderJid = parts.slice(3).join('_').trim();
    }

    let sender = outgoing ? 'Ty' : '';
    let time = '';
    const preEl = node.hasAttribute('data-pre-plain-text') ? node : node.querySelector('[data-pre-plain-text]');
    if (preEl) {
      const pre = preEl.getAttribute('data-pre-plain-text') || '';
      const m = pre.match(/\[([^\]]+)\]\s*([^:]*):/);
      if (m) {
        const rawTime = m[1].trim();
        const tm = rawTime.match(/(\d{1,2}:\d{2})/);
        time = tm ? tm[1] : rawTime;
        if (!outgoing && m[2].trim()) sender = m[2].trim();
      }
    }
    if (!outgoing && !sender) {
      const authorEl = node.querySelector('span[data-testid="author"], [data-testid="msg-author"], span[aria-label][dir="auto"] > span');
      const rawAuthor = authorEl ? (authorEl.textContent || '').trim() : '';
      if (rawAuthor && rawAuthor.length <= 48 && isTimestampOrDateOnly(rawAuthor).kind === 'none') {
        sender = rawAuthor;
      }
    }
    if (!outgoing && !sender && isGroup) {
      const spans = node.querySelectorAll('span[dir="auto"]');
      for (let si = 0; si < Math.min(spans.length, 4); si += 1) {
        const sp = spans[si];
        if (sp.closest('[data-testid="msg-meta"], .selectable-text, [data-testid="msg-text"]')) continue;
        const txt = String(sp.textContent || '').trim();
        if (!txt || txt.length < 2 || txt.length > 42) continue;
        if (isTimestampOrDateOnly(txt).kind !== 'none') continue;
        if (txt.toLowerCase() === String(activeChat || '').toLowerCase()) continue;
        sender = txt;
        break;
      }
    }

    if (outgoing) {
      lastIncomingSender = '';
      lastIncomingJid = '';
      sender = 'Ty';
    } else if (sender) {
      if (senderJid) jidToSender.set(senderJid, sender);
      lastIncomingSender = sender;
      lastIncomingJid = senderJid;
    } else if (senderJid && jidToSender.has(senderJid)) {
      sender = jidToSender.get(senderJid);
      lastIncomingSender = sender;
      lastIncomingJid = senderJid;
    } else if (!senderJid || !lastIncomingJid || senderJid === lastIncomingJid) {
      sender = lastIncomingSender || (isGroup ? '' : activeChat);
    } else {
      sender = '';
    }

    if (!time) {
      const meta = node.querySelector('[data-testid="msg-meta"], span[dir="auto"][style*="color"]');
      const mt = meta ? (meta.textContent || '').match(/\d{1,2}:\d{2}/) : null;
      if (mt) time = mt[0];
    }

    const textEls = Array.from(
      node.querySelectorAll('.selectable-text.copyable-text, span.selectable-text, [data-testid="msg-text"]')
    ).filter((el) => !el.closest('[data-testid="msg-meta"]'));
    let text = textEls.length
      ? (textEls[textEls.length - 1].innerText || textEls[textEls.length - 1].textContent || '').trim()
      : '';
    if (!text) text = getMediaPlaceholder(node);
    if (!text && !hasPhoto) continue;
    const id = dataId || `wa_${i}_${time}_${text.slice(0, 20)}`;
    messages.push({ id, sender, text: text.slice(0, 1200), time, outgoing, images: [], _node: node });
  }
  const withImgs = attachImagesBudget(messages, 12);
  const processed = postProcessScrapedMessages(withImgs, {
    service: 'whatsapp',
    activeChat,
    isGroup
  });
  return {
    activeChat,
    isGroup: processed.isGroup,
    messages: processed.messages.slice(-limit)
  };
}

function cleanMessengerChatTitle(raw) {
  return String(raw || '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^(?:konwersacja\s+zatytułowana|rozmowa\s+zatytułowana|konwersacja\s+z|rozmowa\s+z|conversation\s+titled|conversation\s+with|chat\s+with)\s+/i, '')
    .trim();
}

function getMessengerActiveChatName() {
  const main = document.querySelector('[role="main"]');
  if (!main) return '';
  const heading = main.querySelector('h1, h2, [role="heading"]');
  if (heading) return cleanMessengerChatTitle(heading.textContent || '');
  const headerLink = main.querySelector('a[href*="/t/"] span, a[href*="facebook.com/"] span');
  return headerLink ? cleanMessengerChatTitle(headerLink.textContent || '') : '';
}

function isReactionElement(el, stopAt) {
  let cur = el;
  let steps = 0;
  while (cur && steps < 6) {
    try {
      const getAttr = typeof cur.getAttribute === 'function' ? (k) => String(cur.getAttribute(k) || '') : () => '';
      const testId = getAttr('data-testid');
      const cls = typeof cur.className === 'string' ? cur.className : '';
      if (/reaction/i.test(testId) || /reaction/i.test(cls)) return true;
      const aria = getAttr('aria-label');
      if (/zareagow|reakcj|react(?:ed|ion)|polubił|liked|loved/i.test(aria)) return true;
      const tag = String(cur.tagName || '').toUpperCase();
      const role = getAttr('role').toLowerCase();
      if (tag === 'BUTTON' || role === 'button') {
        const txt = String(cur.innerText || cur.textContent || '').replace(/\s+/g, ' ').trim();
        if (
          /reakcj|zareagow|react/i.test(txt) ||
          (txt.length > 0 && txt.length <= 12 && !/[a-zA-ZąćęłńóśźżĄĆĘŁŃÓŚŹŻ]{2,}/.test(txt))
        ) {
          return true;
        }
      }
    } catch {}
    if (cur === stopAt) break;
    cur = cur.parentElement;
    steps += 1;
  }
  return false;
}

function extractMessengerRowSender(row, bubbleEl, activeChat, bubbleText = '') {
  if (!row) return '';
  const cleanActive = String(activeChat || '').trim().toLowerCase();
  const cleanBubble = String(bubbleText || '').trim().toLowerCase();
  const isReact = (el) => typeof isReactionElement === 'function' && isReactionElement(el, row);
  const isInBtn = (el) => Boolean(el && typeof el.closest === 'function' && el.closest('button, [role="button"]'));
  const isValidAuthor = (cand) => {
    const s = String(cand || '').replace(/\s+/g, ' ').trim();
    if (!s || s.length < 2 || s.length > 48) return false;
    if (!/[a-zA-ZąćęłńóśźżĄĆĘŁŃÓŚŹŻ]/.test(s)) return false;
    const low = s.toLowerCase();
    if (cleanActive && low === cleanActive) return false;
    if (cleanBubble && low === cleanBubble) return false;
    if (/^(wyświetlono|przeczytano|dostarczono|wysłano|wysłałeś|wysłałaś|seen|delivered|sent|you|ty|odpowiedz|reply|pisze|typing|dzisiaj|today|wczoraj|yesterday|avatar|zdjęcie|photo)$/i.test(s)) return false;
    if (/zareagow|reakcj|react(?:ed|ion)|polubił|liked|loved|serce|heart/i.test(s)) return false;
    if (/^\d{1,2}:\d{2}$/.test(s)) return false;
    if (typeof isTimestampOrDateOnly === 'function' && isTimestampOrDateOnly(s).kind !== 'none') return false;
    return true;
  };

  try {
    const aria = String(row.getAttribute ? (row.getAttribute('aria-label') || '') : '').trim();
    if (aria) {
      const m = aria.match(/^([^:,]{2,48}?)\s+(?:wysłał|wysłała|sent|odpowiedział|odpowiedziała|replied|udostępnił|udostępniła)/i);
      if (m && isValidAuthor(m[1])) return m[1].trim();
    }

    if (typeof row.querySelectorAll === 'function') {
      const heads = row.querySelectorAll('h4, h5, [data-testid*="sender" i], [data-testid*="author" i]');
      for (const h of heads) {
        if (isInBtn(h) || isReact(h)) continue;
        const txt = String(h.textContent || '').trim();
        if (isValidAuthor(txt)) return txt;
      }

      const bRect =
        bubbleEl && typeof bubbleEl.getBoundingClientRect === 'function'
          ? bubbleEl.getBoundingClientRect()
          : null;

      if (bRect) {
        const spans = row.querySelectorAll('span[dir="auto"], div[dir="auto"]');
        for (const sp of spans) {
          if (sp === bubbleEl || (bubbleEl && bubbleEl.contains && bubbleEl.contains(sp))) continue;
          if (isInBtn(sp) || isReact(sp)) continue;
          if (typeof sp.getBoundingClientRect === 'function') {
            const sr = sp.getBoundingClientRect();
            if (sr.bottom > bRect.top + 4) continue;
          }
          const txt = String(sp.textContent || '').trim();
          if (isValidAuthor(txt)) return txt;
        }
      }

      const imgs = row.querySelectorAll('img[alt]');
      for (const img of imgs) {
        if (isInBtn(img) || isReact(img)) continue;
        const alt = String(img.getAttribute('alt') || '').trim();
        if (/wyświetlono|przeczytano|seen|delivered|zdjęcie|photo|avatar|reakcj|zareagow|react|emoji|serce|heart/i.test(alt)) continue;
        if (!isValidAuthor(alt)) continue;
        // Geometric guard when bounding boxes are available:
        // Messenger sender avatar is 20..48px wide and sits to the LEFT of the bubble/photo.
        if (bRect && bRect.width > 0 && typeof img.getBoundingClientRect === 'function') {
          const ir = img.getBoundingClientRect();
          if (ir.width > 0) {
            if (ir.width < 20 || ir.width > 48 || ir.right > bRect.left + 16) continue;
          }
        }
        return alt;
      }
    }
  } catch {}
  return '';
}

function scrapeMessengerMessages(limit = 25) {
  const blocker = detectMessengerBlocker();
  if (blocker) {
    return { activeChat: '', isGroup: false, messages: [], error: blocker };
  }
  let main = document.querySelector('[role="main"]');
  if (!main) {
    main = document.querySelector('[aria-label*="Wiadomości w rozmowie" i], [aria-label*="Messages in conversation" i]');
  }
  if (!main) {
    const comp = document.querySelector('[contenteditable="true"][role="textbox"]');
    if (comp) {
      main = comp.closest('[role="main"], [role="region"], main') || comp.parentElement?.parentElement?.parentElement || null;
    }
  }
  if (!main) {
    return { activeChat: '', isGroup: false, messages: [], error: `Brak panelu rozmowy (${window.location.pathname})` };
  }
  const activeChat = getMessengerActiveChatName();
  const mainRect = main.getBoundingClientRect();
  const mainCenter = mainRect.left + mainRect.width / 2;
  const headerEl = main.querySelector('header, [role="banner"]');
  const headerImgs = headerEl ? headerEl.querySelectorAll('img').length : 0;
  const headerTxt = headerEl ? String(headerEl.innerText || headerEl.textContent || '') : '';
  const isGroup =
    headerImgs >= 2 ||
    /\b(członk|uczestni|members?|osób|osoby)\b/i.test(headerTxt) ||
    /,/.test(activeChat);

  const container =
    main.querySelector('[role="grid"][aria-label*="Wiadomo" i], [role="grid"][aria-label*="Message" i], [role="log"], [role="grid"]') ||
    main;
  const contRect = container.getBoundingClientRect();
  const listRect = contRect && contRect.width > 200 ? contRect : mainRect;
  const listCenter = listRect.left + listRect.width / 2;

  const isStatusWord = (t) => isTimestampOrDateOnly(t).kind !== 'none';

  const pickBestText = (node, photoEl = null) => {
    const photoRect = photoEl && typeof photoEl.getBoundingClientRect === 'function'
      ? photoEl.getBoundingClientRect()
      : null;

    const isInsideStyledBubble = (el) => {
      let cur = el;
      let steps = 0;
      while (cur && cur !== node && steps < 4) {
        try {
          const cs = window.getComputedStyle(cur);
          if (cs && cs.backgroundColor) {
            const m = String(cs.backgroundColor).match(/rgba?\(\s*\d+\s*,\s*\d+\s*,\s*\d+(?:\s*,\s*([\d.]+))?\s*\)/i);
            const alpha = m && m[1] !== undefined ? Number(m[1]) : (m ? 1 : 0);
            const br = Number.parseFloat(String(cs.borderRadius || '0')) || 0;
            if (alpha > 0.15 && br >= 6) return true;
          }
        } catch {}
        cur = cur.parentElement;
        steps += 1;
      }
      return false;
    };

    const dirNodes = Array.from(node.querySelectorAll('[dir="auto"]'))
      .filter(
        (el) =>
          !el.closest('h1, h2, h3, h4, h5, h6, [role="heading"], button, [role="button"], [contenteditable="true"], footer') &&
          !isReactionElement(el, node)
      )
      .map((el) => {
        const text = (el.innerText || el.textContent || '').trim();
        const rect = typeof el.getBoundingClientRect === 'function' ? el.getBoundingClientRect() : null;
        const inBubble = isInsideStyledBubble(el);
        return { el, text, rect, inBubble };
      })
      .filter((x) => {
        if (!x.text || isStatusWord(x.text)) return false;
        // Skip sender label sitting above a photo when not inside a styled bubble
        if (
          photoRect &&
          !x.inBubble &&
          x.rect &&
          x.rect.bottom <= photoRect.top + 10 &&
          x.text.length <= 48 &&
          !x.text.includes('\n')
        ) {
          return false;
        }
        return true;
      });
    if (!dirNodes.length) return { bubbleEl: null, text: '' };

    const bubbleNodes = dirNodes.filter((x) => x.inBubble);
    if (bubbleNodes.length > 0) {
      bubbleNodes.sort((a, b) => {
        if (b.text.length !== a.text.length) return b.text.length - a.text.length;
        return ((b.rect && b.rect.top) || 0) - ((a.rect && a.rect.top) || 0);
      });
      return { bubbleEl: bubbleNodes[0].el, text: bubbleNodes[0].text };
    }

    if (dirNodes.length >= 2) {
      const sortedVert = dirNodes.slice().sort((a, b) => ((a.rect && a.rect.top) || 0) - ((b.rect && b.rect.top) || 0));
      const topNode = sortedVert[0];
      const nextNode = sortedVert[1];
      if (
        topNode.rect &&
        nextNode.rect &&
        topNode.rect.top < nextNode.rect.top - 4 &&
        topNode.text.length <= 40 &&
        !topNode.text.includes('\n')
      ) {
        const rest = sortedVert.slice(1);
        rest.sort((a, b) => b.text.length - a.text.length);
        return { bubbleEl: rest[0].el, text: rest[0].text };
      }
    }

    dirNodes.sort((a, b) => b.text.length - a.text.length);
    return { bubbleEl: dirNodes[0].el, text: dirNodes[0].text };
  };

  const hasLeftSenderAvatar = (row) => {
    if (!row || typeof row.querySelectorAll !== 'function') return false;
    const imgs = row.querySelectorAll('img');
    for (let i = 0; i < imgs.length; i += 1) {
      const img = imgs[i];
      if (img.closest && img.closest('button, [role="button"]')) continue;
      if (isReactionElement(img, row)) continue;
      const r = img.getBoundingClientRect();
      if (r.width >= 20 && r.width <= 46 && (r.left - listRect.left) < 68) {
        return true;
      }
    }
    return false;
  };

  // Tier 1: [role="row"] without nested rows
  const rows = Array.from(container.querySelectorAll('[role="row"], [data-scope="messages_table"]'));
  const messages = [];
  let prevSig = '';
  let lastIncomingSender = '';
  const slice = rows.slice(-Math.max(1, limit * 4));
  for (let i = 0; i < slice.length; i += 1) {
    const row = slice[i];
    if (row.closest('footer') || row.querySelector('[contenteditable="true"]')) continue;
    if (row.querySelector('[role="row"]')) continue;
    const rowRect = row.getBoundingClientRect();
    if (rowRect.height < 12 || rowRect.width < 10) continue;

    const photoEl = findContentPhotoEl(row);
    const hasImg = Boolean(photoEl);
    let { bubbleEl, text } = pickBestText(row, photoEl);
    const rawRowText = String(row.innerText || row.textContent || '').trim();
    const rowTs = !text && !hasImg ? isTimestampOrDateOnly(rawRowText) : { kind: 'none', time: '' };

    if (rowTs.kind !== 'none') {
      messages.push({
        id: `ms_ts_${i}`,
        sender: '',
        text: rawRowText,
        time: rowTs.time || '',
        outgoing: false,
        isDateDivider: rowTs.kind === 'date',
        images: []
      });
      continue;
    }

    if (!text) text = getMediaPlaceholder(row);
    if (!text && !hasImg) continue;

    const refParts = [row.getAttribute('aria-label') || ''];
    const heads = row.querySelectorAll('h4, h5');
    for (let hi = 0; hi < Math.min(heads.length, 6); hi += 1) {
      const h = heads[hi];
      if (isReactionElement(h, row)) continue;
      refParts.push(h.getAttribute('aria-label') || '');
      refParts.push(h.textContent || '');
    }
    const hints = row.querySelectorAll('span[class*="visually" i], div[aria-label]');
    for (let hi = 0; hi < Math.min(hints.length, 20); hi += 1) {
      const h = hints[hi];
      if (isReactionElement(h, row)) continue;
      const aria = h.getAttribute('aria-label') || '';
      if (aria) refParts.push(aria);
    }
    const refText = (refParts.join(' ') + ' ' + rawRowText).slice(0, 260);
    const hasSenderAvatarLeft = hasLeftSenderAvatar(row);
    let outgoing = !hasSenderAvatarLeft && (/(?:^|[\s(:])(wysłałeś|wysłałaś|you\s+sent)(?:\s|$|[,:•·.)])/i.test(refText) || /^(ty:|you:)/i.test(refText.trim()));
    const anchorEl =
      bubbleEl ||
      photoEl ||
      row.querySelector('video, audio, [data-testid*="message" i]');
    if (!hasSenderAvatarLeft && !outgoing && anchorEl) {
      const aRect = anchorEl.getBoundingClientRect();
      if (aRect.width > 0 && listRect.width > 200 && aRect.width < listRect.width * 0.88) {
        const aCenter = aRect.left + aRect.width / 2;
        const leftGap = aRect.left - listRect.left;
        const rightGap = listRect.right - aRect.right;
        outgoing = aCenter > listCenter + 12 || (rightGap < 110 && leftGap > rightGap + 30);
      }
      if (!outgoing) {
        outgoing = isFlexEndHorizontal(anchorEl, row);
      }
    }
    if (!hasSenderAvatarLeft && !outgoing && photoEl && !bubbleEl) {
      const pRect = photoEl.getBoundingClientRect();
      if (pRect.width > 0 && listRect.width > 200 && pRect.width < listRect.width * 0.88) {
        const pCenter = pRect.left + pRect.width / 2;
        const leftGap = pRect.left - listRect.left;
        const rightGap = listRect.right - pRect.right;
        outgoing = pCenter > listCenter + 12 || (rightGap < 110 && leftGap > rightGap + 30);
      }
      if (!outgoing) {
        outgoing = isFlexEndHorizontal(photoEl, row);
      }
    }

    const tm = refText.match(/\b(\d{1,2}:\d{2})\b/);
    const time = tm ? tm[1] : '';
    let sender = 'Ty';
    if (outgoing) {
      lastIncomingSender = '';
    } else {
      const foundSender = extractMessengerRowSender(row, anchorEl, activeChat, text);
      if (foundSender) lastIncomingSender = foundSender;
      sender = foundSender || lastIncomingSender || (isGroup ? '' : (activeChat || 'Rozmówca'));
    }
    const sig = `${outgoing ? 1 : 0}|${text.slice(0, 80)}|${hasImg ? 1 : 0}`;
    if (sig === prevSig) continue;
    prevSig = sig;
    messages.push({ id: `ms_${i}_${sig.slice(0, 24)}`, sender, text: text.slice(0, 1200), time, outgoing, images: [], _node: row });
  }

  // Tier 2 fallback when Messenger layout does not expose leaf [role="row"]
  if (messages.filter((m) => !m.isDateDivider && (m._node || m.text)).length === 0) {
    const candidates = Array.from(main.querySelectorAll('[role="gridcell"], [data-testid*="message" i], [dir="auto"]'));
    const topBound = mainRect.top + 56;
    const bottomBound = mainRect.bottom - 56;
    const cSlice = candidates.slice(-Math.max(1, limit * 5));
    for (let i = 0; i < cSlice.length; i += 1) {
      const el = cSlice[i];
      if (el.closest('header, footer, button, h1, h2, [role="heading"], [contenteditable="true"]')) continue;
      const r = el.getBoundingClientRect();
      if (r.height < 12 || r.width < 12) continue;
      if (mainRect.height > 180 && (r.bottom < topBound || r.top > bottomBound)) continue;
      const text = (el.innerText || el.textContent || '').trim();
      const photoEl = findContentPhotoEl(el);
      const hasImg = Boolean(photoEl);
      if ((!text || isStatusWord(text)) && !hasImg) continue;
      const anchorRect = photoEl ? photoEl.getBoundingClientRect() : r;
      const outgoing = mainRect.width > 200 && anchorRect.width < mainRect.width * 0.88
        ? (anchorRect.left + anchorRect.width / 2) > mainCenter + 16
        : false;
      const sig = `${outgoing ? 1 : 0}|${text.slice(0, 80)}|${hasImg ? 1 : 0}`;
      if (sig === prevSig) continue;
      prevSig = sig;
      messages.push({
        id: `ms2_${i}_${sig.slice(0, 24)}`,
        sender: outgoing ? 'Ty' : (activeChat || 'Rozmówca'),
        text: text.slice(0, 1200),
        time: '',
        outgoing,
        images: [],
        _node: el
      });
    }
  }

  const withImgs = attachImagesBudget(messages, 12);
  const processed = postProcessScrapedMessages(withImgs, {
    service: 'messenger',
    activeChat,
    isGroup
  });

  if (processed.messages.length === 0) {
    return {
      activeChat,
      isGroup: processed.isGroup,
      messages: [],
      error: `Brak wiadomości (${window.location.pathname}, main=${Boolean(main)}, rows=${rows.length})`
    };
  }
  return {
    activeChat,
    isGroup: processed.isGroup,
    messages: processed.messages.slice(-limit)
  };
}

function getDiscordActiveChatName() {
  const title = document.querySelector('main h1, [class*="title" i] h1, [class*="title" i] [class*="name" i]');
  if (title) return (title.textContent || '').trim();
  const t = (document.title || '').replace(/^(\(\d+\)\s*|[•●]\s*)/, '').replace(/\s*[-–|]\s*Discord.*$/i, '').trim();
  return t;
}

function getDiscordCurrentHandle() {
  const handles = new Set();
  const panel = document.querySelector('[class*="panels" i]');
  if (!panel) return handles;
  const sels = [
    '[class*="nameTag" i] [class*="title" i]',
    '[class*="panelTitle" i]',
    '[class*="nameTag" i] [class*="subtext" i]',
    '[class*="panelSubtext" i]'
  ];
  for (const sel of sels) {
    const el = panel.querySelector(sel);
    const val = el ? String(el.textContent || '').trim().toLowerCase() : '';
    if (val && val.length <= 48 && !/^(dostępny|zaraz wracam|nie przeszkadzać|niewidoczny|online|idle|dnd|invisible|offline)$/.test(val)) {
      handles.add(val);
    }
  }
  return handles;
}

function scrapeDiscordMessages(limit = 25) {
  const container = document.querySelector('main, [class*="chatContent" i]');
  if (!container) return { activeChat: '', isGroup: false, messages: [] };
  const activeChat = getDiscordActiveChatName();
  const myHandles = getDiscordCurrentHandle();
  const isGroup = !/^\/channels\/@me\//.test(String(window.location.pathname || ''));
  const items = Array.from(container.querySelectorAll('li[id^="chat-messages-"]'));
  const slice = items.slice(-Math.max(1, limit * 2));
  const messages = [];
  let lastSender = '';

  for (let i = 0; i < slice.length; i += 1) {
    const li = slice[i];
    const userEl = li.querySelector('h3 span[class*="username" i], header span[class*="username" i], span[class*="username" i], h3 span[role="button"]');
    if (userEl && (userEl.textContent || '').trim()) {
      lastSender = (userEl.textContent || '').trim();
    }
    const sender = lastSender || activeChat || 'Użytkownik';
    const timeEl = li.querySelector('time');
    let time = '';
    if (timeEl) {
      const dt = timeEl.getAttribute('datetime') || '';
      const tm = (timeEl.textContent || '').match(/\d{1,2}:\d{2}/) || dt.match(/T(\d{2}:\d{2})/);
      time = tm ? tm[1] || tm[0] : (timeEl.textContent || '').trim();
    }
    const contentEl = li.querySelector('[id^="message-content-"], [class*="messageContent" i]');
    let text = contentEl ? (contentEl.innerText || contentEl.textContent || '').trim() : '';
    if (!text) text = getMediaPlaceholder(li);
    if (!text && !hasContentPhoto(li)) continue;
    const outgoing = myHandles.has(sender.toLowerCase());
    messages.push({
      id: li.id || `dc_${i}`,
      sender: outgoing ? 'Ty' : sender,
      text: text.slice(0, 1200),
      time,
      outgoing,
      images: [],
      _node: li
    });
  }
  const withImgs = attachImagesBudget(messages, 12);
  const processed = postProcessScrapedMessages(withImgs, {
    service: 'discord',
    activeChat,
    isGroup
  });
  return {
    activeChat,
    isGroup: processed.isGroup,
    messages: processed.messages.slice(-limit)
  };
}

function getTeamsActiveChatName() {
  const hdr = document.querySelector('[data-tid="chat-title"], [data-tid="header-title"], [role="main"] h1, [role="main"] h2');
  return hdr ? (hdr.textContent || '').trim() : '';
}

function scrapeTeamsMessages(limit = 25) {
  const root = document.querySelector('[data-tid="message-pane-list-viewport"], [role="main"]');
  if (!root) return { activeChat: '', messages: [] };
  const activeChat = getTeamsActiveChatName();
  let items = Array.from(root.querySelectorAll('[data-tid="chat-pane-item"]'));
  if (!items.length) {
    items = Array.from(root.querySelectorAll('[data-tid="chat-pane-message"]'));
  }
  const slice = items.slice(-Math.max(1, limit * 2));
  const messages = [];
  let lastIncomingSender = '';

  for (let i = 0; i < slice.length; i += 1) {
    const el = slice[i];
    const outgoing = Boolean(
      el.querySelector('[data-tid*="MyMessage" i], [data-tid*="my-message" i], [class*="myMessage" i]') ||
      /my-?message/i.test((el.getAttribute('data-tid') || '') + ' ' + (el.className || ''))
    );
    const authorEl = el.querySelector('[data-tid="message-author-name"]');
    const rawAuthor = authorEl ? String(authorEl.textContent || '').trim() : '';
    let sender = 'Ty';
    if (outgoing) {
      lastIncomingSender = '';
    } else {
      if (rawAuthor) lastIncomingSender = rawAuthor;
      sender = rawAuthor || lastIncomingSender || activeChat || 'Rozmówca';
    }
    const timeEl = el.querySelector('time, [data-tid="timestamp"]');
    let time = '';
    if (timeEl) {
      const tm = (timeEl.textContent || '').match(/\d{1,2}:\d{2}/);
      time = tm ? tm[0] : (timeEl.textContent || '').trim().slice(0, 12);
    }
    const bodyEl = el.querySelector('[data-tid="message-body-content"], [id^="content-"]');
    let text = bodyEl ? (bodyEl.innerText || bodyEl.textContent || '').trim() : '';
    if (!text) text = getMediaPlaceholder(el);
    if (!text) continue;
    const id = el.getAttribute('data-mid') || el.id || `tm_${i}_${time}`;
    messages.push({ id, sender, text: text.slice(0, 1200), time, outgoing, images: [], _node: el });
  }
  const withImgs = attachImagesBudget(messages, 12);
  const processed = postProcessScrapedMessages(withImgs, {
    service: 'teams',
    activeChat,
    isGroup: false
  });
  return {
    activeChat,
    isGroup: processed.isGroup,
    messages: processed.messages.slice(-limit)
  };
}

function scrapeGenericMessages(limit = 25) {
  const root = document.querySelector('main, [role="main"]') || document.body;
  if (!root) return { activeChat: '', messages: [] };
  const activeChat = ((document.querySelector('main h1, [role="main"] h1, [role="main"] h2')?.textContent) || document.title || '').trim();
  const nodes = Array.from(root.querySelectorAll('[data-message-id], .message, [role="log"] > div, [role="article"]'));
  const slice = nodes.slice(-Math.max(1, limit * 2));
  const messages = [];
  for (let i = 0; i < slice.length; i += 1) {
    const el = slice[i];
    if (el.querySelector('[contenteditable="true"], textarea')) continue;
    let text = (el.innerText || el.textContent || '').trim();
    if (!text) text = getMediaPlaceholder(el);
    if (!text || text.length < 1) continue;
    const tm = text.match(/\b(\d{1,2}:\d{2})\b/);
    const time = tm ? tm[1] : '';
    const outgoing = /\b(out|sent|self|mine|is-out)\b/i.test(String(el.className || ''));
    const id = el.getAttribute('data-message-id') || `gen_${i}_${text.slice(0, 20)}`;
    messages.push({ id, sender: outgoing ? 'Ty' : (activeChat || serviceInfo.name), text: text.slice(0, 1200), time, outgoing, images: [], _node: el });
  }
  return { activeChat, messages: attachImagesBudget(messages.slice(-limit), 12) };
}

function scrapeActiveChatMessages(limit = 25) {
  try {
    if (serviceInfo.type === 'whatsapp') return scrapeWhatsAppMessages(limit);
    if (serviceInfo.type === 'messenger') return scrapeMessengerMessages(limit);
    if (serviceInfo.type === 'discord') return scrapeDiscordMessages(limit);
    if (serviceInfo.type === 'teams') return scrapeTeamsMessages(limit);
    return scrapeGenericMessages(limit);
  } catch {
    return { activeChat: '', messages: [] };
  }
}

async function openChatByService(chatId, chatName) {
  if (serviceInfo.type === 'messenger') {
    return openMessengerChat(chatId, chatName);
  }
  if (serviceInfo.type === 'whatsapp') {
    return openWhatsAppChat(chatName || chatId);
  }
  if (serviceInfo.type === 'teams') {
    return openTeamsChat(chatId, chatName);
  }
  if (serviceInfo.type === 'discord') {
    return openDiscordChat(chatId, chatName);
  }
  // Generic fallback for custom web apps
  const items = Array.from(document.querySelectorAll('a, [role="listitem"], [role="option"], [data-peer-id]'));
  let best = null;
  let bestScore = 0;
  for (const el of items) {
    if (chatId && (el.getAttribute('href') || '').includes(chatId)) {
      best = el;
      break;
    }
    if (chatName) {
      const s = matchNameScore(el.innerText || el.getAttribute('aria-label') || '', chatName);
      if (s > bestScore) {
        bestScore = s;
        best = el;
      }
    }
  }
  if (best) {
    await dispatchMainWorldClick(best);
    return true;
  }
  return false;
}

function findMessageComposer() {
  let selectors = [];
  if (serviceInfo.type === 'whatsapp') {
    selectors = [
      '#main footer [contenteditable="true"][role="textbox"]',
      '#main footer div[data-lexical-editor="true"]',
      '#main footer [contenteditable="true"]'
    ];
  } else if (serviceInfo.type === 'messenger') {
    selectors = [
      '[role="main"] [contenteditable="true"][role="textbox"]',
      '[role="main"] [contenteditable="true"][aria-label*="Wiadomo" i]',
      '[role="main"] [contenteditable="true"][aria-label*="Message" i]',
      '[role="main"] [contenteditable="true"]'
    ];
  } else if (serviceInfo.type === 'discord') {
    selectors = [
      'main [role="textbox"][data-slate-editor="true"]',
      '[class*="channelTextArea" i] [role="textbox"][contenteditable="true"]',
      'main [contenteditable="true"][role="textbox"]'
    ];
  } else if (serviceInfo.type === 'teams') {
    selectors = [
      '[data-tid="ckeditor"] [contenteditable="true"]',
      '[data-tid="ckeditor-reply-box"] [contenteditable="true"]',
      '[role="textbox"][contenteditable="true"][aria-label*="wiadomo" i]',
      '[role="textbox"][contenteditable="true"][aria-label*="message" i]',
      '[role="main"] [contenteditable="true"][role="textbox"]'
    ];
  } else {
    selectors = [
      'main [contenteditable="true"][role="textbox"]',
      'main textarea',
      '[role="main"] [contenteditable="true"]',
      'footer [contenteditable="true"]',
      'footer textarea'
    ];
  }
  for (const sel of selectors) {
    const el = document.querySelector(sel);
    if (!el) continue;
    const r = el.getBoundingClientRect();
    if (r.width > 0 && r.height > 0) return el;
  }
  return null;
}

async function sendMessageToActiveChat(rawText) {
  const cleanText = String(rawText || '').replace(/\r?\n+/g, ' ').trim();
  if (!cleanText) {
    return { ok: false, sent: false, error: 'Treść wiadomości jest pusta' };
  }
  let composer = findMessageComposer();
  if (!composer) {
    await sleepMs(400);
    composer = findMessageComposer();
  }
  if (!composer) {
    return { ok: false, sent: false, error: 'Nie znaleziono pola wiadomości dla tego czatu' };
  }

  try {
    composer.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  } catch {}
  await dispatchMainWorldClick(composer);
  try { composer.focus(); } catch {}
  await sleepMs(60);

  const typed = await ipcRenderer.invoke('service:trusted-type-and-send', {
    text: cleanText,
    pressEnter: true
  });
  if (!typed) {
    return { ok: false, sent: false, error: 'Nie udało się wpisać wiadomości' };
  }

  await sleepMs(220);
  const remaining = String(
    composer.tagName === 'TEXTAREA' || composer.tagName === 'INPUT'
      ? composer.value
      : (composer.innerText || composer.textContent || '')
  ).trim();
  if (remaining && remaining.includes(cleanText.slice(0, Math.min(12, cleanText.length)))) {
    const scope = document.querySelector('#main footer, [role="main"], main') || document;
    const sendBtn = scope.querySelector(
      'button[data-testid="compose-btn-send"], span[data-icon="send"], button[aria-label*="Wyślij" i], button[aria-label*="Send" i], [data-tid="newMessageCommands-send"]'
    );
    if (sendBtn) {
      const clickable = sendBtn.closest('button, [role="button"]') || sendBtn;
      await dispatchMainWorldClick(clickable);
    }
  }

  await sleepMs(350);
  const scraped = scrapeActiveChatMessages(25);
  setTimeout(scrapeAndSendState, 300);
  return {
    ok: true,
    sent: true,
    activeChat: scraped.activeChat,
    isGroup: Boolean(scraped.isGroup),
    messages: scraped.messages
  };
}

function base64ToFile(b64, mimeType = 'image/jpeg', fileName = 'steam-screenshot.jpg') {
  try {
    const clean = String(b64 || '').replace(/^data:image\/[a-zA-Z0-9.+-]+;base64,/i, '').trim();
    if (!clean) return null;
    const bin = window.atob(clean);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) {
      bytes[i] = bin.charCodeAt(i);
    }
    return new File([bytes], fileName || 'steam-screenshot.jpg', { type: mimeType || 'image/jpeg' });
  } catch {
    return null;
  }
}

function hasPendingImageAttachment(serviceType) {
  try {
    if (serviceType === 'whatsapp') {
      const cands = document.querySelectorAll(
        '[data-testid="send"], span[data-icon="send"], span[data-icon="wds-ic-send-filled"], [data-icon*="send" i], [data-testid="media-caption-input-container"]'
      );
      for (const el of cands) {
        if (el.closest('#pane-side')) continue;
        const r = el.getBoundingClientRect();
        if (r.width > 0 && r.height > 0) return true;
      }
      return false;
    }
    if (serviceType === 'messenger') {
      const scope = document.querySelector('[role="main"], footer') || document;
      if (scope.querySelector('[aria-label*="Usuń załącznik" i], [aria-label*="Remove attachment" i], [aria-label*="Naciśnij klawisz Enter" i], [aria-label*="Press enter to send" i]')) {
        return true;
      }
      const footer = document.querySelector('[role="main"] footer, footer') || document.querySelector('[role="main"]');
      if (footer && footer.querySelector('img[src^="blob:"]')) return true;
      return false;
    }
    if (serviceType === 'discord') {
      return Boolean(document.querySelector('[class*="upload" i], [class*="attachment" i] img[src^="blob:"], [aria-label*="Usuń załącznik" i], [aria-label*="Remove attachment" i]'));
    }
    const scope = document.querySelector('[role="main"], main, footer') || document;
    return Boolean(scope.querySelector('img[src^="blob:"], [data-tid*="attachment" i]'));
  } catch {
    return false;
  }
}

async function waitForPendingAttachment(serviceType, maxMs = 600) {
  const steps = Math.max(1, Math.ceil(maxMs / 100));
  for (let i = 0; i < steps; i += 1) {
    if (hasPendingImageAttachment(serviceType)) return true;
    await sleepMs(100);
  }
  return hasPendingImageAttachment(serviceType);
}

async function sendImageToActiveChat(rawCaption = '', imagePayload = null) {
  const cleanCaption = String(rawCaption || '').replace(/\r?\n+/g, ' ').trim();
  let composer = findMessageComposer();
  if (!composer) {
    await sleepMs(400);
    composer = findMessageComposer();
  }
  if (!composer) {
    return { ok: false, sent: false, error: 'Nie znaleziono pola wiadomości do wklejenia obrazu' };
  }

  try {
    composer.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  } catch {}
  await dispatchMainWorldClick(composer);
  try { composer.focus(); } catch {}
  await sleepMs(80);

  const file = imagePayload && imagePayload.imageBase64
    ? base64ToFile(imagePayload.imageBase64, imagePayload.mimeType || 'image/jpeg', imagePayload.fileName || 'steam-screenshot.jpg')
    : null;

  let attached = false;

  // Stage A: synthetic ClipboardEvent('paste') with real File (no Wayland/X11 clipboard needed)
  if (file && typeof DataTransfer === 'function' && typeof ClipboardEvent === 'function') {
    try {
      const dt = new DataTransfer();
      dt.items.add(file);
      const pasteEvt = new ClipboardEvent('paste', {
        bubbles: true,
        cancelable: true,
        clipboardData: dt
      });
      composer.dispatchEvent(pasteEvt);
      attached = await waitForPendingAttachment(serviceInfo.type, 500);
    } catch {}
  }

  // Stage B: assign File directly to <input type="file">
  if (!attached && file && typeof DataTransfer === 'function') {
    try {
      const inputs = Array.from(document.querySelectorAll('input[type="file"]'));
      const imgInput = inputs.find((inp) => /image/i.test(inp.getAttribute('accept') || '')) || inputs[0] || null;
      if (imgInput) {
        const dt = new DataTransfer();
        dt.items.add(file);
        imgInput.files = dt.files;
        imgInput.dispatchEvent(new Event('input', { bubbles: true }));
        imgInput.dispatchEvent(new Event('change', { bubbles: true }));
        attached = await waitForPendingAttachment(serviceInfo.type, 600);
      }
    } catch {}
  }

  // Stage C: synthetic DragEvent('drop')
  if (!attached && file && typeof DataTransfer === 'function' && typeof DragEvent === 'function') {
    try {
      const dt = new DataTransfer();
      dt.items.add(file);
      const targets = [composer, document.querySelector('[role="main"], #main, main')].filter(Boolean);
      for (const target of targets) {
        target.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: dt }));
        target.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }));
        target.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
      }
      attached = await waitForPendingAttachment(serviceInfo.type, 600);
    } catch {}
  }

  // Stage D: fallback to Electron clipboard paste
  if (!attached) {
    try {
      const pasted = await ipcRenderer.invoke('service:trusted-paste-image');
      if (pasted) {
        attached = await waitForPendingAttachment(serviceInfo.type, 600);
      }
    } catch {}
  }

  const strictAttach =
    serviceInfo.type === 'whatsapp' ||
    serviceInfo.type === 'messenger' ||
    serviceInfo.type === 'discord';
  if (strictAttach && !attached) {
    return {
      ok: false,
      sent: false,
      error: 'Nie udało się dołączyć zrzutu ekranu (komunikator nie przyjął pliku)'
    };
  }

  if (serviceInfo.type === 'whatsapp') {
    let sendBtn = null;
    for (let i = 0; i < 16; i += 1) {
      await sleepMs(100);
      const candidates = Array.from(document.querySelectorAll(
        '[data-testid="send"], span[data-icon="send"], span[data-icon="wds-ic-send-filled"], [data-icon*="send" i], button[aria-label*="Wyślij" i], button[aria-label*="Send" i]'
      ));
      sendBtn = candidates.find((el) => {
        if (el.closest('#pane-side')) return false;
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      }) || null;
      if (sendBtn) break;
    }
    if (cleanCaption) {
      const capInput = document.querySelector(
        '[data-testid="media-caption-input-container"] [contenteditable="true"], [role="dialog"] [contenteditable="true"]'
      );
      if (capInput) {
        await dispatchMainWorldClick(capInput);
        try { capInput.focus(); } catch {}
        await ipcRenderer.invoke('service:trusted-type-and-send', { text: cleanCaption, pressEnter: false });
        await sleepMs(100);
      }
    }
    if (sendBtn) {
      const clickable = sendBtn.closest('button, [role="button"]') || sendBtn;
      await dispatchMainWorldClick(clickable);
    } else {
      await ipcRenderer.invoke('service:trusted-type-and-send', { text: '', pressEnter: true });
    }
  } else if (serviceInfo.type === 'messenger') {
    await sleepMs(500);
    if (cleanCaption) {
      await ipcRenderer.invoke('service:trusted-type-and-send', { text: cleanCaption, pressEnter: false });
      await sleepMs(120);
    }
    const scope = document.querySelector('[role="main"] footer, footer, [role="main"]') || document;
    const sendBtn = scope.querySelector(
      '[aria-label*="Naciśnij klawisz Enter" i], [aria-label*="Press enter to send" i], button[aria-label*="Wyślij" i], button[aria-label*="Send" i]'
    );
    if (sendBtn) {
      const r = sendBtn.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) {
        await dispatchMainWorldClick(sendBtn);
      }
    }
    await sleepMs(100);
    await ipcRenderer.invoke('service:trusted-type-and-send', { text: '', pressEnter: true });
  } else {
    await sleepMs(650);
    if (cleanCaption) {
      await ipcRenderer.invoke('service:trusted-type-and-send', { text: cleanCaption, pressEnter: false });
      await sleepMs(120);
    }
    await ipcRenderer.invoke('service:trusted-type-and-send', { text: '', pressEnter: true });
    await sleepMs(180);
    const scope = document.querySelector('[role="main"], main') || document;
    const sendBtn = scope.querySelector(
      'button[aria-label*="Wyślij" i], button[aria-label*="Send" i], [data-tid="newMessageCommands-send"]'
    );
    if (sendBtn) {
      const r = sendBtn.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) {
        await dispatchMainWorldClick(sendBtn);
      }
    }
  }

  await sleepMs(450);
  const scraped = scrapeActiveChatMessages(25);
  setTimeout(scrapeAndSendState, 350);
  return {
    ok: true,
    sent: true,
    activeChat: scraped.activeChat,
    isGroup: Boolean(scraped.isGroup),
    messages: scraped.messages
  };
}

function isTargetChatAlreadyOpen(activeChat, chatId, chatName) {
  if (chatId && serviceInfo.type === 'messenger') {
    const tId = extractMessengerThreadId(chatId);
    if (tId && extractMessengerThreadId(window.location.pathname || '') === tId) return true;
  }
  if (chatId && serviceInfo.type === 'discord') {
    if ((window.location.pathname || '').includes(chatId)) return true;
  }
  if (chatName && activeChat) {
    return matchNameScore(activeChat, chatName) >= 2;
  }
  return false;
}

ipcRenderer.on('service:command', async (_event, cmd) => {
  if (!cmd || typeof cmd !== 'object') return;
  if (
    cmd.action === 'get-chat-messages' ||
    cmd.action === 'send-chat-message' ||
    cmd.action === 'send-chat-image' ||
    cmd.action === 'open-chat' ||
    cmd.action === 'open-first-unread' ||
    cmd.action === 'open-notification' ||
    cmd.action === 'discord-action' ||
    cmd.action === 'scrape-now'
  ) {
    boostMainWorldRaf(6000);
  }
  if (cmd.action === 'open-notification') {
    let triggered = false;
    if (cmd.notifId) {
      try {
        triggered = await webFrame.executeJavaScript(
          `window.__commhubTriggerNotif ? window.__commhubTriggerNotif(${JSON.stringify(cmd.notifId)}) : false`,
          true
        );
      } catch {
        triggered = false;
      }
    }
    if (!triggered && (cmd.chatId || cmd.chatName)) {
      if (serviceInfo.type === 'messenger') {
        await openMessengerChat(cmd.chatId, cmd.chatName);
      } else if (serviceInfo.type === 'whatsapp') {
        await openWhatsAppChat(cmd.chatName || cmd.chatId);
      } else if (serviceInfo.type === 'teams') {
        await openTeamsChat(cmd.chatId, cmd.chatName);
      } else if (serviceInfo.type === 'discord') {
        await openDiscordChat(cmd.chatId, cmd.chatName);
      }
    }
    setTimeout(scrapeAndSendState, 400);
  } else if (cmd.action === 'open-chat') {
    if (serviceInfo.type === 'messenger') {
      await openMessengerChat(cmd.chatId, cmd.chatName);
    } else if (serviceInfo.type === 'whatsapp') {
      await openWhatsAppChat(cmd.chatName || cmd.chatId);
    } else if (serviceInfo.type === 'teams') {
      await openTeamsChat(cmd.chatId, cmd.chatName);
    } else if (serviceInfo.type === 'discord') {
      await openDiscordChat(cmd.chatId, cmd.chatName);
    }
    setTimeout(scrapeAndSendState, 400);
  } else if (cmd.action === 'open-first-unread') {
    await openFirstUnreadChat();
    setTimeout(scrapeAndSendState, 400);
  } else if (cmd.action === 'teams-action') {
    await runTeamsMeetingAction(cmd.teamsAction);
  } else if (cmd.action === 'discord-action') {
    await runDiscordAction(cmd.discordAction, cmd.params || {});
  } else if (cmd.action === 'call-action') {
    await handleIncomingCallAction(cmd.callAction, cmd.notifId || '');
  } else if (cmd.action === 'get-chat-messages') {
    const limit = Math.max(5, Math.min(50, Number.parseInt(cmd.limit || '25', 10) || 25));
    isChatCommandBusy = true;
    try {
      let scraped = scrapeActiveChatMessages(limit);
      const isBlocker = (err) => /zalogowania|PIN/i.test(String(err || ''));
      if (!isBlocker(scraped.error)) {
        const prevSig = `${scraped.activeChat}|${(scraped.messages[scraped.messages.length - 1] || {}).text || ''}|${scraped.messages.length}`;
        if ((cmd.chatId || cmd.chatName) && !isTargetChatAlreadyOpen(scraped.activeChat, cmd.chatId, cmd.chatName)) {
          await openChatByService(cmd.chatId || '', cmd.chatName || '');
          for (let i = 0; i < 14; i += 1) {
            await sleepMs(50);
            scraped = scrapeActiveChatMessages(limit);
            if (isBlocker(scraped.error)) break;
            const curSig = `${scraped.activeChat}|${(scraped.messages[scraped.messages.length - 1] || {}).text || ''}|${scraped.messages.length}`;
            const matchedTarget =
              isTargetChatAlreadyOpen(scraped.activeChat, cmd.chatId, cmd.chatName) ||
              (cmd.chatName && matchNameScore(scraped.activeChat, cmd.chatName) > 0);
            if (scraped.messages.length > 0 && (matchedTarget || curSig !== prevSig || i >= 6)) {
              break;
            }
          }
        }
      }
      ipcRenderer.send('service:command-result', {
        requestId: cmd.requestId,
        result: {
          ok: true,
          activeChat: scraped.activeChat || '',
          isGroup: Boolean(scraped.isGroup),
          messages: scraped.messages || [],
          error: scraped.error || ''
        }
      });
    } finally {
      isChatCommandBusy = false;
    }
  } else if (cmd.action === 'send-chat-message') {
    isChatCommandBusy = true;
    try {
      const current = scrapeActiveChatMessages(10);
      if ((cmd.chatId || cmd.chatName) && !isTargetChatAlreadyOpen(current.activeChat, cmd.chatId, cmd.chatName)) {
        await openChatByService(cmd.chatId || '', cmd.chatName || '');
        await sleepMs(400);
      }
      const result = await sendMessageToActiveChat(cmd.text || '');
      ipcRenderer.send('service:command-result', {
        requestId: cmd.requestId,
        result
      });
    } finally {
      isChatCommandBusy = false;
    }
  } else if (cmd.action === 'send-chat-image') {
    isChatCommandBusy = true;
    try {
      const current = scrapeActiveChatMessages(10);
      if ((cmd.chatId || cmd.chatName) && !isTargetChatAlreadyOpen(current.activeChat, cmd.chatId, cmd.chatName)) {
        await openChatByService(cmd.chatId || '', cmd.chatName || '');
        await sleepMs(450);
      }
      const result = await sendImageToActiveChat(cmd.caption || '', {
        imageBase64: cmd.imageBase64 || '',
        mimeType: cmd.mimeType || 'image/jpeg',
        fileName: cmd.fileName || 'steam-screenshot.jpg'
      });
      ipcRenderer.send('service:command-result', {
        requestId: cmd.requestId,
        result
      });
    } finally {
      isChatCommandBusy = false;
    }
  } else if (cmd.action === 'webview-nav') {
    const result = await handleWebviewGamepadNav(cmd);
    ipcRenderer.send('service:command-result', {
      requestId: cmd.requestId,
      result
    });
  } else if (cmd.action === 'is-text-input-focused') {
    ipcRenderer.send('service:command-result', {
      requestId: cmd.requestId,
      result: { ok: true, focused: isEditableTextElement(getDeepActiveElement()) }
    });
  } else if (cmd.action === 'focus-composer') {
    const composer = findMessageComposer();
    if (composer) {
      try { composer.scrollIntoView({ block: 'nearest', inline: 'nearest' }); } catch {}
      await dispatchMainWorldClick(composer);
      try { composer.focus(); } catch {}
    }
  } else if (cmd.action === 'power-mode') {
    const nextLow = typeof cmd.lowPower === 'boolean' ? cmd.lowPower : currentLowPower;
    const nextVoice = typeof cmd.voiceActive === 'boolean' ? cmd.voiceActive : currentVoiceActive;
    const lowChanged = nextLow !== currentLowPower;
    currentLowPower = nextLow;
    currentVoiceActive = nextVoice;
    if (lowChanged) {
      restartPollIntervals();
    }
    try {
      window.postMessage({
        __commhubCtrl: bridgeToken,
        kind: 'power-mode',
        lowPower: currentLowPower,
        voiceActive: currentVoiceActive
      }, '*');
    } catch {}
  } else if (cmd.action === 'arm-gamescope-share') {
    try {
      window.postMessage({
        __commhubCtrl: bridgeToken,
        kind: 'gamescope-arm',
        width: cmd.width || 1280,
        height: cmd.height || 720,
        fps: cmd.fps || 20,
        ttlMs: cmd.ttlMs || 15000
      }, '*');
    } catch {}
  } else if (cmd.action === 'stop-gamescope-share') {
    try {
      window.postMessage({
        __commhubCtrl: bridgeToken,
        kind: 'gamescope-stop'
      }, '*');
    } catch {}
  } else if (cmd.action === 'scrape-now') {
    lastSentScrapeSig = '';
    scrapeAndSendState();
  }
});

ipcRenderer.on('service:gamescope-frame', (_event, data) => {
  if (!data) return;
  try {
    const bytes = data instanceof Uint8Array
      ? data
      : new Uint8Array(data.buffer || data, data.byteOffset || 0, data.byteLength || data.length || 0);
    if (!bytes.length) return;
    window.postMessage({
      __commhubCtrl: bridgeToken,
      kind: 'gamescope-frame',
      bytes
    }, '*');
  } catch {}
});

let currentLowPower = Boolean(serviceInfo.lowPower);
let currentVoiceActive = Boolean(serviceInfo.voiceActive);
let scrapeIntervalId = null;
let callIntervalId = null;

function restartPollIntervals() {
  if (scrapeIntervalId) {
    clearInterval(scrapeIntervalId);
    scrapeIntervalId = null;
  }
  if (callIntervalId) {
    clearInterval(callIntervalId);
    callIntervalId = null;
  }
  const scrapeMs = currentLowPower ? 6000 : 2500;
  const callMs = currentLowPower ? 1800 : 1000;
  scrapeIntervalId = setInterval(scrapeAndSendState, scrapeMs);
  callIntervalId = setInterval(checkAndReportCall, callMs);
}

let scrapeTimer = null;
function scheduleScrape() {
  if (scrapeTimer) return;
  const debounceMs = currentLowPower ? 2200 : 900;
  scrapeTimer = setTimeout(() => {
    scrapeTimer = null;
    scrapeAndSendState();
  }, debounceMs);
}

function getDeepActiveElement() {
  let el = document.activeElement;
  let guard = 0;
  while (el && el.shadowRoot && el.shadowRoot.activeElement && guard < 8) {
    el = el.shadowRoot.activeElement;
    guard += 1;
  }
  return el || null;
}

const NON_TEXT_INPUT_TYPES = new Set([
  'checkbox', 'radio', 'button', 'submit', 'reset',
  'file', 'range', 'color', 'hidden', 'image',
  'time', 'date', 'datetime-local', 'month', 'week'
]);

function isEditableTextElement(el) {
  if (!el || el === document.body || el === document.documentElement) return false;
  if (el.disabled || el.readOnly) return false;
  const tag = String(el.tagName || '').toUpperCase();
  if (tag === 'TEXTAREA') return true;
  if (tag === 'INPUT') {
    const type = String(el.getAttribute('type') || el.type || 'text').toLowerCase();
    return !NON_TEXT_INPUT_TYPES.has(type);
  }
  if (el.isContentEditable) return true;
  const role = String((el.getAttribute && el.getAttribute('role')) || '').toLowerCase();
  if (role === 'textbox' || role === 'searchbox') return true;
  return false;
}

// =========================================================================
// FULL-APP 2D SPATIAL GAMEPAD NAVIGATION (inside webview messengers)
// =========================================================================
const GP_NAV_SELECTOR = [
  'a[href]',
  'button:not(:disabled)',
  '[role="button"]',
  '[role="tab"]',
  '[role="menuitem"]',
  '[role="option"]',
  '[role="listitem"]',
  '[role="row"]',
  '[role="treeitem"]',
  '[role="link"]',
  '[role="switch"]',
  '[role="checkbox"]',
  'input:not([type="hidden"]):not(:disabled)',
  'textarea:not(:disabled)',
  'select:not(:disabled)',
  '[contenteditable="true"]',
  '[role="textbox"]',
  '[role="searchbox"]',
  '[tabindex]:not([tabindex="-1"])'
].join(', ');

const GP_SPECIFIC_TAGS = new Set(['A', 'BUTTON', 'INPUT', 'TEXTAREA', 'SELECT']);
let gpFocusedNode = null;
let gpStyleInjected = false;

function ensureGamepadNavStyle() {
  if (gpStyleInjected) return;
  try {
    if (document.getElementById('commhub-gp-style')) {
      gpStyleInjected = true;
      return;
    }
    const style = document.createElement('style');
    style.id = 'commhub-gp-style';
    style.textContent = `
      [data-commhub-gp-focus="1"] {
        outline: 3px solid #89b4fa !important;
        outline-offset: -2px !important;
        box-shadow: 0 0 0 2px rgba(17, 17, 27, 0.85), 0 0 14px rgba(137, 180, 250, 0.78) !important;
      }
    `;
    (document.head || document.documentElement).appendChild(style);
    gpStyleInjected = true;
  } catch {}
}

function clearGamepadNavFocus() {
  if (gpFocusedNode) {
    try { gpFocusedNode.removeAttribute('data-commhub-gp-focus'); } catch {}
    gpFocusedNode = null;
  }
  try {
    const stale = document.querySelectorAll('[data-commhub-gp-focus="1"]');
    for (let i = 0; i < stale.length; i += 1) {
      stale[i].removeAttribute('data-commhub-gp-focus');
    }
  } catch {}
}

function setGamepadNavFocus(el) {
  if (!el) return null;
  ensureGamepadNavStyle();
  if (gpFocusedNode && gpFocusedNode !== el) {
    try { gpFocusedNode.removeAttribute('data-commhub-gp-focus'); } catch {}
  }
  gpFocusedNode = el;
  try {
    el.setAttribute('data-commhub-gp-focus', '1');
    el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  } catch {}
  return el;
}

function isNavElementVisible(el, vw, vh) {
  if (!el || typeof el.getBoundingClientRect !== 'function') return false;
  if (el.getAttribute('aria-hidden') === 'true' || el.hasAttribute('inert')) return false;
  if (el.disabled) return false;
  const r = el.getBoundingClientRect();
  if (r.width < 10 || r.height < 10) return false;
  if (r.bottom < -20 || r.top > vh + 20 || r.right < -20 || r.left > vw + 20) return false;
  if (!isEditableTextElement(el) && r.width > vw * 0.92 && r.height > vh * 0.75) return false;
  try {
    const st = window.getComputedStyle(el);
    if (!st || st.display === 'none' || st.visibility === 'hidden') return false;
    if (Number.parseFloat(st.opacity || '1') <= 0.05) return false;
    if (st.pointerEvents === 'none') return false;
  } catch {}
  return true;
}

function collectNavigableElements() {
  const vw = window.innerWidth || 1280;
  const vh = window.innerHeight || 800;
  let raw = [];
  try {
    raw = Array.from(document.querySelectorAll(GP_NAV_SELECTOR));
  } catch {
    return [];
  }
  const items = [];
  for (let i = 0; i < raw.length && items.length < 360; i += 1) {
    const el = raw[i];
    if (!isNavElementVisible(el, vw, vh)) continue;
    const r = el.getBoundingClientRect();
    const isSpecific = GP_SPECIFIC_TAGS.has(String(el.tagName || '').toUpperCase()) || el.isContentEditable;
    // Deduplicate nearly identical rects, keeping the more specific interactive node
    let dupIdx = -1;
    for (let j = 0; j < items.length; j += 1) {
      const ir = items[j].rect;
      if (
        Math.abs(ir.left - r.left) <= 4 &&
        Math.abs(ir.top - r.top) <= 4 &&
        Math.abs(ir.width - r.width) <= 8 &&
        Math.abs(ir.height - r.height) <= 8
      ) {
        dupIdx = j;
        break;
      }
    }
    if (dupIdx !== -1) {
      if (isSpecific && !items[dupIdx].isSpecific) {
        items[dupIdx] = { el, rect: r, isSpecific };
      }
      continue;
    }
    items.push({ el, rect: r, isSpecific });
  }
  return items;
}

function pickSpatialCandidate(currentRect, candidates, dir) {
  if (!currentRect || !Array.isArray(candidates) || candidates.length === 0) return null;
  const cx = currentRect.left + currentRect.width / 2;
  const cy = currentRect.top + currentRect.height / 2;
  let best = null;
  let bestScore = Infinity;

  for (let i = 0; i < candidates.length; i += 1) {
    const item = candidates[i];
    const r = item.rect;
    const nx = r.left + r.width / 2;
    const ny = r.top + r.height / 2;
    const dx = nx - cx;
    const dy = ny - cy;
    let primary = 0;
    let secondary = 0;
    let overlapsCross = false;

    if (dir === 'right') {
      if (dx <= 4) continue;
      primary = dx;
      secondary = Math.abs(dy);
      overlapsCross = r.bottom >= currentRect.top && r.top <= currentRect.bottom;
    } else if (dir === 'left') {
      if (dx >= -4) continue;
      primary = -dx;
      secondary = Math.abs(dy);
      overlapsCross = r.bottom >= currentRect.top && r.top <= currentRect.bottom;
    } else if (dir === 'down') {
      if (dy <= 4) continue;
      primary = dy;
      secondary = Math.abs(dx);
      overlapsCross = r.right >= currentRect.left && r.left <= currentRect.right;
    } else if (dir === 'up') {
      if (dy >= -4) continue;
      primary = -dy;
      secondary = Math.abs(dx);
      overlapsCross = r.right >= currentRect.left && r.left <= currentRect.right;
    } else {
      continue;
    }

    const weight = overlapsCross ? 0.65 : 2.6;
    const score = primary + secondary * weight;
    if (score < bestScore) {
      bestScore = score;
      best = item;
    }
  }
  return best ? best.el : null;
}

function scrollNearestScrollable(anchorEl, deltaY) {
  const dy = Math.round(Number(deltaY) || 0);
  if (dy === 0) return false;
  let node = anchorEl;
  if (!node || !node.isConnected) {
    try {
      node = document.elementFromPoint(
        Math.round((window.innerWidth || 800) / 2),
        Math.round((window.innerHeight || 600) / 2)
      );
    } catch {
      node = document.activeElement;
    }
  }
  while (node && node !== document.body && node !== document.documentElement) {
    try {
      const st = window.getComputedStyle(node);
      const overflowY = String((st && st.overflowY) || '').toLowerCase();
      if (
        (overflowY === 'auto' || overflowY === 'scroll' || overflowY === 'overlay') &&
        node.scrollHeight > node.clientHeight + 8
      ) {
        const before = node.scrollTop;
        node.scrollTop += dy;
        if (node.scrollTop !== before) return true;
      }
    } catch {}
    node = node.parentElement;
  }
  try {
    window.scrollBy(0, dy);
    return true;
  } catch {
    return false;
  }
}

async function handleWebviewGamepadNav(cmd) {
  const op = String((cmd && cmd.op) || 'enter').toLowerCase();
  if (op === 'clear') {
    clearGamepadNavFocus();
    return { ok: true };
  }
  if (op === 'scroll') {
    scrollNearestScrollable(gpFocusedNode, cmd && cmd.deltaY);
    return { ok: true };
  }
  if (op === 'back') {
    const dlg = document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"]');
    if (dlg) {
      try {
        const target = getDeepActiveElement() || dlg;
        target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true, cancelable: true }));
        target.dispatchEvent(new KeyboardEvent('keyup', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true, cancelable: true }));
      } catch {}
      return { ok: true, closedModal: true };
    }
    return { ok: true, closedModal: false };
  }

  const vw = window.innerWidth || 1280;
  const vh = window.innerHeight || 800;

  if (op === 'enter') {
    if (gpFocusedNode && gpFocusedNode.isConnected && isNavElementVisible(gpFocusedNode, vw, vh)) {
      setGamepadNavFocus(gpFocusedNode);
      return { ok: true, focused: true, isTextInput: isEditableTextElement(gpFocusedNode) };
    }
    const items = collectNavigableElements();
    if (items.length === 0) return { ok: true, focused: false };
    items.sort((a, b) => (a.rect.top * 0.6 + a.rect.left) - (b.rect.top * 0.6 + b.rect.left));
    const chosen = items[0].el;
    setGamepadNavFocus(chosen);
    return { ok: true, focused: true, isTextInput: isEditableTextElement(chosen) };
  }

  if (op === 'move') {
    const dir = String((cmd && cmd.dir) || '').toLowerCase();
    if (!gpFocusedNode || !gpFocusedNode.isConnected || !isNavElementVisible(gpFocusedNode, vw, vh)) {
      return handleWebviewGamepadNav({ op: 'enter' });
    }
    const curRect = gpFocusedNode.getBoundingClientRect();
    let candidates = collectNavigableElements().filter((it) => it.el !== gpFocusedNode);
    let next = pickSpatialCandidate(curRect, candidates, dir);

    if (!next && dir === 'left') {
      clearGamepadNavFocus();
      return { ok: true, escapedLeft: true };
    }

    if (!next && (dir === 'up' || dir === 'down')) {
      scrollNearestScrollable(gpFocusedNode, dir === 'down' ? 220 : -220);
      await sleepMs(45);
      candidates = collectNavigableElements().filter((it) => it.el !== gpFocusedNode);
      next = pickSpatialCandidate(gpFocusedNode.getBoundingClientRect(), candidates, dir);
    }

    if (next) {
      setGamepadNavFocus(next);
      return { ok: true, moved: true, isTextInput: isEditableTextElement(next) };
    }
    return { ok: true, moved: false, isTextInput: isEditableTextElement(gpFocusedNode) };
  }

  if (op === 'activate') {
    const target = (gpFocusedNode && gpFocusedNode.isConnected) ? gpFocusedNode : getDeepActiveElement();
    if (!target || target === document.body || target === document.documentElement) {
      return { ok: false, activated: false };
    }
    try { target.scrollIntoView({ block: 'nearest', inline: 'nearest' }); } catch {}
    const isInput = isEditableTextElement(target);
    await dispatchMainWorldClick(target);
    if (isInput) {
      try { target.focus(); } catch {}
    }
    return { ok: true, activated: true, isTextInput: isInput };
  }

  return { ok: false, error: 'Unknown webview-nav op' };
}

window.addEventListener('DOMContentLoaded', () => {
  injectMainWorldNotificationBridge();
  scrapeAndSendState();

  document.addEventListener('pointerdown', (e) => {
    if (e && e.isTrusted && gpFocusedNode) {
      clearGamepadNavFocus();
    }
  }, { passive: true, capture: true });

  const observer = new MutationObserver(() => {
    scheduleScrape();
  });
  const watchTitle = () => {
    const titleEl = document.querySelector('title');
    if (titleEl) {
      observer.observe(titleEl, { childList: true });
    }
  };
  watchTitle();
  if (document.head) {
    const headObserver = new MutationObserver(() => watchTitle());
    headObserver.observe(document.head, { childList: true });
  }

  restartPollIntervals();
});
