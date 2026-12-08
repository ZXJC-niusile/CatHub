// CatHub Video Speed Controller (Trusted-Types safe, zero innerHTML)
// 1. Deeply discovers <video> & <bwp-video> (including open Shadow DOM).
// 2. Supplements native speed menus (Bilibili, YouTube, X) with missing presets (2.25x–5x).
// 3. Embeds speed buttons in bottom toolbars (X tweet bottom bar, Bilibili/YouTube control bar, generic video bottom bar).
// 4. Coordinates with MAIN-world playbackRate hijack to prevent players from resetting >2x speeds.

(() => {
  if (window.__CATHUB_SPEED_CONTROLLER_LOADED__) return;
  window.__CATHUB_SPEED_CONTROLLER_LOADED__ = true;

  const STANDARD_SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];
  const HIGH_SPEEDS = [2.25, 2.5, 2.75, 3, 3.5, 3.75, 4, 4.5, 4.75, 5];
  const ALL_SPEEDS = [...STANDARD_SPEEDS, ...HIGH_SPEEDS];

  const HOST = location.hostname;
  const IS_YT = HOST.includes('youtube.com');
  const IS_BILI = HOST.includes('bilibili.com');
  const IS_BILI_LIVE = HOST === 'live.bilibili.com';
  const IS_X = HOST.includes('x.com') || HOST.includes('twitter.com');
  const IS_DOUYIN = HOST.includes('douyin.com');

  let settings = {
    speedEnabled: true,
    rememberSpeed: false,
    lastSpeed: 1,
    shortcutsEnabled: true
  };

  let ytIsLiveFromHook = false;

  window.addEventListener('message', (event) => {
    if (event.source !== window || !event.data || event.data.source !== 'CATHUB_MAIN_HOOK') return;
    if (event.data.type === 'YT_MEDIA' && event.data.payload) {
      ytIsLiveFromHook = Boolean(event.data.payload.isLive);
      if (ytIsLiveFromHook) removeNativeYouTubeControls();
    }
  });

  chrome.storage.local.get(['cathub_settings', 'cathub_plugins'], (res) => {
    if (res && res.cathub_settings) {
      settings = { ...settings, ...res.cathub_settings };
    }
    if (res?.cathub_plugins && typeof res.cathub_plugins.speed === 'boolean') {
      settings.speedEnabled = res.cathub_plugins.speed;
    }
    if (settings.speedEnabled) activateSpeedPlugin();
    else teardownSpeedPlugin();
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    let nextEnabled = settings.speedEnabled;
    if (changes.cathub_settings?.newValue) {
      settings = { ...settings, ...changes.cathub_settings.newValue };
      nextEnabled = settings.speedEnabled;
    }
    if (changes.cathub_plugins?.newValue && typeof changes.cathub_plugins.newValue.speed === 'boolean') {
      nextEnabled = changes.cathub_plugins.newValue.speed;
      settings.speedEnabled = nextEnabled;
    }
    if (nextEnabled) activateSpeedPlugin();
    else teardownSpeedPlugin();
  });

  // -------------------- Deep Video Discovery (including Shadow DOM & Bilibili bwp-video) --------------------
  function findAllVideos(root = document, out = []) {
    if (!root || !root.querySelectorAll) return out;
    try {
      root.querySelectorAll('video, bwp-video').forEach((v) => out.push(v));
      const elements = root.querySelectorAll('*');
      for (let i = 0; i < elements.length; i++) {
        if (elements[i].shadowRoot) {
          findAllVideos(elements[i].shadowRoot, out);
        }
      }
    } catch {
      // ignore
    }
    return out;
  }

  window.__CATHUB_FIND_ALL_VIDEOS__ = findAllVideos;

  // -------------------- Toast & Formatting --------------------
  let toastTimer = null;
  function showToast(text) {
    const mount = document.fullscreenElement || document.body || document.documentElement;
    if (!mount) return;
    let el = document.getElementById('cathub-speed-toast');
    if (!el) {
      el = document.createElement('div');
      el.id = 'cathub-speed-toast';
      el.className = 'cathub-toast';
      mount.appendChild(el);
    } else if (el.parentElement !== mount) {
      mount.appendChild(el);
    }
    el.textContent = text;
    el.style.display = 'block';
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      if (el) el.style.display = 'none';
    }, 1200);
  }

  function formatSpeed(rate) {
    const num = Number(rate);
    if (!Number.isFinite(num)) return '1x';
    return `${parseFloat(num.toFixed(2))}x`;
  }

  function isLiveVideo(video) {
    if (!video) return true;
    if (IS_BILI_LIVE) return true;
    if (document.querySelector('.bilibili-live-player')) return true;

    if (IS_YT) {
      if (ytIsLiveFromHook) return true;
      const player = video.closest?.('.html5-video-player');
      if (player && player.classList.contains('ytp-live')) return true;
      const liveBadge = document.querySelector('.ytp-live-badge');
      if (liveBadge && liveBadge.offsetParent !== null && !liveBadge.hasAttribute('disabled')) {
        return true;
      }
    }

    if (IS_X) {
      const container = video.closest?.('[data-testid="videoPlayer"], [data-testid="videoComponent"], article');
      if (container && container.querySelector('[data-testid="live-badge"], [aria-label*="LIVE"]')) {
        return true;
      }
    }

    if (video.readyState >= 1 && video.duration === Infinity) return true;
    return false;
  }

  function applySpeedToVideo(video, rate, showFeedback = true) {
    const clamped = Math.max(0.25, Math.min(16, Number(rate)));
    if (!Number.isFinite(clamped)) return false;

    if (video && !isLiveVideo(video)) {
      video.__cathubTargetRate = clamped;
      video.__cathubLastSetAt = Date.now();
      try {
        video.playbackRate = clamped;
      } catch {
        // ignore
      }
    }

    // Also command MAIN-world hijack to enforce rate on all tracked videos, closed Shadow DOM, & Bilibili player
    try {
      window.postMessage({ source: 'CATHUB_ISOLATED', type: 'SET_SPEED', rate: clamped }, '*');
    } catch {
      // ignore
    }

    settings.lastSpeed = clamped;
    updateAllSpeedBadges(video, clamped);
    if (showFeedback) showToast(`⚡ CatHub 倍速: ${formatSpeed(clamped)}`);
    return true;
  }

  function bindVideoListeners(video) {
    if (!video || video.__cathubBound) return;
    video.__cathubBound = true;

    video.addEventListener('ratechange', () => {
      if (isLiveVideo(video)) return;
      const target = video.__cathubTargetRate;
      const elapsed = Date.now() - (video.__cathubLastSetAt || 0);
      if (target && target > 2 && Math.abs(video.playbackRate - target) > 0.01 && elapsed < 2000) {
        video.playbackRate = target;
        return;
      }
      updateAllSpeedBadges(video, video.playbackRate);
    });

    video.addEventListener('loadedmetadata', () => {
      if (isLiveVideo(video)) {
        if (video.__cathubBottomBar) {
          video.__cathubBottomBar.remove();
          video.__cathubBottomBar = null;
        }
        return;
      }
      if (settings.rememberSpeed && settings.lastSpeed && settings.lastSpeed !== 1) {
        applySpeedToVideo(video, settings.lastSpeed, false);
      }
    });
  }

  // -------------------- Shared Fixed-Position Speed Menu (Never Clipped by overflow:hidden) --------------------
  let sharedMenu = null;
  let sharedMenuCtx = null;

  function ensureSharedMenu() {
    const mount = document.fullscreenElement || document.body || document.documentElement;
    if (!mount) return null;

    if (!sharedMenu) {
      const menu = document.createElement('div');
      menu.id = 'cathub-shared-speed-menu';
      menu.className = 'cathub-speed-menu';

      const header = document.createElement('div');
      header.className = 'cathub-speed-menu-header';

      const title = document.createElement('span');
      title.className = 'cathub-speed-menu-title';
      title.textContent = '⚡ CatHub 倍速';

      const resetBtn = document.createElement('button');
      resetBtn.type = 'button';
      resetBtn.className = 'cathub-speed-reset-btn';
      resetBtn.textContent = '重置 1x';
      resetBtn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const v = sharedMenuCtx?.getVideo?.();
        applySpeedToVideo(v, 1);
        sharedMenuCtx?.onSelect?.(1);
        closeSharedMenu();
      });

      header.appendChild(title);
      header.appendChild(resetBtn);
      menu.appendChild(header);

      const highLabel = document.createElement('div');
      highLabel.className = 'cathub-speed-section-label';
      highLabel.textContent = '高速倍速 (2.25x – 5x)';
      menu.appendChild(highLabel);

      const highGrid = document.createElement('div');
      highGrid.className = 'cathub-speed-grid';
      for (const s of HIGH_SPEEDS) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'cathub-speed-item cathub-high';
        btn.dataset.speed = String(s);
        btn.textContent = `${s}x`;
        btn.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          const v = sharedMenuCtx?.getVideo?.();
          applySpeedToVideo(v, s);
          sharedMenuCtx?.onSelect?.(s);
          closeSharedMenu();
        });
        highGrid.appendChild(btn);
      }
      menu.appendChild(highGrid);

      const stdLabel = document.createElement('div');
      stdLabel.className = 'cathub-speed-section-label';
      stdLabel.textContent = '常规倍速 (0.5x – 2x)';
      menu.appendChild(stdLabel);

      const stdGrid = document.createElement('div');
      stdGrid.className = 'cathub-speed-grid';
      for (const s of STANDARD_SPEEDS) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'cathub-speed-item';
        btn.dataset.speed = String(s);
        btn.textContent = `${s}x`;
        btn.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          const v = sharedMenuCtx?.getVideo?.();
          applySpeedToVideo(v, s);
          sharedMenuCtx?.onSelect?.(s);
          closeSharedMenu();
        });
        stdGrid.appendChild(btn);
      }
      menu.appendChild(stdGrid);

      menu.addEventListener('click', (e) => e.stopPropagation());
      menu.addEventListener('mousedown', (e) => e.stopPropagation());
      sharedMenu = menu;
    }

    if (sharedMenu.parentElement !== mount) {
      mount.appendChild(sharedMenu);
    }
    return sharedMenu;
  }

  function closeSharedMenu() {
    if (sharedMenu) sharedMenu.classList.remove('cathub-open');
    document.querySelectorAll('.cathub-bottom-bar.cathub-pinned').forEach((b) => b.classList.remove('cathub-pinned'));
    sharedMenuCtx = null;
  }

  function toggleSharedMenu(anchorEl, getVideo, onSelect) {
    const menu = ensureSharedMenu();
    if (!menu) return;

    const isSame = sharedMenuCtx?.anchorEl === anchorEl && menu.classList.contains('cathub-open');
    if (isSame) {
      closeSharedMenu();
      return;
    }

    sharedMenuCtx = { anchorEl, getVideo, onSelect };
    const v = getVideo?.();
    const curRate = v?.playbackRate || 1;
    menu.querySelectorAll('.cathub-speed-item').forEach((el) => {
      const val = parseFloat(el.dataset.speed);
      el.classList.toggle('cathub-active', Math.abs(val - curRate) < 0.01);
    });

    menu.classList.add('cathub-open');
    const rect = anchorEl.getBoundingClientRect();
    const menuW = 248;
    const menuH = menu.offsetHeight || 220;

    let left = rect.right - menuW;
    if (left < 8) left = Math.max(8, rect.left);
    if (left + menuW > window.innerWidth - 8) left = window.innerWidth - menuW - 8;

    let top = rect.top - menuH - 8;
    if (top < 8) top = Math.min(window.innerHeight - menuH - 8, rect.bottom + 8);

    menu.style.left = `${Math.round(left)}px`;
    menu.style.top = `${Math.round(top)}px`;
  }

  document.addEventListener('click', () => closeSharedMenu());

  function updateAllSpeedBadges(video, rate) {
    const label = formatSpeed(rate);
    document.querySelectorAll('.cathub-speed-label-text').forEach((el) => {
      if (!video || !el.__cathubVideo || el.__cathubVideo === video) {
        el.textContent = label;
        const xBtn = el.closest('.cathub-x-speed-btn');
        if (xBtn) xBtn.classList.toggle('cathub-speed-active', Math.abs(rate - 1) > 0.01);
      }
    });
    if (IS_BILI) {
      const biliResult = document.querySelector('.bpx-player-ctrl-playbackrate-result');
      if (biliResult) {
        biliResult.textContent = Math.abs(rate - 1) < 0.01 ? '倍速' : label;
      }
      document.querySelectorAll('.bpx-player-ctrl-playbackrate-menu-item').forEach((li) => {
        const val = parseFloat(li.getAttribute('data-value') || li.textContent);
        if (Number.isFinite(val)) {
          li.classList.toggle('bpx-state-active', Math.abs(val - rate) < 0.01);
        }
      });
    }
  }

  // -------------------- 1. Bilibili: Supplement Native Speed Menu + Bottom Control Bar --------------------
  function patchBilibiliNativeSpeedMenu(video) {
    const menuUl = document.querySelector('.bpx-player-ctrl-playbackrate-menu');
    if (!menuUl) return;

    const existingValues = new Set();
    menuUl.querySelectorAll('li').forEach((li) => {
      const val = parseFloat(li.getAttribute('data-value') || li.textContent);
      if (Number.isFinite(val)) existingValues.add(val);
    });

    const missingDesc = HIGH_SPEEDS.filter((s) => !existingValues.has(s)).sort((a, b) => b - a);
    if (missingDesc.length === 0) return;

    menuUl.classList.add('cathub-bili-patched');
    const firstChild = menuUl.firstChild;

    for (const speed of missingDesc) {
      const li = document.createElement('li');
      li.className = 'bpx-player-ctrl-playbackrate-menu-item cathub-native-rate-item';
      li.setAttribute('data-value', String(speed));
      li.textContent = `${speed}x`;
      li.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const v = findAllVideos(document.querySelector('.bpx-player-container') || document)[0] || video;
        applySpeedToVideo(v, speed);
      });
      menuUl.insertBefore(li, firstChild);
    }
  }

  function injectBilibiliPlayer() {
    if (IS_BILI_LIVE) return;
    const container = document.querySelector('.bpx-player-container') || document.querySelector('#bilibili-player');
    const video = container ? findAllVideos(container)[0] : findAllVideos(document)[0];
    if (!container || !video) return;

    bindVideoListeners(video);
    if (isLiveVideo(video)) return;

    patchBilibiliNativeSpeedMenu(video);

    const rightBar = container.querySelector('.bpx-player-ctrl-bottom-right');
    if (!rightBar || rightBar.querySelector('.cathub-bili-btn')) return;

    const btn = document.createElement('div');
    btn.className = 'bpx-player-ctrl-btn cathub-bili-btn';
    btn.title = 'CatHub 快捷倍速 (已补全原生倍速菜单，右键重置 1x)';

    const pill = document.createElement('span');
    pill.className = 'cathub-badge-pill cathub-speed-label-text';
    pill.textContent = formatSpeed(video.playbackRate || 1);
    pill.__cathubVideo = video;
    btn.appendChild(pill);

    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      toggleSharedMenu(
        btn,
        () => findAllVideos(document.querySelector('.bpx-player-container') || document)[0] || video,
        (rate) => { pill.textContent = formatSpeed(rate); }
      );
    });

    btn.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const v = findAllVideos(document.querySelector('.bpx-player-container') || document)[0] || video;
      applySpeedToVideo(v, 1);
      closeSharedMenu();
    });

    const nativeRateBtn = rightBar.querySelector('.bpx-player-ctrl-playbackrate');
    if (nativeRateBtn && nativeRateBtn.parentElement === rightBar) {
      rightBar.insertBefore(btn, nativeRateBtn);
    } else {
      rightBar.insertBefore(btn, rightBar.firstChild);
    }
  }

  // -------------------- 2. YouTube: Supplement Native Playback Speed Menu + Bottom Control Bar --------------------
  function removeNativeYouTubeControls() {
    document.querySelectorAll('.cathub-yt-btn').forEach((el) => el.remove());
  }

  function patchYouTubeNativeSpeedMenu(video) {
    const panel = document.querySelector('.ytp-settings-menu .ytp-panel');
    if (!panel) return;
    const titleEl = panel.querySelector('.ytp-panel-title');
    const titleText = (titleEl?.textContent || '').trim().toLowerCase();
    const isSpeedPanel =
      titleText.includes('speed') ||
      titleText.includes('速度') ||
      titleText.includes('倍速');
    if (!isSpeedPanel) return;

    const menuList = panel.querySelector('.ytp-panel-menu');
    if (!menuList) return;

    const existingValues = new Set();
    menuList.querySelectorAll('.ytp-menuitem-label').forEach((lbl) => {
      const txt = lbl.textContent.trim();
      if (txt === 'Normal' || txt === '正常') existingValues.add(1);
      const num = parseFloat(txt);
      if (Number.isFinite(num)) existingValues.add(num);
    });

    const missing = HIGH_SPEEDS.filter((s) => !existingValues.has(s));
    if (missing.length === 0) return;

    for (const speed of missing) {
      const item = document.createElement('div');
      item.className = 'ytp-menuitem cathub-yt-native-rate-item';
      item.setAttribute('role', 'menuitemradio');
      item.setAttribute('tabindex', '0');
      item.setAttribute('aria-checked', String(Math.abs((video.playbackRate || 1) - speed) < 0.01));

      // Trusted-Types safe DOM construction (no innerHTML!)
      const lblDiv = document.createElement('div');
      lblDiv.className = 'ytp-menuitem-label';
      lblDiv.textContent = String(speed);
      item.appendChild(lblDiv);

      item.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const v = document.querySelector('.html5-video-player video.html5-main-video') || video;
        applySpeedToVideo(v, speed);
        menuList.querySelectorAll('.ytp-menuitem').forEach((m) => m.setAttribute('aria-checked', 'false'));
        item.setAttribute('aria-checked', 'true');
      });
      menuList.appendChild(item);
    }
  }

  function injectYouTubePlayer() {
    const player = document.querySelector('.html5-video-player');
    const video = player?.querySelector('video.html5-main-video') || document.querySelector('video');
    if (!player || !video) return;

    bindVideoListeners(video);
    if (isLiveVideo(video)) {
      removeNativeYouTubeControls();
      return;
    }

    patchYouTubeNativeSpeedMenu(video);

    const rightControls = player.querySelector('.ytp-right-controls');
    if (!rightControls || rightControls.querySelector('.cathub-yt-btn')) return;

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'ytp-button cathub-yt-btn';
    btn.title = 'CatHub 原生倍速控制 (点击选择 / 右键重置 1x)';

    const pill = document.createElement('span');
    pill.className = 'cathub-badge-pill cathub-speed-label-text';
    pill.textContent = formatSpeed(video.playbackRate || 1);
    pill.__cathubVideo = video;
    btn.appendChild(pill);

    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      toggleSharedMenu(
        btn,
        () => document.querySelector('.html5-video-player video.html5-main-video') || video,
        (rate) => { pill.textContent = formatSpeed(rate); }
      );
    });

    btn.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const v = document.querySelector('.html5-video-player video.html5-main-video') || video;
      applySpeedToVideo(v, 1);
      closeSharedMenu();
    });

    rightControls.insertBefore(btn, rightControls.firstChild);
  }

  // -------------------- 3. X / Twitter: Tweet Bottom Bar + Native Speed Menu Patch --------------------
  function patchXNativeSpeedMenu() {
    document.querySelectorAll('[role="menu"]').forEach((menu) => {
      const items = Array.from(menu.querySelectorAll('[role="menuitem"], [role="menuitemradio"]'));
      if (items.length < 3) return;
      const texts = items.map((el) => el.textContent.trim());
      const looksLikeSpeedMenu = texts.some((t) => /^0\.5x?$/i.test(t)) && texts.some((t) => /^2(\.0)?x?$/i.test(t));
      if (!looksLikeSpeedMenu) return;

      const existing = new Set(texts.map((t) => parseFloat(t)).filter(Number.isFinite));
      const missing = HIGH_SPEEDS.filter((s) => !existing.has(s));
      if (missing.length === 0) return;

      const template = items[items.length - 1];
      for (const speed of missing) {
        const clone = template.cloneNode(true);
        clone.classList.add('cathub-x-native-speed');
        const spans = clone.querySelectorAll('span');
        if (spans.length > 0) spans[0].textContent = `${speed}x`;
        else clone.textContent = `${speed}x`;
        clone.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          const videos = findAllVideos().filter((v) => !isLiveVideo(v));
          const target = videos.find((v) => !v.paused) || videos[0];
          applySpeedToVideo(target, speed);
          document.body.click();
        });
        template.parentElement.appendChild(clone);
      }
    });
  }

  function injectXTweetSpeedButtons() {
    patchXNativeSpeedMenu();

    document.querySelectorAll('article[data-testid="tweet"]').forEach((article) => {
      if (article.querySelector('.cathub-x-speed-btn')) return;

      const hasVideo =
        article.querySelector('[data-testid="videoPlayer"]') ||
        article.querySelector('[data-testid="videoComponent"]') ||
        article.querySelector('video');
      if (!hasVideo) return;
      if (article.querySelector('[data-testid="live-badge"], [aria-label*="LIVE"]')) return;

      const anchorBtn = article.querySelector('[data-testid="like"], [data-testid="unlike"], [data-testid="reply"], [data-testid="bookmark"]');
      const actionBar = anchorBtn?.closest('[role="group"]') || article.querySelector('[role="group"]');
      if (!actionBar) return;

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'cathub-x-speed-btn';
      btn.title = 'CatHub 倍速控制 (支持 2.25x–5x，右键重置 1x)';

      const getTweetVideo = () => article.querySelector('video');
      const initialVideo = getTweetVideo();
      if (initialVideo) bindVideoListeners(initialVideo);

      // Monochrome SVG speed icon matching X native toolbar color/weight (no orange emoji!)
      const ns = 'http://www.w3.org/2000/svg';
      const svg = document.createElementNS(ns, 'svg');
      svg.setAttribute('viewBox', '0 0 24 24');
      svg.setAttribute('aria-hidden', 'true');
      const path = document.createElementNS(ns, 'path');
      path.setAttribute('d', 'M13.5 2L4 13.5h6.5L9.5 22 20 10.5h-6.5L13.5 2z');
      svg.appendChild(path);

      const labelSpan = document.createElement('span');
      labelSpan.className = 'cathub-speed-label-text';
      labelSpan.textContent = formatSpeed(initialVideo?.playbackRate || 1);
      labelSpan.__cathubVideo = initialVideo || null;

      btn.appendChild(svg);
      btn.appendChild(labelSpan);

      btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        toggleSharedMenu(
          btn,
          () => {
            const v = getTweetVideo();
            if (v) {
              bindVideoListeners(v);
              labelSpan.__cathubVideo = v;
            }
            return v;
          },
          (rate) => {
            labelSpan.textContent = formatSpeed(rate);
            btn.classList.toggle('cathub-speed-active', Math.abs(rate - 1) > 0.01);
          }
        );
      });

      btn.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const v = getTweetVideo();
        applySpeedToVideo(v, 1);
        closeSharedMenu();
      });

      const lastChild = actionBar.lastElementChild;
      const hasRightIcons = lastChild && lastChild.querySelector('[data-testid="bookmark"], [data-testid="removeBookmark"], svg');
      if (hasRightIcons && lastChild.tagName === 'DIV') {
        lastChild.style.display = 'inline-flex';
        lastChild.style.alignItems = 'center';
        lastChild.appendChild(btn);
      } else {
        actionBar.appendChild(btn);
      }
    });

    // Also handle standalone video players (e.g. X fullscreen/modal view outside article)
    document.querySelectorAll('[data-testid="videoPlayer"] video').forEach((v) => {
      if (!v.closest('article[data-testid="tweet"]')) {
        injectGenericBottomSpeed(v);
      }
    });
  }

  // -------------------- 4. Generic Websites: X-Style Bottom Toolbar on Videos --------------------
  function getOrCreateGenericBottomBar(video) {
    if (video.__cathubBottomBar && document.contains(video.__cathubBottomBar)) {
      return video.__cathubBottomBar;
    }
    const hostContainer = video.parentElement;
    if (!hostContainer) return null;

    const computedPos = window.getComputedStyle(hostContainer).position;
    if (computedPos === 'static') {
      hostContainer.style.position = 'relative';
    }

    const bar = document.createElement('div');
    bar.className = 'cathub-bottom-bar';
    hostContainer.appendChild(bar);
    video.__cathubBottomBar = bar;
    return bar;
  }

  window.__CATHUB_GET_VIDEO_BOTTOM_BAR__ = getOrCreateGenericBottomBar;

  function injectGenericBottomSpeed(video) {
    if (!video || video.__cathubSpeedInjected) return;
    bindVideoListeners(video);
    if (isLiveVideo(video)) return;

    const rect = video.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0 && (rect.width < 160 || rect.height < 90)) return;

    const bar = getOrCreateGenericBottomBar(video);
    if (!bar) return;

    video.__cathubSpeedInjected = true;

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'cathub-bar-btn';
    btn.title = 'CatHub 倍速控制 (支持 2.25x–5x，右键重置 1x)';

    const bolt = document.createElement('span');
    bolt.textContent = '⚡';

    const textSpan = document.createElement('span');
    textSpan.className = 'cathub-speed-label-text';
    textSpan.textContent = formatSpeed(video.playbackRate || 1);
    textSpan.__cathubVideo = video;

    btn.appendChild(bolt);
    btn.appendChild(textSpan);

    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      bar.classList.add('cathub-pinned');
      toggleSharedMenu(
        btn,
        () => video,
        (rate) => { textSpan.textContent = formatSpeed(rate); }
      );
    });

    btn.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      e.stopPropagation();
      applySpeedToVideo(video, 1);
      closeSharedMenu();
    });

    bar.insertBefore(btn, bar.firstChild);
    video.__cathubSpeedBtn = btn;
  }

  // -------------------- 5. Universal Native Speed Menu Auto-Detector & Hijacker --------------------
  // Works on ANY video player (Aliplayer, Polyv, Video.js, DPlayer, Artplayer, xgplayer, 启航考研, 超星, Coursera, etc.)
  const SPEED_TEXT_RE = /^(?:(\d+(?:\.\d{1,2})?)\s*(x|X|×|倍速|倍)?|(正常|原速|Normal))$/i;

  function parseSpeedItemText(text) {
    const trimmed = (text || '').trim();
    if (!trimmed || trimmed.length > 10) return null;
    const m = trimmed.match(SPEED_TEXT_RE);
    if (!m) return null;
    if (m[3]) return { value: 1, suffix: '' };
    const val = parseFloat(m[1]);
    if (!Number.isFinite(val) || val < 0.25 || val > 5) return null;
    return { value: val, suffix: m[2] || '' };
  }

  function formatWithDetectedSuffix(speed, suffix) {
    const numStr = String(parseFloat(Number(speed).toFixed(2)));
    return suffix ? `${numStr}${suffix}` : `${numStr}x`;
  }

  function updateNativeTriggerLabel(menuEl, formattedSpeed) {
    // Walk up 1–3 levels to find the player's native speed trigger button (e.g. "3倍", "倍速", "1.5x")
    let parent = menuEl.parentElement;
    for (let depth = 0; depth < 3 && parent; depth++, parent = parent.parentElement) {
      const candidates = parent.querySelectorAll('button, span, div');
      for (const el of candidates) {
        if (menuEl.contains(el) || el.contains(menuEl)) continue;
        if (el.children.length > 1) continue;
        const t = (el.textContent || '').trim();
        if (/^(?:倍速|速度|Speed|\d+(?:\.\d{1,2})?\s*(?:x|X|×|倍速|倍))$/i.test(t)) {
          el.textContent = formattedSpeed;
          return;
        }
      }
    }
  }

  function detectAndHijackUniversalSpeedMenus() {
    const videos = findAllVideos().filter((v) => !isLiveVideo(v));
    if (videos.length === 0) return false;
    const primaryVideo = videos.find((v) => !v.paused) || videos[0];

    let hijackedAny = false;
    const containerSelectors = 'ul, ol, [role="menu"], [class*="speed"], [class*="rate"], [class*="playback"], [class*="menu"], [class*="list"], [class*="option"]';
    const containers = document.querySelectorAll(containerSelectors);

    containers.forEach((container) => {
      if (container.closest?.('#cathub-shared-speed-menu') || container.classList?.contains('cathub-speed-grid')) return;

      const children = Array.from(container.children).filter((el) => el.nodeType === 1);
      if (children.length < 3 || children.length > 24) return;

      const parsedEntries = [];
      let suffixCounts = {};
      for (const child of children) {
        const parsed = parseSpeedItemText(child.textContent);
        if (parsed) {
          parsedEntries.push({ el: child, value: parsed.value, suffix: parsed.suffix });
          if (parsed.suffix) suffixCounts[parsed.suffix] = (suffixCounts[parsed.suffix] || 0) + 1;
        }
      }

      // Must have at least 3 valid speed items covering >= 60% of children, including at least two common speeds (0.5/0.75/1/1.25/1.5/2)
      if (parsedEntries.length < 3 || parsedEntries.length / children.length < 0.6) return;
      const existingSet = new Set(parsedEntries.map((e) => e.value));
      const anchorHits = [0.5, 0.75, 1, 1.25, 1.5, 2].filter((a) => existingSet.has(a)).length;
      if (anchorHits < 2) return;

      hijackedAny = true;

      // Determine missing presets from HIGH_SPEEDS (2.25x–5x)
      const missing = HIGH_SPEEDS.filter((s) => !existingSet.has(s));
      if (missing.length === 0) return;

      // Detect dominant suffix (e.g. "倍", "x", "X", "") and sort order (descending vs ascending)
      let dominantSuffix = 'x';
      let maxCnt = 0;
      for (const [suf, cnt] of Object.entries(suffixCounts)) {
        if (cnt > maxCnt) {
          maxCnt = cnt;
          dominantSuffix = suf;
        }
      }
      if (maxCnt === 0) dominantSuffix = '';

      const firstVal = parsedEntries[0].value;
      const lastVal = parsedEntries[parsedEntries.length - 1].value;
      const isDescending = firstVal > lastVal;

      const template = parsedEntries[0].el;
      container.classList.add('cathub-native-menu-patched');

      // Insert missing speeds in the exact sorted position matching the native list
      const toInsert = isDescending ? [...missing].sort((a, b) => b - a) : [...missing].sort((a, b) => a - b);

      for (const speed of toInsert) {
        const clone = template.cloneNode(true);
        clone.classList.remove('active', 'selected', 'current', 'bpx-state-active', 'vjs-selected', 'on', 'is-active');
        clone.classList.add('cathub-native-injected-speed');
        clone.setAttribute('data-cathub-speed', String(speed));
        if (clone.hasAttribute('data-value')) clone.setAttribute('data-value', String(speed));
        if (clone.hasAttribute('aria-checked')) clone.setAttribute('aria-checked', 'false');

        const formatted = formatWithDetectedSuffix(speed, dominantSuffix);
        // Set text cleanly on leaf text node if nested, else directly on clone
        const leaf = clone.children.length === 1 && clone.firstElementChild.children.length === 0 ? clone.firstElementChild : clone;
        leaf.textContent = formatted;

        clone.addEventListener(
          'click',
          (e) => {
            e.preventDefault();
            e.stopPropagation();
            const activeV = findAllVideos().filter((v) => !isLiveVideo(v)).find((v) => !v.paused) || primaryVideo;
            applySpeedToVideo(activeV, speed);
            Array.from(container.children).forEach((sib) => {
              sib.classList.remove('active', 'selected', 'current', 'bpx-state-active', 'vjs-selected', 'on', 'is-active');
              if (sib.hasAttribute('aria-checked')) sib.setAttribute('aria-checked', 'false');
            });
            clone.classList.add('active', 'selected');
            if (clone.hasAttribute('aria-checked')) clone.setAttribute('aria-checked', 'true');
            updateNativeTriggerLabel(container, formatted);
          },
          true
        );

        // Find exact insertion anchor to preserve native sort order
        const currentItems = Array.from(container.children);
        let inserted = false;
        for (const sib of currentItems) {
          const p = parseSpeedItemText(sib.textContent);
          if (!p) continue;
          if ((isDescending && speed > p.value) || (!isDescending && speed < p.value)) {
            container.insertBefore(clone, sib);
            inserted = true;
            break;
          }
        }
        if (!inserted) container.appendChild(clone);
      }
    });

    return hijackedAny;
  }

  // -------------------- Scanner & Observer --------------------
  function scanVideos() {
    if (!settings.speedEnabled || IS_BILI_LIVE) return;

    if (IS_YT) {
      injectYouTubePlayer();
      return;
    }
    if (IS_BILI) {
      injectBilibiliPlayer();
      findAllVideos().forEach((v) => {
        if (!v.closest?.('.bpx-player-container') && !v.closest?.('#bilibili-player')) {
          injectGenericBottomSpeed(v);
        }
      });
      return;
    }
    if (IS_X) {
      injectXTweetSpeedButtons();
      return;
    }
    if (IS_DOUYIN) {
      detectAndHijackUniversalSpeedMenus();
      return;
    }

    // Fast exit on plain text/doc pages with zero videos (saves CPU & RAM on 8GB laptops!)
    const videos = findAllVideos();
    if (videos.length === 0) return;

    // For ANY other website (course platforms, Video.js, Aliplayer, Polyv, etc.):
    // 1. Always probe & hijack native speed menus if present!
    const hasNativeMenu = detectAndHijackUniversalSpeedMenus();
    // 2. Attach top-right fallback speed pill ONLY if no native speed menu was hijacked
    videos.forEach((v) => {
      if (hasNativeMenu) {
        if (v.__cathubSpeedBtn) {
          v.__cathubSpeedBtn.remove();
          v.__cathubSpeedBtn = null;
          v.__cathubSpeedInjected = false;
        }
      } else {
        injectGenericBottomSpeed(v);
      }
    });
  }

  // Low-RAM debounced observer & modular plugin lifecycle
  let speedScanTimer = null;
  let speedObserver = null;
  let speedIntervalId = null;

  function scheduleScanVideos() {
    if (!settings.speedEnabled || document.hidden || speedScanTimer) return;
    speedScanTimer = setTimeout(() => {
      speedScanTimer = null;
      if (settings.speedEnabled && !document.hidden) scanVideos();
    }, 320);
  }

  function teardownSpeedPlugin() {
    clearTimeout(speedScanTimer);
    speedScanTimer = null;
    if (speedObserver) {
      speedObserver.disconnect();
      speedObserver = null;
    }
    if (speedIntervalId) {
      clearInterval(speedIntervalId);
      speedIntervalId = null;
    }
    document
      .querySelectorAll(
        '.cathub-x-speed-btn, .cathub-bili-btn, .cathub-yt-btn, .cathub-bottom-bar, .cathub-native-injected-speed, #cathub-shared-speed-menu'
      )
      .forEach((el) => el.remove());
    findAllVideos().forEach((v) => {
      v.__cathubSpeedInjected = false;
      v.__cathubSpeedBtn = null;
    });
  }

  function activateSpeedPlugin() {
    if (IS_BILI_LIVE || !settings.speedEnabled) return;
    scanVideos();
    if (!speedObserver) {
      speedObserver = new MutationObserver(() => scheduleScanVideos());
      speedObserver.observe(document.documentElement, { childList: true, subtree: true });
    }
    if (!speedIntervalId) {
      speedIntervalId = setInterval(() => {
        if (settings.speedEnabled && !document.hidden) scanVideos();
      }, 4000);
    }
  }

  document.addEventListener('visibilitychange', () => {
    if (settings.speedEnabled && !document.hidden) scheduleScanVideos();
  });

  // -------------------- Keyboard Shortcuts (Alt+[ / Alt+] / Alt+0) --------------------
  document.addEventListener('keydown', (e) => {
    if (!settings.speedEnabled || !settings.shortcutsEnabled) return;
    if (!e.altKey || e.ctrlKey || e.metaKey) return;
    const tag = (e.target?.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || e.target?.isContentEditable) return;

    const videos = findAllVideos().filter((v) => !isLiveVideo(v));
    if (videos.length === 0) return;
    const primary = videos.find((v) => !v.paused) || videos[0];

    if (e.code === 'BracketRight') {
      e.preventDefault();
      const cur = primary.playbackRate || 1;
      const next = ALL_SPEEDS.find((s) => s > cur + 0.01) || ALL_SPEEDS[ALL_SPEEDS.length - 1];
      applySpeedToVideo(primary, next);
    } else if (e.code === 'BracketLeft') {
      e.preventDefault();
      const cur = primary.playbackRate || 1;
      const prev = [...ALL_SPEEDS].reverse().find((s) => s < cur - 0.01) || ALL_SPEEDS[0];
      applySpeedToVideo(primary, prev);
    } else if (e.code === 'Digit0') {
      e.preventDefault();
      applySpeedToVideo(primary, 1);
    }
  });

  // -------------------- Popup Bridge --------------------
  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || !msg.type) return;

    if (msg.type === 'CATHUB_GET_VIDEO_STATE') {
      const videos = findAllVideos();
      const nonLive = videos.filter((v) => !isLiveVideo(v));
      const active = nonLive.find((v) => !v.paused) || nonLive[0];
      sendResponse({
        ok: true,
        hasVideo: videos.length > 0,
        nonLiveCount: nonLive.length,
        isLive: videos.length > 0 && nonLive.length === 0,
        currentRate: active ? active.playbackRate : 1,
        host: HOST
      });
      return false;
    }

    if (msg.type === 'CATHUB_SET_SPEED') {
      const rate = Number(msg.rate);
      const videos = findAllVideos().filter((v) => !isLiveVideo(v));
      let applied = 0;
      for (const v of videos) {
        if (applySpeedToVideo(v, rate, applied === 0)) applied++;
      }
      if (applied === 0) {
        // Still forward to MAIN world in case video is in closed Shadow DOM
        applySpeedToVideo(null, rate, true);
        applied = 1;
      }
      sendResponse({ ok: applied > 0, applied, rate });
      return false;
    }
  });
})();
