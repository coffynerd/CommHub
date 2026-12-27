'use strict';

const NOTIFICATION_PROFILES = ['all', 'work', 'evening', 'gaming', 'silent'];
const NOTIFICATION_SOUNDS = ['none', 'chime', 'pop', 'ping', 'bell'];

const DEFAULT_SOUND_MAP = {
  messenger: 'chime',
  whatsapp: 'pop',
  discord: 'ping',
  teams: 'bell',
  default: 'chime'
};

const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

function sanitizeNotificationProfile(val, fallback = 'all') {
  const s = typeof val === 'string' ? val.trim().toLowerCase() : '';
  return NOTIFICATION_PROFILES.includes(s) ? s : fallback;
}

function sanitizeTimeStr(val, fallback) {
  const s = typeof val === 'string' ? val.trim() : '';
  return TIME_RE.test(s) ? s : fallback;
}

function sanitizeDndSchedule(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  let days = [0, 1, 2, 3, 4, 5, 6];
  if (Array.isArray(src.days)) {
    const valid = Array.from(
      new Set(
        src.days
          .map((d) => Number.parseInt(d, 10))
          .filter((d) => Number.isInteger(d) && d >= 0 && d <= 6)
      )
    ).sort((a, b) => a - b);
    if (valid.length > 0) {
      days = valid;
    }
  }
  return {
    enabled: Boolean(src.enabled),
    start: sanitizeTimeStr(src.start, '22:00'),
    end: sanitizeTimeStr(src.end, '07:00'),
    days
  };
}

function sanitizeSoundChoice(val, fallback = 'chime') {
  const s = typeof val === 'string' ? val.trim().toLowerCase() : '';
  return NOTIFICATION_SOUNDS.includes(s) ? s : fallback;
}

function sanitizeNotificationSounds(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const bySvcSrc = src.byService && typeof src.byService === 'object' ? src.byService : {};
  const byService = {};
  for (const [k, defVal] of Object.entries(DEFAULT_SOUND_MAP)) {
    byService[k] = sanitizeSoundChoice(bySvcSrc[k], defVal);
  }
  for (const [k, v] of Object.entries(bySvcSrc)) {
    const cleanKey = String(k || '').trim().toLowerCase();
    if (!cleanKey || Object.prototype.hasOwnProperty.call(byService, cleanKey)) continue;
    byService[cleanKey] = sanitizeSoundChoice(v, byService.default);
  }
  return {
    enabled: src.enabled !== undefined ? Boolean(src.enabled) : true,
    byService
  };
}

function buildMutedChatKey(service, chatId, chatName) {
  const svc = String(service || '').trim().toLowerCase();
  const idPart = String(chatId || '').trim().toLowerCase();
  const namePart = String(chatName || '').trim().toLowerCase();
  const target = idPart || namePart;
  return svc && target ? `${svc}::${target}` : '';
}

function sanitizeMutedChats(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  const seen = new Set();
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const service = String(item.service || '').trim().toLowerCase();
    const chatId = String(item.chatId || '').trim();
    const chatName = String(item.chatName || '').trim().slice(0, 80);
    const key = String(item.key || buildMutedChatKey(service, chatId, chatName)).trim().toLowerCase();
    if (!service || !key || seen.has(key)) continue;
    seen.add(key);
    out.push({
      key,
      service,
      chatId,
      chatName: chatName || chatId
    });
    if (out.length >= 100) break;
  }
  return out;
}

function parseMinutes(hhmm) {
  const m = TIME_RE.exec(String(hhmm || ''));
  if (!m) return null;
  return Number.parseInt(m[1], 10) * 60 + Number.parseInt(m[2], 10);
}

function isWithinDndSchedule(schedule, nowDate = new Date()) {
  if (!schedule || !schedule.enabled) return false;
  const startMin = parseMinutes(schedule.start);
  const endMin = parseMinutes(schedule.end);
  if (startMin === null || endMin === null || startMin === endMin) return false;

  const days = Array.isArray(schedule.days) && schedule.days.length > 0
    ? schedule.days
    : [0, 1, 2, 3, 4, 5, 6];
  const day = nowDate.getDay();
  const curMin = nowDate.getHours() * 60 + nowDate.getMinutes();

  if (startMin < endMin) {
    // Same-day window (e.g. 09:00 -> 17:00)
    return days.includes(day) && curMin >= startMin && curMin < endMin;
  }
  // Overnight window (e.g. 22:00 -> 07:00)
  if (curMin >= startMin) {
    return days.includes(day);
  }
  if (curMin < endMin) {
    const prevDay = (day + 6) % 7;
    return days.includes(prevDay);
  }
  return false;
}

function isChatMuted(config, serviceId, chatId, chatName) {
  const list = config && Array.isArray(config.mutedChats) ? config.mutedChats : [];
  if (list.length === 0) return false;
  const svc = String(serviceId || '').trim().toLowerCase();
  const cid = String(chatId || '').trim().toLowerCase();
  const cname = String(chatName || '').trim().toLowerCase();
  return list.some((entry) => {
    if (!entry || entry.service !== svc) return false;
    const ecid = String(entry.chatId || '').trim().toLowerCase();
    const ecname = String(entry.chatName || '').trim().toLowerCase();
    if (cid && ecid && cid === ecid) return true;
    if (cname && ecname && cname === ecname) return true;
    return false;
  });
}

function evaluateNotificationPolicy(config, notif, { sessionMode = 'desktop', nowDate = new Date() } = {}) {
  const cfg = config || {};
  const item = notif || {};
  const svc = String(item.service || '').trim().toLowerCase();
  const profile = sanitizeNotificationProfile(cfg.notificationProfile, 'all');
  const scheduleActive = isWithinDndSchedule(cfg.dndSchedule, nowDate);
  const effectiveDnd = Boolean(cfg.dnd || scheduleActive || profile === 'silent');
  const chatMuted = isChatMuted(cfg, svc, item.chatId, item.chatName);

  let muted = false;
  let reason = '';

  if (cfg.dnd) {
    muted = true;
    reason = 'dnd';
  } else if (profile === 'silent') {
    muted = true;
    reason = 'profile:silent';
  } else if (scheduleActive) {
    muted = true;
    reason = 'schedule';
  } else if (profile === 'work' && (svc === 'discord' || svc === 'instagram')) {
    muted = true;
    reason = 'profile:work';
  } else if ((profile === 'evening' || profile === 'gaming') && svc === 'teams') {
    muted = true;
    reason = `profile:${profile}`;
  } else if (chatMuted) {
    muted = true;
    reason = 'chat-muted';
  }

  const sounds = sanitizeNotificationSounds(cfg.notificationSounds);
  const svcSound = sounds.byService[svc] || sounds.byService.default || 'chime';
  const silent = Boolean(muted || !sounds.enabled || sessionMode === 'gaming' || profile === 'gaming' || svcSound === 'none');
  const sound = silent ? 'none' : svcSound;

  return {
    allowed: !muted,
    muted,
    silent,
    effectiveDnd,
    scheduleActive,
    profile,
    sound,
    reason
  };
}

module.exports = {
  NOTIFICATION_PROFILES,
  NOTIFICATION_SOUNDS,
  DEFAULT_SOUND_MAP,
  sanitizeNotificationProfile,
  sanitizeDndSchedule,
  sanitizeNotificationSounds,
  sanitizeMutedChats,
  buildMutedChatKey,
  isWithinDndSchedule,
  isChatMuted,
  evaluateNotificationPolicy
};
