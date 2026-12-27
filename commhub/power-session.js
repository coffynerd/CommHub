'use strict';

const fs = require('fs');
const path = require('path');

const AC_SUPPLY_TYPES = new Set(['Mains', 'USB', 'USB_PD', 'USB_C', 'USB_DCP']);
const DESKTOP_SHELL_COMMS = new Set([
  'plasmashell',
  'kwin_wayland',
  'kwin_x11',
  'gnome-shell',
  'xfce4-session',
  'cinnamon',
  'mate-session'
]);

function detectOnAcPower({ powerMonitor, isLowPower = false, psDir = '/sys/class/power_supply' } = {}) {
  try {
    if (fs.existsSync(psDir)) {
      const entries = fs.readdirSync(psDir);
      let sawAc = false;
      for (const name of entries) {
        const dir = path.join(psDir, name);
        let type = '';
        try {
          type = fs.readFileSync(path.join(dir, 'type'), 'utf8').trim();
        } catch {
          continue;
        }
        if (AC_SUPPLY_TYPES.has(type)) {
          sawAc = true;
          try {
            const online = fs.readFileSync(path.join(dir, 'online'), 'utf8').trim();
            if (online === '1') return true;
          } catch {}
        }
      }
      if (sawAc) return false;
    }
  } catch {}
  try {
    if (powerMonitor && typeof powerMonitor.isOnBatteryPower === 'function') {
      return !powerMonitor.isOnBatteryPower();
    }
  } catch {}
  return !isLowPower;
}

function computeEffectiveLowPower(profile, onAc) {
  const p = typeof profile === 'string' ? profile.trim().toLowerCase() : 'auto';
  if (p === 'performance') return false;
  if (p === 'battery') return true;
  return !onAc;
}

function detectSessionMode({ isLowPower = false, env = process.env, procDir = '/proc' } = {}) {
  const forced = String((env && env.COMMHUB_SESSION_MODE) || '').trim().toLowerCase();
  if (forced === 'desktop' || forced === 'gaming') return forced;
  if (!isLowPower) return 'desktop';
  try {
    const entries = fs.readdirSync(procDir);
    let hasDesktopShell = false;
    let hasGamescope = false;
    for (const name of entries) {
      if (!/^\d+$/.test(name)) continue;
      let comm = '';
      try {
        comm = fs.readFileSync(path.join(procDir, name, 'comm'), 'utf8').trim().toLowerCase();
      } catch {
        continue;
      }
      if (DESKTOP_SHELL_COMMS.has(comm)) {
        hasDesktopShell = true;
        break;
      }
      if (comm === 'gamescope-session' || comm === 'gamescope') {
        hasGamescope = true;
      }
    }
    if (hasDesktopShell) return 'desktop';
    if (hasGamescope) return 'gaming';
  } catch {}
  if (
    (env && env.KDE_FULL_SESSION === 'true') ||
    /kde|plasma|gnome|xfce/i.test((env && env.XDG_CURRENT_DESKTOP) || '')
  ) {
    return 'desktop';
  }
  return 'gaming';
}

function isServiceEnabledForMode(svc, mode) {
  if (!svc) return false;
  return mode === 'gaming' ? Boolean(svc.enabledGaming) : Boolean(svc.enabled);
}

function detectPipeWireStatus({ env = process.env, uid } = {}) {
  try {
    const resolvedUid = uid !== undefined
      ? uid
      : (typeof process.getuid === 'function' ? process.getuid() : 1000);
    const runtimeDir = (env && env.XDG_RUNTIME_DIR) || `/run/user/${resolvedUid}`;
    if (!runtimeDir) return false;
    return (
      fs.existsSync(path.join(runtimeDir, 'pipewire-0')) ||
      fs.existsSync(path.join(runtimeDir, 'pulse', 'native'))
    );
  } catch {
    return false;
  }
}

module.exports = {
  detectOnAcPower,
  computeEffectiveLowPower,
  detectSessionMode,
  isServiceEnabledForMode,
  detectPipeWireStatus
};
