'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawn } = require('child_process');
const {
  DEFAULT_CDP_PORT,
  BRIDGE_LOG_PATH,
  logBridgeEvent,
  readBridgeLogTail,
  isCdpAvailable,
  startSpotifyGamepadDaemon
} = require('./spotify-gamepad-bridge');

const FLATPAK_CEF_USER_DATA_DIR = path.join(os.homedir(), '.var', 'app', 'com.spotify.Client', 'cache', 'spotify-cef-cdp');
const NATIVE_CEF_USER_DATA_DIR = path.join(os.homedir(), '.cache', 'commhub-spotify-cef-cdp');
const {
  getSoloistStatus,
  downloadOfficialSoloist,
  importSoloistFile,
  configureSoloistKeyAndService,
  startSoloistService,
  stopSoloistService,
  resetSoloist,
  readSoloistPlayback,
  runSoloistControl
} = require('./spotify-soloist');

const DEFAULT_SPOTIFYD_CONF = path.join(os.homedir(), '.config', 'commhub', 'spotifyd.conf');
const DEFAULT_SPOTIFYD_BIN = path.join(os.homedir(), 'CommHub', 'runtime', 'spotifyd', 'spotifyd');
const DEFAULT_SPOTIFYD_UNIT = path.join(os.homedir(), '.config', 'systemd', 'user', 'commhub-spotifyd.service');
const SPOTIFYD_UNIT_NAME = 'commhub-spotifyd.service';

const SPOTIFY_BUS_PRIORITY = [
  'org.mpris.MediaPlayer2.spotify',
  'org.mpris.MediaPlayer2.spotifyd',
  'org.mpris.MediaPlayer2.ncspot',
  'org.mpris.MediaPlayer2.psst',
  'org.mpris.MediaPlayer2.spotube'
];

function parseSpotifydDeviceName(confText) {
  if (!confText || typeof confText !== 'string') return '';
  const m = confText.match(/^\s*device_name\s*=\s*(?:"([^"]*)"|'([^']*)')/m);
  if (!m) return '';
  return String(m[1] !== undefined ? m[1] : m[2]).trim().slice(0, 80);
}

function readSpotifydDeviceName(confPath = DEFAULT_SPOTIFYD_CONF) {
  try {
    if (fs.existsSync(confPath)) {
      const parsed = parseSpotifydDeviceName(fs.readFileSync(confPath, 'utf8'));
      if (parsed) return parsed;
    }
  } catch {}
  try {
    if (fs.existsSync('/etc/os-release')) {
      const rel = fs.readFileSync('/etc/os-release', 'utf8');
      if (/^ID="?steamos"?/im.test(rel)) return 'Steam Deck';
    }
  } catch {}
  return 'CommHub';
}

function isSpotifydRunning() {
  try {
    execFileSync('systemctl', ['--user', 'is-active', '--quiet', SPOTIFYD_UNIT_NAME], { stdio: 'ignore', timeout: 1000 });
    return true;
  } catch {}
  try {
    execFileSync('pgrep', ['-x', 'spotifyd'], { stdio: 'ignore', timeout: 1000 });
    return true;
  } catch {}
  return false;
}

function formatDurationMs(ms) {
  const n = Number(ms);
  if (!Number.isFinite(n) || n <= 0) return '0:00';
  const totalSec = Math.floor(n / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${mins}:${secs < 10 ? '0' : ''}${secs}`;
}

function parseAllMprisSpotifyNames(gdbusStdout) {
  if (!gdbusStdout || typeof gdbusStdout !== 'string') return [];
  const names = [];
  const re = /'(org\.mpris\.MediaPlayer2\.[^']+)'/g;
  let m;
  while ((m = re.exec(gdbusStdout)) !== null) {
    names.push(m[1]);
  }
  const result = [];
  const seen = new Set();
  for (const pref of SPOTIFY_BUS_PRIORITY) {
    for (const n of names) {
      if (!seen.has(n) && (n === pref || n.startsWith(`${pref}.`))) {
        seen.add(n);
        result.push(n);
      }
    }
  }
  for (const n of names) {
    if (!seen.has(n) && /spotify/i.test(n)) {
      seen.add(n);
      result.push(n);
    }
  }
  return result;
}

function parseMprisListNames(gdbusStdout) {
  const all = parseAllMprisSpotifyNames(gdbusStdout);
  return all[0] || '';
}

function pickBestMprisCandidate(candidates) {
  if (!Array.isArray(candidates) || candidates.length === 0) return null;
  const playing = candidates.find((c) => c && c.mpris && c.mpris.playing);
  if (playing) return playing;
  const withTrack = candidates.find((c) => c && c.mpris && c.mpris.track);
  if (withTrack) return withTrack;
  const officialSpotify = candidates.find((c) => c && /^org\.mpris\.MediaPlayer2\.spotify(\.|$)/.test(String(c.bus || '')));
  if (officialSpotify) return officialSpotify;
  const sd = candidates.find((c) => c && /^org\.mpris\.MediaPlayer2\.spotifyd(\.|$)/.test(String(c.bus || '')));
  if (sd) return sd;
  return candidates[0];
}

function unescapeGVariantStr(raw) {
  return String(raw || '')
    .replace(/\\'/g, "'")
    .replace(/\\"/g, '"')
    .replace(/\\\\/g, '\\');
}

function extractGVariantString(block, key) {
  const esc = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const reSingle = new RegExp(`'${esc}':\\s*<(?:string\\s+)?'((?:\\\\'|[^'])*)'`);
  const ms = block.match(reSingle);
  if (ms) return unescapeGVariantStr(ms[1]);
  const reDouble = new RegExp(`'${esc}':\\s*<(?:string\\s+)?"((?:\\\\"|[^"])*)"`);
  const md = block.match(reDouble);
  if (md) return unescapeGVariantStr(md[1]);
  return '';
}

function extractGVariantStringArray(block, key) {
  const esc = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`'${esc}':\\s*<\\[([^\\]]*)\\]>`);
  const m = block.match(re);
  if (!m) return [];
  const inner = m[1];
  const out = [];
  const itemRe = /'((?:\\'|[^'])*)'|"((?:\\"|[^"])*)"/g;
  let im;
  while ((im = itemRe.exec(inner)) !== null) {
    const val = im[1] !== undefined ? im[1] : im[2];
    const clean = unescapeGVariantStr(val).trim();
    if (clean) out.push(clean);
  }
  return out;
}

function parseMprisPlayerProps(gdbusStdout) {
  const raw = String(gdbusStdout || '');
  const statusMatch = raw.match(/'PlaybackStatus':\s*<'([^']+)'/);
  const playbackStatus = statusMatch ? statusMatch[1] : 'Stopped';
  const playing = playbackStatus === 'Playing';

  const track = extractGVariantString(raw, 'xesam:title');
  const artists = extractGVariantStringArray(raw, 'xesam:artist');
  const album = extractGVariantString(raw, 'xesam:album');
  const albumArt = extractGVariantString(raw, 'mpris:artUrl');

  const lenMatch = raw.match(/'mpris:length':\s*<(?:int64|uint64)?\s*(-?\d+)>/);
  const lengthMs = lenMatch ? Math.max(0, Math.round(Number(lenMatch[1]) / 1000)) : 0;

  const posMatch = raw.match(/'Position':\s*<(?:int64|uint64)?\s*(-?\d+)>/);
  const positionMs = posMatch ? Math.max(0, Math.round(Number(posMatch[1]) / 1000)) : 0;

  const volMatch = raw.match(/'Volume':\s*<(?:double\s+)?([0-9.]+)>/);
  const volume = volMatch ? Math.max(0, Math.min(100, Math.round(Number(volMatch[1]) * 100))) : 100;

  const shufMatch = raw.match(/'Shuffle':\s*<(?:boolean\s+)?(true|false)>/);
  const shuffle = shufMatch ? shufMatch[1] === 'true' : false;

  const loopMatch = raw.match(/'LoopStatus':\s*<'([^']+)'/);
  const loopRaw = loopMatch ? loopMatch[1] : 'None';
  const repeat = loopRaw === 'Track' ? 'track' : loopRaw === 'Playlist' ? 'context' : 'off';

  return {
    playing,
    playbackStatus,
    track: track.slice(0, 120),
    artist: artists.join(', ').slice(0, 120),
    album: album.slice(0, 120),
    albumArt: albumArt.slice(0, 300),
    lengthMs,
    positionMs,
    progress: formatDurationMs(positionMs),
    duration: formatDurationMs(lengthMs),
    volume,
    shuffle,
    repeat
  };
}

function hasBinary(bin) {
  try {
    execFileSync('which', [bin], { stdio: 'ignore', timeout: 1000 });
    return true;
  } catch {
    return false;
  }
}

function parseFlatpakVersion(verStdout) {
  const m = String(verStdout || '').match(/(\d+)\.(\d+)\.(\d+)/);
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

function detectFlatpakDeviceFlag({ versionText = null } = {}) {
  let raw = versionText;
  if (raw === null) {
    try {
      raw = execFileSync('flatpak', ['--version'], { encoding: 'utf8', timeout: 1500, stdio: ['ignore', 'pipe', 'ignore'] });
    } catch {
      return '--device=all';
    }
  }
  const v = parseFlatpakVersion(raw);
  if (!v) return '--device=all';
  const [maj, min, pat] = v;
  if (maj > 1 || (maj === 1 && (min > 15 || (min === 15 && pat >= 6)))) {
    return '--device=input';
  }
  return '--device=all';
}

function getCdpLaunchFlags(port = DEFAULT_CDP_PORT, { userDataDir = '' } = {}) {
  const flags = [
    `--remote-debugging-port=${port}`,
    `--remote-allow-origins=http://127.0.0.1:${port}`
  ];
  if (userDataDir) {
    flags.push(`--user-data-dir=${userDataDir}`);
  }
  return flags;
}

function detectFlatpakSpotifyApp({ hasBin = hasBinary, runFlatpakInfo = null } = {}) {
  if (hasBin('flatpak')) {
    try {
      if (typeof runFlatpakInfo === 'function') {
        runFlatpakInfo();
      } else {
        execFileSync('flatpak', ['info', 'com.spotify.Client'], { stdio: 'ignore', timeout: 2000 });
      }
      return {
        kind: 'flatpak',
        cmd: 'flatpak',
        userDataDir: FLATPAK_CEF_USER_DATA_DIR,
        args: ['run', '--filesystem=/run/udev:ro', '--device=all', 'com.spotify.Client', ...getCdpLaunchFlags(DEFAULT_CDP_PORT, { userDataDir: FLATPAK_CEF_USER_DATA_DIR })],
        label: 'Spotify Flatpak'
      };
    } catch {}
  }
  if (hasBin('spotify')) {
    return {
      kind: 'native',
      cmd: 'spotify',
      userDataDir: NATIVE_CEF_USER_DATA_DIR,
      args: getCdpLaunchFlags(DEFAULT_CDP_PORT, { userDataDir: NATIVE_CEF_USER_DATA_DIR }),
      label: 'Spotify'
    };
  }
  return null;
}

function detectLocalSpotifyLauncher({ hasBin = hasBinary, runFlatpakInfo = null, soloistStatus = null } = {}) {
  const sol = soloistStatus || getSoloistStatus();
  if (sol && sol.installed && sol.configured) {
    return { kind: 'soloist-systemd', unit: 'commhub-soloist.service', label: 'Spotify Soloist' };
  }
  if (hasBin('flatpak')) {
    try {
      if (typeof runFlatpakInfo === 'function') {
        runFlatpakInfo();
      } else {
        execFileSync('flatpak', ['info', 'com.spotify.Client'], { stdio: 'ignore', timeout: 2000 });
      }
      return {
        kind: 'flatpak',
        cmd: 'flatpak',
        userDataDir: FLATPAK_CEF_USER_DATA_DIR,
        args: ['run', '--filesystem=/run/udev:ro', '--device=all', 'com.spotify.Client', '--minimized', ...getCdpLaunchFlags(DEFAULT_CDP_PORT, { userDataDir: FLATPAK_CEF_USER_DATA_DIR })],
        label: 'Spotify Flatpak'
      };
    } catch {}
  }
  if (hasBin('spotify')) {
    return {
      kind: 'native',
      cmd: 'spotify',
      userDataDir: NATIVE_CEF_USER_DATA_DIR,
      args: ['--minimized', ...getCdpLaunchFlags(DEFAULT_CDP_PORT, { userDataDir: NATIVE_CEF_USER_DATA_DIR })],
      label: 'Spotify'
    };
  }
  const hasPortableSpotifyd = (() => {
    try {
      fs.accessSync(DEFAULT_SPOTIFYD_BIN, fs.constants.X_OK);
      return true;
    } catch {
      return false;
    }
  })();
  const hasSysSpotifyd = hasBin('spotifyd');
  if (fs.existsSync(DEFAULT_SPOTIFYD_UNIT) && (hasPortableSpotifyd || hasSysSpotifyd)) {
    return { kind: 'spotifyd-systemd', unit: SPOTIFYD_UNIT_NAME, label: 'spotifyd (opcjonalny)' };
  }
  const confArgs = fs.existsSync(DEFAULT_SPOTIFYD_CONF)
    ? ['--no-daemon', '--config-path', DEFAULT_SPOTIFYD_CONF]
    : ['--no-daemon'];
  if (hasPortableSpotifyd) {
    return { kind: 'spotifyd', cmd: DEFAULT_SPOTIFYD_BIN, args: confArgs, label: 'spotifyd (opcjonalny)' };
  }
  if (hasSysSpotifyd) {
    return { kind: 'spotifyd', cmd: 'spotifyd', args: confArgs, label: 'spotifyd (opcjonalny)' };
  }
  return null;
}

function createSpotifyController() {
  let cachedLauncher = undefined;
  let cachedFlatpakApp = undefined;
  let gamepadBridgeActive = false;

  function getLauncher() {
    if (cachedLauncher === undefined) {
      cachedLauncher = detectLocalSpotifyLauncher();
    }
    return cachedLauncher;
  }

  function getFlatpakApp() {
    if (cachedFlatpakApp === undefined) {
      cachedFlatpakApp = detectFlatpakSpotifyApp();
    }
    return cachedFlatpakApp;
  }

  function gdbusCall(args, timeoutMs = 1800) {
    return execFileSync('gdbus', args, {
      encoding: 'utf8',
      timeout: timeoutMs,
      env: { ...process.env, LC_ALL: 'C' },
      stdio: ['ignore', 'pipe', 'ignore']
    });
  }

  function findAllMprisBuses() {
    try {
      const out = gdbusCall([
        'call', '--session',
        '--dest', 'org.freedesktop.DBus',
        '--object-path', '/org/freedesktop/DBus',
        '--method', 'org.freedesktop.DBus.ListNames'
      ], 1500);
      return parseAllMprisSpotifyNames(out);
    } catch {
      return [];
    }
  }

  function readMprisProps(bus) {
    try {
      const propsOut = gdbusCall([
        'call', '--session',
        '--dest', bus,
        '--object-path', '/org/mpris/MediaPlayer2',
        '--method', 'org.freedesktop.DBus.Properties.GetAll',
        'org.mpris.MediaPlayer2.Player'
      ], 1800);
      return parseMprisPlayerProps(propsOut);
    } catch {
      return parseMprisPlayerProps('');
    }
  }

  function findBestMprisPlayer() {
    const buses = findAllMprisBuses();
    if (buses.length === 0) return null;
    const candidates = buses.map((bus) => ({ bus, mpris: readMprisProps(bus) }));
    return pickBestMprisCandidate(candidates);
  }

  function getLocalPlayerStatus() {
    const best = findBestMprisPlayer();
    const launcher = getLauncher();
    const spotifydActive = isSpotifydRunning();
    const spotifydDeviceName = readSpotifydDeviceName();
    if (!best) {
      if (spotifydActive) {
        return {
          localRunning: true,
          bus: '',
          spotifydActive: true,
          spotifydDeviceName,
          localLauncher: launcher ? launcher.label : 'spotifyd (~15 MB RAM)',
          mpris: null
        };
      }
      return {
        localRunning: false,
        bus: '',
        spotifydActive: false,
        spotifydDeviceName,
        localLauncher: launcher ? launcher.label : '',
        mpris: null
      };
    }
    const isSdBus = /spotifyd/i.test(best.bus);
    return {
      localRunning: true,
      bus: best.bus,
      spotifydActive,
      spotifydDeviceName,
      localLauncher: isSdBus ? 'spotifyd (~15 MB RAM)' : (best.bus.includes('spotify') ? 'Spotify Flatpak' : (launcher ? launcher.label : 'Spotify')),
      mpris: best.mpris
    };
  }

  function spawnWithBridgeLog(cmd, args, userDataDir) {
    if (userDataDir) {
      try { fs.mkdirSync(userDataDir, { recursive: true }); } catch {}
    }
    let logFd = null;
    try {
      fs.mkdirSync(path.dirname(BRIDGE_LOG_PATH), { recursive: true });
      logFd = fs.openSync(BRIDGE_LOG_PATH, 'a');
    } catch {}
    try {
      const proc = spawn(cmd, args, {
        detached: true,
        stdio: logFd !== null ? ['ignore', 'ignore', logFd] : 'ignore',
        env: { ...process.env }
      });
      proc.unref();
    } finally {
      if (logFd !== null) {
        try { fs.closeSync(logFd); } catch {}
      }
    }
  }

  function startLocalSpotify() {
    const sol = getSoloistStatus();
    if (sol.installed && sol.configured) {
      if (sol.active) return { ok: true, alreadyRunning: true, soloistActive: true };
      return startSoloistService();
    }
    const buses = findAllMprisBuses();
    if (buses.length > 0) {
      return { ok: true, alreadyRunning: true, bus: buses[0] };
    }
    if (isSpotifydRunning()) {
      return { ok: true, alreadyRunning: true, spotifydActive: true };
    }
    cachedLauncher = detectLocalSpotifyLauncher();
    const launcher = cachedLauncher;
    if (!launcher) {
      return { ok: false, error: 'Nie znaleziono spotifyd ani Spotify (Flatpak com.spotify.Client / spotify).' };
    }
    if (launcher.kind === 'spotifyd-systemd') {
      try {
        execFileSync('systemctl', ['--user', 'start', launcher.unit], { stdio: 'ignore', timeout: 4000 });
        return { ok: true, launched: true, launcher: launcher.label };
      } catch (err) {
        return { ok: false, error: (err && err.message) || 'Nie udało się uruchomić commhub-spotifyd.service' };
      }
    }
    try {
      logBridgeEvent(`startLocalSpotify launching ${launcher.kind} with --user-data-dir=${launcher.userDataDir || '-'}`);
      spawnWithBridgeLog(launcher.cmd, launcher.args, launcher.userDataDir);
      if (launcher.kind === 'flatpak' || launcher.kind === 'native') {
        startSpotifyGamepadDaemon({ port: DEFAULT_CDP_PORT, waitMs: 35000, unrefSocket: true })
          .then((res) => { gamepadBridgeActive = Boolean(res && res.ok); })
          .catch((err) => {
            gamepadBridgeActive = false;
            logBridgeEvent(`startLocalSpotify daemon error: ${(err && err.message) || err}`);
          });
      }
      return { ok: true, launched: true, launcher: launcher.label };
    } catch (err) {
      return { ok: false, error: (err && err.message) || 'Nie udało się uruchomić Spotify' };
    }
  }

  function raiseOfficialSpotifyWindow() {
    try {
      gdbusCall([
        'call', '--session',
        '--dest', 'org.mpris.MediaPlayer2.spotify',
        '--object-path', '/org/mpris/MediaPlayer2',
        '--method', 'org.mpris.MediaPlayer2.Raise'
      ], 1500);
    } catch {}
  }

  async function openFlatpakSpotify() {
    cachedFlatpakApp = detectFlatpakSpotifyApp();
    const appInfo = cachedFlatpakApp;
    if (!appInfo) {
      return { ok: false, error: 'Nie znaleziono zainstalowanego Spotify (Flatpak com.spotify.Client ani spotify).' };
    }

    const cdpUp = await isCdpAvailable({ port: DEFAULT_CDP_PORT });
    if (cdpUp) {
      raiseOfficialSpotifyWindow();
      const inj = await startSpotifyGamepadDaemon({ port: DEFAULT_CDP_PORT, waitMs: 3000, unrefSocket: true });
      gamepadBridgeActive = Boolean(inj.ok);
      return { ok: true, raised: true, launcher: appInfo.label, gamepadInjected: gamepadBridgeActive, trustedInput: Boolean(inj.trustedInput) };
    }

    const buses = findAllMprisBuses();
    const hasOfficialRunning = buses.some((b) => /^org\.mpris\.MediaPlayer2\.spotify(\.|$)/.test(b));
    if (hasOfficialRunning) {
      logBridgeEvent('openFlatpakSpotify restarting existing Spotify instance without CDP');
      if (appInfo.kind === 'flatpak') {
        try { execFileSync('flatpak', ['kill', 'com.spotify.Client'], { stdio: 'ignore', timeout: 2500 }); } catch {}
      } else {
        try { execFileSync('pkill', ['-x', 'spotify'], { stdio: 'ignore', timeout: 1500 }); } catch {}
      }
      await new Promise((r) => setTimeout(r, 600));
    }

    try {
      logBridgeEvent(`openFlatpakSpotify launching ${appInfo.kind} with --user-data-dir=${appInfo.userDataDir || '-'}`);
      spawnWithBridgeLog(appInfo.cmd, appInfo.args, appInfo.userDataDir);
    } catch (err) {
      logBridgeEvent(`openFlatpakSpotify spawn error: ${(err && err.message) || err}`);
      return { ok: false, error: (err && err.message) || 'Nie udało się uruchomić aplikacji Spotify' };
    }

    // Attach persistent CDP gamepad & touchpad/cursor daemon in background once Spotify CEF finishes booting
    startSpotifyGamepadDaemon({ port: DEFAULT_CDP_PORT, waitMs: 35000, unrefSocket: true })
      .then((res) => { gamepadBridgeActive = Boolean(res && res.ok); })
      .catch((err) => {
        gamepadBridgeActive = false;
        logBridgeEvent(`openFlatpakSpotify daemon error: ${(err && err.message) || err}`);
      });

    return { ok: true, launched: true, launcher: appInfo.label, gamepadPending: true };
  }

  function stopLocalSpotify() {
    const sol = getSoloistStatus();
    if (sol.active || sol.unitExists) {
      stopSoloistService();
    }
    if (fs.existsSync(DEFAULT_SPOTIFYD_UNIT)) {
      try {
        execFileSync('systemctl', ['--user', 'stop', SPOTIFYD_UNIT_NAME], { stdio: 'ignore', timeout: 4000 });
      } catch {}
    }
    const buses = findAllMprisBuses();
    for (const bus of buses) {
      try {
        gdbusCall([
          'call', '--session',
          '--dest', bus,
          '--object-path', '/org/mpris/MediaPlayer2',
          '--method', 'org.mpris.MediaPlayer2.Quit'
        ], 1500);
      } catch {}
    }
    if (hasBinary('flatpak')) {
      try { execFileSync('flatpak', ['kill', 'com.spotify.Client'], { stdio: 'ignore', timeout: 2500 }); } catch {}
    }
    try { execFileSync('pkill', ['-x', 'spotify'], { stdio: 'ignore', timeout: 1500 }); } catch {}
    try { execFileSync('pkill', ['-x', 'spotifyd'], { stdio: 'ignore', timeout: 1500 }); } catch {}
    gamepadBridgeActive = false;
    return { ok: true, stopped: true };
  }

  function runMprisAction(action, params = {}) {
    const status = getLocalPlayerStatus();
    if (!status.localRunning || !status.bus) {
      return { ok: false, error: 'Lokalny odtwarzacz Spotify nie jest aktywny' };
    }
    const bus = status.bus;
    const callPlayer = (method) => gdbusCall([
      'call', '--session',
      '--dest', bus,
      '--object-path', '/org/mpris/MediaPlayer2',
      '--method', `org.mpris.MediaPlayer2.Player.${method}`
    ], 1500);
    const setProp = (prop, variant) => gdbusCall([
      'call', '--session',
      '--dest', bus,
      '--object-path', '/org/mpris/MediaPlayer2',
      '--method', 'org.freedesktop.DBus.Properties.Set',
      'org.mpris.MediaPlayer2.Player',
      prop,
      variant
    ], 1500);

    try {
      if (action === 'play_pause') { callPlayer('PlayPause'); return { ok: true, action }; }
      if (action === 'next') { callPlayer('Next'); return { ok: true, action }; }
      if (action === 'prev') { callPlayer('Previous'); return { ok: true, action }; }
      if (action === 'volume' || action === 'volume_delta') {
        const curVol = status.mpris ? status.mpris.volume : 100;
        const target = action === 'volume_delta'
          ? Math.max(0, Math.min(100, curVol + (Number(params.delta) || 0)))
          : Math.max(0, Math.min(100, Math.round(Number(params.volume) || 0)));
        setProp('Volume', `<double ${(target / 100).toFixed(2)}>`);
        return { ok: true, action, volume: target };
      }
      if (action === 'shuffle') {
        const cur = status.mpris ? Boolean(status.mpris.shuffle) : false;
        const next = params.enabled !== undefined ? Boolean(params.enabled) : !cur;
        setProp('Shuffle', `<boolean ${next ? 'true' : 'false'}>`);
        return { ok: true, action, shuffle: next };
      }
      if (action === 'repeat') {
        const cur = status.mpris ? status.mpris.repeat : 'off';
        const next = cur === 'off' ? 'context' : cur === 'context' ? 'track' : 'off';
        const gVal = next === 'track' ? 'Track' : next === 'context' ? 'Playlist' : 'None';
        setProp('LoopStatus', `<'${gVal}'>`);
        return { ok: true, action, repeat: next };
      }
      return { ok: false, error: `Nieobsługiwana akcja MPRIS2: '${action}'` };
    } catch (err) {
      return { ok: false, error: (err && err.message) || 'Błąd sterowania MPRIS2' };
    }
  }

  async function refreshState() {
    const sol = getSoloistStatus();
    const solPlayback = sol.active ? readSoloistPlayback() : null;
    const local = getLocalPlayerStatus();
    const flatpakApp = getFlatpakApp();
    if (gamepadBridgeActive || (local.localRunning && /spotify/i.test(local.bus || ''))) {
      gamepadBridgeActive = await isCdpAvailable({ port: DEFAULT_CDP_PORT });
    }
    const base = {
      localLauncher: sol.configured ? 'Spotify Soloist' : local.localLauncher,
      spotifydActive: Boolean(local.spotifydActive),
      spotifydDeviceName: String(local.spotifydDeviceName || ''),
      soloistInstalled: Boolean(sol.installed),
      soloistConfigured: Boolean(sol.configured),
      soloistActive: Boolean(sol.active),
      soloistDeviceName: String(sol.deviceName || ''),
      soloistDownloadUrl: String(sol.downloadUrl || ''),
      soloistDeveloperUrl: String(sol.developerUrl || ''),
      flatpakAvailable: Boolean(flatpakApp),
      flatpakLabel: flatpakApp ? flatpakApp.label : '',
      gamepadBridgeActive: Boolean(gamepadBridgeActive),
      gamepadBridgeLog: readBridgeLogTail(15),
      audioQuality: '',
      error: ''
    };

    const mprisPlaying = Boolean(local.localRunning && local.mpris && local.mpris.playing);
    const mprisHasTrack = Boolean(local.localRunning && local.mpris && local.mpris.track);
    const solPlaying = Boolean(solPlayback && solPlayback.playing);
    const solHasTrack = Boolean(solPlayback && solPlayback.track);

    const buildSoloistState = () => ({
      mode: 'soloist',
      active: true,
      localRunning: true,
      ...base,
      localLauncher: 'Spotify Soloist',
      audioQuality: String(solPlayback.audioQuality || ''),
      playing: solPlayback.playing,
      track: solPlayback.track,
      artist: solPlayback.artist,
      album: solPlayback.album,
      albumArt: solPlayback.albumArt,
      progressMs: solPlayback.positionMs,
      durationMs: solPlayback.lengthMs,
      progress: solPlayback.progress,
      duration: solPlayback.duration,
      volume: solPlayback.volume,
      shuffle: solPlayback.shuffle,
      repeat: solPlayback.repeat,
      device: sol.deviceName || 'Spotify Soloist'
    });

    const buildMprisState = () => {
      const m = local.mpris;
      const isSdBus = /spotifyd/i.test(local.bus || '');
      return {
        mode: 'mpris',
        active: true,
        localRunning: true,
        ...base,
        playing: m.playing,
        track: m.track,
        artist: m.artist,
        album: m.album,
        albumArt: m.albumArt,
        progressMs: m.positionMs,
        durationMs: m.lengthMs,
        progress: m.progress,
        duration: m.duration,
        volume: m.volume,
        shuffle: m.shuffle,
        repeat: m.repeat,
        device: isSdBus && local.spotifydDeviceName ? local.spotifydDeviceName : (local.localLauncher || 'Spotify Flatpak')
      };
    };

    if (solPlaying) return buildSoloistState();
    if (mprisPlaying) return buildMprisState();
    if (solHasTrack) return buildSoloistState();
    if (mprisHasTrack) return buildMprisState();

    if (sol.active) {
      return {
        mode: 'standby',
        active: true,
        localRunning: true,
        ...base,
        localLauncher: 'Spotify Soloist',
        playing: false,
        track: '',
        artist: '',
        album: '',
        albumArt: '',
        progressMs: 0,
        durationMs: 0,
        progress: '0:00',
        duration: '0:00',
        volume: (solPlayback && Number.isFinite(solPlayback.volume)) ? solPlayback.volume : 85,
        shuffle: Boolean(solPlayback && solPlayback.shuffle),
        repeat: (solPlayback && solPlayback.repeat) || 'off',
        device: sol.deviceName || 'Spotify Soloist'
      };
    }

    if (local.localRunning && local.mpris) return buildMprisState();

    if (local.localRunning) {
      return {
        mode: 'standby',
        active: true,
        localRunning: true,
        ...base,
        playing: false,
        track: '',
        artist: '',
        album: '',
        albumArt: '',
        progressMs: 0,
        durationMs: 0,
        progress: '0:00',
        duration: '0:00',
        volume: 85,
        shuffle: false,
        repeat: 'off',
        device: local.spotifydDeviceName || local.localLauncher || 'spotifyd'
      };
    }

    return {
      mode: 'idle',
      active: false,
      localRunning: false,
      ...base,
      playing: false,
      track: '',
      artist: '',
      album: '',
      albumArt: '',
      progressMs: 0,
      durationMs: 0,
      progress: '0:00',
      duration: '0:00',
      volume: 100,
      shuffle: false,
      repeat: 'off',
      device: ''
    };
  }

  async function performAction(payload = {}) {
    const act = String((payload && payload.action) || '').trim().toLowerCase();
    if (act === 'soloist_download') {
      const res = downloadOfficialSoloist();
      cachedLauncher = undefined;
      return { ...res, state: await refreshState() };
    }
    if (act === 'soloist_import_file') {
      const res = importSoloistFile(payload.filePath);
      cachedLauncher = undefined;
      return { ...res, state: await refreshState() };
    }
    if (act === 'soloist_save_key') {
      const res = configureSoloistKeyAndService({ apiKey: payload.apiKey, deviceName: payload.deviceName });
      cachedLauncher = undefined;
      return { ...res, state: await refreshState() };
    }
    if (act === 'soloist_start') {
      const res = startSoloistService();
      return { ...res, state: await refreshState() };
    }
    if (act === 'soloist_stop') {
      const res = stopSoloistService();
      return { ...res, state: await refreshState() };
    }
    if (act === 'soloist_reset') {
      const res = resetSoloist();
      cachedLauncher = undefined;
      return { ...res, state: await refreshState() };
    }
    if (act === 'start') {
      const res = startLocalSpotify();
      const state = await refreshState();
      return { ...res, state };
    }
    if (act === 'stop') {
      const res = stopLocalSpotify();
      const state = await refreshState();
      return { ...res, state };
    }
    if (act === 'open_flatpak') {
      const res = await openFlatpakSpotify();
      const state = await refreshState();
      return { ...res, state };
    }
    if (act === 'refresh') {
      return { ok: true, state: await refreshState() };
    }

    const st = await refreshState();
    if (st.mode === 'soloist') {
      return runSoloistControl(act, payload, st);
    }
    if (st.mode === 'standby') {
      const devLabel = st.soloistActive
        ? (st.soloistDeviceName || 'Steam Deck')
        : (st.spotifydDeviceName || 'Steam Deck');
      const engineName = st.soloistActive ? 'Spotify Soloist' : 'spotifyd';
      return {
        ok: false,
        error: `${engineName} czeka w gotowości — wybierz urządzenie „${devLabel}” w aplikacji Spotify na telefonie.`
      };
    }
    if (st.localRunning) {
      return runMprisAction(act, payload);
    }
    return { ok: false, error: 'Spotify nie jest uruchomione (włącz Soloist lub Spotify Flatpak).' };
  }

  return {
    getLocalPlayerStatus,
    refreshState,
    performAction
  };
}

module.exports = {
  DEFAULT_SPOTIFYD_CONF,
  DEFAULT_SPOTIFYD_BIN,
  DEFAULT_SPOTIFYD_UNIT,
  SPOTIFYD_UNIT_NAME,
  formatDurationMs,
  parseAllMprisSpotifyNames,
  parseMprisListNames,
  pickBestMprisCandidate,
  parseMprisPlayerProps,
  parseSpotifydDeviceName,
  detectFlatpakDeviceFlag,
  detectFlatpakSpotifyApp,
  detectLocalSpotifyLauncher,
  createSpotifyController
};
