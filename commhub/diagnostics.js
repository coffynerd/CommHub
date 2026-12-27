'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const DIAG_DIR = path.join(os.homedir(), '.config', 'commhub');
const DIAG_LOG_PATH = path.join(DIAG_DIR, 'diagnostics.log');
const MAX_RING = 150;
const MAX_FILE_BYTES = 512 * 1024;

let ringBuffer = [];

function sanitizeUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return '';
  try {
    const u = new URL(rawUrl);
    if (u.protocol === 'about:' || u.protocol === 'data:') return u.protocol;
    return `${u.origin}${u.pathname}`;
  } catch {
    return rawUrl.split(/[?#]/)[0].slice(0, 180);
  }
}

function appendToFile(line) {
  try {
    fs.mkdirSync(DIAG_DIR, { recursive: true });
    try {
      const st = fs.statSync(DIAG_LOG_PATH);
      if (st.size > MAX_FILE_BYTES) {
        const prev = fs.readFileSync(DIAG_LOG_PATH, 'utf8');
        const trimmed = prev.slice(Math.floor(prev.length / 2));
        fs.writeFileSync(DIAG_LOG_PATH, trimmed, 'utf8');
      }
    } catch {
      // file does not exist yet
    }
    fs.appendFileSync(DIAG_LOG_PATH, line + '\n', 'utf8');
  } catch {
    // non-fatal
  }
}

function logEvent(category, serviceId, event, data = null) {
  const entry = {
    ts: new Date().toISOString(),
    category: String(category || 'info'),
    service: String(serviceId || ''),
    event: String(event || ''),
    data: data && typeof data === 'object' ? data : (data != null ? { value: String(data) } : {})
  };
  ringBuffer.unshift(entry);
  if (ringBuffer.length > MAX_RING) {
    ringBuffer.length = MAX_RING;
  }
  let compact = '';
  try {
    compact = JSON.stringify(entry.data);
    if (compact.length > 500) compact = compact.slice(0, 500) + '...';
  } catch {
    compact = '{}';
  }
  const line = `[${entry.ts}] [${entry.category}${entry.service ? ':' + entry.service : ''}] ${entry.event} ${compact}`;
  appendToFile(line);
  console.log(`[CommHub Diag] ${entry.category}${entry.service ? ':' + entry.service : ''} ${entry.event} ${compact}`);
  return entry;
}

function getEvents(limit = 80) {
  const n = Math.max(1, Math.min(MAX_RING, Number.parseInt(limit, 10) || 80));
  return ringBuffer.slice(0, n);
}

function clearForTest() {
  ringBuffer = [];
}

module.exports = {
  DIAG_DIR,
  DIAG_LOG_PATH,
  sanitizeUrl,
  logEvent,
  getEvents,
  clearForTest
};
