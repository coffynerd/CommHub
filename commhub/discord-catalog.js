'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');

const DEFAULT_CATALOG_PATH = path.join(os.homedir(), '.config', 'commhub', 'discord-catalog.json');

function createDiscordCatalog(customPath = DEFAULT_CATALOG_PATH) {
  const catalogPath = customPath || DEFAULT_CATALOG_PATH;
  let state = {
    currentAccount: null,
    currentGuildId: '',
    currentGuildName: '',
    servers: {},       // guildId -> { guildId, name, iconSrc, active, lastSeen }
    voiceChannels: {}, // channelId -> { id, guildId, guildName, name, href, usersCount, users, lastSeen }
    contacts: {}       // chatId -> { chatId, name, avatarUrl, avatarKey, unreadCount, lastSeen }
  };

  function load() {
    try {
      if (fs.existsSync(catalogPath)) {
        const raw = JSON.parse(fs.readFileSync(catalogPath, 'utf8'));
        if (raw && typeof raw === 'object') {
          state = {
            currentAccount: raw.currentAccount && typeof raw.currentAccount === 'object' ? raw.currentAccount : null,
            currentGuildId: typeof raw.currentGuildId === 'string' ? raw.currentGuildId : '',
            currentGuildName: typeof raw.currentGuildName === 'string' ? raw.currentGuildName : '',
            servers: raw.servers && typeof raw.servers === 'object' && !Array.isArray(raw.servers) ? raw.servers : {},
            voiceChannels: raw.voiceChannels && typeof raw.voiceChannels === 'object' && !Array.isArray(raw.voiceChannels) ? raw.voiceChannels : {},
            contacts: raw.contacts && typeof raw.contacts === 'object' && !Array.isArray(raw.contacts) ? raw.contacts : {}
          };
        }
      }
    } catch (err) {
      console.warn('[CommHub DiscordCatalog] Failed to load catalog:', err && err.message ? err.message : err);
    }
  }

  let lastPersistedJson = '';

  function persist(force = false) {
    try {
      const json = JSON.stringify(state, null, 2);
      if (!force && json === lastPersistedJson) return;
      const dir = path.dirname(catalogPath);
      fs.mkdirSync(dir, { recursive: true });
      const tmpPath = `${catalogPath}.tmp.${process.pid}`;
      fs.writeFileSync(tmpPath, json, 'utf8');
      fs.renameSync(tmpPath, catalogPath);
      lastPersistedJson = json;
    } catch (err) {
      console.warn('[CommHub DiscordCatalog] Failed to save catalog:', err && err.message ? err.message : err);
    }
  }

  function updateFromScrape(scrapePayload, processedChats) {
    const now = Date.now();
    let changed = false;

    if (scrapePayload && typeof scrapePayload === 'object') {
      if (scrapePayload.currentAccount && scrapePayload.currentAccount.name) {
        const acc = {
          name: String(scrapePayload.currentAccount.name || '').trim().slice(0, 60),
          handle: String(scrapePayload.currentAccount.handle || '').trim().slice(0, 60),
          avatarUrl: String(scrapePayload.currentAccount.avatarUrl || '').trim()
        };
        if (JSON.stringify(state.currentAccount) !== JSON.stringify(acc)) {
          state.currentAccount = acc;
          changed = true;
        }
      }

      const guildId = typeof scrapePayload.currentGuildId === 'string' ? scrapePayload.currentGuildId.trim() : '';
      const guildName = typeof scrapePayload.currentGuildName === 'string' ? scrapePayload.currentGuildName.trim().slice(0, 80) : '';
      if (guildId && guildId !== state.currentGuildId) {
        state.currentGuildId = guildId;
        changed = true;
      }
      if (guildName && guildName !== state.currentGuildName) {
        state.currentGuildName = guildName;
        changed = true;
      }

      if (Array.isArray(scrapePayload.servers) && scrapePayload.servers.length > 0) {
        for (const gid of Object.keys(state.servers)) {
          if (state.servers[gid].active) {
            state.servers[gid].active = false;
          }
        }
        for (const s of scrapePayload.servers) {
          if (!s || !s.guildId) continue;
          const sid = String(s.guildId).trim();
          const prev = state.servers[sid] || {};
          const next = {
            guildId: sid,
            name: String(s.name || prev.name || sid).trim().slice(0, 80),
            iconSrc: String(s.iconSrc || prev.iconSrc || '').trim(),
            active: Boolean(s.active || (guildId && sid === guildId)),
            lastSeen: now
          };
          if (
            prev.name !== next.name ||
            prev.iconSrc !== next.iconSrc ||
            prev.active !== next.active
          ) {
            changed = true;
          }
          state.servers[sid] = next;
        }
      }

      if (Array.isArray(scrapePayload.voiceChannels) && guildId && guildId !== '@me') {
        const scrapedIds = new Set();
        if (scrapePayload.voiceChannels.length > 0) {
          // Update/replace channels belonging to the currently visited guild while preserving other guilds
          for (const ch of scrapePayload.voiceChannels) {
            if (!ch || !ch.id) continue;
            const cid = String(ch.id).trim();
            scrapedIds.add(cid);
            const prev = state.voiceChannels[cid] || {};
            const users = Array.isArray(ch.users)
              ? ch.users.map((u) => String(u || '').trim()).filter(Boolean).slice(0, 6)
              : [];
            const usersCount = Number.isFinite(ch.usersCount) ? Math.max(0, ch.usersCount) : users.length;
            const next = {
              id: cid,
              guildId: String(ch.guildId || guildId).trim(),
              guildName: String(ch.guildName || guildName || (state.servers[guildId] && state.servers[guildId].name) || prev.guildName || guildId).trim().slice(0, 80),
              name: String(ch.name || prev.name || cid).trim().slice(0, 80),
              href: String(ch.href || prev.href || `/channels/${guildId}/${cid}`).trim(),
              usersCount,
              users,
              lastSeen: now
            };
            if (
              prev.name !== next.name ||
              prev.guildName !== next.guildName ||
              prev.usersCount !== next.usersCount ||
              JSON.stringify(prev.users || []) !== JSON.stringify(next.users)
            ) {
              changed = true;
            }
            state.voiceChannels[cid] = next;
          }
          // Remove stale channels that belonged strictly to this guild if they disappeared from the live scrape
          for (const existingId of Object.keys(state.voiceChannels)) {
            if (state.voiceChannels[existingId].guildId === guildId && !scrapedIds.has(existingId)) {
              delete state.voiceChannels[existingId];
              changed = true;
            }
          }
        }
      }
    }

    if (Array.isArray(processedChats)) {
      for (const c of processedChats) {
        if (!c) continue;
        const cid = String(c.chatId || c.chatName || '').trim();
        const cname = String(c.chatName || '').trim();
        if (!cid || !cname) continue;
        const prev = state.contacts[cid] || {};
        const next = {
          chatId: cid,
          name: cname.slice(0, 80),
          avatarUrl: c.avatarUrl || prev.avatarUrl || null,
          avatarKey: c.avatarKey || prev.avatarKey || null,
          unreadCount: Math.max(0, Number.parseInt(c.unreadCount || 0, 10) || 0),
          lastSeen: now
        };
        if (
          prev.name !== next.name ||
          prev.avatarUrl !== next.avatarUrl ||
          prev.avatarKey !== next.avatarKey ||
          prev.unreadCount !== next.unreadCount
        ) {
          changed = true;
        }
        state.contacts[cid] = next;
      }
    }

    if (changed) {
      persist();
    }
  }

  function getSnapshot(runtimeVoiceState = {}) {
    const activeChannelId = String(runtimeVoiceState.voiceChannelId || '').trim();
    const servers = Object.values(state.servers).sort((a, b) => {
      if (Boolean(a.active) !== Boolean(b.active)) return a.active ? -1 : 1;
      return String(a.name || '').localeCompare(String(b.name || ''), 'pl');
    });

    const voiceChannels = Object.values(state.voiceChannels).sort((a, b) => {
      const ac = activeChannelId && a.id === activeChannelId ? 1 : 0;
      const bc = activeChannelId && b.id === activeChannelId ? 1 : 0;
      if (ac !== bc) return bc - ac;
      const au = Number(a.usersCount || 0) > 0 ? 1 : 0;
      const bu = Number(b.usersCount || 0) > 0 ? 1 : 0;
      if (au !== bu) return bu - au;
      if (Number(a.usersCount || 0) !== Number(b.usersCount || 0)) {
        return Number(b.usersCount || 0) - Number(a.usersCount || 0);
      }
      const gCmp = String(a.guildName || '').localeCompare(String(b.guildName || ''), 'pl');
      if (gCmp !== 0) return gCmp;
      return String(a.name || '').localeCompare(String(b.name || ''), 'pl');
    });

    const contacts = Object.values(state.contacts).sort((a, b) => {
      const au = Number(a.unreadCount || 0) > 0 ? 1 : 0;
      const bu = Number(b.unreadCount || 0) > 0 ? 1 : 0;
      if (au !== bu) return bu - au;
      return Number(b.lastSeen || 0) - Number(a.lastSeen || 0);
    });

    return {
      currentAccount: runtimeVoiceState.currentAccount || state.currentAccount || null,
      currentGuildId: runtimeVoiceState.currentGuildId || state.currentGuildId || '',
      currentGuildName: runtimeVoiceState.currentGuildName || state.currentGuildName || '',
      inVoice: Boolean(runtimeVoiceState.inVoice),
      voiceChannel: String(runtimeVoiceState.voiceChannel || ''),
      voiceChannelId: activeChannelId,
      servers,
      voiceChannels,
      contacts
    };
  }

  load();

  return {
    updateFromScrape,
    getSnapshot,
    persist,
    catalogPath
  };
}

module.exports = {
  DEFAULT_CATALOG_PATH,
  createDiscordCatalog
};
