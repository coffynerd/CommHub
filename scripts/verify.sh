#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

echo "[1/5] Syntax checks..."
for f in commhub/*.js commhub/renderer/*.js; do
    node --check "$f"
done
python3 -m py_compile decky-commhub/main.py scripts/pack_installers.py
bash -n install_commhub.sh install_decky_commhub.sh scripts/verify.sh
echo "  -> ALL_SYNTAX_OK"

echo "[2/5] Node unit, HTTP API auth/CORS, updater, preload & gamepad VM tests..."
node - "$ROOT" << 'JSEOF'
const assert = require('assert');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const vm = require('vm');

const ROOT = process.argv[2];
const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'ch-verify-'));
process.env.HOME = tmpHome;

function httpReq(port, reqPath, { method = 'GET', headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: reqPath, method, headers }, (res) => {
      let body = '';
      res.on('data', (c) => { body += c; });
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(body); } catch {}
        resolve({ status: res.statusCode, headers: res.headers, body, json });
      });
    });
    req.on('error', reject);
    req.end();
  });
}

(async () => {
  try {
    // 2a. config.js (apiToken + Desktop/Gaming split + powerProfile)
    const cfg = require(path.join(ROOT, 'commhub', 'config.js'));
    assert.strictEqual(cfg.sanitizePowerProfile('BATTERY'), 'battery');
    assert.strictEqual(cfg.sanitizePowerProfile('invalid'), 'auto');
    const genTok = cfg.generateApiToken();
    assert.ok(typeof genTok === 'string' && genTok.length >= 16);
    assert.strictEqual(cfg.sanitizeApiToken('  abc  '), 'abc');

    const legacy = {
      version: '1.5.0',
      services: [
        { id: 'messenger', name: 'Messenger', url: 'https://www.messenger.com', type: 'messenger', color: '#0084FF', enabled: true, builtin: true },
        { id: 'teams', name: 'MS Teams', url: 'https://teams.microsoft.com/v2/', type: 'teams', color: '#6264A7', enabled: true, builtin: true }
      ]
    };
    const mig = cfg.normalizeConfig(legacy);
    assert.strictEqual(mig.services.find((s) => s.id === 'teams').enabled, true);
    assert.strictEqual(mig.services.find((s) => s.id === 'teams').enabledGaming, false);
    const gt = cfg.toggleService(mig, 'teams', true, 'gaming');
    assert.strictEqual(gt.services.find((s) => s.id === 'teams').enabledGaming, true);
    assert.strictEqual(gt.services.find((s) => s.id === 'teams').enabled, true);
    const dt = cfg.toggleService(gt, 'teams', false, 'desktop');
    assert.strictEqual(dt.services.find((s) => s.id === 'teams').enabled, false);
    assert.strictEqual(dt.services.find((s) => s.id === 'teams').enabledGaming, true);

    // 2a2. config.js export/import, mutedChats, favoriteVoiceChannels
    const expCfg = cfg.exportPortableConfig({ ...dt, apiToken: 'secret-keep' }, { includeToken: false });
    assert.strictEqual(expCfg.schema, 'commhub-backup-v1');
    assert.strictEqual(expCfg.config.apiToken, '');
    const impCfg = cfg.importPortableConfig(expCfg, { ...dt, apiToken: 'existing-tok' });
    assert.strictEqual(impCfg.apiToken, 'existing-tok');
    const mutedRes = cfg.toggleMutedChat(impCfg, { service: 'whatsapp', chatName: 'Grupa' });
    assert.strictEqual(mutedRes.muted, true);
    assert.strictEqual(mutedRes.config.mutedChats.length, 1);
    const unmutedRes = cfg.toggleMutedChat(mutedRes.config, { service: 'whatsapp', chatName: 'Grupa' });
    assert.strictEqual(unmutedRes.muted, false);
    assert.strictEqual(unmutedRes.config.mutedChats.length, 0);
    const fav1 = cfg.toggleFavoriteVoiceChannel(impCfg, { guildId: '1', id: '10', name: 'General', guildName: 'Srv' });
    assert.strictEqual(fav1.favorited, true);
    assert.strictEqual(fav1.favorites.length, 1);
    const fav2 = cfg.toggleFavoriteVoiceChannel(fav1.config, { guildId: '1', id: '10', name: 'General', guildName: 'Srv' });
    assert.strictEqual(fav2.favorited, false);
    assert.strictEqual(fav2.favorites.length, 0);

    // 2a3. notifications-policy.js (profiles, overnight schedule, muted chats, sounds)
    const np = require(path.join(ROOT, 'commhub', 'notifications-policy.js'));
    assert.strictEqual(np.isWithinDndSchedule({ enabled: true, start: '22:00', end: '07:00', days: [0,1,2,3,4,5,6] }, new Date('2026-12-24T23:15:00')), true);
    assert.strictEqual(np.isWithinDndSchedule({ enabled: true, start: '22:00', end: '07:00', days: [0,1,2,3,4,5,6] }, new Date('2026-12-24T05:30:00')), true);
    assert.strictEqual(np.isWithinDndSchedule({ enabled: true, start: '22:00', end: '07:00', days: [0,1,2,3,4,5,6] }, new Date('2026-12-24T12:00:00')), false);
    const workEvalDc = np.evaluateNotificationPolicy({ notificationProfile: 'work' }, { service: 'discord' }, { nowDate: new Date('2026-12-24T12:00:00') });
    assert.strictEqual(workEvalDc.allowed, false);
    const workEvalTeams = np.evaluateNotificationPolicy({ notificationProfile: 'work' }, { service: 'teams' }, { nowDate: new Date('2026-12-24T12:00:00') });
    assert.strictEqual(workEvalTeams.allowed, true);
    const eveEvalTeams = np.evaluateNotificationPolicy({ notificationProfile: 'evening' }, { service: 'teams' }, { nowDate: new Date('2026-12-24T19:00:00') });
    assert.strictEqual(eveEvalTeams.allowed, false);
    const gameEvalWa = np.evaluateNotificationPolicy({ notificationProfile: 'gaming' }, { service: 'whatsapp' }, { sessionMode: 'gaming', nowDate: new Date('2026-12-24T19:00:00') });
    assert.strictEqual(gameEvalWa.allowed, true);
    assert.strictEqual(gameEvalWa.sound, 'none');
    const mutedEval = np.evaluateNotificationPolicy(mutedRes.config, { service: 'whatsapp', chatName: 'Grupa' }, { nowDate: new Date('2026-12-24T12:00:00') });
    assert.strictEqual(mutedEval.allowed, false);

    // 2a4. unread-tracker.js markChatRead
    const { createUnreadTracker } = require(path.join(ROOT, 'commhub', 'unread-tracker.js'));
    const ut = createUnreadTracker();
    const uMap = new Map([['messenger', 2]]);
    const cMap = new Map([['messenger', [
      { chatId: '1', chatName: 'Jan', rawUnreadCount: 1, unreadCount: 1, preview: 'A' },
      { chatId: '2', chatName: 'Anna', rawUnreadCount: 1, unreadCount: 1, preview: 'B' }
    ]]]);
    ut.applyScrape('messenger', 2, cMap.get('messenger'));
    const rem = ut.markChatRead('messenger', '1', 'Jan', uMap, cMap);
    assert.strictEqual(rem, 1);
    const afterScrape = ut.applyScrape('messenger', 2, [
      { chatId: '1', chatName: 'Jan', unreadCount: 1, preview: 'A' },
      { chatId: '2', chatName: 'Anna', unreadCount: 1, preview: 'B' }
    ]);
    assert.strictEqual(afterScrape.chats.find((c) => c.chatId === '1').unreadCount, 0);
    assert.strictEqual(afterScrape.chats.find((c) => c.chatId === '2').unreadCount, 1);

    // 2b. power-session.js
    const ps = require(path.join(ROOT, 'commhub', 'power-session.js'));
    assert.strictEqual(ps.computeEffectiveLowPower('performance', false), false);
    assert.strictEqual(ps.computeEffectiveLowPower('battery', true), true);
    assert.strictEqual(ps.computeEffectiveLowPower('auto', true), false);
    assert.strictEqual(ps.computeEffectiveLowPower('auto', false), true);
    assert.strictEqual(ps.detectSessionMode({ isLowPower: false, env: {} }), 'desktop');
    assert.strictEqual(ps.detectSessionMode({ isLowPower: true, env: { COMMHUB_SESSION_MODE: 'gaming' } }), 'gaming');
    assert.strictEqual(ps.isServiceEnabledForMode({ enabled: true, enabledGaming: false }, 'gaming'), false);
    assert.strictEqual(ps.isServiceEnabledForMode({ enabled: true, enabledGaming: false }, 'desktop'), true);

    const fakePsDir = path.join(tmpHome, 'ps');
    fs.mkdirSync(path.join(fakePsDir, 'AC'), { recursive: true });
    fs.writeFileSync(path.join(fakePsDir, 'AC', 'type'), 'USB_PD\n');
    fs.writeFileSync(path.join(fakePsDir, 'AC', 'online'), '1\n');
    assert.strictEqual(ps.detectOnAcPower({ psDir: fakePsDir, isLowPower: true }), true);
    fs.writeFileSync(path.join(fakePsDir, 'AC', 'online'), '0\n');
    assert.strictEqual(ps.detectOnAcPower({ psDir: fakePsDir, isLowPower: true }), false);
    const fakeRt = path.join(tmpHome, 'rt');
    fs.mkdirSync(fakeRt, { recursive: true });
    assert.strictEqual(ps.detectPipeWireStatus({ env: { XDG_RUNTIME_DIR: fakeRt } }), false);
    fs.writeFileSync(path.join(fakeRt, 'pipewire-0'), '');
    assert.strictEqual(ps.detectPipeWireStatus({ env: { XDG_RUNTIME_DIR: fakeRt } }), true);

    // 2c. api-server.js (token auth + strict localhost-only CORS + /api/health redaction)
    const { AvatarCache, createApiServer } = require(path.join(ROOT, 'commhub', 'api-server.js'));
    let activeToken = 'secret-tok-123';
    const srv = createApiServer({
      getState: () => ({ ok: true, version: '2.1.0', totalUnread: 5, dnd: false, incomingCall: { id: 'c1' }, services: [], chats: [], notifications: [] }),
      getApiToken: () => activeToken,
      avatarCache: new AvatarCache(8),
      mediaCache: new AvatarCache(8),
      actions: {
        setPowerProfile: async ({ profile }) => ({ ok: true, profile }),
        getDiscordLive: async () => ({ ok: true, inVoice: true, muted: false }),
        exportConfig: async () => ({ ok: true, schema: 'commhub-backup-v1' }),
        markChatRead: async (b) => ({ ok: true, ...b }),
        setNotificationPolicy: async (b) => ({ ok: true, ...b }),
        getAudioMix: async () => ({ ok: true, mix: 20, gameVol: 80, discordVol: 100, discordStreams: 1, gameStreams: 1 }),
        setAudioMix: async ({ mix }) => ({ ok: true, mix, gameVol: 100 - Math.max(0, mix), discordVol: 100 + Math.min(0, mix), discordStreams: 1, gameStreams: 1 }),
        spellcheckText: async ({ text }) => ({ ok: true, engine: 'builtin', issues: text ? [{ word: 'sprubuj', offset: 0, length: 7, suggestions: ['spróbuj'] }] : [] }),
        addSpellcheckWord: async ({ word }) => ({ ok: true, word }),
        getSpotifyState: async () => ({ ok: true, mode: 'mpris', active: true, track: 'Demo' }),
        spotifyAction: async ({ action }) => ({ ok: true, action, active: action === 'start' })
      }
    });
    const addr = await srv.start('127.0.0.1', 0);
    try {
      const port = addr.port;
      const hNoTok = await httpReq(port, '/api/health');
      assert.strictEqual(hNoTok.status, 200);
      assert.strictEqual(hNoTok.json.tokenRequired, true);
      assert.strictEqual(hNoTok.json.totalUnread, undefined);

      const sNoTok = await httpReq(port, '/api/state', { headers: { Origin: 'https://evil.example' } });
      assert.strictEqual(sNoTok.status, 401);
      assert.strictEqual(sNoTok.headers['access-control-allow-origin'], undefined);

      const sBadTok = await httpReq(port, '/api/state', { headers: { 'X-CommHub-Token': 'wrong' } });
      assert.strictEqual(sBadTok.status, 401);

      const sGood = await httpReq(port, '/api/state', {
        headers: { 'X-CommHub-Token': 'secret-tok-123', Origin: 'http://localhost:8080' }
      });
      assert.strictEqual(sGood.status, 200);
      assert.strictEqual(sGood.json.totalUnread, 5);
      assert.strictEqual(sGood.headers['access-control-allow-origin'], 'http://localhost:8080');

      const sBearer = await httpReq(port, '/api/state', { headers: { Authorization: 'Bearer secret-tok-123' } });
      assert.strictEqual(sBearer.status, 200);

      // No token configured -> backwards-compatible open access on localhost
      activeToken = '';
      const sOpen = await httpReq(port, '/api/state');
      assert.strictEqual(sOpen.status, 200);
      const dcLive = await httpReq(port, '/api/discord/live');
      assert.strictEqual(dcLive.status, 200);
      assert.strictEqual(dcLive.json.inVoice, true);
      const cfgExp = await httpReq(port, '/api/config/export');
      assert.strictEqual(cfgExp.status, 200);
      assert.strictEqual(cfgExp.json.schema, 'commhub-backup-v1');
      const mcr = await httpReq(port, '/api/chat/mark-read', { method: 'POST' });
      assert.strictEqual(mcr.status, 200);
      const pol = await httpReq(port, '/api/notifications/policy', { method: 'POST' });
      assert.strictEqual(pol.status, 200);
      const amGet = await httpReq(port, '/api/audio/mix');
      assert.strictEqual(amGet.status, 200);
      assert.strictEqual(amGet.json.mix, 20);
      const amPost = await httpReq(port, '/api/audio/mix', { method: 'POST' });
      assert.strictEqual(amPost.status, 200);
      const scPost = await httpReq(port, '/api/spellcheck', { method: 'POST' });
      assert.strictEqual(scPost.status, 200);
      assert.strictEqual(scPost.json.ok, true);
      const scAdd = await httpReq(port, '/api/spellcheck/add-word', { method: 'POST' });
      assert.strictEqual(scAdd.status, 200);
      const spPost = await httpReq(port, '/api/spotify/action', { method: 'POST' });
      assert.strictEqual(spPost.status, 200);
      const spGet = await httpReq(port, '/api/spotify/state');
      assert.strictEqual(spGet.status, 200);
      assert.strictEqual(spGet.json.mode, 'mpris');
    } finally {
      await srv.stop();
    }

    // 2d. main.js invariants (dynamic notifications, suspend/resume, IPC guards, token redaction)
    const mainSrc = fs.readFileSync(path.join(ROOT, 'commhub', 'main.js'), 'utf8');
    assert.ok(mainSrc.includes('isDesktopNotificationsSuppressed()'));
    assert.ok(mainSrc.includes("powerMonitor.on('suspend'"));
    assert.ok(mainSrc.includes("powerMonitor.on('resume'"));
    assert.ok(mainSrc.includes('apiTokenProtected: Boolean(appConfig.apiToken)'));
    assert.ok(mainSrc.includes("ipcMain.handle('shell:generate-api-token'"));
    for (const ch of ['shell:webview-scroll', 'shell:webview-key', 'shell:webview-nav', 'shell:is-text-input-focused', 'shell:focus-composer', 'shell:open-virtual-keyboard', 'shell:virtual-mouse']) {
      const idx = mainSrc.indexOf(`ipcMain.handle('${ch}'`);
      assert.ok(idx > 0 && mainSrc.slice(idx, idx + 220).includes('isMainWindowActiveForInput()') || (ch === 'shell:open-virtual-keyboard' && mainSrc.includes('function openSteamVirtualKeyboard') && mainSrc.slice(mainSrc.indexOf('function openSteamVirtualKeyboard'), mainSrc.indexOf('function openSteamVirtualKeyboard') + 220).includes('isMainWindowActiveForInput()')));
    }
    assert.ok(mainSrc.includes('targetWebviewRect'), 'shell:virtual-mouse must route events directly into active webview');
    assert.ok(mainSrc.includes('function isSteamKeyboardEnvironment()'));
    assert.ok(mainSrc.includes('function getEffectiveServiceMode()'));
    assert.ok(mainSrc.includes('function isMainWindowVisible()'));
    assert.ok(mainSrc.includes("if (IS_FOREGROUND_APP || isMainWindowVisible()) return 'desktop';"));
    assert.ok(mainSrc.includes('function syncServicesForEffectiveMode()'));
    assert.ok(mainSrc.includes('function getLocalApiLoopbackHost()'));
    assert.ok(mainSrc.includes("bind('toggleDnd', hk.toggleDnd, () => setDnd({ enabled: 'toggle' }))"));
    assert.ok(mainSrc.includes('active-service-fallback'));
    const regWvIdx = mainSrc.indexOf("ipcMain.handle('shell:register-webview'");
    const regWvBlock = mainSrc.slice(regWvIdx, regWvIdx + 550);
    assert.ok(regWvBlock.includes('registerWebContentsForService(svc, wc)'));
    assert.ok(!regWvBlock.includes("wc.once('destroyed'"), 'shell:register-webview must not attach duplicate destroyed listeners');
    assert.ok(mainSrc.includes('function isServiceEnabledForMode(svc, mode = getEffectiveServiceMode())'));
    const kbdEnvStart = mainSrc.indexOf('function isSteamKeyboardEnvironment()');
    const kbdEnvBlock = mainSrc.slice(kbdEnvStart, kbdEnvStart + 260);
    assert.ok(!kbdEnvBlock.includes('IS_LOW_POWER'), 'isSteamKeyboardEnvironment must not enable keyboard on SteamOS Desktop');
    assert.ok(!mainSrc.includes("service:user-focused-text-input"), 'automatic webview pointerup keyboard IPC must be removed');
    const rendSrc = fs.readFileSync(path.join(ROOT, 'commhub', 'renderer', 'renderer.js'), 'utf8');
    assert.ok(!rendSrc.includes("settingsModalEl.addEventListener('pointerup'"), 'settingsModalEl pointerup keyboard spam must be removed');
    assert.ok(rendSrc.includes('function withLocalApiToken('), 'renderer.js must append local API token for avatar/media URLs');

    // 2e. updater.js SUDO_ASKPASS
    const updater = require(path.join(ROOT, 'commhub', 'updater.js'));
    const pDir = path.join(tmpHome, 'homebrew', 'plugins');
    fs.mkdirSync(pDir, { recursive: true });
    fs.chmodSync(pDir, 0o555);
    const canTestRo = typeof process.getuid === 'function' ? process.getuid() !== 0 : true;
    if (canTestRo) {
      assert.strictEqual(updater.detectLocalDecky(tmpHome).deckyNeedsSudo, true);
      const fakeDk = '#!/usr/bin/env bash\nPLUGIN_VERSION="2.5.1"\n# __DECKY_COMMHUB_ARCHIVE_BELOW__\n' + 'A'.repeat(6000);
      const miss = await updater.applyUpdate({
        target: 'decky',
        homeDir: tmpHome,
        requireSudoCheck: true,
        canPasswordlessSudoImpl: async () => false,
        fetchImpl: async (u) => ({ ok: true, status: 200, text: async () => u.includes('api.github.com') ? '{"default_branch":"main"}' : fakeDk })
      });
      assert.strictEqual(miss.ok, false);
      assert.strictEqual(miss.needsSudoPassword, true);
    }

    // 2f. preload-service.js: ensure NO relative require(), Discord voice single-click, status filter & hydration shim
    const preSrc = fs.readFileSync(path.join(ROOT, 'commhub', 'preload-service.js'), 'utf8');
    assert.ok(!/require\(['"]\.\//.test(preSrc), 'preload-service.js must not use relative require()');
    assert.ok(preSrc.includes('function findDiscordVoiceButton(kind)'));
    assert.ok(preSrc.includes('function readDiscordToggleState(btn, kind)'));
    assert.ok(preSrc.includes("cmd.action === 'is-text-input-focused'"));
    assert.ok(!preSrc.includes("service:user-focused-text-input"), 'preload-service.js must not auto-send keyboard trigger on pointerup');
    const rdaStart = preSrc.indexOf('async function runDiscordAction(');
    const rdaEnd = preSrc.indexOf('async function openFirstUnreadChat()', rdaStart);
    const rdaBody = preSrc.slice(rdaStart, rdaEnd);
    assert.ok(!rdaBody.includes('btn.click()'), 'runDiscordAction must not double-click via btn.click() before dispatchMainWorldClick');

    // Test readDiscordToggleState logic
    const rtsStart = preSrc.indexOf('function readDiscordToggleState(');
    const rtsEnd = preSrc.indexOf('function getDiscordButtonSig(', rtsStart);
    const readToggle = vm.runInNewContext(preSrc.slice(rtsStart, rtsEnd) + '\nreadDiscordToggleState;');
    const mkBtn = (attrs, cls = '', hasSlash = false) => ({
      className: cls,
      getAttribute: (k) => (Object.prototype.hasOwnProperty.call(attrs, k) ? attrs[k] : null),
      querySelector: () => (hasSlash ? {} : null)
    });
    assert.strictEqual(readToggle(mkBtn({ 'aria-checked': 'true', 'aria-label': 'Wycisz' }), 'mute'), true);
    assert.strictEqual(readToggle(mkBtn({ 'aria-checked': 'false', 'aria-label': 'Wycisz' }), 'mute'), false);
    assert.strictEqual(readToggle(mkBtn({ 'aria-label': 'Odcisz' }), 'mute'), true);
    assert.strictEqual(readToggle(mkBtn({ 'aria-label': 'Wycisz' }), 'mute'), false);
    assert.strictEqual(readToggle(mkBtn({ 'aria-label': 'Włącz dźwięk' }), 'deafen'), true);
    assert.strictEqual(readToggle(mkBtn({ 'aria-label': 'Wyłącz dźwięk' }), 'deafen'), false);
    assert.strictEqual(readToggle(mkBtn({ 'aria-label': 'Mikrofon' }, '', true), 'mute'), true);

    // Test isEditableTextElement
    const edStart = preSrc.indexOf('const NON_TEXT_INPUT_TYPES =');
    const edEnd = preSrc.indexOf("window.addEventListener('DOMContentLoaded'", edStart);
    const isEditable = vm.runInNewContext(preSrc.slice(edStart, edEnd) + '\nisEditableTextElement;', {
      document: { body: {}, documentElement: {} }
    });
    assert.strictEqual(isEditable({ tagName: 'INPUT', getAttribute: () => 'text', type: 'text' }), true);
    assert.strictEqual(isEditable({ tagName: 'INPUT', getAttribute: () => 'checkbox', type: 'checkbox' }), false);
    assert.strictEqual(isEditable({ tagName: 'INPUT', getAttribute: () => 'time', type: 'time' }), false);
    assert.strictEqual(isEditable({ tagName: 'TEXTAREA', getAttribute: () => null }), true);
    assert.strictEqual(isEditable({ tagName: 'DIV', isContentEditable: true, getAttribute: () => null }), true);
    assert.strictEqual(isEditable({ tagName: 'DIV', getAttribute: (k) => (k === 'role' ? 'combobox' : null) }), false);
    assert.strictEqual(isEditable({ tagName: 'BUTTON', getAttribute: () => null }), false);

    // Test pickSpatialCandidate 2D navigation logic
    const spStart = preSrc.indexOf('function pickSpatialCandidate(');
    const spEnd = preSrc.indexOf('function scrollNearestScrollable(', spStart);
    const pickSpatial = vm.runInNewContext(preSrc.slice(spStart, spEnd) + '\npickSpatialCandidate;');
    const curRect = { left: 100, top: 100, right: 200, bottom: 140, width: 100, height: 40 };
    const elRight = { id: 'right' };
    const elDown = { id: 'down' };
    const elUp = { id: 'up' };
    const cands = [
      { el: elRight, rect: { left: 240, top: 102, right: 340, bottom: 142, width: 100, height: 40 } },
      { el: elDown, rect: { left: 102, top: 170, right: 202, bottom: 210, width: 100, height: 40 } },
      { el: elUp, rect: { left: 100, top: 30, right: 200, bottom: 70, width: 100, height: 40 } }
    ];
    assert.strictEqual(pickSpatial(curRect, cands, 'right'), elRight);
    assert.strictEqual(pickSpatial(curRect, cands, 'down'), elDown);
    assert.strictEqual(pickSpatial(curRect, cands, 'up'), elUp);
    assert.strictEqual(pickSpatial(curRect, cands, 'left'), null);
    const regStart = preSrc.indexOf('const IGNORED_UI_CHAT_NAME_RE =');
    const regEnd = preSrc.indexOf('function parseWhatsAppState()');
    const exp = vm.runInNewContext(preSrc.slice(regStart, regEnd) + '\n({ classifyStatusLine, MESSENGER_META_LINE_RE });');
    assert.strictEqual(exp.classifyStatusLine('Aktywny teraz'), 'online');
    assert.strictEqual(exp.classifyStatusLine('Aktywna 5 min temu'), 'idle');
    assert.strictEqual(exp.classifyStatusLine('Jan Kowalski'), '');

    const fnStart = preSrc.indexOf('function injectMainWorldNotificationBridge() {');
    const codeStart = preSrc.indexOf('const code = `', fnStart);
    const codeEnd = preSrc.indexOf('webFrame.executeJavaScript(code, true)', codeStart);
    const injectedJs = vm.runInNewContext(preSrc.slice(codeStart, codeEnd) + '\ncode;', {
      bridgeToken: 'tok_v',
      serviceInfo: { lowPower: true, voiceActive: false, type: 'messenger' },
      JSON
    });
    new vm.Script(injectedJs);

    // 2g. gamepad-nav.js focus guard & X button strict text-input check
    const gpSrc = fs.readFileSync(path.join(ROOT, 'commhub', 'renderer', 'gamepad-nav.js'), 'utf8');
    const xIdx = gpSrc.indexOf('// X: open Steam virtual keyboard');
    assert.ok(xIdx > 0, 'expected guarded X handler comment in gamepad-nav.js');
    const xBlock = gpSrc.slice(xIdx, xIdx + 650);
    assert.ok(!xBlock.includes('focusComposer'), 'X handler must not unconditionally call focusComposer');
    assert.ok(xBlock.includes('isShellTextInputFocused()'));
    assert.ok(xBlock.includes('isTextInputFocused'));
    const actIdx = gpSrc.indexOf('function activateFocused()');
    const actEnd = gpSrc.indexOf('function handleBackButton()', actIdx);
    assert.ok(!gpSrc.slice(actIdx, actEnd).includes('openVirtualKeyboard'), 'activateFocused must not auto-open virtual keyboard');

    let kbdCount = 0;
    let isTextQueryCount = 0;
    let simulatedTextFocused = false;
    const rafMap = new Map();
    let rafSeq = 1;
    const winListeners = {};
    const winGp = {
      innerWidth: 1280,
      innerHeight: 800,
      commhubShell: {
        openVirtualKeyboard: () => { kbdCount += 1; },
        isTextInputFocused: async () => { isTextQueryCount += 1; return simulatedTextFocused; },
        focusComposer: () => { throw new Error('focusComposer must not be called on bare X'); },
        virtualMouse: () => {},
        webviewNav: async () => ({ ok: true })
      },
      getComputedStyle: () => ({ display: 'block', visibility: 'visible' }),
      addEventListener: (ev, fn) => { winListeners[ev] = fn; }
    };
    let activeEl = null;
    const docGp = {
      hidden: true,
      activeElement: null,
      hasFocus: () => false,
      body: { classList: { add() {}, remove() {}, contains() { return false; } } },
      getElementById: () => null,
      querySelectorAll: () => [],
      addEventListener: () => {}
    };
    Object.defineProperty(docGp, 'activeElement', { get: () => activeEl });
    let curPressed = Array.from({ length: 16 }, () => ({ pressed: true }));
    const gpCtx = {
      window: winGp,
      document: docGp,
      navigator: { getGamepads: () => [{ buttons: curPressed, axes: [0, 0, 0, 0] }] },
      performance: { now: () => 0 },
      requestAnimationFrame: (f) => { const id = rafSeq++; rafMap.set(id, f); return id; },
      cancelAnimationFrame: (id) => rafMap.delete(id),
      setTimeout: (f) => f(),
      clearTimeout: () => {},
      Array, Boolean, Number, String, Math, Object, Map, Promise
    };
    vm.createContext(gpCtx);
    vm.runInContext(gpSrc, gpCtx);
    let simulatedVisible = false;
    let simulatedFocused = false;
    winGp.commhubGamepad.init({ isForegroundApp: false, isLowPower: true, getState: () => ({ windowVisible: simulatedVisible, windowFocused: simulatedFocused }) });
    assert.strictEqual(rafMap.size, 0);
    assert.strictEqual(kbdCount, 0);

    // Foreground X press with NO focused input -> queries webview, does NOT open keyboard
    curPressed = Array.from({ length: 16 }, () => ({ pressed: false }));
    docGp.hidden = false;
    docGp.hasFocus = () => true;
    simulatedVisible = true;
    simulatedFocused = true;
    winGp.commhubGamepad.onDomUpdated();
    assert.strictEqual(rafMap.size, 1);
    curPressed = Array.from({ length: 16 }, (_, idx) => ({ pressed: idx === 2 }));
    const firstTick = Array.from(rafMap.values())[0];
    rafMap.clear();
    firstTick();
    await new Promise((r) => setImmediate(r));
    assert.strictEqual(isTextQueryCount, 1);
    assert.strictEqual(kbdCount, 0);

    // Foreground X press WITH webview text input focused -> opens keyboard
    simulatedTextFocused = true;
    curPressed = Array.from({ length: 16 }, () => ({ pressed: false }));
    const t2 = Array.from(rafMap.values())[0];
    rafMap.clear();
    t2();
    curPressed = Array.from({ length: 16 }, (_, idx) => ({ pressed: idx === 2 }));
    const t3 = Array.from(rafMap.values())[0];
    rafMap.clear();
    t3();
    await new Promise((r) => setImmediate(r));
    assert.strictEqual(isTextQueryCount, 2);
    assert.strictEqual(kbdCount, 1);

    // Foreground X press WITH shell text input focused -> opens keyboard directly
    activeEl = { tagName: 'INPUT', type: 'text', disabled: false, readOnly: false };
    curPressed = Array.from({ length: 16 }, () => ({ pressed: false }));
    const t4 = Array.from(rafMap.values())[0];
    rafMap.clear();
    t4();
    curPressed = Array.from({ length: 16 }, (_, idx) => ({ pressed: idx === 2 }));
    const t5 = Array.from(rafMap.values())[0];
    rafMap.clear();
    t5();
    assert.strictEqual(kbdCount, 2);

    // Webview guest focus regression: document.hasFocus() becomes false & window 'blur' fires,
    // while BrowserWindow (windowVisible/windowFocused) is still true -> polling MUST stay alive!
    docGp.hasFocus = () => false;
    if (winListeners.blur) winListeners.blur();
    assert.strictEqual(rafMap.size, 1, 'controller must keep polling while webview guest has focus inside CommHub');

    // Real OS window blur (windowFocused = false) -> polling MUST stop immediately
    simulatedFocused = false;
    winGp.commhubGamepad.onDomUpdated();
    assert.strictEqual(rafMap.size, 0, 'controller must stop polling when CommHub OS window loses focus');

    // 2h. gamescope-capture.js unit tests
    const gsc = require(path.join(ROOT, 'commhub', 'gamescope-capture.js'));
    const blackBmp = Buffer.alloc(16 * 16 * 4, 0);
    for (let p = 3; p < blackBmp.length; p += 4) blackBmp[p] = 255;
    assert.strictEqual(gsc.isBitmapMostlyBlack(blackBmp, 16, 16), true);
    const brightBmp = Buffer.alloc(16 * 16 * 4, 180);
    assert.strictEqual(gsc.isBitmapMostlyBlack(brightBmp, 16, 16), false);
    assert.strictEqual(gsc.isBitmapMostlyBlack(Buffer.alloc(0), 0, 0), true);

    const f1 = Buffer.from([0xff, 0xd8, 0x01, 0x02, 0xff, 0xd9]);
    const f2 = Buffer.from([0xff, 0xd8, 0xaa, 0xbb, 0xcc, 0xff, 0xd9]);
    const partial = Buffer.from([0xff, 0xd8, 0x11, 0x22]);
    const garbage = Buffer.from([0x00, 0x13, 0x37]);
    const jRes1 = gsc.extractJpegFrames(Buffer.concat([garbage, f1, f2, partial]));
    assert.strictEqual(jRes1.frames.length, 2);
    assert.ok(jRes1.frames[0].equals(f1));
    assert.ok(jRes1.frames[1].equals(f2));
    assert.ok(jRes1.remainder.equals(partial));
    const jRes2 = gsc.extractJpegFrames(Buffer.concat([jRes1.remainder, Buffer.from([0xff, 0xd9])]));
    assert.strictEqual(jRes2.frames.length, 1);
    assert.strictEqual(jRes2.remainder.length, 0);

    const fakePwDump = JSON.stringify([
      { id: 40, type: 'PipeWire:Interface:Node', info: { props: { 'media.class': 'Video/Source', 'node.name': 'v4l2_input.pci', 'node.description': 'USB Webcam' } } },
      { id: 77, type: 'PipeWire:Interface:Node', info: { props: { 'media.class': 'Video/Source', 'node.name': 'gamescope', 'node.description': 'gamescope video stream' } } }
    ]);
    const gsNode = gsc.parseGamescopePipeWireNodeFromDump(fakePwDump);
    assert.ok(gsNode && gsNode.id === '77' && gsNode.isGamescope === true);
    const camOnlyDump = JSON.stringify([
      { id: 40, type: 'PipeWire:Interface:Node', info: { props: { 'media.class': 'Video/Source', 'node.name': 'v4l2_input.pci', 'node.description': 'USB Webcam' } } }
    ]);
    assert.strictEqual(gsc.parseGamescopePipeWireNodeFromDump(camOnlyDump, { allowAnyNonWebcam: true }), null);
    const gArgs = gsc.buildGstreamerPipelineArgs({ nodeId: '77', width: 1280, height: 720, fps: 20, quality: 72 });
    assert.ok(gArgs.includes('path=77') && gArgs.includes('jpegenc') && gArgs.includes('fdsink'));

    // 2i. audio-mixer.js unit tests
    const am = require(path.join(ROOT, 'commhub', 'audio-mixer.js'));
    assert.deepStrictEqual(am.computeMixVolumes(0), { mix: 0, gameVol: 100, discordVol: 100 });
    assert.deepStrictEqual(am.computeMixVolumes(50), { mix: 50, gameVol: 50, discordVol: 100 });
    assert.deepStrictEqual(am.computeMixVolumes(100), { mix: 100, gameVol: 0, discordVol: 100 });
    assert.deepStrictEqual(am.computeMixVolumes(-50), { mix: -50, gameVol: 100, discordVol: 50 });
    assert.deepStrictEqual(am.computeMixVolumes(-100), { mix: -100, gameVol: 100, discordVol: 0 });
    assert.strictEqual(am.clampAudioMix(999), 100);
    assert.strictEqual(am.clampAudioMix(-999), -100);

    const samplePactl = [
      'Sink Input #41',
      '\tMute: no',
      '\tVolume: front-left: 65536 / 100% / 0.00 dB, front-right: 65536 / 100% / 0.00 dB',
      '\tProperties:',
      '\t\tapplication.name = "CommHub"',
      '\t\tapplication.process.binary = "electron"',
      '\t\tapplication.process.id = "1234"',
      '\t\tnode.name = "Chromium"',
      'Sink Input #42',
      '\tMute: no',
      '\tVolume: front-left: 32768 / 50% / -18.06 dB',
      '\tProperties:',
      '\t\tapplication.name = "Elden Ring"',
      '\t\tapplication.process.binary = "wine64-preloader"',
      '\t\tapplication.process.id = "5678"',
      'Sink Input #43',
      '\tMute: no',
      '\tVolume: front-left: 65536 / 100% / 0.00 dB',
      '\tProperties:',
      '\t\tapplication.name = "Steam Web Helper"',
      '\t\tapplication.process.binary = "steamwebhelper"',
      '\t\tapplication.process.id = "900"',
      'Sink Input #44',
      '\tMute: no',
      '\tProperties:',
      '\t\tapplication.name = "Notify"',
      '\t\tmedia.role = "event"',
      '\t\tapplication.process.id = "901"'
    ].join('\n');
    const parsedInputs = am.parsePactlSinkInputs(samplePactl);
    assert.strictEqual(parsedInputs.length, 4);
    assert.strictEqual(am.classifySinkInput(parsedInputs[0], { readCmdline: () => '/home/deck/CommHub/node_modules/electron/dist/electron' }), 'discord');
    assert.strictEqual(am.classifySinkInput(parsedInputs[1]), 'game');
    assert.strictEqual(am.classifySinkInput(parsedInputs[2]), 'ignore');
    assert.strictEqual(am.classifySinkInput(parsedInputs[3]), 'ignore');
    assert.strictEqual(am.classifySinkInput({ binary: 'electron', pid: 2222 }, { readCmdline: () => '/usr/bin/code' }), 'game');
    assert.strictEqual(am.classifySinkInput({ binary: 'Discord', appName: 'WEBRTC VoiceEngine', pid: 3333 }), 'discord');

    assert.ok(mainSrc.includes('startGamescopeShare'));
    assert.ok(mainSrc.includes("ipcMain.on('service:gamescope-share-ended'"));
    assert.ok(preSrc.includes("kind: 'gamescope-arm'"));
    assert.ok(preSrc.includes("createImageBitmap"));
    assert.ok(cfg.normalizeConfig({ audioMix: 140 }).audioMix === 100);
    assert.ok(cfg.normalizeConfig({ audioMix: -140 }).audioMix === -100);

    // 2j. spellcheck.js unit tests (hunspell parser + built-in Polish fallback + config + main invariants)
    const scMod = require(path.join(ROOT, 'commhub', 'spellcheck.js'));
    const hOut = '@(#) International Ispell\n*\n& sprubuj 1 1: spróbuj\n& klawiatóra 2 9: klawiatura, klawiaturą\n# xyzabc 20\n';
    const hParsed = scMod.parseHunspellPipeOutput(hOut, 'sprubuj klawiatóra xyzabc');
    assert.strictEqual(hParsed.length, 3);
    assert.strictEqual(hParsed[0].word, 'sprubuj');
    assert.strictEqual(hParsed[0].offset, 0);
    assert.deepStrictEqual(hParsed[0].suggestions, ['spróbuj']);
    assert.strictEqual(hParsed[1].word, 'klawiatóra');
    assert.strictEqual(hParsed[1].offset, 8);
    assert.strictEqual(hParsed[2].word, 'xyzabc');
    assert.strictEqual(hParsed[2].offset, 19);

    const bi = scMod.checkPolishText('Sprubuj https://sprubuj.pl GG ktury', { forceBuiltin: true });
    assert.strictEqual(bi.ok, true);
    assert.strictEqual(bi.engine, 'builtin');
    assert.deepStrictEqual(bi.issues.map((i) => i.word), ['Sprubuj', 'ktury']);
    assert.strictEqual(bi.issues[0].suggestions[0], 'Spróbuj');
    assert.strictEqual(scMod.applyAllSpellcheckFixes('Sprubuj https://sprubuj.pl GG ktury', bi.issues), 'Spróbuj https://sprubuj.pl GG który');

    const biCustom = scMod.checkPolishText('sprubuj ktury', { forceBuiltin: true, customWords: ['sprubuj'] });
    assert.deepStrictEqual(biCustom.issues.map((i) => i.word), ['ktury']);

    const scSan = cfg.sanitizeSpellcheck({ enabled: true, languages: ['pl-PL', 'en-GB', 'xx'], customWords: ['SteamDeck', 'steamdeck', '  '] });
    assert.deepStrictEqual(scSan.languages, ['pl', 'en-US']);
    assert.deepStrictEqual(scSan.customWords, ['SteamDeck']);

    assert.ok(mainSrc.includes('setSpellCheckerLanguages'));
    assert.ok(mainSrc.includes('attachSpellcheckContextMenu'));
    assert.ok(mainSrc.includes('replaceMisspelling'));
    assert.ok(mainSrc.includes('ensurePolishDictionaryAsync'));

    // 2k. v2.6.0: Spotify mode switch (web default vs remote MPRIS2 + Flatpak), sidebar DND moved to Settings, DC call fix
    assert.strictEqual(cfg.sanitizeSpotifyMode('remote'), 'remote');
    assert.strictEqual(cfg.sanitizeSpotifyMode('WEB'), 'web');
    assert.strictEqual(cfg.sanitizeSpotifyMode('invalid'), 'web');
    assert.strictEqual(cfg.getDefaultConfig().spotifyMode, 'web');
    assert.strictEqual(cfg.normalizeConfig({ spotifyMode: 'remote' }).spotifyMode, 'remote');
    const spDef = cfg.getDefaultConfig().services.find((s) => s.id === 'spotify');
    assert.ok(spDef, 'spotify must be a built-in default service');
    assert.strictEqual(spDef.type, 'spotify');
    assert.strictEqual(spDef.enabled, true);
    assert.strictEqual(spDef.enabledGaming, false, 'spotify must default to OFF in Gaming/Decky mode');
    const spMig = cfg.normalizeConfig({ version: '2.2.0', services: [] }).services.find((s) => s.id === 'spotify');
    assert.strictEqual(spMig.enabledGaming, false);

    const htmlSrc = fs.readFileSync(path.join(ROOT, 'commhub', 'renderer', 'index.html'), 'utf8');
    assert.ok(!htmlSrc.includes('id="btn-dnd"'), 'DND button must be removed from sidebar to free space on Steam Deck');
    assert.ok(htmlSrc.includes('id="opt-dnd"'), 'DND checkbox must remain in Settings');
    assert.ok(htmlSrc.includes('id="opt-spotify-mode"'), 'Settings must include spotifyMode switch');
    assert.ok(htmlSrc.includes('id="sp-btn-open-flatpak"'), 'Remote Spotify stage must include Flatpak launch button');
    assert.ok(htmlSrc.includes('id="btn-soloist-download"'), 'Soloist wizard download button must exist');
    assert.ok(htmlSrc.includes('id="btn-soloist-import"'), 'Soloist wizard import button must exist');
    assert.ok(htmlSrc.includes('id="btn-soloist-open-dev"'), 'Soloist wizard developer dashboard button must exist');
    assert.ok(htmlSrc.includes('id="opt-soloist-api-key"'), 'Soloist wizard API key input must exist');
    assert.ok(htmlSrc.includes('id="btn-soloist-save-key"'), 'Soloist wizard save key button must exist');
    assert.ok(htmlSrc.includes('id="sp-btn-log"'), 'Remote Spotify stage must include gamepad log toggle button');
    assert.ok(htmlSrc.includes('id="sp-gamepad-log-box"'), 'Remote Spotify stage must include gamepad log viewer');
    assert.ok(!htmlSrc.includes('id="sp-auth-panel"'), 'OAuth/API panel must be removed');
    assert.ok(rendSrc.includes("if (id === 'spotify')"), 'renderer.js must include official Spotify SVG icon');
    assert.ok(rendSrc.includes('if (btnDndEl && dndIconEl)'), 'renderer.js must guard btnDndEl when missing from sidebar');
    const cssSrc = fs.readFileSync(path.join(ROOT, 'commhub', 'renderer', 'styles.css'), 'utf8');
    assert.ok(cssSrc.includes('overflow-y: auto') && cssSrc.includes('max-height: 820px'), 'sidebar must scroll & compact for Steam Deck');

    assert.ok(mainSrc.includes('createSpotifyController'));
    assert.ok(mainSrc.includes('spotifyMode: sanitizeSpotifyMode'));
    assert.ok(!mainSrc.includes('spotifyOAuthCallback'), 'OAuth callback handler must be removed from main.js');
    assert.ok(mainSrc.includes('!payload.headless'));
    assert.ok(mainSrc.includes('getMergedChats().slice(0, 80)'));
    assert.ok(htmlSrc.includes('id="spotify-stage"'));
    assert.ok(htmlSrc.includes('https://i.scdn.co'));
    assert.ok(rendSrc.includes("state.spotifyMode === 'remote'"));
    assert.ok(rendSrc.includes("!(s.id === 'spotify' && spotifyMode === 'remote')"));
    assert.ok(gpSrc.includes("getElementById('spotify-stage')"));

    const cdcStart = preSrc.indexOf('async function callDiscordContact(');
    const cdcEnd = preSrc.indexOf('function parseSpotifyAriaAndTitle(', cdcStart);
    assert.ok(cdcStart > 0 && cdcEnd > cdcStart);
    assert.ok(!preSrc.slice(cdcStart, cdcEnd).includes('callBtn.click()'), 'callDiscordContact must not double-click callBtn');
    assert.ok(!preSrc.includes('commhubAlwaysVisible'), 'dead Spotify webview visibility spoof should be removed');

    // 2l. spotify-controller.js unit tests (MPRIS2 GVariant parser, spotifyd priority, Flatpak detector)
    const spCtrl = require(path.join(ROOT, 'commhub', 'spotify-controller.js'));
    assert.strictEqual(spCtrl.formatDurationMs(0), '0:00');
    assert.strictEqual(spCtrl.formatDurationMs(215000), '3:35');
    assert.strictEqual(
      spCtrl.parseMprisListNames("(['org.freedesktop.DBus', 'org.mpris.MediaPlayer2.vlc', 'org.mpris.MediaPlayer2.spotify'],)"),
      'org.mpris.MediaPlayer2.spotify'
    );
    assert.strictEqual(
      spCtrl.parseMprisListNames("(['org.mpris.MediaPlayer2.spotify', 'org.mpris.MediaPlayer2.spotifyd'],)"),
      'org.mpris.MediaPlayer2.spotify',
      'official Spotify Flatpak (PC icon) must take priority over spotifyd'
    );
    assert.strictEqual(
      spCtrl.parseSpotifydDeviceName('[global]\ndevice_name = "Steam Deck"\nbackend = "pulseaudio"\n'),
      'Steam Deck'
    );
    assert.strictEqual(
      spCtrl.parseSpotifydDeviceName("[global]\ndevice_name = 'CommHub (fedora)'\n"),
      'CommHub (fedora)'
    );
    assert.strictEqual(spCtrl.parseSpotifydDeviceName('[global]\nbackend = "pulseaudio"\n'), '');
    assert.strictEqual(
      spCtrl.detectFlatpakSpotifyApp({ hasBin: (b) => b === 'flatpak', runFlatpakInfo: () => true }).cmd,
      'flatpak'
    );
    const fpAppArgs = spCtrl.detectFlatpakSpotifyApp({ hasBin: (b) => b === 'flatpak', runFlatpakInfo: () => true }).args;
    assert.ok(fpAppArgs.includes('--filesystem=/run/udev:ro') && fpAppArgs.includes('--device=all'));
    assert.ok(fpAppArgs.includes('--remote-debugging-port=19222') && fpAppArgs.includes('--remote-allow-origins=http://127.0.0.1:19222'));
    assert.ok(fpAppArgs.some((a) => a.startsWith('--user-data-dir=') && a.includes('.var/app/com.spotify.Client/cache/spotify-cef-cdp')), 'Flatpak must pass non-default --user-data-dir for Chromium 146 CDP');
    assert.strictEqual(spCtrl.detectFlatpakDeviceFlag({ versionText: 'Flatpak 1.14.4' }), '--device=all');
    assert.strictEqual(spCtrl.detectFlatpakDeviceFlag({ versionText: 'Flatpak 1.15.6' }), '--device=input');
    assert.deepStrictEqual(
      spCtrl.parseAllMprisSpotifyNames("(['org.mpris.MediaPlayer2.vlc', 'org.mpris.MediaPlayer2.spotifyd', 'org.mpris.MediaPlayer2.spotify'],)"),
      ['org.mpris.MediaPlayer2.spotify', 'org.mpris.MediaPlayer2.spotifyd']
    );
    const fpLaunchArgs = spCtrl.detectLocalSpotifyLauncher({ hasBin: (b) => b === 'flatpak', runFlatpakInfo: () => true }).args;
    assert.ok(fpLaunchArgs.includes('--minimized') && fpLaunchArgs.some((a) => a.startsWith('--user-data-dir=')));
    assert.strictEqual(
      spCtrl.pickBestMprisCandidate([
        { bus: 'org.mpris.MediaPlayer2.spotifyd', mpris: { playing: false, track: '' } },
        { bus: 'org.mpris.MediaPlayer2.spotify', mpris: { playing: true, track: 'Podcast X' } }
      ]).bus,
      'org.mpris.MediaPlayer2.spotify'
    );
    assert.strictEqual(
      spCtrl.pickBestMprisCandidate([
        { bus: 'org.mpris.MediaPlayer2.spotify', mpris: { playing: false, track: 'Paused' } },
        { bus: 'org.mpris.MediaPlayer2.spotifyd', mpris: { playing: true, track: 'Song Y' } }
      ]).bus,
      'org.mpris.MediaPlayer2.spotifyd'
    );
    const natApp = spCtrl.detectFlatpakSpotifyApp({ hasBin: (b) => b === 'spotify', runFlatpakInfo: () => { throw new Error('missing'); } });
    assert.strictEqual(natApp.kind, 'native');
    assert.strictEqual(natApp.cmd, 'spotify');
    assert.ok(natApp.args.some((a) => a.startsWith('--user-data-dir=')));
    assert.strictEqual(
      spCtrl.detectFlatpakSpotifyApp({ hasBin: () => false }),
      null
    );

    // 2m. spotify-gamepad-bridge.js unit tests (CDP target picker, RFC 6455 frames, injected script syntax)
    const sgb = require(path.join(ROOT, 'commhub', 'spotify-gamepad-bridge.js'));
    const cdpSample = JSON.stringify([
      { type: 'background_page', url: 'https://example.com', webSocketDebuggerUrl: 'ws://127.0.0.1:19222/bg' },
      { type: 'page', title: 'DevTools', url: 'devtools://devtools/bundled/inspector.html', webSocketDebuggerUrl: 'ws://127.0.0.1:19222/dt' },
      { type: 'page', title: 'Spotify', url: 'https://xpui.app.spotify.com/index.html', webSocketDebuggerUrl: 'ws://127.0.0.1:19222/sp' }
    ]);
    assert.strictEqual(sgb.parseCdpTargets(cdpSample).webSocketDebuggerUrl, 'ws://127.0.0.1:19222/sp');
    assert.strictEqual(typeof sgb.readBridgeLogTail, 'function');
    assert.strictEqual(typeof sgb.startSpotifyGamepadDaemon, 'function');
    assert.strictEqual(typeof sgb.attachSpotifyCdpSession, 'function');
    assert.strictEqual(sgb.parseCdpTargets('bad-json'), null);

    // 2m2. buildCdpInputCommands & isSteamKeyboardEnv & upgraded injected script
    const mvCmd = sgb.buildCdpInputCommands({ action: 'move', x: -12.4, y: 140.7 });
    assert.strictEqual(mvCmd.length, 1);
    assert.deepStrictEqual(mvCmd[0], {
      method: 'Input.dispatchMouseEvent',
      params: { type: 'mouseMoved', x: 0, y: 141, pointerType: 'mouse' }
    });
    const clk1 = sgb.buildCdpInputCommands({ action: 'click', x: 50, y: 60 });
    assert.strictEqual(clk1.length, 3);
    assert.strictEqual(clk1[1].params.button, 'left');
    assert.strictEqual(clk1[1].params.clickCount, 1);
    const clk2 = sgb.buildCdpInputCommands({ action: 'click', x: 50, y: 60, clickCount: 2 });
    assert.strictEqual(clk2[1].params.clickCount, 2);
    assert.strictEqual(clk2[2].params.clickCount, 2);
    const rclk = sgb.buildCdpInputCommands({ action: 'right-click', x: 10, y: 20 });
    assert.strictEqual(rclk.length, 3);
    assert.strictEqual(rclk[1].params.button, 'right');
    const whl = sgb.buildCdpInputCommands({ action: 'wheel', x: 30, y: 40, deltaX: 0, deltaY: -120 });
    assert.strictEqual(whl.length, 1);
    assert.deepStrictEqual(whl[0].params, { type: 'mouseWheel', x: 30, y: 40, deltaX: 0, deltaY: -120 });
    const kEsc = sgb.buildCdpInputCommands({ action: 'key', key: 'Escape' });
    assert.strictEqual(kEsc.length, 2);
    assert.strictEqual(kEsc[0].method, 'Input.dispatchKeyEvent');
    assert.strictEqual(sgb.buildCdpInputCommands({ action: 'key', key: 'Unknown' }).length, 0);

    assert.strictEqual(sgb.isSteamKeyboardEnv({}), false);
    assert.strictEqual(sgb.isSteamKeyboardEnv({ SteamGamepadUI: '1' }), true);
    assert.strictEqual(sgb.isSteamKeyboardEnv({ GAMESCOPE_WAYLAND_DISPLAY: 'gamescope-0' }), true);

    const spScript = sgb.buildSpotifyGamepadScript();
    new Function(spScript);
    for (const marker of ['commhub-sp-cursor', '__commhubCdpInput', 'lastSyntheticMoveTs', 'REPEAT_INITIAL_MS', '[role="menu"]', 'open-keyboard', 'right-click']) {
      assert.ok(spScript.includes(marker), `Spotify script missing marker: ${marker}`);
    }
    const shortFrame = sgb.encodeWsTextFrame('{"id":1,"ok":true}', { maskKey: Buffer.from([1, 2, 3, 4]) });
    assert.strictEqual((shortFrame[1] & 0x80) !== 0, true, 'client WS frame must be masked');
    const decShort = sgb.decodeWsFrames(shortFrame);
    assert.strictEqual(decShort.frames.length, 1);
    assert.strictEqual(decShort.frames[0].payload.toString('utf8'), '{"id":1,"ok":true}');
    const longText = 'A'.repeat(300);
    const longFrame = sgb.encodeWsTextFrame(longText, { maskKey: Buffer.from([5, 6, 7, 8]) });
    const decLong = sgb.decodeWsFrames(longFrame);
    assert.strictEqual(decLong.frames.length, 1);
    assert.strictEqual(decLong.frames[0].payload.toString('utf8'), longText);
    const injectedSpScript = sgb.buildSpotifyGamepadScript();
    new vm.Script(injectedSpScript);
    assert.ok(injectedSpScript.includes('__commhubSpotifyGamepadInstalled'));
    assert.ok(!injectedSpScript.includes('<style'), 'injected Spotify script must use inline styles for CSP safety');

    // 2n. spotify-soloist.js unit tests (download URL, device sanitizer, systemd unit security, JSON parser)
    const sol = require(path.join(ROOT, 'commhub', 'spotify-soloist.js'));
    assert.strictEqual(sol.getSoloistDownloadUrl('x64'), 'https://soloist-builds.spotifycdn.com/soloist_release_x86_64.tar.gz');
    assert.strictEqual(sol.getSoloistDownloadUrl('arm64'), 'https://soloist-builds.spotifycdn.com/soloist_release_aarch64.tar.gz');
    assert.strictEqual(sol.getSoloistDownloadUrl('mips'), '');
    assert.strictEqual(sol.sanitizeSoloistDeviceName('  Steam\n"Deck"  '), 'Steam Deck');
    const unitDeck = sol.buildSoloistSystemdUnit({
      binPath: '/home/deck/CommHub/runtime/soloist/soloist',
      deviceName: 'Steam Deck',
      dataDir: '/home/deck/.local/share/commhub-soloist',
      cacheDir: '/home/deck/.cache/commhub-soloist',
      isSteamOS: true
    });
    assert.ok(unitDeck.includes('--ws 127.0.0.1:0'));
    assert.ok(unitDeck.includes('--integrator-name CommHub'));
    assert.ok(unitDeck.includes('--cache-size 512'));
    assert.ok(unitDeck.includes('--initial-volume 85'));
    assert.ok(unitDeck.includes('WantedBy=default.target'));
    assert.ok(!unitDeck.includes(' -k ') && !unitDeck.includes('--api-key'), 'API key must never be passed on ExecStart cmdline');
    const unitPc = sol.buildSoloistSystemdUnit({
      binPath: '/home/u/CommHub/runtime/soloist/soloist',
      deviceName: 'CommHub (fedora)',
      dataDir: '/home/u/.local/share/commhub-soloist',
      cacheDir: '/home/u/.cache/commhub-soloist',
      isSteamOS: false
    });
    assert.ok(unitPc.includes('WantedBy=graphical-session.target'));
    const solV2 = sol.parseSoloistNowJson(JSON.stringify({
      type: 'playback_state',
      status: 'playing',
      is_active: true,
      volume: { volume: 65 },
      position: { position_ms: 42000 },
      audio_quality: { tier: 'lossless' },
      item: {
        decorations: {
          identity: { name: 'Utwór Soloist' },
          creators: [{ name: 'Artysta 1' }, { name: 'Artysta 2' }],
          playback: { duration_ms: 210000 }
        }
      }
    }));
    assert.strictEqual(solV2.playing, true);
    assert.strictEqual(solV2.track, 'Utwór Soloist');
    assert.strictEqual(solV2.artist, 'Artysta 1, Artysta 2');
    assert.strictEqual(solV2.progress, '0:42');
    assert.strictEqual(solV2.duration, '3:30');
    assert.strictEqual(solV2.volume, 65);
    assert.strictEqual(solV2.audioQuality, 'lossless');
    const solFlat = sol.parseSoloistNowJson(JSON.stringify({
      title: 'Podcast Flat',
      artist: 'Prowadzący',
      status: 'paused',
      position_ms: 10000,
      duration_ms: 60000,
      volume: 80
    }));
    assert.strictEqual(solFlat.playing, false);
    assert.strictEqual(solFlat.track, 'Podcast Flat');
    assert.strictEqual(solFlat.volume, 80);
    const solSrc = fs.readFileSync(path.join(ROOT, 'commhub', 'spotify-soloist.js'), 'utf8');
    assert.ok(solSrc.includes("setup-api-key") && solSrc.includes("input:"), 'Soloist API key must be passed strictly via stdin');
    assert.ok(solSrc.includes("['setup-api-key', '--data-dir', SOLOIST_DATA_DIR]"), 'setup-api-key must be argv[1] before --data-dir');
    assert.ok(solSrc.includes("['ctl', 'now', '--json', '--data-dir', SOLOIST_DATA_DIR]"), 'ctl must be argv[1] before --data-dir');
    assert.ok(solSrc.includes("['ctl', ...args, '--data-dir', SOLOIST_DATA_DIR]"), 'ctl must be argv[1] before --data-dir');
    assert.ok(!solSrc.includes("'-k'") && !solSrc.includes("'--api-key'"), 'Soloist API key must never be passed as CLI flag');
    const gOut = "({'PlaybackStatus': <'Playing'>, 'Volume': <0.75>, 'Shuffle': <true>, 'LoopStatus': <'Playlist'>, 'Position': <int64 62000000>, 'Metadata': <{'mpris:length': <uint64 195000000>, 'xesam:title': <'Kawałek Życia'>, 'xesam:artist': <['Artysta A', 'Artysta B']>, 'xesam:album': <'Album PL'>, 'mpris:artUrl': <'https://i.scdn.co/image/abc'>}>},)";
    const mp = spCtrl.parseMprisPlayerProps(gOut);
    assert.strictEqual(mp.playing, true);
    assert.strictEqual(mp.track, 'Kawałek Życia');
    assert.strictEqual(mp.artist, 'Artysta A, Artysta B');
    assert.strictEqual(mp.album, 'Album PL');
    assert.strictEqual(mp.progress, '1:02');
    assert.strictEqual(mp.duration, '3:15');
    assert.strictEqual(mp.volume, 75);
    assert.strictEqual(mp.shuffle, true);
    assert.strictEqual(mp.repeat, 'context');
    assert.strictEqual(spCtrl.buildPkcePair, undefined, 'OAuth/PKCE helper must be removed');
    assert.strictEqual(spCtrl.normalizeApiPlayback, undefined, 'Web API helper must be removed');

    const exStart = preSrc.indexOf('function extractMessengerRowSender(');
    const exEnd = preSrc.indexOf('function scrapeMessengerMessages(', exStart);
    const extractSender = vm.runInNewContext(preSrc.slice(exStart, exEnd) + '\nextractMessengerRowSender;');
    assert.strictEqual(
      extractSender({ getAttribute: (k) => (k === 'aria-label' ? 'Jan Kowalski wysłał wiadomość' : '') }, null, 'Grupa Ekipa', 'Hej'),
      'Jan Kowalski'
    );
    assert.strictEqual(
      extractSender({
        getAttribute: () => '',
        querySelectorAll: (sel) => sel.includes('img[alt]') ? [{ getAttribute: () => 'Anna Nowak' }] : []
      }, null, 'Grupa Ekipa', 'Hej'),
      'Anna Nowak'
    );
    assert.strictEqual(
      extractSender({
        getAttribute: () => '',
        querySelectorAll: (sel) => sel.includes('img[alt]') ? [{ getAttribute: () => 'Wyświetlono przez Piotr' }] : []
      }, null, 'Grupa Ekipa', 'Hej'),
      ''
    );

    // 2z. isTimestampOrDateOnly, stripTrailingEmbeddedTime, postProcessScrapedMessages VM tests
    const tsStart = preSrc.indexOf('function isTimestampOrDateOnly(');
    const tsEnd = preSrc.indexOf('function scrapeWhatsAppMessages(', tsStart);
    const msgHelpers = vm.runInNewContext(
      preSrc.slice(tsStart, tsEnd) +
      '\n({ isTimestampOrDateOnly, stripTrailingEmbeddedTime, postProcessScrapedMessages });'
    );
    const { isTimestampOrDateOnly, stripTrailingEmbeddedTime, postProcessScrapedMessages } = msgHelpers;

    // Timestamp/date/status classification (PL + EN)
    assert.strictEqual(isTimestampOrDateOnly('20:15').kind, 'time');
    assert.strictEqual(isTimestampOrDateOnly('8:15 PM').kind, 'time');
    assert.strictEqual(isTimestampOrDateOnly('Dzisiaj').kind, 'date');
    assert.strictEqual(isTimestampOrDateOnly('Wczoraj, 18:40').kind, 'date');
    assert.strictEqual(isTimestampOrDateOnly('Wczoraj, 18:40').time, '18:40');
    assert.strictEqual(isTimestampOrDateOnly('Wczoraj, 18:40').datePart, 'Wczoraj');
    assert.strictEqual(isTimestampOrDateOnly('26 gru, 19:12').kind, 'date');
    assert.strictEqual(isTimestampOrDateOnly('26 gru, 19:12').datePart, '26 gru');
    assert.strictEqual(isTimestampOrDateOnly('sob., 20:15').kind, 'date');
    assert.strictEqual(isTimestampOrDateOnly('26.12.2026').kind, 'date');
    assert.strictEqual(isTimestampOrDateOnly('Wysłałeś zdjęcie').kind, 'status');
    assert.strictEqual(isTimestampOrDateOnly('Wysłałeś zdjęcie').isSelfHint, true);
    assert.strictEqual(isTimestampOrDateOnly('Hej, co tam?').kind, 'none');

    // Trailing embedded time stripping
    assert.deepStrictEqual(
      { ...stripTrailingEmbeddedTime('Hej\n21:05', '') },
      { text: 'Hej', time: '21:05' }
    );
    assert.deepStrictEqual(
      { ...stripTrailingEmbeddedTime('Super!\nWysłano\n20:30', '') },
      { text: 'Super!', time: '20:30' }
    );

    // Messenger: outgoing image split into 2 rows (image + "26 gru, 20:15")
    const msSplit = postProcessScrapedMessages([
      { id: 'ms1', sender: 'Ty', text: '', time: '', outgoing: true, images: [{ dataUrl: 'data:image/jpeg;base64,AA==' }] },
      { id: 'ms2', sender: 'Grupa', text: '26 gru, 20:15', time: '', outgoing: false, images: [] }
    ], { service: 'messenger', activeChat: 'Grupa', isGroup: true });
    assert.strictEqual(msSplit.messages.length, 1);
    assert.strictEqual(msSplit.messages[0].outgoing, true);
    assert.strictEqual(msSplit.messages[0].sender, 'Ty');
    assert.strictEqual(msSplit.messages[0].time, '20:15');
    assert.strictEqual(msSplit.messages[0].dateLabel, '26 gru');
    assert.strictEqual(msSplit.messages[0].text, '');

    // Messenger: divider "sob., 19:40" before incoming image
    const msDivBefore = postProcessScrapedMessages([
      { id: 'd1', sender: '', text: 'sob., 19:40', time: '19:40', outgoing: false, isDateDivider: true, images: [] },
      { id: 'i1', sender: 'Anna Nowak', text: 'Wysłałaś', time: '', outgoing: false, images: [{ dataUrl: 'data:image/jpeg;base64,BB==' }] }
    ], { service: 'messenger', activeChat: 'Ekipa', isGroup: true });
    assert.strictEqual(msDivBefore.messages.length, 1);
    assert.strictEqual(msDivBefore.messages[0].dateLabel, 'sob.');
    assert.strictEqual(msDivBefore.messages[0].time, '19:40');

    // WhatsApp: "DZISIAJ" + outgoing image + "20:15"
    const waSplit = postProcessScrapedMessages([
      { id: 'wd1', sender: '', text: 'DZISIAJ', time: '', outgoing: false, isDateDivider: true, images: [] },
      { id: 'wi1', sender: 'Ty', text: '[Zdjęcie]', time: '', outgoing: true, images: [{ dataUrl: 'data:image/jpeg;base64,CC==' }] },
      { id: 'wt1', sender: 'Ty', text: '20:15', time: '20:15', outgoing: true, images: [] }
    ], { service: 'whatsapp', activeChat: 'Paczka', isGroup: true });
    assert.strictEqual(waSplit.messages.length, 1);
    assert.strictEqual(waSplit.messages[0].dateLabel, 'DZISIAJ');
    assert.strictEqual(waSplit.messages[0].time, '20:15');
    assert.strictEqual(waSplit.messages[0].outgoing, true);
    assert.strictEqual(waSplit.messages[0].sender, 'Ty');

    // Group: sender propagation across consecutive incoming msgs incl. image, reset on outgoing, never clobbered by date
    const grpProp = postProcessScrapedMessages([
      { id: 'g1', sender: 'Anna Kowalska', text: 'Hej wszystkim', time: '19:00', outgoing: false, images: [] },
      { id: 'g2', sender: '26 gru', text: '', time: '19:01', outgoing: false, images: [{ dataUrl: 'data:image/jpeg;base64,DD==' }] },
      { id: 'g3', sender: 'Ty', text: 'Super fota!', time: '19:02', outgoing: true, images: [] },
      { id: 'g4', sender: 'Piotr Nowak', text: 'Zgadzam się', time: '19:03', outgoing: false, images: [] }
    ], { service: 'whatsapp', activeChat: 'Grupa Wyjazd', isGroup: true });
    assert.strictEqual(grpProp.isGroup, true);
    assert.strictEqual(grpProp.messages.length, 4);
    assert.strictEqual(grpProp.messages[0].sender, 'Anna Kowalska');
    assert.strictEqual(grpProp.messages[1].sender, 'Anna Kowalska');
    assert.strictEqual(grpProp.messages[2].sender, 'Ty');
    assert.strictEqual(grpProp.messages[2].outgoing, true);
    assert.strictEqual(grpProp.messages[3].sender, 'Piotr Nowak');

    // Duplicate [Zdjęcie] placeholder + actual image merges into 1 message
    const dupMerge = postProcessScrapedMessages([
      { id: 'dm1', sender: 'Ty', text: '[Zdjęcie]', time: '18:00', outgoing: true, images: [] },
      { id: 'dm2', sender: 'Ty', text: '', time: '', outgoing: true, images: [{ dataUrl: 'data:image/jpeg;base64,EE==' }] }
    ], { service: 'messenger', activeChat: 'Jan', isGroup: false });
    assert.strictEqual(dupMerge.messages.length, 1);
    assert.strictEqual(dupMerge.messages[0].time, '18:00');
    assert.strictEqual(dupMerge.messages[0].images.length, 1);

    // extractMessengerRowSender with isTimestampOrDateOnly loaded rejects dates/times
    const extractSenderFull = vm.runInNewContext(
      preSrc.slice(tsStart, tsEnd) + '\n' + preSrc.slice(exStart, exEnd) + '\nextractMessengerRowSender;'
    );
    assert.strictEqual(
      extractSenderFull({
        getAttribute: () => '',
        querySelectorAll: (sel) => sel.includes('h4') ? [{ textContent: '26 gru, 20:15' }] : []
      }, null, 'Grupa Ekipa', 'Hej'),
      ''
    );

    // 2z2. detectWhatsAppOutgoing (6-layer fallback incl. isFlexEndHorizontal)
    const waOutStart = preSrc.indexOf('function isFlexEndHorizontal(');
    const waOutEnd = preSrc.indexOf('function scrapeWhatsAppMessages(', waOutStart);
    const makeWaDetect = (styleMap = new Map()) => vm.runInNewContext(
      preSrc.slice(waOutStart, waOutEnd) + '\ndetectWhatsAppOutgoing;',
      { window: { getComputedStyle: (el) => styleMap.get(el) || {} } }
    );
    const waDetect = makeWaDetect();
    const listRect = { left: 0, right: 600, width: 600, top: 0, bottom: 800, height: 800 };

    // data-id prefix
    assert.strictEqual(waDetect({ classList: { contains: () => false } }, listRect, 'true_123@c.us_ABC'), true);
    assert.strictEqual(waDetect({ classList: { contains: () => false } }, listRect, 'false_123@c.us_ABC'), false);

    // Delivery icon without data-id or .message-out
    const iconOutNode = {
      classList: { contains: () => false },
      closest: () => null,
      querySelector: () => null,
      querySelectorAll: (sel) => sel.includes('msg-dblcheck') ? [{ closest: () => null }] : []
    };
    assert.strictEqual(waDetect(iconOutNode, listRect, ''), true);

    // Inner bubble geometry inside full-width [role="row"]
    const makeGeomRow = (bubbleLeft, bubbleWidth) => {
      const row = {
        classList: { contains: () => false },
        closest: () => null,
        querySelector: (sel) => (sel.includes('selectable-text') ? inner : null),
        querySelectorAll: () => [],
        getBoundingClientRect: () => ({ left: 0, right: 600, width: 600, top: 0, bottom: 60, height: 60 })
      };
      const inner = {
        parentElement: row,
        getBoundingClientRect: () => ({ left: bubbleLeft, right: bubbleLeft + bubbleWidth, width: bubbleWidth, top: 10, bottom: 50, height: 40 })
      };
      return row;
    };
    assert.strictEqual(waDetect(makeGeomRow(360, 220), listRect, ''), true);
    assert.strictEqual(waDetect(makeGeomRow(20, 220), listRect, ''), false);

    // Wide bubble green background (dark WhatsApp #005C4B) vs incoming gray (#202C33)
    const wideGreenInner = { parentElement: null, getBoundingClientRect: () => ({ left: 20, right: 560, width: 540 }) };
    const wideGreenRow = {
      classList: { contains: () => false },
      closest: () => null,
      querySelector: (sel) => (sel.includes('selectable-text') ? wideGreenInner : null),
      querySelectorAll: () => []
    };
    wideGreenInner.parentElement = wideGreenRow;
    assert.strictEqual(makeWaDetect(new Map([[wideGreenInner, { backgroundColor: 'rgb(0, 92, 75)' }]]))(wideGreenRow, listRect, ''), true);
    assert.strictEqual(makeWaDetect(new Map([[wideGreenInner, { backgroundColor: 'rgb(32, 44, 51)' }]]))(wideGreenRow, listRect, ''), false);

    // Flex-end alignment
    assert.strictEqual(makeWaDetect(new Map([[wideGreenInner, { justifyContent: 'flex-end' }]]))(wideGreenRow, listRect, ''), true);

    // 2z3. isReactionElement + extractMessengerRowSender ignores reacted hearts & reactor avatars
    const reactStart = preSrc.indexOf('function isReactionElement(');
    const reactEnd = preSrc.indexOf('function scrapeMessengerMessages(', reactStart);
    const msReactHelpers = vm.runInNewContext(
      preSrc.slice(tsStart, tsEnd) + '\n' + preSrc.slice(reactStart, reactEnd) +
      '\n({ isReactionElement, extractMessengerRowSender });'
    );
    const extractReactSender = msReactHelpers.extractMessengerRowSender;

    // Reaction button wrapping reactor img[alt="Kasia"] -> must return ''
    const reactBtn = {
      tagName: 'DIV',
      getAttribute: (k) => (k === 'role' ? 'button' : k === 'aria-label' ? 'Kasia zareagowała ❤️' : ''),
      className: '',
      textContent: '❤️',
      parentElement: null
    };
    const reactorImgInBtn = {
      getAttribute: (k) => (k === 'alt' ? 'Kasia' : ''),
      closest: (sel) => (sel.includes('button') ? reactBtn : null),
      parentElement: reactBtn,
      getBoundingClientRect: () => ({ left: 20, right: 48, width: 28, top: 80, bottom: 108, height: 28 })
    };
    const photoAnchor = { getBoundingClientRect: () => ({ left: 60, right: 320, width: 260, top: 10, bottom: 200, height: 190 }) };
    assert.strictEqual(
      extractReactSender({
        getAttribute: () => '',
        querySelectorAll: (sel) => (sel.includes('img[alt]') ? [reactorImgInBtn] : [])
      }, photoAnchor, 'Grupa Ekipa', ''),
      ''
    );

    // Reaction avatar on the right/bottom (Kasia, left=300) vs real sender avatar on the left (Janek, left=20, width=28)
    const reactorAvatarRight = {
      getAttribute: (k) => (k === 'alt' ? 'Kasia' : ''),
      closest: () => null,
      parentElement: null,
      getBoundingClientRect: () => ({ left: 300, right: 320, width: 20, top: 190, bottom: 210, height: 20 })
    };
    const realSenderAvatarLeft = {
      getAttribute: (k) => (k === 'alt' ? 'Janek' : ''),
      closest: () => null,
      parentElement: null,
      getBoundingClientRect: () => ({ left: 20, right: 48, width: 28, top: 170, bottom: 198, height: 28 })
    };
    assert.strictEqual(
      extractReactSender({
        getAttribute: () => '',
        querySelectorAll: (sel) => (sel.includes('img[alt]') ? [reactorAvatarRight, realSenderAvatarLeft] : [])
      }, photoAnchor, 'Grupa Ekipa', ''),
      'Janek'
    );

    // Small 14px seen/reaction avatar on the left must be ignored
    const tinySeenAvatar = {
      getAttribute: (k) => (k === 'alt' ? 'Kasia' : ''),
      closest: () => null,
      parentElement: null,
      getBoundingClientRect: () => ({ left: 24, right: 38, width: 14, top: 180, bottom: 194, height: 14 })
    };
    assert.strictEqual(
      extractReactSender({
        getAttribute: () => '',
        querySelectorAll: (sel) => (sel.includes('img[alt]') ? [tinySeenAvatar] : [])
      }, photoAnchor, 'Grupa Ekipa', ''),
      ''
    );

    // 2z4. WhatsApp media viewer false-positive vs real incoming call
    const callStart = preSrc.indexOf('const CALL_ACCEPT_RE =');
    const callEnd = preSrc.indexOf('function serializeIncomingCall(', callStart);
    const callMod = vm.runInNewContext(
      preSrc.slice(callStart, callEnd) + '\n({ _findPairInContainer, isMediaViewerContainer, CALL_ACCEPT_RE, CALL_ACCEPT_STRONG_RE, CALL_REJECT_STRONG_RE });',
      {
        serviceInfo: { name: 'WhatsApp', id: 'whatsapp' },
        window: { getComputedStyle: () => ({ display: 'flex', visibility: 'visible', opacity: '1', backgroundColor: 'rgba(0,0,0,0)' }) }
      }
    );
    const makeFakeBtn = (label) => ({
      tagName: 'BUTTON',
      getAttribute: (k) => (k === 'aria-label' ? label : ''),
      getBoundingClientRect: () => ({ left: 10, top: 10, width: 40, height: 40 }),
      querySelector: () => null,
      querySelectorAll: () => [],
      innerText: label,
      textContent: label
    });
    const mediaViewerContainer = {
      innerText: 'Podgląd zdjęcia',
      getAttribute: () => '',
      matches: () => false,
      closest: () => null,
      querySelector: () => null,
      querySelectorAll: (sel) => sel.includes('button')
        ? [makeFakeBtn('Odpowiedz'), makeFakeBtn('Zamknij'), makeFakeBtn('Pobierz'), makeFakeBtn('Przekaż')]
        : []
    };
    assert.strictEqual(callMod.isMediaViewerContainer(mediaViewerContainer), true);
    assert.strictEqual(callMod._findPairInContainer(mediaViewerContainer), null);

    const realCallContainer = {
      innerText: 'Jan Kowalski\nRozmowa głosowa',
      getAttribute: () => '',
      matches: () => false,
      closest: () => null,
      querySelector: () => null,
      querySelectorAll: (sel) => sel.includes('button')
        ? [makeFakeBtn('Odbierz'), makeFakeBtn('Odrzuć')]
        : []
    };
    assert.strictEqual(callMod.isMediaViewerContainer(realCallContainer), false);
    const realCallRes = callMod._findPairInContainer(realCallContainer);
    assert.ok(realCallRes && realCallRes.active === true);

    // 2z5. isFlexEndHorizontal (column + justify-content: flex-end must be FALSE!)
    const fehStart = preSrc.indexOf('function isFlexEndHorizontal(');
    const fehEnd = preSrc.indexOf('function detectWhatsAppOutgoing(', fehStart);
    const testFeh = (stylesMap) => {
      const fn = vm.runInNewContext(
        preSrc.slice(fehStart, fehEnd) + '\nisFlexEndHorizontal;',
        { window: { getComputedStyle: (el) => stylesMap.get(el) || {} } }
      );
      return fn;
    };
    const rowStop = { parentElement: null };
    const colBottomChild = { parentElement: rowStop };
    assert.strictEqual(
      testFeh(new Map([[colBottomChild, { flexDirection: 'column', justifyContent: 'flex-end', alignItems: 'flex-start' }]]))(colBottomChild, rowStop),
      false
    );
    assert.strictEqual(
      testFeh(new Map([[colBottomChild, { flexDirection: 'row', justifyContent: 'flex-end' }]]))(colBottomChild, rowStop),
      true
    );
    assert.strictEqual(
      testFeh(new Map([[colBottomChild, { flexDirection: 'column', alignItems: 'flex-end' }]]))(colBottomChild, rowStop),
      true
    );

    // 2z6. cleanMessengerChatTitle
    const cmtStart = preSrc.indexOf('function cleanMessengerChatTitle(');
    const cmtEnd = preSrc.indexOf('function getMessengerActiveChatName(', cmtStart);
    const cleanTitle = vm.runInNewContext(preSrc.slice(cmtStart, cmtEnd) + '\ncleanMessengerChatTitle;');
    assert.strictEqual(cleanTitle('Konwersacja zatytułowana ZIOMY FJWM'), 'ZIOMY FJWM');
    assert.strictEqual(cleanTitle('Conversation with Jan Kowalski'), 'Jan Kowalski');

    // 2z7. Screenshot send pipeline invariants
    assert.ok(preSrc.includes('function base64ToFile('));
    assert.ok(preSrc.includes('new DataTransfer()'));
    assert.ok(preSrc.includes('wds-ic-send-filled'));
    const mainSrcImg = fs.readFileSync(path.join(ROOT, 'commhub', 'main.js'), 'utf8');
    assert.ok(mainSrcImg.includes('imageBase64: sendB64'));
    const apiSrc = fs.readFileSync(path.join(ROOT, 'commhub', 'api-server.js'), 'utf8');
    assert.ok(apiSrc.includes('20 * 1024 * 1024'));
    const deckyPySrc = fs.readFileSync(path.join(ROOT, 'decky-commhub', 'main.py'), 'utf8');
    assert.ok(deckyPySrc.includes('payload["filePath"] = real_path'));

    console.log('  -> NODE_ALL_TESTS_OK');
  } finally {
    try { fs.chmodSync(path.join(tmpHome, 'homebrew', 'plugins'), 0o755); } catch {}
    fs.rmSync(tmpHome, { recursive: true, force: true });
  }
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
JSEOF

echo "[3/5] Python Decky plugin tests..."
python3 - "$ROOT" << 'PYEOF'
import asyncio
import importlib.util
import os
import shutil
import sys
import tempfile

ROOT = sys.argv[1]
tmp = tempfile.mkdtemp(prefix="decky-verify-")
try:
    spec = importlib.util.spec_from_file_location("decky_main", os.path.join(ROOT, "decky-commhub", "main.py"))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)

    plugin = mod.Plugin()
    plugin.settings_dir = os.path.join(tmp, "settings")
    plugin.settings_path = os.path.join(plugin.settings_dir, "settings.json")
    plugin._check_local_service_active = lambda force=False: True

    # 3a. api_token header
    plugin.settings["api_token"] = "tok-xyz"
    assert plugin._auth_headers().get("X-CommHub-Token") == "tok-xyz"
    plugin.settings["api_token"] = ""
    assert "X-CommHub-Token" not in plugin._auth_headers()

    # 3b. quick_replies & show_home_voice_bar persistence
    saved = asyncio.run(plugin.save_settings({
        "api_token": "my-tok",
        "show_home_voice_bar": False,
        "quick_replies": [{"label": "🚀 Jadę", "text": "Zaraz będę"}] * 8,
    }))
    assert saved["api_token"] == "my-tok"
    assert saved["show_home_voice_bar"] is False
    assert len(saved["quick_replies"]) == 6

    plugin2 = mod.Plugin()
    plugin2.settings_dir = plugin.settings_dir
    plugin2.settings_path = plugin.settings_path
    plugin2._load_settings()
    assert plugin2.settings["api_token"] == "my-tok"
    assert plugin2.settings["show_home_voice_bar"] is False
    assert len(plugin2.settings["quick_replies"]) == 6

    # 3c. _state_signature reacts to chat status, power, and sessionMode changes
    base_raw = {
        "ok": True, "version": "2.0.4", "sessionMode": "gaming",
        "power": {"profile": "auto", "onAc": False, "effectiveMode": "battery", "voiceBoostActive": False, "pipewireOk": True},
        "notificationPolicy": {"profile": "all", "effectiveDnd": False, "scheduleActive": False, "mutedChats": []},
        "services": [{"id": "messenger", "name": "Messenger", "enabled": True, "enabledDesktop": True, "enabledGaming": True}],
        "chats": [{"service": "messenger", "chatId": "/t/1", "chatName": "Jan", "preview": "Hej", "status": "online", "unreadCount": 0}],
        "notifications": [], "discord": {},
    }
    sig1 = plugin._state_signature(plugin._build_snapshot(base_raw))
    raw_status = json_copy = __import__("copy").deepcopy(base_raw)
    raw_status["chats"][0]["status"] = "offline"
    assert plugin._state_signature(plugin._build_snapshot(raw_status)) != sig1
    raw_pwr = __import__("copy").deepcopy(base_raw)
    raw_pwr["power"]["onAc"] = True
    assert plugin._state_signature(plugin._build_snapshot(raw_pwr)) != sig1
    raw_mode = __import__("copy").deepcopy(base_raw)
    raw_mode["sessionMode"] = "desktop"
    assert plugin._state_signature(plugin._build_snapshot(raw_mode)) != sig1
    raw_pw = __import__("copy").deepcopy(base_raw)
    raw_pw["power"]["pipewireOk"] = False
    assert plugin._state_signature(plugin._build_snapshot(raw_pw)) != sig1
    raw_np = __import__("copy").deepcopy(base_raw)
    raw_np["notificationPolicy"]["profile"] = "work"
    assert plugin._state_signature(plugin._build_snapshot(raw_np)) != sig1

    # 3d. toggle_commhub_service defaults to mode="gaming", power/policy/favorites/mark-read RPCs
    posted = []
    plugin._http_post_json = lambda p, d, timeout=5.0: (posted.append((p, d)), {"ok": True})[1]
    asyncio.run(plugin.toggle_commhub_service("teams", False))
    assert posted[-1] == ("/api/service/toggle", {"serviceId": "teams", "enabled": False, "mode": "gaming"})
    assert asyncio.run(plugin.set_power_profile("bad"))["ok"] is False
    assert asyncio.run(plugin.set_power_profile("performance"))["ok"] is True
    assert posted[-1] == ("/api/power/profile", {"profile": "performance"})
    asyncio.run(plugin.mark_chat_read("messenger", "/t/1", "Jan"))
    assert posted[-1] == ("/api/chat/mark-read", {"service": "messenger", "chatId": "/t/1", "chatName": "Jan"})
    asyncio.run(plugin.toggle_mute_chat("messenger", "/t/1", "Jan", True))
    assert posted[-1] == ("/api/chat/mute", {"service": "messenger", "chatId": "/t/1", "chatName": "Jan", "muted": True})
    assert asyncio.run(plugin.set_notification_profile("bad"))["ok"] is False
    assert asyncio.run(plugin.set_notification_profile("gaming"))["ok"] is True
    assert posted[-1] == ("/api/notifications/policy", {"profile": "gaming"})
    asyncio.run(plugin.toggle_favorite_voice_channel("1", "10", "General", "Srv"))
    assert posted[-1] == ("/api/discord/favorites", {"guildId": "1", "id": "10", "name": "General", "guildName": "Srv"})
    asyncio.run(plugin.join_last_voice())
    assert posted[-1] == ("/api/discord/action", {"action": "join_last_voice"})

    with open(os.path.join(ROOT, "decky-commhub", "main.py"), "r", encoding="utf-8") as mf:
        assert "len(self._seen_notif_ids) > 500" in mf.read()

    # 3e. Audio mix helpers & settings clamp
    assert mod.compute_mix_volumes(0) == {"mix": 0, "gameVol": 100, "discordVol": 100}
    assert mod.compute_mix_volumes(60) == {"mix": 60, "gameVol": 40, "discordVol": 100}
    assert mod.compute_mix_volumes(-60) == {"mix": -60, "gameVol": 100, "discordVol": 40}
    assert mod.clamp_audio_mix(250) == 100
    assert mod.clamp_audio_mix(-250) == -100
    sample_pactl = (
        "Sink Input #11\n\tMute: no\n\tVolume: front-left: 65536 / 100%\n"
        '\t\tapplication.name = "CommHub"\n\t\tapplication.process.binary = "electron"\n\t\tapplication.process.id = "111"\n'
        "Sink Input #12\n\tMute: no\n\tVolume: front-left: 65536 / 100%\n"
        '\t\tapplication.name = "Hades II"\n\t\tapplication.process.binary = "wine64-preloader"\n\t\tapplication.process.id = "222"\n'
        "Sink Input #13\n\tMute: no\n"
        '\t\tapplication.name = "Steam"\n\t\tapplication.process.binary = "steamwebhelper"\n\t\tapplication.process.id = "333"\n'
    )
    pi = mod.parse_pactl_sink_inputs(sample_pactl)
    assert len(pi) == 3
    assert mod.classify_sink_input(pi[0], cmdline_lookup=lambda pid: "/home/deck/CommHub/electron") == "discord"
    assert mod.classify_sink_input(pi[1]) == "game"
    assert mod.classify_sink_input(pi[2]) == "ignore"
    saved_mix = asyncio.run(plugin.save_settings({"audio_mix": 40}))
    assert saved_mix["audio_mix"] == 40
    saved_mix_hi = asyncio.run(plugin.save_settings({"audio_mix": 180}))
    assert saved_mix_hi["audio_mix"] == 100
    assert plugin._state_signature(plugin._build_snapshot({**base_raw, "audioMix": 40})) != sig1

    # 3f. Polish spellcheck helpers & settings
    ph = mod.parse_hunspell_output("@(#)\n& sprubuj 1 1: spróbuj\n& ktury 2 9: który, kutry\n", "sprubuj ktury")
    assert len(ph) == 2 and ph[0]["word"] == "sprubuj" and ph[0]["offset"] == 0 and ph[1]["offset"] == 8
    sc_bi = mod.spellcheck_text_local("Sprubuj https://sprubuj.pl ktury", custom_words=[], force_builtin=True)
    assert sc_bi["ok"] is True and sc_bi["engine"] == "builtin"
    assert [it["word"] for it in sc_bi["issues"]] == ["Sprubuj", "ktury"]
    assert sc_bi["issues"][0]["suggestions"][0] == "Spróbuj"
    saved_sc = asyncio.run(plugin.save_settings({"spellcheck_enabled": False}))
    assert saved_sc["spellcheck_enabled"] is False
    sc_off = asyncio.run(plugin.spellcheck_text("sprubuj"))
    assert sc_off["disabled"] is True and sc_off["issues"] == []
    asyncio.run(plugin.save_settings({"spellcheck_enabled": True}))
    add_res = asyncio.run(plugin.add_spellcheck_word("MojNick"))
    assert add_res["ok"] is True
    assert "MojNick" in plugin.settings["spellcheck_custom_words"]

    # 3g. v2.12.1: Smart MPRIS2 selector (official Spotify Flatpak priority, Playing wins), standby state & Discord DM call RPC
    assert mod.parse_mpris_list_names("(['org.freedesktop.DBus', 'org.mpris.MediaPlayer2.spotify'],)") == "org.mpris.MediaPlayer2.spotify"
    assert mod.parse_mpris_list_names("(['org.mpris.MediaPlayer2.spotify', 'org.mpris.MediaPlayer2.spotifyd'],)") == "org.mpris.MediaPlayer2.spotify"
    assert mod.parse_all_mpris_spotify_names("(['org.mpris.MediaPlayer2.vlc', 'org.mpris.MediaPlayer2.spotifyd', 'org.mpris.MediaPlayer2.spotify'],)") == ["org.mpris.MediaPlayer2.spotify", "org.mpris.MediaPlayer2.spotifyd"]
    assert mod.pick_best_mpris_candidate([
        {"bus": "org.mpris.MediaPlayer2.spotifyd", "mpris": {"playing": False, "track": ""}},
        {"bus": "org.mpris.MediaPlayer2.spotify", "mpris": {"playing": True, "track": "Podcast"}},
    ])["bus"] == "org.mpris.MediaPlayer2.spotify"
    assert mod.pick_best_mpris_candidate([
        {"bus": "org.mpris.MediaPlayer2.spotify", "mpris": {"playing": False, "track": "Paused"}},
        {"bus": "org.mpris.MediaPlayer2.spotifyd", "mpris": {"playing": True, "track": "Song"}},
    ])["bus"] == "org.mpris.MediaPlayer2.spotifyd"
    mp_py = mod.parse_mpris_player_props(
        "({'PlaybackStatus': <'Playing'>, 'Volume': <0.5>, 'Position': <int64 30000000>, 'Metadata': <{'mpris:length': <uint64 120000000>, 'xesam:title': <'Testowy'>, 'xesam:artist': <['Zespół']>, 'xesam:album': <'Plyta'>}>},)"
    )
    assert mp_py["playing"] is True and mp_py["track"] == "Testowy" and mp_py["artist"] == "Zespół" and mp_py["volume"] == 50
    raw_sp = {**base_raw, "spotify": {"mode": "mpris", "active": True, "localRunning": True, "spotifydActive": True, "spotifydDeviceName": "Steam Deck", "playing": True, "track": "Song A", "artist": "Band B", "device": "Steam Deck"}}
    snap_sp = plugin._build_snapshot(raw_sp)
    assert snap_sp["spotify"]["track"] == "Song A" and snap_sp["spotify"]["mode"] == "mpris" and snap_sp["spotify"]["device"] == "Steam Deck"
    assert snap_sp["spotify"]["spotifydDeviceName"] == "Steam Deck"
    assert "apiConnected" not in snap_sp["spotify"] and "playlists" not in snap_sp["spotify"] and "devices" not in snap_sp["spotify"]
    assert plugin._state_signature(snap_sp) != sig1
    raw_sd = {**base_raw, "spotify": {"mode": "standby", "active": True, "localRunning": True, "spotifydActive": True, "spotifydDeviceName": "Steam Deck", "playing": False}}
    snap_sd = plugin._build_snapshot(raw_sd)
    assert snap_sd["spotify"]["mode"] == "standby" and snap_sd["spotify"]["spotifydActive"] is True
    assert plugin._state_signature(snap_sd) != plugin._state_signature(snap_sp)
    sol_py = mod.parse_soloist_now_json('{"status":"playing","volume":{"volume":70},"position":{"position_ms":15000},"audio_quality":{"tier":"lossless"},"item":{"decorations":{"identity":{"name":"Solo Track"},"creators":[{"name":"Solo Band"}],"playback":{"duration_ms":120000}}}}')
    assert sol_py["playing"] is True and sol_py["track"] == "Solo Track" and sol_py["artist"] == "Solo Band" and sol_py["volume"] == 70 and sol_py["audioQuality"] == "lossless"
    raw_sol = {**base_raw, "spotify": {"mode": "soloist", "active": True, "localRunning": True, "soloistInstalled": True, "soloistConfigured": True, "soloistActive": True, "soloistDeviceName": "Steam Deck", "audioQuality": "lossless", "playing": True, "track": "Solo Track"}}
    snap_sol = plugin._build_snapshot(raw_sol)
    assert snap_sol["spotify"]["mode"] == "soloist" and snap_sol["spotify"]["soloistActive"] is True and snap_sol["spotify"]["audioQuality"] == "lossless"
    assert plugin._state_signature(snap_sol) != plugin._state_signature(snap_sp)
    with open(os.path.join(ROOT, "decky-commhub", "main.py"), "r", encoding="utf-8") as mf:
        dm_src = mf.read()
    assert '"ctl", "now", "--json", "--data-dir"' in dm_src
    assert '"--data-dir", sol["dataDir"], "ctl"' not in dm_src
    asyncio.run(plugin.spotify_action("start"))
    assert posted[-1] == ("/api/spotify/action", {"action": "start"})
    asyncio.run(plugin.spotify_action("play_context", {"uri": "spotify:playlist:p1"}))
    assert posted[-1] == ("/api/spotify/action", {"action": "play_context", "uri": "spotify:playlist:p1"})
    plugin.settings["auto_unmute_mic"] = False
    asyncio.run(plugin.call_discord_contact("12345", "Kamil"))
    assert posted[-1] == ("/api/discord/action", {"action": "call_contact", "chatId": "12345", "chatName": "Kamil", "headless": True})

    print("  -> PYTHON_ALL_TESTS_OK")
finally:
    shutil.rmtree(tmp, ignore_errors=True)
PYEOF

echo "[4/5] Decky modular TS/TSX import & brace check..."
python3 - "$ROOT" << 'PYEOF'
import os
import re
import sys

ROOT = sys.argv[1]
src_root = os.path.join(ROOT, "decky-commhub", "src")
ts_files = []
for r, _, fns in os.walk(src_root):
    for fn in sorted(fns):
        if fn.endswith((".ts", ".tsx")):
            ts_files.append(os.path.join(r, fn))

assert len(ts_files) >= 10, f"expected modular src files (incl. VoiceControlBar, AudioMixControl & SpotifyView), got {ts_files}"
imp_re = re.compile(r'from\s+["\'](\.[^"\']+)["\']')

for fp in ts_files:
    with open(fp, "r", encoding="utf-8") as f:
        txt = f.read()
    # Verify relative imports resolve
    for m in imp_re.finditer(txt):
        rel = m.group(1)
        base = os.path.normpath(os.path.join(os.path.dirname(fp), rel))
        candidates = [base, base + ".ts", base + ".tsx", os.path.join(base, "index.ts"), os.path.join(base, "index.tsx")]
        assert any(os.path.isfile(c) for c in candidates), f"{fp}: unresolved import {rel}"
    # Brace balance check skipping comments, strings, and regex literals
    opens = 0
    closes = 0
    i = 0
    n = len(txt)
    prev_non_ws = ""
    while i < n:
        ch = txt[i]
        nxt = txt[i + 1] if i + 1 < n else ""
        if ch == "/" and nxt == "/":
            i = txt.find("\n", i)
            if i == -1:
                break
        elif ch == "/" and nxt == "*":
            end = txt.find("*/", i + 2)
            i = n if end == -1 else end + 2
        elif ch in ('"', "'"):
            q = ch
            i += 1
            while i < n:
                if txt[i] == "\\":
                    i += 2
                    continue
                if txt[i] == q:
                    i += 1
                    break
                i += 1
            prev_non_ws = "s"
        elif ch == "/" and prev_non_ws in ("", "(", "[", "{", ",", "=", ":", ";", "!", "&", "|", "?", "+", "-", "~", "^", "return"):
            i += 1
            in_cls = False
            while i < n:
                c = txt[i]
                if c == "\\":
                    i += 2
                    continue
                if c == "[":
                    in_cls = True
                elif c == "]":
                    in_cls = False
                elif c == "/" and not in_cls:
                    i += 1
                    while i < n and txt[i].isalpha():
                        i += 1
                    break
                elif c == "\n":
                    break
                i += 1
            prev_non_ws = "r"
        else:
            if ch == "{":
                opens += 1
            elif ch == "}":
                closes += 1
            if not ch.isspace():
                prev_non_ws = ch
            i += 1
    assert opens == closes, f"{fp}: unbalanced braces ({opens} vs {closes})"

with open(os.path.join(src_root, "helpers.tsx"), "r", encoding="utf-8") as f:
    helpers_txt = f.read()
assert "NavigateToExternalWeb" in helpers_txt
assert "extractUrls" in helpers_txt
assert "formatLinkLabel" in helpers_txt

# Runtime test for extractUrls / formatLinkLabel logic (strip TS annotations)
url_start = helpers_txt.index("const URL_MATCH_RE =")
url_end = helpers_txt.index("export function openExternalUrl(")
url_js = helpers_txt[url_start:url_end]
url_js = url_js.replace("export function extractUrls(text: string): string[]", "function extractUrls(text)")
url_js = url_js.replace("export function formatLinkLabel(url: string): string", "function formatLinkLabel(url)")
url_js = url_js.replace("const out: string[] = [];", "const out = [];")
url_js = url_js.replace("const seen = new Set<string>();", "const seen = new Set();")
url_js = url_js.replace("(openCh: string, closeCh: string)", "(openCh, closeCh)")
import subprocess
node_check = url_js + """
const assert = require('assert');
assert.deepStrictEqual(
  extractUrls('Sprawdź https://example.com/a(b). oraz (https://pl.wikipedia.org/wiki/Steam_(platforma))! i https://example.com/a(b)'),
  ['https://example.com/a(b)', 'https://pl.wikipedia.org/wiki/Steam_(platforma)']
);
assert.deepStrictEqual(extractUrls('1 https://a.com 2 https://b.com 3 https://c.com 4 https://d.com 5 https://e.com'), ['https://a.com','https://b.com','https://c.com','https://d.com']);
assert.strictEqual(formatLinkLabel('https://www.github.com/coffynerd/CommHub'), 'github.com/coffynerd/CommHub');
assert.ok(formatLinkLabel('https://example.com/' + 'x'.repeat(60)).endsWith('...'));
assert.deepStrictEqual(extractUrls('brak linku http://'), []);
"""
subprocess.run(["node", "-e", node_check], check=True)

with open(os.path.join(src_root, "views", "ChatView.tsx"), "r", encoding="utf-8") as f:
    chat_txt = f.read()
assert "openExternalUrl" in chat_txt
assert "FaExternalLinkAlt" in chat_txt

with open(os.path.join(src_root, "views", "AppView.tsx"), "r", encoding="utf-8") as f:
    app_txt = f.read()
with open(os.path.join(src_root, "index.tsx"), "r", encoding="utf-8") as f:
    idx_txt = f.read()
assert "<VoiceControlBar" in app_txt
assert "<VoiceControlBar" in idx_txt
assert "<AudioMixControl" in app_txt
assert "<AudioMixControl" in idx_txt
assert "isGamescope" in app_txt
assert "Szybki głos (Discord)" in idx_txt
assert "onMarkChatRead" in chat_txt
assert "onToggleMuteChat" in chat_txt
with open(os.path.join(src_root, "components", "VoiceControlBar.tsx"), "r", encoding="utf-8") as f:
    vcb_txt = f.read()
assert "pipewireOk" in vcb_txt
assert "setPowerProfile" in vcb_txt
with open(os.path.join(src_root, "components", "AudioMixControl.tsx"), "r", encoding="utf-8") as f:
    amc_txt = f.read()
assert "SliderField" in amc_txt
assert "Balans: Gra" in amc_txt
assert "spellIssues" in chat_txt
assert "Popraw wszystko" in chat_txt
with open(os.path.join(src_root, "views", "SettingsView.tsx"), "r", encoding="utf-8") as f:
    set_txt = f.read()
assert "spellcheck_enabled" in set_txt
assert "applySpellcheckSuggestion" in helpers_txt
assert "applyAllSpellcheckSuggestions" in helpers_txt
assert "normalizeSearchText" in helpers_txt
assert "splitTextWithSpellIssues" in helpers_txt
assert "spellcheck = false" in chat_txt
assert "onCallContact" in chat_txt
assert "dateLabel" in chat_txt
assert "👥 Grupa" in chat_txt
assert "isLikelyGroupChat" in helpers_txt
assert "getSenderColor" in helpers_txt
assert "chatSearch" in app_txt
assert "onCallDiscordContact" in app_txt
with open(os.path.join(src_root, "views", "DiagnosticsView.tsx"), "r", encoding="utf-8") as f:
    diag_txt = f.read()
assert "spotifyGamepad" in diag_txt
with open(os.path.join(src_root, "views", "SpotifyView.tsx"), "r", encoding="utf-8") as f:
    spv_txt = f.read()
assert "Spotify Soloist" in spv_txt and "Uruchom Spotify" in spv_txt and "Wyłącz Spotify" in spv_txt and "standby" in spv_txt and "open_flatpak" in spv_txt and "refresh" in spv_txt and "volume_delta" in spv_txt

# Runtime test for getSenderColor / isLikelyGroupChat
ui_start = helpers_txt.index("const SENDER_PALETTE = [")
ui_end = helpers_txt.index("export function applySpellcheckSuggestion(")
ui_js = helpers_txt[ui_start:ui_end]
ui_js = ui_js.replace("export function getSenderColor(name: string): string", "function getSenderColor(name)")
ui_js = ui_js.replace("export function isLikelyGroupChat(", "function isLikelyGroupChat(")
ui_js = ui_js.replace("messages: ChatMessage[],", "messages,").replace("chatName: string,", "chatName,").replace("apiIsGroup?: boolean", "apiIsGroup").replace("): boolean", ")").replace("new Set<string>()", "new Set()")
subprocess.run(["node", "-e", ui_js + """
const assert = require('assert');
const c1 = getSenderColor('Anna Kowalska');
const c2 = getSenderColor('anna kowalska');
assert.strictEqual(c1, c2);
assert.ok(c1.startsWith('#'));
assert.strictEqual(isLikelyGroupChat([], 'Jan', true), true);
assert.strictEqual(isLikelyGroupChat([
  { id: '1', sender: 'Jan', text: 'Hej', time: '10:00', outgoing: false }
], 'Jan', false), false);
assert.strictEqual(isLikelyGroupChat([
  { id: '1', sender: 'Anna', text: 'Hej', time: '10:00', outgoing: false },
  { id: '2', sender: 'Piotr', text: 'Cześć', time: '10:01', outgoing: false }
], 'Grupa', false), true);
assert.strictEqual(isLikelyGroupChat([
  { id: '1', sender: 'Anna', text: 'Hej', time: '10:00', outgoing: false }
], 'Grupa', false), true);
"""], check=True)

# Runtime test for applySpellcheckSuggestion / applyAllSpellcheckSuggestions / normalizeSearchText / splitTextWithSpellIssues
sc_start = helpers_txt.index("export function applySpellcheckSuggestion(")
sc_js = helpers_txt[sc_start:]
sc_js = sc_js.replace("export function applySpellcheckSuggestion(", "function applySpellcheckSuggestion(")
sc_js = sc_js.replace("export function applyAllSpellcheckSuggestions(", "function applyAllSpellcheckSuggestions(")
sc_js = sc_js.replace("export function normalizeSearchText(", "function normalizeSearchText(")
sc_js = sc_js.replace("export function splitTextWithSpellIssues(", "function splitTextWithSpellIssues(")
sc_js = sc_js.replace("text: string,", "text,").replace("text: string)", "text)").replace("issue: SpellcheckIssue,", "issue,").replace("replacement: string", "replacement").replace("issues: SpellcheckIssue[]", "issues").replace("): Array<{ text: string; misspelled: boolean }>", ")").replace("const parts: Array<{ text: string; misspelled: boolean }> = [];", "const parts = [];").replace("): string", ")")
subprocess.run(["node", "-e", sc_js + """
const assert = require('assert');
assert.strictEqual(applySpellcheckSuggestion('Sprubuj ktury', { word: 'Sprubuj', offset: 0, length: 7, suggestions: ['Spróbuj'] }, 'Spróbuj'), 'Spróbuj ktury');
assert.strictEqual(applyAllSpellcheckSuggestions('Sprubuj ktury', [
  { word: 'Sprubuj', offset: 0, length: 7, suggestions: ['Spróbuj'] },
  { word: 'ktury', offset: 8, length: 5, suggestions: ['który'] }
]), 'Spróbuj który');
assert.strictEqual(normalizeSearchText('Łukasz Śliwa'), 'lukasz sliwa');
assert.deepStrictEqual(
  splitTextWithSpellIssues('Hej sprubuj teraz', [{ word: 'sprubuj', offset: 4, length: 7, suggestions: ['spróbuj'] }]),
  [
    { text: 'Hej ', misspelled: false },
    { text: 'sprubuj', misspelled: true },
    { text: ' teraz', misspelled: false }
  ]
);
"""], check=True)

print(f"  -> TSX_MODULES_OK ({len(ts_files)} files)")
PYEOF

echo "[5/5] Installer standalone extraction check..."
T1="$(mktemp -d)"
T2="$(mktemp -d)"
trap 'rm -rf "$T1" "$T2"' EXIT
A1="$(awk '/^# __COMMHUB_ARCHIVE_BELOW__$/{print NR + 1; exit 0}' install_commhub.sh)"
tail -n +"$A1" install_commhub.sh | sed 's/^# //' | base64 -d | tar -xzf - -C "$T1"
grep -q '"2.10.0"' "$T1/package.json"
grep -q 'COMMHUB_VERSION="2.10.0"' install_commhub.sh
grep -q -- '--daemon' install_commhub.sh
grep -q -- '--user-data-dir=' install_commhub.sh
grep -q 'flatpak --user override --filesystem=/run/udev:ro --device=all com.spotify.Client' install_commhub.sh
grep -q 'wait "$SP_PID"' install_commhub.sh
grep -q 'spotify-gamepad.log' install_commhub.sh
test -f "$T1/spotify-soloist.js"
! test -f "$T1/soloist"
grep -q 'commhub-ctl soloist\|soloist)' install_commhub.sh
grep -q 'disable --now commhub-spotifyd.service' install_commhub.sh
test -f "$T1/spotify-gamepad-bridge.js"
grep -q 'commhub-spotify' install_commhub.sh
grep -q 'commhub-spotify.desktop' install_commhub.sh
grep -q 'initial_volume = 85' install_commhub.sh
grep -q 'open_flatpak' install_commhub.sh
grep -q 'install_local_spotifyd' install_commhub.sh
grep -q 'commhub-spotifyd.service' install_commhub.sh
grep -q 'spotifyd.conf' install_commhub.sh
test -f "$T1/gamescope-capture.js"
test -f "$T1/audio-mixer.js"
test -f "$T1/spellcheck.js"
test -f "$T1/spotify-controller.js"
grep -q 'spotify' install_commhub.sh
grep -q 'spellcheck' install_commhub.sh
grep -q 'audio-mix' install_commhub.sh
grep -q 'GTK_IM_MODULE' install_commhub.sh
grep -q 'XMODIFIERS' install_commhub.sh
grep -q 'handleWebviewGamepadNav' "$T1/preload-service.js"
grep -q 'SteamGamepadUI' install_commhub.sh
grep -q 'GAMESCOPE_WAYLAND_DISPLAY' install_commhub.sh
test -f "$T1/power-session.js"
test -f "$T1/notifications-policy.js"
grep -q 'timingSafeEqual' "$T1/api-server.js"
grep -q 'opt-api-token' "$T1/renderer/index.html"
grep -q 'findDiscordVoiceButton' "$T1/preload-service.js"
grep -q 'is-text-input-focused' "$T1/main.js"
grep -q 'commhub-deps-stamp' install_commhub.sh
grep -q 'X-CommHub-Token' install_commhub.sh
grep -q 'mark-chat-read' install_commhub.sh

A2="$(awk '/^# __DECKY_COMMHUB_ARCHIVE_BELOW__$/{print NR + 1; exit 0}' install_decky_commhub.sh)"
tail -n +"$A2" install_decky_commhub.sh | sed 's/^# //' | base64 -d | tar -xzf - -C "$T2"
grep -q '"2.14.1"' "$T2/package.json"
grep -q 'PLUGIN_VERSION = "2.14.1"' "$T2/main.py"
grep -q 'PLUGIN_VERSION="2.14.1"' install_decky_commhub.sh
test -f "$T2/src/types.ts"
test -f "$T2/src/helpers.tsx"
test -f "$T2/src/components/VoiceControlBar.tsx"
test -f "$T2/src/components/AudioMixControl.tsx"
test -f "$T2/src/views/AppView.tsx"
test -f "$T2/src/views/ChatView.tsx"
test -f "$T2/src/views/SettingsView.tsx"
test -f "$T2/src/views/DiagnosticsView.tsx"
test -f "$T2/src/views/SpotifyView.tsx"
grep -q 'commhub-decky-build' install_decky_commhub.sh
grep -q 'CommHub v2.0.2' install_decky_commhub.sh
echo "  -> BASH_EXTRACT_V2100_V2141_OK"

echo "✅ ALL CHECKS PASSED"
