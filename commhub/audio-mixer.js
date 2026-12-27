'use strict';

const fs = require('fs');
const { execFileSync } = require('child_process');

const IGNORED_BINARIES = new Set([
  'steam',
  'steamwebhelper',
  'gamescope',
  'speech-dispatcher',
  'sd_dummy',
  'canberra-gtk-play',
  'gsd-sound'
]);

const IGNORED_APP_RE = /speech-dispatcher|libcanberra|bell-window-system/i;
const DISCORD_MATCH_RE = /commhub|discord|vesktop|webcord|armcord|vencord|teamspeak|mumble|webrtc\s*voiceengine/i;

function clampAudioMix(val) {
  const num = Number(val);
  if (!Number.isFinite(num)) return 0;
  return Math.max(-100, Math.min(100, Math.round(num)));
}

function computeMixVolumes(mix) {
  const m = clampAudioMix(mix);
  if (m === 0) {
    return { mix: 0, gameVol: 100, discordVol: 100 };
  }
  if (m > 0) {
    return { mix: m, gameVol: Math.max(0, 100 - m), discordVol: 100 };
  }
  return { mix: m, gameVol: 100, discordVol: Math.max(0, 100 + m) };
}

function parsePactlSinkInputs(stdout) {
  if (!stdout || typeof stdout !== 'string') return [];
  const results = [];
  const chunks = stdout.split(/^Sink Input #/m);
  for (let i = 1; i < chunks.length; i += 1) {
    const block = chunks[i];
    const idMatch = block.match(/^(\d+)/);
    if (!idMatch) continue;
    const id = idMatch[1];

    const mutedMatch = block.match(/^\s*Mute:\s*(\w+)/m);
    const muted = mutedMatch ? mutedMatch[1].toLowerCase() === 'yes' : false;

    let volumePct = 100;
    const volLineMatch = block.match(/^\s*Volume:\s*(.+)$/m);
    if (volLineMatch) {
      const pctMatches = Array.from(volLineMatch[1].matchAll(/(\d+)%/g)).map((m) => Number.parseInt(m[1], 10));
      if (pctMatches.length > 0) {
        volumePct = Math.round(pctMatches.reduce((a, b) => a + b, 0) / pctMatches.length);
      }
    }

    const prop = (name) => {
      const re = new RegExp(`^\\s*${name.replace(/\./g, '\\.')}\\s*=\\s*"([^"]*)"`, 'm');
      const m = block.match(re);
      return m ? m[1].trim() : '';
    };

    const pidRaw = prop('application.process.id');
    const pid = /^\d+$/.test(pidRaw) ? Number.parseInt(pidRaw, 10) : 0;

    results.push({
      id,
      muted,
      volumePct,
      appName: prop('application.name'),
      binary: prop('application.process.binary'),
      nodeName: prop('node.name'),
      mediaName: prop('media.name'),
      mediaRole: prop('media.role'),
      pid
    });
  }
  return results;
}

function defaultReadCmdline(pid) {
  if (!pid || pid <= 0) return '';
  try {
    return fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').replace(/\0+/g, ' ').trim();
  } catch {
    return '';
  }
}

function classifySinkInput(entry, { readCmdline = defaultReadCmdline, commhubPids = null } = {}) {
  if (!entry || typeof entry !== 'object') return 'ignore';
  const role = String(entry.mediaRole || '').trim().toLowerCase();
  if (role === 'event' || role === 'notification') {
    return 'ignore';
  }
  const binary = String(entry.binary || '').trim().toLowerCase();
  const appName = String(entry.appName || '').trim();
  if (IGNORED_BINARIES.has(binary) || IGNORED_APP_RE.test(appName)) {
    return 'ignore';
  }

  if (commhubPids && entry.pid && (commhubPids.has ? commhubPids.has(entry.pid) : false)) {
    return 'discord';
  }

  const combined = `${binary} ${appName} ${entry.nodeName || ''} ${entry.mediaName || ''}`;
  if (DISCORD_MATCH_RE.test(combined)) {
    return 'discord';
  }

  if (binary === 'electron') {
    let cmd = '';
    if (typeof readCmdline === 'function' && entry.pid) {
      try {
        cmd = String(readCmdline(entry.pid) || '');
      } catch {
        cmd = '';
      }
    }
    if (!cmd || /commhub|discord/i.test(cmd)) {
      return 'discord';
    }
  }

  return 'game';
}

function listSinkInputs() {
  const stdout = execFileSync('pactl', ['list', 'sink-inputs'], {
    encoding: 'utf8',
    timeout: 2000,
    env: { ...process.env, LC_ALL: 'C' },
    stdio: ['ignore', 'pipe', 'ignore']
  });
  return parsePactlSinkInputs(stdout);
}

function getAudioMixStatus({ mix = 0, commhubPids = null } = {}) {
  const vols = computeMixVolumes(mix);
  try {
    const inputs = listSinkInputs();
    const discordStreams = [];
    const gameStreams = [];
    for (const inp of inputs) {
      const kind = classifySinkInput(inp, { commhubPids });
      if (kind === 'discord') discordStreams.push(inp);
      else if (kind === 'game') gameStreams.push(inp);
    }
    return {
      ok: true,
      ...vols,
      discordStreams: discordStreams.length,
      gameStreams: gameStreams.length,
      discordIds: discordStreams.map((s) => s.id),
      gameIds: gameStreams.map((s) => s.id)
    };
  } catch (err) {
    return {
      ok: false,
      ...vols,
      discordStreams: 0,
      gameStreams: 0,
      discordIds: [],
      gameIds: [],
      error: (err && err.message) || 'Brak dostępu do pactl / PipeWire'
    };
  }
}

function applyAudioMix(mix = 0, { commhubPids = null } = {}) {
  const vols = computeMixVolumes(mix);
  try {
    const inputs = listSinkInputs();
    const discordStreams = [];
    const gameStreams = [];
    const env = { ...process.env, LC_ALL: 'C' };

    for (const inp of inputs) {
      const kind = classifySinkInput(inp, { commhubPids });
      if (kind === 'discord') {
        discordStreams.push(inp);
        try {
          execFileSync('pactl', ['set-sink-input-volume', String(inp.id), `${vols.discordVol}%`], {
            timeout: 1500,
            env,
            stdio: 'ignore'
          });
        } catch {}
      } else if (kind === 'game') {
        gameStreams.push(inp);
        try {
          execFileSync('pactl', ['set-sink-input-volume', String(inp.id), `${vols.gameVol}%`], {
            timeout: 1500,
            env,
            stdio: 'ignore'
          });
        } catch {}
      }
    }

    return {
      ok: true,
      ...vols,
      discordStreams: discordStreams.length,
      gameStreams: gameStreams.length,
      discordIds: discordStreams.map((s) => s.id),
      gameIds: gameStreams.map((s) => s.id)
    };
  } catch (err) {
    return {
      ok: false,
      ...vols,
      discordStreams: 0,
      gameStreams: 0,
      discordIds: [],
      gameIds: [],
      error: (err && err.message) || 'Brak dostępu do pactl / PipeWire'
    };
  }
}

module.exports = {
  clampAudioMix,
  computeMixVolumes,
  parsePactlSinkInputs,
  classifySinkInput,
  getAudioMixStatus,
  applyAudioMix
};
