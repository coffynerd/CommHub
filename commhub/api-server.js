'use strict';

const http = require('http');
const crypto = require('crypto');
const { URL } = require('url');

class AvatarCache {
  constructor(maxEntries = 200) {
    this.maxEntries = maxEntries;
    this.map = new Map();
  }

  storeBuffer(buf, mime = 'image/png', maxBytes = 2 * 1024 * 1024) {
    if (!Buffer.isBuffer(buf) || buf.length === 0 || buf.length > maxBytes) {
      return null;
    }
    const key = crypto.createHash('sha1').update(buf).digest('hex').slice(0, 16);
    if (this.map.has(key)) {
      this.map.delete(key);
    }
    this.map.set(key, {
      buffer: buf,
      mime: mime || 'image/png',
      updatedAt: Date.now()
    });

    while (this.map.size > this.maxEntries) {
      const oldestKey = this.map.keys().next().value;
      this.map.delete(oldestKey);
    }
    return key;
  }

  storeDataUrl(dataUrl) {
    if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/')) {
      return null;
    }
    const commaIdx = dataUrl.indexOf(',');
    if (commaIdx === -1) return null;
    const header = dataUrl.slice(0, commaIdx);
    const body = dataUrl.slice(commaIdx + 1);
    if (!/;base64$/i.test(header) || !body) return null;

    let buf;
    try {
      buf = Buffer.from(body, 'base64');
    } catch {
      return null;
    }
    const mime = header.includes('png') ? 'image/png' : (header.includes('jpeg') || header.includes('jpg') ? 'image/jpeg' : 'image/png');
    return this.storeBuffer(buf, mime);
  }

  get(key) {
    if (!key) return null;
    return this.map.get(key) || null;
  }
}

function getAllowedCorsOrigin(req) {
  const origin = req && req.headers && typeof req.headers.origin === 'string'
    ? req.headers.origin.trim()
    : '';
  if (!origin) return '';
  return /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin) ? origin : '';
}

function corsHeaders(req) {
  const origin = getAllowedCorsOrigin(req);
  if (!origin) return {};
  return {
    'Access-Control-Allow-Origin': origin,
    Vary: 'Origin'
  };
}

function tokensEqual(a, b) {
  const bufA = Buffer.from(String(a || ''), 'utf8');
  const bufB = Buffer.from(String(b || ''), 'utf8');
  if (bufA.length === 0 || bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function sendJson(req, res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...corsHeaders(req)
  });
  res.end(body);
}

function readJsonBody(req, maxBytes = 256 * 1024) {
  return new Promise((resolve, reject) => {
    let total = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error('Payload too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (chunks.length === 0) {
        resolve({});
        return;
      }
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

function createApiServer({ getState, getApiToken, avatarCache, mediaCache, actions }) {
  const sseClients = new Set();
  let server = null;
  let heartbeatTimer = null;

  function isAuthorized(req, reqUrl) {
    const expected = typeof getApiToken === 'function' ? String(getApiToken() || '').trim() : '';
    if (!expected) return true;
    const hdrToken = req && req.headers && typeof req.headers['x-commhub-token'] === 'string'
      ? req.headers['x-commhub-token'].trim()
      : '';
    if (hdrToken && tokensEqual(hdrToken, expected)) return true;
    const authHdr = req && req.headers && typeof req.headers.authorization === 'string'
      ? req.headers.authorization.trim()
      : '';
    if (/^Bearer\s+/i.test(authHdr)) {
      const bearer = authHdr.replace(/^Bearer\s+/i, '').trim();
      if (bearer && tokensEqual(bearer, expected)) return true;
    }
    const qToken = reqUrl ? String(reqUrl.searchParams.get('token') || '').trim() : '';
    if (qToken && tokensEqual(qToken, expected)) return true;
    return false;
  }

  function broadcastEvent(eventName, data) {
    if (sseClients.size === 0) return;
    const msg = `event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const res of sseClients) {
      try {
        res.write(msg);
      } catch {
        sseClients.delete(res);
      }
    }
  }

  async function handleRequest(req, res) {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        ...corsHeaders(req),
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, X-CommHub-Token, Authorization'
      });
      res.end();
      return;
    }

    const reqUrl = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
    const pathname = reqUrl.pathname;

    try {
      if (req.method === 'GET' && pathname === '/api/health') {
        const st = getState();
        if (!isAuthorized(req, reqUrl)) {
          sendJson(req, res, 200, {
            ok: true,
            version: st.version,
            tokenRequired: true
          });
          return;
        }
        sendJson(req, res, 200, {
          ok: true,
          version: st.version,
          totalUnread: st.totalUnread,
          dnd: st.dnd,
          incomingCall: st.incomingCall || null
        });
        return;
      }

      if (!isAuthorized(req, reqUrl)) {
        sendJson(req, res, 401, {
          ok: false,
          error: 'Wymagany poprawny token API (X-CommHub-Token)'
        });
        return;
      }

      if (req.method === 'GET' && pathname === '/api/state') {
        sendJson(req, res, 200, getState());
        return;
      }

      if (req.method === 'GET' && pathname === '/api/notifications') {
        const st = getState();
        let items = Array.isArray(st.notifications) ? st.notifications.slice() : [];
        const unreadOnly = reqUrl.searchParams.get('unread_only');
        const serviceFilter = reqUrl.searchParams.get('service');
        const limitParam = Number.parseInt(reqUrl.searchParams.get('limit') || '0', 10);

        if (unreadOnly === '1' || unreadOnly === 'true') {
          items = items.filter((n) => n.unread);
        }
        if (serviceFilter) {
          items = items.filter((n) => n.service === serviceFilter);
        }
        if (limitParam > 0) {
          items = items.slice(0, limitParam);
        }
        sendJson(req, res, 200, {
          ok: true,
          count: items.length,
          notifications: items
        });
        return;
      }

      if (req.method === 'GET' && pathname === '/api/chats') {
        const st = getState();
        let items = Array.isArray(st.chats) ? st.chats.slice() : [];
        const unreadOnly = reqUrl.searchParams.get('unread_only');
        const serviceFilter = reqUrl.searchParams.get('service');
        if (unreadOnly === '1' || unreadOnly === 'true') {
          items = items.filter((c) => c.unreadCount > 0);
        }
        if (serviceFilter) {
          items = items.filter((c) => c.service === serviceFilter);
        }
        sendJson(req, res, 200, {
          ok: true,
          count: items.length,
          chats: items
        });
        return;
      }

      if (req.method === 'GET' && pathname.startsWith('/api/avatar/')) {
        const key = decodeURIComponent(pathname.slice('/api/avatar/'.length)).replace(/[^a-zA-Z0-9_-]/g, '');
        const entry = avatarCache ? avatarCache.get(key) : null;
        if (!entry) {
          res.writeHead(404, { 'Content-Type': 'application/json', ...corsHeaders(req) });
          res.end(JSON.stringify({ ok: false, error: 'Avatar not found' }));
          return;
        }
        res.writeHead(200, {
          'Content-Type': entry.mime || 'image/png',
          'Content-Length': entry.buffer.length,
          'Cache-Control': 'public, max-age=300',
          ...corsHeaders(req)
        });
        res.end(entry.buffer);
        return;
      }

      if (req.method === 'GET' && pathname === '/api/media/recent') {
        const result = actions.getRecentMedia ? await actions.getRecentMedia() : { ok: false, media: [] };
        sendJson(req, res, 200, result || { ok: true, media: [] });
        return;
      }

      if (req.method === 'GET' && pathname.startsWith('/api/media/')) {
        const key = decodeURIComponent(pathname.slice('/api/media/'.length)).replace(/[^a-zA-Z0-9_-]/g, '');
        const entry = mediaCache ? mediaCache.get(key) : null;
        if (!entry) {
          res.writeHead(404, { 'Content-Type': 'application/json', ...corsHeaders(req) });
          res.end(JSON.stringify({ ok: false, error: 'Media not found' }));
          return;
        }
        res.writeHead(200, {
          'Content-Type': entry.mime || 'image/jpeg',
          'Content-Length': entry.buffer.length,
          'Cache-Control': 'public, max-age=600',
          ...corsHeaders(req)
        });
        res.end(entry.buffer);
        return;
      }

      if (req.method === 'POST' && pathname === '/api/service/toggle') {
        const body = await readJsonBody(req);
        const result = actions.toggleServiceAction ? await actions.toggleServiceAction(body || {}) : { ok: false, error: 'Unsupported' };
        sendJson(req, res, result && result.ok === false ? 400 : 200, result || { ok: true });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/service/wake') {
        const body = await readJsonBody(req);
        const result = actions.wakeService ? await actions.wakeService(body || {}) : { ok: false, error: 'Unsupported' };
        sendJson(req, res, result && result.ok === false ? 400 : 200, result || { ok: true });
        return;
      }

      if (req.method === 'GET' && pathname === '/api/events') {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
          ...corsHeaders(req)
        });
        res.write(`event: state\ndata: ${JSON.stringify(getState())}\n\n`);
        sseClients.add(res);
        req.on('close', () => {
          sseClients.delete(res);
        });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/open/latest') {
        const result = await actions.openLatest();
        sendJson(req, res, result && result.ok === false ? 404 : 200, result || { ok: true });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/open/notification') {
        const body = await readJsonBody(req);
        const result = await actions.openNotification(body || {});
        sendJson(req, res, result && result.ok === false ? 404 : 200, result || { ok: true });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/open/chat') {
        const body = await readJsonBody(req);
        const result = await actions.openChat(body || {});
        sendJson(req, res, result && result.ok === false ? 400 : 200, result || { ok: true });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/chat/messages') {
        const body = await readJsonBody(req);
        const result = actions.getChatMessages ? await actions.getChatMessages(body || {}) : { ok: false, error: 'Unsupported' };
        sendJson(req, res, result && result.ok === false ? 400 : 200, result || { ok: true, messages: [] });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/chat/send') {
        const body = await readJsonBody(req);
        const result = actions.sendChatMessage ? await actions.sendChatMessage(body || {}) : { ok: false, error: 'Unsupported' };
        sendJson(req, res, result && result.ok === false ? 400 : 200, result || { ok: true });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/chat/send-image') {
        const body = await readJsonBody(req, 20 * 1024 * 1024);
        const result = actions.sendChatImage ? await actions.sendChatImage(body || {}) : { ok: false, error: 'Unsupported' };
        sendJson(req, res, result && result.ok === false ? 400 : 200, result || { ok: true });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/chat/mark-read') {
        const body = await readJsonBody(req);
        const result = actions.markChatRead ? await actions.markChatRead(body || {}) : { ok: false, error: 'Unsupported' };
        sendJson(req, res, result && result.ok === false ? 400 : 200, result || { ok: true });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/chat/mute') {
        const body = await readJsonBody(req);
        const result = actions.toggleMuteChat ? await actions.toggleMuteChat(body || {}) : { ok: false, error: 'Unsupported' };
        sendJson(req, res, result && result.ok === false ? 400 : 200, result || { ok: true });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/open/service') {
        const body = await readJsonBody(req);
        const result = await actions.openService(body || {});
        sendJson(req, res, result && result.ok === false ? 404 : 200, result || { ok: true });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/teams/action') {
        const body = await readJsonBody(req);
        const result = actions.teamsAction ? await actions.teamsAction(body || {}) : { ok: false, error: 'Unsupported' };
        sendJson(req, res, result && result.ok === false ? 400 : 200, result || { ok: true });
        return;
      }

      if (req.method === 'GET' && pathname === '/api/discord/catalog') {
        const result = actions.getDiscordCatalog ? await actions.getDiscordCatalog() : { ok: false, servers: [], voiceChannels: [], contacts: [] };
        sendJson(req, res, 200, result || { ok: true, servers: [], voiceChannels: [], contacts: [] });
        return;
      }

      if (req.method === 'GET' && pathname === '/api/discord/live') {
        const result = actions.getDiscordLive ? await actions.getDiscordLive() : { ok: false, inVoice: false };
        sendJson(req, res, 200, result || { ok: true, inVoice: false });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/discord/favorites') {
        const body = await readJsonBody(req);
        const result = actions.toggleFavoriteVoiceChannel ? await actions.toggleFavoriteVoiceChannel(body || {}) : { ok: false, error: 'Unsupported' };
        sendJson(req, res, result && result.ok === false ? 400 : 200, result || { ok: true });
        return;
      }

      if (req.method === 'GET' && pathname === '/api/discord/windows') {
        const lite = reqUrl.searchParams.get('lite') === '1';
        const result = actions.listShareSources ? await actions.listShareSources({ lite }) : { ok: false, windows: [], screens: [], detectedGame: null };
        sendJson(req, res, 200, result || { ok: true, windows: [], screens: [], detectedGame: null });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/discord/action') {
        const body = await readJsonBody(req);
        const result = actions.discordAction ? await actions.discordAction(body || {}) : { ok: false, error: 'Unsupported' };
        sendJson(req, res, result && result.ok === false ? 400 : 200, result || { ok: true });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/window') {
        const body = await readJsonBody(req);
        const result = await actions.controlWindow(body || {});
        sendJson(req, res, 200, result || { ok: true });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/dnd') {
        const body = await readJsonBody(req);
        const result = await actions.setDnd(body || {});
        sendJson(req, res, 200, result || { ok: true });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/notifications/clear') {
        const body = await readJsonBody(req);
        const result = await actions.clearNotifications(body || {});
        sendJson(req, res, 200, result || { ok: true });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/notifications/read-all') {
        const body = await readJsonBody(req);
        const result = actions.markAllRead ? await actions.markAllRead(body || {}) : { ok: false, error: 'Unsupported' };
        sendJson(req, res, 200, result || { ok: true });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/notifications/policy') {
        const body = await readJsonBody(req);
        const result = actions.setNotificationPolicy ? await actions.setNotificationPolicy(body || {}) : { ok: false, error: 'Unsupported' };
        sendJson(req, res, result && result.ok === false ? 400 : 200, result || { ok: true });
        return;
      }

      if (req.method === 'GET' && pathname === '/api/config/export') {
        const includeToken = reqUrl.searchParams.get('include_token') === '1';
        const result = actions.exportConfig ? await actions.exportConfig({ includeToken }) : { ok: false, error: 'Unsupported' };
        sendJson(req, res, result && result.ok === false ? 400 : 200, result || { ok: false });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/config/import') {
        const body = await readJsonBody(req, 512 * 1024);
        const result = actions.importConfig ? await actions.importConfig(body || {}) : { ok: false, error: 'Unsupported' };
        sendJson(req, res, result && result.ok === false ? 400 : 200, result || { ok: false });
        return;
      }

      if (req.method === 'GET' && pathname === '/api/call/debug') {
        const result = actions.getCallDebug ? await actions.getCallDebug() : { ok: false, error: 'Unsupported' };
        sendJson(req, res, 200, result || { ok: true, logs: [] });
        return;
      }

      if (req.method === 'GET' && pathname === '/api/debug/services') {
        const result = actions.getServiceDiagnostics ? await actions.getServiceDiagnostics() : { ok: false, error: 'Unsupported' };
        sendJson(req, res, 200, result || { ok: false, services: [], events: [] });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/call/action') {
        const body = await readJsonBody(req);
        const result = actions.callAction ? await actions.callAction(body || {}) : { ok: false, error: 'Unsupported' };
        sendJson(req, res, result && result.ok === false ? 400 : 200, result || { ok: true });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/call/test') {
        const body = await readJsonBody(req);
        const result = actions.testIncomingCall ? await actions.testIncomingCall(body || {}) : { ok: false, error: 'Unsupported' };
        sendJson(req, res, result && result.ok === false ? 400 : 200, result || { ok: true });
        return;
      }

      if (req.method === 'GET' && pathname === '/api/update/check') {
        const result = actions.checkUpdates ? await actions.checkUpdates() : { ok: false, error: 'Unsupported' };
        sendJson(req, res, result && result.ok === false ? 502 : 200, result || { ok: false });
        return;
      }

      if (req.method === 'GET' && pathname === '/api/update/status') {
        const result = actions.getUpdateStatus ? await actions.getUpdateStatus() : { ok: false, error: 'Unsupported' };
        sendJson(req, res, 200, result || { ok: true, state: 'idle' });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/update/apply') {
        const body = await readJsonBody(req);
        const result = actions.applyUpdate ? await actions.applyUpdate(body || {}) : { ok: false, error: 'Unsupported' };
        sendJson(req, res, result && result.ok === false ? 400 : 200, result || { ok: false });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/power/profile') {
        const body = await readJsonBody(req);
        const result = actions.setPowerProfile ? await actions.setPowerProfile(body || {}) : { ok: false, error: 'Unsupported' };
        sendJson(req, res, result && result.ok === false ? 400 : 200, result || { ok: false });
        return;
      }

      if (req.method === 'GET' && pathname === '/api/audio/mix') {
        const result = actions.getAudioMix ? await actions.getAudioMix() : { ok: false, error: 'Unsupported' };
        sendJson(req, res, result && result.ok === false ? 500 : 200, result || { ok: false });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/audio/mix') {
        const body = await readJsonBody(req);
        const result = actions.setAudioMix ? await actions.setAudioMix(body || {}) : { ok: false, error: 'Unsupported' };
        sendJson(req, res, result && result.ok === false ? 400 : 200, result || { ok: false });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/spellcheck') {
        const body = await readJsonBody(req);
        const result = actions.spellcheckText ? await actions.spellcheckText(body || {}) : { ok: false, error: 'Unsupported' };
        sendJson(req, res, result && result.ok === false ? 400 : 200, result || { ok: true, issues: [] });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/spellcheck/add-word') {
        const body = await readJsonBody(req);
        const result = actions.addSpellcheckWord ? await actions.addSpellcheckWord(body || {}) : { ok: false, error: 'Unsupported' };
        sendJson(req, res, result && result.ok === false ? 400 : 200, result || { ok: false });
        return;
      }

      if (req.method === 'GET' && pathname === '/api/spotify/state') {
        const result = actions.getSpotifyState ? await actions.getSpotifyState() : { ok: false, mode: 'idle' };
        sendJson(req, res, 200, result || { ok: true, mode: 'idle' });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/spotify/action') {
        const body = await readJsonBody(req);
        const result = actions.spotifyAction ? await actions.spotifyAction(body || {}) : { ok: false, error: 'Unsupported' };
        sendJson(req, res, result && result.ok === false ? 400 : 200, result || { ok: false });
        return;
      }

      sendJson(req, res, 404, { ok: false, error: 'Not found' });
    } catch (err) {
      sendJson(req, res, 400, { ok: false, error: err.message || 'Bad request' });
    }
  }

  function start(host = '127.0.0.1', port = 17321) {
    return new Promise((resolve, reject) => {
      if (server) {
        resolve(server.address());
        return;
      }
      server = http.createServer((req, res) => {
        handleRequest(req, res);
      });
      server.on('error', (err) => {
        reject(err);
      });
      server.listen(port, host, () => {
        heartbeatTimer = setInterval(() => {
          for (const res of sseClients) {
            try {
              res.write(': keepalive\n\n');
            } catch {
              sseClients.delete(res);
            }
          }
        }, 15000);
        if (heartbeatTimer.unref) heartbeatTimer.unref();
        resolve(server.address());
      });
    });
  }

  function stop() {
    return new Promise((resolve) => {
      if (heartbeatTimer) {
        clearInterval(heartbeatTimer);
        heartbeatTimer = null;
      }
      for (const res of sseClients) {
        try {
          res.end();
        } catch {
          // ignore
        }
      }
      sseClients.clear();
      if (!server) {
        resolve();
        return;
      }
      const s = server;
      server = null;
      s.close(() => resolve());
    });
  }

  return {
    start,
    stop,
    broadcastEvent
  };
}

module.exports = {
  AvatarCache,
  createApiServer
};
