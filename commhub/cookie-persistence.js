'use strict';

const MICROSOFT_AUTH_DOMAIN_SUFFIXES = [
  'teams.microsoft.com',
  'teams.cloud.microsoft',
  'teams.live.com',
  'cloud.microsoft',
  'microsoft.com',
  'microsoftonline.com',
  'microsoftonline-p.com',
  'live.com',
  'live.net',
  'office.com',
  'office365.com',
  'office.net',
  'msauth.net',
  'msftauth.net',
  'msftidentity.com',
  'msidentity.com',
  'skype.com',
  'sharepoint.com'
];

const VALID_SAME_SITE = new Set(['unspecified', 'no_restriction', 'lax', 'strict']);
const IGNORED_CAUSES = new Set(['expired', 'evicted', 'expired-overwrite']);
const MSAL_COOKIE_TTL_SECONDS = 90 * 86400;
const DEFAULT_COOKIE_TTL_SECONDS = 30 * 86400;
const DEFAULT_FLUSH_DEBOUNCE_MS = 1500;

const attachedSessions = new WeakSet();

function normalizeDomain(domain) {
  if (typeof domain !== 'string') return '';
  return domain.trim().toLowerCase().replace(/^\.+/, '');
}

function isMicrosoftAuthDomain(domain) {
  const clean = normalizeDomain(domain);
  if (!clean) return false;
  for (const suffix of MICROSOFT_AUTH_DOMAIN_SUFFIXES) {
    if (clean === suffix || clean.endsWith(`.${suffix}`)) {
      return true;
    }
  }
  return false;
}

function shouldPersistSessionCookie(cookie, options = {}) {
  if (!cookie || typeof cookie !== 'object') return false;
  if (cookie.session !== true) return false;
  if (!cookie.name || cookie.value === undefined || cookie.value === null || cookie.value === '') {
    return false;
  }
  if (options.persistAllDomains) {
    return Boolean(normalizeDomain(cookie.domain));
  }
  return isMicrosoftAuthDomain(cookie.domain);
}

function buildPersistentCookieDetails(cookie, nowSeconds = Math.floor(Date.now() / 1000)) {
  const name = String(cookie.name || '');
  const rawDomain = typeof cookie.domain === 'string' ? cookie.domain.trim() : '';
  const cleanHost = normalizeDomain(rawDomain);
  if (!name || !cleanHost) return null;

  const isHostPrefix = name.startsWith('__Host-');
  const isSecurePrefix = name.startsWith('__Secure-');
  const sameSite = VALID_SAME_SITE.has(cookie.sameSite) ? cookie.sameSite : null;
  const requiresSecure = isHostPrefix || isSecurePrefix || sameSite === 'no_restriction';
  const secure = Boolean(cookie.secure) || requiresSecure;
  const cookiePath = isHostPrefix ? '/' : (typeof cookie.path === 'string' && cookie.path.startsWith('/') ? cookie.path : '/');
  const ttlSeconds = name.toLowerCase().startsWith('msal') ? MSAL_COOKIE_TTL_SECONDS : DEFAULT_COOKIE_TTL_SECONDS;

  const details = {
    url: `${secure ? 'https' : 'http'}://${cleanHost}${cookiePath}`,
    name,
    value: String(cookie.value),
    path: cookiePath,
    secure,
    httpOnly: Boolean(cookie.httpOnly),
    expirationDate: nowSeconds + ttlSeconds
  };

  if (!isHostPrefix && cookie.hostOnly !== true && rawDomain) {
    details.domain = rawDomain;
  }

  if (sameSite) {
    details.sameSite = sameSite;
  }

  return details;
}

function attachSessionCookiePersistence(ses, options = {}) {
  if (!ses || !ses.cookies || typeof ses.cookies.on !== 'function') {
    return false;
  }
  if (attachedSessions.has(ses)) {
    return false;
  }
  attachedSessions.add(ses);

  const partitionName = options.partitionName || 'default';
  const logger = options.logger || console;
  const persistAllDomains = Boolean(options.persistAllDomains);
  const flushDebounceMs = Number.isFinite(options.flushDebounceMs) ? options.flushDebounceMs : DEFAULT_FLUSH_DEBOUNCE_MS;

  const inFlight = new Set();
  let flushTimer = null;

  function flushNow() {
    flushTimer = null;
    if (typeof ses.cookies.flushStore === 'function') {
      Promise.resolve(ses.cookies.flushStore()).catch(() => {});
    }
    if (typeof ses.flushStorageData === 'function') {
      try {
        ses.flushStorageData();
      } catch {}
    }
  }

  function scheduleFlush() {
    if (flushTimer) return;
    flushTimer = setTimeout(flushNow, flushDebounceMs);
    if (flushTimer && typeof flushTimer.unref === 'function') {
      flushTimer.unref();
    }
  }

  function promoteCookie(cookie) {
    const key = `${cookie.domain || ''}|${cookie.path || '/'}|${cookie.name || ''}|${cookie.value || ''}`;
    if (inFlight.has(key)) return Promise.resolve(false);

    const details = buildPersistentCookieDetails(cookie);
    if (!details) return Promise.resolve(false);

    inFlight.add(key);
    return Promise.resolve(ses.cookies.set(details))
      .then(() => {
        scheduleFlush();
        return true;
      })
      .catch((err) => {
        if (logger && typeof logger.warn === 'function') {
          logger.warn(`[CommHub] Failed to persist cookie '${cookie.name}' on '${partitionName}':`, err && err.message ? err.message : err);
        }
        return false;
      })
      .finally(() => {
        inFlight.delete(key);
      });
  }

  ses.cookies.on('changed', (_event, cookie, cause, removed) => {
    if (removed || IGNORED_CAUSES.has(cause) || !cookie) {
      return;
    }
    if (shouldPersistSessionCookie(cookie, { persistAllDomains })) {
      promoteCookie(cookie);
      return;
    }
    if (cookie.session === false && isMicrosoftAuthDomain(cookie.domain)) {
      scheduleFlush();
    }
  });

  if (typeof ses.cookies.get === 'function') {
    Promise.resolve(ses.cookies.get({}))
      .then((cookies) => {
        if (!Array.isArray(cookies)) return;
        for (const cookie of cookies) {
          if (shouldPersistSessionCookie(cookie, { persistAllDomains })) {
            promoteCookie(cookie);
          }
        }
      })
      .catch(() => {});
  }

  return true;
}

module.exports = {
  MICROSOFT_AUTH_DOMAIN_SUFFIXES,
  isMicrosoftAuthDomain,
  shouldPersistSessionCookie,
  buildPersistentCookieDetails,
  attachSessionCookiePersistence
};
