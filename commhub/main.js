'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const {
  app,
  BrowserWindow,
  Tray,
  Menu,
  Notification,
  ipcMain,
  nativeImage,
  session,
  shell,
  clipboard,
  desktopCapturer,
  screen,
  powerMonitor,
  globalShortcut,
  dialog
} = require('electron');

const {
  loadConfig,
  saveConfig,
  toggleService,
  addCustomService,
  removeCustomService,
  exportPortableConfig,
  importPortableConfig,
  toggleMutedChat,
  toggleFavoriteVoiceChannel,
  sanitizePort,
  sanitizeHost,
  sanitizeApiToken,
  generateApiToken,
  sanitizeUpdateRepo,
  sanitizePowerProfile,
  sanitizeSpotifyMode,
  sanitizeHotkeys,
  sanitizeSpellcheck,
  sanitizeVoiceChannelRef,
  isSteamOS
} = require('./config');
const {
  detectOnAcPower: detectOnAcPowerHelper,
  computeEffectiveLowPower: computeEffectiveLowPowerHelper,
  detectSessionMode: detectSessionModeHelper,
  isServiceEnabledForMode: isServiceEnabledForModeHelper,
  detectPipeWireStatus
} = require('./power-session');
const {
  sanitizeNotificationProfile,
  sanitizeDndSchedule,
  sanitizeNotificationSounds,
  isWithinDndSchedule,
  evaluateNotificationPolicy
} = require('./notifications-policy');
const {
  checkForUpdates,
  getUpdateStatus,
  applyUpdate,
  detectLocalDecky
} = require('./updater');
const { AvatarCache, createApiServer } = require('./api-server');
const { detectRunningGameProcesses, pickBestGameSource, detectActiveGameInfo } = require('./game-detector');
const { createUnreadTracker } = require('./unread-tracker');
const { attachSessionCookiePersistence } = require('./cookie-persistence');
const { createDiscordCatalog } = require('./discord-catalog');
const { createCallManager } = require('./call-manager');
const {
  isNativeImageMostlyBlack,
  detectGamescopePipeWireNode,
  createGamescopeCapturer,
  hasCommand
} = require('./gamescope-capture');
const {
  applyAudioMix,
  getAudioMixStatus,
  clampAudioMix
} = require('./audio-mixer');
const {
  checkPolishText,
  ensurePolishDictionaryAsync,
  getSpellcheckEngineInfo
} = require('./spellcheck');
const { createSpotifyController } = require('./spotify-controller');
const diagnostics = require('./diagnostics');

process.on('uncaughtException', (err) => {
  console.error('[CommHub] Uncaught exception:', err && err.stack ? err.stack : err);
});
process.on('unhandledRejection', (reason) => {
  console.error('[CommHub] Unhandled rejection:', reason);
});

const IS_LOW_POWER = isSteamOS();
const IS_FOREGROUND_APP =
  process.env.COMMHUB_FOREGROUND_APP === '1' ||
  process.argv.includes('--foreground');

function detectOnAcPower() {
  return detectOnAcPowerHelper({ powerMonitor, isLowPower: IS_LOW_POWER });
}

let onAcPower = detectOnAcPower();

// Cap V8 renderer/main heap on both PC and SteamOS and prevent hidden-window occlusion freezing
app.commandLine.appendSwitch('js-flags', '--max-old-space-size=512');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.commandLine.appendSwitch('disable-renderer-backgrounding');

if (process.env.COMMHUB_DISABLE_GPU === '1' || process.argv.includes('--disable-gpu')) {
  app.disableHardwareAcceleration();
}

if (process.env.COMMHUB_OZONE === 'wayland') {
  app.commandLine.appendSwitch('ozone-platform', 'wayland');
  app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
  if (process.env.COMMHUB_ALLOW_WAYLAND_GPU_COMPOSITING !== '1') {
    app.commandLine.appendSwitch('disable-gpu-compositing');
  }
} else if (process.env.DISPLAY) {
  app.commandLine.appendSwitch('ozone-platform', 'x11');
  if (process.env.COMMHUB_ENABLE_PIPEWIRE !== '1') {
    app.commandLine.appendSwitch('disable-features', 'WebRtcPipeWireCapturer,CalculateNativeWinOcclusion');
  } else {
    app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
  }
} else {
  app.commandLine.appendSwitch('ozone-platform', 'wayland');
  app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
  if (process.env.COMMHUB_ALLOW_WAYLAND_GPU_COMPOSITING !== '1') {
    app.commandLine.appendSwitch('disable-gpu-compositing');
  }
}

if (process.env.COMMHUB_PASSWORD_STORE && process.env.COMMHUB_PASSWORD_STORE.trim()) {
  app.commandLine.appendSwitch('password-store', process.env.COMMHUB_PASSWORD_STORE.trim());
} else if (IS_LOW_POWER) {
  // Always use basic store on SteamOS so Gaming Mode and Desktop Mode share identical cookie encryption
  app.commandLine.appendSwitch('password-store', 'basic');
}

// Pin userData to ~/.config/commhub BEFORE single-instance lock so Steam Library, Desktop Mode, and systemd always share one profile
const PINNED_USER_DATA_DIR = path.join(os.homedir(), '.config', 'commhub');
try {
  fs.mkdirSync(PINNED_USER_DATA_DIR, { recursive: true });
  app.setPath('userData', PINNED_USER_DATA_DIR);
} catch {}

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
  process.exit(0);
}

const APP_VERSION = '2.10.0';
const ICON_PATH = path.join(__dirname, 'assets', 'icon.png');
const ICON_UNREAD_PATH = path.join(__dirname, 'assets', 'icon-unread.png');
const PRELOAD_SERVICE_PATH = path.join(__dirname, 'preload-service.js');
const PRELOAD_SHELL_PATH = path.join(__dirname, 'preload-shell.js');
const PRELOAD_CALL_TOAST_PATH = path.join(__dirname, 'preload-call-toast.js');
const CALL_TOAST_HTML_PATH = path.join(__dirname, 'call-toast.html');

const avatarCache = new AvatarCache(100);
const mediaCache = new AvatarCache(48);
const urlToMediaKey = new Map();          // remote media URL -> mediaCache key
let recentMedia = [];                     // newest first, capped at 24
const hotkeysStatus = {
  enabled: false,
  waylandSession: Boolean(process.env.WAYLAND_DISPLAY),
  active: {}
};
const unthrottleTimers = new Map();       // serviceId -> Timeout
const warmupExtendedByService = new Set();// serviceId -> already extended once during loading
const loadingByService = new Map();       // serviceId -> boolean
const loadErrorByService = new Map();     // serviceId -> string
const retryCountByService = new Map();    // serviceId -> retry attempt count
const retryTimerByService = new Map();    // serviceId -> Timeout
const autoRecoverTimersByService = new Map(); // serviceId -> Timeout
const autoRecoverAttemptedByService = new Set(); // serviceId -> already tried 1-shot reload
const attachedResilienceWcIds = new Set(); // webContents IDs with did-fail-load / render-process-gone attached
let lastTraySig = '';
let lastTrayHasUnread = null;
let lastPushedStateSig = '';
const unreadTracker = createUnreadTracker();
const discordCatalog = createDiscordCatalog();
const callManager = createCallManager();
let appConfig = loadConfig();
let mainWindow = null;
let callToastWindow = null;
let tray = null;
let isQuitting = false;
let apiServer = null;

// Service runtime maps
const webviewContentsByService = new Map(); // serviceId -> WebContents
const extraWebContentsByService = new Map();   // serviceId -> Set<WebContents> (popup windows)
const serviceByWebContentsId = new Map();   // webContents.id -> serviceObj
const callDebugLogs = []; // newest first, capped at 40
function recordCallLog(kind, data) {
  const entry = { ts: new Date().toISOString(), kind, ...(data && typeof data === 'object' ? data : { data }) };
  callDebugLogs.unshift(entry);
  if (callDebugLogs.length > 40) callDebugLogs.length = 40;
  console.log(`[CommHub Call] ${kind}`, JSON.stringify(data || {}));
}
const unreadByService = new Map();          // serviceId -> number
const chatsByService = new Map();           // serviceId -> Chat[]
const loggedInByService = new Map();        // serviceId -> boolean
const authRequiredByService = new Map();    // serviceId -> boolean
const authReasonByService = new Map();      // serviceId -> string
const authStreakByService = new Map();      // serviceId -> consecutive authRequired scrapes
const lastScrapeByService = new Map();      // serviceId -> { ts, debug }
const lastDiagStateByService = new Map();   // serviceId -> serialized transition key
const consoleErrCountByService = new Map(); // serviceId -> logged console errors count
let bootInfo = null;
const pendingServiceRequests = new Map();   // requestId -> { resolve, timer }
const baselineScrapedServices = new Set();  // serviceId
const prevUnreadByChatKey = new Map();      // `${serviceId}::${chatKey}` -> { unreadCount, preview }
const urlToAvatarKey = new Map();           // remote avatar URL -> avatarKey
const pendingAvatarFetches = new Set();     // remote avatar URLs in flight

let activeServiceId = 'messenger';
let notifications = []; // newest first, capped at 50
let normalTrayIcon = null;
let unreadTrayIcon = null;

const discordRuntimeState = {
  inVoice: false,
  voiceChannel: '',
  voiceChannelId: '',
  muted: false,
  deafened: false,
  camera: false,
  streaming: false,
  streamingSource: '',
  detectedGame: null,
  currentAccount: null,
  currentGuildId: '',
  currentGuildName: ''
};
let pendingShareMode = null;
let pendingDisplayMediaCallback = null;
let activeGamescopeCapturer = null;
let gamescopeShareStartedAt = 0;
let lastGamescopeFrameSentAt = 0;
let lastGamescopeFrameBuf = null;
let spotifyPollTimer = null;
let latestSpotifyState = {
  mode: 'idle',
  active: false,
  localRunning: false,
  localLauncher: '',
  spotifydActive: false,
  spotifydDeviceName: '',
  soloistInstalled: false,
  soloistConfigured: false,
  soloistActive: false,
  soloistDeviceName: '',
  soloistDownloadUrl: '',
  soloistDeveloperUrl: 'https://developer.spotify.com/dashboard',
  flatpakAvailable: false,
  flatpakLabel: '',
  gamepadBridgeActive: false,
  audioQuality: '',
  playing: false,
  track: '',
  artist: '',
  album: '',
  albumArt: '',
  progressMs: 0,
  durationMs: 0,
  progress: '0:00',
  duration: '0:00',
  volume: 100,
  shuffle: false,
  repeat: 'off',
  device: '',
  error: ''
};
const spotifyController = createSpotifyController();

function buildCleanUserAgent() {
  const defaultUa = app.userAgentFallback || '';
  return defaultUa
    .replace(/\sElectron\/[^\s]+/g, '')
    .replace(/\scommhub\/[^\s]+/gi, '')
    .replace(/\s+$/g, '') ||
    'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36';
}

const CLEAN_USER_AGENT = buildCleanUserAgent();

let currentSessionMode = detectSessionModeHelper({ isLowPower: IS_LOW_POWER });

function isDesktopNotificationsSuppressed() {
  return currentSessionMode === 'gaming' || (!IS_LOW_POWER && process.env.COMMHUB_NO_TRAY === '1');
}

function isMainWindowVisible() {
  return Boolean(
    mainWindow &&
    !mainWindow.isDestroyed() &&
    mainWindow.isVisible() &&
    !mainWindow.isMinimized()
  );
}

function getEffectiveServiceMode() {
  if (IS_FOREGROUND_APP || isMainWindowVisible()) return 'desktop';
  return currentSessionMode;
}

function isServiceEnabledForMode(svc, mode = getEffectiveServiceMode()) {
  return isServiceEnabledForModeHelper(svc, mode);
}

function getEnabledServices() {
  return appConfig.services.filter((s) => isServiceEnabledForMode(s));
}

function syncServicesForEffectiveMode() {
  const effMode = getEffectiveServiceMode();
  for (const svc of appConfig.services) {
    if (!isServiceEnabledForMode(svc, effMode)) {
      cleanupDisabledServiceRuntime(svc.id);
    } else {
      configureSessionPermissions(`persist:${svc.id}`);
    }
  }
}

function cleanupDisabledServiceRuntime(sid) {
  loggedInByService.delete(sid);
  authRequiredByService.delete(sid);
  authReasonByService.delete(sid);
  authStreakByService.delete(sid);
  unreadByService.delete(sid);
  chatsByService.delete(sid);
  loadingByService.delete(sid);
  loadErrorByService.delete(sid);
  const ar = autoRecoverTimersByService.get(sid);
  if (ar) {
    clearTimeout(ar);
    autoRecoverTimersByService.delete(sid);
  }
  autoRecoverAttemptedByService.delete(sid);
}

function refreshSessionMode() {
  const next = detectSessionModeHelper({ isLowPower: IS_LOW_POWER });
  if (next === currentSessionMode) return;
  const prev = currentSessionMode;
  currentSessionMode = next;
  syncServicesForEffectiveMode();
  if (currentSessionMode === 'desktop' && !tray) {
    createTray();
  } else if (currentSessionMode === 'gaming' && callToastWindow && !callToastWindow.isDestroyed()) {
    try { callToastWindow.hide(); } catch {}
  }
  diagnostics.logEvent('session', '', 'mode-change', {
    from: prev,
    to: next,
    activeServices: getEnabledServices().map((s) => s.id)
  });
  pushStateToClients(true);
}

function ensureActiveServiceValid() {
  const enabled = getEnabledServices();
  if (enabled.length === 0) {
    activeServiceId = '';
    return;
  }
  if (!enabled.some((s) => s.id === activeServiceId)) {
    const prev = activeServiceId;
    activeServiceId = enabled[0].id;
    diagnostics.logEvent('ui', activeServiceId, 'active-service-fallback', {
      from: prev,
      to: activeServiceId,
      sessionMode: currentSessionMode,
      effectiveServiceMode: getEffectiveServiceMode(),
      isForegroundApp: IS_FOREGROUND_APP,
      windowVisible: isMainWindowVisible(),
      enabledIds: enabled.map((s) => s.id)
    });
  }
}

function getLocalApiLoopbackHost() {
  const h = String(appConfig.apiHost || '').trim();
  if (!h || h === '0.0.0.0' || h === '::') return '127.0.0.1';
  return h;
}

function storeAvatarAndBuildUrl(dataUrl) {
  if (!dataUrl) return null;
  const key = avatarCache.storeDataUrl(dataUrl);
  if (!key) return null;
  return {
    key,
    avatarUrl: `http://${getLocalApiLoopbackHost()}:${appConfig.apiPort}/api/avatar/${key}`
  };
}

function buildAvatarInfoFromKey(key) {
  if (!key) return null;
  return {
    key,
    avatarUrl: `http://${getLocalApiLoopbackHost()}:${appConfig.apiPort}/api/avatar/${key}`
  };
}

function fetchRemoteAvatarForService(serviceId, remoteUrl) {
  if (!serviceId || !remoteUrl || typeof remoteUrl !== 'string' || !/^https?:\/\//i.test(remoteUrl)) {
    return;
  }
  if (urlToAvatarKey.has(remoteUrl) || pendingAvatarFetches.has(remoteUrl)) {
    return;
  }
  pendingAvatarFetches.add(remoteUrl);
  const ses = session.fromPartition(`persist:${serviceId}`);
  ses.fetch(remoteUrl)
    .then(async (resp) => {
      if (!resp || !resp.ok) return;
      const mime = (resp.headers && resp.headers.get && resp.headers.get('content-type')) || 'image/png';
      const arr = await resp.arrayBuffer();
      const rawBuf = Buffer.from(arr);
      if (rawBuf.length === 0 || rawBuf.length > 2 * 1024 * 1024) return;
      let finalBuf = rawBuf;
      let finalMime = mime.split(';')[0].trim();
      try {
        const img = nativeImage.createFromBuffer(rawBuf);
        if (!img.isEmpty()) {
          const resized = img.resize({ width: 96, height: 96, quality: 'good' });
          finalBuf = resized.toPNG();
          finalMime = 'image/png';
        }
      } catch {}
      const key = avatarCache.storeBuffer(finalBuf, finalMime);
      if (!key) return;
      if (urlToAvatarKey.size >= 300) {
        const oldestKey = urlToAvatarKey.keys().next().value;
        urlToAvatarKey.delete(oldestKey);
      }
      urlToAvatarKey.set(remoteUrl, key);
      const avInfo = buildAvatarInfoFromKey(key);
      let updated = false;
      const list = chatsByService.get(serviceId) || [];
      for (const c of list) {
        if (c.avatarSrc === remoteUrl && !c.avatarKey) {
          c.avatarKey = avInfo.key;
          c.avatarUrl = avInfo.avatarUrl;
          updated = true;
        }
      }
      for (const n of notifications) {
        if (n.service === serviceId && (n.iconUrl === remoteUrl || (!n.avatarKey && list.some((c) => c.avatarSrc === remoteUrl && c.chatName && n.chatName && c.chatName.toLowerCase() === n.chatName.toLowerCase())))) {
          n.avatarKey = avInfo.key;
          n.avatarUrl = avInfo.avatarUrl;
          updated = true;
        }
      }
      if (updated) {
        pushStateToClients();
      }
    })
    .catch(() => {})
    .finally(() => {
      pendingAvatarFetches.delete(remoteUrl);
    });
}

function getMergedChats() {
  const merged = new Map();

  for (const svc of getEnabledServices()) {
    const list = chatsByService.get(svc.id) || [];
    for (const c of list) {
      const k = `${svc.id}::${(c.chatId || c.chatName || '').toLowerCase()}`;
      merged.set(k, { ...c });
    }
  }

  for (const n of notifications) {
    const k = `${n.service}::${(n.chatId || n.chatName || '').toLowerCase()}`;
    const existing = merged.get(k);
    if (!existing) {
      merged.set(k, {
        service: n.service,
        chatId: n.chatId || n.chatName,
        chatName: n.chatName || n.title,
        preview: n.body || '',
        unreadCount: n.unread ? 1 : 0,
        avatarUrl: n.avatarUrl || null,
        avatarKey: n.avatarKey || null,
        timestamp: n.timestamp
      });
    } else {
      if (!existing.avatarUrl && n.avatarUrl) {
        existing.avatarUrl = n.avatarUrl;
        existing.avatarKey = n.avatarKey || null;
      }
      if (n.unread && existing.unreadCount === 0) {
        existing.unreadCount = 1;
      }
      if (!existing.timestamp || n.timestamp > existing.timestamp) {
        existing.timestamp = n.timestamp;
      }
    }
  }

  return Array.from(merged.values()).sort((a, b) => {
    const ua = a.unreadCount > 0 ? 1 : 0;
    const ub = b.unreadCount > 0 ? 1 : 0;
    if (ua !== ub) return ub - ua;
    const la = Number.isFinite(a.listIndex) ? a.listIndex : 9999;
    const lb = Number.isFinite(b.listIndex) ? b.listIndex : 9999;
    if (la !== lb) return la - lb;
    return (b.timestamp || 0) - (a.timestamp || 0);
  });
}

function computeEffectiveLowPower(profile = appConfig.powerProfile, onAc = onAcPower) {
  return computeEffectiveLowPowerHelper(sanitizePowerProfile(profile, 'auto'), onAc);
}

function isServiceInActiveVoiceOrCall(serviceId) {
  if (!serviceId) return false;
  if (serviceId === 'discord' && Boolean(discordRuntimeState.inVoice)) return true;
  const activeCall = callManager.getActiveCall();
  if (activeCall && activeCall.service === serviceId) return true;
  return false;
}

function shouldThrottleService(serviceId) {
  if (!computeEffectiveLowPower()) return false;
  if (isServiceInActiveVoiceOrCall(serviceId)) return false;
  if (unthrottleTimers.has(serviceId)) return false;
  return true;
}

function getPowerState() {
  const effLow = computeEffectiveLowPower();
  return {
    profile: sanitizePowerProfile(appConfig.powerProfile, 'auto'),
    onAc: Boolean(onAcPower),
    effectiveMode: effLow ? 'battery' : 'performance',
    voiceBoostActive: Boolean(discordRuntimeState.inVoice || callManager.getActiveCall()),
    pipewireOk: detectPipeWireStatus()
  };
}

function applyPowerModeToAllServices() {
  const effLow = computeEffectiveLowPower();
  for (const [sid, wc] of webviewContentsByService.entries()) {
    if (!wc || wc.isDestroyed()) continue;
    const voiceActive = isServiceInActiveVoiceOrCall(sid);
    try { wc.setBackgroundThrottling(shouldThrottleService(sid)); } catch {}
    try {
      wc.send('service:command', {
        action: 'power-mode',
        lowPower: effLow,
        voiceActive
      });
    } catch {}
  }
  if (mainWindow && !mainWindow.isDestroyed() && mainWindow.webContents) {
    try {
      mainWindow.webContents.setBackgroundThrottling(
        Boolean(effLow && !discordRuntimeState.inVoice && !callManager.getActiveCall())
      );
    } catch {}
  }
}

function setPowerProfileAction({ profile } = {}) {
  const nextProfile = sanitizePowerProfile(profile, '');
  if (!nextProfile) {
    return { ok: false, error: 'Nieprawidłowy profil zasilania (dozwolone: auto, battery, performance)' };
  }
  appConfig = saveConfig({ ...appConfig, powerProfile: nextProfile });
  diagnostics.logEvent('power', '', 'profile-change', getPowerState());
  applyPowerModeToAllServices();
  pushStateToClients(true);
  return { ok: true, power: getPowerState() };
}

function getPublicState() {
  ensureActiveServiceValid();
  const servicesState = appConfig.services.map((svc) => {
    const effEnabled = isServiceEnabledForMode(svc);
    return {
      id: svc.id,
      name: svc.name,
      url: svc.url,
      type: svc.type,
      color: svc.color,
      enabled: effEnabled,
      enabledDesktop: Boolean(svc.enabled),
      enabledGaming: Boolean(svc.enabledGaming),
      builtin: svc.builtin,
      unreadCount: effEnabled ? (unreadByService.get(svc.id) || 0) : 0,
      ready: effEnabled && webviewContentsByService.has(svc.id),
      loggedIn: effEnabled && Boolean(loggedInByService.get(svc.id)),
      authRequired: effEnabled && !loadingByService.get(svc.id) && Boolean(authRequiredByService.get(svc.id)) && (authStreakByService.get(svc.id) || 0) >= 2,
      authReason: effEnabled && !loadingByService.get(svc.id) && (authStreakByService.get(svc.id) || 0) >= 2 ? (authReasonByService.get(svc.id) || '') : '',
      loading: effEnabled && Boolean(loadingByService.get(svc.id)),
      loadError: effEnabled ? (loadErrorByService.get(svc.id) || '') : ''
    };
  });

  const totalUnread = servicesState.reduce((acc, s) => acc + (s.unreadCount || 0), 0);
  const scheduleActive = isWithinDndSchedule(appConfig.dndSchedule);
  const notifProfile = sanitizeNotificationProfile(appConfig.notificationProfile, 'all');
  const effectiveDnd = Boolean(appConfig.dnd || scheduleActive || notifProfile === 'silent');

  return {
    ok: true,
    version: APP_VERSION,
    sessionMode: currentSessionMode,
    effectiveServiceMode: getEffectiveServiceMode(),
    isForegroundApp: IS_FOREGROUND_APP,
    isSteamOS: IS_LOW_POWER,
    apiHost: appConfig.apiHost,
    apiPort: appConfig.apiPort,
    apiTokenProtected: Boolean(appConfig.apiToken),
    updateRepo: appConfig.updateRepo,
    power: getPowerState(),
    decky: detectLocalDecky(),
    dnd: appConfig.dnd,
    notificationPolicy: {
      profile: notifProfile,
      dndSchedule: appConfig.dndSchedule,
      scheduleActive,
      effectiveDnd,
      sounds: appConfig.notificationSounds,
      mutedChats: appConfig.mutedChats || []
    },
    hotkeys: appConfig.hotkeys,
    hotkeysStatus,
    spellcheck: {
      ...sanitizeSpellcheck(appConfig.spellcheck),
      engineInfo: getSpellcheckEngineInfo()
    },
    audioMix: clampAudioMix(appConfig.audioMix || 0),
    suppressWhenFocused: appConfig.suppressWhenFocused,
    startHidden: appConfig.startHidden,
    closeToTray: appConfig.closeToTray,
    windowVisible: Boolean(mainWindow && mainWindow.isVisible() && !mainWindow.isMinimized()),
    windowFocused: Boolean(mainWindow && mainWindow.isFocused()),
    activeService: activeServiceId,
    totalUnread,
    incomingCall: callManager.getActiveCall(),
    discord: {
      ...discordRuntimeState,
      ...(() => {
        const snap = discordCatalog.getSnapshot(discordRuntimeState);
        return {
          currentAccount: snap.currentAccount,
          currentGuildId: snap.currentGuildId,
          currentGuildName: snap.currentGuildName,
          servers: snap.servers,
          voiceChannels: snap.voiceChannels,
          contacts: snap.contacts,
          lastVoiceChannel: appConfig.lastVoiceChannel || null,
          favoriteVoiceChannels: appConfig.favoriteVoiceChannels || []
        };
      })()
    },
    services: servicesState,
    spotifyMode: sanitizeSpotifyMode(appConfig.spotifyMode, 'web'),
    spotify: latestSpotifyState,
    notifications: notifications.slice(0, 50),
    chats: getMergedChats().slice(0, 80),
    recentMedia: recentMedia.slice(0, 16)
  };
}

function buildStateChangeSig(st) {
  if (!st) return '';
  const dc = st.discord || {};
  const np = st.notificationPolicy || {};
  return JSON.stringify([
    st.activeService || '',
    st.sessionMode || '',
    st.effectiveServiceMode || '',
    Boolean(st.isForegroundApp),
    Boolean(st.dnd),
    np.profile || 'all',
    Boolean(np.effectiveDnd),
    Boolean(np.scheduleActive),
    Array.isArray(np.mutedChats) ? np.mutedChats.map((m) => m.key) : [],
    Boolean(st.windowVisible),
    Boolean(st.windowFocused),
    st.spellcheck ? `${Boolean(st.spellcheck.enabled)}|${(st.spellcheck.languages || []).join(',')}|${(st.spellcheck.customWords || []).length}` : '',
    clampAudioMix(st.audioMix || 0),
    st.power ? `${st.power.profile}|${st.power.onAc}|${st.power.effectiveMode}|${st.power.voiceBoostActive}|${st.power.pipewireOk}` : '',
    st.totalUnread || 0,
    st.incomingCall ? st.incomingCall.id : null,
    (st.services || []).map((s) => [s.id, Boolean(s.enabled), Boolean(s.enabledDesktop), Boolean(s.enabledGaming), Boolean(s.loggedIn), Boolean(s.authRequired), s.authReason || '', Boolean(s.ready), Boolean(s.loading), s.loadError || '', s.unreadCount || 0]),
    (st.notifications || []).map((n) => [n.id, Boolean(n.unread), Boolean(n.muted)]),
    (st.chats || []).map((c) => [c.service, c.chatId || '', c.chatName || '', c.preview || '', c.status || '', c.unreadCount || 0, c.avatarKey || '']),
    Array.isArray(st.recentMedia) ? st.recentMedia.map((m) => m.key) : [],
    [
      Boolean(dc.inVoice),
      dc.voiceChannelId || '',
      Boolean(dc.muted),
      Boolean(dc.deafened),
      Boolean(dc.streaming),
      dc.detectedGame || '',
      dc.lastVoiceChannel ? `${dc.lastVoiceChannel.guildId}:${dc.lastVoiceChannel.id}` : '',
      Array.isArray(dc.favoriteVoiceChannels) ? dc.favoriteVoiceChannels.map((f) => `${f.guildId}:${f.id}`) : [],
      Array.isArray(dc.servers) ? dc.servers.length : 0,
      Array.isArray(dc.voiceChannels) ? dc.voiceChannels.map((v) => `${v.id}:${v.usersCount || 0}`) : []
    ],
    st.spotifyMode || 'web',
    st.spotify ? [
      st.spotify.mode || 'idle',
      Boolean(st.spotify.active),
      Boolean(st.spotify.localRunning),
      Boolean(st.spotify.spotifydActive),
      st.spotify.spotifydDeviceName || '',
      Boolean(st.spotify.soloistInstalled),
      Boolean(st.spotify.soloistConfigured),
      Boolean(st.spotify.soloistActive),
      st.spotify.soloistDeviceName || '',
      st.spotify.audioQuality || '',
      Boolean(st.spotify.flatpakAvailable),
      Boolean(st.spotify.gamepadBridgeActive),
      Boolean(st.spotify.playing),
      st.spotify.track || '',
      st.spotify.artist || '',
      st.spotify.device || '',
      st.spotify.progress || '',
      st.spotify.volume,
      Boolean(st.spotify.shuffle),
      st.spotify.repeat || 'off'
    ] : null
  ]);
}

function pushStateToClients(force = false) {
  const st = getPublicState();
  const sig = buildStateChangeSig(st);
  if (!force && sig === lastPushedStateSig) {
    return;
  }
  lastPushedStateSig = sig;
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('shell:state-update', st);
  }
  if (apiServer) {
    apiServer.broadcastEvent('state', st);
  }
  updateTrayAppearance(st);
}

function bringToFront() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  if (!mainWindow.isVisible()) mainWindow.show();
  syncServicesForEffectiveMode();
  mainWindow.moveTop();
  mainWindow.focus();
  // Brief setAlwaysOnTop pulse helps raise windows on GNOME Wayland
  if (!mainWindow.isFocused()) {
    mainWindow.setAlwaysOnTop(true);
    setTimeout(() => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.setAlwaysOnTop(false);
        mainWindow.focus();
      }
    }, 150);
  }
  pushStateToClients(true);
}

function hideWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.hide();
  syncServicesForEffectiveMode();
  pushStateToClients(true);
}

function switchToService(serviceId) {
  const target = appConfig.services.find((s) => s.id === serviceId && isServiceEnabledForMode(s));
  if (!target) return false;
  activeServiceId = target.id;
  pushStateToClients(true);
  return true;
}

function emitDesktopNotification(notif, policy) {
  if (policy ? !policy.allowed : appConfig.dnd) return;
  if (isDesktopNotificationsSuppressed()) return;
  const focusedOnActive = Boolean(
    mainWindow &&
    !mainWindow.isDestroyed() &&
    mainWindow.isVisible() &&
    mainWindow.isFocused() &&
    activeServiceId === notif.service
  );
  if (appConfig.suppressWhenFocused && focusedOnActive) {
    return;
  }

  let icon = normalTrayIcon;
  if (notif.avatarKey) {
    const entry = avatarCache.get(notif.avatarKey);
    if (entry && entry.buffer) {
      try {
        icon = nativeImage.createFromBuffer(entry.buffer);
      } catch {
        // fallback to app icon
      }
    }
  }

  const svc = appConfig.services.find((s) => s.id === notif.service);
  const svcName = svc ? svc.name : notif.service;
  const title = notif.chatName ? `${notif.chatName} (${svcName})` : svcName;

  try {
    const desktopNotif = new Notification({
      title,
      body: notif.body || 'Nowa wiadomość',
      icon,
      silent: Boolean(policy ? policy.silent : false),
      urgency: 'normal'
    });

    desktopNotif.on('click', () => {
      openNotification({ id: notif.id });
    });

    desktopNotif.show();
  } catch (err) {
    console.warn('[CommHub] Notification failed:', err && err.message ? err.message : err);
  }
}

const NOTIF_CALL_CONTEXT_RE = /(?<![\p{L}\p{N}])(połączenie przychodzące|przychodzące połączenie|incoming\s+(voice\s+|video\s+)?call|dzwoni|is calling|ringing|połączenie głosowe|połączenie wideo|voice call|video call)(?![\p{L}\p{N}])/iu;
const NOTIF_CALL_MISSED_RE = /(?<![\p{L}\p{N}])(nieodebrane|missed|zakończone|ended|odrzucone|declined|canceled|anulowane)(?![\p{L}\p{N}])/iu;

function handleIncomingServiceNotification(payload) {
  if (!payload || !payload.service) return;
  const title = String(payload.title || '').trim();
  const body = String(payload.body || '').trim();
  const chatName = title || 'Nowa wiadomość';

  let avatarInfo = null;
  if (payload.iconDataUrl) {
    avatarInfo = storeAvatarAndBuildUrl(payload.iconDataUrl);
  } else if (payload.iconUrl && urlToAvatarKey.has(payload.iconUrl)) {
    avatarInfo = buildAvatarInfoFromKey(urlToAvatarKey.get(payload.iconUrl));
  }

  // Try matching an existing scraped chat to attach chatId and fallback avatar
  const svcChats = chatsByService.get(payload.service) || [];
  const matchedChat = svcChats.find(
    (c) => c.chatName && c.chatName.toLowerCase() === chatName.toLowerCase()
  );
  if (!avatarInfo && matchedChat && matchedChat.avatarKey) {
    avatarInfo = {
      key: matchedChat.avatarKey,
      avatarUrl: matchedChat.avatarUrl
    };
  }

  const id = crypto
    .createHash('sha1')
    .update(`${payload.service}:${chatName}:${Date.now()}:${Math.random()}`)
    .digest('hex')
    .slice(0, 12);

  const notifObj = {
    id,
    notifId: payload.notifId || '',
    service: payload.service,
    title,
    chatName,
    chatId: payload.chatId || (matchedChat ? matchedChat.chatId : ''),
    body,
    tag: String(payload.tag || ''),
    unread: true,
    timestamp: payload.timestamp || Date.now(),
    iconUrl: payload.iconUrl || (matchedChat ? matchedChat.avatarSrc : null) || null,
    avatarKey: avatarInfo ? avatarInfo.key : null,
    avatarUrl: avatarInfo ? avatarInfo.avatarUrl : null
  };

  if (!notifObj.avatarKey && notifObj.iconUrl) {
    fetchRemoteAvatarForService(payload.service, notifObj.iconUrl);
  }

  // Deduplicate rapid repeated notifications for same sender + body (or synthetic vs native within 6 seconds)
  const duplicateIdx = notifications.findIndex(
    (n) =>
      n.service === notifObj.service &&
      n.chatName.toLowerCase() === notifObj.chatName.toLowerCase() &&
      (n.body === notifObj.body || payload.synthetic) &&
      Math.abs(notifObj.timestamp - n.timestamp) < 6000
  );
  if (duplicateIdx !== -1) {
    return;
  }

  if (!payload.synthetic) {
    unreadTracker.onRealIncomingNotification(payload.service, payload.chatId, chatName);
  }

  notifications.unshift(notifObj);
  if (notifications.length > 50) {
    notifications = notifications.slice(0, 50);
  }

  // Ensure service unread counter reflects at least 1 unread if scraper hasn't caught up yet
  const prevUnread = unreadByService.get(payload.service) || 0;
  if (prevUnread === 0) {
    unreadByService.set(payload.service, 1);
  }

  const policy = evaluateNotificationPolicy(appConfig, notifObj, {
    sessionMode: currentSessionMode
  });
  notifObj.muted = policy.muted;
  notifObj.sound = policy.sound;
  notifObj.silent = policy.silent;

  if (!payload.synthetic || payload.emitDesktop) {
    if (policy.allowed) {
      emitDesktopNotification(notifObj, policy);
    }
  }

  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('shell:new-notification', notifObj);
  }
  if (apiServer) {
    apiServer.broadcastEvent('notification', notifObj);
  }
  pushStateToClients();

  // Notification fallback for incoming calls (e.g. WhatsApp / Messenger before DOM buttons mount)
  if (!payload.synthetic) {
    const combined = `${title} ${body}`;
    if (NOTIF_CALL_CONTEXT_RE.test(combined) && !NOTIF_CALL_MISSED_RE.test(combined)) {
      const cleanedCaller = (title || chatName)
        .replace(/(?<![\p{L}\p{N}])(połączenie przychodzące|przychodzące połączenie(\s+głosowe|\s+wideo)?|incoming\s+(voice\s+|video\s+)?call|is calling(\.{3}|…)?|dzwoni(\.{3}|…)?)(?![\p{L}\p{N}])/giu, '')
        .replace(/[•\-–—|:]+\s*$/g, '')
        .replace(/^\s*[•\-–—|:]+/g, '')
        .trim() || chatName;
      handleServiceCallUpdate(payload.service, {
        active: true,
        source: 'notification',
        notifId: notifObj.notifId || '',
        callerName: cleanedCaller.slice(0, 64),
        callType: /(?<![\p{L}\p{N}])(wideo|video)(?![\p{L}\p{N}])/iu.test(combined) ? 'video' : 'audio',
        avatarKey: notifObj.avatarKey || null,
        avatarUrl: notifObj.avatarUrl || null
      });
    }
  }
}

function handleServiceStateScrape(payload) {
  if (!payload || !payload.service) return;
  const serviceId = payload.service;
  const rawChats = Array.isArray(payload.chats) ? payload.chats : [];
  const tracked = unreadTracker.applyScrape(serviceId, payload.unreadCount, rawChats);
  const nextUnread = tracked.effectiveUnread;

  const prevList = chatsByService.get(serviceId) || [];
  const prevByKey = new Map();
  for (const pc of prevList) {
    prevByKey.set((pc.chatId || pc.chatName || '').toLowerCase(), pc);
  }

  const processedChats = tracked.chats.map((c, idx) => {
    const cid = String(c.chatId || c.chatName || '');
    const cname = String(c.chatName || '').trim();
    const prevChat = prevByKey.get((cid || cname).toLowerCase());

    let avatarInfo = null;
    if (c.avatarDataUrl) {
      avatarInfo = storeAvatarAndBuildUrl(c.avatarDataUrl);
    } else if (c.avatarSrc && urlToAvatarKey.has(c.avatarSrc)) {
      avatarInfo = buildAvatarInfoFromKey(urlToAvatarKey.get(c.avatarSrc));
    } else if (c.avatarSrc) {
      fetchRemoteAvatarForService(serviceId, c.avatarSrc);
    }

    if (!avatarInfo && prevChat && prevChat.avatarKey) {
      avatarInfo = buildAvatarInfoFromKey(prevChat.avatarKey);
    }

    return {
      service: serviceId,
      chatId: cid,
      chatName: cname,
      preview: String(c.preview || '').trim(),
      status: String(c.status || '').trim(),
      unreadCount: Math.max(0, Number.parseInt(c.unreadCount || 0, 10) || 0),
      rawUnreadCount: Math.max(0, Number.parseInt(c.rawUnreadCount || 0, 10) || 0),
      listIndex: Number.isFinite(c.listIndex) ? c.listIndex : idx,
      avatarSrc: c.avatarSrc || (prevChat ? prevChat.avatarSrc : null) || null,
      avatarKey: avatarInfo ? avatarInfo.key : null,
      avatarUrl: avatarInfo ? avatarInfo.avatarUrl : null,
      timestamp: Date.now()
    };
  });

  // Backfill unread notifications if a chat was marked read
  for (const n of notifications) {
    if (n.service !== serviceId || !n.unread) continue;
    const match = processedChats.find(
      (c) =>
        (n.chatId && c.chatId === n.chatId) ||
        (n.chatName && c.chatName.toLowerCase() === n.chatName.toLowerCase())
    );
    if (match && match.unreadCount === 0) {
      n.unread = false;
    } else if (!n.avatarUrl && match && match.avatarUrl) {
      n.avatarUrl = match.avatarUrl;
      n.avatarKey = match.avatarKey;
    }
  }

  unreadByService.set(serviceId, nextUnread);
  chatsByService.set(serviceId, processedChats);
  if (typeof payload.loggedIn === 'boolean') {
    const wasLoggedIn = Boolean(loggedInByService.get(serviceId));
    loggedInByService.set(serviceId, payload.loggedIn);
    if (payload.loggedIn && !wasLoggedIn) {
      const ar = autoRecoverTimersByService.get(serviceId);
      if (ar) {
        clearTimeout(ar);
        autoRecoverTimersByService.delete(serviceId);
      }
      autoRecoverAttemptedByService.delete(serviceId);
      flushAllSessions().catch(() => {});
      const wc = webviewContentsByService.get(serviceId);
      if (wc && !wc.isDestroyed()) {
        // Hydration complete: shorten warmup grace window to 5s so it settles into quiet throttling
        keepWebContentsResponsive(serviceId, wc, 5000);
      }
    }
  }
  if (typeof payload.authRequired === 'boolean') {
    if (payload.authRequired && !payload.loggedIn) {
      const nextStreak = (authStreakByService.get(serviceId) || 0) + 1;
      authStreakByService.set(serviceId, nextStreak);
      authRequiredByService.set(serviceId, true);
      if (payload.authReason) {
        authReasonByService.set(serviceId, String(payload.authReason).slice(0, 120));
      }
    } else {
      authStreakByService.set(serviceId, 0);
      authRequiredByService.set(serviceId, false);
      authReasonByService.delete(serviceId);
    }
  }
  const debugProbe = payload.debug && typeof payload.debug === 'object' ? payload.debug : null;
  lastScrapeByService.set(serviceId, { ts: Date.now(), debug: debugProbe });
  const transitionKey = JSON.stringify([
    Boolean(payload.loggedIn),
    Boolean(payload.authRequired),
    String(payload.authReason || ''),
    processedChats.length > 0,
    debugProbe ? debugProbe.pathname : ''
  ]);
  if (lastDiagStateByService.get(serviceId) !== transitionKey) {
    lastDiagStateByService.set(serviceId, transitionKey);
    diagnostics.logEvent('scrape', serviceId, 'state-transition', {
      loggedIn: Boolean(payload.loggedIn),
      authRequired: Boolean(payload.authRequired),
      authReason: String(payload.authReason || ''),
      chatsCount: processedChats.length,
      unreadCount: nextUnread,
      debug: debugProbe
    });
  }

  if (serviceId === 'discord') {
    const vs = payload.voiceState && typeof payload.voiceState === 'object' ? payload.voiceState : null;
    if (vs) {
      const prevInVoice = Boolean(discordRuntimeState.inVoice);
      discordRuntimeState.inVoice = Boolean(vs.inVoice);
      discordRuntimeState.voiceChannel = String(vs.voiceChannel || '');
      discordRuntimeState.voiceChannelId = String(vs.voiceChannelId || '');
      discordRuntimeState.muted = Boolean(vs.muted);
      discordRuntimeState.deafened = Boolean(vs.deafened);
      discordRuntimeState.camera = Boolean(vs.camera);
      discordRuntimeState.streaming = Boolean(vs.streaming);
      if (vs.currentAccount && vs.currentAccount.name) {
        discordRuntimeState.currentAccount = vs.currentAccount;
      }
      if (vs.currentGuildId) {
        discordRuntimeState.currentGuildId = String(vs.currentGuildId);
      }
      if (vs.currentGuildName) {
        discordRuntimeState.currentGuildName = String(vs.currentGuildName);
      }
      if (discordRuntimeState.inVoice && discordRuntimeState.voiceChannelId && discordRuntimeState.voiceChannel) {
        const gId = discordRuntimeState.currentGuildId || '@me';
        const curLast = appConfig.lastVoiceChannel;
        if (!curLast || curLast.id !== discordRuntimeState.voiceChannelId || curLast.guildId !== gId) {
          const ref = sanitizeVoiceChannelRef({
            id: discordRuntimeState.voiceChannelId,
            guildId: gId,
            guildName: discordRuntimeState.currentGuildName || '',
            name: discordRuntimeState.voiceChannel
          });
          if (ref) {
            appConfig = saveConfig({ ...appConfig, lastVoiceChannel: ref });
          }
        }
      }
      if (!discordRuntimeState.streaming) {
        discordRuntimeState.streamingSource = '';
        if (activeGamescopeCapturer && gamescopeShareStartedAt > 0 && (Date.now() - gamescopeShareStartedAt) > 8000) {
          stopGamescopeShare('discord-stopped-streaming');
        }
      }
      if (!discordRuntimeState.inVoice && activeGamescopeCapturer) {
        stopGamescopeShare('left-voice');
      }
      if (prevInVoice !== discordRuntimeState.inVoice) {
        applyPowerModeToAllServices();
        diagnostics.logEvent('power', 'discord', 'voice-throttle-update', {
          inVoice: discordRuntimeState.inVoice,
          throttled: shouldThrottleService('discord')
        });
      }
    }
    discordCatalog.updateFromScrape(vs, processedChats);
  }

  // Detect newly unread chats or changed unread previews after baseline scrape
  const hadBaseline = baselineScrapedServices.has(serviceId);
  const syntheticQueue = [];
  for (const c of processedChats) {
    const ck = `${serviceId}::${(c.chatId || c.chatName).toLowerCase()}`;
    const prev = prevUnreadByChatKey.get(ck);
    if (hadBaseline && c.unreadCount > 0) {
      const increased = !prev || c.unreadCount > prev.unreadCount;
      const previewChanged = prev && c.preview && c.preview !== prev.preview;
      if (increased || previewChanged) {
        syntheticQueue.push(c);
      }
    }
    if (prevUnreadByChatKey.size >= 400 && !prevUnreadByChatKey.has(ck)) {
      const oldestChatKey = prevUnreadByChatKey.keys().next().value;
      prevUnreadByChatKey.delete(oldestChatKey);
    }
    prevUnreadByChatKey.set(ck, { unreadCount: c.unreadCount, preview: c.preview });
  }
  baselineScrapedServices.add(serviceId);

  pushStateToClients();

  if (Object.prototype.hasOwnProperty.call(payload, 'incomingCall')) {
    handleServiceCallUpdate(serviceId, payload.incomingCall);
  }

  for (const c of syntheticQueue) {
    handleIncomingServiceNotification({
      service: serviceId,
      title: c.chatName,
      body: c.preview || 'Nowa wiadomość',
      chatId: c.chatId,
      iconUrl: c.avatarSrc,
      timestamp: Date.now(),
      synthetic: true,
      emitDesktop: false
    });
  }
}

async function openNotification({ id, slot, slotIndex } = {}) {
  let target = null;
  if (id) {
    target = notifications.find((n) => n.id === id) || null;
  } else if (slot !== undefined || slotIndex !== undefined) {
    const idx = slotIndex !== undefined
      ? Number.parseInt(slotIndex, 10) - 1
      : Number.parseInt(slot, 10);
    const ordered = [
      ...notifications.filter((n) => n.unread),
      ...notifications.filter((n) => !n.unread)
    ];
    if (idx >= 0 && idx < ordered.length) {
      target = ordered[idx];
    }
  } else {
    target = notifications.find((n) => n.unread) || notifications[0] || null;
  }

  if (!target) {
    return { ok: false, error: 'Brak powiadomień do otwarcia' };
  }

  target.unread = false;
  switchToService(target.service);
  bringToFront();

  const wc = webviewContentsByService.get(target.service);
  if (wc && !wc.isDestroyed()) {
    setTimeout(() => {
      if (!wc.isDestroyed()) {
        wc.send('service:command', {
          action: 'open-notification',
          notifId: target.notifId,
          chatId: target.chatId,
          chatName: target.chatName
        });
      }
    }, 200);
  }
  pushStateToClients();
  return { ok: true, opened: target };
}

async function openLatest() {
  const unreadNotif = notifications.find((n) => n.unread);
  if (unreadNotif) {
    return openNotification({ id: unreadNotif.id });
  }
  const unreadChat = getMergedChats().find((c) => c.unreadCount > 0);
  if (unreadChat) {
    return openChat({
      service: unreadChat.service,
      chatId: unreadChat.chatId,
      chatName: unreadChat.chatName
    });
  }
  const firstUnreadService = getEnabledServices().find(
    (s) => (unreadByService.get(s.id) || 0) > 0
  );
  if (firstUnreadService) {
    return openService({ service: firstUnreadService.id, openUnread: true });
  }
  if (notifications.length > 0) {
    return openNotification({ id: notifications[0].id });
  }
  bringToFront();
  return { ok: true, fallback: 'window' };
}

async function openChat({ service, chatId, chatName } = {}) {
  const targetSvcId = service || activeServiceId;
  const svc = appConfig.services.find((s) => s.id === targetSvcId && isServiceEnabledForMode(s));
  if (!svc) {
    return { ok: false, error: `Usługa '${targetSvcId}' nie jest aktywna` };
  }
  if (!chatId && !chatName) {
    return openService({ service: svc.id, openUnread: false });
  }

  switchToService(svc.id);
  bringToFront();

  // Mark matching notifications as read
  for (const n of notifications) {
    if (
      n.service === svc.id &&
      ((chatId && n.chatId === chatId) ||
        (chatName && n.chatName.toLowerCase() === chatName.toLowerCase()))
    ) {
      n.unread = false;
    }
  }

  const wc = webviewContentsByService.get(svc.id);
  if (wc && !wc.isDestroyed()) {
    setTimeout(() => {
      if (!wc.isDestroyed()) {
        wc.send('service:command', {
          action: 'open-chat',
          chatId: chatId || '',
          chatName: chatName || ''
        });
      }
    }, 200);
  }
  pushStateToClients();
  return { ok: true, service: svc.id, chatId: chatId || '', chatName: chatName || '' };
}

function sendServiceCommandAndWait(wc, cmd, timeoutMs = 8000) {
  return new Promise((resolve) => {
    if (!wc || wc.isDestroyed()) {
      resolve({ ok: false, error: 'Usługa nie jest gotowa' });
      return;
    }
    const requestId = `req_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    const timer = setTimeout(() => {
      pendingServiceRequests.delete(requestId);
      resolve({ ok: false, error: 'Przekroczono czas oczekiwania na odpowiedź komunikatora' });
    }, timeoutMs);
    pendingServiceRequests.set(requestId, { resolve, timer });
    try {
      wc.send('service:command', { ...cmd, requestId });
    } catch (err) {
      clearTimeout(timer);
      pendingServiceRequests.delete(requestId);
      resolve({ ok: false, error: err && err.message ? err.message : 'Błąd wysyłania polecenia' });
    }
  });
}

function keepWebContentsResponsive(serviceId, wc, ms = 15000) {
  if (!wc || wc.isDestroyed()) return;
  try {
    wc.setBackgroundThrottling(false);
  } catch {}
  if (mainWindow && !mainWindow.isDestroyed() && mainWindow.webContents) {
    try {
      mainWindow.webContents.setBackgroundThrottling(false);
    } catch {}
  }
  const prevTimer = unthrottleTimers.get(serviceId);
  if (prevTimer) clearTimeout(prevTimer);
  const t = setTimeout(() => {
    unthrottleTimers.delete(serviceId);
    const cur = webviewContentsByService.get(serviceId);
    if (!cur || cur.isDestroyed()) {
      warmupExtendedByService.delete(serviceId);
      return;
    }
    if ((loadingByService.get(serviceId) || (!loggedInByService.get(serviceId) && !authRequiredByService.get(serviceId))) && !warmupExtendedByService.has(serviceId)) {
      warmupExtendedByService.add(serviceId);
      keepWebContentsResponsive(serviceId, cur, 30000);
      return;
    }
    warmupExtendedByService.delete(serviceId);
    try { cur.setBackgroundThrottling(shouldThrottleService(serviceId)); } catch {}
  }, ms);
  if (typeof t.unref === 'function') t.unref();
  unthrottleTimers.set(serviceId, t);
}

function recordRecentMedia(entry, meta) {
  if (!entry || !entry.key || !meta || !meta.service) return;
  const svc = appConfig.services.find((s) => s.id === meta.service);
  const item = {
    key: entry.key,
    path: entry.path,
    mime: entry.mime || 'image/jpeg',
    service: meta.service,
    serviceName: svc ? svc.name : meta.service,
    chatId: String(meta.chatId || ''),
    chatName: String(meta.chatName || ''),
    sender: String(meta.sender || meta.chatName || ''),
    timestamp: Date.now()
  };
  recentMedia = [item, ...recentMedia.filter((m) => m.key !== entry.key)].slice(0, 24);
}

function resizeAndStoreMedia(buf, mime = 'image/jpeg', meta = null) {
  if (!Buffer.isBuffer(buf) || buf.length === 0) return null;
  let outBuf = buf;
  let outMime = mime || 'image/jpeg';
  try {
    const img = nativeImage.createFromBuffer(buf);
    if (img && !img.isEmpty()) {
      const sz = img.getSize();
      if (sz.width > 480 || buf.length > 60 * 1024) {
        const resized = sz.width > 480 ? img.resize({ width: 480, quality: 'good' }) : img;
        const jpg = resized.toJPEG(78);
        if (jpg && jpg.length > 0 && (sz.width > 480 || jpg.length < buf.length)) {
          outBuf = jpg;
          outMime = 'image/jpeg';
        }
      }
    }
  } catch {}
  const key = mediaCache.storeBuffer(outBuf, outMime, 2 * 1024 * 1024);
  if (!key) return null;
  const stored = { key, path: `/api/media/${key}`, mime: outMime };
  if (meta) recordRecentMedia(stored, meta);
  return { key, path: `/api/media/${key}` };
}

async function fetchMediaWithSession(serviceId, url, meta = null) {
  if (!url || !/^https?:\/\//i.test(url)) return null;
  if (urlToMediaKey.has(url)) {
    const existingKey = urlToMediaKey.get(url);
    const cached = mediaCache.get(existingKey);
    if (cached) {
      const stored = { key: existingKey, path: `/api/media/${existingKey}`, mime: cached.mime };
      if (meta) recordRecentMedia(stored, meta);
      return { key: existingKey, path: `/api/media/${existingKey}` };
    }
    urlToMediaKey.delete(url);
  }
  try {
    const ses = session.fromPartition(`persist:${serviceId}`);
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 5000);
    let resp;
    try {
      resp = await ses.fetch(url, { signal: ctrl.signal });
    } finally {
      clearTimeout(timer);
    }
    if (!resp || !resp.ok) return null;
    const ct = (resp.headers && typeof resp.headers.get === 'function' ? resp.headers.get('content-type') : '') || 'image/jpeg';
    if (!/^image\//i.test(ct)) return null;
    const ab = await resp.arrayBuffer();
    const buf = Buffer.from(ab);
    if (buf.length === 0 || buf.length > 6 * 1024 * 1024) return null;
    const stored = resizeAndStoreMedia(buf, ct.split(';')[0].trim(), meta);
    if (stored) {
      if (urlToMediaKey.size > 400) {
        const firstKey = urlToMediaKey.keys().next().value;
        urlToMediaKey.delete(firstKey);
      }
      urlToMediaKey.set(url, stored.key);
    }
    return stored;
  } catch {
    return null;
  }
}

async function resolveMessageImages(serviceId, messages, maxWaitMs = 450, chatMeta = null) {
  if (!Array.isArray(messages) || messages.length === 0) return [];
  let budget = 12;
  const tasks = [];
  const normalized = messages.map((m) => ({
    id: m.id,
    sender: m.sender,
    text: m.text || '',
    time: m.time || '',
    dateLabel: m.dateLabel || '',
    outgoing: Boolean(m.outgoing),
    images: []
  }));
  for (let mi = normalized.length - 1; mi >= 0 && budget > 0; mi -= 1) {
    const rawImgs = Array.isArray(messages[mi].images) ? messages[mi].images : [];
    const meta = {
      service: serviceId,
      chatId: chatMeta && chatMeta.chatId ? chatMeta.chatId : '',
      chatName: chatMeta && chatMeta.chatName ? chatMeta.chatName : '',
      sender: messages[mi].outgoing ? 'Ty' : (messages[mi].sender || '')
    };
    for (let ii = 0; ii < rawImgs.length && budget > 0; ii += 1) {
      const raw = rawImgs[ii];
      if (!raw || typeof raw !== 'object') continue;
      budget -= 1;
      if (typeof raw.src === 'string' && urlToMediaKey.has(raw.src)) {
        const existingKey = urlToMediaKey.get(raw.src);
        const cached = mediaCache.get(existingKey);
        if (cached) {
          recordRecentMedia({ key: existingKey, path: `/api/media/${existingKey}`, mime: cached.mime }, meta);
          normalized[mi].images.push({ key: existingKey, path: `/api/media/${existingKey}` });
          continue;
        }
        urlToMediaKey.delete(raw.src);
      }
      tasks.push((async () => {
        let resolved = null;
        if (typeof raw.dataUrl === 'string' && raw.dataUrl.startsWith('data:image/')) {
          const comma = raw.dataUrl.indexOf(',');
          if (comma > 0) {
            const header = raw.dataUrl.slice(0, comma);
            const b64 = raw.dataUrl.slice(comma + 1);
            const mime = header.includes('png') ? 'image/png' : (header.includes('webp') ? 'image/webp' : 'image/jpeg');
            try {
              const buf = Buffer.from(b64, 'base64');
              resolved = resizeAndStoreMedia(buf, mime, meta);
            } catch {}
          }
        } else if (typeof raw.src === 'string' && /^https?:\/\//i.test(raw.src)) {
          resolved = await fetchMediaWithSession(serviceId, raw.src, meta);
        }
        if (resolved) {
          normalized[mi].images.push(resolved);
        }
      })());
    }
  }
  if (tasks.length > 0) {
    const timeoutPromise = new Promise((resolve) => {
      const t = setTimeout(resolve, maxWaitMs);
      if (typeof t.unref === 'function') t.unref();
    });
    await Promise.race([Promise.allSettled(tasks), timeoutPromise]);
  }
  return normalized;
}

function startServiceWarmup(serviceId, wc, ms = 90000) {
  if (!serviceId || !wc || wc.isDestroyed()) return;
  warmupExtendedByService.delete(serviceId);
  keepWebContentsResponsive(serviceId, wc, ms);
}

const AUTH_COOKIE_NAMES = new Set([
  'c_user', 'xs', 'datr', 'sb', 'fr',
  'wa_ul', 'wa_web_lang_pref',
  '__dcfduid', '__sdcfduid',
  'ESTSAUTH', 'ESTSAUTHPERSISTENT'
]);

async function inspectServiceCookies(serviceId) {
  try {
    const ses = session.fromPartition(`persist:${serviceId}`);
    if (!ses || !ses.cookies || typeof ses.cookies.get !== 'function') {
      return { total: 0, persistent: 0, session: 0, keyNames: [] };
    }
    const cookies = await ses.cookies.get({});
    if (!Array.isArray(cookies)) {
      return { total: 0, persistent: 0, session: 0, keyNames: [] };
    }
    let persistent = 0;
    let sessCount = 0;
    const keySet = new Set();
    for (const c of cookies) {
      if (!c) continue;
      if (c.session) sessCount += 1;
      else persistent += 1;
      if (c.name && AUTH_COOKIE_NAMES.has(c.name)) {
        keySet.add(c.name);
      }
    }
    return {
      total: cookies.length,
      persistent,
      session: sessCount,
      keyNames: Array.from(keySet).sort()
    };
  } catch (err) {
    return { total: 0, persistent: 0, session: 0, keyNames: [], error: (err && err.message) || 'err' };
  }
}

async function getServiceDiagnostics() {
  const services = [];
  for (const svc of appConfig.services) {
    if (!isServiceEnabledForMode(svc)) continue;
    const wc = webviewContentsByService.get(svc.id);
    const alive = Boolean(wc && !wc.isDestroyed());
    let curUrl = '';
    let pageTitle = '';
    if (alive) {
      try { curUrl = diagnostics.sanitizeUrl(wc.getURL() || ''); } catch {}
      try { pageTitle = String(wc.getTitle() || '').slice(0, 80); } catch {}
    }
    const lastScrape = lastScrapeByService.get(svc.id) || null;
    const cookies = await inspectServiceCookies(svc.id);
    services.push({
      id: svc.id,
      name: svc.name,
      ready: alive,
      loading: Boolean(loadingByService.get(svc.id)),
      loggedIn: Boolean(loggedInByService.get(svc.id)),
      authRequired: !loadingByService.get(svc.id) && Boolean(authRequiredByService.get(svc.id)) && (authStreakByService.get(svc.id) || 0) >= 2,
      authReason: authReasonByService.get(svc.id) || '',
      authStreak: authStreakByService.get(svc.id) || 0,
      loadError: loadErrorByService.get(svc.id) || '',
      chatsCount: (chatsByService.get(svc.id) || []).length,
      unreadCount: unreadByService.get(svc.id) || 0,
      currentUrl: curUrl,
      pageTitle,
      lastScrapeAgeSec: lastScrape ? Math.round((Date.now() - lastScrape.ts) / 1000) : null,
      lastDomProbe: lastScrape ? lastScrape.debug : null,
      cookies
    });
  }
  const { BRIDGE_LOG_PATH, readBridgeLogTail } = require('./spotify-gamepad-bridge');
  return {
    ok: true,
    version: APP_VERSION,
    boot: bootInfo,
    logPath: diagnostics.DIAG_LOG_PATH,
    services,
    spotifyGamepad: {
      mode: latestSpotifyState.mode || 'idle',
      localLauncher: latestSpotifyState.localLauncher || '',
      gamepadBridgeActive: Boolean(latestSpotifyState.gamepadBridgeActive),
      soloistActive: Boolean(latestSpotifyState.soloistActive),
      logPath: BRIDGE_LOG_PATH,
      logTail: readBridgeLogTail(18)
    },
    events: diagnostics.getEvents(80)
  };
}

function attachWebviewResilience(serviceId, wc) {
  if (!serviceId || !wc || wc.isDestroyed()) return;
  if (attachedResilienceWcIds.has(wc.id)) return;
  attachedResilienceWcIds.add(wc.id);

  wc.once('destroyed', () => {
    attachedResilienceWcIds.delete(wc.id);
    if (serviceId === 'discord' && activeGamescopeCapturer) {
      stopGamescopeShare('discord-wc-destroyed');
    }
    loadingByService.delete(serviceId);
    loadErrorByService.delete(serviceId);
    authRequiredByService.delete(serviceId);
    authReasonByService.delete(serviceId);
    authStreakByService.delete(serviceId);
    warmupExtendedByService.delete(serviceId);
    diagnostics.logEvent('webview', serviceId, 'destroyed', {});
    const rt = retryTimerByService.get(serviceId);
    if (rt) {
      clearTimeout(rt);
      retryTimerByService.delete(serviceId);
    }
    const ar = autoRecoverTimersByService.get(serviceId);
    if (ar) {
      clearTimeout(ar);
      autoRecoverTimersByService.delete(serviceId);
    }
    autoRecoverAttemptedByService.delete(serviceId);
  });

  wc.on('did-start-loading', () => {
    loadingByService.set(serviceId, true);
    loadErrorByService.delete(serviceId);
    diagnostics.logEvent('webview', serviceId, 'did-start-loading', {});
    pushStateToClients();
  });

  wc.on('did-navigate', (_e, navUrl) => {
    diagnostics.logEvent('webview', serviceId, 'did-navigate', { url: diagnostics.sanitizeUrl(navUrl) });
  });

  wc.on('console-message', (_e, level, message) => {
    if (level < 2) return;
    const cnt = consoleErrCountByService.get(serviceId) || 0;
    if (cnt >= 10) return;
    consoleErrCountByService.set(serviceId, cnt + 1);
    diagnostics.logEvent('console', serviceId, level >= 3 ? 'error' : 'warn', {
      msg: String(message || '').slice(0, 260)
    });
  });

  wc.on('did-stop-loading', () => {
    loadingByService.set(serviceId, false);
    pushStateToClients();
  });

  wc.on('did-finish-load', () => {
    loadingByService.set(serviceId, false);
    loadErrorByService.delete(serviceId);
    retryCountByService.set(serviceId, 0);
    const rt = retryTimerByService.get(serviceId);
    if (rt) {
      clearTimeout(rt);
      retryTimerByService.delete(serviceId);
    }
    let finishUrl = '';
    let finishTitle = '';
    try { finishUrl = diagnostics.sanitizeUrl(wc.getURL() || ''); } catch {}
    try { finishTitle = String(wc.getTitle() || '').slice(0, 80); } catch {}
    inspectServiceCookies(serviceId).then((cookies) => {
      diagnostics.logEvent('webview', serviceId, 'did-finish-load', {
        url: finishUrl,
        title: finishTitle,
        cookies
      });
    }).catch(() => {});
    for (const delayMs of [1500, 4500]) {
      const scrapeKick = setTimeout(() => {
        if (!wc.isDestroyed()) {
          try { wc.send('service:command', { action: 'scrape-now' }); } catch {}
        }
      }, delayMs);
      if (typeof scrapeKick.unref === 'function') scrapeKick.unref();
    }
    for (const nudgeMs of [2000, 6000]) {
      const nudgeTimer = setTimeout(() => {
        if (
          !wc.isDestroyed() &&
          !loggedInByService.get(serviceId) &&
          mainWindow &&
          !mainWindow.isDestroyed() &&
          !mainWindow.isVisible()
        ) {
          try {
            wc.capturePage({ x: 0, y: 0, width: 16, height: 16 }).catch(() => {});
          } catch {}
        }
      }, nudgeMs);
      if (typeof nudgeTimer.unref === 'function') nudgeTimer.unref();
    }
    if (!autoRecoverAttemptedByService.has(serviceId)) {
      const prevAr = autoRecoverTimersByService.get(serviceId);
      if (prevAr) clearTimeout(prevAr);
      const arTimer = setTimeout(() => {
        autoRecoverTimersByService.delete(serviceId);
        if (
          wc.isDestroyed() ||
          loggedInByService.get(serviceId) ||
          authRequiredByService.get(serviceId) ||
          loadingByService.get(serviceId) ||
          (chatsByService.get(serviceId) || []).length > 0 ||
          autoRecoverAttemptedByService.has(serviceId)
        ) {
          return;
        }
        inspectServiceCookies(serviceId).then((cookies) => {
          if (
            wc.isDestroyed() ||
            loggedInByService.get(serviceId) ||
            authRequiredByService.get(serviceId) ||
            (chatsByService.get(serviceId) || []).length > 0 ||
            !cookies ||
            !Array.isArray(cookies.keyNames) ||
            cookies.keyNames.length === 0
          ) {
            return;
          }
          autoRecoverAttemptedByService.add(serviceId);
          let curUrl = '';
          try { curUrl = diagnostics.sanitizeUrl(wc.getURL() || ''); } catch {}
          diagnostics.logEvent('webview', serviceId, 'auto-recover-reload', { url: curUrl, cookies });
          startServiceWarmup(serviceId, wc, 90000);
          try { wc.reload(); } catch {}
        }).catch(() => {});
      }, 25000);
      if (typeof arTimer.unref === 'function') arTimer.unref();
      autoRecoverTimersByService.set(serviceId, arTimer);
    }
    pushStateToClients();
  });

  wc.on('did-fail-load', (_e, errorCode, errorDesc, validatedURL, isMainFrame) => {
    if (!isMainFrame || errorCode === -3) return; // Ignore ERR_ABORTED (normal SPA redirect)
    loadingByService.set(serviceId, false);
    loadErrorByService.set(serviceId, `${errorDesc || 'Błąd ładowania'} (${errorCode})`);
    diagnostics.logEvent('webview', serviceId, 'did-fail-load', {
      errorCode,
      errorDesc: String(errorDesc || ''),
      url: diagnostics.sanitizeUrl(validatedURL)
    });
    pushStateToClients();
    const count = (retryCountByService.get(serviceId) || 0) + 1;
    if (count > 6) {
      console.warn(`[CommHub] ${serviceId} failed to load after ${count - 1} retries (${errorCode}: ${errorDesc})`);
      return;
    }
    retryCountByService.set(serviceId, count);
    const delays = [3000, 6000, 12000, 20000, 30000, 30000];
    const delay = delays[Math.min(count - 1, delays.length - 1)];
    console.warn(`[CommHub] ${serviceId} did-fail-load (${errorCode}: ${errorDesc}) url=${validatedURL}; retrying in ${delay}ms (#${count})`);
    const prev = retryTimerByService.get(serviceId);
    if (prev) clearTimeout(prev);
    const timer = setTimeout(() => {
      retryTimerByService.delete(serviceId);
      if (wc && !wc.isDestroyed()) {
        startServiceWarmup(serviceId, wc, 90000);
        try { wc.reload(); } catch {}
      }
    }, delay);
    if (typeof timer.unref === 'function') timer.unref();
    retryTimerByService.set(serviceId, timer);
  });

  wc.on('render-process-gone', (_e, details) => {
    const reason = (details && details.reason) || 'unknown';
    if (reason === 'clean-exit') return;
    loadingByService.set(serviceId, false);
    loadErrorByService.set(serviceId, `Proces wygasł (${reason})`);
    diagnostics.logEvent('webview', serviceId, 'render-process-gone', { reason });
    pushStateToClients();
    const count = (retryCountByService.get(serviceId) || 0) + 1;
    if (count > 4) {
      console.error(`[CommHub] ${serviceId} render-process-gone (${reason}) — max retries reached`);
      return;
    }
    retryCountByService.set(serviceId, count);
    console.warn(`[CommHub] ${serviceId} render-process-gone (${reason}); reloading in 4s (#${count})`);
    const prev = retryTimerByService.get(serviceId);
    if (prev) clearTimeout(prev);
    const timer = setTimeout(() => {
      retryTimerByService.delete(serviceId);
      if (wc && !wc.isDestroyed()) {
        startServiceWarmup(serviceId, wc, 90000);
        try { wc.reload(); } catch {}
      }
    }, 4000);
    if (typeof timer.unref === 'function') timer.unref();
    retryTimerByService.set(serviceId, timer);
  });
}

async function wakeService({ serviceId, reload = false } = {}) {
  const sid = String(serviceId || '').trim();
  const svc = appConfig.services.find((s) => s.id === sid && isServiceEnabledForMode(s));
  if (!svc) {
    return { ok: false, error: `Usługa '${sid}' nie jest aktywna` };
  }
  const wc = webviewContentsByService.get(svc.id);
  if (!wc || wc.isDestroyed()) {
    switchToService(svc.id);
    return { ok: true, serviceId: svc.id, reloaded: false, starting: true };
  }
  // Silent tab switch (NEVER call bringToFront so games keep focus)
  switchToService(svc.id);
  keepWebContentsResponsive(svc.id, wc, 45000);

  let curUrl = '';
  try { curUrl = wc.getURL() || ''; } catch {}
  const needsReload =
    Boolean(reload) ||
    !curUrl ||
    curUrl === 'about:blank' ||
    curUrl.startsWith('chrome-error://') ||
    loadErrorByService.has(svc.id);
  loadErrorByService.delete(svc.id);
  if (needsReload) {
    retryCountByService.set(svc.id, 0);
    loadingByService.set(svc.id, true);
    try { wc.reload(); } catch {}
    pushStateToClients();
  } else {
    try { wc.send('service:command', { action: 'scrape-now' }); } catch {}
  }
  return { ok: true, serviceId: svc.id, reloaded: needsReload };
}

async function toggleServiceAction({ serviceId, enabled, mode } = {}) {
  const sid = String(serviceId || '').trim();
  if (!sid) return { ok: false, error: 'Brak serviceId' };
  const exists = appConfig.services.some((s) => s.id === sid);
  if (!exists) return { ok: false, error: `Nieznana usługa '${sid}'` };
  const targetMode = (mode === 'desktop' || mode === 'gaming' || mode === 'both') ? mode : getEffectiveServiceMode();
  appConfig = saveConfig(toggleService(appConfig, sid, Boolean(enabled), targetMode));
  configureSessionPermissions(`persist:${sid}`);
  const updated = appConfig.services.find((s) => s.id === sid);
  if (!isServiceEnabledForMode(updated)) {
    cleanupDisabledServiceRuntime(sid);
  }
  pushStateToClients(true);
  return { ok: true, serviceId: sid, mode: targetMode, enabled: Boolean(enabled), state: getPublicState() };
}

async function getChatMessages({ service, chatId, chatName, limit = 25 } = {}) {
  const targetSvcId = String(service || activeServiceId || '').trim();
  const svc = appConfig.services.find((s) => s.id === targetSvcId && isServiceEnabledForMode(s));
  if (!svc) {
    return { ok: false, error: `Usługa '${targetSvcId}' nie jest aktywna`, messages: [] };
  }
  const wc = webviewContentsByService.get(svc.id);
  if (!wc || wc.isDestroyed()) {
    return { ok: false, error: `Usługa '${svc.name}' nie jest uruchomiona`, messages: [] };
  }

  const safeLimit = Math.max(5, Math.min(50, Number.parseInt(limit || '25', 10) || 25));
  const cleanChatId = String(chatId || '').trim();
  const cleanChatName = String(chatName || '').trim();

  // Switch tab silently inside hidden shell (NEVER call bringToFront so games keep focus)
  switchToService(svc.id);
  keepWebContentsResponsive(svc.id, wc, 15000);

  const res = await sendServiceCommandAndWait(
    wc,
    {
      action: 'get-chat-messages',
      chatId: cleanChatId,
      chatName: cleanChatName,
      limit: safeLimit
    },
    8000
  );

  if (cleanChatId || cleanChatName) {
    for (const n of notifications) {
      if (
        n.service === svc.id &&
        ((cleanChatId && n.chatId === cleanChatId) ||
          (cleanChatName && n.chatName.toLowerCase() === cleanChatName.toLowerCase()))
      ) {
        n.unread = false;
      }
    }
    pushStateToClients();
  }

  const rawMessages = Array.isArray(res && res.messages) ? res.messages : [];
  const messages = await resolveMessageImages(svc.id, rawMessages, 450, {
    chatId: chatId || '',
    chatName: (res && res.activeChat) || chatName || ''
  });

  return {
    ok: res && res.ok !== false,
    service: svc.id,
    serviceName: svc.name,
    chatId: cleanChatId,
    chatName: cleanChatName || (res && res.activeChat) || '',
    activeChat: (res && res.activeChat) || '',
    isGroup: Boolean(res && res.isGroup),
    messages,
    error: (res && res.error) || ''
  };
}

async function sendChatMessage({ service, chatId, chatName, text } = {}) {
  const targetSvcId = String(service || activeServiceId || '').trim();
  const msg = String(text || '').trim();
  if (!msg) {
    return { ok: false, error: 'Treść wiadomości nie może być pusta' };
  }
  const svc = appConfig.services.find((s) => s.id === targetSvcId && isServiceEnabledForMode(s));
  if (!svc) {
    return { ok: false, error: `Usługa '${targetSvcId}' nie jest aktywna` };
  }
  const wc = webviewContentsByService.get(svc.id);
  if (!wc || wc.isDestroyed()) {
    return { ok: false, error: `Usługa '${svc.name}' nie jest uruchomiona` };
  }

  const cleanChatId = String(chatId || '').trim();
  const cleanChatName = String(chatName || '').trim();

  // Silent tab switch (do NOT call bringToFront)
  switchToService(svc.id);
  keepWebContentsResponsive(svc.id, wc, 15000);

  const res = await sendServiceCommandAndWait(
    wc,
    {
      action: 'send-chat-message',
      chatId: cleanChatId,
      chatName: cleanChatName,
      text: msg
    },
    10000
  );

  const rawMessages = Array.isArray(res && res.messages) ? res.messages : [];
  const messages = await resolveMessageImages(svc.id, rawMessages, 450, {
    chatId: chatId || '',
    chatName: (res && res.activeChat) || chatName || ''
  });

  return {
    ok: Boolean(res && res.ok !== false && res.sent !== false),
    sent: Boolean(res && res.sent),
    service: svc.id,
    serviceName: svc.name,
    chatId: cleanChatId,
    chatName: cleanChatName || (res && res.activeChat) || '',
    activeChat: (res && res.activeChat) || '',
    isGroup: Boolean(res && res.isGroup),
    messages,
    error: (res && res.error) || ''
  };
}

const ALLOWED_IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif']);

async function sendChatImage({ service, chatId, chatName, filePath, imageBase64, caption = '' } = {}) {
  const targetSvcId = String(service || activeServiceId || '').trim();
  const svc = appConfig.services.find((s) => s.id === targetSvcId && isServiceEnabledForMode(s));
  if (!svc) {
    return { ok: false, sent: false, error: `Usługa '${targetSvcId}' nie jest aktywna` };
  }
  const wc = webviewContentsByService.get(svc.id);
  if (!wc || wc.isDestroyed()) {
    return { ok: false, sent: false, error: `Usługa '${svc.name}' nie jest uruchomiona` };
  }

  let img = null;
  if (typeof imageBase64 === 'string' && imageBase64.trim()) {
    const cleanB64 = imageBase64.trim().replace(/^data:image\/[a-zA-Z0-9.+-]+;base64,/i, '');
    let buf;
    try {
      buf = Buffer.from(cleanB64, 'base64');
    } catch {
      return { ok: false, sent: false, error: 'Nieprawidłowe dane base64 obrazu' };
    }
    if (!buf || buf.length === 0 || buf.length > 12 * 1024 * 1024) {
      return { ok: false, sent: false, error: 'Obraz jest pusty lub przekracza 12 MB' };
    }
    img = nativeImage.createFromBuffer(buf);
  } else if (typeof filePath === 'string' && filePath.trim()) {
    const resolved = path.resolve(filePath.trim());
    const ext = path.extname(resolved).toLowerCase();
    if (!ALLOWED_IMAGE_EXTS.has(ext)) {
      return { ok: false, sent: false, error: 'Nieobsługiwany format pliku obrazu' };
    }
    let stat;
    try {
      stat = fs.statSync(resolved);
    } catch {
      return { ok: false, sent: false, error: 'Nie znaleziono pliku zrzutu ekranu' };
    }
    if (!stat.isFile() || stat.size === 0 || stat.size > 15 * 1024 * 1024) {
      return { ok: false, sent: false, error: 'Plik obrazu jest pusty lub przekracza 15 MB' };
    }
    img = nativeImage.createFromPath(resolved);
  } else {
    return { ok: false, sent: false, error: 'Brak obrazu (filePath lub imageBase64)' };
  }

  if (!img || img.isEmpty()) {
    return { ok: false, sent: false, error: 'Nie udało się odczytać obrazu' };
  }
  const sz = img.getSize();
  if (sz && sz.width > 1920) {
    img = img.resize({ width: 1920, quality: 'good' });
  }
  let sendB64 = '';
  try {
    const sendBuf = img.toJPEG(88);
    if (sendBuf && sendBuf.length > 0) sendB64 = sendBuf.toString('base64');
  } catch {}

  const cleanChatId = String(chatId || '').trim();
  const cleanChatName = String(chatName || '').trim();
  const cleanCaption = String(caption || '').trim();

  // Silent tab switch (do NOT call bringToFront so games keep focus)
  switchToService(svc.id);
  keepWebContentsResponsive(svc.id, wc, 20000);

  let prevClipText = '';
  try {
    prevClipText = clipboard.readText() || '';
  } catch {}

  let res = null;
  try {
    clipboard.writeImage(img);
    res = await sendServiceCommandAndWait(
      wc,
      {
        action: 'send-chat-image',
        chatId: cleanChatId,
        chatName: cleanChatName,
        caption: cleanCaption,
        imageBase64: sendB64,
        mimeType: 'image/jpeg',
        fileName: 'steam-screenshot.jpg'
      },
      18000
    );
  } finally {
    if (prevClipText) {
      const restore = setTimeout(() => {
        try { clipboard.writeText(prevClipText); } catch {}
      }, 200);
      if (typeof restore.unref === 'function') restore.unref();
    }
  }

  const rawMessages = Array.isArray(res && res.messages) ? res.messages : [];
  const messages = await resolveMessageImages(svc.id, rawMessages, 450, {
    chatId: chatId || '',
    chatName: (res && res.activeChat) || chatName || ''
  });

  return {
    ok: Boolean(res && res.ok !== false && res.sent !== false),
    sent: Boolean(res && res.sent),
    service: svc.id,
    serviceName: svc.name,
    chatId: cleanChatId,
    chatName: cleanChatName || (res && res.activeChat) || '',
    activeChat: (res && res.activeChat) || '',
    isGroup: Boolean(res && res.isGroup),
    messages,
    error: (res && res.error) || ''
  };
}

async function openService({ service, openUnread = false } = {}) {
  const svc = appConfig.services.find((s) => s.id === service && isServiceEnabledForMode(s));
  if (!svc) {
    return { ok: false, error: `Nie znaleziono aktywnej usługi '${service}'` };
  }
  switchToService(svc.id);
  bringToFront();

  if (openUnread) {
    const wc = webviewContentsByService.get(svc.id);
    if (wc && !wc.isDestroyed()) {
      setTimeout(() => {
        if (!wc.isDestroyed()) {
          wc.send('service:command', { action: 'open-first-unread' });
        }
      }, 200);
    }
  }
  return { ok: true, service: svc.id };
}

async function teamsAction({ action } = {}) {
  const act = String(action || '').trim().toLowerCase();
  if (!['mute', 'camera', 'hand', 'leave'].includes(act)) {
    return { ok: false, error: `Nieznana akcja Teams: '${act}'` };
  }
  const wc = webviewContentsByService.get('teams');
  if (!wc || wc.isDestroyed()) {
    return { ok: false, error: 'MS Teams nie jest uruchomiony' };
  }
  wc.send('service:command', { action: 'teams-action', teamsAction: act });
  return { ok: true, action: act };
}

let shareSourcesInFlight = false;

function stopGamescopeShare(reason = '') {
  const had = Boolean(activeGamescopeCapturer);
  if (activeGamescopeCapturer) {
    const cap = activeGamescopeCapturer;
    activeGamescopeCapturer = null;
    try { cap.stop(); } catch {}
  }
  gamescopeShareStartedAt = 0;
  lastGamescopeFrameSentAt = 0;
  lastGamescopeFrameBuf = null;
  const wc = webviewContentsByService.get('discord');
  if (wc && !wc.isDestroyed()) {
    try { wc.send('service:command', { action: 'stop-gamescope-share' }); } catch {}
  }
  if (discordRuntimeState.streamingSource === 'Ekran gry (Gamescope)' || discordRuntimeState.streamingSource === 'Ekran gry (Gamescope PipeWire)') {
    discordRuntimeState.streamingSource = '';
    pushStateToClients();
  }
  if (had) {
    diagnostics.logEvent('share', 'discord', 'gamescope-stop', { reason: String(reason || 'manual') });
  }
}

async function startGamescopeShare(wc) {
  stopGamescopeShare('restart');
  const allowAny = Boolean(IS_LOW_POWER || currentSessionMode === 'gaming');
  const capturer = createGamescopeCapturer({
    width: 1280,
    height: 720,
    fps: 20,
    quality: 72,
    allowAnyNonWebcam: allowAny,
    onFrame: (buf) => {
      if (!buf || !buf.length) return;
      lastGamescopeFrameBuf = buf;
      const now = Date.now();
      if (now - lastGamescopeFrameSentAt < 45) return;
      lastGamescopeFrameSentAt = now;
      const targetWc = webviewContentsByService.get('discord');
      if (targetWc && !targetWc.isDestroyed()) {
        try {
          targetWc.send('service:gamescope-frame', buf);
        } catch {}
      }
    },
    onExit: (info) => {
      if (activeGamescopeCapturer === capturer) {
        diagnostics.logEvent('share', 'discord', 'gamescope-exit', info || {});
        activeGamescopeCapturer = null;
        gamescopeShareStartedAt = 0;
        lastGamescopeFrameBuf = null;
      }
    },
    onError: (msg) => {
      diagnostics.logEvent('share', 'discord', 'gamescope-error', { error: String(msg || '').slice(0, 200) });
    }
  });

  if (!capturer || !capturer.ok) {
    return { ok: false, error: (capturer && capturer.error) || 'Brak gst-launch-1.0 / Gamescope PipeWire' };
  }

  activeGamescopeCapturer = capturer;
  gamescopeShareStartedAt = Date.now();
  const startRes = await capturer.start();
  if (!startRes || !startRes.ok) {
    if (activeGamescopeCapturer === capturer) {
      stopGamescopeShare('start-failed');
    } else {
      try { capturer.stop(); } catch {}
    }
    return { ok: false, error: (startRes && startRes.error) || 'Nie udało się uruchomić strumienia Gamescope PipeWire' };
  }

  diagnostics.logEvent('share', 'discord', 'gamescope-start', {
    nodeName: startRes.nodeName || '',
    strategy: startRes.strategy || ''
  });

  if (!wc || wc.isDestroyed()) {
    stopGamescopeShare('wc-gone');
    return { ok: false, error: 'Discord nie jest gotowy' };
  }

  keepWebContentsResponsive('discord', wc, 20000);
  try {
    wc.send('service:command', {
      action: 'arm-gamescope-share',
      width: 1280,
      height: 720,
      fps: 20,
      ttlMs: 15000
    });
    if (lastGamescopeFrameBuf) {
      wc.send('service:gamescope-frame', lastGamescopeFrameBuf);
    }
  } catch {}

  discordRuntimeState.streamingSource = 'Ekran gry (Gamescope)';
  switchToService('discord');
  pushStateToClients();
  setTimeout(() => {
    if (!wc.isDestroyed()) {
      wc.send('service:command', { action: 'discord-action', discordAction: 'start_share' });
    }
  }, 150);

  return {
    ok: true,
    action: 'share_screen',
    sourceId: 'gamescope:pipewire',
    sourceName: 'Ekran gry (Gamescope)',
    mode: 'gamescope-pipewire'
  };
}

function isGamescopePipeWireAvailable() {
  if (!hasCommand('gst-launch-1.0')) return false;
  if (IS_LOW_POWER || currentSessionMode === 'gaming') return true;
  return Boolean(detectGamescopePipeWireNode({ allowAnyNonWebcam: false }));
}

async function detectShareSources(includeThumbnails = false) {
  if (shareSourcesInFlight) {
    return { ok: false, detectedGame: null, windows: [], screens: [] };
  }
  shareSourcesInFlight = true;
  const types = ['window', 'screen'];
  const thumbSize = includeThumbnails ? { width: 320, height: 180 } : { width: 64, height: 36 };
  let sources = [];
  try {
    sources = await desktopCapturer.getSources({
      types,
      thumbnailSize: thumbSize,
      fetchWindowIcons: false
    });
  } catch (err) {
    console.warn('[CommHub] detectShareSources error:', err && err.message ? err.message : err);
    return { ok: false, detectedGame: null, windows: [], screens: [] };
  } finally {
    shareSourcesInFlight = false;
  }

  const { detectedGame, rankedWindows } = pickBestGameSource(sources);
  const windows = rankedWindows
    .filter((w) => w.matchedReason !== 'excluded')
    .concat(rankedWindows.filter((w) => w.matchedReason === 'excluded'))
    .map((w) => ({
      id: w.id,
      name: w.name,
      score: w.score,
      isBlack: isNativeImageMostlyBlack(w.thumbnail),
      thumbnail: includeThumbnails && w.thumbnail && !w.thumbnail.isEmpty() ? w.thumbnail.toDataURL() : null
    }));

  const screens = sources
    .filter((s) => s.id && s.id.startsWith('screen:'))
    .map((s) => ({
      id: s.id,
      name: s.name,
      isBlack: isNativeImageMostlyBlack(s.thumbnail),
      thumbnail: includeThumbnails && s.thumbnail && !s.thumbnail.isEmpty() ? s.thumbnail.toDataURL() : null
    }));

  if (isGamescopePipeWireAvailable()) {
    screens.unshift({
      id: 'gamescope:pipewire',
      name: 'Ekran gry (Gamescope PipeWire)',
      isGamescope: true,
      isBlack: false,
      thumbnail: null
    });
  }

  const detectedOut = detectedGame
    ? { ...detectedGame, isBlack: isNativeImageMostlyBlack(detectedGame.thumbnail) }
    : null;

  return { ok: true, detectedGame: detectedOut, windows, screens };
}

async function listShareSources(opts = {}) {
  return detectShareSources(!(opts && opts.lite));
}

async function refreshDetectedGame() {
  if (IS_LOW_POWER) return;
  if (!appConfig.services.some((s) => s.id === 'discord' && isServiceEnabledForMode(s))) {
    if (discordRuntimeState.detectedGame !== null) {
      discordRuntimeState.detectedGame = null;
      pushStateToClients();
    }
    return;
  }
  let nextGame = null;
  try {
    const info = detectActiveGameInfo();
    if (info && info.name) {
      nextGame = info.name;
    }
  } catch {}

  if (discordRuntimeState.detectedGame !== nextGame) {
    discordRuntimeState.detectedGame = nextGame;
    pushStateToClients();
  }
}

async function getDiscordCatalog() {
  return {
    ok: true,
    ...discordCatalog.getSnapshot(discordRuntimeState)
  };
}

async function discordAction(payload = {}) {
  const act = String(payload.action || '').trim().toLowerCase();
  const sourceId = payload.sourceId;
  const allowed = [
    'mute', 'deafen', 'camera', 'leave',
    'share_game', 'share_screen', 'share_window', 'share_source', 'stop_share',
    'join_voice', 'join_last_voice', 'call_contact', 'open_server', 'scan_server', 'switch_account'
  ];
  if (!allowed.includes(act)) {
    return { ok: false, error: `Nieznana akcja Discord: '${act}'` };
  }

  const wc = webviewContentsByService.get('discord');
  if (!wc || wc.isDestroyed()) {
    return { ok: false, error: 'Discord nie jest uruchomiony w CommHub' };
  }
  keepWebContentsResponsive('discord', wc, 15000);

  if (act === 'join_last_voice') {
    const target = appConfig.lastVoiceChannel || (appConfig.favoriteVoiceChannels && appConfig.favoriteVoiceChannels[0]) || null;
    if (!target) {
      return { ok: false, error: 'Brak zapisanego ostatniego ani ulubionego kanału głosowego' };
    }
    return discordAction({
      action: 'join_voice',
      guildId: target.guildId,
      channelId: target.id,
      channelName: target.name,
      guildName: target.guildName,
      toggle: true
    });
  }

  if (act === 'join_voice') {
    const guildId = String(payload.guildId || '').trim();
    const channelId = String(payload.channelId || '').trim();
    const channelName = String(payload.channelName || '').trim();
    const guildName = String(payload.guildName || '').trim();
    const ref = sanitizeVoiceChannelRef({ id: channelId, guildId, guildName, name: channelName });
    if (ref) {
      appConfig = saveConfig({ ...appConfig, lastVoiceChannel: ref });
    }
    switchToService('discord');
    if (
      payload.toggle !== false &&
      discordRuntimeState.inVoice &&
      channelId &&
      discordRuntimeState.voiceChannelId === channelId
    ) {
      wc.send('service:command', { action: 'discord-action', discordAction: 'leave', params: {} });
      return { ok: true, action: 'leave', channelId };
    }
    wc.send('service:command', {
      action: 'discord-action',
      discordAction: 'join_voice',
      params: { guildId, channelId, channelName }
    });
    return { ok: true, action: 'join_voice', guildId, channelId, channelName };
  }

  if (act === 'call_contact') {
    const chatId = String(payload.chatId || '').trim();
    const chatName = String(payload.chatName || '').trim();
    switchToService('discord');
    if (!payload.headless && !IS_LOW_POWER && currentSessionMode !== 'gaming') {
      bringToFront();
    }
    setTimeout(() => {
      if (!wc.isDestroyed()) {
        wc.send('service:command', {
          action: 'discord-action',
          discordAction: 'call_contact',
          params: { chatId, chatName }
        });
      }
    }, 150);
    return { ok: true, action: 'call_contact', chatId, chatName };
  }

  if (act === 'open_server' || act === 'scan_server') {
    const guildId = String(payload.guildId || '').trim();
    const guildName = String(payload.guildName || '').trim();
    switchToService('discord');
    if (act === 'open_server') {
      bringToFront();
    }
    wc.send('service:command', {
      action: 'discord-action',
      discordAction: act,
      params: { guildId, guildName }
    });
    return { ok: true, action: act, guildId, guildName };
  }

  if (act === 'switch_account') {
    const accountName = String(payload.accountName || '').trim();
    if (!accountName) {
      switchToService('discord');
      bringToFront();
    }
    setTimeout(() => {
      if (!wc.isDestroyed()) {
        wc.send('service:command', {
          action: 'discord-action',
          discordAction: 'switch_account',
          params: { accountName }
        });
      }
    }, accountName ? 50 : 180);
    return { ok: true, action: 'switch_account', accountName };
  }

  if (act === 'stop_share' || act === 'leave') {
    stopGamescopeShare(`user-${act}`);
  }

  if (act === 'share_game') {
    if (discordRuntimeState.streaming) {
      stopGamescopeShare('user-stop-share');
      wc.send('service:command', { action: 'discord-action', discordAction: 'stop_share' });
      return { ok: true, action: 'stop_share' };
    }
    const res = await detectShareSources(false);
    const hasGamescopeOption = Array.isArray(res.screens) && res.screens.some((s) => s.isGamescope);
    const firstNonBlackScreen = Array.isArray(res.screens) && res.screens.find((s) => !s.isGamescope && !s.isBlack);
    if ((IS_LOW_POWER && currentSessionMode === 'gaming') || (hasGamescopeOption && !firstNonBlackScreen && (!res.detectedGame || res.detectedGame.isBlack))) {
      const gsRes = await startGamescopeShare(wc);
      if (gsRes && gsRes.ok) return gsRes;
    }
    if (res.detectedGame && !res.detectedGame.isBlack) {
      discordRuntimeState.detectedGame = res.detectedGame.name;
      pendingShareMode = {
        mode: 'auto-source',
        sourceId: res.detectedGame.id,
        sourceName: res.detectedGame.name,
        expiresAt: Date.now() + 15000
      };
      if (activeServiceId !== 'discord') {
        switchToService('discord');
      }
      setTimeout(() => {
        if (!wc.isDestroyed()) {
          wc.send('service:command', { action: 'discord-action', discordAction: 'start_share' });
        }
      }, 150);
      return { ok: true, action: 'share_game', game: res.detectedGame.name, sourceName: res.detectedGame.name };
    }
    if (res.detectedGame) {
      discordRuntimeState.detectedGame = res.detectedGame.name;
      pendingShareMode = {
        mode: 'auto-source',
        sourceId: res.detectedGame.id,
        sourceName: res.detectedGame.name,
        expiresAt: Date.now() + 15000
      };
      if (activeServiceId !== 'discord') {
        switchToService('discord');
      }
      setTimeout(() => {
        if (!wc.isDestroyed()) {
          wc.send('service:command', { action: 'discord-action', discordAction: 'start_share' });
        }
      }, 150);
      return { ok: true, action: 'share_game', game: res.detectedGame.name, sourceName: res.detectedGame.name };
    }
    pendingShareMode = { mode: 'picker', expiresAt: Date.now() + 20000 };
    switchToService('discord');
    bringToFront();
    setTimeout(() => {
      if (!wc.isDestroyed()) {
        wc.send('service:command', { action: 'discord-action', discordAction: 'start_share' });
      }
    }, 180);
    return { ok: true, action: 'share_window', fallback: 'no_game_detected' };
  }

  if (act === 'share_window') {
    if (discordRuntimeState.streaming) {
      stopGamescopeShare('user-stop-share');
      wc.send('service:command', { action: 'discord-action', discordAction: 'stop_share' });
      return { ok: true, action: 'stop_share' };
    }
    pendingShareMode = { mode: 'picker', expiresAt: Date.now() + 20000 };
    switchToService('discord');
    bringToFront();
    setTimeout(() => {
      if (!wc.isDestroyed()) {
        wc.send('service:command', { action: 'discord-action', discordAction: 'start_share' });
      }
    }, 180);
    return { ok: true, action: 'share_window' };
  }

  if (act === 'share_screen') {
    if (discordRuntimeState.streaming) {
      stopGamescopeShare('user-stop-share');
      wc.send('service:command', { action: 'discord-action', discordAction: 'stop_share' });
      return { ok: true, action: 'stop_share' };
    }
    const res = await detectShareSources(false);
    const hasGamescopeOption = Array.isArray(res.screens) && res.screens.some((s) => s.isGamescope);
    const regularScreens = Array.isArray(res.screens) ? res.screens.filter((s) => !s.isGamescope) : [];
    const regularWindows = Array.isArray(res.windows) ? res.windows : [];
    const firstNonBlackScreen = regularScreens.find((s) => !s.isBlack) || null;
    const firstNonBlackWindow = regularWindows.find((w) => !w.isBlack) || null;

    let gsErr = '';
    const shouldTryGamescopeFirst =
      (IS_LOW_POWER && currentSessionMode === 'gaming') ||
      (hasGamescopeOption && (!regularScreens[0] || regularScreens[0].isBlack));

    if (shouldTryGamescopeFirst) {
      const gsRes = await startGamescopeShare(wc);
      if (gsRes && gsRes.ok) return gsRes;
      gsErr = (gsRes && gsRes.error) || '';
    }

    const chosen =
      (payload.preferGame && res.detectedGame && !res.detectedGame.isBlack && res.detectedGame) ||
      (res.detectedGame && !res.detectedGame.isBlack && IS_LOW_POWER && res.detectedGame) ||
      firstNonBlackScreen ||
      firstNonBlackWindow ||
      (payload.preferGame && res.detectedGame) ||
      regularScreens[0] ||
      regularWindows[0] ||
      null;
    if (!chosen) {
      return { ok: false, error: gsErr || 'Nie znaleziono ekranu ani okna do udostępnienia' };
    }
    pendingShareMode = {
      mode: 'auto-source',
      sourceId: chosen.id,
      sourceName: chosen.name || '',
      expiresAt: Date.now() + 15000
    };
    switchToService('discord');
    setTimeout(() => {
      if (!wc.isDestroyed()) {
        wc.send('service:command', { action: 'discord-action', discordAction: 'start_share' });
      }
    }, 150);
    return {
      ok: true,
      action: 'share_screen',
      sourceId: chosen.id,
      sourceName: chosen.name || '',
      isBlack: Boolean(chosen.isBlack),
      ...(gsErr ? { fallbackReason: gsErr } : {})
    };
  }

  if (act === 'share_source') {
    if (!sourceId) {
      return { ok: false, error: 'Brak sourceId' };
    }
    if (String(sourceId) === 'gamescope:pipewire') {
      return startGamescopeShare(wc);
    }
    stopGamescopeShare('switch-to-desktop-source');
    pendingShareMode = {
      mode: 'auto-source',
      sourceId: String(sourceId),
      sourceName: String(payload.sourceName || ''),
      expiresAt: Date.now() + 15000
    };
    switchToService('discord');
    setTimeout(() => {
      if (!wc.isDestroyed()) {
        wc.send('service:command', { action: 'discord-action', discordAction: 'start_share' });
      }
    }, 150);
    return { ok: true, action: 'share_source', sourceId };
  }

  wc.send('service:command', { action: 'discord-action', discordAction: act });
  return { ok: true, action: act };
}

async function controlWindow({ action = 'toggle' } = {}) {
  if (!mainWindow || mainWindow.isDestroyed()) return { ok: false };
  const visible = mainWindow.isVisible() && !mainWindow.isMinimized();
  if (action === 'show') {
    bringToFront();
  } else if (action === 'hide') {
    hideWindow();
  } else {
    if (visible && mainWindow.isFocused()) {
      hideWindow();
    } else if (visible) {
      bringToFront();
    } else {
      bringToFront();
    }
  }
  return { ok: true, windowVisible: mainWindow.isVisible() && !mainWindow.isMinimized() };
}

async function setDnd({ enabled, dnd } = {}) {
  const flag = enabled !== undefined ? enabled : dnd;
  if (flag === 'toggle' || flag === undefined) {
    appConfig.dnd = !appConfig.dnd;
  } else {
    appConfig.dnd = Boolean(flag);
  }
  appConfig = saveConfig(appConfig);
  pushStateToClients(true);
  return { ok: true, dnd: appConfig.dnd };
}

async function clearNotifications({ id } = {}) {
  if (id) {
    notifications = notifications.filter((n) => n.id !== id);
  } else {
    notifications = [];
  }
  pushStateToClients();
  return { ok: true };
}

async function markAllRead({ service } = {}) {
  const targetSvc = service ? String(service).trim().toLowerCase() : '';
  const serviceSet = new Set();
  if (targetSvc) {
    serviceSet.add(targetSvc);
  } else {
    for (const s of appConfig.services) serviceSet.add(s.id);
    for (const k of unreadByService.keys()) serviceSet.add(k);
    for (const k of chatsByService.keys()) serviceSet.add(k);
    for (const n of notifications) {
      if (n.service) serviceSet.add(n.service);
    }
  }
  const targets = Array.from(serviceSet);
  unreadTracker.markRead(targets, unreadByService, chatsByService);

  for (const svcId of targets) {
    unreadByService.set(svcId, 0);
    const list = chatsByService.get(svcId) || [];
    for (const c of list) {
      c.unreadCount = 0;
      const ck = `${svcId}::${(c.chatId || c.chatName || '').toLowerCase()}`;
      prevUnreadByChatKey.set(ck, { unreadCount: 0, preview: c.preview || '' });
    }
  }

  for (const n of notifications) {
    if (!targetSvc || n.service === targetSvc) {
      n.unread = false;
    }
  }

  pushStateToClients(true);
  return {
    ok: true,
    service: targetSvc || 'all',
    totalUnread: getPublicState().totalUnread
  };
}

async function markChatReadAction({ service, chatId = '', chatName = '' } = {}) {
  const svcId = String(service || '').trim().toLowerCase();
  if (!svcId) {
    return { ok: false, error: 'Brak identyfikatora usługi (service)' };
  }
  const nextUnread = unreadTracker.markChatRead(svcId, chatId, chatName, unreadByService, chatsByService);
  unreadByService.set(svcId, nextUnread);
  const cid = String(chatId || '').trim().toLowerCase();
  const cname = String(chatName || '').trim().toLowerCase();
  const list = chatsByService.get(svcId) || [];
  for (const c of list) {
    const ccid = String(c.chatId || '').trim().toLowerCase();
    const ccname = String(c.chatName || '').trim().toLowerCase();
    if ((cid && ccid && cid === ccid) || (cname && ccname && cname === ccname)) {
      c.unreadCount = 0;
      const ck = `${svcId}::${ccid || ccname}`;
      prevUnreadByChatKey.set(ck, { unreadCount: 0, preview: c.preview || '' });
    }
  }
  for (const n of notifications) {
    if (n.service !== svcId) continue;
    const ncid = String(n.chatId || '').trim().toLowerCase();
    const ncname = String(n.chatName || '').trim().toLowerCase();
    if ((cid && ncid && cid === ncid) || (cname && ncname && cname === ncname)) {
      n.unread = false;
    }
  }
  pushStateToClients(true);
  return { ok: true, service: svcId, chatId, chatName, totalUnread: getPublicState().totalUnread };
}

function setNotificationPolicyAction(patch = {}) {
  const next = { ...appConfig };
  if (patch.profile !== undefined || patch.notificationProfile !== undefined) {
    next.notificationProfile = sanitizeNotificationProfile(
      patch.profile !== undefined ? patch.profile : patch.notificationProfile,
      appConfig.notificationProfile
    );
  }
  if (patch.dndSchedule !== undefined) {
    next.dndSchedule = sanitizeDndSchedule({ ...appConfig.dndSchedule, ...patch.dndSchedule });
  }
  if (patch.sounds !== undefined || patch.notificationSounds !== undefined) {
    const rawSnd = patch.sounds !== undefined ? patch.sounds : patch.notificationSounds;
    next.notificationSounds = sanitizeNotificationSounds({
      ...appConfig.notificationSounds,
      ...rawSnd,
      byService: {
        ...(appConfig.notificationSounds && appConfig.notificationSounds.byService),
        ...(rawSnd && rawSnd.byService)
      }
    });
  }
  if (patch.dnd !== undefined) {
    next.dnd = Boolean(patch.dnd);
  }
  appConfig = saveConfig(next);
  pushStateToClients(true);
  return { ok: true, notificationPolicy: getPublicState().notificationPolicy };
}

function toggleMuteChatAction({ service, chatId = '', chatName = '', muted } = {}) {
  const res = toggleMutedChat(appConfig, { service, chatId, chatName, muted });
  appConfig = saveConfig(res.config);
  pushStateToClients(true);
  return {
    ok: true,
    muted: res.muted,
    key: res.key,
    mutedChats: appConfig.mutedChats
  };
}

function toggleFavoriteVoiceChannelAction(channel = {}) {
  const res = toggleFavoriteVoiceChannel(appConfig, channel);
  appConfig = saveConfig(res.config);
  pushStateToClients(true);
  return {
    ok: true,
    favorited: res.favorited,
    favoriteVoiceChannels: res.favorites
  };
}

function getDiscordLiveState() {
  const pwr = getPowerState();
  return {
    ok: true,
    inVoice: Boolean(discordRuntimeState.inVoice),
    voiceChannel: discordRuntimeState.voiceChannel || '',
    voiceChannelId: discordRuntimeState.voiceChannelId || '',
    muted: Boolean(discordRuntimeState.muted),
    deafened: Boolean(discordRuntimeState.deafened),
    camera: Boolean(discordRuntimeState.camera),
    streaming: Boolean(discordRuntimeState.streaming),
    streamingSource: discordRuntimeState.streamingSource || '',
    detectedGame: discordRuntimeState.detectedGame || '',
    lastVoiceChannel: appConfig.lastVoiceChannel || null,
    favoriteVoiceChannels: appConfig.favoriteVoiceChannels || [],
    audioHealth: {
      pipewireOk: pwr.pipewireOk,
      effectiveMode: pwr.effectiveMode,
      onAc: pwr.onAc,
      voiceBoostActive: pwr.voiceBoostActive
    }
  };
}

function getAudioMixAction() {
  return getAudioMixStatus({ mix: clampAudioMix(appConfig.audioMix || 0) });
}

async function refreshSpotifyState() {
  try {
    latestSpotifyState = await spotifyController.refreshState();
    pushStateToClients();
  } catch (err) {
    latestSpotifyState = { ...latestSpotifyState, error: (err && err.message) || 'Błąd Spotify' };
  }
  return latestSpotifyState;
}

function stopSpotifyPollTimer() {
  if (spotifyPollTimer) {
    clearInterval(spotifyPollTimer);
    spotifyPollTimer = null;
  }
}

function startSpotifyPollTimer() {
  if (spotifyPollTimer) return;
  spotifyPollTimer = setInterval(() => {
    const viewingSpotifyRemote =
      isMainWindowVisible() &&
      activeServiceId === 'spotify' &&
      sanitizeSpotifyMode(appConfig.spotifyMode, 'web') === 'remote';
    if (viewingSpotifyRemote || latestSpotifyState.localRunning || latestSpotifyState.spotifydActive || latestSpotifyState.soloistActive) {
      refreshSpotifyState().catch(() => {});
    }
  }, 5000);
  if (typeof spotifyPollTimer.unref === 'function') spotifyPollTimer.unref();
}

async function spotifyAction(payload = {}) {
  const res = await spotifyController.performAction(payload || {});
  if (res && res.state) {
    latestSpotifyState = res.state;
    pushStateToClients(true);
  } else {
    setTimeout(() => { refreshSpotifyState().catch(() => {}); }, 450);
  }
  return res;
}

function setAudioMixAction({ mix = 0 } = {}) {
  const val = clampAudioMix(mix);
  appConfig = saveConfig({ ...appConfig, audioMix: val });
  const res = applyAudioMix(val);
  pushStateToClients(true);
  return res;
}

function spellcheckTextAction({ text = '' } = {}) {
  const sc = sanitizeSpellcheck(appConfig.spellcheck);
  if (!sc.enabled) {
    return { ok: true, disabled: true, engine: 'disabled', issues: [] };
  }
  return checkPolishText(String(text || ''), {
    languages: sc.languages,
    customWords: sc.customWords
  });
}

function addCustomSpellcheckWord(word) {
  const clean = String(word || '').trim().slice(0, 48);
  if (!clean) {
    return { ok: false, error: 'Brak słowa do dodania' };
  }
  const sc = sanitizeSpellcheck(appConfig.spellcheck);
  const exists = sc.customWords.some((w) => w.toLowerCase() === clean.toLowerCase());
  const nextWords = exists ? sc.customWords : [...sc.customWords, clean].slice(-500);
  appConfig = saveConfig({
    ...appConfig,
    spellcheck: { ...sc, customWords: nextWords }
  });
  for (const ses of configuredSessions) {
    if (ses && typeof ses.addWordToSpellCheckerDictionary === 'function') {
      try { ses.addWordToSpellCheckerDictionary(clean); } catch {}
    }
  }
  try {
    if (session.defaultSession && typeof session.defaultSession.addWordToSpellCheckerDictionary === 'function') {
      session.defaultSession.addWordToSpellCheckerDictionary(clean);
    }
  } catch {}
  pushStateToClients();
  return { ok: true, word: clean, customWords: nextWords };
}

function getRecentMediaAction() {
  return {
    ok: true,
    count: recentMedia.length,
    media: recentMedia.slice(0, 24)
  };
}

function exportConfigAction({ includeToken = false } = {}) {
  return {
    ok: true,
    ...exportPortableConfig(appConfig, { includeToken: Boolean(includeToken) })
  };
}

function importConfigAction(raw) {
  const prevPort = appConfig.apiPort;
  const prevHost = appConfig.apiHost;
  appConfig = saveConfig(importPortableConfig(raw, appConfig));
  syncServicesForEffectiveMode();
  applyPowerModeToAllServices();
  registerGlobalHotkeys();
  if (apiServer && (appConfig.apiPort !== prevPort || appConfig.apiHost !== prevHost)) {
    apiServer.stop().then(() => apiServer.start(appConfig.apiHost, appConfig.apiPort)).catch(() => {});
  }
  pushStateToClients(true);
  return { ok: true, state: getPublicState() };
}

function registerGlobalHotkeys() {
  try {
    if (!globalShortcut) return;
    globalShortcut.unregisterAll();
  } catch {
    return;
  }
  const hk = sanitizeHotkeys(appConfig.hotkeys);
  hotkeysStatus.enabled = Boolean(hk.enabled);
  hotkeysStatus.waylandSession = Boolean(process.env.WAYLAND_DISPLAY);
  hotkeysStatus.active = {};

  if (!hk.enabled || IS_LOW_POWER || currentSessionMode === 'gaming') {
    return;
  }

  const bind = (name, accel, handler) => {
    if (!accel) {
      hotkeysStatus.active[name] = false;
      return;
    }
    try {
      const ok = globalShortcut.register(accel, () => {
        Promise.resolve(handler()).catch(() => {});
      });
      hotkeysStatus.active[name] = Boolean(ok);
    } catch {
      hotkeysStatus.active[name] = false;
    }
  };

  bind('toggleWindow', hk.toggleWindow, () => controlWindow({ action: 'toggle' }));
  bind('discordMute', hk.discordMute, () => discordAction({ action: 'mute' }));
  bind('discordDeafen', hk.discordDeafen, () => discordAction({ action: 'deafen' }));
  bind('toggleDnd', hk.toggleDnd, () => setDnd({ enabled: 'toggle' }));
}

// =========================================================================
// INCOMING CALL TOAST WINDOW & ACTIONS
// =========================================================================
function positionCallToastWindow(win) {
  try {
    const wa = screen.getPrimaryDisplay().workArea;
    const x = Math.max(wa.x + 8, wa.x + wa.width - 392 - 16);
    const y = wa.y + 18;
    win.setPosition(x, y, false);
  } catch {}
}

function ensureCallToastWindow() {
  if (callToastWindow && !callToastWindow.isDestroyed()) {
    return callToastWindow;
  }
  callToastWindow = new BrowserWindow({
    width: 392,
    height: 154,
    frame: false,
    transparent: true,
    alwaysOnTop: true,
    skipTaskbar: true,
    resizable: false,
    focusable: true,
    show: false,
    hasShadow: false,
    webPreferences: {
      preload: PRELOAD_CALL_TOAST_PATH,
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  callToastWindow.setMenuBarVisibility(false);
  positionCallToastWindow(callToastWindow);
  callToastWindow.loadFile(CALL_TOAST_HTML_PATH).catch(() => {});
  callToastWindow.on('closed', () => {
    callToastWindow = null;
  });
  return callToastWindow;
}

function syncCallToastWindow(callObj) {
  if (callObj) {
    if (isDesktopNotificationsSuppressed()) {
      return;
    }
    const win = ensureCallToastWindow();
    const pushPayload = () => {
      if (!win || win.isDestroyed()) return;
      try {
        win.webContents.send('call-toast:update', { ...callObj });
      } catch {}
    };
    positionCallToastWindow(win);
    try {
      win.setAlwaysOnTop(true, 'screen-saver');
    } catch {
      try { win.setAlwaysOnTop(true); } catch {}
    }
    if (win.webContents.isLoading()) {
      win.webContents.once('did-finish-load', () => {
        pushPayload();
        if (win && !win.isDestroyed()) win.showInactive();
      });
    } else {
      pushPayload();
      win.showInactive();
    }
  } else if (callToastWindow && !callToastWindow.isDestroyed()) {
    try {
      callToastWindow.hide();
    } catch {}
  }
}

function handleServiceCallUpdate(serviceId, rawCall) {
  if (!serviceId) return;
  const svc = appConfig.services.find((s) => s.id === serviceId);
  let enriched = null;
  if (rawCall && rawCall.active !== false) {
    let avatarKey = rawCall.avatarKey || null;
    let avatarUrl = rawCall.avatarUrl || null;
    if (!avatarUrl && rawCall.avatarSrc && urlToAvatarKey.has(rawCall.avatarSrc)) {
      const av = buildAvatarInfoFromKey(urlToAvatarKey.get(rawCall.avatarSrc));
      if (av) {
        avatarKey = av.key;
        avatarUrl = av.avatarUrl;
      }
    } else if (!avatarUrl && rawCall.avatarSrc) {
      fetchRemoteAvatarForService(serviceId, rawCall.avatarSrc);
    }
    if (!avatarUrl && rawCall.callerName) {
      const list = chatsByService.get(serviceId) || [];
      const match = list.find(
        (c) => c.chatName && c.chatName.toLowerCase() === String(rawCall.callerName).toLowerCase()
      );
      if (match && match.avatarUrl) {
        avatarKey = match.avatarKey || null;
        avatarUrl = match.avatarUrl;
      }
    }
    enriched = {
      active: true,
      source: rawCall.source === 'notification' ? 'notification' : 'dom',
      notifId: rawCall.notifId || '',
      serviceName: svc ? svc.name : serviceId,
      serviceColor: svc ? svc.color : '#5865f2',
      callerName: rawCall.callerName || (svc ? svc.name : 'Kontakt'),
      callType: rawCall.callType === 'video' ? 'video' : 'audio',
      avatarKey,
      avatarUrl
    };
  }

  const res = callManager.reportServiceCall(serviceId, enriched);
  if (res.changed) {
    recordCallLog('detected', { service: serviceId, event: res.event, source: res.call ? res.call.source : '', callerName: res.call ? res.call.callerName : '' });
    applyPowerModeToAllServices();
    syncCallToastWindow(res.call);
    if (apiServer) {
      if (res.event === 'started' || res.event === 'updated') {
        apiServer.broadcastEvent('call_incoming', res.call);
      } else if (res.event === 'ended') {
        apiServer.broadcastEvent('call_ended', { service: serviceId });
      }
    }
    pushStateToClients();
  }
}

async function callAction({ action, service } = {}) {
  const act = String(action || '').trim().toLowerCase();
  if (act !== 'accept' && act !== 'reject') {
    return { ok: false, error: 'Unsupported call action' };
  }
  const active = callManager.getActiveCall();
  const targetSvc = String(service || (active && active.service) || '').trim().toLowerCase();
  const isTest = Boolean(active && active.test);

  let dispatched = false;
  if (!isTest && targetSvc) {
    const wc = webviewContentsByService.get(targetSvc);
    const notifId = (active && active.notifId) || '';
    const wasActive = (activeServiceId === targetSvc);
    const wasVisible = Boolean(mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible() && !mainWindow.isMinimized());
    if (act === 'accept') {
      switchToService(targetSvc);
      bringToFront();
      if (!wasActive || !wasVisible) {
        await new Promise((r) => setTimeout(r, 240));
      }
    }
    const targets = [];
    if (wc && !wc.isDestroyed()) targets.push(wc);
    const extras = extraWebContentsByService.get(targetSvc);
    if (extras) {
      for (const ewc of extras) {
        if (ewc && !ewc.isDestroyed() && ewc !== wc) targets.push(ewc);
      }
    }
    for (const twc of targets) {
      twc.send('service:command', { action: 'call-action', callAction: act, notifId });
      dispatched = true;
    }
    recordCallLog('action', { action: act, service: targetSvc, wasActive, wasVisible, targets: targets.length, dispatched, notifId: Boolean(notifId) });
  }

  const { clearedCall } = callManager.resolveCall(act, targetSvc || null);
  syncCallToastWindow(null);
  if (apiServer) {
    apiServer.broadcastEvent('call_ended', { action: act, service: targetSvc || (clearedCall && clearedCall.service) || '' });
  }
  pushStateToClients();
  return {
    ok: true,
    action: act,
    service: targetSvc || (clearedCall && clearedCall.service) || '',
    test: isTest,
    dispatched
  };
}

async function testIncomingCall({ service = 'discord', callerName = 'Jan Testowy', callType = 'audio', durationSec = 15 } = {}) {
  const svcId = String(service || 'discord').trim().toLowerCase();
  const svc = appConfig.services.find((s) => s.id === svcId);
  const call = callManager.triggerTestCall({
    service: svcId,
    serviceName: svc ? svc.name : svcId,
    serviceColor: svc ? svc.color : '#5865f2',
    callerName: String(callerName || 'Jan Testowy').trim() || 'Jan Testowy',
    callType,
    durationMs: Math.max(3, Math.min(120, Number(durationSec) || 15)) * 1000
  });
  syncCallToastWindow(call);
  if (apiServer) {
    apiServer.broadcastEvent('call_incoming', call);
  }
  pushStateToClients();
  return { ok: true, call };
}

const configuredSessions = new Set(); // Session objects to flush on quit/periodically
const flushAttachedSessions = new WeakSet();
const spellcheckMenuAttached = new WeakSet();

function resolveChromiumSpellcheckLangs(ses, desired) {
  const avail = Array.isArray(ses && ses.availableSpellCheckerLanguages)
    ? ses.availableSpellCheckerLanguages
    : [];
  const list = Array.isArray(desired) && desired.length > 0 ? desired : ['pl', 'en-US'];
  if (avail.length === 0) return list;
  const resolved = [];
  for (const lang of list) {
    const low = String(lang || '').toLowerCase();
    let hit = avail.find((a) => a.toLowerCase() === low);
    if (!hit && low.startsWith('pl')) {
      hit = avail.find((a) => a.toLowerCase() === 'pl' || a.toLowerCase().startsWith('pl-'));
    }
    if (!hit && low.startsWith('en')) {
      hit = avail.find((a) => a.toLowerCase() === 'en-us' || a.toLowerCase() === 'en-gb' || a.toLowerCase().startsWith('en-'));
    }
    if (hit && !resolved.includes(hit)) resolved.push(hit);
  }
  return resolved.length > 0 ? resolved : list;
}

function applySpellcheckToSession(ses) {
  if (!ses) return;
  const sc = sanitizeSpellcheck(appConfig.spellcheck);
  try {
    if (typeof ses.setSpellCheckerEnabled === 'function') {
      ses.setSpellCheckerEnabled(Boolean(sc.enabled));
    }
    if (sc.enabled && typeof ses.setSpellCheckerLanguages === 'function') {
      const langs = resolveChromiumSpellcheckLangs(ses, sc.languages);
      ses.setSpellCheckerLanguages(langs);
    }
    if (typeof ses.addWordToSpellCheckerDictionary === 'function') {
      for (const word of sc.customWords) {
        try { ses.addWordToSpellCheckerDictionary(word); } catch {}
      }
    }
  } catch (err) {
    console.warn('[CommHub] applySpellcheckToSession error:', err && err.message ? err.message : err);
  }
}

function applySpellcheckToAllSessions() {
  try {
    if (session.defaultSession) applySpellcheckToSession(session.defaultSession);
  } catch {}
  for (const ses of configuredSessions) {
    applySpellcheckToSession(ses);
  }
}

function updateSpellcheckMode(mode) {
  const sc = sanitizeSpellcheck(appConfig.spellcheck);
  const next = mode === 'off'
    ? { ...sc, enabled: false }
    : mode === 'pl'
      ? { ...sc, enabled: true, languages: ['pl'] }
      : { ...sc, enabled: true, languages: ['pl', 'en-US'] };
  appConfig = saveConfig({ ...appConfig, spellcheck: next });
  applySpellcheckToAllSessions();
  pushStateToClients(true);
}

function attachSpellcheckContextMenu(wc) {
  if (!wc || wc.isDestroyed() || spellcheckMenuAttached.has(wc)) return;
  spellcheckMenuAttached.add(wc);
  wc.on('context-menu', (_event, params) => {
    if (!params) return;
    const misspelled = String(params.misspelledWord || '').trim();
    const isEditable = Boolean(params.isEditable);
    if (!misspelled && !isEditable) return;

    const template = [];
    if (misspelled) {
      const suggs = Array.isArray(params.dictionarySuggestions)
        ? params.dictionarySuggestions.slice(0, 8)
        : [];
      if (suggs.length > 0) {
        for (const s of suggs) {
          template.push({
            label: s,
            click: () => {
              if (!wc.isDestroyed()) {
                try { wc.replaceMisspelling(s); } catch {}
              }
            }
          });
        }
      } else {
        template.push({ label: '(Brak podpowiedzi)', enabled: false });
      }
      template.push({ type: 'separator' });
      template.push({
        label: `➕ Dodaj „${misspelled}” do słownika`,
        click: () => addCustomSpellcheckWord(misspelled)
      });
      template.push({ type: 'separator' });
    }

    const ef = params.editFlags || {};
    if (isEditable) {
      template.push({ label: 'Cofnij', role: 'undo', enabled: ef.canUndo !== false });
      template.push({ label: 'Ponów', role: 'redo', enabled: ef.canRedo !== false });
      template.push({ type: 'separator' });
      template.push({ label: 'Wytnij', role: 'cut', enabled: Boolean(ef.canCut) });
      template.push({ label: 'Kopiuj', role: 'copy', enabled: Boolean(ef.canCopy) });
      template.push({ label: 'Wklej', role: 'paste', enabled: ef.canPaste !== false });
      template.push({ label: 'Zaznacz wszystko', role: 'selectAll', enabled: ef.canSelectAll !== false });
      template.push({ type: 'separator' });
    }

    const sc = sanitizeSpellcheck(appConfig.spellcheck);
    const isPlOnly = sc.enabled && sc.languages.length === 1 && sc.languages[0] === 'pl';
    const isPlEn = sc.enabled && !isPlOnly;
    template.push({
      label: '🔤 Sprawdzanie pisowni',
      submenu: [
        {
          label: '🇵🇱 Polski + 🇬🇧 Angielski',
          type: 'radio',
          checked: isPlEn,
          click: () => updateSpellcheckMode('pl-en')
        },
        {
          label: '🇵🇱 Tylko Polski',
          type: 'radio',
          checked: isPlOnly,
          click: () => updateSpellcheckMode('pl')
        },
        {
          label: '✖ Wyłączone',
          type: 'radio',
          checked: !sc.enabled,
          click: () => updateSpellcheckMode('off')
        }
      ]
    });

    try {
      const targetWin = BrowserWindow.fromWebContents(wc) || mainWindow || undefined;
      Menu.buildFromTemplate(template).popup({ window: targetWin });
    } catch {}
  });
}

function attachGenericCookieFlusher(ses) {
  if (!ses || !ses.cookies || typeof ses.cookies.on !== 'function') return;
  if (flushAttachedSessions.has(ses)) return;
  flushAttachedSessions.add(ses);
  let timer = null;
  const flushNow = () => {
    timer = null;
    if (typeof ses.cookies.flushStore === 'function') {
      Promise.resolve(ses.cookies.flushStore()).catch(() => {});
    }
    if (typeof ses.flushStorageData === 'function') {
      try { ses.flushStorageData(); } catch {}
    }
  };
  ses.cookies.on('changed', (_e, _cookie, cause) => {
    if (cause === 'expired' || cause === 'evicted' || cause === 'expired-overwrite') return;
    if (timer) return;
    timer = setTimeout(flushNow, 1500);
    if (timer && typeof timer.unref === 'function') timer.unref();
  });
}

async function flushAllSessions() {
  const tasks = [];
  for (const ses of configuredSessions) {
    if (!ses) continue;
    if (ses.cookies && typeof ses.cookies.flushStore === 'function') {
      tasks.push(Promise.resolve(ses.cookies.flushStore()).catch(() => {}));
    }
    if (typeof ses.flushStorageData === 'function') {
      tasks.push(Promise.resolve().then(() => {
        try {
          ses.flushStorageData();
        } catch {}
      }));
    }
  }
  await Promise.allSettled(tasks);
}

function configureSessionPermissions(partitionName) {
  const ses = session.fromPartition(partitionName);
  configuredSessions.add(ses);
  ses.setUserAgent(CLEAN_USER_AGENT);
  applySpellcheckToSession(ses);
  const serviceId = partitionName.startsWith('persist:') ? partitionName.slice('persist:'.length) : '';
  const matchingSvc = appConfig.services.find((s) => s.id === serviceId);
  if (partitionName === 'persist:teams' || (matchingSvc && matchingSvc.type === 'teams')) {
    attachSessionCookiePersistence(ses, { partitionName });
  } else {
    attachGenericCookieFlusher(ses);
  }
  const allowed = new Set([
    'notifications',
    'media',
    'mediaKeySystem',
    'display-capture',
    'clipboard-read',
    'clipboard-sanitized-write',
    'fullscreen'
  ]);
  ses.setPermissionRequestHandler((_wc, permission, callback) => {
    callback(allowed.has(permission));
  });
  ses.setPermissionCheckHandler((_wc, permission) => allowed.has(permission));

  if (typeof ses.setDisplayMediaRequestHandler === 'function') {
    ses.setDisplayMediaRequestHandler(async (_request, callback) => {
      try {
        const modeSnapshot = pendingShareMode && Date.now() < pendingShareMode.expiresAt ? pendingShareMode : null;
        pendingShareMode = null;

        if (modeSnapshot && modeSnapshot.mode === 'auto-source' && modeSnapshot.sourceId) {
          try {
            const allSources = await desktopCapturer.getSources({
              types: ['window', 'screen'],
              thumbnailSize: { width: 1, height: 1 }
            });
            const target = allSources.find((s) => s.id === modeSnapshot.sourceId) ||
              (modeSnapshot.sourceName && allSources.find((s) => s.name === modeSnapshot.sourceName));
            if (target) {
              discordRuntimeState.streamingSource = target.name || modeSnapshot.sourceName || '';
              callback({ video: target });
              pushStateToClients();
              return;
            }
          } catch {}
        }

        if (pendingDisplayMediaCallback) {
          const prevCb = pendingDisplayMediaCallback;
          pendingDisplayMediaCallback = null;
          try { prevCb({}); } catch {}
        }

        const data = await detectShareSources(true);
        if (!data.ok || (data.windows.length === 0 && data.screens.length === 0)) {
          try { callback({}); } catch {}
          return;
        }
        pendingDisplayMediaCallback = callback;
        bringToFront();
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('shell:open-share-picker', data);
        } else {
          pendingDisplayMediaCallback = null;
          try { callback({}); } catch {}
        }
      } catch (err) {
        console.warn('[CommHub] displayMedia error:', err && err.message ? err.message : err);
        try { callback({}); } catch {}
      }
    });
  }
}

function isInternalAuthOrServiceUrl(rawUrl) {
  try {
    const u = new URL(rawUrl);
    const host = u.hostname.toLowerCase();
    return (
      host.endsWith('messenger.com') ||
      host.endsWith('facebook.com') ||
      host.endsWith('fbcdn.net') ||
      host.endsWith('whatsapp.com') ||
      host.endsWith('teams.microsoft.com') ||
      host.endsWith('teams.live.com') ||
      host.endsWith('teams.cloud.microsoft') ||
      host.endsWith('cloud.microsoft') ||
      host.endsWith('login.microsoftonline.com') ||
      host.endsWith('login.live.com') ||
      host.endsWith('login.microsoft.com') ||
      host.endsWith('account.microsoft.com') ||
      host.endsWith('account.live.com') ||
      host.endsWith('microsoft.com') ||
      host.endsWith('microsoftonline.com') ||
      host.endsWith('microsoftonline-p.com') ||
      host.endsWith('msauth.net') ||
      host.endsWith('msftauth.net') ||
      host.endsWith('msftidentity.com') ||
      host.endsWith('msidentity.com') ||
      host.endsWith('office.com') ||
      host.endsWith('office365.com') ||
      host.endsWith('office.net') ||
      host.endsWith('live.com') ||
      host.endsWith('live.net') ||
      host.endsWith('skype.com') ||
      host.endsWith('sharepoint.com') ||
      host.endsWith('telegram.org') ||
      host.endsWith('discord.com') ||
      host.endsWith('discord.gg') ||
      host.endsWith('discordapp.com') ||
      host.endsWith('discordapp.net') ||
      host.endsWith('cdn.discordapp.com') ||
      host.endsWith('instagram.com') ||
      host.endsWith('accounts.google.com') ||
      host.endsWith('spotify.com') ||
      host.endsWith('scdn.co')
    );
  } catch {
    return false;
  }
}

function getCallDebug() {
  return {
    ok: true,
    version: APP_VERSION,
    activeCall: callManager.getActiveCall(),
    activeService: activeServiceId,
    servicesReady: Array.from(webviewContentsByService.keys()),
    popupCounts: Object.fromEntries(Array.from(extraWebContentsByService.entries()).map(([k, s]) => [k, s.size])),
    logs: callDebugLogs
  };
}

function registerWebContentsForService(svc, contents) {
  if (!svc || !contents || contents.isDestroyed()) return;
  const wcId = contents.id;
  const isWebview = typeof contents.getType === 'function' ? contents.getType() === 'webview' : true;
  serviceByWebContentsId.set(wcId, svc);
  if (!isWebview) {
    let set = extraWebContentsByService.get(svc.id);
    if (!set) {
      set = new Set();
      extraWebContentsByService.set(svc.id, set);
    }
    if (!set.has(contents)) {
      set.add(contents);
      contents.once('destroyed', () => {
        const s = extraWebContentsByService.get(svc.id);
        if (s) {
          s.delete(contents);
          if (s.size === 0) extraWebContentsByService.delete(svc.id);
        }
        serviceByWebContentsId.delete(wcId);
      });
    }
    return;
  }
  const prev = webviewContentsByService.get(svc.id);
  webviewContentsByService.set(svc.id, contents);
  if (prev !== contents) {
    contents.once('destroyed', () => {
      if (webviewContentsByService.get(svc.id) === contents) {
        webviewContentsByService.delete(svc.id);
      }
      serviceByWebContentsId.delete(wcId);
      pushStateToClients();
    });
  }
}

function setupWebviewHooks() {
  app.on('web-contents-created', (_event, contents) => {
    attachSpellcheckContextMenu(contents);
    if (contents.getType() === 'webview') {
      contents.setUserAgent(CLEAN_USER_AGENT);
      try {
        contents.setBackgroundThrottling(false);
      } catch {
        // ignore if unsupported
      }
      const matchedSvc = appConfig.services.find(
        (s) => contents.session === session.fromPartition(`persist:${s.id}`)
      );
      if (matchedSvc) {
        registerWebContentsForService(matchedSvc, contents);
        attachWebviewResilience(matchedSvc.id, contents);
        startServiceWarmup(matchedSvc.id, contents, 90000);
      }
      contents.on('preload-error', (_e, preloadPath, err) => {
        console.error('[CommHub] Preload error:', preloadPath, err);
        diagnostics.logEvent('webview', matchedSvc ? matchedSvc.id : '', 'preload-error', {
          preloadPath: String(preloadPath || ''),
          error: (err && err.message) || String(err)
        });
      });
      contents.setWindowOpenHandler(({ url }) => {
        if (isInternalAuthOrServiceUrl(url)) {
          return {
            action: 'allow',
            overrideBrowserWindowOptions: {
              width: 960,
              height: 740,
              autoHideMenuBar: true,
              webPreferences: {
                preload: PRELOAD_SERVICE_PATH,
                session: contents.session,
                contextIsolation: true,
                nodeIntegration: false,
                spellcheck: Boolean(sanitizeSpellcheck(appConfig.spellcheck).enabled)
              }
            }
          };
        }
        shell.openExternal(url).catch(() => {});
        return { action: 'deny' };
      });
    }
  });
}

function updateTrayAppearance(st) {
  if (!tray) return;
  try {
    const totalUnread = st ? st.totalUnread : 0;
    const hasUnread = Boolean(totalUnread > 0 && unreadTrayIcon);
    const enabledList = getEnabledServices();
    const traySig = JSON.stringify([
      hasUnread,
      totalUnread,
      Boolean(appConfig.dnd),
      Boolean(mainWindow && mainWindow.isVisible()),
      enabledList.map((svc) => `${svc.id}:${unreadByService.get(svc.id) || 0}`)
    ]);
    if (traySig === lastTraySig) {
      return;
    }
    lastTraySig = traySig;

    if (lastTrayHasUnread !== hasUnread) {
      lastTrayHasUnread = hasUnread;
      if (hasUnread && unreadTrayIcon) {
        tray.setImage(unreadTrayIcon);
      } else if (normalTrayIcon) {
        tray.setImage(normalTrayIcon);
      }
    }
    tray.setToolTip(totalUnread > 0 ? `CommHub — ${totalUnread} nieprzeczytanych` : 'CommHub — Komunikatory online');

    const dndLabel = appConfig.dnd ? '🔔 Wyłącz Nie przeszkadzać (DND)' : '🔕 Włącz Nie przeszkadzać (DND)';
    const menu = Menu.buildFromTemplate([
      {
        label: mainWindow && mainWindow.isVisible() ? 'Ukryj okno' : 'Pokaż CommHub',
        click: () => controlWindow({ action: 'toggle' })
      },
      {
        label: totalUnread > 0 ? `💬 Otwórz ostatnią wiadomość (${totalUnread})` : '💬 Otwórz ostatnią wiadomość',
        click: () => openLatest()
      },
      {
        label: '✅ Oznacz wszystko jako przeczytane',
        click: () => markAllRead({})
      },
      { type: 'separator' },
      ...enabledList.map((svc) => {
        const cnt = unreadByService.get(svc.id) || 0;
        return {
          label: cnt > 0 ? `${svc.name} (${cnt})` : svc.name,
          click: () => openService({ service: svc.id, openUnread: cnt > 0 })
        };
      }),
      { type: 'separator' },
      {
        label: dndLabel,
        click: () => setDnd({ enabled: 'toggle' })
      },
      {
        label: '🔄 Przeładuj wszystkie komunikatory',
        click: () => {
          for (const wc of webviewContentsByService.values()) {
            if (wc && !wc.isDestroyed()) wc.reload();
          }
        }
      },
      { type: 'separator' },
      {
        label: '❌ Zakończ CommHub',
        click: () => {
          isQuitting = true;
          app.quit();
        }
      }
    ]);
    tray.setContextMenu(menu);
  } catch (err) {
    console.warn('[CommHub] Tray update failed:', err && err.message ? err.message : err);
  }
}

function createTray() {
  if (process.env.COMMHUB_NO_TRAY === '1') {
    console.log('[CommHub] System tray skipped (COMMHUB_NO_TRAY=1)');
    return;
  }
  try {
    normalTrayIcon = nativeImage.createFromPath(ICON_PATH);
    unreadTrayIcon = nativeImage.createFromPath(ICON_UNREAD_PATH);
    tray = new Tray(normalTrayIcon);
    tray.on('click', () => {
      controlWindow({ action: 'toggle' });
    });
    updateTrayAppearance(getPublicState());
  } catch (err) {
    console.warn('[CommHub] Tray unavailable:', err && err.message ? err.message : err);
    tray = null;
  }
}

function createMainWindow(startHidden) {
  for (const svc of appConfig.services) {
    configureSessionPermissions(`persist:${svc.id}`);
  }

  let winWidth = 1280;
  let winHeight = 840;
  if (IS_FOREGROUND_APP) {
    let wa = { width: 1280, height: 800 };
    try {
      const primary = screen.getPrimaryDisplay();
      if (primary && primary.workAreaSize && primary.workAreaSize.width > 0) {
        wa = primary.workAreaSize;
      }
    } catch {}
    winWidth = Math.min(1280, wa.width);
    winHeight = Math.min(800, wa.height);
  }

  mainWindow = new BrowserWindow({
    width: winWidth,
    height: winHeight,
    minWidth: 640,
    minHeight: 480,
    show: IS_FOREGROUND_APP ? true : !startHidden,
    paintWhenInitiallyHidden: true,
    title: 'CommHub — Messenger & WhatsApp',
    icon: ICON_PATH,
    backgroundColor: '#1e1e2e',
    autoHideMenuBar: true,
    webPreferences: {
      preload: PRELOAD_SHELL_PATH,
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: true,
      backgroundThrottling: false,
      spellcheck: Boolean(sanitizeSpellcheck(appConfig.spellcheck).enabled)
    }
  });

  if (IS_FOREGROUND_APP) {
    try {
      mainWindow.maximize();
    } catch {}
  }

  mainWindow.webContents.on('will-attach-webview', (_event, webPreferences) => {
    webPreferences.preload = PRELOAD_SERVICE_PATH;
    webPreferences.backgroundThrottling = false;
    webPreferences.spellcheck = Boolean(sanitizeSpellcheck(appConfig.spellcheck).enabled);
  });
  attachSpellcheckContextMenu(mainWindow.webContents);

  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));

  mainWindow.on('close', (e) => {
    if (!IS_FOREGROUND_APP && !isQuitting && appConfig.closeToTray) {
      e.preventDefault();
      hideWindow();
      return;
    }
    if (IS_FOREGROUND_APP) {
      isQuitting = true;
    }
  });

  mainWindow.on('focus', () => pushStateToClients(true));
  mainWindow.on('blur', () => pushStateToClients(true));
  mainWindow.on('show', () => pushStateToClients(true));
  mainWindow.on('hide', () => pushStateToClients(true));
  mainWindow.on('minimize', () => pushStateToClients(true));
  mainWindow.on('restore', () => pushStateToClients(true));
}

function registerIpcHandlers() {
  ipcMain.on('service:identify-sync', (event) => {
    const wcId = event.sender.id;
    const svc = serviceByWebContentsId.get(wcId);
    if (svc) {
      registerWebContentsForService(svc, event.sender);
      event.returnValue = { ...svc, lowPower: computeEffectiveLowPower(), voiceActive: isServiceInActiveVoiceOrCall(svc.id) };
      return;
    }
    const senderSession = event.sender.session;
    const bySession = appConfig.services.find(
      (s) => senderSession === session.fromPartition(`persist:${s.id}`)
    );
    if (bySession) {
      registerWebContentsForService(bySession, event.sender);
      event.returnValue = { ...bySession, lowPower: computeEffectiveLowPower(), voiceActive: isServiceInActiveVoiceOrCall(bySession.id) };
      return;
    }
    // Fallback by current URL
    const currentUrl = event.sender.getURL() || '';
    const found = appConfig.services.find((s) => currentUrl.includes(new URL(s.url).hostname)) || {
      id: 'unknown',
      name: 'Service',
      type: 'generic',
      url: currentUrl
    };
    event.returnValue = { ...found, lowPower: computeEffectiveLowPower(), voiceActive: isServiceInActiveVoiceOrCall(found.id) };
  });

  ipcMain.on('service:notification', (_event, payload) => {
    handleIncomingServiceNotification(payload);
  });

  ipcMain.on('service:state', (_event, payload) => {
    handleServiceStateScrape(payload);
  });

  ipcMain.on('service:call-state', (_event, payload) => {
    if (payload && payload.service) {
      handleServiceCallUpdate(payload.service, payload.incomingCall || null);
    }
  });

  ipcMain.on('service:call-log', (_event, info) => {
    if (info) {
      recordCallLog('renderer', info);
    }
  });

  ipcMain.on('service:gamescope-share-ended', () => {
    stopGamescopeShare('renderer-track-ended');
  });

  ipcMain.on('service:command-result', (_event, payload) => {
    if (!payload || !payload.requestId) return;
    const pending = pendingServiceRequests.get(payload.requestId);
    if (!pending) return;
    clearTimeout(pending.timer);
    pendingServiceRequests.delete(payload.requestId);
    pending.resolve(payload.result || { ok: false, error: 'Brak wyniku' });
  });

  ipcMain.handle('service:trusted-type-and-send', async (event, { text, pressEnter = true } = {}) => {
    const wc = event.sender;
    if (!wc || wc.isDestroyed()) return false;
    try {
      const msg = String(text || '');
      wc.focus();
      await new Promise((r) => setTimeout(r, 40));
      if (msg) {
        await wc.insertText(msg);
      }
      if (pressEnter) {
        await new Promise((r) => setTimeout(r, 60));
        wc.sendInputEvent({ type: 'keyDown', keyCode: 'Return' });
        wc.sendInputEvent({ type: 'char', keyCode: '\r' });
        wc.sendInputEvent({ type: 'keyUp', keyCode: 'Return' });
      }
      return true;
    } catch {
      return false;
    }
  });

  ipcMain.handle('service:trusted-paste-image', async (event) => {
    const wc = event.sender;
    if (!wc || wc.isDestroyed()) return false;
    try {
      wc.focus();
      await new Promise((r) => setTimeout(r, 40));
      wc.paste();
      await new Promise((r) => setTimeout(r, 80));
      return true;
    } catch {
      return false;
    }
  });

  ipcMain.handle('call-toast:action', (_event, { action } = {}) => {
    return callAction({ action });
  });

  ipcMain.handle('service:trusted-click', async (event, { x, y } = {}) => {
    const wc = event.sender;
    if (!wc || wc.isDestroyed()) return false;
    const px = Number(x);
    const py = Number(y);
    if (!Number.isFinite(px) || !Number.isFinite(py) || px < 0 || py < 0) return false;
    try {
      const activeWc = webviewContentsByService.get(activeServiceId);
      const hostVisible = Boolean(mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible() && !mainWindow.isMinimized());
      if (hostVisible && activeWc && activeWc === wc) {
        const box = await mainWindow.webContents.executeJavaScript(`
          (function() {
            const wv = document.querySelector('.service-webview-wrap.active webview');
            if (!wv) return null;
            try { wv.focus(); } catch {}
            const r = wv.getBoundingClientRect();
            return { left: r.left, top: r.top, maxW: window.innerWidth, maxH: window.innerHeight };
          })();
        `);
        if (box && box.maxW > 0 && box.maxH > 0) {
          const wx = Math.max(0, Math.min(Math.round(box.maxW - 1), Math.round(box.left + px)));
          const wy = Math.max(0, Math.min(Math.round(box.maxH - 1), Math.round(box.top + py)));
          mainWindow.webContents.focus();
          mainWindow.webContents.sendInputEvent({ type: 'mouseMove', x: wx, y: wy });
          mainWindow.webContents.sendInputEvent({ type: 'mouseDown', x: wx, y: wy, button: 'left', clickCount: 1 });
          await new Promise((r) => setTimeout(r, 30));
          mainWindow.webContents.sendInputEvent({ type: 'mouseUp', x: wx, y: wy, button: 'left', clickCount: 1 });
          return true;
        }
      }
      wc.focus();
      const ix = Math.round(px);
      const iy = Math.round(py);
      wc.sendInputEvent({ type: 'mouseMove', x: ix, y: iy });
      wc.sendInputEvent({ type: 'mouseDown', x: ix, y: iy, button: 'left', clickCount: 1 });
      await new Promise((r) => setTimeout(r, 30));
      wc.sendInputEvent({ type: 'mouseUp', x: ix, y: iy, button: 'left', clickCount: 1 });
      return true;
    } catch {
      return false;
    }
  });

  ipcMain.handle('service:teams-shortcut', async (event, { action } = {}) => {
    const wc = event.sender;
    if (!wc || wc.isDestroyed()) return false;
    const keyMap = { mute: 'm', camera: 'o', hand: 'k', leave: 'h' };
    const k = keyMap[String(action || '').toLowerCase()];
    if (!k) return false;
    try {
      wc.focus();
      wc.sendInputEvent({ type: 'keyDown', keyCode: k, modifiers: ['control', 'shift'] });
      await new Promise((r) => setTimeout(r, 25));
      wc.sendInputEvent({ type: 'keyUp', keyCode: k, modifiers: ['control', 'shift'] });
      return true;
    } catch {
      return false;
    }
  });

  ipcMain.handle('service:discord-quick-switch', async (event, { text } = {}) => {
    const wc = event.sender;
    if (!wc || wc.isDestroyed()) return false;
    try {
      wc.focus();
      wc.sendInputEvent({ type: 'keyDown', keyCode: 'k', modifiers: ['control'] });
      await new Promise((r) => setTimeout(r, 25));
      wc.sendInputEvent({ type: 'keyUp', keyCode: 'k', modifiers: ['control'] });
      await new Promise((r) => setTimeout(r, 220));
      if (text) {
        await wc.insertText(String(text));
      }
      return true;
    } catch {
      return false;
    }
  });

  ipcMain.handle('shell:share-picker-select', async (_event, { sourceId } = {}) => {
    const cb = pendingDisplayMediaCallback;
    pendingDisplayMediaCallback = null;
    if (!cb) return false;
    try {
      const allSources = await desktopCapturer.getSources({
        types: ['window', 'screen'],
        thumbnailSize: { width: 1, height: 1 }
      });
      const chosen = allSources.find((s) => s.id === sourceId);
      if (chosen) {
        discordRuntimeState.streamingSource = chosen.name || '';
        cb({ video: chosen });
        pushStateToClients();
        return true;
      }
    } catch {}
    try { cb({}); } catch {}
    return false;
  });

  ipcMain.handle('shell:share-picker-cancel', () => {
    const cb = pendingDisplayMediaCallback;
    pendingDisplayMediaCallback = null;
    if (cb) {
      try { cb({}); } catch {}
    }
    return true;
  });

  ipcMain.handle('service:trusted-clear-and-type', async (event, { text } = {}) => {
    const wc = event.sender;
    if (!wc || wc.isDestroyed()) return false;
    try {
      wc.focus();
      wc.sendInputEvent({ type: 'keyDown', keyCode: 'a', modifiers: ['control'] });
      wc.sendInputEvent({ type: 'keyUp', keyCode: 'a', modifiers: ['control'] });
      wc.sendInputEvent({ type: 'keyDown', keyCode: 'Backspace' });
      wc.sendInputEvent({ type: 'keyUp', keyCode: 'Backspace' });
      await new Promise((r) => setTimeout(r, 40));
      if (text) {
        await wc.insertText(String(text));
      }
      return true;
    } catch {
      return false;
    }
  });

  ipcMain.handle('shell:register-webview', (_event, { serviceId, webContentsId }) => {
    const svc = appConfig.services.find((s) => s.id === serviceId);
    if (!svc) return false;
    const allWebContents = require('electron').webContents;
    const wc = allWebContents.fromId(webContentsId);
    if (!wc) return false;
    const isNew = webviewContentsByService.get(serviceId) !== wc;
    registerWebContentsForService(svc, wc);
    if (isNew) {
      wc.setUserAgent(CLEAN_USER_AGENT);
      attachWebviewResilience(serviceId, wc);
      startServiceWarmup(serviceId, wc, 90000);
    }
    pushStateToClients();
    return true;
  });

  ipcMain.handle('shell:get-initial-data', () => ({
    state: getPublicState(),
    apiToken: appConfig.apiToken || '',
    preloadServicePath: PRELOAD_SERVICE_PATH,
    isForegroundApp: IS_FOREGROUND_APP,
    isLowPower: IS_LOW_POWER
  }));

  ipcMain.handle('shell:generate-api-token', () => generateApiToken());

  function isMainWindowActiveForInput() {
    return Boolean(
      mainWindow &&
      !mainWindow.isDestroyed() &&
      mainWindow.isVisible() &&
      !mainWindow.isMinimized() &&
      mainWindow.isFocused()
    );
  }

  ipcMain.handle('shell:webview-scroll', (_e, { serviceId, deltaX = 0, deltaY = 0 } = {}) => {
    if (!isMainWindowActiveForInput()) return false;
    const wc = webviewContentsByService.get(serviceId || activeServiceId);
    if (!wc || wc.isDestroyed()) return false;
    try {
      wc.sendInputEvent({
        type: 'mouseWheel',
        x: 420,
        y: 360,
        deltaX: Math.round(Number(deltaX) || 0),
        deltaY: Math.round(Number(deltaY) || 0),
        canScroll: true
      });
      return true;
    } catch {
      return false;
    }
  });

  const ALLOWED_NAV_KEYS = new Set(['Up', 'Down', 'Left', 'Right', 'Return', 'Escape', 'Tab', 'PageUp', 'PageDown']);
  ipcMain.handle('shell:webview-key', async (_e, { serviceId, keyCode } = {}) => {
    if (!isMainWindowActiveForInput()) return false;
    const k = String(keyCode || '');
    if (!ALLOWED_NAV_KEYS.has(k)) return false;
    const wc = webviewContentsByService.get(serviceId || activeServiceId);
    if (!wc || wc.isDestroyed()) return false;
    try {
      wc.focus();
      wc.sendInputEvent({ type: 'keyDown', keyCode: k });
      await new Promise((r) => setTimeout(r, 25));
      wc.sendInputEvent({ type: 'keyUp', keyCode: k });
      return true;
    } catch {
      return false;
    }
  });

  let lastVirtualKeyboardTs = 0;

  function isSteamKeyboardEnvironment() {
    return Boolean(
      IS_FOREGROUND_APP ||
      currentSessionMode === 'gaming' ||
      process.env.SteamGamepadUI === '1'
    );
  }

  function openSteamVirtualKeyboard({ manual = false } = {}) {
    if (!isMainWindowActiveForInput()) return false;
    if (!isSteamKeyboardEnvironment()) return false;
    const now = Date.now();
    if (!manual && now - lastVirtualKeyboardTs < 650) return false;
    lastVirtualKeyboardTs = now;
    shell.openExternal('steam://open/keyboard').catch(() => {});
    return true;
  }

  ipcMain.handle('shell:is-text-input-focused', async (_e, { serviceId } = {}) => {
    if (!isMainWindowActiveForInput()) return false;
    const wc = webviewContentsByService.get(serviceId || activeServiceId);
    if (!wc || wc.isDestroyed()) return false;
    const res = await sendServiceCommandAndWait(wc, { action: 'is-text-input-focused' }, 350);
    return Boolean(res && res.ok && res.focused);
  });

  ipcMain.handle('shell:focus-composer', (_e, { serviceId } = {}) => {
    if (!isMainWindowActiveForInput()) return false;
    const wc = webviewContentsByService.get(serviceId || activeServiceId);
    if (!wc || wc.isDestroyed()) return false;
    try {
      wc.focus();
      wc.send('service:command', { action: 'focus-composer' });
      return true;
    } catch {
      return false;
    }
  });

  ipcMain.handle('shell:open-virtual-keyboard', (_e, opts = {}) => {
    return openSteamVirtualKeyboard(opts || {});
  });

  ipcMain.handle('shell:webview-nav', async (_e, { serviceId, op = 'enter', dir = '', deltaY = 0 } = {}) => {
    if (!isMainWindowActiveForInput()) return { ok: false, inactive: true };
    const wc = webviewContentsByService.get(serviceId || activeServiceId);
    if (!wc || wc.isDestroyed()) return { ok: false, error: 'Webview not ready' };
    keepWebContentsResponsive(serviceId || activeServiceId, wc, 8000);
    return sendServiceCommandAndWait(wc, { action: 'webview-nav', op, dir, deltaY }, 500);
  });

  ipcMain.handle('shell:virtual-mouse', async (_e, { action = 'move', x = 0, y = 0, deltaY = 0, targetWebviewRect = null, serviceId = '' } = {}) => {
    if (!isMainWindowActiveForInput()) return false;
    const shellWc = mainWindow.webContents;
    if (!shellWc || shellWc.isDestroyed()) return false;
    let maxW = 1280;
    let maxH = 800;
    try {
      const sz = mainWindow.getContentSize();
      if (Array.isArray(sz) && sz[0] > 0 && sz[1] > 0) {
        maxW = sz[0];
        maxH = sz[1];
      }
    } catch {}
    const px = Math.max(0, Math.min(maxW - 1, Math.round(Number(x) || 0)));
    const py = Math.max(0, Math.min(maxH - 1, Math.round(Number(y) || 0)));

    let targetWc = shellWc;
    let tx = px;
    let ty = py;
    let isGuest = false;
    if (
      targetWebviewRect &&
      typeof targetWebviewRect === 'object' &&
      Number.isFinite(targetWebviewRect.left) &&
      Number.isFinite(targetWebviewRect.top)
    ) {
      const guestWc = webviewContentsByService.get(serviceId || activeServiceId);
      if (guestWc && !guestWc.isDestroyed()) {
        targetWc = guestWc;
        tx = Math.max(0, Math.round(px - targetWebviewRect.left));
        ty = Math.max(0, Math.round(py - targetWebviewRect.top));
        isGuest = true;
      }
    }

    try {
      if (action === 'move') {
        targetWc.sendInputEvent({ type: 'mouseMove', x: tx, y: ty });
        return true;
      }
      if (action === 'click') {
        if (isGuest) {
          try { targetWc.focus(); } catch {}
        }
        targetWc.sendInputEvent({ type: 'mouseMove', x: tx, y: ty });
        targetWc.sendInputEvent({ type: 'mouseDown', x: tx, y: ty, button: 'left', clickCount: 1 });
        await new Promise((r) => setTimeout(r, 25));
        targetWc.sendInputEvent({ type: 'mouseUp', x: tx, y: ty, button: 'left', clickCount: 1 });
        return true;
      }
      if (action === 'right-click') {
        if (isGuest) {
          try { targetWc.focus(); } catch {}
        }
        targetWc.sendInputEvent({ type: 'mouseMove', x: tx, y: ty });
        targetWc.sendInputEvent({ type: 'mouseDown', x: tx, y: ty, button: 'right', clickCount: 1 });
        await new Promise((r) => setTimeout(r, 25));
        targetWc.sendInputEvent({ type: 'mouseUp', x: tx, y: ty, button: 'right', clickCount: 1 });
        return true;
      }
      if (action === 'wheel') {
        targetWc.sendInputEvent({
          type: 'mouseWheel',
          x: tx,
          y: ty,
          deltaX: 0,
          deltaY: Math.round(Number(deltaY) || 0),
          canScroll: true
        });
        return true;
      }
      return false;
    } catch {
      return false;
    }
  });

  ipcMain.handle('shell:switch-service', (_e, serviceId) => {
    switchToService(serviceId);
    return getPublicState();
  });

  ipcMain.handle('shell:reload-service', (_e, serviceId) => {
    const wc = webviewContentsByService.get(serviceId);
    if (wc && !wc.isDestroyed()) {
      wc.reload();
    }
    return true;
  });

  ipcMain.handle('shell:go-back', (_e, serviceId) => {
    const wc = webviewContentsByService.get(serviceId);
    if (wc && !wc.isDestroyed() && wc.canGoBack()) {
      wc.goBack();
      return true;
    }
    return false;
  });

  ipcMain.handle('shell:go-home', (_e, serviceId) => {
    const wc = webviewContentsByService.get(serviceId);
    const svc = appConfig.services.find((s) => s.id === serviceId);
    if (wc && !wc.isDestroyed() && svc && svc.url) {
      wc.loadURL(svc.url);
      return true;
    }
    return false;
  });

  ipcMain.handle('shell:open-notification', (_e, id) => openNotification({ id }));
  ipcMain.handle('shell:open-chat', (_e, payload) => openChat(payload));
  ipcMain.handle('shell:clear-notifications', (_e, id) => clearNotifications({ id }));
  ipcMain.handle('shell:mark-all-read', (_e, payload) => markAllRead(payload || {}));
  ipcMain.handle('shell:mark-chat-read', (_e, payload) => markChatReadAction(payload || {}));
  ipcMain.handle('shell:toggle-mute-chat', (_e, payload) => toggleMuteChatAction(payload || {}));
  ipcMain.handle('shell:save-media', async (_e, { key, filename } = {}) => {
    const entry = mediaCache.get(String(key || ''));
    if (!entry || !entry.buffer) {
      return { ok: false, error: 'Plik nie jest już dostępny w pamięci podręcznej.' };
    }
    const ext = entry.mime === 'image/png' ? 'png' : (entry.mime === 'image/webp' ? 'webp' : 'jpg');
    const safeName = String(filename || `commhub-${key}.${ext}`).replace(/[^a-zA-Z0-9._-]+/g, '_');
    try {
      const res = await dialog.showSaveDialog(mainWindow || undefined, {
        title: 'Zapisz zdjęcie z CommHub',
        defaultPath: path.join(os.homedir(), safeName),
        filters: [{ name: 'Obraz', extensions: [ext, 'jpg', 'jpeg', 'png', 'webp'] }]
      });
      if (res.canceled || !res.filePath) {
        return { ok: false, canceled: true };
      }
      fs.writeFileSync(res.filePath, entry.buffer);
      return { ok: true, path: res.filePath };
    } catch (err) {
      return { ok: false, error: err && err.message ? err.message : 'Błąd zapisu pliku' };
    }
  });
  ipcMain.handle('shell:export-config-file', async (_e, { includeToken = false } = {}) => {
    try {
      const res = await dialog.showSaveDialog(mainWindow || undefined, {
        title: 'Eksportuj ustawienia CommHub',
        defaultPath: path.join(os.homedir(), `commhub-backup-${APP_VERSION}.json`),
        filters: [{ name: 'JSON', extensions: ['json'] }]
      });
      if (res.canceled || !res.filePath) return { ok: false, canceled: true };
      const payload = exportPortableConfig(appConfig, { includeToken: Boolean(includeToken) });
      fs.writeFileSync(res.filePath, JSON.stringify(payload, null, 2), 'utf8');
      return { ok: true, path: res.filePath };
    } catch (err) {
      return { ok: false, error: err && err.message ? err.message : 'Błąd eksportu konfiguracji' };
    }
  });
  ipcMain.handle('shell:import-config-file', async () => {
    try {
      const res = await dialog.showOpenDialog(mainWindow || undefined, {
        title: 'Importuj ustawienia CommHub',
        properties: ['openFile'],
        filters: [{ name: 'JSON', extensions: ['json'] }]
      });
      if (res.canceled || !Array.isArray(res.filePaths) || !res.filePaths[0]) {
        return { ok: false, canceled: true };
      }
      const rawText = fs.readFileSync(res.filePaths[0], 'utf8');
      const parsed = JSON.parse(rawText);
      const out = importConfigAction(parsed);
      return { ...out, path: res.filePaths[0] };
    } catch (err) {
      return { ok: false, error: err && err.message ? err.message : 'Błąd importu konfiguracji' };
    }
  });
  ipcMain.handle('shell:toggle-dnd', () => setDnd({ enabled: 'toggle' }));
  ipcMain.handle('shell:spotify-action', (_e, payload) => spotifyAction(payload || {}));
  ipcMain.handle('shell:spotify-state', () => refreshSpotifyState());
  ipcMain.handle('shell:open-spotify-developers', () => {
    return shell.openExternal('https://developer.spotify.com/dashboard').then(() => true).catch(() => false);
  });
  ipcMain.handle('shell:pick-soloist-file', async () => {
    try {
      const res = await dialog.showOpenDialog(mainWindow || undefined, {
        title: 'Wskaż pobrany plik Spotify Soloist (.tar.gz lub binarkę soloist)',
        properties: ['openFile'],
        filters: [
          { name: 'Archiwum Spotify Soloist', extensions: ['gz', 'tgz'] },
          { name: 'Wszystkie pliki', extensions: ['*'] }
        ]
      });
      if (res.canceled || !Array.isArray(res.filePaths) || !res.filePaths[0]) {
        return { ok: false, canceled: true };
      }
      return await spotifyAction({ action: 'soloist_import_file', filePath: res.filePaths[0] });
    } catch (err) {
      return { ok: false, error: err && err.message ? err.message : 'Błąd wyboru pliku' };
    }
  });
  ipcMain.handle('shell:hide-to-tray', () => hideWindow());
  ipcMain.handle('shell:quit-app', () => {
    isQuitting = true;
    app.quit();
  });
  ipcMain.handle('shell:copy-text', (_e, text) => {
    clipboard.writeText(String(text || ''));
    return true;
  });

  ipcMain.handle('shell:update-settings', async (_e, patch) => {
    const prevPort = appConfig.apiPort;
    const prevHost = appConfig.apiHost;
    appConfig = saveConfig({
      ...appConfig,
      apiHost: patch.apiHost !== undefined ? sanitizeHost(patch.apiHost, appConfig.apiHost) : appConfig.apiHost,
      apiPort: patch.apiPort !== undefined ? sanitizePort(patch.apiPort, appConfig.apiPort) : appConfig.apiPort,
      apiToken: patch.apiToken !== undefined ? sanitizeApiToken(patch.apiToken, appConfig.apiToken) : appConfig.apiToken,
      updateRepo: patch.updateRepo !== undefined ? sanitizeUpdateRepo(patch.updateRepo, appConfig.updateRepo) : appConfig.updateRepo,
      powerProfile: patch.powerProfile !== undefined ? sanitizePowerProfile(patch.powerProfile, appConfig.powerProfile) : appConfig.powerProfile,
      notificationProfile: patch.notificationProfile !== undefined ? sanitizeNotificationProfile(patch.notificationProfile, appConfig.notificationProfile) : appConfig.notificationProfile,
      dndSchedule: patch.dndSchedule !== undefined ? sanitizeDndSchedule({ ...appConfig.dndSchedule, ...patch.dndSchedule }) : appConfig.dndSchedule,
      notificationSounds: patch.notificationSounds !== undefined ? sanitizeNotificationSounds({
        ...appConfig.notificationSounds,
        ...patch.notificationSounds,
        byService: {
          ...(appConfig.notificationSounds && appConfig.notificationSounds.byService),
          ...(patch.notificationSounds && patch.notificationSounds.byService)
        }
      }) : appConfig.notificationSounds,
      hotkeys: patch.hotkeys !== undefined ? sanitizeHotkeys({ ...appConfig.hotkeys, ...patch.hotkeys }) : appConfig.hotkeys,
      spellcheck: patch.spellcheck !== undefined ? sanitizeSpellcheck({ ...appConfig.spellcheck, ...patch.spellcheck }) : appConfig.spellcheck,
      spotifyMode: patch.spotifyMode !== undefined ? sanitizeSpotifyMode(patch.spotifyMode, appConfig.spotifyMode) : appConfig.spotifyMode,
      dnd: patch.dnd !== undefined ? Boolean(patch.dnd) : appConfig.dnd,
      suppressWhenFocused: patch.suppressWhenFocused !== undefined ? Boolean(patch.suppressWhenFocused) : appConfig.suppressWhenFocused,
      startHidden: patch.startHidden !== undefined ? Boolean(patch.startHidden) : appConfig.startHidden,
      closeToTray: patch.closeToTray !== undefined ? Boolean(patch.closeToTray) : appConfig.closeToTray
    });
    if (patch.powerProfile !== undefined) {
      applyPowerModeToAllServices();
    }
    if (patch.hotkeys !== undefined) {
      registerGlobalHotkeys();
    }
    if (patch.spellcheck !== undefined) {
      applySpellcheckToAllSessions();
    }
    if (appConfig.apiPort !== prevPort || appConfig.apiHost !== prevHost) {
      if (apiServer) {
        await apiServer.stop();
        await apiServer.start(appConfig.apiHost, appConfig.apiPort);
      }
    }
    pushStateToClients();
    return getPublicState();
  });

  ipcMain.handle('shell:check-updates', () => checkForUpdates({
    currentVersion: APP_VERSION,
    repo: appConfig.updateRepo
  }));

  ipcMain.handle('shell:get-update-status', () => getUpdateStatus());

  ipcMain.handle('shell:apply-update', (_e, opts) => applyUpdate({
    target: (opts && opts.target) || 'commhub',
    currentVersion: APP_VERSION,
    repo: sanitizeUpdateRepo((opts && opts.repo) || appConfig.updateRepo, appConfig.updateRepo),
    branch: (opts && opts.branch) || '',
    sudoPassword: (opts && typeof opts.sudoPassword === 'string') ? opts.sudoPassword : ''
  }));

  ipcMain.handle('shell:toggle-service', async (_e, { serviceId, enabled, mode }) => {
    await toggleServiceAction({ serviceId, enabled, mode });
    return getPublicState();
  });

  ipcMain.handle('shell:add-custom-service', (_e, service) => {
    const res = addCustomService(appConfig, service);
    appConfig = saveConfig(res.config);
    configureSessionPermissions(`persist:${res.service.id}`);
    activeServiceId = res.service.id;
    pushStateToClients();
    return getPublicState();
  });

  ipcMain.handle('shell:remove-custom-service', (_e, serviceId) => {
    appConfig = saveConfig(removeCustomService(appConfig, serviceId));
    webviewContentsByService.delete(serviceId);
    cleanupDisabledServiceRuntime(serviceId);
    pushStateToClients();
    return getPublicState();
  });
}

app.on('second-instance', () => {
  refreshSessionMode();
  bringToFront();
});

let didFlushBeforeQuit = false;
let shutdownInProgress = false;

async function shutdownCleanly(timeoutMs = 2500) {
  if (shutdownInProgress) return;
  shutdownInProgress = true;
  stopSpotifyPollTimer();
  stopGamescopeShare('app-shutdown');
  if (pendingDisplayMediaCallback) {
    const cb = pendingDisplayMediaCallback;
    pendingDisplayMediaCallback = null;
    try { cb({}); } catch {}
  }
  if (callToastWindow && !callToastWindow.isDestroyed()) {
    try { callToastWindow.destroy(); } catch {}
    callToastWindow = null;
  }
  const tasks = [flushAllSessions()];
  if (apiServer) {
    tasks.push(apiServer.stop().catch(() => {}));
  }
  await Promise.race([
    Promise.allSettled(tasks),
    new Promise((resolve) => setTimeout(resolve, timeoutMs))
  ]);
}

function handleTerminationSignal(sig) {
  if (isQuitting && didFlushBeforeQuit) return;
  console.log(`[CommHub] Received ${sig}, flushing sessions before exit...`);
  isQuitting = true;
  app.quit();
  const fallback = setTimeout(() => {
    flushAllSessions().finally(() => process.exit(0));
  }, 4000);
  if (typeof fallback.unref === 'function') fallback.unref();
}

process.on('SIGTERM', () => handleTerminationSignal('SIGTERM'));
process.on('SIGINT', () => handleTerminationSignal('SIGINT'));

app.on('before-quit', (e) => {
  isQuitting = true;
  if (!didFlushBeforeQuit) {
    e.preventDefault();
    shutdownCleanly(2500).finally(() => {
      didFlushBeforeQuit = true;
      app.quit();
    });
  }
});

app.on('window-all-closed', () => {
  if (isQuitting) {
    app.quit();
  }
});

app.on('will-quit', () => {
  try {
    if (globalShortcut) globalShortcut.unregisterAll();
  } catch {}
});

app.whenReady().then(async () => {
  app.setAppUserModelId('com.commhub.app');
  bootInfo = {
    version: APP_VERSION,
    pid: process.pid,
    isLowPower: IS_LOW_POWER,
    isForegroundApp: IS_FOREGROUND_APP,
    userData: app.getPath('userData'),
    passwordStoreSwitch: app.commandLine.getSwitchValue('password-store') || '',
    display: process.env.DISPLAY || '',
    xdgConfigHome: process.env.XDG_CONFIG_HOME || '',
    sessionMode: currentSessionMode,
    enabledServices: getEnabledServices().map((s) => s.id)
  };
  diagnostics.logEvent('boot', '', 'startup', bootInfo);
  applySpellcheckToAllSessions();
  ensurePolishDictionaryAsync().catch(() => {});
  refreshSpotifyState().catch(() => {});
  startSpotifyPollTimer();
  setupWebviewHooks();
  registerIpcHandlers();

  apiServer = createApiServer({
    getState: getPublicState,
    getApiToken: () => appConfig.apiToken,
    avatarCache,
    mediaCache,
    actions: {
      openLatest,
      openNotification,
      openChat,
      getChatMessages,
      sendChatMessage,
      sendChatImage,
      toggleServiceAction,
      wakeService,
      openService,
      teamsAction,
      discordAction,
      getDiscordCatalog,
      getDiscordLive: getDiscordLiveState,
      toggleFavoriteVoiceChannel: toggleFavoriteVoiceChannelAction,
      listShareSources,
      controlWindow,
      setDnd,
      clearNotifications,
      markAllRead,
      markChatRead: markChatReadAction,
      toggleMuteChat: toggleMuteChatAction,
      setNotificationPolicy: setNotificationPolicyAction,
      getRecentMedia: getRecentMediaAction,
      exportConfig: exportConfigAction,
      importConfig: importConfigAction,
      callAction,
      testIncomingCall,
      getCallDebug,
      getServiceDiagnostics,
      checkUpdates: () => checkForUpdates({
        currentVersion: APP_VERSION,
        repo: appConfig.updateRepo
      }),
      getUpdateStatus: () => getUpdateStatus(),
      applyUpdate: (opts) => applyUpdate({
        target: (opts && opts.target) || 'commhub',
        currentVersion: APP_VERSION,
        repo: sanitizeUpdateRepo((opts && opts.repo) || appConfig.updateRepo, appConfig.updateRepo),
        branch: (opts && opts.branch) || ''
      }),
      setPowerProfile: setPowerProfileAction,
      getAudioMix: getAudioMixAction,
      setAudioMix: setAudioMixAction,
      spellcheckText: spellcheckTextAction,
      addSpellcheckWord: ({ word } = {}) => addCustomSpellcheckWord(word),
      getSpotifyState: () => refreshSpotifyState(),
      spotifyAction
    }
  });

  try {
    await apiServer.start(appConfig.apiHost, appConfig.apiPort);
    console.log(`[CommHub] API listening on http://${appConfig.apiHost}:${appConfig.apiPort}`);
  } catch (err) {
    console.error('[CommHub] Failed to start API server:', err.message);
  }

  const cliHidden = process.argv.includes('--hidden') || process.argv.includes('--minimized');
  createMainWindow(IS_FOREGROUND_APP ? false : (cliHidden || appConfig.startHidden));
  createTray();
  registerGlobalHotkeys();
  if (!IS_LOW_POWER) {
    setInterval(refreshDetectedGame, 10000);
    setTimeout(refreshDetectedGame, 4000);
  }
  setInterval(() => {
    flushAllSessions().catch(() => {});
  }, 60 * 1000);
  const refreshAcPowerState = (overrideAc) => {
    const nextAc = typeof overrideAc === 'boolean' ? overrideAc : detectOnAcPower();
    if (nextAc !== onAcPower) {
      onAcPower = nextAc;
      diagnostics.logEvent('power', '', 'ac-change', getPowerState());
      applyPowerModeToAllServices();
      pushStateToClients(true);
    }
  };
  onAcPower = detectOnAcPower();
  try {
    if (powerMonitor && typeof powerMonitor.on === 'function') {
      powerMonitor.on('on-ac', () => refreshAcPowerState(true));
      powerMonitor.on('on-battery', () => refreshAcPowerState(false));
      powerMonitor.on('suspend', () => {
        diagnostics.logEvent('power', '', 'suspend', {});
        flushAllSessions().catch(() => {});
      });
      powerMonitor.on('resume', () => {
        diagnostics.logEvent('power', '', 'resume', {});
        refreshAcPowerState();
        refreshSessionMode();
        for (const [sid, wc] of webviewContentsByService.entries()) {
          if (!wc || wc.isDestroyed()) continue;
          const svc = appConfig.services.find((s) => s.id === sid);
          if (!svc || !isServiceEnabledForMode(svc)) continue;
          keepWebContentsResponsive(sid, wc, 25000);
          const kickT = setTimeout(() => {
            if (!wc.isDestroyed()) {
              try { wc.send('service:command', { action: 'scrape-now' }); } catch {}
            }
          }, 3000);
          if (typeof kickT.unref === 'function') kickT.unref();
          const recT = setTimeout(() => {
            if (wc.isDestroyed()) return;
            const curSvc = appConfig.services.find((s) => s.id === sid);
            if (!curSvc || !isServiceEnabledForMode(curSvc)) return;
            const last = lastScrapeByService.get(sid);
            const ageMs = last ? (Date.now() - last.ts) : Infinity;
            const stuck = !loggedInByService.get(sid) && !authRequiredByService.get(sid);
            if (stuck || ageMs > 45000) {
              diagnostics.logEvent('power', sid, 'resume-recover', { ageMs: Number.isFinite(ageMs) ? Math.round(ageMs) : -1, stuck });
              startServiceWarmup(sid, wc, 60000);
              try { wc.reload(); } catch {}
            }
          }, 10000);
          if (typeof recT.unref === 'function') recT.unref();
        }
      });
    }
  } catch {}
  const acPollTimer = setInterval(() => refreshAcPowerState(), 15000);
  if (typeof acPollTimer.unref === 'function') acPollTimer.unref();
  const scheduleTickTimer = setInterval(() => pushStateToClients(), 60 * 1000);
  if (typeof scheduleTickTimer.unref === 'function') scheduleTickTimer.unref();
  if (IS_LOW_POWER) {
    const modePollTimer = setInterval(refreshSessionMode, 5000);
    if (typeof modePollTimer.unref === 'function') modePollTimer.unref();
  }

  let lastSeenCallId = null;
  setInterval(() => {
    const curr = callManager.getActiveCall();
    const currId = curr ? curr.id : null;
    if (lastSeenCallId && !currId) {
      applyPowerModeToAllServices();
      syncCallToastWindow(null);
      if (apiServer) apiServer.broadcastEvent('call_ended', { expired: true });
      pushStateToClients();
    }
    lastSeenCallId = currId;
  }, 1000);
});
