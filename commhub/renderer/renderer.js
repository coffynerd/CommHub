'use strict';

let currentState = null;
let preloadServicePath = '';
let localApiToken = '';
let activeDrawerTab = 'notifications';

function withLocalApiToken(url) {
  const raw = String(url || '').trim();
  if (!raw || !localApiToken) return raw;
  if (!/^http:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?\//i.test(raw)) return raw;
  if (/[?&]token=/.test(raw)) return raw;
  const sep = raw.includes('?') ? '&' : '?';
  return `${raw}${sep}token=${encodeURIComponent(localApiToken)}`;
}
const mountedWebviews = new Map(); // serviceId -> { wrap, wv }
const pendingMountTimers = new Map(); // serviceId -> timeoutId
let latestUpdateCheck = null;
let updatePollTimer = null;
let lastSidebarSig = '';
let lastSettingsServicesSig = '';

const serviceTabsEl = document.getElementById('service-tabs');
const webviewHostEl = document.getElementById('webview-host');
const emptyStateEl = document.getElementById('empty-state');
const drawerEl = document.getElementById('drawer');
const drawerNotifsEl = document.getElementById('drawer-notifications');
const drawerChatsEl = document.getElementById('drawer-chats');
const drawerMediaEl = document.getElementById('drawer-media');
let audioCtx = null;

function playNotificationSound(kind) {
  if (!kind || kind === 'none') return;
  try {
    const AudioCtor = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtor) return;
    if (!audioCtx) audioCtx = new AudioCtor();
    if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
    const now = audioCtx.currentTime;
    const playTone = (freq, startOffset, dur, gainPeak, type = 'sine') => {
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, now + startOffset);
      gain.gain.setValueAtTime(0.0001, now + startOffset);
      gain.gain.exponentialRampToValueAtTime(gainPeak, now + startOffset + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + startOffset + dur);
      osc.connect(gain);
      gain.connect(audioCtx.destination);
      osc.start(now + startOffset);
      osc.stop(now + startOffset + dur + 0.02);
    };
    if (kind === 'pop') {
      playTone(460, 0, 0.09, 0.14, 'triangle');
      playTone(690, 0.03, 0.1, 0.09, 'sine');
    } else if (kind === 'ping') {
      playTone(880, 0, 0.18, 0.12, 'sine');
      playTone(1320, 0.07, 0.22, 0.08, 'sine');
    } else if (kind === 'bell') {
      playTone(659, 0, 0.35, 0.12, 'sine');
      playTone(988, 0.02, 0.28, 0.06, 'triangle');
    } else {
      playTone(587, 0, 0.16, 0.1, 'sine');
      playTone(784, 0.09, 0.24, 0.1, 'sine');
    }
  } catch {
    // Audio playback optional
  }
}

function isChatMutedInState(state, service, chatId, chatName) {
  const list = state && state.notificationPolicy && Array.isArray(state.notificationPolicy.mutedChats)
    ? state.notificationPolicy.mutedChats
    : [];
  const svc = String(service || '').toLowerCase();
  const cid = String(chatId || '').toLowerCase();
  const cname = String(chatName || '').toLowerCase();
  return list.some((m) => {
    if (!m || m.service !== svc) return false;
    if (cid && m.chatId && m.chatId.toLowerCase() === cid) return true;
    if (cname && m.chatName && m.chatName.toLowerCase() === cname) return true;
    return false;
  });
}
const totalUnreadBadgeEl = document.getElementById('total-unread-badge');
const btnDrawerEl = document.getElementById('btn-drawer');
const btnMarkAllReadEl = document.getElementById('btn-mark-all-read');
const btnDndEl = document.getElementById('btn-dnd');
const dndIconEl = document.getElementById('dnd-icon');
const settingsModalEl = document.getElementById('settings-modal');
const toastEl = document.getElementById('toast');

let toastTimer = null;
function showToast(msg) {
  toastEl.textContent = msg;
  toastEl.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.add('hidden'), 2400);
}

function serviceIconSvg(svc) {
  const id = svc.id;
  if (id === 'messenger') {
    return `
      <svg class="svc-svg" viewBox="0 0 36 36" aria-hidden="true">
        <defs>
          <linearGradient id="msgGrad" x1="50%" y1="0%" x2="50%" y2="100%">
            <stop offset="0%" stop-color="#00B2FF"/>
            <stop offset="55%" stop-color="#006AFF"/>
            <stop offset="100%" stop-color="#A033FF"/>
          </linearGradient>
        </defs>
        <path fill="url(#msgGrad)" d="M18 3C9.55 3 3 9.19 3 17.54c0 4.37 1.79 8.27 4.71 10.95.24.22.39.53.4.86l.08 2.69c.03.85.91 1.41 1.69 1.07l3-1.32c.25-.11.54-.13.81-.06 1.36.37 2.81.57 4.31.57 8.45 0 15-6.19 15-14.54C33 9.19 26.45 3 18 3z"/>
        <path fill="#ffffff" d="M20.89 19.86l-3.82-4.08-7.45 4.08 8.2-8.71 3.91 4.08 7.36-4.08-8.2 8.71z"/>
      </svg>
    `;
  }
  if (id === 'whatsapp') {
    return `
      <svg class="svc-svg" viewBox="0 0 36 36" aria-hidden="true">
        <path fill="#25D366" d="M18.02 3C9.83 3 3.2 9.58 3.2 17.7c0 2.61.69 5.15 2 7.39L3 33l8.12-2.12a14.87 14.87 0 0 0 6.9 1.7h.01c8.18 0 14.81-6.58 14.81-14.7C32.84 9.58 26.2 3 18.02 3z"/>
        <path fill="#ffffff" d="M25.03 21.56c-.36-.18-2.14-1.05-2.47-1.17-.33-.12-.57-.18-.81.18-.24.36-.93 1.17-1.14 1.41-.21.24-.42.27-.78.09-.36-.18-1.52-.56-2.9-1.78-1.07-.95-1.8-2.13-2.01-2.49-.21-.36-.02-.55.16-.73.16-.16.36-.42.54-.63.18-.21.24-.36.36-.6.12-.24.06-.45-.03-.63-.09-.18-.81-1.95-1.11-2.67-.29-.7-.59-.61-.81-.62l-.69-.01c-.24 0-.63.09-.96.45-.33.36-1.26 1.23-1.26 3 0 1.77 1.29 3.48 1.47 3.72.18.24 2.54 3.88 6.16 5.44.86.37 1.53.59 2.05.76.86.27 1.65.23 2.27.14.69-.1 2.14-.87 2.44-1.72.3-.84.3-1.56.21-1.71-.09-.15-.33-.24-.69-.42z"/>
      </svg>
    `;
  }
  if (id === 'telegram') {
    return `
      <svg class="svc-svg" viewBox="0 0 36 36" aria-hidden="true">
        <circle cx="18" cy="18" r="15" fill="#26A5E4"/>
        <path fill="#ffffff" d="M25.6 11.4L9.9 17.5c-1.07.43-1.06 1.03-.2 1.29l4.03 1.26 9.33-5.89c.44-.27.84-.12.51.17l-7.56 6.82-.28 4.18c.41 0 .59-.19.82-.41l1.97-1.91 4.1 3.03c.76.42 1.3.2 1.49-.7l2.69-12.69c.27-1.11-.42-1.61-1.2-1.25z"/>
      </svg>
    `;
  }
  if (id === 'discord') {
    return `
      <svg class="svc-svg" viewBox="0 0 36 36" aria-hidden="true">
        <rect x="3" y="3" width="30" height="30" rx="9" fill="#5865F2"/>
        <path fill="#ffffff" d="M24.6 12.1a14.4 14.4 0 0 0-3.6-1.1l-.4.9a13 13 0 0 0-5.2 0l-.4-.9a14.4 14.4 0 0 0-3.6 1.1c-2.3 3.4-2.9 6.8-2.6 10.1a14.6 14.6 0 0 0 4.4 2.2l.9-1.5a9.4 9.4 0 0 1-1.5-.7l.4-.3a10.4 10.4 0 0 0 9.6 0l.4.3a9.4 9.4 0 0 1-1.5.7l.9 1.5a14.6 14.6 0 0 0 4.4-2.2c.4-3.8-.6-7.2-2.2-10.1zm-9.6 8c-.9 0-1.6-.8-1.6-1.8s.7-1.8 1.6-1.8 1.6.8 1.6 1.8-.7 1.8-1.6 1.8zm6 0c-.9 0-1.6-.8-1.6-1.8s.7-1.8 1.6-1.8 1.6.8 1.6 1.8-.7 1.8-1.6 1.8z"/>
      </svg>
    `;
  }
  if (id === 'teams') {
    return `
      <svg class="svc-svg" viewBox="0 0 36 36" aria-hidden="true">
        <circle cx="25.5" cy="11.5" r="3.5" fill="#7B83EB"/>
        <path fill="#5059C9" d="M22 16h8.5a2.5 2.5 0 0 1 2.5 2.5v6a5.5 5.5 0 0 1-5.5 5.5H27a5 5 0 0 1-5-5v-9z"/>
        <circle cx="17.5" cy="10" r="4.5" fill="#7B83EB"/>
        <path fill="#7B83EB" d="M12.5 16h10a3 3 0 0 1 3 3v7.5A7.5 7.5 0 0 1 18 34h-1a7.5 7.5 0 0 1-7.5-7.5V19a3 3 0 0 1 3-3z"/>
        <rect x="4" y="10" width="16" height="16" rx="3.2" fill="#4B53BC"/>
        <path fill="#ffffff" d="M8.5 14h7v2.2h-2.3v6.3h-2.4v-6.3H8.5V14z"/>
      </svg>
    `;
  }
  if (id === 'instagram') {
    return `
      <svg class="svc-svg" viewBox="0 0 36 36" aria-hidden="true">
        <defs>
          <linearGradient id="igGrad" x1="0%" y1="100%" x2="100%" y2="0%">
            <stop offset="0%" stop-color="#F58529"/>
            <stop offset="50%" stop-color="#DD2A7B"/>
            <stop offset="100%" stop-color="#8134AF"/>
          </linearGradient>
        </defs>
        <rect x="4" y="4" width="28" height="28" rx="8" fill="url(#igGrad)"/>
        <rect x="9.5" y="9.5" width="17" height="17" rx="5" fill="none" stroke="#ffffff" stroke-width="2.2"/>
        <circle cx="18" cy="18" r="4.2" fill="none" stroke="#ffffff" stroke-width="2.2"/>
        <circle cx="23.6" cy="12.4" r="1.4" fill="#ffffff"/>
      </svg>
    `;
  }
  if (id === 'spotify') {
    return `
      <svg class="svc-svg" viewBox="0 0 36 36" aria-hidden="true">
        <circle cx="18" cy="18" r="15" fill="#1DB954"/>
        <path fill="none" stroke="#11111b" stroke-width="2.5" stroke-linecap="round" d="M10.5 14.3c4.8-1.4 10.6-1.1 15.1 1.4"/>
        <path fill="none" stroke="#11111b" stroke-width="2.2" stroke-linecap="round" d="M11.6 19c4-1.1 8.8-.8 12.6 1.2"/>
        <path fill="none" stroke="#11111b" stroke-width="1.9" stroke-linecap="round" d="M12.7 23.4c3.2-.8 7-.6 10 1"/>
      </svg>
    `;
  }
  return null;
}

function serviceGlyph(svc) {
  return (svc.name || '?').slice(0, 2).toUpperCase();
}

function mountWebviewForService(svc, state) {
  if (!svc || mountedWebviews.has(svc.id)) return;
  const wrap = document.createElement('div');
  wrap.className = 'service-webview-wrap';
  wrap.dataset.serviceId = svc.id;

  const wv = document.createElement('webview');
  wv.setAttribute('src', svc.url);
  wv.setAttribute('partition', `persist:${svc.id}`);
  if (preloadServicePath) {
    wv.setAttribute('preload', `file://${preloadServicePath}`);
  }
  wv.setAttribute('allowpopups', '');
  wv.setAttribute('webpreferences', 'spellcheck=yes');

  const register = () => {
    try {
      const wcId = wv.getWebContentsId();
      if (wcId) {
        window.commhubShell.registerWebview(svc.id, wcId);
      }
    } catch {
      // webview not attached yet
    }
  };

  wv.addEventListener('did-attach', register);
  wv.addEventListener('dom-ready', register);

  wrap.appendChild(wv);
  webviewHostEl.appendChild(wrap);
  mountedWebviews.set(svc.id, { wrap, wv });

  const activeId = (currentState && currentState.activeService) || (state && state.activeService) || '';
  if (svc.id === activeId) {
    wrap.classList.add('active');
    try { wv.focus(); } catch {}
  }
}

function syncWebviews(state) {
  const spotifyMode = state.spotifyMode === 'remote' ? 'remote' : 'web';
  const enabledServices = (state.services || []).filter((s) => s.enabled && !(s.id === 'spotify' && spotifyMode === 'remote'));
  const enabledIds = new Set(enabledServices.map((s) => s.id));
  const spotifyStageEl = document.getElementById('spotify-stage');
  const showSpotifyStage = state.activeService === 'spotify' && spotifyMode === 'remote';
  if (spotifyStageEl) {
    spotifyStageEl.classList.toggle('hidden', !showSpotifyStage);
  }
  if (webviewHostEl) {
    webviewHostEl.classList.toggle('hidden', showSpotifyStage);
  }

  // Cancel pending mounts for disabled services
  for (const [id, timerId] of pendingMountTimers.entries()) {
    if (!enabledIds.has(id)) {
      clearTimeout(timerId);
      pendingMountTimers.delete(id);
    }
  }

  // Remove disabled services
  for (const [id, entry] of mountedWebviews.entries()) {
    if (!enabledIds.has(id)) {
      entry.wrap.remove();
      mountedWebviews.delete(id);
    }
  }

  // Mount active service (or first enabled) immediately; stagger remaining webviews
  const immediateId =
    enabledServices.some((s) => s.id === state.activeService)
      ? state.activeService
      : (enabledServices[0] ? enabledServices[0].id : '');
  let staggerIndex = 0;

  for (const svc of enabledServices) {
    if (!mountedWebviews.has(svc.id)) {
      if (svc.id === immediateId || svc.id === 'spotify') {
        if (pendingMountTimers.has(svc.id)) {
          clearTimeout(pendingMountTimers.get(svc.id));
          pendingMountTimers.delete(svc.id);
        }
        mountWebviewForService(svc, state);
      } else if (!pendingMountTimers.has(svc.id)) {
        staggerIndex += 1;
        const delayMs = staggerIndex * 1500;
        const timerId = setTimeout(() => {
          pendingMountTimers.delete(svc.id);
          const latestSvc = (currentState && currentState.services || []).find((x) => x.id === svc.id && x.enabled) || svc;
          if (!mountedWebviews.has(svc.id) && latestSvc.enabled) {
            mountWebviewForService(latestSvc, currentState || state);
          }
        }, delayMs);
        pendingMountTimers.set(svc.id, timerId);
      }
    }

    const entry = mountedWebviews.get(svc.id);
    if (entry) {
      if (svc.id === state.activeService) {
        const wasActive = entry.wrap.classList.contains('active');
        entry.wrap.classList.add('active');
        if (!wasActive) {
          try { entry.wv.focus(); } catch {}
        }
      } else {
        entry.wrap.classList.remove('active');
      }
    }
  }

  const allEnabledAny = (state.services || []).some((s) => s.enabled);
  if (!allEnabledAny) {
    emptyStateEl.classList.remove('hidden');
  } else {
    emptyStateEl.classList.add('hidden');
  }
}

function renderSidebar(state) {
  const enabledServices = (state.services || []).filter((s) => s.enabled);
  const sidebarSig = JSON.stringify([
    state.activeService || '',
    enabledServices.map((s) => [s.id, s.name, s.color || '', s.unreadCount || 0])
  ]);
  if (sidebarSig !== lastSidebarSig) {
    lastSidebarSig = sidebarSig;
    serviceTabsEl.innerHTML = '';

    for (const svc of enabledServices) {
      const btn = document.createElement('button');
      btn.className = 'svc-tab' + (svc.id === state.activeService ? ' active' : '');
      btn.dataset.gpId = `svc:${svc.id}`;
      btn.style.setProperty('--svc-color', svc.color || '#89b4fa');
      btn.title = `${svc.name}${svc.unreadCount > 0 ? ` (${svc.unreadCount})` : ''}`;

      const svgHtml = serviceIconSvg(svc);
      if (svgHtml) {
        const iconWrap = document.createElement('span');
        iconWrap.className = 'svc-icon-wrap';
        iconWrap.innerHTML = svgHtml;
        btn.appendChild(iconWrap);
      } else {
        const label = document.createElement('span');
        label.textContent = serviceGlyph(svc);
        btn.appendChild(label);
        const dot = document.createElement('span');
        dot.className = 'svc-dot';
        btn.appendChild(dot);
      }

      if (svc.unreadCount > 0) {
        const badge = document.createElement('span');
        badge.className = 'svc-badge';
        badge.textContent = svc.unreadCount > 99 ? '99+' : String(svc.unreadCount);
        btn.appendChild(badge);
      }

      btn.addEventListener('click', async () => {
        const nextState = await window.commhubShell.switchService(svc.id);
        if (nextState) applyState(nextState);
        if (svc.id === 'spotify' && window.commhubShell.getSpotifyState) {
          window.commhubShell.getSpotifyState({ includePlaylists: true }).catch(() => {});
        }
      });

      serviceTabsEl.appendChild(btn);
    }
  }

  if (state.totalUnread > 0) {
    totalUnreadBadgeEl.textContent = state.totalUnread > 99 ? '99+' : String(state.totalUnread);
    totalUnreadBadgeEl.classList.remove('hidden');
    if (btnMarkAllReadEl) btnMarkAllReadEl.classList.add('has-unread');
  } else {
    totalUnreadBadgeEl.classList.add('hidden');
    if (btnMarkAllReadEl) btnMarkAllReadEl.classList.remove('has-unread');
  }

  if (btnDndEl && dndIconEl) {
    if (state.dnd) {
      btnDndEl.classList.add('dnd-on');
      dndIconEl.textContent = '🔕';
      btnDndEl.title = 'Nie przeszkadzać WŁĄCZONE (kliknij aby wyłączyć)';
    } else {
      btnDndEl.classList.remove('dnd-on');
      dndIconEl.textContent = '🔊';
      btnDndEl.title = 'Powiadomienia aktywne (kliknij aby włączyć DND)';
    }
  }
}

function createAvatarNode(item, svcColor) {
  if (item.avatarUrl) {
    const img = document.createElement('img');
    img.className = 'feed-avatar';
    img.src = withLocalApiToken(item.avatarUrl);
    img.alt = item.chatName || '';
    return img;
  }
  const div = document.createElement('div');
  div.className = 'feed-avatar';
  div.style.background = svcColor || '#45475a';
  const initials = (item.chatName || '?').trim().slice(0, 2).toUpperCase();
  div.textContent = initials;
  return div;
}

function renderDrawer(state) {
  const svcMap = new Map((state.services || []).map((s) => [s.id, s]));

  // Notifications tab
  drawerNotifsEl.innerHTML = '';
  const notifs = state.notifications || [];
  if (notifs.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'feed-empty';
    empty.textContent = 'Brak ostatnich powiadomień. Gdy ktoś napisze na Messengerze lub WhatsAppie, pojawi się tutaj.';
    drawerNotifsEl.appendChild(empty);
  } else {
    for (const n of notifs) {
      const svc = svcMap.get(n.service) || { name: n.service, color: '#89b4fa' };
      const row = document.createElement('div');
      row.className = 'feed-item' + (n.unread ? ' unread' : '');
      row.dataset.gpId = `notif:${n.id}`;

      row.appendChild(createAvatarNode(n, svc.color));

      const main = document.createElement('div');
      main.className = 'feed-main';
      const top = document.createElement('div');
      top.className = 'feed-top';

      const nameEl = document.createElement('span');
      nameEl.className = 'feed-name';
      nameEl.textContent = n.chatName || n.title || 'Wiadomość';

      const pill = document.createElement('span');
      pill.className = 'feed-svc-pill';
      pill.style.background = svc.color || '#45475a';
      pill.textContent = svc.name;

      top.appendChild(nameEl);
      top.appendChild(pill);

      const bodyEl = document.createElement('div');
      bodyEl.className = 'feed-body';
      bodyEl.textContent = n.body || '(brak treści)';

      main.appendChild(top);
      main.appendChild(bodyEl);
      row.appendChild(main);

      const actions = document.createElement('div');
      actions.className = 'feed-actions';
      const copyBtn = document.createElement('button');
      copyBtn.className = 'feed-copy-btn';
      copyBtn.textContent = 'StreamDeck';
      copyBtn.title = 'Kopiuj komendę przycisku dla Stream Deck Neo';
      copyBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        const cmd = `COMM:CHAT:${n.service}:${n.chatName || n.title}`;
        window.commhubShell.copyText(cmd);
        showToast(`Skopiowano: ${cmd}`);
      });
      actions.appendChild(copyBtn);
      row.appendChild(actions);

      row.addEventListener('click', () => {
        window.commhubShell.openNotification(n.id);
      });

      drawerNotifsEl.appendChild(row);
    }
  }

  // Chats tab
  drawerChatsEl.innerHTML = '';
  const chats = state.chats || [];
  if (chats.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'feed-empty';
    empty.textContent = 'Zaloguj się w Messengerze lub WhatsAppie, aby zobaczyć listę czatów.';
    drawerChatsEl.appendChild(empty);
  } else {
    for (const c of chats) {
      const svc = svcMap.get(c.service) || { name: c.service, color: '#89b4fa' };
      const row = document.createElement('div');
      row.className = 'feed-item' + (c.unreadCount > 0 ? ' unread' : '');
      row.dataset.gpId = `chat:${c.service}:${c.chatId || c.chatName}`;

      row.appendChild(createAvatarNode(c, svc.color));

      const main = document.createElement('div');
      main.className = 'feed-main';
      const top = document.createElement('div');
      top.className = 'feed-top';

      const nameEl = document.createElement('span');
      nameEl.className = 'feed-name';
      nameEl.textContent = c.chatName;

      const pill = document.createElement('span');
      pill.className = 'feed-svc-pill';
      pill.style.background = svc.color || '#45475a';
      pill.textContent = c.unreadCount > 0 ? `${svc.name} (${c.unreadCount})` : svc.name;

      top.appendChild(nameEl);
      top.appendChild(pill);

      const bodyEl = document.createElement('div');
      bodyEl.className = 'feed-body';
      bodyEl.textContent = c.preview || c.chatId || '';

      main.appendChild(top);
      main.appendChild(bodyEl);
      row.appendChild(main);

      const actions = document.createElement('div');
      actions.className = 'feed-actions';
      const muted = isChatMutedInState(state, c.service, c.chatId, c.chatName);
      if (c.unreadCount > 0 && window.commhubShell.markChatRead) {
        const readBtn = document.createElement('button');
        readBtn.className = 'feed-mini-btn';
        readBtn.textContent = '✓';
        readBtn.title = 'Oznacz tylko ten czat jako przeczytany';
        readBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          window.commhubShell.markChatRead({ service: c.service, chatId: c.chatId, chatName: c.chatName });
          showToast(`Przeczytane: ${c.chatName}`);
        });
        actions.appendChild(readBtn);
      }
      if (window.commhubShell.toggleMuteChat) {
        const muteBtn = document.createElement('button');
        muteBtn.className = 'feed-mini-btn' + (muted ? ' muted' : '');
        muteBtn.textContent = muted ? '🔕' : '🔔';
        muteBtn.title = muted ? 'Włącz powiadomienia tego czatu' : 'Wycisz powiadomienia tego czatu';
        muteBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          window.commhubShell.toggleMuteChat({ service: c.service, chatId: c.chatId, chatName: c.chatName });
          showToast(muted ? `Odciszono: ${c.chatName}` : `Wyciszono: ${c.chatName}`);
        });
        actions.appendChild(muteBtn);
      }
      const copyBtn = document.createElement('button');
      copyBtn.className = 'feed-copy-btn';
      copyBtn.textContent = 'StreamDeck';
      copyBtn.title = 'Kopiuj komendę przycisku dla Stream Deck Neo';
      copyBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        const cmd = `COMM:CHAT:${c.service}:${c.chatName}`;
        window.commhubShell.copyText(cmd);
        showToast(`Skopiowano: ${cmd}`);
      });
      actions.appendChild(copyBtn);
      row.appendChild(actions);

      row.addEventListener('click', () => {
        window.commhubShell.openChat({
          service: c.service,
          chatId: c.chatId,
          chatName: c.chatName
        });
      });

      drawerChatsEl.appendChild(row);
    }
  }

  // Recent Media tab
  if (drawerMediaEl) {
    drawerMediaEl.innerHTML = '';
    const media = Array.isArray(state.recentMedia) ? state.recentMedia : [];
    if (media.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'feed-empty';
      empty.textContent = 'Brak zapisanych ostatnio zdjęć. Otwórz rozmowę ze zdjęciami, aby pojawiły się tutaj.';
      drawerMediaEl.appendChild(empty);
    } else {
      const grid = document.createElement('div');
      grid.className = 'media-grid';
      const baseApi = `http://127.0.0.1:${state.apiPort || 17321}`;
      for (const item of media) {
        const card = document.createElement('div');
        card.className = 'media-card';
        const img = document.createElement('img');
        img.className = 'media-thumb';
        img.src = withLocalApiToken(`${baseApi}${item.path}`);
        img.alt = item.chatName || item.sender || 'Zdjęcie';
        img.addEventListener('click', () => {
          window.commhubShell.openChat({
            service: item.service,
            chatId: item.chatId,
            chatName: item.chatName
          });
        });
        const meta = document.createElement('div');
        meta.className = 'media-meta';
        meta.textContent = `${item.serviceName || item.service} • ${item.chatName || item.sender || 'Czat'}`;
        const saveBtn = document.createElement('button');
        saveBtn.className = 'btn btn-ghost btn-sm';
        saveBtn.textContent = '💾 Zapisz';
        saveBtn.addEventListener('click', async () => {
          const ext = item.mime === 'image/png' ? 'png' : (item.mime === 'image/webp' ? 'webp' : 'jpg');
          const res = await window.commhubShell.saveMedia(item.key, `commhub-${item.service}-${item.key}.${ext}`);
          if (res && res.ok) showToast(`Zapisano zdjęcie: ${res.path}`);
          else if (res && !res.canceled) showToast(res.error || 'Błąd zapisu');
        });
        card.appendChild(img);
        card.appendChild(meta);
        card.appendChild(saveBtn);
        grid.appendChild(card);
      }
      drawerMediaEl.appendChild(grid);
    }
  }
}

function renderSettings(state) {
  const modeHintEl = document.getElementById('session-mode-hint');
  if (modeHintEl) {
    const modeLabel = state.isForegroundApp
      ? '🎮 Pełna aplikacja (Non-Steam Game — korzysta z listy „🖥️ Aplikacja”, m.in. MS Teams)'
      : state.sessionMode === 'gaming'
        ? '🎮 Usługa w tle (Tryb gamingowy / Decky)'
        : '🖥️ Tryb pulpitu';
    modeHintEl.innerHTML =
      `<strong>Aktywna sesja:</strong> ${modeLabel}<br>` +
      `<small style="opacity:0.82">Ustawienia <strong>Aplikacja</strong> (Pulpit i CommHub uruchomiony jako gra) oraz <strong>W tle / Decky</strong> (tylko podczas innych gier) są osobne — MS Teams może być dostępny w pełnym oknie CommHub i jednocześnie wyłączony w tle (0% RAM/CPU).</small>`;
  }
  const listEl = document.getElementById('settings-services-list');
  const svcSig = JSON.stringify([
    state.sessionMode || '',
    state.effectiveServiceMode || '',
    Boolean(state.isForegroundApp),
    (state.services || []).map((s) => [s.id, s.name, s.url, s.color, Boolean(s.enabledDesktop ?? s.enabled), Boolean(s.enabledGaming ?? s.enabled)])
  ]);
  if (svcSig !== lastSettingsServicesSig) {
    lastSettingsServicesSig = svcSig;
    listEl.innerHTML = '';

    for (const svc of state.services || []) {
      const row = document.createElement('div');
      row.className = 'svc-cfg-row';

      const info = document.createElement('div');
      info.className = 'svc-cfg-info';
      const sw = document.createElement('span');
      sw.className = 'svc-cfg-swatch';
      sw.style.background = svc.color;

      const txt = document.createElement('div');
      const titleStrong = document.createElement('strong');
      titleStrong.textContent = svc.name;
      const urlDiv = document.createElement('div');
      urlDiv.className = 'svc-cfg-url';
      urlDiv.textContent = svc.url;
      txt.appendChild(titleStrong);
      txt.appendChild(urlDiv);
      info.appendChild(sw);
      info.appendChild(txt);

      const actions = document.createElement('div');
      actions.className = 'svc-cfg-actions';

      const makeModeToggle = (mode, labelText, checked) => {
        const lbl = document.createElement('label');
        lbl.className = 'svc-mode-toggle';
        const chk = document.createElement('input');
        chk.type = 'checkbox';
        chk.dataset.gpId = `cfg:${mode}:${svc.id}`;
        chk.checked = Boolean(checked);
        chk.addEventListener('change', () => {
          window.commhubShell.toggleService(svc.id, chk.checked, mode);
        });
        const sp = document.createElement('span');
        sp.textContent = labelText;
        lbl.appendChild(chk);
        lbl.appendChild(sp);
        return lbl;
      };

      actions.appendChild(makeModeToggle('desktop', '🖥️ Aplikacja', svc.enabledDesktop ?? svc.enabled));
      actions.appendChild(makeModeToggle('gaming', '🎮 W tle / Decky', svc.enabledGaming ?? svc.enabled));

      if (!svc.builtin) {
        const del = document.createElement('button');
        del.className = 'btn btn-danger btn-sm';
        del.dataset.gpId = `del:${svc.id}`;
        del.textContent = 'Usuń';
        del.addEventListener('click', () => {
          window.commhubShell.removeCustomService(svc.id);
        });
        actions.appendChild(del);
      }

      row.appendChild(info);
      row.appendChild(actions);
      listEl.appendChild(row);
    }
  }

  document.getElementById('opt-dnd').checked = Boolean(state.dnd);
  document.getElementById('opt-suppress-focused').checked = Boolean(state.suppressWhenFocused);
  document.getElementById('opt-close-tray').checked = Boolean(state.closeToTray);
  document.getElementById('opt-start-hidden').checked = Boolean(state.startHidden);

  const np = state.notificationPolicy || {};
  const notifProfileEl = document.getElementById('opt-notif-profile');
  if (notifProfileEl && document.activeElement !== notifProfileEl) {
    notifProfileEl.value = np.profile || 'all';
  }
  const dndSched = np.dndSchedule || {};
  const dndSchedEnEl = document.getElementById('opt-dnd-sched-enabled');
  if (dndSchedEnEl) dndSchedEnEl.checked = Boolean(dndSched.enabled);
  const dndStartEl = document.getElementById('opt-dnd-sched-start');
  if (dndStartEl && document.activeElement !== dndStartEl) dndStartEl.value = dndSched.start || '22:00';
  const dndEndEl = document.getElementById('opt-dnd-sched-end');
  if (dndEndEl && document.activeElement !== dndEndEl) dndEndEl.value = dndSched.end || '07:00';

  const sounds = np.sounds || {};
  const soundsBySvc = sounds.byService || {};
  const soundsEnEl = document.getElementById('opt-sounds-enabled');
  if (soundsEnEl) soundsEnEl.checked = sounds.enabled !== false;
  for (const sid of ['messenger', 'whatsapp', 'discord', 'teams']) {
    const sel = document.getElementById(`opt-sound-${sid}`);
    if (sel && document.activeElement !== sel) {
      sel.value = soundsBySvc[sid] || 'chime';
    }
  }

  const mutedWrap = document.getElementById('muted-chats-list');
  if (mutedWrap) {
    mutedWrap.innerHTML = '';
    const mutedList = Array.isArray(np.mutedChats) ? np.mutedChats : [];
    if (mutedList.length > 0) {
      const lbl = document.createElement('div');
      lbl.className = 'muted-chats-title';
      lbl.textContent = `Wyciszone czaty (${mutedList.length}):`;
      mutedWrap.appendChild(lbl);
      const row = document.createElement('div');
      row.className = 'muted-chats-row';
      for (const m of mutedList) {
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = 'muted-chip';
        chip.textContent = `🔕 ${m.chatName || m.chatId} (${m.service}) ✕`;
        chip.title = 'Kliknij, aby odciszyć';
        chip.addEventListener('click', () => {
          window.commhubShell.toggleMuteChat({ service: m.service, chatId: m.chatId, chatName: m.chatName, muted: false });
        });
        row.appendChild(chip);
      }
      mutedWrap.appendChild(row);
    }
  }

  const hk = state.hotkeys || {};
  const hkEnEl = document.getElementById('opt-hotkeys-enabled');
  if (hkEnEl) hkEnEl.checked = hk.enabled !== false;
  const hkFields = [
    ['opt-hk-toggle', hk.toggleWindow || ''],
    ['opt-hk-mute', hk.discordMute || ''],
    ['opt-hk-deafen', hk.discordDeafen || ''],
    ['opt-hk-dnd', hk.toggleDnd || '']
  ];
  for (const [id, val] of hkFields) {
    const el = document.getElementById(id);
    if (el && document.activeElement !== el) el.value = val;
  }
  const hkStatusBox = document.getElementById('hotkeys-status-box');
  if (hkStatusBox) {
    const hks = state.hotkeysStatus || {};
    const waylandNote = hks.waylandSession
      ? '<br><small style="opacity:0.85">Na Wayland (GNOME) możesz też przypiąć skróty systemowe do: <code>~/bin/commhub-ctl toggle</code>, <code>~/bin/commhub-ctl discord-mute</code>, <code>~/bin/commhub-ctl discord-deafen</code>, <code>~/bin/commhub-ctl dnd toggle</code>.</small>'
      : '';
    const activeEntries = Object.entries(hks.active || {});
    const statusLine = activeEntries.length > 0
      ? activeEntries.map(([k, ok]) => `${escapeHtml(k)}: ${ok ? '🟢' : '⚠️'}`).join(' • ')
      : (hk.enabled === false ? 'Wyłączone' : 'Nieaktywne w tej sesji');
    hkStatusBox.innerHTML = `<strong>Status skrótów:</strong> ${statusLine}${waylandNote}`;
  }
  const hostInput = document.getElementById('opt-api-host');
  if (hostInput && document.activeElement !== hostInput) {
    hostInput.value = state.apiHost || '127.0.0.1';
  }
  const portInput = document.getElementById('opt-api-port');
  if (portInput && document.activeElement !== portInput) {
    portInput.value = state.apiPort || 17321;
  }
  const repoInput = document.getElementById('opt-update-repo');
  if (repoInput && document.activeElement !== repoInput) {
    repoInput.value = state.updateRepo || 'coffynerd/CommHub';
  }
  const powerSelect = document.getElementById('opt-power-profile');
  const pwr = state.power || {};
  if (powerSelect && document.activeElement !== powerSelect) {
    powerSelect.value = pwr.profile || 'auto';
  }
  const powerHint = document.getElementById('power-status-hint');
  if (powerHint) {
    const acTxt = pwr.onAc ? '🔌 Ładowarka / zasilanie sieciowe' : '🔋 Bateria';
    const modeTxt = pwr.effectiveMode === 'battery' ? 'tryb oszczędny' : 'pełna wydajność';
    const voiceTxt = pwr.voiceBoostActive ? '<br>🎙️ <strong>Ochrona rozmowy głosowej aktywna</strong> (brak dławienia audio)' : '';
    powerHint.innerHTML = `${acTxt} • Aktywny: <strong>${modeTxt}</strong>${voiceTxt}<br><small style="opacity:0.8">Rozmowy głosowe i połączenia zawsze działają bez dławienia, nawet na baterii.</small>`;
  }

  const sc = state.spellcheck || {};
  const scSelect = document.getElementById('opt-spellcheck-mode');
  if (scSelect && document.activeElement !== scSelect) {
    if (sc.enabled === false) {
      scSelect.value = 'off';
    } else if (Array.isArray(sc.languages) && sc.languages.length === 1 && sc.languages[0] === 'pl') {
      scSelect.value = 'pl';
    } else {
      scSelect.value = 'pl-en';
    }
  }
  const scHint = document.getElementById('spellcheck-status-hint');
  const scClearBtn = document.getElementById('btn-clear-spellcheck-words');
  const customCount = Array.isArray(sc.customWords) ? sc.customWords.length : 0;
  if (scClearBtn) {
    scClearBtn.classList.toggle('hidden', customCount === 0);
    if (customCount > 0) scClearBtn.textContent = `Wyczyść słownik (${customCount})`;
  }
  if (scHint) {
    const eng = sc.engineInfo && sc.engineInfo.engine === 'hunspell'
      ? 'Hunspell pl_PL (pełny słownik)'
      : 'wbudowany silnik PL (offline)';
    scHint.innerHTML = `Silnik API/Decky: <strong>${escapeHtml(eng)}</strong> • Własne słowa: <strong>${customCount}</strong><br><small style="opacity:0.8">Podkreślone słowa w czatach poprawisz prawym przyciskiem myszy (PPM → podpowiedź / dodaj do słownika).</small>`;
  }

  const spModeEl = document.getElementById('opt-spotify-mode');
  const spMode = state.spotifyMode === 'remote' ? 'remote' : 'web';
  if (spModeEl && document.activeElement !== spModeEl) {
    spModeEl.value = spMode;
  }
  const spModeHint = document.getElementById('spotify-mode-hint');
  if (spModeHint) {
    spModeHint.innerHTML = spMode === 'remote'
      ? 'Aktywny: <strong>lekki pilot (Soloist / MPRIS2)</strong> + przycisk otwierania aplikacji Spotify (Flatpak). Zero zużycia pamięci na kartę WWW.'
      : 'Aktywny: <strong>Spotify Web (open.spotify.com)</strong> z nawigacją padem. W trybie Gaming/Decky karta WWW nadal pozostaje domyślnie wyłączona.';
  }
  renderSoloistWizard(state);

  const baseUrl = `http://${state.apiHost || '127.0.0.1'}:${state.apiPort || 17321}`;
  const isExposed = state.apiHost === '0.0.0.0' || state.apiHost === '::';
  const tokenWarn = isExposed && !state.apiTokenProtected
    ? `<br><span style="color:var(--warning,#f9e2af)">⚠️ API nasłuchuje w sieci (${escapeHtml(state.apiHost)}) bez tokenu — zalecamy ustawić token powyżej!</span>`
    : (state.apiTokenProtected ? `<br><span style="color:var(--success,#a6e3a1)">🔒 API chronione tokenem (X-CommHub-Token)</span>` : '');
  document.getElementById('api-status-box').innerHTML =
    `<strong>Aktywne API lokalne:</strong> <code>${baseUrl}/api/state</code>${tokenWarn}<br>` +
    `Komendy Stream Decka: <code>COMM:INBOX</code>, <code>COMM:SLOT:1</code>, <code>COMM:SERVICE:messenger</code>, <code>COMM:CHAT:whatsapp:Nazwa</code><br>` +
    `Live Discord / CLI: <code>GET /api/discord/live</code>, <code>commhub-ctl discord-mute</code>, <code>commhub-ctl discord-deafen</code>, <code>commhub-ctl discord-last-voice</code>`;
}

function escapeHtml(val) {
  return String(val == null ? '' : val)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function setUpdateStatusBox(html, kind = '') {
  const box = document.getElementById('update-status-box');
  if (!box) return;
  box.className = 'update-status-box' + (kind ? ` ${kind}` : '');
  box.innerHTML = html;
}

function renderUpdateButtons(state) {
  const deckyBtn = document.getElementById('btn-apply-decky');
  if (deckyBtn) {
    const installed = Boolean(state && state.decky && state.decky.deckyInstalled);
    const ver = state && state.decky && state.decky.localDeckyVersion ? ` (v${state.decky.localDeckyVersion})` : '';
    deckyBtn.textContent = installed ? `🎮 Aktualizuj Decky${ver}` : '🎮 Zainstaluj wtyczkę Decky';
  }
  const sudoWrap = document.getElementById('sudo-password-wrap');
  if (sudoWrap && state && state.decky) {
    if (state.decky.deckyNeedsSudo) {
      sudoWrap.classList.remove('hidden');
    } else if (!sudoWrap.dataset.forcedVisible) {
      sudoWrap.classList.add('hidden');
    }
  }
}

function stopUpdatePolling() {
  if (updatePollTimer) {
    clearInterval(updatePollTimer);
    updatePollTimer = null;
  }
}

function startUpdatePolling() {
  stopUpdatePolling();
  updatePollTimer = setInterval(() => {
    refreshUpdateStatusHint();
  }, 2000);
}

function formatTailHtml(tail) {
  if (!Array.isArray(tail) || tail.length === 0) return '';
  return `<br><small style="opacity:0.8;display:block;margin-top:4px;font-family:monospace;">${tail.slice(-4).map(escapeHtml).join('<br>')}</small>`;
}

async function refreshUpdateStatusHint() {
  if (!window.commhubShell.getUpdateStatus) return;
  try {
    const st = await window.commhubShell.getUpdateStatus();
    if (!st || !st.state || st.state === 'idle') {
      stopUpdatePolling();
      if (!latestUpdateCheck && currentState) {
        const deckyInfo = currentState.decky && currentState.decky.deckyInstalled
          ? ` • Decky: <strong>v${escapeHtml(currentState.decky.localDeckyVersion)}</strong>`
          : ' • Decky: <em>niezainstalowana</em>';
        setUpdateStatusBox(`Wersja zainstalowana: <strong>v${escapeHtml(currentState.version || '2.10.0')}</strong>${deckyInfo}`);
      }
      return;
    }
    const tailHtml = formatTailHtml(st.tail);
    if (st.state === 'running') {
      setUpdateStatusBox(`⏳ ${escapeHtml(st.step || 'Trwa instalacja aktualizacji...')}<br>Log: <code>${escapeHtml(st.logPath || '~/.config/commhub/update.log')}</code>${tailHtml}`, 'warn');
      if (!updatePollTimer) startUpdatePolling();
    } else if (st.state === 'done') {
      stopUpdatePolling();
      setUpdateStatusBox(`✅ ${escapeHtml(st.step || 'Aktualizacja zakończona!')}${tailHtml}`, 'ok');
    } else if (st.state === 'error') {
      stopUpdatePolling();
      setUpdateStatusBox(`⚠️ ${escapeHtml(st.step || 'Błąd aktualizacji')} (kod ${escapeHtml(st.exitCode)}).<br>Log: <code>${escapeHtml(st.logPath || '~/.config/commhub/update.log')}</code>${tailHtml}`, 'err');
    }
  } catch {
    // ignore
  }
}

function applyState(state) {
  if (!state) return;
  currentState = state;
  syncWebviews(state);
  renderSidebar(state);
  renderDrawer(state);
  renderSpotifyStage(state);
  if (!settingsModalEl.classList.contains('hidden')) {
    renderSettings(state);
  }
  renderUpdateButtons(state);
  if (window.commhubGamepad && typeof window.commhubGamepad.onDomUpdated === 'function') {
    window.commhubGamepad.onDomUpdated();
  }
}

// UI event bindings
btnDrawerEl.addEventListener('click', () => {
  drawerEl.classList.toggle('hidden');
  btnDrawerEl.classList.toggle('active', !drawerEl.classList.contains('hidden'));
});

document.getElementById('btn-close-drawer').addEventListener('click', () => {
  drawerEl.classList.add('hidden');
  btnDrawerEl.classList.remove('active');
});

document.getElementById('btn-clear-notifs').addEventListener('click', () => {
  window.commhubShell.clearNotifications();
});

async function triggerMarkAllRead() {
  await window.commhubShell.markAllRead();
  showToast('Oznaczono wszystkie powiadomienia jako przeczytane');
}

if (btnMarkAllReadEl) {
  btnMarkAllReadEl.addEventListener('click', triggerMarkAllRead);
}
const btnDrawerMarkReadEl = document.getElementById('btn-drawer-mark-read');
if (btnDrawerMarkReadEl) {
  btnDrawerMarkReadEl.addEventListener('click', triggerMarkAllRead);
}

document.querySelectorAll('.dtab').forEach((btn) => {
  btn.addEventListener('click', () => {
    activeDrawerTab = btn.dataset.tab;
    document.querySelectorAll('.dtab').forEach((b) => b.classList.toggle('active', b === btn));
    drawerNotifsEl.classList.toggle('hidden', activeDrawerTab !== 'notifications');
    drawerChatsEl.classList.toggle('hidden', activeDrawerTab !== 'chats');
    if (drawerMediaEl) drawerMediaEl.classList.toggle('hidden', activeDrawerTab !== 'media');
  });
});

if (btnDndEl) {
  btnDndEl.addEventListener('click', () => {
    window.commhubShell.toggleDnd();
  });
}

document.getElementById('btn-back').addEventListener('click', () => {
  if (currentState && currentState.activeService) {
    window.commhubShell.goBack(currentState.activeService);
  }
});

document.getElementById('btn-reload').addEventListener('click', (e) => {
  if (currentState && currentState.activeService) {
    if (e.shiftKey) {
      window.commhubShell.goHome(currentState.activeService);
      showToast('Powrót do strony głównej komunikatora');
    } else {
      window.commhubShell.reloadService(currentState.activeService);
      showToast('Przeładowano aktywny komunikator');
    }
  }
});

document.getElementById('btn-hide').addEventListener('click', () => {
  window.commhubShell.hideToTray();
});

const btnKeyboardEl = document.getElementById('btn-keyboard');
if (btnKeyboardEl) {
  btnKeyboardEl.addEventListener('click', () => {
    if (currentState && currentState.activeService && window.commhubShell.focusComposer) {
      window.commhubShell.focusComposer(currentState.activeService);
    }
    if (window.commhubShell.openVirtualKeyboard) {
      window.commhubShell.openVirtualKeyboard({ manual: true });
    }
  });
}

function openSettingsModal() {
  if (currentState) renderSettings(currentState);
  settingsModalEl.classList.remove('hidden');
  refreshUpdateStatusHint();
}

document.getElementById('btn-settings').addEventListener('click', openSettingsModal);
document.getElementById('btn-empty-settings').addEventListener('click', openSettingsModal);
document.getElementById('btn-close-settings').addEventListener('click', () => {
  stopUpdatePolling();
  settingsModalEl.classList.add('hidden');
});

document.getElementById('btn-add-custom').addEventListener('click', async () => {
  const name = document.getElementById('custom-svc-name').value.trim();
  const url = document.getElementById('custom-svc-url').value.trim();
  const color = document.getElementById('custom-svc-color').value;
  if (!name || !url) {
    showToast('Podaj nazwę i adres URL usługi');
    return;
  }
  try {
    await window.commhubShell.addCustomService({ name, url, color, type: 'generic', enabled: true });
    document.getElementById('custom-svc-name').value = '';
    document.getElementById('custom-svc-url').value = '';
    showToast(`Dodano ${name}`);
  } catch (err) {
    showToast(err.message || 'Błąd dodawania usługi');
  }
});

document.getElementById('btn-save-settings').addEventListener('click', async () => {
  const repoEl = document.getElementById('opt-update-repo');
  const powerEl = document.getElementById('opt-power-profile');
  const scModeEl = document.getElementById('opt-spellcheck-mode');
  const spModeEl = document.getElementById('opt-spotify-mode');
  const tokenEl = document.getElementById('opt-api-token');
  const notifProfileEl = document.getElementById('opt-notif-profile');
  const dndSchedEnEl = document.getElementById('opt-dnd-sched-enabled');
  const dndStartEl = document.getElementById('opt-dnd-sched-start');
  const dndEndEl = document.getElementById('opt-dnd-sched-end');
  const soundsEnEl = document.getElementById('opt-sounds-enabled');
  const hkEnEl = document.getElementById('opt-hotkeys-enabled');
  if (tokenEl) {
    localApiToken = tokenEl.value.trim();
  }
  await window.commhubShell.updateSettings({
    dnd: document.getElementById('opt-dnd').checked,
    suppressWhenFocused: document.getElementById('opt-suppress-focused').checked,
    closeToTray: document.getElementById('opt-close-tray').checked,
    startHidden: document.getElementById('opt-start-hidden').checked,
    notificationProfile: notifProfileEl ? notifProfileEl.value : undefined,
    dndSchedule: dndSchedEnEl ? {
      enabled: dndSchedEnEl.checked,
      start: (dndStartEl && dndStartEl.value) || '22:00',
      end: (dndEndEl && dndEndEl.value) || '07:00'
    } : undefined,
    notificationSounds: soundsEnEl ? {
      enabled: soundsEnEl.checked,
      byService: {
        messenger: (document.getElementById('opt-sound-messenger') || {}).value || 'chime',
        whatsapp: (document.getElementById('opt-sound-whatsapp') || {}).value || 'pop',
        discord: (document.getElementById('opt-sound-discord') || {}).value || 'ping',
        teams: (document.getElementById('opt-sound-teams') || {}).value || 'bell'
      }
    } : undefined,
    hotkeys: hkEnEl ? {
      enabled: hkEnEl.checked,
      toggleWindow: (document.getElementById('opt-hk-toggle') || {}).value || '',
      discordMute: (document.getElementById('opt-hk-mute') || {}).value || '',
      discordDeafen: (document.getElementById('opt-hk-deafen') || {}).value || '',
      toggleDnd: (document.getElementById('opt-hk-dnd') || {}).value || ''
    } : undefined,
    powerProfile: powerEl ? powerEl.value : undefined,
    spellcheck: scModeEl ? {
      enabled: scModeEl.value !== 'off',
      languages: scModeEl.value === 'pl' ? ['pl'] : ['pl', 'en-US']
    } : undefined,
    spotifyMode: spModeEl ? spModeEl.value : undefined,
    apiHost: document.getElementById('opt-api-host').value.trim(),
    apiPort: Number.parseInt(document.getElementById('opt-api-port').value, 10),
    apiToken: tokenEl ? tokenEl.value.trim() : undefined,
    updateRepo: repoEl ? repoEl.value.trim() : undefined
  });
  showToast('Zapisano ustawienia CommHub');
  settingsModalEl.classList.add('hidden');
});

const btnClearScWordsEl = document.getElementById('btn-clear-spellcheck-words');
if (btnClearScWordsEl) {
  btnClearScWordsEl.addEventListener('click', async () => {
    await window.commhubShell.updateSettings({ spellcheck: { customWords: [] } });
    showToast('Wyczyszczono własny słownik pisowni');
  });
}

const optSpotifyModeEl = document.getElementById('opt-spotify-mode');
if (optSpotifyModeEl) {
  optSpotifyModeEl.addEventListener('change', async () => {
    const mode = optSpotifyModeEl.value === 'remote' ? 'remote' : 'web';
    const nextState = await window.commhubShell.updateSettings({ spotifyMode: mode });
    if (nextState) applyState(nextState);
    showToast(mode === 'remote' ? 'Tryb Spotify: lekki pilot MPRIS2 / spotifyd' : 'Tryb Spotify: Spotify Web (open.spotify.com)');
  });
}

document.querySelectorAll('.btn-sound-test').forEach((btn) => {
  btn.addEventListener('click', () => {
    const sel = document.getElementById(btn.dataset.soundTarget);
    if (sel) playNotificationSound(sel.value);
  });
});

const btnExportCfgEl = document.getElementById('btn-export-config');
if (btnExportCfgEl) {
  btnExportCfgEl.addEventListener('click', async () => {
    const res = await window.commhubShell.exportConfigFile(false);
    if (res && res.ok) showToast(`Wyeksportowano: ${res.path}`);
    else if (res && !res.canceled) showToast(res.error || 'Błąd eksportu');
  });
}

const btnImportCfgEl = document.getElementById('btn-import-config');
if (btnImportCfgEl) {
  btnImportCfgEl.addEventListener('click', async () => {
    const res = await window.commhubShell.importConfigFile();
    if (res && res.ok) {
      if (res.state) applyState(res.state);
      showToast(`Zaimportowano: ${res.path}`);
    } else if (res && !res.canceled) {
      showToast(res.error || 'Błąd importu');
    }
  });
}

const btnGenApiTokenEl = document.getElementById('btn-gen-api-token');
if (btnGenApiTokenEl) {
  btnGenApiTokenEl.addEventListener('click', async () => {
    const tokenEl = document.getElementById('opt-api-token');
    if (!tokenEl || !window.commhubShell.generateApiToken) return;
    const tok = await window.commhubShell.generateApiToken();
    if (tok) {
      tokenEl.value = tok;
      tokenEl.type = 'text';
      showToast('Wygenerowano token API — kliknij „Zapisz ustawienia”');
    }
  });
}

const btnToggleApiTokenEl = document.getElementById('btn-toggle-api-token');
if (btnToggleApiTokenEl) {
  btnToggleApiTokenEl.addEventListener('click', () => {
    const tokenEl = document.getElementById('opt-api-token');
    if (!tokenEl) return;
    tokenEl.type = tokenEl.type === 'password' ? 'text' : 'password';
  });
}

const btnCheckUpdateEl = document.getElementById('btn-check-update');
const btnApplyCommhubEl = document.getElementById('btn-apply-commhub');
const btnApplyDeckyEl = document.getElementById('btn-apply-decky');
const btnApplyBothEl = document.getElementById('btn-apply-both');

function setUpdateButtonsDisabled(disabled) {
  [btnCheckUpdateEl, btnApplyCommhubEl, btnApplyDeckyEl, btnApplyBothEl].forEach((b) => {
    if (b) b.disabled = Boolean(disabled);
  });
}

async function triggerUpdate(target) {
  const repoEl = document.getElementById('opt-update-repo');
  const repoVal = (repoEl && repoEl.value.trim()) || (latestUpdateCheck && latestUpdateCheck.repo) || 'coffynerd/CommHub';
  const sudoWrap = document.getElementById('sudo-password-wrap');
  const pwdEl = document.getElementById('opt-sudo-password');
  let sudoPassword = '';
  if ((target === 'decky' || target === 'both') && pwdEl) {
    sudoPassword = pwdEl.value || '';
    pwdEl.value = '';
  }
  setUpdateButtonsDisabled(true);
  setUpdateStatusBox(`⬇️ Pobieranie instalatora (${escapeHtml(target)}) z GitHuba...`, 'warn');
  try {
    if (repoVal && currentState && repoVal !== currentState.updateRepo) {
      if (tokenEl) {
    localApiToken = tokenEl.value.trim();
  }
  await window.commhubShell.updateSettings({ updateRepo: repoVal });
    }
    const res = await window.commhubShell.applyUpdate({
      target,
      repo: repoVal,
      branch: (latestUpdateCheck && latestUpdateCheck.branch) || '',
      sudoPassword
    });
    sudoPassword = '';
    if (!res || !res.ok) {
      if (res && res.needsSudoPassword) {
        if (sudoWrap) {
          sudoWrap.classList.remove('hidden');
          sudoWrap.dataset.forcedVisible = '1';
        }
        setUpdateStatusBox(`🔐 ${escapeHtml(res.error || 'Wpisz hasło sudo i spróbuj ponownie.')}`, 'warn');
        if (pwdEl) {
          pwdEl.focus();
        }
      } else {
        setUpdateStatusBox(`❌ Nie udało się uruchomić: ${escapeHtml((res && res.error) || 'błąd')}`, 'err');
      }
      setUpdateButtonsDisabled(false);
      return;
    }
    if (sudoWrap && (target === 'decky' || target === 'both')) {
      delete sudoWrap.dataset.forcedVisible;
    }
    setUpdateStatusBox(
      `⏳ Instalacja (${escapeHtml(target)}) uruchomiona w tle (${escapeHtml(res.method || 'bg')})...<br>Log: <code>${escapeHtml(res.logPath || '~/.config/commhub/update.log')}</code>`,
      'warn'
    );
    showToast('Uruchomiono instalację / aktualizację w tle');
    startUpdatePolling();
  } catch (err) {
    sudoPassword = '';
    setUpdateStatusBox(`❌ Błąd: ${escapeHtml(err.message || err)}`, 'err');
  } finally {
    setTimeout(() => setUpdateButtonsDisabled(false), 1200);
  }
}

if (btnCheckUpdateEl) {
  btnCheckUpdateEl.addEventListener('click', async () => {
    const repoEl = document.getElementById('opt-update-repo');
    const repoVal = repoEl ? repoEl.value.trim() : '';
    btnCheckUpdateEl.disabled = true;
    setUpdateStatusBox('🔍 Sprawdzanie repozytorium GitHub...');
    try {
      if (repoVal && currentState && repoVal !== currentState.updateRepo) {
        if (tokenEl) {
    localApiToken = tokenEl.value.trim();
  }
  await window.commhubShell.updateSettings({ updateRepo: repoVal });
      }
      const res = await window.commhubShell.checkUpdates();
      latestUpdateCheck = res;
      if (!res || !res.ok) {
        setUpdateStatusBox(`❌ Błąd sprawdzania: ${escapeHtml((res && res.error) || 'brak połączenia')}`, 'err');
        return;
      }
      const deckyLocal = res.localDeckyVersion ? `v${escapeHtml(res.localDeckyVersion)}` : 'brak';
      const deckyRemote = res.deckyRemoteVersion ? `v${escapeHtml(res.deckyRemoteVersion)}` : '?';
      const deckyLine = `<br>Decky: lokalna <strong>${deckyLocal}</strong> • GitHub <strong>${deckyRemote}</strong>`;
      if (res.updateAvailable || res.deckyUpdateAvailable) {
        setUpdateStatusBox(
          `🆕 Dostępna aktualizacja! CommHub: <strong>v${escapeHtml(res.currentVersion)}</strong> → <strong>v${escapeHtml(res.remoteVersion)}</strong> (${escapeHtml(res.repo)}@${escapeHtml(res.branch)})${deckyLine}`,
          'warn'
        );
      } else {
        setUpdateStatusBox(
          `✅ Masz najnowsze wersje! CommHub: <strong>v${escapeHtml(res.currentVersion)}</strong> (${escapeHtml(res.repo)}@${escapeHtml(res.branch)})${deckyLine}`,
          'ok'
        );
      }
    } catch (err) {
      setUpdateStatusBox(`❌ Błąd: ${escapeHtml(err.message || err)}`, 'err');
    } finally {
      btnCheckUpdateEl.disabled = false;
    }
  });
}

if (btnApplyCommhubEl) btnApplyCommhubEl.addEventListener('click', () => triggerUpdate('commhub'));
if (btnApplyDeckyEl) btnApplyDeckyEl.addEventListener('click', () => triggerUpdate('decky'));
if (btnApplyBothEl) btnApplyBothEl.addEventListener('click', () => triggerUpdate('both'));

document.getElementById('btn-quit-app').addEventListener('click', () => {
  window.commhubShell.quitApp();
});

const sharePickerModalEl = document.getElementById('share-picker-modal');
const shareWindowsGridEl = document.getElementById('share-windows-grid');
const shareScreensGridEl = document.getElementById('share-screens-grid');
const shareGameBannerEl = document.getElementById('share-detected-game-banner');
const shareGameTitleEl = document.getElementById('share-game-title');
const btnShareDetectedGameEl = document.getElementById('btn-share-detected-game');

function closeSharePickerModal(cancel = false) {
  sharePickerModalEl.classList.add('hidden');
  if (cancel) {
    window.commhubShell.cancelSharePicker();
  }
}

function renderShareCard(src, isGame) {
  const card = document.createElement('div');
  card.className = 'share-card' + (isGame ? ' is-game' : '');
  card.title = src.name || '';
  if (src.thumbnail) {
    const img = document.createElement('img');
    img.className = 'share-thumb';
    img.src = src.thumbnail;
    img.alt = src.name || '';
    card.appendChild(img);
  }
  const title = document.createElement('div');
  title.className = 'share-title';
  title.textContent = (isGame ? '🎮 ' : '') + (src.name || src.id);
  card.appendChild(title);
  card.addEventListener('click', () => {
    closeSharePickerModal(false);
    window.commhubShell.selectShareSource(src.id);
  });
  return card;
}

function openSharePickerModal(payload) {
  const detected = payload && payload.detectedGame ? payload.detectedGame : null;
  const windows = (payload && payload.windows) || [];
  const screens = (payload && payload.screens) || [];

  if (detected) {
    shareGameTitleEl.textContent = `🎮 Wykryta gra: ${detected.name}`;
    btnShareDetectedGameEl.onclick = () => {
      closeSharePickerModal(false);
      window.commhubShell.selectShareSource(detected.id);
    };
    shareGameBannerEl.classList.remove('hidden');
  } else {
    shareGameBannerEl.classList.add('hidden');
  }

  shareWindowsGridEl.innerHTML = '';
  for (const w of windows) {
    const isGame = Boolean(detected && detected.id === w.id);
    shareWindowsGridEl.appendChild(renderShareCard(w, isGame));
  }

  shareScreensGridEl.innerHTML = '';
  for (const s of screens) {
    shareScreensGridEl.appendChild(renderShareCard(s, false));
  }

  sharePickerModalEl.classList.remove('hidden');
}

document.getElementById('btn-close-share-picker').addEventListener('click', () => closeSharePickerModal(true));
document.getElementById('btn-cancel-share-picker').addEventListener('click', () => closeSharePickerModal(true));
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !sharePickerModalEl.classList.contains('hidden')) {
    closeSharePickerModal(true);
  }
});

function setSoloistFeedback(html, kind = '') {
  const box = document.getElementById('soloist-feedback-box');
  if (!box) return;
  if (!html) {
    box.classList.add('hidden');
    return;
  }
  box.className = 'update-status-box' + (kind ? ` ${kind}` : '');
  box.innerHTML = html;
  box.classList.remove('hidden');
}

function renderSoloistWizard(state) {
  const box = document.getElementById('soloist-status-box');
  if (!box) return;
  const sp = (state && state.spotify) || {};
  const installed = Boolean(sp.soloistInstalled);
  const configured = Boolean(sp.soloistConfigured);
  const active = Boolean(sp.soloistActive);
  const devInput = document.getElementById('opt-soloist-device-name');
  if (devInput && document.activeElement !== devInput && !devInput.value && sp.soloistDeviceName) {
    devInput.value = sp.soloistDeviceName;
  }
  const btnStart = document.getElementById('btn-soloist-start');
  const btnStop = document.getElementById('btn-soloist-stop');
  const btnReset = document.getElementById('btn-soloist-reset');
  if (btnStart) btnStart.disabled = !configured || active;
  if (btnStop) btnStop.disabled = !active;
  if (btnReset) btnReset.disabled = !installed && !configured && !active;

  box.innerHTML =
    `<strong>Status konfiguracji:</strong> ` +
    `1. Program: ${installed ? '🟢 Pobrany' : '⚪ Brak'} • ` +
    `2. Klucz API: ${configured ? '🟢 Zapisany lokalnie' : '⚪ Nie wpisany'} • ` +
    `3. Usługa: ${active ? `🟢 Aktywna (${escapeHtml(sp.soloistDeviceName || 'Spotify Soloist')})` : '💤 Zatrzymana'}`;
}

(function bindSoloistWizardEvents() {
  const btnDl = document.getElementById('btn-soloist-download');
  const btnImp = document.getElementById('btn-soloist-import');
  const btnDev = document.getElementById('btn-soloist-open-dev');
  const btnToggleKey = document.getElementById('btn-toggle-soloist-key');
  const btnSave = document.getElementById('btn-soloist-save-key');
  const btnStart = document.getElementById('btn-soloist-start');
  const btnStop = document.getElementById('btn-soloist-stop');
  const btnReset = document.getElementById('btn-soloist-reset');

  if (btnToggleKey) {
    btnToggleKey.addEventListener('click', () => {
      const inp = document.getElementById('opt-soloist-api-key');
      if (inp) inp.type = inp.type === 'password' ? 'text' : 'password';
    });
  }
  if (btnDev) {
    btnDev.addEventListener('click', () => {
      if (window.commhubShell.openSpotifyDevelopers) {
        window.commhubShell.openSpotifyDevelopers();
        showToast('Otwarto panel Spotify for Developers');
      }
    });
  }
  if (btnDl) {
    btnDl.addEventListener('click', async () => {
      btnDl.disabled = true;
      setSoloistFeedback('⏳ Pobieranie oficjalnego Spotify Soloist z serwerów Spotify...', 'warn');
      try {
        const res = await window.commhubShell.spotifyAction({ action: 'soloist_download' });
        if (res && res.state) {
          currentState = { ...currentState, spotify: res.state };
          renderSoloistWizard(currentState);
        }
        if (res && res.ok) {
          setSoloistFeedback('✅ Krok 1 gotowy! Teraz kliknij „Otwórz Spotify Developers”, skopiuj swój Soloist API Key i wklej go poniżej.', 'ok');
          showToast('Pobrano oficjalny Spotify Soloist');
        } else {
          setSoloistFeedback(`⚠️ ${escapeHtml((res && res.error) || 'Nie udało się pobrać pliku.')}`, 'err');
        }
      } finally {
        btnDl.disabled = false;
      }
    });
  }
  if (btnImp) {
    btnImp.addEventListener('click', async () => {
      if (!window.commhubShell.pickSoloistFile) return;
      setSoloistFeedback('⏳ Wybieranie pliku Spotify Soloist...', 'warn');
      const res = await window.commhubShell.pickSoloistFile();
      if (res && res.canceled) {
        setSoloistFeedback('');
        return;
      }
      if (res && res.state) {
        currentState = { ...currentState, spotify: res.state };
        renderSoloistWizard(currentState);
      }
      if (res && res.ok) {
        setSoloistFeedback('✅ Krok 1 gotowy! Plik został zainstalowany lokalnie.', 'ok');
        showToast('Zainstalowano plik Spotify Soloist');
      } else {
        setSoloistFeedback(`⚠️ ${escapeHtml((res && res.error) || 'Błąd importu pliku.')}`, 'err');
      }
    });
  }
  if (btnSave) {
    btnSave.addEventListener('click', async () => {
      const keyEl = document.getElementById('opt-soloist-api-key');
      const nameEl = document.getElementById('opt-soloist-device-name');
      const apiKey = keyEl ? keyEl.value.trim() : '';
      const deviceName = nameEl ? nameEl.value.trim() : '';
      if (!apiKey) {
        setSoloistFeedback('⚠️ Wklej najpierw swój prywatny Spotify Soloist API Key.', 'warn');
        if (keyEl) keyEl.focus();
        return;
      }
      btnSave.disabled = true;
      setSoloistFeedback('⏳ Zapisywanie klucza lokalnie i uruchamianie usługi Soloist...', 'warn');
      try {
        const res = await window.commhubShell.spotifyAction({
          action: 'soloist_save_key',
          apiKey,
          deviceName
        });
        if (keyEl) {
          keyEl.value = '';
          keyEl.type = 'password';
        }
        if (res && res.state) {
          currentState = { ...currentState, spotify: res.state };
          renderSoloistWizard(currentState);
          renderSpotifyStage(currentState);
        }
        if (res && res.ok) {
          setSoloistFeedback(`✅ Gotowe! Otwórz Spotify na telefonie i wybierz urządzenie <strong>„${escapeHtml(res.deviceName || deviceName || 'CommHub')}”</strong>.`, 'ok');
          showToast('Spotify Soloist skonfigurowany i uruchomiony!');
        } else {
          setSoloistFeedback(`⚠️ ${escapeHtml((res && res.error) || 'Nie udało się zapisać klucza.')}`, 'err');
        }
      } finally {
        btnSave.disabled = false;
      }
    });
  }
  if (btnStart) {
    btnStart.addEventListener('click', async () => {
      const res = await window.commhubShell.spotifyAction({ action: 'soloist_start' });
      if (res && res.state) {
        currentState = { ...currentState, spotify: res.state };
        renderSoloistWizard(currentState);
        renderSpotifyStage(currentState);
      }
      if (res && res.ok) {
        setSoloistFeedback('🟢 Usługa Spotify Soloist uruchomiona.', 'ok');
        showToast('Uruchomiono Spotify Soloist');
      } else {
        setSoloistFeedback(`⚠️ ${escapeHtml((res && res.error) || 'Błąd uruchamiania Soloist')}`, 'err');
      }
    });
  }
  if (btnStop) {
    btnStop.addEventListener('click', async () => {
      const res = await window.commhubShell.spotifyAction({ action: 'soloist_stop' });
      if (res && res.state) {
        currentState = { ...currentState, spotify: res.state };
        renderSoloistWizard(currentState);
        renderSpotifyStage(currentState);
      }
      setSoloistFeedback('💤 Usługa Spotify Soloist zatrzymana (0% CPU/RAM).', '');
      showToast('Zatrzymano Spotify Soloist');
    });
  }
  if (btnReset) {
    btnReset.addEventListener('click', async () => {
      const res = await window.commhubShell.spotifyAction({ action: 'soloist_reset' });
      if (res && res.state) {
        currentState = { ...currentState, spotify: res.state };
        renderSoloistWizard(currentState);
        renderSpotifyStage(currentState);
      }
      setSoloistFeedback('Usunięto lokalną konfigurację i klucz Spotify Soloist.', '');
      showToast('Zresetowano Spotify Soloist');
    });
  }
})();

// Lightweight Spotify Remote Stage rendering & actions (Soloist / MPRIS2 + Flatpak)
function renderSpotifyStage(state) {
  const sp = (state && state.spotify) || {};
  const badgeEl = document.getElementById('sp-source-badge');
  const btnStart = document.getElementById('sp-btn-start');
  const btnStop = document.getElementById('sp-btn-stop');
  const btnFlatpak = document.getElementById('sp-btn-open-flatpak');
  const errEl = document.getElementById('sp-error-box');
  const coverEl = document.getElementById('sp-cover');
  const coverPhEl = document.getElementById('sp-cover-placeholder');
  const trackEl = document.getElementById('sp-track');
  const artistEl = document.getElementById('sp-artist');
  const deviceEl = document.getElementById('sp-device');
  const posEl = document.getElementById('sp-time-pos');
  const durEl = document.getElementById('sp-time-dur');
  const fillEl = document.getElementById('sp-progress-fill');
  const playBtn = document.getElementById('sp-btn-play');
  const shufBtn = document.getElementById('sp-btn-shuffle');
  const repBtn = document.getElementById('sp-btn-repeat');
  const volLabel = document.getElementById('sp-vol-label');
  if (!badgeEl) return;

  if (sp.mode === 'soloist') {
    const qTag = sp.audioQuality ? ` • ${sp.audioQuality}` : '';
    badgeEl.textContent = `⚡ Spotify Soloist${qTag}`;
    badgeEl.classList.remove('idle');
  } else if (sp.mode === 'mpris') {
    const padTag = sp.gamepadBridgeActive ? ' • 🎮 Pad aktywny' : '';
    badgeEl.textContent = `Lokalny • ${sp.localLauncher || 'MPRIS2'}${padTag}`;
    badgeEl.classList.remove('idle');
  } else if (sp.mode === 'standby') {
    badgeEl.textContent = sp.soloistActive
      ? '🟢 Spotify Soloist gotowy'
      : (sp.spotifydActive ? '🟢 spotifyd gotowy (~15 MB RAM)' : 'Lokalny Spotify gotowy');
    badgeEl.classList.remove('idle');
  } else {
    badgeEl.textContent = sp.gamepadBridgeActive ? '🎮 Pad aktywny (Flatpak)' : 'Uśpiony (0% CPU/RAM)';
    badgeEl.classList.toggle('idle', !sp.gamepadBridgeActive);
  }

  if (btnStart) {
    btnStart.classList.toggle('hidden', Boolean(sp.localRunning));
    btnStart.textContent = sp.soloistConfigured ? '▶ Uruchom Soloist' : '▶ Uruchom Spotify w tle';
  }
  if (btnStop) {
    btnStop.classList.toggle('hidden', !sp.localRunning);
    btnStop.textContent = sp.soloistActive ? '⏹ Wyłącz Soloist' : '⏹ Wyłącz Spotify';
  }
  if (btnFlatpak) {
    btnFlatpak.textContent = '🎮 Pokaż okno Spotify (z padem)';
  }

  if (errEl) {
    errEl.textContent = sp.error || '';
    errEl.classList.toggle('hidden', !sp.error);
  }

  if (coverEl && coverPhEl) {
    if (sp.albumArt && /^https:\/\/i\.scdn\.co\//i.test(sp.albumArt)) {
      if (coverEl.getAttribute('src') !== sp.albumArt) coverEl.src = sp.albumArt;
      coverEl.classList.remove('hidden');
      coverPhEl.classList.add('hidden');
    } else {
      coverEl.classList.add('hidden');
      coverPhEl.classList.remove('hidden');
    }
  }

  if (trackEl) {
    trackEl.textContent = sp.track || (
      sp.mode === 'standby' && sp.soloistActive
        ? 'Spotify Soloist aktywny — gotowy na telefon'
        : (sp.mode === 'standby' && sp.spotifydActive ? 'spotifyd aktywny — gotowy na telefon' : 'Nic nie jest odtwarzane')
    );
  }
  if (artistEl) {
    artistEl.textContent = sp.artist
      ? (sp.album ? `${sp.artist} • ${sp.album}` : sp.artist)
      : sp.mode === 'standby' && sp.soloistActive
        ? `Otwórz Spotify na telefonie → Urządzenia Connect → wybierz „${sp.soloistDeviceName || 'Steam Deck'}”`
        : sp.mode === 'standby' && sp.spotifydActive
          ? `Otwórz Spotify na telefonie → Urządzenia Connect → wybierz „${sp.spotifydDeviceName || 'Steam Deck'}”`
          : 'Uruchom Soloist (lub Spotify Flatpak) i wybierz urządzenie w telefonie';
  }
  if (deviceEl) {
    deviceEl.textContent = sp.device ? `📱 ${sp.device}` : '';
    deviceEl.classList.toggle('hidden', !sp.device);
  }
  if (posEl) posEl.textContent = sp.progress || '0:00';
  if (durEl) durEl.textContent = sp.duration || '0:00';
  if (fillEl) {
    const pct = sp.durationMs > 0 ? Math.max(0, Math.min(100, (sp.progressMs / sp.durationMs) * 100)) : 0;
    fillEl.style.width = `${pct.toFixed(1)}%`;
  }
  if (playBtn) playBtn.textContent = sp.playing ? '⏸' : '▶';
  if (shufBtn) shufBtn.classList.toggle('active', Boolean(sp.shuffle));
  if (repBtn) {
    repBtn.classList.toggle('active', sp.repeat === 'context' || sp.repeat === 'track');
    repBtn.textContent = sp.repeat === 'track' ? '🔂' : '🔁';
  }
  if (volLabel) volLabel.textContent = `${Number.isFinite(sp.volume) ? sp.volume : 100}%`;

  const gpLogStatus = document.getElementById('sp-gamepad-log-status');
  const gpLogBox = document.getElementById('sp-gamepad-log-box');
  if (gpLogStatus) {
    gpLogStatus.textContent = sp.gamepadBridgeActive
      ? '🟢 Port CDP (127.0.0.1:19222) aktywny — mostek pada podpięty'
      : '🔴 Port CDP (127.0.0.1:19222) nieaktywny — brak połączenia z oknem Spotify';
  }
  if (gpLogBox) {
    const lines = Array.isArray(sp.gamepadBridgeLog) ? sp.gamepadBridgeLog : [];
    gpLogBox.textContent = lines.length > 0
      ? lines.join('\n')
      : 'Brak wpisów w ~/.config/commhub/spotify-gamepad.log (kliknij „Pokaż okno Spotify (z padem)”, aby zapisać log startu).';
  }
}

(function bindSpotifyStageEvents() {
  const bindClick = (id, fn) => {
    const el = document.getElementById(id);
    if (el) el.addEventListener('click', fn);
  };
  const spAct = async (payload, okMsg = '') => {
    if (!window.commhubShell.spotifyAction) return;
    const res = await window.commhubShell.spotifyAction(payload);
    if (res && res.ok) {
      if (okMsg) showToast(okMsg);
    } else if (res && res.error) {
      showToast(res.error);
    }
    if (res && res.state) {
      currentState = { ...currentState, spotify: res.state };
      renderSpotifyStage(currentState);
    }
  };
  bindClick('sp-btn-start', () => spAct({ action: 'start' }, 'Uruchamianie Spotify w tle...'));
  bindClick('sp-btn-stop', () => spAct({ action: 'stop' }, 'Wyłączono Spotify'));
  bindClick('sp-btn-open-flatpak', () => spAct({ action: 'open_flatpak' }, 'Otwieranie Spotify Flatpak ze sterowaniem padem...'));
  bindClick('sp-btn-refresh', () => spAct({ action: 'refresh' }));
  bindClick('sp-btn-log', () => {
    const card = document.getElementById('sp-gamepad-log-card');
    if (card) {
      card.classList.toggle('hidden');
      if (!card.classList.contains('hidden')) {
        spAct({ action: 'refresh' });
      }
    }
  });
  bindClick('sp-btn-play', () => spAct({ action: 'play_pause' }));
  bindClick('sp-btn-prev', () => spAct({ action: 'prev' }));
  bindClick('sp-btn-next', () => spAct({ action: 'next' }));
  bindClick('sp-btn-shuffle', () => spAct({ action: 'shuffle' }));
  bindClick('sp-btn-repeat', () => spAct({ action: 'repeat' }));
  bindClick('sp-btn-vol-down', () => spAct({ action: 'volume_delta', delta: -10 }));
  bindClick('sp-btn-vol-up', () => spAct({ action: 'volume_delta', delta: 10 }));
})();

// Bootstrap
(async function init() {
  const initial = await window.commhubShell.getInitialData();
  preloadServicePath = initial.preloadServicePath || '';
  const tokenInputInit = document.getElementById('opt-api-token');
  localApiToken = initial.apiToken || '';
  if (tokenInputInit) {
    tokenInputInit.value = localApiToken;
  }
  applyState(initial.state);
  window.commhubShell.onStateUpdate(applyState);
  window.commhubShell.onNewNotification((notif) => {
    if (notif && !notif.silent && notif.sound && notif.sound !== 'none') {
      playNotificationSound(notif.sound);
    }
  });
  window.commhubShell.onOpenSharePicker(openSharePickerModal);

  if (window.commhubGamepad && typeof window.commhubGamepad.init === 'function') {
    window.commhubGamepad.init({
      isForegroundApp: Boolean(initial.isForegroundApp),
      isLowPower: Boolean(initial.isLowPower),
      getState: () => currentState,
      showToast,
      toggleDrawer: () => {
        drawerEl.classList.toggle('hidden');
        btnDrawerEl.classList.toggle('active', !drawerEl.classList.contains('hidden'));
      },
      toggleSettings: () => {
        if (settingsModalEl.classList.contains('hidden')) {
          openSettingsModal();
        } else {
          settingsModalEl.classList.add('hidden');
        }
      },
      closeOverlays: () => {
        if (!sharePickerModalEl.classList.contains('hidden')) {
          closeSharePickerModal(true);
        } else if (!settingsModalEl.classList.contains('hidden')) {
          settingsModalEl.classList.add('hidden');
        } else if (!drawerEl.classList.contains('hidden')) {
          drawerEl.classList.add('hidden');
          btnDrawerEl.classList.remove('active');
        }
      }
    });
  }
})();
