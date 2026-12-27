'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const {
  sanitizeNotificationProfile,
  sanitizeDndSchedule,
  sanitizeNotificationSounds,
  sanitizeMutedChats,
  buildMutedChatKey
} = require('./notifications-policy');

const DEFAULT_HOTKEYS = {
  enabled: true,
  toggleWindow: 'CommandOrControl+Alt+M',
  discordMute: 'CommandOrControl+Alt+Shift+M',
  discordDeafen: 'CommandOrControl+Alt+Shift+D',
  toggleDnd: 'CommandOrControl+Alt+Shift+N'
};

const DEFAULT_SPELLCHECK = {
  enabled: true,
  languages: ['pl', 'en-US'],
  customWords: []
};

function sanitizeSpellcheck(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const enabled = src.enabled !== undefined ? Boolean(src.enabled) : DEFAULT_SPELLCHECK.enabled;
  let languages = Array.isArray(src.languages)
    ? src.languages
        .map((l) => String(l || '').trim())
        .filter((l) => l === 'pl' || l === 'pl-PL' || l === 'en-US' || l === 'en-GB')
        .map((l) => (l === 'pl-PL' ? 'pl' : l === 'en-GB' ? 'en-US' : l))
    : [...DEFAULT_SPELLCHECK.languages];
  languages = Array.from(new Set(languages));
  if (languages.length === 0) {
    languages = [...DEFAULT_SPELLCHECK.languages];
  }
  const seen = new Set();
  const customWords = [];
  if (Array.isArray(src.customWords)) {
    for (const w of src.customWords) {
      const clean = String(w || '').trim().slice(0, 48);
      if (!clean) continue;
      const key = clean.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      customWords.push(clean);
      if (customWords.length >= 500) break;
    }
  }
  return { enabled, languages, customWords };
}

function sanitizeHotkeyAccel(val, fallback) {
  if (typeof val !== 'string') return fallback;
  const trimmed = val.trim().slice(0, 64);
  return trimmed || '';
}

function sanitizeHotkeys(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  return {
    enabled: src.enabled !== undefined ? Boolean(src.enabled) : DEFAULT_HOTKEYS.enabled,
    toggleWindow: src.toggleWindow !== undefined ? sanitizeHotkeyAccel(src.toggleWindow, DEFAULT_HOTKEYS.toggleWindow) : DEFAULT_HOTKEYS.toggleWindow,
    discordMute: src.discordMute !== undefined ? sanitizeHotkeyAccel(src.discordMute, DEFAULT_HOTKEYS.discordMute) : DEFAULT_HOTKEYS.discordMute,
    discordDeafen: src.discordDeafen !== undefined ? sanitizeHotkeyAccel(src.discordDeafen, DEFAULT_HOTKEYS.discordDeafen) : DEFAULT_HOTKEYS.discordDeafen,
    toggleDnd: src.toggleDnd !== undefined ? sanitizeHotkeyAccel(src.toggleDnd, DEFAULT_HOTKEYS.toggleDnd) : DEFAULT_HOTKEYS.toggleDnd
  };
}

function sanitizeVoiceChannelRef(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const id = String(raw.id || raw.channelId || '').trim().slice(0, 48);
  const guildId = String(raw.guildId || '').trim().slice(0, 48);
  const name = String(raw.name || raw.channelName || '').trim().slice(0, 80);
  const guildName = String(raw.guildName || '').trim().slice(0, 80);
  if (!id || !guildId || !name) return null;
  return { id, guildId, guildName, name };
}

function sanitizeFavoriteVoiceChannels(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  const seen = new Set();
  for (const item of raw) {
    const ref = sanitizeVoiceChannelRef(item);
    if (!ref) continue;
    const key = `${ref.guildId}:${ref.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(ref);
    if (out.length >= 4) break;
  }
  return out;
}

const CONFIG_DIR = path.join(os.homedir(), '.config', 'commhub');
const CONFIG_PATH = path.join(CONFIG_DIR, 'config.json');

const DEFAULT_SERVICES = [
  {
    id: 'messenger',
    name: 'Messenger',
    url: 'https://www.messenger.com',
    type: 'messenger',
    color: '#0084FF',
    enabled: true,
    builtin: true
  },
  {
    id: 'whatsapp',
    name: 'WhatsApp',
    url: 'https://web.whatsapp.com',
    type: 'whatsapp',
    color: '#25D366',
    enabled: true,
    builtin: true
  },
  {
    id: 'teams',
    name: 'MS Teams',
    url: 'https://teams.microsoft.com/v2/',
    type: 'teams',
    color: '#6264A7',
    enabled: true,
    builtin: true
  },
  {
    id: 'telegram',
    name: 'Telegram',
    url: 'https://web.telegram.org/a/',
    type: 'generic',
    color: '#26A5E4',
    enabled: false,
    builtin: true
  },
  {
    id: 'discord',
    name: 'Discord',
    url: 'https://discord.com/app',
    type: 'discord',
    color: '#5865F2',
    enabled: true,
    builtin: true
  },
  {
    id: 'instagram',
    name: 'Instagram',
    url: 'https://www.instagram.com/direct/inbox/',
    type: 'generic',
    color: '#E1306C',
    enabled: false,
    builtin: true
  },
  {
    id: 'spotify',
    name: 'Spotify',
    url: 'https://open.spotify.com',
    type: 'spotify',
    color: '#1DB954',
    enabled: true,
    builtin: true
  }
];

function isSteamOS() {
  if (process.env.COMMHUB_LOW_POWER === '1') return true;
  if (process.env.COMMHUB_LOW_POWER === '0') return false;
  try {
    const raw = fs.readFileSync('/etc/os-release', 'utf8');
    return /^ID="?steamos"?$/im.test(raw);
  } catch {
    return false;
  }
}

const DEFAULT_UPDATE_REPO = 'coffynerd/CommHub';

function sanitizePowerProfile(val, fallback = 'auto') {
  const s = typeof val === 'string' ? val.trim().toLowerCase() : '';
  if (s === 'auto' || s === 'battery' || s === 'performance') {
    return s;
  }
  return fallback;
}

function sanitizeSpotifyMode(val, fallback = 'web') {
  const s = typeof val === 'string' ? val.trim().toLowerCase() : '';
  if (s === 'web' || s === 'remote') {
    return s;
  }
  return fallback === 'remote' ? 'remote' : 'web';
}

function sanitizeApiToken(val, fallback = '') {
  if (typeof val !== 'string') return fallback;
  return val.trim().slice(0, 128);
}

function generateApiToken() {
  return crypto.randomBytes(12).toString('hex');
}

function sanitizeUpdateRepo(val, fallback = DEFAULT_UPDATE_REPO) {
  if (typeof val !== 'string') return fallback;
  let cleaned = val.trim();
  if (!cleaned) return fallback;
  cleaned = cleaned.replace(/^https?:\/\/(?:www\.)?github\.com\//i, '');
  cleaned = cleaned.replace(/^git@github\.com:/i, '');
  cleaned = cleaned.replace(/\.git$/i, '');
  cleaned = cleaned.replace(/\/+$/, '');
  if (/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(cleaned)) {
    return cleaned;
  }
  return fallback;
}

function getDefaultConfig() {
  const lowPower = isSteamOS();
  return {
    version: '2.0.0',
    apiHost: '127.0.0.1',
    apiPort: 17321,
    apiToken: '',
    updateRepo: DEFAULT_UPDATE_REPO,
    powerProfile: 'auto',
    notificationProfile: 'all',
    dndSchedule: sanitizeDndSchedule({}),
    notificationSounds: sanitizeNotificationSounds({}),
    mutedChats: [],
    hotkeys: sanitizeHotkeys({}),
    spellcheck: sanitizeSpellcheck({}),
    lastVoiceChannel: null,
    favoriteVoiceChannels: [],
    audioMix: 0,
    spotifyMode: 'web',
    dnd: false,
    suppressWhenFocused: true,
    startHidden: false,
    closeToTray: true,
    services: DEFAULT_SERVICES.map((s) => {
      const desktopEnabled = lowPower && (s.id === 'teams' || s.id === 'discord') ? false : s.enabled;
      const gamingEnabled = (s.id === 'teams' || s.id === 'spotify') ? false : desktopEnabled;
      return {
        ...s,
        enabled: desktopEnabled,
        enabledGaming: gamingEnabled
      };
    })
  };
}

function sanitizePort(val, fallback = 17321) {
  const num = Number.parseInt(val, 10);
  if (Number.isInteger(num) && num >= 1024 && num <= 65535) {
    return num;
  }
  return fallback;
}

function sanitizeHost(val, fallback = '127.0.0.1') {
  if (typeof val !== 'string') return fallback;
  const trimmed = val.trim();
  return trimmed || fallback;
}

function sanitizeService(raw, index = 0) {
  if (!raw || typeof raw !== 'object') return null;
  const rawId = typeof raw.id === 'string' ? raw.id.trim().toLowerCase() : '';
  const id = rawId.replace(/[^a-z0-9_-]/g, '') || `custom_${index}`;
  const name = typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim().slice(0, 40) : id;
  let url = typeof raw.url === 'string' ? raw.url.trim() : '';
  if (!url) return null;
  if (!/^https?:\/\//i.test(url)) {
    url = 'https://' + url;
  }
  const type = ['messenger', 'whatsapp', 'teams', 'discord', 'spotify', 'generic'].includes(raw.type) ? raw.type : 'generic';
  const color = typeof raw.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(raw.color.trim())
    ? raw.color.trim()
    : '#89b4fa';

  const enabled = Boolean(raw.enabled);
  const enabledGaming = raw.enabledGaming !== undefined
    ? Boolean(raw.enabledGaming)
    : ((id === 'teams' || id === 'spotify') ? false : enabled);

  return {
    id,
    name,
    url,
    type,
    color,
    enabled,
    enabledGaming,
    builtin: Boolean(raw.builtin)
  };
}

function isVersionBelow(vStr, target) {
  const parse = (s) => String(s || '0.0.0').split('.').map((n) => Number.parseInt(n, 10) || 0);
  const a = parse(vStr);
  const b = parse(target);
  for (let i = 0; i < 3; i += 1) {
    if ((a[i] || 0) < (b[i] || 0)) return true;
    if ((a[i] || 0) > (b[i] || 0)) return false;
  }
  return false;
}

function normalizeConfig(raw) {
  const defaults = getDefaultConfig();
  if (!raw || typeof raw !== 'object') return defaults;

  const isLegacyConfig = isVersionBelow(raw.version, '1.0.8');

  const normalized = {
    version: '2.0.0',
    apiHost: sanitizeHost(raw.apiHost, defaults.apiHost),
    apiPort: sanitizePort(raw.apiPort, defaults.apiPort),
    apiToken: sanitizeApiToken(raw.apiToken, defaults.apiToken),
    updateRepo: sanitizeUpdateRepo(raw.updateRepo, defaults.updateRepo),
    powerProfile: sanitizePowerProfile(raw.powerProfile, defaults.powerProfile),
    notificationProfile: sanitizeNotificationProfile(raw.notificationProfile, defaults.notificationProfile),
    dndSchedule: sanitizeDndSchedule(raw.dndSchedule),
    notificationSounds: sanitizeNotificationSounds(raw.notificationSounds),
    mutedChats: sanitizeMutedChats(raw.mutedChats),
    hotkeys: sanitizeHotkeys(raw.hotkeys),
    spellcheck: sanitizeSpellcheck(raw.spellcheck),
    lastVoiceChannel: sanitizeVoiceChannelRef(raw.lastVoiceChannel),
    favoriteVoiceChannels: sanitizeFavoriteVoiceChannels(raw.favoriteVoiceChannels),
    audioMix: Math.max(-100, Math.min(100, Math.round(Number(raw.audioMix) || 0))),
    spotifyMode: sanitizeSpotifyMode(raw.spotifyMode, defaults.spotifyMode),
    dnd: Boolean(raw.dnd),
    suppressWhenFocused: raw.suppressWhenFocused !== undefined ? Boolean(raw.suppressWhenFocused) : defaults.suppressWhenFocused,
    startHidden: raw.startHidden !== undefined ? Boolean(raw.startHidden) : defaults.startHidden,
    closeToTray: raw.closeToTray !== undefined ? Boolean(raw.closeToTray) : defaults.closeToTray,
    services: []
  };

  const seenIds = new Set();
  const rawServices = Array.isArray(raw.services) ? raw.services : [];

  for (let i = 0; i < rawServices.length; i += 1) {
    const svc = sanitizeService(rawServices[i], i);
    if (svc && !seenIds.has(svc.id)) {
      if (svc.id === 'discord') {
        svc.type = 'discord';
        if (isLegacyConfig && !svc.enabled) {
          svc.enabled = true;
        }
      }
      seenIds.add(svc.id);
      normalized.services.push(svc);
    }
  }

  for (const defSvc of DEFAULT_SERVICES) {
    if (!seenIds.has(defSvc.id)) {
      seenIds.add(defSvc.id);
      normalized.services.push({
        ...defSvc,
        enabledGaming: (defSvc.id === 'teams' || defSvc.id === 'spotify') ? false : Boolean(defSvc.enabled)
      });
    }
  }

  return normalized;
}

function loadConfig(customPath = CONFIG_PATH) {
  try {
    if (fs.existsSync(customPath)) {
      const content = fs.readFileSync(customPath, 'utf8');
      const parsed = JSON.parse(content);
      return normalizeConfig(parsed);
    }
  } catch (err) {
    console.error('[CommHub Config] Load failed, using defaults:', err.message);
  }
  const defaults = getDefaultConfig();
  saveConfig(defaults, customPath);
  return defaults;
}

function saveConfig(config, customPath = CONFIG_PATH) {
  const normalized = normalizeConfig(config);
  const dir = path.dirname(customPath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${customPath}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(normalized, null, 2), 'utf8');
  fs.renameSync(tmpPath, customPath);
  return normalized;
}

function toggleService(config, serviceId, enabled, mode = 'desktop') {
  const next = normalizeConfig(config);
  const target = next.services.find((s) => s.id === serviceId);
  if (target) {
    const m = (mode === 'gaming' || mode === 'both' || mode === 'desktop') ? mode : 'desktop';
    if (m === 'gaming') {
      target.enabledGaming = enabled === undefined ? !target.enabledGaming : Boolean(enabled);
    } else if (m === 'both') {
      const val = enabled === undefined ? !target.enabled : Boolean(enabled);
      target.enabled = val;
      target.enabledGaming = val;
    } else {
      target.enabled = enabled === undefined ? !target.enabled : Boolean(enabled);
    }
  }
  return next;
}

function addCustomService(config, serviceInput) {
  const next = normalizeConfig(config);
  const baseName = typeof serviceInput.name === 'string' ? serviceInput.name.trim() : 'Custom';
  let slug = baseName.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  if (!slug) slug = 'custom';
  let id = (typeof serviceInput.id === 'string' && serviceInput.id.trim()) || slug;
  id = id.toLowerCase().replace(/[^a-z0-9_-]/g, '');
  if (!id || next.services.some((s) => s.id === id)) {
    let suffix = 2;
    while (next.services.some((s) => s.id === `${id || 'svc'}_${suffix}`)) {
      suffix += 1;
    }
    id = `${id || 'svc'}_${suffix}`;
  }
  const svc = sanitizeService({
    id,
    name: baseName || id,
    url: serviceInput.url,
    type: serviceInput.type || 'generic',
    color: serviceInput.color || '#89b4fa',
    enabled: serviceInput.enabled !== undefined ? Boolean(serviceInput.enabled) : true,
    enabledGaming: serviceInput.enabledGaming !== undefined
      ? Boolean(serviceInput.enabledGaming)
      : (serviceInput.enabled !== undefined ? Boolean(serviceInput.enabled) : true),
    builtin: false
  });
  if (!svc) {
    throw new Error('Nieprawidłowy adres URL usługi.');
  }
  next.services.push(svc);
  return { config: next, service: svc };
}

function removeCustomService(config, serviceId) {
  const next = normalizeConfig(config);
  const idx = next.services.findIndex((s) => s.id === serviceId);
  if (idx !== -1 && !next.services[idx].builtin) {
    next.services.splice(idx, 1);
  }
  return next;
}

function exportPortableConfig(config, { includeToken = false } = {}) {
  const normalized = normalizeConfig(config);
  const copy = {
    ...normalized,
    apiToken: includeToken ? normalized.apiToken : ''
  };
  return {
    schema: 'commhub-backup-v1',
    appVersion: '2.10.0',
    exportedAt: new Date().toISOString(),
    config: copy
  };
}

function importPortableConfig(raw, currentConfig) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Nieprawidłowy plik konfiguracji JSON.');
  }
  const src = raw.schema === 'commhub-backup-v1' && raw.config && typeof raw.config === 'object'
    ? raw.config
    : raw;
  if (!src || typeof src !== 'object' || Array.isArray(src)) {
    throw new Error('Brak sekcji config w pliku kopii zapasowej.');
  }
  const cur = normalizeConfig(currentConfig || {});
  const incomingToken = typeof src.apiToken === 'string' ? src.apiToken.trim() : '';
  const merged = {
    ...cur,
    ...src,
    apiToken: incomingToken || cur.apiToken
  };
  return normalizeConfig(merged);
}

function toggleMutedChat(config, { service, chatId = '', chatName = '', muted } = {}) {
  const next = normalizeConfig(config);
  const svc = String(service || '').trim().toLowerCase();
  const cid = String(chatId || '').trim();
  const cname = String(chatName || '').trim().slice(0, 80);
  const key = buildMutedChatKey(svc, cid, cname);
  if (!svc || !key) return { config: next, muted: false, key: '' };

  const matchIdx = next.mutedChats.findIndex((item) => {
    if (item.service !== svc) return false;
    if (item.key === key) return true;
    if (cid && item.chatId && item.chatId.toLowerCase() === cid.toLowerCase()) return true;
    if (cname && item.chatName && item.chatName.toLowerCase() === cname.toLowerCase()) return true;
    return false;
  });

  const shouldMute = muted === undefined ? matchIdx === -1 : Boolean(muted);
  if (shouldMute) {
    if (matchIdx === -1) {
      next.mutedChats.unshift({ key, service: svc, chatId: cid, chatName: cname || cid });
      if (next.mutedChats.length > 100) {
        next.mutedChats = next.mutedChats.slice(0, 100);
      }
    }
  } else if (matchIdx !== -1) {
    next.mutedChats.splice(matchIdx, 1);
  }
  return { config: next, muted: shouldMute, key };
}

function toggleFavoriteVoiceChannel(config, channel) {
  const next = normalizeConfig(config);
  const ref = sanitizeVoiceChannelRef(channel);
  if (!ref) return { config: next, favorited: false, favorites: next.favoriteVoiceChannels };
  const idx = next.favoriteVoiceChannels.findIndex(
    (f) => f.guildId === ref.guildId && f.id === ref.id
  );
  let favorited = false;
  if (idx !== -1) {
    next.favoriteVoiceChannels.splice(idx, 1);
    favorited = false;
  } else {
    next.favoriteVoiceChannels.unshift(ref);
    if (next.favoriteVoiceChannels.length > 4) {
      next.favoriteVoiceChannels = next.favoriteVoiceChannels.slice(0, 4);
    }
    favorited = true;
  }
  return { config: next, favorited, favorites: next.favoriteVoiceChannels };
}

module.exports = {
  CONFIG_DIR,
  CONFIG_PATH,
  DEFAULT_SERVICES,
  DEFAULT_HOTKEYS,
  DEFAULT_SPELLCHECK,
  getDefaultConfig,
  normalizeConfig,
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
  sanitizeFavoriteVoiceChannels,
  isSteamOS
};
