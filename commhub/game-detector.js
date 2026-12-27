'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFileSync } = require('child_process');

const KNOWN_GAME_EXECUTABLES = [
  'proton',
  'wine64-preloader',
  'wine-preloader',
  'gamescope',
  'gamemoderun',
  'lutris',
  'heroic',
  'minecraft',
  'retroarch',
  'rpcs3',
  'dolphin-emu',
  'pcsx2',
  'yuzu',
  'ryujinx',
  'cemu',
  'cs2',
  'dota2',
  'factorio',
  'valheim',
  'witcher3',
  'cyberpunk2077',
  'eldenring',
  'bg3',
  'baldursgate3',
  'helldivers2',
  'pathofexile',
  'warframe',
  'wow.exe',
  'overwatch',
  'apex',
  'rocketleague'
];

const EXCLUDED_WINDOW_TERMS = [
  'commhub',
  'stream deck',
  'streamdeck',
  'firefox',
  'google chrome',
  'chromium',
  'brave',
  'vivaldi',
  'opera',
  'visual studio code',
  'vs code',
  'gnome-terminal',
  'konsole',
  'alacritty',
  'kitty',
  'wezterm',
  'ptyxis',
  'terminal',
  'nautilus',
  'pliki',
  'files',
  'settings',
  'ustawienia',
  'obs studio',
  'obs 3',
  'discord',
  'spotify',
  'desktop',
  'pulpit',
  'gnome shell',
  'top bar',
  'panel'
];

const GAME_TITLE_KEYWORDS = [
  'counter-strike',
  'dota',
  'minecraft',
  'factorio',
  'valheim',
  'cyberpunk',
  'elden ring',
  'witcher',
  'baldur',
  'helldivers',
  'league of legends',
  'valorant',
  'overwatch',
  'warframe',
  'world of warcraft',
  'path of exile',
  'rocket league',
  'retroarch',
  'rpcs3',
  'dolphin',
  'pcsx2',
  'ryujinx',
  'yuzu',
  'cemu',
  'gamescope'
];

function getSteamLibraryRoots(homeDir = os.homedir()) {
  const candidates = [
    path.join(homeDir, '.local', 'share', 'Steam', 'steamapps'),
    path.join(homeDir, '.steam', 'steam', 'steamapps'),
    path.join(homeDir, '.var', 'app', 'com.valvesoftware.Steam', '.local', 'share', 'Steam', 'steamapps')
  ];
  const roots = new Set();
  for (const dir of candidates) {
    if (fs.existsSync(dir)) {
      roots.add(dir);
      const libVdf = path.join(dir, 'libraryfolders.vdf');
      if (fs.existsSync(libVdf)) {
        try {
          const content = fs.readFileSync(libVdf, 'utf8');
          const matches = content.matchAll(/"path"\s+"([^"]+)"/g);
          for (const m of matches) {
            const extra = path.join(m[1], 'steamapps');
            if (fs.existsSync(extra)) {
              roots.add(extra);
            }
          }
        } catch {
          // ignore unreadable libraryfolders.vdf
        }
      }
    }
  }
  return Array.from(roots);
}

function getSteamAppNames(homeDir = os.homedir()) {
  const map = new Map();
  const roots = getSteamLibraryRoots(homeDir);
  for (const dir of roots) {
    let entries;
    try {
      entries = fs.readdirSync(dir);
    } catch {
      continue;
    }
    for (const file of entries) {
      if (!/^appmanifest_\d+\.acf$/i.test(file)) continue;
      try {
        const text = fs.readFileSync(path.join(dir, file), 'utf8');
        const idMatch = text.match(/"appid"\s+"(\d+)"/i);
        const nameMatch = text.match(/"name"\s+"([^"]+)"/i);
        if (idMatch && nameMatch) {
          const appId = idMatch[1];
          const name = nameMatch[1].trim();
          if (name && !/proton|steam linux runtime|steamworks common redistributables/i.test(name)) {
            map.set(appId, name);
          }
        }
      } catch {
        // ignore malformed manifest
      }
    }
  }
  return map;
}

function parseEnvironBuffer(buf) {
  const env = {};
  if (!buf || !buf.length) return env;
  const parts = buf.toString('utf8').split('\0');
  for (const p of parts) {
    const eq = p.indexOf('=');
    if (eq > 0) {
      env[p.slice(0, eq)] = p.slice(eq + 1);
    }
  }
  return env;
}

function detectRunningGameProcesses({ steamMap = null, procDir = '/proc' } = {}) {
  const appNames = steamMap || getSteamAppNames();
  const found = [];

  let pids;
  try {
    pids = fs.readdirSync(procDir).filter((d) => /^\d+$/.test(d));
  } catch {
    return found;
  }

  for (const pidStr of pids) {
    const pid = Number.parseInt(pidStr, 10);
    let cmdline = '';
    try {
      cmdline = fs.readFileSync(path.join(procDir, pidStr, 'cmdline')).toString('utf8').replace(/\0+/g, ' ').trim();
    } catch {
      continue;
    }
    if (!cmdline) continue;
    const cmdLow = cmdline.toLowerCase();

    // Skip Steam client / webhelper itself
    if (cmdLow.includes('steamwebhelper') || /(?:^|\/)steam(?:\s|$)/.test(cmdLow)) {
      continue;
    }

    let env = {};
    try {
      env = parseEnvironBuffer(fs.readFileSync(path.join(procDir, pidStr, 'environ')));
    } catch {
      // ignore permission-denied processes
    }

    let steamAppId = env.SteamAppId || env.SteamGameId || '';
    if (!steamAppId && env.STEAM_COMPAT_DATA_PATH) {
      const m = env.STEAM_COMPAT_DATA_PATH.match(/compatdata\/(\d+)/);
      if (m) steamAppId = m[1];
    }

    if (steamAppId && appNames.has(String(steamAppId))) {
      found.push({
        pid,
        appId: String(steamAppId),
        name: appNames.get(String(steamAppId)),
        cmdline
      });
      continue;
    }

    const matchedExec = KNOWN_GAME_EXECUTABLES.find((kw) => cmdLow.includes(kw));
    if (matchedExec) {
      let guessedName = matchedExec;
      if (cmdLow.includes('.exe')) {
        const exeM = cmdline.match(/([^/\\]+\.exe)/i);
        if (exeM) {
          guessedName = exeM[1].replace(/\.exe$/i, '').replace(/[_-]+/g, ' ').trim();
        }
      }
      found.push({
        pid,
        appId: steamAppId ? String(steamAppId) : '',
        name: guessedName,
        cmdline
      });
    }
  }

  return found;
}

function getWmctrlWindows() {
  try {
    const out = execFileSync('wmctrl', ['-lpG'], {
      encoding: 'utf8',
      timeout: 1200,
      stdio: ['ignore', 'pipe', 'ignore']
    });
    const list = [];
    for (const line of out.split('\n')) {
      const m = line.trim().match(/^(\S+)\s+(-?\d+)\s+(\d+)\s+(-?\d+)\s+(-?\d+)\s+(\d+)\s+(\d+)\s+\S+\s+(.+)$/);
      if (m) {
        list.push({
          winId: m[1],
          desktop: Number.parseInt(m[2], 10),
          pid: Number.parseInt(m[3], 10),
          x: Number.parseInt(m[4], 10),
          y: Number.parseInt(m[5], 10),
          width: Number.parseInt(m[6], 10),
          height: Number.parseInt(m[7], 10),
          title: m[8].trim()
        });
      }
    }
    return list;
  } catch {
    return [];
  }
}

function isExcludedWindowTitle(title) {
  const low = (title || '').trim().toLowerCase();
  if (!low) return true;
  return EXCLUDED_WINDOW_TERMS.some((term) => low.includes(term));
}

function isLikelyFullscreen(w, h) {
  if (!w || !h) return false;
  const commonResolutions = [
    [1920, 1080],
    [2560, 1440],
    [3440, 1440],
    [3840, 2160],
    [2560, 1080],
    [1920, 1200],
    [1280, 720]
  ];
  return commonResolutions.some(([rw, rh]) => Math.abs(w - rw) <= 20 && Math.abs(h - rh) <= 40);
}

function pickBestGameSource(sources, opts = {}) {
  const windowSources = (Array.isArray(sources) ? sources : []).filter(
    (s) => s && typeof s.id === 'string' && s.id.startsWith('window:')
  );
  const runningGames = opts.runningGames !== undefined ? opts.runningGames : detectRunningGameProcesses();
  const wmctrlWindows = opts.wmctrlWindows !== undefined ? opts.wmctrlWindows : getWmctrlWindows();

  const gamePids = new Set(runningGames.map((g) => g.pid));
  const gameNames = runningGames.map((g) => (g.name || '').trim()).filter(Boolean);

  const scored = windowSources.map((src) => {
    const title = (src.name || '').trim();
    const low = title.toLowerCase();

    if (isExcludedWindowTitle(title)) {
      return {
        ...src,
        score: -100,
        matchedReason: 'excluded'
      };
    }

    let score = 0;
    const reasons = [];

    for (const gName of gameNames) {
      const gLow = gName.toLowerCase();
      if (gLow.length >= 3 && (low === gLow || low.includes(gLow) || gLow.includes(low))) {
        score += 100;
        reasons.push(`steam:${gName}`);
        break;
      }
    }

    const wmMatch = wmctrlWindows.find(
      (w) => w.title && (w.title === title || w.title.toLowerCase() === low || low.includes(w.title.toLowerCase()))
    );
    if (wmMatch) {
      if (gamePids.has(wmMatch.pid)) {
        score += 90;
        reasons.push(`pid:${wmMatch.pid}`);
      }
      if (isLikelyFullscreen(wmMatch.width, wmMatch.height)) {
        score += 60;
        reasons.push(`fullscreen:${wmMatch.width}x${wmMatch.height}`);
      }
    }

    if (GAME_TITLE_KEYWORDS.some((kw) => low.includes(kw))) {
      score += 50;
      reasons.push('keyword');
    }

    return {
      ...src,
      score,
      matchedReason: reasons.join(',')
    };
  });

  scored.sort((a, b) => b.score - a.score);

  const top = scored[0];
  const detectedGame = top && top.score >= 50
    ? {
        id: top.id,
        name: top.name,
        score: top.score,
        reason: top.matchedReason
      }
    : null;

  return {
    detectedGame,
    rankedWindows: scored
  };
}

function detectActiveGameInfo(opts = {}) {
  const runningGames = opts.runningGames !== undefined ? opts.runningGames : detectRunningGameProcesses();
  const wmctrlWindows = opts.wmctrlWindows !== undefined ? opts.wmctrlWindows : getWmctrlWindows();

  if (runningGames.length > 0) {
    for (const g of runningGames) {
      const gNameLow = (g.name || '').trim().toLowerCase();
      const wmMatch = wmctrlWindows.find((w) => {
        if (!w || !w.title || isExcludedWindowTitle(w.title)) return false;
        if (g.pid && w.pid === g.pid) return true;
        const wLow = w.title.toLowerCase();
        return gNameLow.length >= 3 && (wLow === gNameLow || wLow.includes(gNameLow) || gNameLow.includes(wLow));
      });
      if (wmMatch) {
        return {
          name: wmMatch.title || g.name,
          pid: g.pid,
          appId: g.appId || '',
          reason: 'process+wmctrl'
        };
      }
    }
    return {
      name: runningGames[0].name,
      pid: runningGames[0].pid,
      appId: runningGames[0].appId || '',
      reason: 'process'
    };
  }

  for (const w of wmctrlWindows) {
    if (!w || !w.title || isExcludedWindowTitle(w.title)) continue;
    const low = w.title.toLowerCase();
    if (GAME_TITLE_KEYWORDS.some((kw) => low.includes(kw))) {
      return {
        name: w.title,
        pid: w.pid || 0,
        appId: '',
        reason: 'wmctrl-keyword'
      };
    }
  }

  return null;
}

module.exports = {
  getSteamAppNames,
  detectRunningGameProcesses,
  getWmctrlWindows,
  isExcludedWindowTitle,
  pickBestGameSource,
  detectActiveGameInfo
};
