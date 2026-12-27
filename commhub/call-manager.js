'use strict';

function createCallManager({ graceMs = 1500, cooldownMs = 5000, staleMs = 60000, notifTimeoutMs = 25000 } = {}) {
  let activeCall = null;
  let seq = 0;
  let testExpiresAt = 0;
  let notifExpiresAt = 0;
  const pendingMissByService = new Map(); // serviceId -> firstMissTs
  const cooldownUntilByKey = new Map();   // `${service}::${callerLower}` -> untilTs

  function cooldownKey(serviceId, callerName) {
    return `${String(serviceId || '').toLowerCase()}::${String(callerName || '').trim().toLowerCase()}`;
  }

  function pruneExpired(now = Date.now()) {
    for (const [k, until] of cooldownUntilByKey.entries()) {
      if (now >= until) cooldownUntilByKey.delete(k);
    }
    if (!activeCall) return false;
    if (activeCall.test && testExpiresAt > 0 && now >= testExpiresAt) {
      activeCall = null;
      testExpiresAt = 0;
      notifExpiresAt = 0;
      return true;
    }
    if (activeCall.source === 'notification' && notifExpiresAt > 0 && now >= notifExpiresAt) {
      activeCall = null;
      notifExpiresAt = 0;
      return true;
    }
    if (!activeCall.test && activeCall.source !== 'notification' && now - activeCall.updatedAt > staleMs) {
      activeCall = null;
      return true;
    }
    return false;
  }

  function cloneCall(c) {
    return c ? { ...c } : null;
  }

  function reportServiceCall(serviceId, callInfo, now = Date.now()) {
    const expired = pruneExpired(now);
    const svc = String(serviceId || '').trim().toLowerCase();
    if (!svc) return { changed: expired, event: expired ? 'ended' : null, call: cloneCall(activeCall) };

    const isPresent = Boolean(callInfo && (callInfo.active !== false));

    if (isPresent) {
      const incomingSource = callInfo.source === 'notification' ? 'notification' : (callInfo.source === 'test' ? 'test' : 'dom');
      const callerName = String(callInfo.callerName || '').trim() || 'Nieznany kontakt';
      const ck = cooldownKey(svc, callerName);
      const cdUntil = cooldownUntilByKey.get(ck) || 0;
      if (now < cdUntil) {
        return { changed: expired, event: expired ? 'ended' : null, call: cloneCall(activeCall) };
      }

      // Do not let a notification overwrite an active DOM-confirmed call for the same service
      if (incomingSource === 'notification' && activeCall && !activeCall.test && activeCall.source === 'dom' && activeCall.service === svc) {
        return { changed: expired, event: expired ? 'ended' : null, call: cloneCall(activeCall) };
      }

      pendingMissByService.delete(svc);
      const callType = String(callInfo.callType || 'audio').toLowerCase() === 'video' ? 'video' : 'audio';
      const serviceName = String(callInfo.serviceName || svc).trim();
      const serviceColor = String(callInfo.serviceColor || '#5865f2').trim();
      const avatarKey = callInfo.avatarKey || null;
      const avatarUrl = callInfo.avatarUrl || null;
      const notifId = callInfo.notifId ? String(callInfo.notifId) : '';

      if (activeCall && !activeCall.test && activeCall.service === svc && (activeCall.callerName === callerName || (activeCall.source === 'notification' && incomingSource === 'dom'))) {
        const upgraded = activeCall.source === 'notification' && incomingSource === 'dom';
        const metaChanged =
          upgraded ||
          (avatarKey && avatarKey !== activeCall.avatarKey) ||
          (avatarUrl && avatarUrl !== activeCall.avatarUrl) ||
          (notifId && notifId !== activeCall.notifId) ||
          callType !== activeCall.callType ||
          callerName !== activeCall.callerName ||
          serviceName !== activeCall.serviceName ||
          serviceColor !== activeCall.serviceColor;
        activeCall.updatedAt = now;
        activeCall.source = upgraded ? 'dom' : activeCall.source;
        if (upgraded) notifExpiresAt = 0;
        if (activeCall.source === 'notification') notifExpiresAt = now + notifTimeoutMs;
        if (callerName && (upgraded || !activeCall.callerName)) activeCall.callerName = callerName;
        if (avatarKey) activeCall.avatarKey = avatarKey;
        if (avatarUrl) activeCall.avatarUrl = avatarUrl;
        if (notifId) activeCall.notifId = notifId;
        activeCall.callType = callType;
        activeCall.serviceName = serviceName;
        activeCall.serviceColor = serviceColor;
        return {
          changed: metaChanged,
          event: metaChanged ? 'updated' : null,
          call: cloneCall(activeCall)
        };
      }

      seq += 1;
      testExpiresAt = 0;
      notifExpiresAt = incomingSource === 'notification' ? now + notifTimeoutMs : 0;
      activeCall = {
        id: `call-${now}-${seq}`,
        service: svc,
        serviceName,
        serviceColor,
        callerName,
        callType,
        avatarKey,
        avatarUrl,
        source: incomingSource,
        notifId,
        startedAt: now,
        updatedAt: now,
        test: false
      };
      return { changed: true, event: 'started', call: cloneCall(activeCall) };
    }

    // No incoming call reported by DOM polling for this service.
    // Do NOT clear a notification-triggered call just because DOM didn't match buttons yet.
    if (activeCall && !activeCall.test && activeCall.service === svc) {
      if (activeCall.source === 'notification') {
        return { changed: expired, event: expired ? 'ended' : null, call: cloneCall(activeCall) };
      }
      const firstMiss = pendingMissByService.get(svc);
      if (firstMiss === undefined) {
        pendingMissByService.set(svc, now);
        return { changed: expired, event: expired ? 'ended' : null, call: cloneCall(activeCall) };
      }
      if (now - firstMiss >= graceMs) {
        pendingMissByService.delete(svc);
        activeCall = null;
        notifExpiresAt = 0;
        return { changed: true, event: 'ended', call: null };
      }
      return { changed: expired, event: expired ? 'ended' : null, call: cloneCall(activeCall) };
    }

    pendingMissByService.delete(svc);
    return { changed: expired, event: expired ? 'ended' : null, call: cloneCall(activeCall) };
  }

  function triggerTestCall(
    {
      service = 'discord',
      serviceName = 'Discord',
      serviceColor = '#5865f2',
      callerName = 'Jan Testowy',
      callType = 'audio',
      durationMs = 15000
    } = {},
    now = Date.now()
  ) {
    seq += 1;
    const svc = String(service || 'discord').trim().toLowerCase();
    const caller = String(callerName || 'Jan Testowy').trim() || 'Jan Testowy';
    const dur = Math.max(3000, Math.min(120000, Number(durationMs) || 15000));
    pendingMissByService.delete(svc);
    cooldownUntilByKey.delete(cooldownKey(svc, caller));
    notifExpiresAt = 0;
    activeCall = {
      id: `test-call-${now}-${seq}`,
      service: svc,
      serviceName: String(serviceName || svc),
      serviceColor: String(serviceColor || '#5865f2'),
      callerName: caller,
      callType: String(callType || 'audio').toLowerCase() === 'video' ? 'video' : 'audio',
      avatarKey: null,
      avatarUrl: null,
      source: 'test',
      notifId: '',
      startedAt: now,
      updatedAt: now,
      test: true
    };
    testExpiresAt = now + dur;
    return cloneCall(activeCall);
  }

  function resolveCall(_action, serviceId = null, now = Date.now()) {
    pruneExpired(now);
    const targetSvc = serviceId ? String(serviceId).trim().toLowerCase() : null;
    if (!activeCall) {
      return { clearedCall: null };
    }
    if (targetSvc && activeCall.service !== targetSvc) {
      return { clearedCall: null };
    }
    const cleared = cloneCall(activeCall);
    pendingMissByService.delete(activeCall.service);
    if (!activeCall.test) {
      cooldownUntilByKey.set(cooldownKey(activeCall.service, activeCall.callerName), now + cooldownMs);
    }
    activeCall = null;
    testExpiresAt = 0;
    notifExpiresAt = 0;
    return { clearedCall: cleared };
  }

  function getActiveCall(now = Date.now()) {
    pruneExpired(now);
    return cloneCall(activeCall);
  }

  return {
    reportServiceCall,
    triggerTestCall,
    resolveCall,
    getActiveCall
  };
}

module.exports = { createCallManager };
