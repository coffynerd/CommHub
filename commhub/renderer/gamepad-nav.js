'use strict';

(function initCommHubGamepadModule() {
  const REPEAT_INITIAL_MS = 320;
  const REPEAT_INTERVAL_MS = 130;
  const STICK_DEADZONE = 0.45;
  const CURSOR_DEADZONE = 0.18;
  const SCROLL_DEADZONE = 0.25;
  const CURSOR_SPEED = 14;

  let initialized = false;
  let opts = null;
  let rafId = null;
  let zone = 'sidebar'; // 'sidebar' | 'webview'
  let gpFocusActive = false;
  let focusedEl = null;
  let focusedKey = '';
  let focusedIndex = 0;

  let barVisible = false;
  let barUserHidden = false;
  let prevButtons = [];
  let repeatTimers = {};
  let lastScrollTs = 0;

  let cursorVisible = false;
  let cursorX = 640;
  let cursorY = 400;
  let lastCursorMoveTs = 0;
  let lastSyntheticMoveTs = 0;
  let webviewNavBusy = false;

  function isVisible(el) {
    if (!el || typeof el.getBoundingClientRect !== 'function') return false;
    if (el.classList.contains('hidden')) return false;
    const style = window.getComputedStyle(el);
    if (!style || style.display === 'none' || style.visibility === 'hidden') return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  }

  function elementKey(el) {
    if (!el) return '';
    return (el.dataset && el.dataset.gpId) || el.id || '';
  }

  function getActiveOverlay() {
    const shareModal = document.getElementById('share-picker-modal');
    if (shareModal && !shareModal.classList.contains('hidden')) return shareModal;
    const settingsModal = document.getElementById('settings-modal');
    if (settingsModal && !settingsModal.classList.contains('hidden')) return settingsModal;
    const drawer = document.getElementById('drawer');
    if (drawer && !drawer.classList.contains('hidden')) return drawer;
    const spotifyStage = document.getElementById('spotify-stage');
    if (spotifyStage && !spotifyStage.classList.contains('hidden') && zone === 'webview') return spotifyStage;
    return null;
  }

  function getFocusableElements(container) {
    if (!container) {
      return Array.from(document.querySelectorAll('.sidebar .svc-tab, .sidebar .rail-btn')).filter(isVisible);
    }
    const sel = 'button:not(:disabled), input:not(:disabled), .feed-item, .share-card';
    return Array.from(container.querySelectorAll(sel)).filter(isVisible);
  }

  function clearFocusRing() {
    if (focusedEl) {
      focusedEl.classList.remove('gp-focused');
      focusedEl = null;
    }
  }

  function hideVirtualCursor() {
    if (!cursorVisible) return;
    cursorVisible = false;
    const el = document.getElementById('virtual-cursor');
    if (el) el.classList.add('hidden');
  }

  function showVirtualCursor() {
    const el = document.getElementById('virtual-cursor');
    if (!el) return;
    if (!cursorVisible) {
      cursorVisible = true;
      gpFocusActive = false;
      clearFocusRing();
      document.body.classList.remove('gp-zone-webview');
      el.classList.remove('hidden');
    }
    el.style.left = `${Math.round(cursorX)}px`;
    el.style.top = `${Math.round(cursorY)}px`;
  }

  function setFocusEl(el, list) {
    if (focusedEl && focusedEl !== el) {
      focusedEl.classList.remove('gp-focused');
    }
    focusedEl = el || null;
    if (focusedEl) {
      focusedKey = elementKey(focusedEl);
      if (Array.isArray(list)) {
        const idx = list.indexOf(focusedEl);
        if (idx >= 0) focusedIndex = idx;
      }
      focusedEl.classList.add('gp-focused');
      try {
        focusedEl.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      } catch {}
    }
  }

  function restoreOrSyncFocus(forceActivate = false) {
    if (forceActivate) {
      gpFocusActive = true;
      hideVirtualCursor();
    }
    if (!gpFocusActive) {
      clearFocusRing();
      document.body.classList.remove('gp-zone-webview');
      return;
    }
    const overlay = getActiveOverlay();
    if (!overlay && zone === 'webview') {
      clearFocusRing();
      document.body.classList.add('gp-zone-webview');
      return;
    }
    document.body.classList.remove('gp-zone-webview');
    const list = getFocusableElements(overlay);
    if (list.length === 0) {
      clearFocusRing();
      return;
    }
    if (focusedEl && list.includes(focusedEl)) {
      return;
    }
    if (focusedKey) {
      const byKey = list.find((item) => elementKey(item) === focusedKey);
      if (byKey) {
        setFocusEl(byKey, list);
        return;
      }
    }
    const clampedIdx = Math.max(0, Math.min(list.length - 1, focusedIndex));
    setFocusEl(list[clampedIdx], list);
  }

  function moveFocus(delta) {
    gpFocusActive = true;
    hideVirtualCursor();
    const overlay = getActiveOverlay();
    const list = getFocusableElements(overlay);
    if (list.length === 0) return;
    let idx = focusedEl ? list.indexOf(focusedEl) : -1;
    if (idx === -1 && focusedKey) {
      idx = list.findIndex((item) => elementKey(item) === focusedKey);
    }
    if (idx === -1) {
      idx = Math.max(0, Math.min(list.length - 1, focusedIndex));
    }
    const nextIdx = (idx + delta + list.length) % list.length;
    setFocusEl(list[nextIdx], list);
  }

  function updateGamepadBar() {
    const bar = document.getElementById('gamepad-bar');
    if (!bar) return;
    const show = barVisible && !barUserHidden;
    bar.classList.toggle('hidden', !show);
    document.body.classList.toggle('has-gamepad-bar', show);
  }

  function enableTouchMode() {
    if (!document.body.classList.contains('touch-mode')) {
      document.body.classList.add('touch-mode');
    }
  }

  function getActiveServiceId() {
    const st = opts && opts.getState ? opts.getState() : null;
    return (st && st.activeService) || '';
  }

  function getActiveWebviewRectAt(x, y) {
    if (getActiveOverlay()) return null;
    const wv = document.querySelector ? document.querySelector('.service-webview-wrap.active webview') : null;
    if (!wv || typeof wv.getBoundingClientRect !== 'function') return null;
    const r = wv.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return null;
    if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) {
      return { left: r.left, top: r.top, width: r.width, height: r.height };
    }
    return null;
  }

  function clearWebviewNavFocus() {
    const svc = getActiveServiceId();
    if (svc && window.commhubShell.webviewNav) {
      Promise.resolve(window.commhubShell.webviewNav({ serviceId: svc, op: 'clear' })).catch(() => {});
    }
  }

  function cycleService(dir) {
    const st = opts && opts.getState ? opts.getState() : null;
    if (!st || !Array.isArray(st.services)) return;
    const enabled = st.services.filter((s) => s.enabled);
    if (enabled.length < 2) return;
    clearWebviewNavFocus();
    const curIdx = enabled.findIndex((s) => s.id === st.activeService);
    const nextIdx = curIdx === -1 ? 0 : (curIdx + dir + enabled.length) % enabled.length;
    window.commhubShell.switchService(enabled[nextIdx].id);
    if (opts && opts.showToast) {
      opts.showToast(enabled[nextIdx].name);
    }
  }

  function isShellTextInputFocused() {
    const el = document.activeElement;
    if (!el || el === document.body || el === document.documentElement) return false;
    if (el.disabled || el.readOnly) return false;
    const tag = String(el.tagName || '').toUpperCase();
    if (tag === 'TEXTAREA') return true;
    if (tag === 'INPUT') {
      const type = String(el.type || 'text').toLowerCase();
      return ![
        'checkbox', 'radio', 'button', 'submit', 'reset',
        'file', 'range', 'color', 'hidden', 'image',
        'time', 'date', 'datetime-local', 'month', 'week'
      ].includes(type);
    }
    return Boolean(el.isContentEditable);
  }

  function activateFocused() {
    if (cursorVisible && window.commhubShell.virtualMouse) {
      lastSyntheticMoveTs = performance.now();
      window.commhubShell.virtualMouse({
        action: 'click',
        x: cursorX,
        y: cursorY,
        serviceId: getActiveServiceId(),
        targetWebviewRect: getActiveWebviewRectAt(cursorX, cursorY)
      });
      return;
    }
    const overlay = getActiveOverlay();
    if (!overlay && zone === 'webview' && gpFocusActive) {
      const svc = getActiveServiceId();
      if (svc && window.commhubShell.webviewNav) {
        Promise.resolve(window.commhubShell.webviewNav({ serviceId: svc, op: 'activate' })).catch(() => {});
      } else if (svc && window.commhubShell.webviewKey) {
        window.commhubShell.webviewKey({ serviceId: svc, keyCode: 'Return' });
      }
      return;
    }
    if (!gpFocusActive || !focusedEl) {
      restoreOrSyncFocus(true);
      return;
    }
    const tag = String(focusedEl.tagName || '').toUpperCase();
    if (tag === 'INPUT') {
      const type = String(focusedEl.type || '').toLowerCase();
      if (type === 'checkbox' || type === 'radio') {
        focusedEl.click();
      } else {
        focusedEl.focus();
      }
      return;
    }
    focusedEl.click();
  }

  function handleBackButton() {
    const overlay = getActiveOverlay();
    if (overlay) {
      if (opts && opts.closeOverlays) opts.closeOverlays();
      zone = 'sidebar';
      focusedEl = null;
      focusedKey = '';
      focusedIndex = 0;
      setTimeout(() => restoreOrSyncFocus(false), 40);
      return;
    }
    const svc = getActiveServiceId();
    if (zone === 'webview' && svc && window.commhubShell.webviewNav) {
      Promise.resolve(window.commhubShell.webviewNav({ serviceId: svc, op: 'back' }))
        .then((res) => {
          if (res && res.closedModal) return;
          if (window.commhubShell.goBack) {
            return Promise.resolve(window.commhubShell.goBack(svc)).then((wentBack) => {
              if (!wentBack) {
                clearWebviewNavFocus();
                zone = 'sidebar';
                restoreOrSyncFocus(true);
              }
            });
          }
          clearWebviewNavFocus();
          zone = 'sidebar';
          restoreOrSyncFocus(true);
        })
        .catch(() => {
          zone = 'sidebar';
          restoreOrSyncFocus(true);
        });
      return;
    }
    if (svc && window.commhubShell.goBack) {
      window.commhubShell.goBack(svc);
    }
  }

  function handleDir(dir, now) {
    const key = `dir_${dir}`;
    const state = repeatTimers[key];
    if (state && now < state) return;
    repeatTimers[key] = now + (state ? REPEAT_INTERVAL_MS : REPEAT_INITIAL_MS);

    const overlay = getActiveOverlay();
    if (overlay) {
      if (dir === 'up' || dir === 'left') moveFocus(-1);
      else if (dir === 'down' || dir === 'right') moveFocus(1);
      return;
    }

    if (zone === 'sidebar') {
      if (dir === 'up') moveFocus(-1);
      else if (dir === 'down') moveFocus(1);
      else if (dir === 'right') {
        gpFocusActive = true;
        zone = 'webview';
        restoreOrSyncFocus(false);
        const svc = getActiveServiceId();
        if (svc && window.commhubShell.webviewNav) {
          Promise.resolve(window.commhubShell.webviewNav({ serviceId: svc, op: 'enter' })).catch(() => {});
        }
      }
    } else {
      const svc = getActiveServiceId();
      if (svc && window.commhubShell.webviewNav) {
        if (webviewNavBusy) return;
        webviewNavBusy = true;
        Promise.resolve(window.commhubShell.webviewNav({ serviceId: svc, op: 'move', dir }))
          .then((res) => {
            if (dir === 'left' && res && res.escapedLeft) {
              zone = 'sidebar';
              restoreOrSyncFocus(true);
            }
          })
          .catch(() => {})
          .finally(() => {
            webviewNavBusy = false;
          });
      } else if (dir === 'left') {
        zone = 'sidebar';
        restoreOrSyncFocus(true);
      } else if (dir === 'up' && svc && window.commhubShell.webviewKey) {
        window.commhubShell.webviewKey({ serviceId: svc, keyCode: 'Up' });
      } else if (dir === 'down' && svc && window.commhubShell.webviewKey) {
        window.commhubShell.webviewKey({ serviceId: svc, keyCode: 'Down' });
      }
    }
  }

  function scrollActive(deltaY, now) {
    if (now - lastScrollTs < 40) return;
    lastScrollTs = now;
    if (cursorVisible && window.commhubShell.virtualMouse) {
      window.commhubShell.virtualMouse({
        action: 'wheel',
        x: cursorX,
        y: cursorY,
        deltaY: Math.round(-deltaY * 2.5),
        serviceId: getActiveServiceId(),
        targetWebviewRect: getActiveWebviewRectAt(cursorX, cursorY)
      });
      return;
    }
    const overlay = getActiveOverlay();
    if (overlay) {
      const scrollable =
        overlay.querySelector('.modal-body') ||
        overlay.querySelector('.drawer-list:not(.hidden)') ||
        overlay;
      scrollable.scrollTop += deltaY;
      return;
    }
    const svc = getActiveServiceId();
    if (zone === 'webview' && svc && window.commhubShell.webviewNav) {
      Promise.resolve(window.commhubShell.webviewNav({ serviceId: svc, op: 'scroll', deltaY })).catch(() => {});
      return;
    }
    if (svc && window.commhubShell.webviewScroll) {
      window.commhubShell.webviewScroll({
        serviceId: svc,
        deltaX: 0,
        deltaY: Math.round(-deltaY * 2.5)
      });
    }
  }

  function isWindowInteractive() {
    if (document.hidden) return false;
    if (opts && typeof opts.getState === 'function') {
      const st = opts.getState();
      if (st && typeof st.windowVisible === 'boolean' && typeof st.windowFocused === 'boolean') {
        return Boolean(st.windowVisible && st.windowFocused);
      }
    }
    if (typeof document.hasFocus === 'function' && !document.hasFocus()) return false;
    return true;
  }

  function snapshotCurrentButtons() {
    try {
      if (!navigator.getGamepads) {
        prevButtons = [];
        return;
      }
      const pads = Array.from(navigator.getGamepads() || []).filter(Boolean);
      if (pads.length === 0 || !pads[0] || !Array.isArray(pads[0].buttons)) {
        prevButtons = [];
        return;
      }
      prevButtons = pads[0].buttons.map((b) => Boolean(b && b.pressed));
    } catch {
      prevButtons = [];
    }
  }

  function stopPolling() {
    if (rafId !== null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
    repeatTimers = {};
    snapshotCurrentButtons();
  }

  function startPolling() {
    if (rafId !== null || !isWindowInteractive()) return;
    snapshotCurrentButtons();
    rafId = requestAnimationFrame(pollGamepads);
  }

  function syncPolling() {
    if (isWindowInteractive()) {
      startPolling();
    } else {
      stopPolling();
    }
  }

  function pollGamepads() {
    if (!isWindowInteractive()) {
      stopPolling();
      return;
    }
    rafId = requestAnimationFrame(pollGamepads);
    if (!navigator.getGamepads) return;
    const pads = Array.from(navigator.getGamepads() || []).filter(Boolean);
    if (pads.length === 0) return;

    if (!barVisible) {
      barVisible = true;
      updateGamepadBar();
    }

    const gp = pads[0];
    const now = performance.now();
    const btns = gp.buttons || [];
    const pressed = (i) => Boolean(btns[i] && btns[i].pressed);
    const justPressed = (i) => pressed(i) && !prevButtons[i];

    // LB / RB: switch apps
    if (justPressed(4)) cycleService(-1);
    if (justPressed(5)) cycleService(1);

    // Y: toggle Notifications & Chats drawer
    if (justPressed(3) && opts && opts.toggleDrawer) {
      clearWebviewNavFocus();
      opts.toggleDrawer();
      zone = 'sidebar';
      focusedEl = null;
      focusedKey = '';
      focusedIndex = 0;
      setTimeout(() => restoreOrSyncFocus(true), 40);
    }

    // X: open Steam virtual keyboard ONLY when a text input is actively focused
    if (justPressed(2)) {
      if (isShellTextInputFocused()) {
        if (window.commhubShell.openVirtualKeyboard) {
          window.commhubShell.openVirtualKeyboard({ manual: false });
        }
      } else if (!getActiveOverlay() && window.commhubShell.isTextInputFocused) {
        const svc = getActiveServiceId();
        Promise.resolve(window.commhubShell.isTextInputFocused(svc))
          .then((isFocused) => {
            if (isFocused && window.commhubShell.openVirtualKeyboard) {
              window.commhubShell.openVirtualKeyboard({ manual: false });
            }
          })
          .catch(() => {});
      }
    }

    // Start: toggle settings modal
    if (justPressed(9) && opts && opts.toggleSettings) {
      clearWebviewNavFocus();
      opts.toggleSettings();
      focusedEl = null;
      focusedKey = '';
      focusedIndex = 0;
      setTimeout(() => restoreOrSyncFocus(true), 40);
    }

    // Select: toggle hint bar
    if (justPressed(8)) {
      barUserHidden = !barUserHidden;
      updateGamepadBar();
    }

    // B: close overlay / go back
    if (justPressed(1)) handleBackButton();

    // A: activate focused item or click under virtual cursor
    if (justPressed(0)) activateFocused();

    // Right Stick: laptop-style virtual touchpad cursor
    const rx = gp.axes && gp.axes.length > 2 ? gp.axes[2] : 0;
    const ry = gp.axes && gp.axes.length > 3 ? gp.axes[3] : 0;
    if (Math.abs(rx) > CURSOR_DEADZONE || Math.abs(ry) > CURSOR_DEADZONE) {
      const nx = Math.abs(rx) > CURSOR_DEADZONE ? rx : 0;
      const ny = Math.abs(ry) > CURSOR_DEADZONE ? ry : 0;
      cursorX = Math.max(2, Math.min(window.innerWidth - 2, cursorX + nx * CURSOR_SPEED));
      cursorY = Math.max(2, Math.min(window.innerHeight - 2, cursorY + ny * CURSOR_SPEED));
      showVirtualCursor();
      if (now - lastCursorMoveTs >= 16 && window.commhubShell.virtualMouse) {
        lastCursorMoveTs = now;
        lastSyntheticMoveTs = now;
        window.commhubShell.virtualMouse({
          action: 'move',
          x: cursorX,
          y: cursorY,
          serviceId: getActiveServiceId(),
          targetWebviewRect: getActiveWebviewRectAt(cursorX, cursorY)
        });
      }
    }

    // Left Stick Y scrolls smoothly like two-finger touchpad when virtual cursor is active
    const axX = gp.axes && gp.axes.length > 0 ? gp.axes[0] : 0;
    const axY = gp.axes && gp.axes.length > 1 ? gp.axes[1] : 0;
    const overlay = getActiveOverlay();

    if (cursorVisible && !overlay && Math.abs(axY) > SCROLL_DEADZONE) {
      scrollActive(axY * 22, now);
    }

    // D-Pad always navigates menus cleanly (Left Stick X/Y navigates only when virtual cursor is hidden)
    const up = pressed(12) || (!cursorVisible && axY < -STICK_DEADZONE);
    const down = pressed(13) || (!cursorVisible && axY > STICK_DEADZONE);
    const left = pressed(14) || (!cursorVisible && axX < -STICK_DEADZONE);
    const right = pressed(15) || (!cursorVisible && axX > STICK_DEADZONE);

    if (up) handleDir('up', now); else delete repeatTimers.dir_up;
    if (down) handleDir('down', now); else delete repeatTimers.dir_down;
    if (left) handleDir('left', now); else delete repeatTimers.dir_left;
    if (right) handleDir('right', now); else delete repeatTimers.dir_right;

    // RT / R3 = Left Click when cursor visible (otherwise scroll down); LT = Right Click (otherwise scroll up)
    if (justPressed(7) || justPressed(11)) {
      if (cursorVisible && window.commhubShell.virtualMouse) {
        lastSyntheticMoveTs = now;
        window.commhubShell.virtualMouse({
          action: 'click',
          x: cursorX,
          y: cursorY,
          serviceId: getActiveServiceId(),
          targetWebviewRect: getActiveWebviewRectAt(cursorX, cursorY)
        });
      } else if (justPressed(7)) {
        scrollActive(140, now);
      }
    }
    if (justPressed(6)) {
      if (cursorVisible && window.commhubShell.virtualMouse) {
        lastSyntheticMoveTs = now;
        window.commhubShell.virtualMouse({
          action: 'right-click',
          x: cursorX,
          y: cursorY,
          serviceId: getActiveServiceId(),
          targetWebviewRect: getActiveWebviewRectAt(cursorX, cursorY)
        });
      } else {
        scrollActive(-140, now);
      }
    }

    prevButtons = btns.map((b) => Boolean(b && b.pressed));
  }

  function setupPointerAndTouch() {
    const onRealPointer = () => {
      if (performance.now() - lastSyntheticMoveTs < 120) return;
      gpFocusActive = false;
      clearFocusRing();
      clearWebviewNavFocus();
      document.body.classList.remove('gp-zone-webview');
      hideVirtualCursor();
    };
    window.addEventListener('mousemove', onRealPointer, { passive: true });
    window.addEventListener('touchstart', () => {
      enableTouchMode();
      onRealPointer();
    }, { passive: true });
    window.addEventListener('pointerdown', (e) => {
      if (e && e.pointerType === 'touch') {
        enableTouchMode();
        onRealPointer();
      }
    }, { passive: true });

    const drawer = document.getElementById('drawer');
    if (drawer) {
      let sx = 0;
      let sy = 0;
      drawer.addEventListener('touchstart', (e) => {
        if (!e.touches || e.touches.length !== 1) return;
        sx = e.touches[0].clientX;
        sy = e.touches[0].clientY;
      }, { passive: true });
      drawer.addEventListener('touchend', (e) => {
        if (!e.changedTouches || e.changedTouches.length !== 1) return;
        const dx = e.changedTouches[0].clientX - sx;
        const dy = e.changedTouches[0].clientY - sy;
        if (dx > 70 && Math.abs(dy) < 55 && !drawer.classList.contains('hidden')) {
          if (opts && opts.closeOverlays) opts.closeOverlays();
        }
      }, { passive: true });
    }
  }

  window.commhubGamepad = {
    init(config) {
      if (initialized) return;
      initialized = true;
      opts = config || {};
      cursorX = Math.round(window.innerWidth / 2);
      cursorY = Math.round(window.innerHeight / 2);

      if (opts.isForegroundApp || opts.isLowPower) {
        enableTouchMode();
      }
      if (opts.isForegroundApp) {
        barVisible = true;
        updateGamepadBar();
      }

      setupPointerAndTouch();

      window.addEventListener('focus', syncPolling);
      window.addEventListener('blur', syncPolling);
      document.addEventListener('visibilitychange', syncPolling);

      window.addEventListener('gamepadconnected', () => {
        barVisible = true;
        updateGamepadBar();
        syncPolling();
      });
      window.addEventListener('gamepaddisconnected', () => {
        const pads = navigator.getGamepads ? Array.from(navigator.getGamepads() || []).filter(Boolean) : [];
        if (pads.length === 0 && !opts.isForegroundApp) {
          barVisible = false;
          updateGamepadBar();
          gpFocusActive = false;
          clearFocusRing();
          hideVirtualCursor();
        }
      });

      syncPolling();
    },
    onDomUpdated() {
      syncPolling();
      if (gpFocusActive) {
        restoreOrSyncFocus(false);
      }
    }
  };
})();
