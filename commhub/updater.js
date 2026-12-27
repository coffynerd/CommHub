'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execFile } = require('child_process');

const DEFAULT_UPDATE_REPO = 'coffynerd/CommHub';
const UPDATE_DIR = path.join(os.homedir(), '.config', 'commhub');
const UPDATE_STATUS_PATH = path.join(UPDATE_DIR, 'update-status.json');
const UPDATE_LOG_PATH = path.join(UPDATE_DIR, 'update.log');
const COMMHUB_ARCHIVE_MARKER = '# __COMMHUB_ARCHIVE_BELOW__';
const DECKY_ARCHIVE_MARKER = '# __DECKY_COMMHUB_ARCHIVE_BELOW__';
const MIN_COMMHUB_BYTES = 10000;
const MIN_DECKY_BYTES = 5000;

function sanitizeRepo(repo, fallback = DEFAULT_UPDATE_REPO) {
  if (typeof repo !== 'string') return fallback;
  let cleaned = repo.trim();
  if (!cleaned) return fallback;
  cleaned = cleaned.replace(/^https?:\/\/(?:www\.)?github\.com\//i, '');
  cleaned = cleaned.replace(/^git@github\.com:/i, '');
  cleaned = cleaned.replace(/\.git$/i, '');
  cleaned = cleaned.replace(/\/+$/, '');
  if (/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(cleaned)) {
    return cleaned;
  }
  return fallback;
}

function parseVersionParts(versionStr) {
  const m = String(versionStr || '0.0.0').trim().replace(/^v/i, '').match(/^(\d+)\.(\d+)\.(\d+)/);
  if (!m) return [0, 0, 0];
  return [Number.parseInt(m[1], 10) || 0, Number.parseInt(m[2], 10) || 0, Number.parseInt(m[3], 10) || 0];
}

function compareVersions(a, b) {
  const pa = parseVersionParts(a);
  const pb = parseVersionParts(b);
  for (let i = 0; i < 3; i += 1) {
    if (pa[i] > pb[i]) return 1;
    if (pa[i] < pb[i]) return -1;
  }
  return 0;
}

function parseInstallerVersion(scriptText, varName = 'COMMHUB_VERSION') {
  if (typeof scriptText !== 'string' || !scriptText) return '';
  const escaped = String(varName).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`^${escaped}="([0-9]+\\.[0-9]+\\.[0-9]+)"`, 'm');
  const m = scriptText.match(re);
  return m ? m[1] : '';
}

function hasExactMarkerLine(scriptText, marker) {
  if (typeof scriptText !== 'string' || !scriptText) return false;
  return scriptText.split(/\r?\n/).some((line) => line === marker);
}

function detectLocalDecky(homeDir = os.homedir()) {
  const pluginsDir = path.join(homeDir, 'homebrew', 'plugins');
  const deckyLoaderInstalled = fs.existsSync(pluginsDir);
  let deckyNeedsSudo = false;
  if (deckyLoaderInstalled) {
    try {
      fs.accessSync(pluginsDir, fs.constants.W_OK);
    } catch {
      deckyNeedsSudo = true;
    }
  }
  const pkgPath = path.join(pluginsDir, 'CommHub', 'package.json');
  let localDeckyVersion = '';
  try {
    if (fs.existsSync(pkgPath)) {
      const data = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
      if (data && typeof data.version === 'string') {
        localDeckyVersion = data.version.trim();
      }
    }
  } catch {
    localDeckyVersion = '';
  }
  return {
    deckyLoaderInstalled,
    deckyInstalled: Boolean(localDeckyVersion),
    localDeckyVersion,
    deckyNeedsSudo
  };
}

function canPasswordlessSudo(execFileImpl) {
  const execFn = execFileImpl || execFile;
  return new Promise((resolve) => {
    try {
      execFn('sudo', ['-n', 'true'], { timeout: 2000 }, (err) => {
        resolve(!err);
      });
    } catch {
      resolve(false);
    }
  });
}

function verifySudoPassword(password, spawnImpl) {
  const spawnFn = spawnImpl || spawn;
  if (typeof password !== 'string' || !password) {
    return Promise.resolve(false);
  }
  return new Promise((resolve) => {
    let settled = false;
    const finish = (ok) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(Boolean(ok));
    };
    let child = null;
    const timer = setTimeout(() => {
      try {
        if (child) child.kill('SIGKILL');
      } catch {}
      finish(false);
    }, 5000);
    try {
      child = spawnFn('sudo', ['-S', '-k', '-v'], {
        stdio: ['pipe', 'ignore', 'ignore'],
        env: { ...process.env, LC_ALL: 'C' }
      });
      child.on('error', () => finish(false));
      child.on('close', (code) => finish(code === 0));
      if (child.stdin) {
        child.stdin.on('error', () => {});
        child.stdin.write(`${password}\n`);
        child.stdin.end();
      } else {
        finish(false);
      }
    } catch {
      finish(false);
    }
  });
}

function curlFetchText(url, timeoutMs = 15000, headers = {}) {
  return new Promise((resolve, reject) => {
    const maxSec = Math.max(3, Math.ceil(timeoutMs / 1000));
    const args = ['-fsSL', '--max-time', String(maxSec), '-A', 'CommHub-Updater/2.0.4'];
    for (const [k, v] of Object.entries(headers || {})) {
      args.push('-H', `${k}: ${v}`);
    }
    args.push(url);
    execFile('curl', args, { maxBuffer: 16 * 1024 * 1024, timeout: timeoutMs + 2000 }, (err, stdout) => {
      if (err) {
        reject(err);
        return;
      }
      resolve(String(stdout || ''));
    });
  });
}

async function fetchText(url, { fetchImpl, headers = {}, timeoutMs = 12000 } = {}) {
  const fn = fetchImpl || globalThis.fetch;
  if (typeof fn === 'function') {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const resp = await fn(url, {
        headers: {
          'User-Agent': 'CommHub-Updater/2.0.4',
          ...headers
        },
        signal: ctrl.signal
      });
      if (!resp || !resp.ok) {
        throw new Error(`HTTP ${resp ? resp.status : 'error'}`);
      }
      return await resp.text();
    } catch (err) {
      if (fetchImpl) throw err;
    } finally {
      clearTimeout(timer);
    }
  }
  return curlFetchText(url, timeoutMs, headers);
}

async function resolveRepoBranch(repo, fetchImpl) {
  const cleanRepo = sanitizeRepo(repo);
  try {
    const raw = await fetchText(`https://api.github.com/repos/${cleanRepo}`, {
      fetchImpl,
      headers: { Accept: 'application/vnd.github+json' },
      timeoutMs: 6000
    });
    const data = JSON.parse(raw);
    const branch = data && typeof data.default_branch === 'string' ? data.default_branch.trim() : '';
    return branch || null;
  } catch {
    return null;
  }
}

function buildBranchCandidates(preferredBranch) {
  const list = [];
  for (const b of [preferredBranch, 'main', 'master']) {
    const clean = typeof b === 'string' ? b.trim() : '';
    if (clean && !list.includes(clean)) list.push(clean);
  }
  return list;
}

async function fetchRawFile(repo, branches, relPath, fetchImpl, timeoutMs = 15000) {
  const cleanRepo = sanitizeRepo(repo);
  const candidates = Array.isArray(branches) ? branches : buildBranchCandidates(branches);
  let lastErr = null;
  for (const branch of candidates) {
    const url = `https://raw.githubusercontent.com/${cleanRepo}/${encodeURIComponent(branch)}/${relPath}?t=${Date.now()}`;
    try {
      const text = await fetchText(url, { fetchImpl, timeoutMs });
      return { branch, text, url };
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr || new Error(`Nie udało się pobrać ${relPath} z GitHuba`);
}

async function checkForUpdates({ currentVersion = '0.0.0', repo = DEFAULT_UPDATE_REPO, fetchImpl } = {}) {
  const cleanRepo = sanitizeRepo(repo);
  const localDecky = detectLocalDecky();
  try {
    const detectedBranch = await resolveRepoBranch(cleanRepo, fetchImpl);
    const candidates = buildBranchCandidates(detectedBranch);
    const commhubFile = await fetchRawFile(cleanRepo, candidates, 'install_commhub.sh', fetchImpl, 12000);
    const remoteVersion = parseInstallerVersion(commhubFile.text, 'COMMHUB_VERSION');
    if (!remoteVersion) {
      return {
        ok: false,
        repo: cleanRepo,
        branch: commhubFile.branch,
        currentVersion,
        ...localDecky,
        error: 'Nie znaleziono COMMHUB_VERSION w install_commhub.sh'
      };
    }

    let deckyRemoteVersion = '';
    try {
      const deckyFile = await fetchRawFile(cleanRepo, [commhubFile.branch], 'install_decky_commhub.sh', fetchImpl, 10000);
      deckyRemoteVersion = parseInstallerVersion(deckyFile.text, 'PLUGIN_VERSION');
    } catch {
      // Decky installer is optional
    }

    const deckyUpdateAvailable = Boolean(
      deckyRemoteVersion &&
      (!localDecky.localDeckyVersion || compareVersions(deckyRemoteVersion, localDecky.localDeckyVersion) > 0)
    );

    return {
      ok: true,
      repo: cleanRepo,
      branch: commhubFile.branch,
      currentVersion,
      remoteVersion,
      updateAvailable: compareVersions(remoteVersion, currentVersion) > 0,
      ...localDecky,
      deckyRemoteVersion,
      deckyUpdateAvailable,
      checkedAt: new Date().toISOString()
    };
  } catch (err) {
    return {
      ok: false,
      repo: cleanRepo,
      currentVersion,
      ...localDecky,
      error: (err && err.message) || 'Błąd sprawdzania aktualizacji na GitHubie'
    };
  }
}

function readLogTail(maxLines = 8) {
  try {
    if (!fs.existsSync(UPDATE_LOG_PATH)) return [];
    const content = fs.readFileSync(UPDATE_LOG_PATH, 'utf8');
    const lines = content
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    return lines.slice(-maxLines);
  } catch {
    return [];
  }
}

function writeUpdateStatus(statusObj) {
  fs.mkdirSync(UPDATE_DIR, { recursive: true });
  const tmp = `${UPDATE_STATUS_PATH}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(statusObj, null, 2), 'utf8');
  fs.renameSync(tmp, UPDATE_STATUS_PATH);
}

function getUpdateStatus() {
  const tail = readLogTail(8);
  try {
    if (fs.existsSync(UPDATE_STATUS_PATH)) {
      const raw = fs.readFileSync(UPDATE_STATUS_PATH, 'utf8');
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        return { ok: true, ...parsed, tail };
      }
    }
  } catch {
    // ignore corrupt status file
  }
  return { ok: true, state: 'idle', tail };
}

function shellQuote(str) {
  return `'${String(str).replace(/'/g, "'\\''")}'`;
}

function runRunnerDetached(runnerPath, unitName, { execFileImpl, spawnImpl } = {}) {
  const execFn = execFileImpl || execFile;
  const spawnFn = spawnImpl || spawn;
  return new Promise((resolve) => {
    execFn(
      'systemd-run',
      ['--user', `--unit=${unitName}`, '--collect', '--no-block', '/bin/bash', runnerPath],
      { timeout: 4000 },
      (err) => {
        if (!err) {
          resolve('systemd-run');
          return;
        }
        try {
          const child = spawnFn('/bin/bash', [runnerPath], {
            detached: true,
            stdio: 'ignore'
          });
          if (child && typeof child.unref === 'function') child.unref();
          resolve('spawn');
        } catch {
          resolve('failed');
        }
      }
    );
  });
}

async function applyUpdate({
  target = 'commhub',
  currentVersion = '0.0.0',
  repo = DEFAULT_UPDATE_REPO,
  branch = '',
  sudoPassword = '',
  fetchImpl,
  execFileImpl,
  spawnImpl,
  requireSudoCheck = false,
  canPasswordlessSudoImpl,
  verifySudoPasswordImpl,
  homeDir
} = {}) {
  const tgt = String(target || 'commhub').trim().toLowerCase();
  if (!['commhub', 'decky', 'both'].includes(tgt)) {
    return { ok: false, error: `Nieprawidłowy cel aktualizacji: ${tgt}` };
  }
  const cleanRepo = sanitizeRepo(repo);
  const localDecky = detectLocalDecky(homeDir);
  let useAskpass = false;
  let cleanSudoPassword = '';

  const needsElevationCheck =
    (tgt === 'decky' || tgt === 'both') &&
    localDecky.deckyNeedsSudo &&
    (!fetchImpl || requireSudoCheck);

  if (needsElevationCheck) {
    cleanSudoPassword = typeof sudoPassword === 'string' ? sudoPassword : '';
    const checkNopass = canPasswordlessSudoImpl || (() => canPasswordlessSudo(execFileImpl));
    const checkPwd = verifySudoPasswordImpl || ((pw) => verifySudoPassword(pw, spawnImpl));
    if (!cleanSudoPassword) {
      const hasNopass = await checkNopass();
      if (!hasNopass) {
        return {
          ok: false,
          needsSudoPassword: true,
          repo: cleanRepo,
          error: 'Katalog wtyczek Decky wymaga hasła sudo — wpisz hasło w polu powyżej i kliknij ponownie.'
        };
      }
    } else {
      const valid = await checkPwd(cleanSudoPassword);
      if (!valid) {
        cleanSudoPassword = '';
        return {
          ok: false,
          needsSudoPassword: true,
          repo: cleanRepo,
          error: 'Nieprawidłowe hasło sudo — spróbuj ponownie.'
        };
      }
      useAskpass = true;
    }
  }

  let chPath = '';
  let dkPath = '';
  let askpassPath = '';
  let runnerPath = '';
  const cleanupTemp = () => {
    for (const p of [askpassPath, chPath, dkPath, runnerPath]) {
      if (p) {
        try {
          if (fs.existsSync(p)) fs.unlinkSync(p);
        } catch {}
      }
    }
  };

  try {
    const detectedBranch = branch || (await resolveRepoBranch(cleanRepo, fetchImpl));
    const candidates = buildBranchCandidates(detectedBranch);
    let selectedBranch = candidates[0] || 'main';
    const ts = Date.now();
    let remoteVersion = '';
    let deckyRemoteVersion = '';

    if (tgt === 'commhub' || tgt === 'both') {
      const fetched = await fetchRawFile(cleanRepo, candidates, 'install_commhub.sh', fetchImpl, 25000);
      const text = fetched.text || '';
      if (!text.startsWith('#!/') || text.length < MIN_COMMHUB_BYTES || !hasExactMarkerLine(text, COMMHUB_ARCHIVE_MARKER)) {
        return {
          ok: false,
          repo: cleanRepo,
          error: 'Pobrany plik install_commhub.sh jest nieprawidłowy lub niekompletny'
        };
      }
      selectedBranch = fetched.branch;
      remoteVersion = parseInstallerVersion(text, 'COMMHUB_VERSION') || 'unknown';
      chPath = path.join('/tmp', `commhub-update-${ts}.sh`);
      fs.writeFileSync(chPath, text, { encoding: 'utf8', mode: 0o700 });
    }

    if (tgt === 'decky' || tgt === 'both') {
      const dkCandidates = buildBranchCandidates(selectedBranch).concat(candidates.filter((b) => b !== selectedBranch));
      const fetched = await fetchRawFile(cleanRepo, dkCandidates, 'install_decky_commhub.sh', fetchImpl, 25000);
      const text = fetched.text || '';
      if (!text.startsWith('#!/') || text.length < MIN_DECKY_BYTES || !hasExactMarkerLine(text, DECKY_ARCHIVE_MARKER)) {
        cleanupTemp();
        return {
          ok: false,
          repo: cleanRepo,
          error: 'Pobrany plik install_decky_commhub.sh jest nieprawidłowy lub niekompletny'
        };
      }
      selectedBranch = fetched.branch;
      deckyRemoteVersion = parseInstallerVersion(text, 'PLUGIN_VERSION') || 'unknown';
      dkPath = path.join('/tmp', `commhub-decky-update-${ts}.sh`);
      fs.writeFileSync(dkPath, text, { encoding: 'utf8', mode: 0o700 });
    }

    if (useAskpass && cleanSudoPassword) {
      askpassPath = path.join('/tmp', `commhub-askpass-${ts}.sh`);
      const askpassContent = `#!/usr/bin/env bash\nprintf '%s\\n' ${shellQuote(cleanSudoPassword)}\n`;
      fs.writeFileSync(askpassPath, askpassContent, { encoding: 'utf8', mode: 0o700 });
      try {
        fs.chmodSync(askpassPath, 0o700);
      } catch {}
    }
    cleanSudoPassword = '';

    runnerPath = path.join('/tmp', `commhub-update-runner-${ts}.sh`);
    fs.mkdirSync(UPDATE_DIR, { recursive: true });

    const trapTargets = [askpassPath, chPath, dkPath]
      .filter(Boolean)
      .map(shellQuote)
      .concat(['"$0"'])
      .join(' ');

    const lines = [
      '#!/usr/bin/env bash',
      'set -u',
      `trap 'rm -f ${trapTargets} 2>/dev/null || true' EXIT`,
      'export PATH="$HOME/CommHub/runtime/node/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:$PATH"',
      'export DECKY_HOME="$HOME"',
      ...(askpassPath ? [`export SUDO_ASKPASS=${shellQuote(askpassPath)}`] : []),
      `LOG_PATH=${shellQuote(UPDATE_LOG_PATH)}`,
      `STATUS_PATH=${shellQuote(UPDATE_STATUS_PATH)}`,
      `REPO=${shellQuote(cleanRepo)}`,
      `BRANCH=${shellQuote(selectedBranch)}`,
      `TARGET=${shellQuote(tgt)}`,
      `REMOTE_VER=${shellQuote(remoteVersion)}`,
      `DECKY_VER=${shellQuote(deckyRemoteVersion)}`,
      'write_status() {',
      '  local st="$1" step="$2" rc="${3:-0}"',
      '  cat << EOF > "${STATUS_PATH}.tmp"',
      '{',
      '  "state": "${st}",',
      '  "target": "${TARGET}",',
      '  "repo": "${REPO}",',
      '  "branch": "${BRANCH}",',
      '  "remoteVersion": "${REMOTE_VER}",',
      '  "deckyRemoteVersion": "${DECKY_VER}",',
      '  "step": "${step}",',
      '  "exitCode": ${rc},',
      '  "updatedAt": "$(date -Is)",',
      '  "logPath": "${LOG_PATH}"',
      '}',
      'EOF',
      '  mv -f "${STATUS_PATH}.tmp" "$STATUS_PATH" 2>/dev/null || true',
      '}',
      'sleep 1',
      '{',
      '  echo "=============================================================="',
      '  echo "[CommHub Updater] $(date -Is) Start target=${TARGET} repo=${REPO}@${BRANCH}"',
      '} >> "$LOG_PATH" 2>&1',
      'RC=0'
    ];

    if (chPath) {
      lines.push(
        `CH_SCRIPT=${shellQuote(chPath)}`,
        'write_status "running" "Instalacja / aktualizacja CommHub..." 0',
        'bash "$CH_SCRIPT" >> "$LOG_PATH" 2>&1 || RC=$?'
      );
    }
    if (dkPath) {
      lines.push(
        `DK_SCRIPT=${shellQuote(dkPath)}`,
        'write_status "running" "Budowanie i instalacja wtyczki Decky..." "$RC"',
        'bash "$DK_SCRIPT" >> "$LOG_PATH" 2>&1 || RC=$?'
      );
    }

    lines.push(
      'echo "[CommHub Updater] $(date -Is) Zakończono z kodem: $RC" >> "$LOG_PATH" 2>&1',
      'if [ "$RC" -eq 0 ]; then',
      '  write_status "done" "Zakończono pomyślnie" 0',
      'else',
      '  write_status "error" "Błąd instalacji (sprawdź log poniżej)" "$RC"',
      'fi',
      ''
    );

    fs.writeFileSync(runnerPath, lines.join('\n'), { encoding: 'utf8', mode: 0o700 });

    writeUpdateStatus({
      state: 'running',
      target: tgt,
      repo: cleanRepo,
      branch: selectedBranch,
      currentVersion,
      remoteVersion,
      deckyRemoteVersion,
      step: 'Uruchamianie instalatora w tle...',
      startedAt: new Date().toISOString(),
      logPath: UPDATE_LOG_PATH
    });

    const method = await runRunnerDetached(runnerPath, `commhub-updater-${ts}`, { execFileImpl, spawnImpl });
    if (method === 'failed') {
      cleanupTemp();
      writeUpdateStatus({
        state: 'error',
        target: tgt,
        repo: cleanRepo,
        step: 'Nie udało się uruchomić procesu aktualizacji',
        exitCode: 1,
        logPath: UPDATE_LOG_PATH
      });
      return { ok: false, repo: cleanRepo, error: 'Nie udało się uruchomić procesu aktualizacji' };
    }

    return {
      ok: true,
      started: true,
      target: tgt,
      repo: cleanRepo,
      branch: selectedBranch,
      remoteVersion,
      deckyRemoteVersion,
      logPath: UPDATE_LOG_PATH,
      method
    };
  } catch (err) {
    cleanSudoPassword = '';
    cleanupTemp();
    return {
      ok: false,
      repo: cleanRepo,
      error: (err && err.message) || 'Nie udało się uruchomić aktualizacji'
    };
  }
}

function applyCommHubUpdate(opts = {}) {
  return applyUpdate({ ...opts, target: 'commhub' });
}

module.exports = {
  DEFAULT_UPDATE_REPO,
  UPDATE_STATUS_PATH,
  UPDATE_LOG_PATH,
  sanitizeRepo,
  compareVersions,
  parseInstallerVersion,
  detectLocalDecky,
  canPasswordlessSudo,
  verifySudoPassword,
  resolveRepoBranch,
  fetchRawFile,
  checkForUpdates,
  getUpdateStatus,
  applyUpdate,
  applyCommHubUpdate
};
