'use strict';

function createUnreadTracker() {
  const rawUnreadByService = new Map();       // serviceId -> number
  const ackedBaselineByService = new Map();   // serviceId -> number
  const zeroStreakByService = new Map();      // serviceId -> consecutive rawU === 0 count
  const ackedChatByKey = new Map();           // `${serviceId}::${key}` -> { rawUnread, preview }

  function normalizeChatKey(serviceId, chatId, chatName) {
    const svc = String(serviceId || '').trim().toLowerCase();
    const idOrName = String(chatId || chatName || '').trim().toLowerCase();
    return `${svc}::${idOrName}`;
  }

  function applyScrape(serviceId, rawServiceUnread, rawChats) {
    const svc = String(serviceId || '').trim().toLowerCase();
    const rawU = Math.max(0, Number.parseInt(rawServiceUnread || 0, 10) || 0);
    rawUnreadByService.set(svc, rawU);

    const list = Array.isArray(rawChats) ? rawChats : [];
    const chats = list.map((c) => {
      const rawC = Math.max(0, Number.parseInt(c.unreadCount || 0, 10) || 0);
      const preview = String(c.preview || '').trim();
      const ck = normalizeChatKey(svc, c.chatId, c.chatName);
      const acked = ackedChatByKey.get(ck);
      let effC = rawC;

      if (acked) {
        if (rawC === 0) {
          ackedChatByKey.delete(ck);
          effC = 0;
        } else if (rawC <= acked.rawUnread && (svc === 'discord' || !preview || preview === acked.preview)) {
          effC = 0;
        } else {
          ackedChatByKey.delete(ck);
          effC = (svc !== 'discord' && preview && preview !== acked.preview) ? rawC : Math.max(1, rawC - acked.rawUnread);
        }
      }

      return {
        ...c,
        rawUnreadCount: rawC,
        unreadCount: effC
      };
    });

    let base = ackedBaselineByService.get(svc) || 0;
    if (base > 0) {
      if (rawU === 0) {
        const streak = (zeroStreakByService.get(svc) || 0) + 1;
        if (streak >= 3) {
          ackedBaselineByService.delete(svc);
          zeroStreakByService.delete(svc);
          base = 0;
        } else {
          zeroStreakByService.set(svc, streak);
        }
      } else {
        zeroStreakByService.delete(svc);
        if (rawU < base) {
          base = rawU;
          ackedBaselineByService.set(svc, base);
        }
      }
    } else {
      zeroStreakByService.delete(svc);
    }

    const effChatsCount = chats.reduce((acc, c) => acc + (c.unreadCount > 0 ? 1 : 0), 0);
    const effectiveUnread = Math.max(0, rawU - base, effChatsCount);

    return {
      effectiveUnread,
      chats
    };
  }

  function markRead(serviceIds, currentUnreadByService, currentChatsByService) {
    const ids = Array.isArray(serviceIds) ? serviceIds : [];
    for (const rawSvc of ids) {
      const svc = String(rawSvc || '').trim().toLowerCase();
      if (!svc) continue;
      const curU = currentUnreadByService ? (currentUnreadByService.get(svc) || 0) : 0;
      const rawU = Math.max(rawUnreadByService.get(svc) || 0, curU);
      if (rawU > 0) {
        ackedBaselineByService.set(svc, rawU);
      } else {
        ackedBaselineByService.delete(svc);
      }

      const svcChats = currentChatsByService ? (currentChatsByService.get(svc) || []) : [];
      for (const c of svcChats) {
        const rawC = Math.max(c.rawUnreadCount || 0, c.unreadCount || 0);
        const ck = normalizeChatKey(svc, c.chatId, c.chatName);
        if (rawC > 0) {
          ackedChatByKey.set(ck, {
            rawUnread: rawC,
            preview: String(c.preview || '').trim()
          });
        }
      }
    }
  }

  function onRealIncomingNotification(serviceId, chatId, chatName) {
    const svc = String(serviceId || '').trim().toLowerCase();
    if (!svc) return;
    if (ackedBaselineByService.has(svc)) {
      const prev = ackedBaselineByService.get(svc) || 0;
      if (prev <= 1) {
        ackedBaselineByService.delete(svc);
      } else {
        ackedBaselineByService.set(svc, prev - 1);
      }
    }
    const ckPrimary = normalizeChatKey(svc, chatId, chatName);
    ackedChatByKey.delete(ckPrimary);
    if (chatName) {
      const ckByName = normalizeChatKey(svc, '', chatName);
      ackedChatByKey.delete(ckByName);
    }
  }

  function markChatRead(serviceId, chatId, chatName, currentUnreadByService, currentChatsByService) {
    const svc = String(serviceId || '').trim().toLowerCase();
    if (!svc) return 0;
    const cid = String(chatId || '').trim().toLowerCase();
    const cname = String(chatName || '').trim().toLowerCase();
    const svcChats = currentChatsByService ? (currentChatsByService.get(svc) || []) : [];
    let matchedCount = 0;

    for (const c of svcChats) {
      const ccid = String(c.chatId || '').trim().toLowerCase();
      const ccname = String(c.chatName || '').trim().toLowerCase();
      const isMatch = (cid && ccid && cid === ccid) || (cname && ccname && cname === ccname);
      if (!isMatch) continue;
      const rawC = Math.max(c.rawUnreadCount || 0, c.unreadCount || 0);
      if (c.unreadCount > 0) matchedCount += 1;
      if (rawC > 0) {
        const ck = normalizeChatKey(svc, c.chatId, c.chatName);
        ackedChatByKey.set(ck, {
          rawUnread: rawC,
          preview: String(c.preview || '').trim()
        });
      }
      c.unreadCount = 0;
    }

    if (matchedCount === 0 && (cid || cname)) {
      const ck = normalizeChatKey(svc, chatId, chatName);
      ackedChatByKey.set(ck, {
        rawUnread: 1,
        preview: ''
      });
    }

    const curU = currentUnreadByService ? (currentUnreadByService.get(svc) || 0) : 0;
    const remainingUnreadChats = svcChats.reduce((acc, c) => acc + (c.unreadCount > 0 ? 1 : 0), 0);
    const nextUnread = Math.max(remainingUnreadChats, Math.max(0, curU - Math.max(1, matchedCount)));
    if (remainingUnreadChats === 0 && curU <= Math.max(1, matchedCount)) {
      const rawU = Math.max(rawUnreadByService.get(svc) || 0, curU);
      if (rawU > 0) {
        ackedBaselineByService.set(svc, rawU);
      }
      return 0;
    }
    return nextUnread;
  }

  return {
    applyScrape,
    markRead,
    markChatRead,
    onRealIncomingNotification
  };
}

module.exports = {
  createUnreadTracker
};
