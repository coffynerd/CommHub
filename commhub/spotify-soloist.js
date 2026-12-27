'use strict';

const crypto = require('crypto');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { encodeWsTextFrame, decodeWsFrames } = require('./spotify-gamepad-bridge');

const SOLOIST_DIR = path.join(os.homedir(), 'CommHub', 'runtime', 'soloist');
const SOLOIST_BIN = path.join(SOLOIST_DIR, 'soloist');
const SOLOIST_DATA_DIR = path.join(os.homedir(), '.local', 'share', 'commhub-soloist');
const SOLOIST_CACHE_DIR = path.join(os.homedir(), '.cache', 'commhub-soloist');
const SOLOIST_META_PATH = path.join(os.homedir(), '.config', 'commhub', 'soloist-meta.json');
const SOLOIST_UNIT_NAME = 'commhub-soloist.service';
const SOLOIST_UNIT_PATH = path.join(os.homedir(), '.config', 'systemd', 'user', SOLOIST_UNIT_NAME);
const SPOTIFYD_UNIT_NAME = 'commhub-spotifyd.service';
const SOLOIST_DEVELOPER_URL = 'https://developer.spotify.com/dashboard';

function formatDurationMs(ms) {
  const n = Number(ms);
  if (!Number.isFinite(n) || n <= 0) return '0:00';
  const totalSec = Math.floor(n / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${mins}:${secs < 10 ? '0' : ''}${secs}`;
}

function isSteamOSLocal() {
  if (process.env.COMMHUB_LOW_POWER === '1') return true;
  try {
    const raw = fs.readFileSync('/etc/os-release', 'utf8');
    return /^ID="?steamos"?/im.test(raw);
  } catch {
    return false;
  }
}

function getDefaultDeviceName() {
  if (isSteamOSLocal()) return 'Steam Deck';
  const host = (os.hostname() || 'Linux').split('.')[0].slice(0, 32);
  return `CommHub (${host})`;
}

function getSoloistDownloadUrl(arch = os.arch()) {
  const a = String(arch || '').trim().toLowerCase();
  if (a === 'x64' || a === 'x86_64' || a === 'amd64') {
    return 'https://soloist-builds.spotifycdn.com/soloist_release_x86_64.tar.gz';
  }
  if (a === 'arm64' || a === 'aarch64') {
    return 'https://soloist-builds.spotifycdn.com/soloist_release_aarch64.tar.gz';
  }
  return '';
}

function sanitizeSoloistDeviceName(name, fallback = '') {
  const raw = String(name == null ? '' : name)
    .replace(/[\r\n\t\0"]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 64);
  if (raw) return raw;
  return fallback || getDefaultDeviceName();
}

function buildSoloistSystemdUnit({
  binPath = SOLOIST_BIN,
  deviceName = '',
  dataDir = SOLOIST_DATA_DIR,
  cacheDir = SOLOIST_CACHE_DIR,
  isSteamOS = isSteamOSLocal()
} = {}) {
  const safeName = sanitizeSoloistDeviceName(deviceName);
  const escPath = (p) => String(p || '').replace(/[\r\n"]/g, '');
  const safeBin = escPath(binPath);
  const safeData = escPath(dataDir);
  const safeCache = escPath(cacheDir);

  if (isSteamOS) {
    return [
      '[Unit]',
      'Description=CommHub Official Spotify Soloist Connect Receiver',
      'After=default.target network-online.target pipewire-pulse.service',
      'Wants=network-online.target',
      '',
      '[Service]',
      'Type=simple',
      'Environment=XDG_RUNTIME_DIR=%t',
      'Environment=DBUS_SESSION_BUS_ADDRESS=unix:path=%t/bus',
      'Environment=PULSE_SERVER=unix:%t/pulse/native',
      'Nice=0',
      'MemoryHigh=128M',
      `ExecStart="${safeBin}" --device-name "${safeName}" --integrator-name CommHub --data-dir "${safeData}" --cache-dir "${safeCache}" --cache-size 512 --initial-volume 85 --ws 127.0.0.1:0`,
      'Restart=on-failure',
      'RestartSec=5',
      '',
      '[Install]',
      'WantedBy=default.target',
      ''
    ].join('\n');
  }

  return [
    '[Unit]',
    'Description=CommHub Official Spotify Soloist Connect Receiver',
    'After=graphical-session.target network-online.target pipewire-pulse.service',
    'Wants=network-online.target',
    'PartOf=graphical-session.target',
    '',
    '[Service]',
    'Type=simple',
    'Nice=0',
    'MemoryHigh=128M',
    `ExecStart="${safeBin}" --device-name "${safeName}" --integrator-name CommHub --data-dir "${safeData}" --cache-dir "${safeCache}" --cache-size 512 --initial-volume 85 --ws 127.0.0.1:0`,
    'Restart=on-failure',
    'RestartSec=5',
    '',
    '[Install]',
    'WantedBy=graphical-session.target',
    ''
  ].join('\n');
}

function parseSoloistNowJson(rawText) {
  let data;
  try {
    data = typeof rawText === 'string' ? JSON.parse(rawText) : rawText;
  } catch {
    return null;
  }
  if (!data || typeof data !== 'object') return null;

  const root = data.playback_state && typeof data.playback_state === 'object' ? data.playback_state : data;
  const statusRaw = String(root.status || root.playback_status || '').toLowerCase();
  const playing = root.is_playing !== undefined ? Boolean(root.is_playing) : statusRaw === 'playing';
  const isActive = root.is_active !== undefined ? Boolean(root.is_active) : (playing || statusRaw === 'paused' || statusRaw === 'buffering');

  const item = root.item && typeof root.item === 'object' ? root.item : {};
  const dec = item.decorations && typeof item.decorations === 'object' ? item.decorations : {};
  const ident = dec.identity && typeof dec.identity === 'object' ? dec.identity : {};
  const playback = dec.playback && typeof dec.playback === 'object' ? dec.playback : {};

  const track = String(
    ident.name || item.name || item.title || root.track || root.title || ''
  ).trim().slice(0, 120);

  let artist = '';
  if (Array.isArray(dec.creators) && dec.creators.length > 0) {
    artist = dec.creators.map((c) => String((c && c.name) || c || '').trim()).filter(Boolean).join(', ');
  } else if (Array.isArray(item.artists) && item.artists.length > 0) {
    artist = item.artists.map((a) => String((a && a.name) || a || '').trim()).filter(Boolean).join(', ');
  } else if (typeof root.artist === 'string') {
    artist = root.artist;
  } else if (typeof item.artist === 'string') {
    artist = item.artist;
  }
  artist = artist.trim().slice(0, 120);

  const album = String(
    (dec.album && dec.album.name) ||
    (item.album && item.album.name) ||
    root.album ||
    ''
  ).trim().slice(0, 120);

  let albumArt = '';
  if (dec.visual && typeof dec.visual === 'object') {
    albumArt = String(dec.visual.image_url || dec.visual.url || '');
  } else if (item.album && Array.isArray(item.album.images) && item.album.images[0]) {
    albumArt = String(item.album.images[0].url || '');
  } else if (typeof root.album_art === 'string') {
    albumArt = root.album_art;
  }
  albumArt = albumArt.trim().slice(0, 300);

  const lengthMs = Math.max(0, Math.round(Number(
    playback.duration_ms ?? item.duration_ms ?? root.duration_ms ?? 0
  ) || 0));

  const posObj = root.position && typeof root.position === 'object' ? root.position : null;
  const positionMs = Math.max(0, Math.round(Number(
    (posObj && posObj.position_ms) ?? root.position_ms ?? 0
  ) || 0));

  const volRaw = root.volume && typeof root.volume === 'object' ? root.volume.volume : root.volume;
  const volNum = Number(volRaw);
  const volume = Number.isFinite(volNum) ? Math.max(0, Math.min(100, Math.round(volNum))) : 100;

  const shuffle = Boolean(root.shuffle ?? root.shuffle_state ?? false);
  const repRaw = String(root.repeat || root.repeat_state || 'off').toLowerCase();
  const repeat = repRaw === 'track' ? 'track' : repRaw === 'context' || repRaw === 'playlist' ? 'context' : 'off';

  const aqObj = root.audio_quality && typeof root.audio_quality === 'object' ? root.audio_quality : null;
  const audioQuality = aqObj && aqObj.tier ? String(aqObj.tier) : (typeof root.audio_quality === 'string' ? root.audio_quality : '');

  return {
    playing,
    isActive,
    track,
    artist,
    album,
    albumArt,
    lengthMs,
    positionMs,
    progress: formatDurationMs(positionMs),
    duration: formatDurationMs(lengthMs),
    volume,
    shuffle,
    repeat,
    audioQuality: audioQuality.slice(0, 32)
  };
}

function readMeta() {
  try {
    if (fs.existsSync(SOLOIST_META_PATH)) {
      const parsed = JSON.parse(fs.readFileSync(SOLOIST_META_PATH, 'utf8'));
      if (parsed && typeof parsed === 'object') return parsed;
    }
  } catch {}
  return {};
}

function writeMeta(meta) {
  try {
    fs.mkdirSync(path.dirname(SOLOIST_META_PATH), { recursive: true });
    const safe = {
      deviceName: sanitizeSoloistDeviceName(meta && meta.deviceName),
      configured: Boolean(meta && meta.configured),
      configuredAt: String((meta && meta.configuredAt) || new Date().toISOString())
    };
    const tmp = `${SOLOIST_META_PATH}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(safe, null, 2), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, SOLOIST_META_PATH);
  } catch {}
}

function isBinaryInstalled() {
  try {
    fs.accessSync(SOLOIST_BIN, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function isServiceActive() {
  try {
    execFileSync('systemctl', ['--user', 'is-active', '--quiet', SOLOIST_UNIT_NAME], { stdio: 'ignore', timeout: 1200 });
    return true;
  } catch {}
  try {
    execFileSync('pgrep', ['-x', 'soloist'], { stdio: 'ignore', timeout: 1000 });
    return true;
  } catch {}
  return false;
}

function getSoloistStatus() {
  const meta = readMeta();
  const installed = isBinaryInstalled();
  const unitExists = fs.existsSync(SOLOIST_UNIT_PATH);
  const configured = Boolean(installed && meta.configured && unitExists);
  const active = isServiceActive();
  const deviceName = sanitizeSoloistDeviceName(meta.deviceName);
  return {
    installed,
    binPath: SOLOIST_BIN,
    configured,
    active,
    deviceName,
    unitExists,
    dataDir: SOLOIST_DATA_DIR,
    developerUrl: SOLOIST_DEVELOPER_URL,
    downloadUrl: getSoloistDownloadUrl()
  };
}

function verifySoloistBinary(binPath) {
  try {
    execFileSync(binPath, ['--help'], { stdio: 'ignore', timeout: 3000 });
    return true;
  } catch (err) {
    // Some CLI tools return non-zero on --help; check if binary itself launched
    return Boolean(err && typeof err.status === 'number');
  }
}

function installBinaryFromArchiveOrFile(sourcePath) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'commhub-soloist-'));
  try {
    let candidate = sourcePath;
    if (/\.(tar\.gz|tgz)$/i.test(sourcePath)) {
      execFileSync('tar', ['-xzf', sourcePath, '-C', tmpDir], { timeout: 25000, stdio: 'ignore' });
      const found = execFileSync('find', [tmpDir, '-maxdepth', '3', '-type', 'f', '-name', 'soloist'], {
        encoding: 'utf8',
        timeout: 5000
      }).trim().split('\n')[0];
      if (!found) {
        return { ok: false, error: 'W archiwum nie znaleziono pliku binarnego „soloist”.' };
      }
      candidate = found;
    }
    fs.mkdirSync(SOLOIST_DIR, { recursive: true });
    const tmpTarget = `${SOLOIST_BIN}.tmp`;
    fs.copyFileSync(candidate, tmpTarget);
    fs.chmodSync(tmpTarget, 0o755);
    if (!verifySoloistBinary(tmpTarget)) {
      try { fs.unlinkSync(tmpTarget); } catch {}
      return { ok: false, error: 'Plik „soloist” nie uruchamia się na tym systemie (sprawdź architekturę x86_64/aarch64).' };
    }
    fs.renameSync(tmpTarget, SOLOIST_BIN);
    return { ok: true, binPath: SOLOIST_BIN };
  } catch (err) {
    return { ok: false, error: (err && err.message) || 'Nie udało się zainstalować pliku Soloist.' };
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  }
}

function downloadOfficialSoloist() {
  const url = getSoloistDownloadUrl();
  if (!url) {
    return { ok: false, error: `Nieobsługiwana architektura systemu: ${os.arch()}` };
  }
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'commhub-soloist-dl-'));
  const tarball = path.join(tmpDir, 'soloist.tar.gz');
  try {
    execFileSync('curl', ['-fsSL', '--max-time', '60', url, '-o', tarball], {
      timeout: 65000,
      stdio: 'ignore'
    });
    return installBinaryFromArchiveOrFile(tarball);
  } catch (err) {
    return {
      ok: false,
      error: `Nie udało się pobrać pliku ze Spotify (${(err && err.message) || 'brak połączenia'}). Możesz pobrać go ręcznie w przeglądarce i użyć przycisku „Wskaż pobrany plik”.`
    };
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  }
}

function importSoloistFile(filePath) {
  const cleanPath = String(filePath || '').trim();
  if (!cleanPath || !fs.existsSync(cleanPath)) {
    return { ok: false, error: 'Wybrany plik nie istnieje.' };
  }
  return installBinaryFromArchiveOrFile(cleanPath);
}

function configureSoloistKeyAndService({ apiKey, deviceName } = {}) {
  if (!isBinaryInstalled()) {
    return { ok: false, error: 'Najpierw wykonaj Krok 1 — pobierz lub wskaż plik Spotify Soloist.' };
  }
  const cleanKey = String(apiKey || '').trim();
  if (!cleanKey || cleanKey.length < 12 || /[\r\n]/.test(cleanKey)) {
    return { ok: false, error: 'Wklej prawidłowy klucz Spotify Soloist API Key (jedna linia, bez spacji).' };
  }
  const safeName = sanitizeSoloistDeviceName(deviceName);

  try {
    fs.mkdirSync(SOLOIST_DATA_DIR, { recursive: true, mode: 0o700 });
    fs.mkdirSync(SOLOIST_CACHE_DIR, { recursive: true });

    // Pass key ONLY over stdin so it never appears in argv / /proc / logs
    execFileSync(SOLOIST_BIN, ['setup-api-key', '--data-dir', SOLOIST_DATA_DIR], {
      input: `${cleanKey}\n`,
      timeout: 10000,
      stdio: ['pipe', 'ignore', 'pipe']
    });

    writeMeta({ deviceName: safeName, configured: true });

    fs.mkdirSync(path.dirname(SOLOIST_UNIT_PATH), { recursive: true });
    const unitContent = buildSoloistSystemdUnit({
      binPath: SOLOIST_BIN,
      deviceName: safeName,
      dataDir: SOLOIST_DATA_DIR,
      cacheDir: SOLOIST_CACHE_DIR
    });
    fs.writeFileSync(SOLOIST_UNIT_PATH, unitContent, 'utf8');

    // Disable legacy spotifyd unit so only official Soloist appears in Spotify Connect
    try {
      execFileSync('systemctl', ['--user', 'disable', '--now', SPOTIFYD_UNIT_NAME], { stdio: 'ignore', timeout: 4000 });
    } catch {}
    try { execFileSync('systemctl', ['--user', 'daemon-reload'], { stdio: 'ignore', timeout: 4000 }); } catch {}
    if (isSteamOSLocal()) {
      try {
        fs.unlinkSync(path.join(os.homedir(), '.config', 'systemd', 'user', 'graphical-session.target.wants', SOLOIST_UNIT_NAME));
      } catch {}
    }
    try {
      execFileSync('systemctl', ['--user', 'enable', '--now', SOLOIST_UNIT_NAME], { stdio: 'ignore', timeout: 5000 });
      execFileSync('systemctl', ['--user', 'restart', SOLOIST_UNIT_NAME], { stdio: 'ignore', timeout: 5000 });
    } catch (err) {
      return {
        ok: false,
        error: `Klucz zapisany, ale nie udało się uruchomić usługi systemd: ${(err && err.message) || 'błąd'}`
      };
    }

    return { ok: true, deviceName: safeName, configured: true };
  } catch (err) {
    return {
      ok: false,
      error: `Nie udało się zapisać klucza Soloist: ${(err && err.message) || 'sprawdź klucz i spróbuj ponownie.'}`
    };
  }
}

function startSoloistService() {
  if (!isBinaryInstalled() || !fs.existsSync(SOLOIST_UNIT_PATH)) {
    return { ok: false, error: 'Spotify Soloist nie jest jeszcze skonfigurowany w Ustawieniach.' };
  }
  try {
    execFileSync('systemctl', ['--user', 'start', SOLOIST_UNIT_NAME], { stdio: 'ignore', timeout: 4000 });
    return { ok: true, launched: true, launcher: 'Spotify Soloist' };
  } catch (err) {
    return { ok: false, error: (err && err.message) || 'Nie udało się uruchomić usługi commhub-soloist.service' };
  }
}

function stopSoloistService() {
  try {
    execFileSync('systemctl', ['--user', 'stop', SOLOIST_UNIT_NAME], { stdio: 'ignore', timeout: 4000 });
  } catch {}
  try {
    execFileSync('pkill', ['-x', 'soloist'], { stdio: 'ignore', timeout: 1500 });
  } catch {}
  return { ok: true, stopped: true };
}

function resetSoloist() {
  stopSoloistService();
  try {
    execFileSync('systemctl', ['--user', 'disable', '--now', SOLOIST_UNIT_NAME], { stdio: 'ignore', timeout: 4000 });
  } catch {}
  try { if (fs.existsSync(SOLOIST_UNIT_PATH)) fs.unlinkSync(SOLOIST_UNIT_PATH); } catch {}
  try { execFileSync('systemctl', ['--user', 'daemon-reload'], { stdio: 'ignore', timeout: 4000 }); } catch {}
  try { fs.rmSync(SOLOIST_DATA_DIR, { recursive: true, force: true }); } catch {}
  try { if (fs.existsSync(SOLOIST_META_PATH)) fs.unlinkSync(SOLOIST_META_PATH); } catch {}
  return { ok: true, reset: true };
}

function readSoloistPlayback() {
  if (!isBinaryInstalled() || !isServiceActive()) return null;
  try {
    const out = execFileSync(SOLOIST_BIN, ['ctl', 'now', '--json', '--data-dir', SOLOIST_DATA_DIR], {
      encoding: 'utf8',
      timeout: 1500,
      stdio: ['ignore', 'pipe', 'ignore']
    });
    return parseSoloistNowJson(out);
  } catch {
    return null;
  }
}

function sendSoloistWsCommand(cmdObj, timeoutMs = 2000) {
  return new Promise((resolve, reject) => {
    let host = '127.0.0.1';
    let port = 0;
    try {
      const addrFile = path.join(SOLOIST_DATA_DIR, 'ws.addr');
      const portFile = path.join(SOLOIST_DATA_DIR, 'ws.port');
      if (fs.existsSync(addrFile)) {
        const rawAddr = fs.readFileSync(addrFile, 'utf8').trim();
        const m = rawAddr.match(/^([^:]+):(\d+)$/);
        if (m) {
          host = m[1] === '0.0.0.0' ? '127.0.0.1' : m[1];
          port = Number(m[2]);
        }
      }
      if (!port && fs.existsSync(portFile)) {
        port = Number.parseInt(fs.readFileSync(portFile, 'utf8').trim(), 10) || 0;
      }
    } catch {}
    if (!port) {
      reject(new Error('Brak portu WebSocket Soloist (ws.port)'));
      return;
    }

    const key = crypto.randomBytes(16).toString('base64');
    let done = false;
    let upgraded = false;
    let buf = Buffer.alloc(0);
    const sock = net.createConnection({ host, port });
    const timer = setTimeout(() => finish(new Error('Soloist WS timeout')), timeoutMs);

    function finish(err, val) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { sock.destroy(); } catch {}
      if (err) reject(err);
      else resolve(val);
    }

    sock.on('error', finish);
    sock.on('connect', () => {
      sock.write([
        'GET / HTTP/1.1',
        `Host: ${host}:${port}`,
        'Upgrade: websocket',
        'Connection: Upgrade',
        `Sec-WebSocket-Key: ${key}`,
        'Sec-WebSocket-Version: 13',
        '',
        ''
      ].join('\r\n'));
    });

    sock.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      if (!upgraded) {
        const sep = buf.indexOf('\r\n\r\n');
        if (sep === -1) return;
        const head = buf.subarray(0, sep).toString('ascii');
        if (!/^HTTP\/1\.1\s+101\b/i.test(head)) {
          finish(new Error('Soloist WS upgrade failed'));
          return;
        }
        upgraded = true;
        buf = buf.subarray(sep + 4);
        sock.write(encodeWsTextFrame(JSON.stringify({ type: 'command', ...cmdObj })));
      }
      const dec = decodeWsFrames(buf);
      buf = dec.remainder;
      for (const f of dec.frames) {
        if (f.opcode === 0x01 && f.fin) {
          try {
            const msg = JSON.parse(f.payload.toString('utf8'));
            if (msg && msg.type === 'command_result') {
              finish(null, msg);
              return;
            }
          } catch {}
        }
      }
    });
  });
}

async function runSoloistControl(action, params = {}, currentState = null) {
  if (!isBinaryInstalled() || !isServiceActive()) {
    return { ok: false, error: 'Usługa Spotify Soloist nie jest uruchomiona.' };
  }
  const runCtl = (args) => execFileSync(SOLOIST_BIN, ['ctl', ...args, '--data-dir', SOLOIST_DATA_DIR], {
    timeout: 2000,
    stdio: 'ignore'
  });
  try {
    if (action === 'play_pause') {
      const cur = currentState || readSoloistPlayback();
      runCtl([cur && cur.playing ? 'pause' : 'play']);
      return { ok: true, action };
    }
    if (action === 'next') { runCtl(['next']); return { ok: true, action }; }
    if (action === 'prev') { runCtl(['prev']); return { ok: true, action }; }
    if (action === 'shuffle') {
      const cur = currentState || readSoloistPlayback();
      const next = params.enabled !== undefined ? Boolean(params.enabled) : !(cur && cur.shuffle);
      runCtl(['shuffle', next ? 'on' : 'off']);
      return { ok: true, action, shuffle: next };
    }
    if (action === 'repeat') {
      const cur = currentState || readSoloistPlayback();
      const curRep = (cur && cur.repeat) || 'off';
      const next = curRep === 'off' ? 'context' : curRep === 'context' ? 'track' : 'off';
      runCtl(['repeat', next]);
      return { ok: true, action, repeat: next };
    }
    if (action === 'volume' || action === 'volume_delta') {
      const cur = currentState || readSoloistPlayback();
      const curVol = cur && Number.isFinite(cur.volume) ? cur.volume : 85;
      const target = action === 'volume_delta'
        ? Math.max(0, Math.min(100, curVol + (Number(params.delta) || 0)))
        : Math.max(0, Math.min(100, Math.round(Number(params.volume) || 0)));
      try {
        runCtl(['volume', String(target)]);
      } catch {
        await sendSoloistWsCommand({ command: 'set_volume', volume: target });
      }
      return { ok: true, action, volume: target };
    }
    return { ok: false, error: `Nieobsługiwana akcja Soloist: '${action}'` };
  } catch (err) {
    return { ok: false, error: (err && err.message) || 'Błąd sterowania Spotify Soloist' };
  }
}

module.exports = {
  SOLOIST_DIR,
  SOLOIST_BIN,
  SOLOIST_DATA_DIR,
  SOLOIST_CACHE_DIR,
  SOLOIST_META_PATH,
  SOLOIST_UNIT_NAME,
  SOLOIST_UNIT_PATH,
  SOLOIST_DEVELOPER_URL,
  getSoloistDownloadUrl,
  sanitizeSoloistDeviceName,
  buildSoloistSystemdUnit,
  parseSoloistNowJson,
  getSoloistStatus,
  downloadOfficialSoloist,
  importSoloistFile,
  configureSoloistKeyAndService,
  startSoloistService,
  stopSoloistService,
  resetSoloist,
  readSoloistPlayback,
  runSoloistControl
};
