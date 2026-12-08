// CatHub Universal Media Downloader (Content Script, Trusted-Types safe — zero innerHTML)
// X-style bottom toolbar download integration for X/Twitter, Bilibili, YouTube, generic <video> and large <img>,
// plus universal DOM scanner for the Popup Hub.

(() => {
  if (window.__CATHUB_MEDIA_DOWNLOADER_LOADED__) return;
  window.__CATHUB_MEDIA_DOWNLOADER_LOADED__ = true;

  const HOST = location.hostname;
  const IS_X = HOST.includes('x.com') || HOST.includes('twitter.com');
  const IS_BILI = HOST.includes('bilibili.com') && HOST !== 'live.bilibili.com';
  const IS_YT = HOST.includes('youtube.com');
  const IS_DOUYIN = HOST.includes('douyin.com');
  const IS_XHS = HOST.includes('xiaohongshu.com');

  const xTweetMediaMap = new Map();
  const douyinMediaById = new Map();
  let xhsHookedMedia = [];
  let biliHookedMedia = [];
  let ytHookedMedia = [];
  let ytMeta = null;
  let downloaderPluginEnabled = true;

  // Trusted-Types safe SVG builder — exact X/Twitter Share icon geometry (inverted downward arrow + U-tray)
  function createDownloadSvg() {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS(ns, 'path');
    path.setAttribute(
      'd',
      'M12 16.59l-4.29-4.3 1.41-1.42L11 12.75V2.5h2v10.25l1.88-1.88 1.41 1.42L12 16.59zM3 14v5c0 1.66 1.34 3 3 3h12c1.66 0 3-1.34 3-3v-5h-2v5c0 .55-.45 1-1 1H6c-.55 0-1-.45-1-1v-5H3z'
    );
    svg.appendChild(path);
    return svg;
  }

  function showMiniToast(text) {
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
    clearTimeout(el.__t);
    el.__t = setTimeout(() => { el.style.display = 'none'; }, 2200);
  }

  function sanitizeName(str) {
    return (str || 'cathub_media')
      .replace(/[<>:"/\\|?*\x00-\x1F]/g, '_')
      .replace(/\s+/g, '_')
      .slice(0, 80);
  }

  function sendDownload(url, filename, ext, kind = 'video', referer = location.href) {
    // For Bilibili & Douyin CDN URLs, in-page fetch automatically attaches proper Referer and shows live progress
    if ((IS_BILI && /bilivideo|akamaized|hdslb/i.test(url)) || (IS_DOUYIN && /douyinvod|zjcdn|bytevcloud|snssdk/i.test(url))) {
      return fetchDownloadInPage(url, filename, ext, kind);
    }
    return new Promise((resolve) => {
      chrome.runtime.sendMessage(
        { type: 'CATHUB_DOWNLOAD', url, filename, ext, kind, referer },
        (res) => resolve(res || { ok: false })
      );
    });
  }

  async function fetchDownloadInPage(url, filename, ext = 'mp4', kind = 'video') {
    const finalName = /\.[a-z0-9]{2,5}$/i.test(filename) ? filename : `${filename}.${ext}`;
    try {
      const resp = await fetch(url, { credentials: 'omit' });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);

      const total = parseInt(resp.headers.get('content-length') || '0', 10) || 0;
      const reader = resp.body?.getReader?.();
      let blob;

      if (reader && total > 512 * 1024) {
        const chunks = [];
        let received = 0;
        let lastToast = 0;
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          chunks.push(value);
          received += value.byteLength;
          const now = Date.now();
          if (now - lastToast > 350) {
            lastToast = now;
            const pct = Math.min(99, Math.round((received / total) * 100));
            const mbDone = (received / (1024 * 1024)).toFixed(1);
            const mbTotal = (total / (1024 * 1024)).toFixed(1);
            showMiniToast(`⬇ CatHub 下载中 ${pct}% (${mbDone} / ${mbTotal} MB)`);
          }
        }
        blob = new Blob(chunks, { type: resp.headers.get('content-type') || 'application/octet-stream' });
      } else {
        blob = await resp.blob();
      }

      const blobUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = blobUrl;
      a.download = finalName;
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(blobUrl), 30000);
      showMiniToast(`✅ 下载完成：${finalName.slice(0, 36)}`);
      return { ok: true };
    } catch {
      // Fallback to background chrome.downloads
      return new Promise((resolve) => {
        chrome.runtime.sendMessage(
          { type: 'CATHUB_DOWNLOAD', url, filename: finalName, ext, kind, referer: location.href },
          (res) => resolve(res || { ok: false })
        );
      });
    }
  }

  function registerMediaToBackground(items) {
    if (!Array.isArray(items) || items.length === 0) return;
    chrome.runtime.sendMessage({ type: 'CATHUB_REGISTER_MEDIA', items }).catch(() => {});
  }

  let latestResolvedDouyin = null;

  // -------------------- Receive Main-World Hook Messages --------------------
  window.addEventListener('message', (event) => {
    if (event.source !== window || !event.data || event.data.source !== 'CATHUB_MAIN_HOOK') return;
    const { type, payload } = event.data;

    const setBounded = (map, k, v) => {
      if (map.has(k)) map.delete(k);
      map.set(k, v);
      while (map.size > 40) map.delete(map.keys().next().value);
    };

    if (type === 'X_MEDIA' && payload?.tweetId && Array.isArray(payload.items)) {
      setBounded(xTweetMediaMap, payload.tweetId, payload.items);
      registerMediaToBackground(
        payload.items.map((it, idx) => ({
          ...it,
          label: `X 推文 ${payload.tweetId} #${idx + 1}`
        }))
      );
    } else if (type === 'BILI_MEDIA' && Array.isArray(payload?.items)) {
      biliHookedMedia = payload.items;
      registerMediaToBackground(payload.items);
    } else if (type === 'DOUYIN_MEDIA' && payload?.awemeId) {
      setBounded(douyinMediaById, String(payload.awemeId), payload);
      const reg = [];
      if (Array.isArray(payload.videos) && payload.videos.length > 0) reg.push(payload.videos[0]);
      if (Array.isArray(payload.images)) reg.push(...payload.images);
      if (payload.music) reg.push(payload.music);
      registerMediaToBackground(reg);
    } else if (type === 'DOUYIN_ACTIVE_RESOLVED' && payload?.awemeId) {
      latestResolvedDouyin = payload;
      setBounded(douyinMediaById, String(payload.awemeId), payload);
    } else if (type === 'XHS_MEDIA' && Array.isArray(payload?.items)) {
      xhsHookedMedia = payload.items;
      registerMediaToBackground(payload.items);
    } else if (type === 'YT_MEDIA' && payload) {
      ytMeta = {
        videoId: payload.videoId,
        title: payload.title,
        isLive: payload.isLive,
        hasEncryptedFormats: payload.hasEncryptedFormats
      };
      ytHookedMedia = payload.items || [];
      registerMediaToBackground(ytHookedMedia);
    }
  });

  // -------------------- Bilibili Merged MP4 Helper (fnval=1) --------------------
  async function fetchBilibiliMergedMp4() {
    const bvMatch = location.pathname.match(/\/video\/(BV[0-9A-Za-z]+)/);
    const avMatch = location.pathname.match(/\/video\/av(\d+)/i);
    if (!bvMatch && !avMatch) return null;

    const queryParam = bvMatch ? `bvid=${bvMatch[1]}` : `aid=${avMatch[1]}`;
    const pParam = parseInt(new URLSearchParams(location.search).get('p') || '1', 10) || 1;

    try {
      const viewResp = await fetch(`https://api.bilibili.com/x/web-interface/view?${queryParam}`, {
        credentials: 'include'
      });
      const viewJson = await viewResp.json();
      const pages = viewJson?.data?.pages || [];
      const page = pages[pParam - 1] || pages[0];
      const cid = page?.cid || viewJson?.data?.cid;
      const title = viewJson?.data?.title || document.title.replace(/_哔哩哔哩.*$/, '').trim();
      if (!cid) return null;

      const endpoints = [
        `https://api.bilibili.com/x/player/playurl?${queryParam}&cid=${cid}&qn=80&fnval=1&platform=html5&high_quality=1`,
        `https://api.bilibili.com/x/player/playurl?${queryParam}&cid=${cid}&qn=64&fnval=1`
      ];

      for (const ep of endpoints) {
        const playResp = await fetch(ep, { credentials: 'include' });
        const playJson = await playResp.json();
        const durl = playJson?.data?.durl;
        if (Array.isArray(durl) && durl[0]?.url) {
          const item = {
            kind: 'video',
            url: durl[0].url,
            ext: 'mp4',
            size: durl[0].size || 0,
            quality: 'MP4 音画合并直链',
            label: `${title} [完整MP4]`,
            source: 'B站',
            referer: 'https://www.bilibili.com/'
          };
          registerMediaToBackground([item]);
          return item;
        }
      }
    } catch (e) {
      console.warn('[CatHub] Bilibili MP4 fetch failed:', e);
    }
    return null;
  }

  // -------------------- 1. X / Twitter Tweet Bottom Toolbar Download Button --------------------
  function getTweetId(article) {
    const links = article.querySelectorAll('a[href*="/status/"]');
    for (const a of links) {
      const m = a.getAttribute('href')?.match(/\/status\/(\d+)/);
      if (m) return m[1];
    }
    const locMatch = location.pathname.match(/\/status\/(\d+)/);
    return locMatch ? locMatch[1] : null;
  }

  function extractDomMediaFromTweet(article, tweetId) {
    const items = [];
    article.querySelectorAll('img[src*="pbs.twimg.com/media/"]').forEach((img, idx) => {
      try {
        const u = new URL(img.src);
        u.searchParams.set('name', 'orig');
        const fmt = u.searchParams.get('format') || 'jpg';
        items.push({
          kind: 'image',
          url: u.toString(),
          ext: fmt,
          filename: `X_${tweetId || Date.now()}_img${idx + 1}.${fmt}`
        });
      } catch {
        // ignore
      }
    });
    article.querySelectorAll('video').forEach((v, idx) => {
      const src = v.currentSrc || v.src;
      if (src && /^https?:\/\//i.test(src)) {
        items.push({
          kind: 'video',
          url: src,
          ext: 'mp4',
          filename: `X_${tweetId || Date.now()}_vid${idx + 1}.mp4`
        });
      }
    });
    return items;
  }

  function injectXDownloadButtons() {
    if (!IS_X) return;
    document.querySelectorAll('article[data-testid="tweet"]').forEach((article) => {
      if (article.querySelector('.cathub-x-dl-btn')) return;

      const hasMedia =
        article.querySelector('[data-testid="tweetPhoto"]') ||
        article.querySelector('[data-testid="videoPlayer"]') ||
        article.querySelector('[data-testid="videoComponent"]') ||
        article.querySelector('img[src*="pbs.twimg.com/media/"]');
      if (!hasMedia) return;

      const anchorBtn = article.querySelector('[data-testid="like"], [data-testid="unlike"], [data-testid="reply"], [data-testid="bookmark"]');
      const actionBar = anchorBtn?.closest('[role="group"]') || article.querySelector('[role="group"]');
      if (!actionBar) return;

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'cathub-x-dl-btn';
      btn.title = 'CatHub: 下载此推文的原图/高清视频';
      btn.appendChild(createDownloadSvg());

      btn.addEventListener('click', async (e) => {
        e.preventDefault();
        e.stopPropagation();

        const tweetId = getTweetId(article);
        let mediaList = (tweetId && xTweetMediaMap.get(tweetId)) || [];

        // If not captured from GraphQL yet (e.g. SSR tweet), ask MAIN world to extract from React fiber!
        if (mediaList.length === 0 && tweetId) {
          window.postMessage({ source: 'CATHUB_ISOLATED', type: 'EXTRACT_X_FIBER', tweetId }, '*');
          await new Promise((r) => setTimeout(r, 160));
          mediaList = xTweetMediaMap.get(tweetId) || [];
        }

        if (mediaList.length === 0) mediaList = extractDomMediaFromTweet(article, tweetId);

        if (mediaList.length === 0) {
          showMiniToast('CatHub: 未捕获到直链，请先播放视频或点击扩展图标嗅探下载');
          return;
        }

        btn.classList.add('cathub-downloading');
        showMiniToast(`⬇ CatHub 开始下载 ${mediaList.length} 个媒体...`);

        for (let i = 0; i < mediaList.length; i++) {
          const m = mediaList[i];
          const ext = m.ext || (m.kind === 'image' ? 'jpg' : 'mp4');
          const fname = `X_${tweetId || Date.now()}_${i + 1}.${ext}`;
          await sendDownload(m.url, fname, ext, m.kind, 'https://x.com/');
        }

        setTimeout(() => btn.classList.remove('cathub-downloading'), 1200);
      });

      // Mount right inside X's right-side Bookmark+Share cluster (actionBar.lastElementChild)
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
  }

  // -------------------- Shared Fixed Download Menu (Trusted-Types safe) --------------------
  let dlMenuEl = null;
  let dlMenuAnchor = null;

  function closeDlMenu() {
    if (dlMenuEl) dlMenuEl.classList.remove('cathub-open');
    dlMenuAnchor = null;
  }

  document.addEventListener('click', () => closeDlMenu());

  function openDlMenu(anchorEl, options) {
    if (dlMenuEl && dlMenuAnchor === anchorEl && dlMenuEl.classList.contains('cathub-open')) {
      closeDlMenu();
      return;
    }
    const mount = document.fullscreenElement || document.body || document.documentElement;
    if (!mount) return;

    if (!dlMenuEl) {
      dlMenuEl = document.createElement('div');
      dlMenuEl.id = 'cathub-shared-dl-menu';
      dlMenuEl.className = 'cathub-dl-menu';
      dlMenuEl.addEventListener('click', (e) => e.stopPropagation());
    }
    if (dlMenuEl.parentElement !== mount) mount.appendChild(dlMenuEl);

    while (dlMenuEl.firstChild) dlMenuEl.removeChild(dlMenuEl.firstChild);

    for (const opt of options) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'cathub-dl-menu-item';

      const lbl = document.createElement('span');
      lbl.textContent = opt.label;
      btn.appendChild(lbl);

      if (opt.tag) {
        const tag = document.createElement('span');
        tag.className = 'cathub-dl-menu-tag';
        tag.textContent = opt.tag;
        btn.appendChild(tag);
      }

      btn.addEventListener('click', async (e) => {
        e.preventDefault();
        e.stopPropagation();
        closeDlMenu();
        await opt.onClick();
      });
      dlMenuEl.appendChild(btn);
    }

    dlMenuAnchor = anchorEl;
    dlMenuEl.classList.add('cathub-open');

    const rect = anchorEl.getBoundingClientRect();
    const menuW = 236;
    const menuH = dlMenuEl.offsetHeight || 150;
    let left = rect.left;
    if (left + menuW > window.innerWidth - 10) left = window.innerWidth - menuW - 10;
    if (left < 10) left = 10;

    let top = rect.bottom + 8;
    if (top + menuH > window.innerHeight - 10) top = Math.max(10, rect.top - menuH - 8);

    dlMenuEl.style.left = `${Math.round(left)}px`;
    dlMenuEl.style.top = `${Math.round(top)}px`;
  }

  // -------------------- 2. Bilibili: Bottom Video Toolbar (Like/Coin/Fav/Share) + Player Bar --------------------
  async function triggerBiliMergedDownload(btnEl) {
    if (btnEl) btnEl.classList.add('cathub-downloading');
    showMiniToast('⏳ CatHub 正在解析 B站 完整 MP4（含声音）...');
    const merged = await fetchBilibiliMergedMp4();
    const title = sanitizeName(document.title.replace(/_哔哩哔哩.*$/, '').trim());

    if (merged) {
      await sendDownload(merged.url, `${title}.mp4`, 'mp4', 'video', 'https://www.bilibili.com/');
      showMiniToast('⬇ CatHub 已开始下载 B站 完整 MP4！');
    } else if (biliHookedMedia.length > 0) {
      const first = biliHookedMedia[0];
      await sendDownload(first.url, `${title}.${first.ext || 'mp4'}`, first.ext || 'mp4', first.kind, 'https://www.bilibili.com/');
      showMiniToast('⬇ 已开始下载视频轨（点击菜单可下载音频轨）');
    } else {
      showMiniToast('CatHub: 未解析到直链，请刷新页面或点击扩展图标嗅探');
    }
    if (btnEl) setTimeout(() => btnEl.classList.remove('cathub-downloading'), 1400);
  }

  function injectBilibiliDownloadButton() {
    if (!IS_BILI) return;

    // A. Prominent X/Media-Harvest-style button right in Bilibili's bottom toolbar (next to 点赞/投币/收藏/转发)
    const toolbar =
      document.querySelector('.video-toolbar-left-main') ||
      document.querySelector('.video-toolbar-left') ||
      document.querySelector('#arc_toolbar_report .toolbar-left');

    if (toolbar && !toolbar.querySelector('.cathub-bili-toolbar-btn')) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'cathub-bili-toolbar-btn';
      btn.title = 'CatHub 下载（点击选格式 / 右键直接下载完整 MP4）';
      btn.appendChild(createDownloadSvg());
      const span = document.createElement('span');
      span.textContent = '下载';
      btn.appendChild(span);

      btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const title = sanitizeName(document.title.replace(/_哔哩哔哩.*$/, '').trim());
        const dashVideo = biliHookedMedia.find((m) => m.kind === 'video' && m.source === 'B站 DASH');
        const dashAudio = biliHookedMedia.find((m) => m.kind === 'audio');
        const coverUrl = document.querySelector('meta[property="og:image"]')?.getAttribute('content') || '';

        const opts = [
          {
            label: '下载完整视频 (含声音)',
            tag: 'MP4',
            onClick: () => triggerBiliMergedDownload(btn)
          }
        ];

        if (dashVideo) {
          opts.push({
            label: '下载高清视频轨',
            tag: dashVideo.quality?.split(' ')[0] || 'DASH',
            onClick: async () => {
              await sendDownload(dashVideo.url, `${title}_video.m4s`, 'm4s', 'video', 'https://www.bilibili.com/');
              showMiniToast('⬇ 已开始下载 B站 高清视频轨');
            }
          });
        }

        if (dashAudio) {
          opts.push({
            label: '仅下载音频轨',
            tag: 'M4A',
            onClick: async () => {
              await sendDownload(dashAudio.url, `${title}_audio.m4a`, 'm4a', 'audio', 'https://www.bilibili.com/');
              showMiniToast('⬇ 已开始下载 B站 音频轨');
            }
          });
        }

        if (coverUrl) {
          opts.push({
            label: '下载视频封面原图',
            tag: 'JPG',
            onClick: async () => {
              const fullCover = coverUrl.startsWith('//') ? `https:${coverUrl}` : coverUrl;
              await sendDownload(fullCover, `${title}_cover.jpg`, 'jpg', 'image', 'https://www.bilibili.com/');
              showMiniToast('⬇ 已开始下载视频封面');
            }
          });
        }

        openDlMenu(btn, opts);
      });

      btn.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        e.stopPropagation();
        closeDlMenu();
        triggerBiliMergedDownload(btn);
      });

      toolbar.appendChild(btn);
    }

    // B. Also keep quick download icon inside player bottom-right control bar (for fullscreen)
    const rightBar = document.querySelector('.bpx-player-ctrl-bottom-right');
    if (rightBar && !rightBar.querySelector('.cathub-bili-dl-btn')) {
      const pBtn = document.createElement('div');
      pBtn.className = 'bpx-player-ctrl-btn cathub-dl-icon-btn cathub-bili-dl-btn';
      pBtn.title = 'CatHub: 一键下载 B站 完整 MP4';
      pBtn.appendChild(createDownloadSvg());
      pBtn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        triggerBiliMergedDownload(pBtn);
      });
      rightBar.insertBefore(pBtn, rightBar.firstChild);
    }
  }

  // -------------------- 3. YouTube: Bottom Action Bar Pill + Player Control Bar --------------------
  function openYouTubeDownloadOptions(anchorEl) {
    const title = sanitizeName(ytMeta?.title || document.title.replace(/ - YouTube$/, ''));
    const directVideo = ytHookedMedia.find((m) => m.kind === 'video' && m.url);
    const cover = ytHookedMedia.find((m) => m.kind === 'image' && m.url);

    const opts = [];
    if (directVideo) {
      opts.push({
        label: '直接下载视频',
        tag: directVideo.ext?.toUpperCase() || 'MP4',
        onClick: async () => {
          await sendDownload(directVideo.url, `${title}.${directVideo.ext || 'mp4'}`, directVideo.ext || 'mp4', 'video', location.href);
          showMiniToast('⬇ CatHub 已开始下载 YouTube 视频！');
        }
      });
    }
    if (cover) {
      opts.push({
        label: '下载高清封面原图',
        tag: 'JPG',
        onClick: async () => {
          await sendDownload(cover.url, `${title}_cover.jpg`, 'jpg', 'image', location.href);
          showMiniToast('⬇ 已开始下载 YouTube 封面');
        }
      });
    }
    opts.push({
      label: '复制 yt-dlp 高清下载命令',
      tag: 'CLI',
      onClick: async () => {
        const cmd = `yt-dlp -f "bestvideo+bestaudio/best" --merge-output-format mp4 "${location.href}"`;
        await navigator.clipboard.writeText(cmd);
        showMiniToast('已复制 yt-dlp 命令到剪贴板');
      }
    });

    openDlMenu(anchorEl, opts);
  }

  function injectYouTubeDownloadButton() {
    if (!IS_YT) return;

    // A. Prominent pill button right in YouTube's bottom action bar (next to Like / Share)
    const actionsRow =
      document.querySelector('ytd-watch-metadata #actions #top-level-buttons-computed') ||
      document.querySelector('#actions-inner #top-level-buttons-computed');

    if (actionsRow && !actionsRow.querySelector('.cathub-yt-toolbar-btn')) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'cathub-yt-toolbar-btn';
      btn.title = 'CatHub 下载';
      btn.appendChild(createDownloadSvg());
      const lbl = document.createElement('span');
      lbl.textContent = '下载';
      btn.appendChild(lbl);

      btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        openYouTubeDownloadOptions(btn);
      });
      actionsRow.appendChild(btn);
    }

    // B. Also keep download icon inside player bottom-right controls
    const rightControls = document.querySelector('.html5-video-player .ytp-right-controls');
    if (rightControls && !rightControls.querySelector('.cathub-yt-dl-btn')) {
      const pBtn = document.createElement('button');
      pBtn.type = 'button';
      pBtn.className = 'ytp-button cathub-dl-icon-btn cathub-yt-dl-btn';
      pBtn.title = 'CatHub: 下载 YouTube 视频';
      pBtn.appendChild(createDownloadSvg());
      pBtn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        openYouTubeDownloadOptions(pBtn);
      });
      rightControls.insertBefore(pBtn, rightControls.firstChild);
    }
  }

  // -------------------- 3.5 Douyin (抖音): AIX-style Watermark-Free In-Player Download --------------------
  function getActiveDouyinPayload(fromEl = null) {
    // 1. Direct URL match (/video/123456 or ?modal_id=123456)
    const pathMatch = location.pathname.match(/\/video\/(\d+)/);
    const modalId = new URLSearchParams(location.search).get('modal_id');
    const urlId = pathMatch?.[1] || modalId;
    if (urlId && douyinMediaById.has(urlId)) {
      return douyinMediaById.get(urlId);
    }

    // 2. Match active feed container's data-e2e-vid or desc or video <source>
    const activeContainer =
      fromEl?.closest?.('[data-e2e="feed-active-video"], [data-e2e-vid]') ||
      document.querySelector('[data-e2e="feed-active-video"]') ||
      document.querySelector('[data-e2e-vid]');

    const domVid = activeContainer?.getAttribute?.('data-e2e-vid');
    if (domVid && douyinMediaById.has(domVid)) {
      return douyinMediaById.get(domVid);
    }

    const activeVideo = activeContainer?.querySelector?.('video') || document.querySelector('video');
    const domSrc = activeVideo?.currentSrc || activeVideo?.src || activeVideo?.querySelector?.('source')?.src || '';

    // Match by video URL substring against hooked awemes
    if (domSrc && /^https?:\/\//i.test(domSrc)) {
      for (const payload of douyinMediaById.values()) {
        if (payload.videos?.some((v) => v.url === domSrc || domSrc.includes(payload.awemeId))) {
          return payload;
        }
      }
    }

    // Match by visible caption text
    const descText = (activeContainer?.querySelector?.('[data-e2e="video-desc"]')?.textContent || '').trim();
    if (descText.length >= 6) {
      const needle = descText.slice(0, 18);
      for (const payload of douyinMediaById.values()) {
        if (payload.desc && payload.desc.includes(needle)) return payload;
      }
    }

    // Fallback: direct DOM <video>/<source> URL (Douyin often puts direct douyinvod MP4 in <source>)
    if (domSrc && /^https?:\/\//i.test(domSrc)) {
      const title = sanitizeName(descText || document.title.replace(/ - 抖音$/, ''));
      return {
        awemeId: domVid || String(Date.now()),
        title,
        videos: [
          {
            kind: 'video',
            url: domSrc.replace(/\/playwm\//g, '/play/'),
            ext: 'mp4',
            quality: '无水印直链 MP4',
            label: title,
            source: '抖音',
            referer: 'https://www.douyin.com/'
          }
        ],
        images: [],
        music: null,
        cover: activeVideo?.poster || ''
      };
    }

    // Last resort: most recently captured Douyin aweme
    const all = Array.from(douyinMediaById.values());
    return all.length > 0 ? all[all.length - 1] : null;
  }

  // -------------------- 3.5 Douyin (抖音): AIX-style Right-Side Button + Clean 1080p/720p/mp3/webp Menu --------------------
  let aixMenuEl = null;
  let aixHideTimer = null;

  function createTypeSvg(kind) {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('class', 'cathub-aix-icon');
    const path = document.createElementNS(ns, 'path');
    if (kind === 'audio') {
      path.setAttribute('d', 'M12 3v10.55A4 4 0 1 0 14 17V7h4V3h-6z');
    } else if (kind === 'image') {
      path.setAttribute('d', 'M21 19V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2zM8.5 13.5l2.5 3 3.5-4.5 4.5 6H5l3.5-4.5z');
    } else {
      path.setAttribute('d', 'M4 6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6zm6 2.5v7l6-3.5-6-3.5z');
    }
    svg.appendChild(path);
    return svg;
  }

  function closeAixMenu() {
    if (aixMenuEl) aixMenuEl.classList.remove('cathub-open');
  }

  function openAixMenuForDouyin(anchorEl, payload) {
    const mount = document.fullscreenElement || document.body || document.documentElement;
    if (!mount) return;

    if (!aixMenuEl) {
      aixMenuEl = document.createElement('div');
      aixMenuEl.id = 'cathub-aix-douyin-menu';
      aixMenuEl.className = 'cathub-aix-menu';
      aixMenuEl.addEventListener('mouseenter', () => clearTimeout(aixHideTimer));
      aixMenuEl.addEventListener('mouseleave', () => {
        aixHideTimer = setTimeout(closeAixMenu, 180);
      });
      aixMenuEl.addEventListener('click', (e) => e.stopPropagation());
    }
    if (aixMenuEl.parentElement !== mount) mount.appendChild(aixMenuEl);

    while (aixMenuEl.firstChild) aixMenuEl.removeChild(aixMenuEl.firstChild);

    const safeTitle = sanitizeName(payload.title || `douyin_${payload.awemeId}`);

    const head = document.createElement('div');
    head.className = 'cathub-aix-menu-head';
    head.textContent = '选择下载内容';
    aixMenuEl.appendChild(head);

    const formatSizeMb = (bytes) => (bytes && bytes > 0 ? `${(bytes / (1024 * 1024)).toFixed(1)} MB` : '');

    const addRow = (kind, text, metaText, onClick) => {
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'cathub-aix-row';

      const left = document.createElement('span');
      left.className = 'cathub-aix-left';
      left.appendChild(createTypeSvg(kind));
      const lbl = document.createElement('span');
      lbl.textContent = text;
      left.appendChild(lbl);

      row.appendChild(left);

      if (metaText) {
        const meta = document.createElement('span');
        meta.className = 'cathub-aix-meta';
        meta.textContent = metaText;
        row.appendChild(meta);
      }

      const dlSvg = createDownloadSvg();
      dlSvg.setAttribute('class', 'cathub-aix-dl-icon');
      row.appendChild(dlSvg);

      row.addEventListener('click', async (e) => {
        e.preventDefault();
        e.stopPropagation();
        closeAixMenu();
        await onClick();
      });
      aixMenuEl.appendChild(row);
    };

    // Clean native-feeling quality labels instead of raw crawler strings
    (payload.videos || []).forEach((v, idx) => {
      const resLabel = v.resTag ? v.resTag.toUpperCase() : '高清';
      const titleLabel = idx === 0 ? `无水印原画 (${resLabel})` : `清晰度 (${resLabel})`;
      addRow('video', titleLabel, formatSizeMb(v.size), () =>
        sendDownload(v.url, `${safeTitle}_${v.resTag || 'hd'}.mp4`, 'mp4', 'video', 'https://www.douyin.com/')
      );
    });

    if (payload.images && payload.images.length > 0) {
      addRow('image', `保存全部图文 (${payload.images.length} 张)`, '原图', async () => {
        showMiniToast(`⬇ 开始保存 ${payload.images.length} 张无水印原图...`);
        for (let i = 0; i < payload.images.length; i++) {
          const im = payload.images[i];
          await sendDownload(im.url, `${safeTitle}_${i + 1}.${im.ext || 'jpg'}`, im.ext || 'jpg', 'image', 'https://www.douyin.com/');
        }
      });
    }

    if (payload.music) {
      addRow('audio', '保存背景音乐', 'MP3', () =>
        sendDownload(payload.music.url, `${safeTitle}.mp3`, 'mp3', 'audio', 'https://www.douyin.com/')
      );
    }

    if (payload.cover) {
      addRow('image', '保存视频封面', '原图', () =>
        sendDownload(payload.cover, `${safeTitle}_cover.webp`, 'webp', 'image', 'https://www.douyin.com/')
      );
    }

    if (aixMenuEl.children.length <= 1) return;

    aixMenuEl.classList.add('cathub-open');
    const rect = anchorEl.getBoundingClientRect();
    const menuW = 244;
    const menuH = aixMenuEl.offsetHeight || 220;
    const left = Math.max(12, rect.left - menuW - 14);
    let top = rect.top - 10;
    if (top + menuH > window.innerHeight - 16) top = Math.max(16, window.innerHeight - menuH - 16);
    aixMenuEl.style.left = `${Math.round(left)}px`;
    aixMenuEl.style.top = `${Math.round(top)}px`;
  }

  async function resolveActiveDouyinAsync() {
    latestResolvedDouyin = null;
    window.postMessage({ source: 'CATHUB_ISOLATED', type: 'EXTRACT_DOUYIN_FIBER' }, '*');
    await new Promise((r) => setTimeout(r, 90));
    return latestResolvedDouyin || getActiveDouyinPayload();
  }

  // ==================== 3-Layer Adaptive Positioning Engine ====================
  let savedPosForHost = null;
  let posLoaded = false;

  function loadSavedAdaptivePos() {
    if (posLoaded) return;
    posLoaded = true;
    try {
      chrome.storage?.local?.get('cathub_dl_pos_map', (data) => {
        const map = data?.cathub_dl_pos_map;
        if (map && map[HOST] && typeof map[HOST].rx === 'number' && typeof map[HOST].ry === 'number') {
          savedPosForHost = map[HOST];
        }
      });
    } catch {
      // ignore
    }
  }

  function saveAdaptivePos(rx, ry) {
    savedPosForHost = rx === null ? null : { rx, ry };
    try {
      chrome.storage?.local?.get('cathub_dl_pos_map', (data) => {
        const map = { ...(data?.cathub_dl_pos_map || {}) };
        if (rx === null) {
          delete map[HOST];
        } else {
          map[HOST] = { rx: Number(rx.toFixed(4)), ry: Number(ry.toFixed(4)) };
          const keys = Object.keys(map);
          if (keys.length > 40) delete map[keys[0]];
        }
        chrome.storage?.local?.set({ cathub_dl_pos_map: map });
      });
    } catch {
      // ignore
    }
  }

  function isPointOccludedByControl(x, y, selfBtn, mediaEl) {
    if (typeof document.elementsFromPoint !== 'function') return false;
    try {
      const stack = document.elementsFromPoint(x, y);
      for (const el of stack) {
        if (!el || el === selfBtn || selfBtn.contains(el)) continue;
        if (el === mediaEl || el === document.body || el === document.documentElement) break;
        const tag = el.tagName;
        if (
          tag === 'BUTTON' ||
          tag === 'A' ||
          tag === 'INPUT' ||
          el.getAttribute?.('role') === 'button' ||
          el.closest?.('button, a, [role="button"]')
        ) {
          return true;
        }
      }
    } catch {
      // ignore
    }
    return false;
  }

  function pickCollisionFreePosition(rect, btnW, btnH, selfBtn, mediaEl) {
    if (savedPosForHost) {
      const lx = Math.max(rect.left + 8, Math.min(rect.right - btnW - 8, rect.left + savedPosForHost.rx * rect.width));
      const ty = Math.max(rect.top + 8, Math.min(rect.bottom - btnH - 8, rect.top + savedPosForHost.ry * rect.height));
      return { left: lx, top: ty };
    }
    const pad = 12;
    const candidates = [
      { left: rect.right - btnW - pad, top: rect.top + pad }, // Top-Right
      { left: rect.left + pad, top: rect.top + pad }, // Top-Left
      { left: rect.right - btnW - pad, top: Math.max(rect.top + pad, rect.bottom - btnH - 64) }, // Bottom-Right above controls
      { left: rect.left + pad, top: Math.max(rect.top + pad, rect.bottom - btnH - 64) } // Bottom-Left above controls
    ];
    for (const c of candidates) {
      const cx = c.left + btnW / 2;
      const cy = c.top + btnH / 2;
      if (cx < 0 || cy < 0 || cx > window.innerWidth || cy > window.innerHeight) continue;
      if (!isPointOccludedByControl(cx, cy, selfBtn, mediaEl)) return c;
    }
    return candidates[0];
  }

  // Layer 1B: Geometric vertical action column detector (works even without data-e2e on Douyin 精选/图文)
  function findGeometricVerticalActionColumn(stageEl) {
    if (!stageEl || typeof window.getComputedStyle !== 'function') return null;
    const stageRect = stageEl.getBoundingClientRect();
    if (stageRect.width < 240 || stageRect.height < 240) return null;

    const candidates = stageEl.querySelectorAll('div, ul, aside');
    let best = null;
    let bestScore = 0;

    for (const el of candidates) {
      if (el.children.length < 3 || el.children.length > 9) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 28 || r.width > 96 || r.height < 130 || r.height > stageRect.height * 0.92) continue;
      // Must be inside the right 28% of the media stage
      if (r.left < stageRect.left + stageRect.width * 0.72 || r.right > stageRect.right + 16) continue;
      const cs = window.getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden') continue;
      const isCol = cs.flexDirection === 'column' || r.height > r.width * 2.2;
      if (!isCol) continue;
      const svgCount = el.querySelectorAll('svg').length;
      if (svgCount < 3) continue;
      const score = svgCount * 10 + el.children.length;
      if (score > bestScore) {
        bestScore = score;
        best = el;
      }
    }
    return best;
  }

  // Layer 1C: Geometric horizontal native control bar detector for generic HTML5 players
  function findGeometricControlBar(video) {
    if (!video || typeof window.getComputedStyle !== 'function') return null;
    const vRect = video.getBoundingClientRect();
    if (vRect.width < 240 || vRect.height < 120) return null;

    let host = video.parentElement;
    for (let i = 0; i < 4 && host && host !== document.body; i++) {
      const hRect = host.getBoundingClientRect();
      if (hRect.width >= vRect.width * 0.9 && hRect.height >= vRect.height * 0.9) {
        const bars = host.querySelectorAll('div, nav, footer');
        for (const bar of bars) {
          if (bar.classList?.contains('cathub-bottom-bar')) continue;
          const r = bar.getBoundingClientRect();
          if (r.height < 24 || r.height > 64 || r.width < vRect.width * 0.25) continue;
          if (Math.abs(r.bottom - vRect.bottom) > 72) continue;
          const cs = window.getComputedStyle(bar);
          if (cs.display !== 'flex' && cs.display !== 'inline-flex') continue;
          if (cs.flexDirection === 'column') continue;
          const iconBtns = bar.querySelectorAll('button, [role="button"], svg').length;
          if (iconBtns >= 3) return bar;
        }
      }
      host = host.parentElement;
    }
    return null;
  }

  // Layer 2 & 3: Attach a collision-free, media-bound, draggable adaptive download pill
  const adaptiveRecords = new Set();
  let adaptiveScrollBound = false;

  function syncAllAdaptivePositions() {
    for (const rec of adaptiveRecords) {
      if (!rec.mediaEl.isConnected || !rec.btn.isConnected) {
        rec.cleanup();
        continue;
      }
      rec.updatePos();
    }
  }

  function attachAdaptiveMediaButton(mediaEl, onTrigger, opts = {}) {
    if (!mediaEl || mediaEl.__cathubAdaptiveAttached) return null;
    mediaEl.__cathubAdaptiveAttached = true;
    loadSavedAdaptivePos();

    const mount = document.fullscreenElement || document.body || document.documentElement;
    if (!mount) return null;

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'cathub-adaptive-btn';
    btn.title = opts.title || 'CatHub 下载（可拖动调整位置 / 右键重置自动避让）';
    btn.appendChild(createDownloadSvg());
    const lbl = document.createElement('span');
    lbl.textContent = opts.label || '下载';
    btn.appendChild(lbl);
    mount.appendChild(btn);

    let fadeTimer = null;
    const showTemporarily = () => {
      clearTimeout(fadeTimer);
      btn.classList.add('cathub-visible');
      fadeTimer = setTimeout(() => btn.classList.remove('cathub-visible'), 1800);
    };

    const updatePos = () => {
      const rect = mediaEl.getBoundingClientRect();
      const outOfView =
        rect.width < 160 ||
        rect.height < 90 ||
        rect.bottom < 0 ||
        rect.top > window.innerHeight ||
        rect.right < 0 ||
        rect.left > window.innerWidth;
      if (outOfView) {
        btn.style.display = 'none';
        return;
      }
      btn.style.display = 'inline-flex';
      const btnW = btn.offsetWidth || 68;
      const btnH = btn.offsetHeight || 30;
      const pos = pickCollisionFreePosition(rect, btnW, btnH, btn, mediaEl);
      btn.style.left = `${Math.round(pos.left)}px`;
      btn.style.top = `${Math.round(pos.top)}px`;
    };

    // Draggable Layer 3
    let dragState = null;
    btn.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      const bRect = btn.getBoundingClientRect();
      dragState = {
        startX: e.clientX,
        startY: e.clientY,
        origLeft: bRect.left,
        origTop: bRect.top,
        moved: false
      };
      btn.setPointerCapture?.(e.pointerId);
    });

    btn.addEventListener('pointermove', (e) => {
      if (!dragState) return;
      const dx = e.clientX - dragState.startX;
      const dy = e.clientY - dragState.startY;
      if (!dragState.moved && Math.hypot(dx, dy) > 5) {
        dragState.moved = true;
        btn.classList.add('cathub-dragging');
      }
      if (!dragState.moved) return;
      const mRect = mediaEl.getBoundingClientRect();
      const btnW = btn.offsetWidth || 68;
      const btnH = btn.offsetHeight || 30;
      const nl = Math.max(mRect.left + 6, Math.min(mRect.right - btnW - 6, dragState.origLeft + dx));
      const nt = Math.max(mRect.top + 6, Math.min(mRect.bottom - btnH - 6, dragState.origTop + dy));
      btn.style.left = `${Math.round(nl)}px`;
      btn.style.top = `${Math.round(nt)}px`;
    });

    const endDrag = () => {
      if (!dragState) return;
      const wasMoved = dragState.moved;
      dragState = null;
      btn.classList.remove('cathub-dragging');
      if (wasMoved) {
        const mRect = mediaEl.getBoundingClientRect();
        const bRect = btn.getBoundingClientRect();
        if (mRect.width > 0 && mRect.height > 0) {
          const rx = (bRect.left - mRect.left) / mRect.width;
          const ry = (bRect.top - mRect.top) / mRect.height;
          saveAdaptivePos(rx, ry);
          showMiniToast('CatHub: 已记住此网站按钮位置（右键可重置）');
        }
        btn.__cathubJustDragged = Date.now();
      }
    };
    btn.addEventListener('pointerup', endDrag);
    btn.addEventListener('pointercancel', endDrag);

    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (Date.now() - (btn.__cathubJustDragged || 0) < 250) return;
      onTrigger(btn);
    });

    btn.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      e.stopPropagation();
      saveAdaptivePos(null, null);
      updatePos();
      showMiniToast('CatHub: 已重置为自动避让位置');
    });

    mediaEl.addEventListener('mousemove', showTemporarily, { passive: true });
    mediaEl.addEventListener('mouseenter', showTemporarily, { passive: true });

    let ro = null;
    if (typeof ResizeObserver === 'function') {
      ro = new ResizeObserver(() => updatePos());
      ro.observe(mediaEl);
    }

    const rec = {
      mediaEl,
      btn,
      updatePos,
      cleanup() {
        ro?.disconnect();
        btn.remove();
        mediaEl.__cathubAdaptiveAttached = false;
        adaptiveRecords.delete(rec);
      }
    };
    adaptiveRecords.add(rec);

    if (!adaptiveScrollBound) {
      adaptiveScrollBound = true;
      let rafId = 0;
      const onScrollOrResize = () => {
        if (rafId) return;
        rafId = requestAnimationFrame(() => {
          rafId = 0;
          syncAllAdaptivePositions();
        });
      };
      window.addEventListener('scroll', onScrollOrResize, { passive: true });
      window.addEventListener('resize', onScrollOrResize, { passive: true });
      document.addEventListener('fullscreenchange', onScrollOrResize);
    }

    updatePos();
    return btn;
  }

  function findDouyinActionColumn(anchor) {
    let cur = anchor.parentElement;
    for (let depth = 0; cur && depth < 5; depth++) {
      const actions = cur.querySelectorAll(
        '[data-e2e*="digg"], [data-e2e*="comment"], [data-e2e*="collect"], [data-e2e*="share"]'
      );
      if (actions.length >= 2 && cur.children.length >= 3) {
        return cur;
      }
      cur = cur.parentElement;
    }
    return null;
  }

  function injectDouyinDownloadButton() {
    if (!IS_DOUYIN) return;

    // Clean up any legacy fixed side button if an older script left it in DOM
    document.getElementById('cathub-douyin-side-btn')?.remove();

    // Layer 1A: Semantic data-e2e match on Douyin's own vertical action column
    const anchors = document.querySelectorAll(
      '[data-e2e*="digg"], [data-e2e*="video-player-share"], [data-e2e*="video-player-collect"]'
    );
    const matchedCols = new Set();
    anchors.forEach((anchor) => {
      const actionCol = findDouyinActionColumn(anchor);
      if (actionCol) matchedCols.add(actionCol);
    });

    // Layer 1B: Geometric vertical action column fallback (handles 抖音精选 / 图文详情 without data-e2e!)
    if (matchedCols.size === 0) {
      const stage =
        document.querySelector('[data-e2e="feed-active-video"]') ||
        document.querySelector('.xgplayer') ||
        document.querySelector('video')?.parentElement?.parentElement;
      const geoCol = findGeometricVerticalActionColumn(stage);
      if (geoCol) matchedCols.add(geoCol);
    }

    matchedCols.forEach((actionCol) => {
      if (actionCol.querySelector('.cathub-douyin-native-btn')) return;

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'cathub-douyin-native-btn';
      btn.title = '下载无水印视频 / 图文 / 音乐（右键直下最高清）';
      btn.appendChild(createDownloadSvg());
      const lbl = document.createElement('span');
      lbl.textContent = '下载';
      btn.appendChild(lbl);

      const showMenu = async () => {
        clearTimeout(aixHideTimer);
        const payload = await resolveActiveDouyinAsync();
        if (payload && (payload.videos?.length || payload.images?.length)) {
          openAixMenuForDouyin(btn, payload);
        }
      };

      btn.addEventListener('mouseenter', showMenu);
      btn.addEventListener('click', async (e) => {
        e.preventDefault();
        e.stopPropagation();
        const payload = await resolveActiveDouyinAsync();
        if (payload && (payload.videos?.length || payload.images?.length)) {
          openAixMenuForDouyin(btn, payload);
        } else {
          showMiniToast('CatHub: 正在解析当前视频，请稍后再试');
        }
      });
      btn.addEventListener('mouseleave', () => {
        aixHideTimer = setTimeout(closeAixMenu, 220);
      });
      btn.addEventListener('contextmenu', async (e) => {
        e.preventDefault();
        e.stopPropagation();
        closeAixMenu();
        const payload = await resolveActiveDouyinAsync();
        const best = payload?.videos?.[0];
        if (best) {
          sendDownload(best.url, `${sanitizeName(payload.title || 'douyin')}.mp4`, 'mp4', 'video', 'https://www.douyin.com/');
        }
      });

      // Insert at the top of the video's right-side native action column (right above Like ❤️)
      actionCol.insertBefore(btn, actionCol.firstChild);
    });

    // Layer 2 & 3 Fallback: If neither 1A nor 1B found a native column, anchor a collision-free pill inside the active media box
    if (matchedCols.size === 0 && !document.querySelector('.cathub-douyin-native-btn')) {
      const activeMedia =
        document.querySelector('[data-e2e="feed-active-video"] video') ||
        document.querySelector('.xgplayer video') ||
        document.querySelector('video');
      if (activeMedia) {
        attachAdaptiveMediaButton(activeMedia, async (btn) => {
          const payload = await resolveActiveDouyinAsync();
          if (payload && (payload.videos?.length || payload.images?.length)) {
            openAixMenuForDouyin(btn, payload);
          } else {
            showMiniToast('CatHub: 正在解析当前作品，请稍后再试');
          }
        });
      }
    }
  }

  // -------------------- 4. Generic Websites: 3-Layer Adaptive Video Download --------------------
  async function triggerGenericVideoDownload(video, anchorBtn) {
    const src = video.currentSrc || video.src || video.querySelector('source')?.src || '';
    if (src && /^https?:\/\//i.test(src)) {
      const ext = src.includes('.webm') ? 'webm' : 'mp4';
      await sendDownload(src, `${sanitizeName(document.title)}.${ext}`, ext, 'video', location.href);
      showMiniToast('⬇ CatHub 已开始下载视频！');
      return;
    }
    chrome.runtime.sendMessage({ type: 'CATHUB_GET_TAB_MEDIA' }, (res) => {
      const items = (res?.items || []).filter((it) => it.kind !== 'image');
      if (items.length === 0) {
        showMiniToast('💡 暂未嗅探到直链，请先播放几秒后重试或点击右上角 CatHub 图标');
        return;
      }
      const opts = items.slice(0, 8).map((it, idx) => ({
        label: (it.label || `嗅探流 #${idx + 1}`).slice(0, 22),
        tag: (it.ext || 'MP4').toUpperCase(),
        onClick: async () => {
          const ext = it.ext || 'mp4';
          await sendDownload(it.url, `${sanitizeName(document.title)}_${idx + 1}.${ext}`, ext, it.kind, location.href);
          showMiniToast('⬇ CatHub 已开始下载嗅探流！');
        }
      }));
      openDlMenu(anchorBtn, opts);
    });
  }

  function injectGenericVideoDownloadButtons() {
    if (IS_X || IS_BILI || IS_YT || IS_DOUYIN) return;
    const findAll = window.__CATHUB_FIND_ALL_VIDEOS__ || (() => Array.from(document.querySelectorAll('video')));
    findAll().forEach((video) => {
      if (video.__cathubDlBtnInjected) return;
      const rect = video.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0 && (rect.width < 160 || rect.height < 90)) return;

      // Layer 1: Try inserting directly into the player's own native bottom flex control bar
      const nativeBar = findGeometricControlBar(video);
      if (nativeBar && !nativeBar.querySelector('.cathub-native-ctrl-dl-btn')) {
        video.__cathubDlBtnInjected = true;
        const dlBtn = document.createElement('button');
        dlBtn.type = 'button';
        dlBtn.className = 'cathub-native-ctrl-dl-btn';
        dlBtn.title = 'CatHub: 下载此视频';
        dlBtn.appendChild(createDownloadSvg());
        dlBtn.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          triggerGenericVideoDownload(video, dlBtn);
        });
        nativeBar.appendChild(dlBtn);
        return;
      }

      // Layer 2 & 3: Media-bound collision-free draggable adaptive pill (never overlaps native buttons!)
      video.__cathubDlBtnInjected = true;
      attachAdaptiveMediaButton(video, (btn) => triggerGenericVideoDownload(video, btn));
    });
  }

  // -------------------- 5. Generic Websites: Bottom-Edge Hover Download Bar for Large Images --------------------
  function setupGenericImageHoverBar() {
    if (IS_X) return;

    let activeImg = null;
    let hideTimer = null;

    const bar = document.createElement('button');
    bar.type = 'button';
    bar.id = 'cathub-img-hover-bar';
    bar.className = 'cathub-img-hover-bar';
    bar.title = 'CatHub: 下载原图';
    bar.appendChild(createDownloadSvg());
    const txt = document.createElement('span');
    txt.textContent = '下载';
    bar.appendChild(txt);

    function ensureMounted() {
      if (!document.body) return false;
      if (!document.body.contains(bar)) document.body.appendChild(bar);
      return true;
    }

    function positionBarForImg(img) {
      const rect = img.getBoundingClientRect();
      if (rect.width < 200 || rect.height < 140) return false;
      const top = Math.min(window.innerHeight - 36, rect.bottom - 34);
      const left = Math.min(window.innerWidth - 86, rect.right - 78);
      if (top < 0 || left < 0) return false;
      bar.style.top = `${Math.round(top)}px`;
      bar.style.left = `${Math.round(left)}px`;
      return true;
    }

    bar.addEventListener('mouseenter', () => clearTimeout(hideTimer));
    bar.addEventListener('mouseleave', () => {
      hideTimer = setTimeout(() => {
        bar.style.display = 'none';
        activeImg = null;
      }, 180);
    });

    bar.addEventListener('click', async (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (!activeImg) return;
      const url = getBestSrcFromImg(activeImg);
      if (!url || !/^https?:\/\//i.test(url)) return;
      await sendDownload(url, `${sanitizeName(activeImg.alt || document.title)}_${Date.now()}`, '', 'image', location.href);
      showMiniToast('⬇ CatHub 已开始下载原图！');
    });

    document.addEventListener('mouseover', (e) => {
      if (!downloaderPluginEnabled) return;
      const img = e.target?.tagName === 'IMG' ? e.target : null;
      if (!img) return;
      const url = getBestSrcFromImg(img);
      if (!url || !/^https?:\/\//i.test(url) || url.startsWith('data:image/svg')) return;
      if (!ensureMounted()) return;
      if (!positionBarForImg(img)) return;
      clearTimeout(hideTimer);
      activeImg = img;
      bar.style.display = 'inline-flex';
    });

    document.addEventListener('mouseout', (e) => {
      if (e.target === activeImg && e.relatedTarget !== bar && !bar.contains(e.relatedTarget)) {
        hideTimer = setTimeout(() => {
          bar.style.display = 'none';
          activeImg = null;
        }, 200);
      }
    });

    window.addEventListener('scroll', () => {
      if (activeImg && bar.style.display !== 'none') {
        if (!positionBarForImg(activeImg)) bar.style.display = 'none';
      }
    }, { passive: true });
  }

  // -------------------- 6. AIX-Style Drag-to-Download Floating Dropzone (ALL sites & comment photos!) --------------------
  function setupDragToDownloadZone() {
    let draggedImgUrl = '';
    let draggedImgAlt = '';
    let dropzone = null;
    let titleEl = null;

    function ensureDropzone() {
      if (dropzone && document.body?.contains(dropzone)) return dropzone;
      if (!document.body) return null;

      dropzone = document.createElement('div');
      dropzone.id = 'cathub-drag-dropzone';
      dropzone.className = 'cathub-drag-dropzone';

      const inner = document.createElement('div');
      inner.className = 'cathub-drag-dropzone-inner';
      inner.appendChild(createDownloadSvg());

      titleEl = document.createElement('div');
      titleEl.className = 'cathub-drag-title';
      titleEl.textContent = '拖拽到此处完成下载';

      const subEl = document.createElement('div');
      subEl.className = 'cathub-drag-sub';
      subEl.textContent = '松手即保存原图 · CatHub';

      inner.appendChild(titleEl);
      inner.appendChild(subEl);
      dropzone.appendChild(inner);

      dropzone.addEventListener('dragover', (e) => {
        e.preventDefault();
        if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
        dropzone.classList.add('cathub-drag-over');
        if (titleEl) titleEl.textContent = '松手立即下载原图';
      });

      dropzone.addEventListener('dragleave', () => {
        dropzone.classList.remove('cathub-drag-over');
        if (titleEl) titleEl.textContent = '拖拽到此处完成下载';
      });

      dropzone.addEventListener('drop', async (e) => {
        e.preventDefault();
        e.stopPropagation();
        let targetUrl = draggedImgUrl;

        // Fallback: extract image URL from dataTransfer if dragstart target wasn't directly an <img>
        if (!targetUrl && e.dataTransfer) {
          const uri = e.dataTransfer.getData('text/uri-list') || e.dataTransfer.getData('text/plain') || '';
          if (/^https?:\/\//i.test(uri.trim())) targetUrl = uri.trim();
          if (!targetUrl) {
            const html = e.dataTransfer.getData('text/html') || '';
            const m = html.match(/src=["']([^"']+)["']/i);
            if (m && /^https?:\/\//i.test(m[1])) targetUrl = m[1];
          }
        }

        hideDropzone();

        if (!targetUrl || !/^https?:\/\//i.test(targetUrl)) {
          showMiniToast('CatHub: 未识别到有效的图片链接');
          return;
        }

        const fname = `${sanitizeName(draggedImgAlt || document.title || 'CatHub_Img')}_${Date.now()}`;
        const res = await sendDownload(targetUrl, fname, '', 'image', location.href);
        showMiniToast(res?.ok ? '⬇ CatHub 已开始下载原图！' : '图片下载失败');
      });

      document.body.appendChild(dropzone);
      return dropzone;
    }

    function hideDropzone() {
      if (dropzone) {
        dropzone.classList.remove('cathub-open', 'cathub-drag-over');
      }
      if (titleEl) titleEl.textContent = '拖拽到此处完成下载';
      draggedImgUrl = '';
      draggedImgAlt = '';
    }

    document.addEventListener('dragstart', (e) => {
      if (!downloaderPluginEnabled) return;
      const target = e.target;
      const img = target?.tagName === 'IMG' ? target : target?.querySelector?.('img');
      if (!img) return;
      const url = getBestSrcFromImg(img);
      if (!url || !/^https?:\/\//i.test(url) || url.startsWith('data:image/svg')) return;

      draggedImgUrl = url;
      draggedImgAlt = img.alt || '';

      const dz = ensureDropzone();
      if (!dz) return;

      // Position smoothly near the dragged image (prefer left side like AIX, or right if near left edge)
      const rect = img.getBoundingClientRect();
      const dzW = 224;
      const dzH = 148;
      let left = rect.left - dzW - 22;
      if (left < 16) left = Math.min(window.innerWidth - dzW - 16, rect.right + 22);
      let top = rect.top + (rect.height - dzH) / 2;
      top = Math.max(16, Math.min(window.innerHeight - dzH - 16, top));

      dz.style.left = `${Math.round(left)}px`;
      dz.style.top = `${Math.round(top)}px`;
      dz.classList.add('cathub-open');
    }, true);

    document.addEventListener('dragend', hideDropzone, true);
    window.addEventListener('blur', hideDropzone);
  }

  // -------------------- Universal DOM Media Scanner (for Popup) --------------------
  function getBestSrcFromImg(img) {
    let url = img.currentSrc || img.src || img.getAttribute('data-src') || '';
    if (img.srcset) {
      const candidates = img.srcset
        .split(',')
        .map((s) => s.trim().split(/\s+/))
        .filter((parts) => parts[0]);
      if (candidates.length > 0) {
        const last = candidates[candidates.length - 1][0];
        if (last && !last.startsWith('data:')) {
          try {
            url = new URL(last, location.href).toString();
          } catch {
            // ignore
          }
        }
      }
    }
    if (url.includes('pbs.twimg.com/media/')) {
      try {
        const u = new URL(url);
        u.searchParams.set('name', 'orig');
        url = u.toString();
      } catch {
        // ignore
      }
    }
    return url;
  }

  function scanDomMedia() {
    const videos = [];
    const images = [];
    const seenVideoUrls = new Set();
    const seenImageUrls = new Set();

    const hookedAll = [...biliHookedMedia, ...ytHookedMedia, ...xhsHookedMedia];
    for (const list of xTweetMediaMap.values()) {
      hookedAll.push(...list);
    }
    // Put active Douyin video at the very top of the Popup list!
    if (IS_DOUYIN) {
      const activeDy = getActiveDouyinPayload();
      if (activeDy) {
        if (activeDy.videos?.[0]) hookedAll.unshift({ ...activeDy.videos[0], quality: `★ 当前播放 · ${activeDy.videos[0].quality}` });
        if (activeDy.music) hookedAll.push(activeDy.music);
        if (activeDy.images?.length) hookedAll.push(...activeDy.images);
      }
      for (const dy of douyinMediaById.values()) {
        if (dy.videos?.[0]) hookedAll.push(dy.videos[0]);
        if (dy.images?.length) hookedAll.push(...dy.images);
        if (dy.music) hookedAll.push(dy.music);
      }
    }

    for (const item of hookedAll) {
      if (!item?.url) continue;
      if (item.kind === 'image') {
        if (!seenImageUrls.has(item.url)) {
          seenImageUrls.add(item.url);
          images.push(item);
        }
      } else {
        if (!seenVideoUrls.has(item.url)) {
          seenVideoUrls.add(item.url);
          videos.push(item);
        }
      }
    }

    const findAll = window.__CATHUB_FIND_ALL_VIDEOS__ || (() => Array.from(document.querySelectorAll('video')));
    findAll().forEach((v, idx) => {
      const srcs = new Set();
      if (v.currentSrc) srcs.add(v.currentSrc);
      if (v.src) srcs.add(v.src);
      v.querySelectorAll?.('source').forEach((s) => {
        if (s.src) srcs.add(s.src);
      });
      for (const s of srcs) {
        if (!s || s.startsWith('blob:') || seenVideoUrls.has(s)) continue;
        seenVideoUrls.add(s);
        videos.push({
          kind: 'video',
          url: s,
          ext: s.includes('.webm') ? 'webm' : 'mp4',
          quality: v.videoWidth ? `${v.videoWidth}x${v.videoHeight}` : '页面视频',
          label: document.title.slice(0, 48) || `视频 #${idx + 1}`,
          poster: v.poster || '',
          source: '页面 DOM'
        });
      }
    });

    document.querySelectorAll('img').forEach((img) => {
      const w = img.naturalWidth || img.width || 0;
      const h = img.naturalHeight || img.height || 0;
      if (w < 100 && h < 100) return;

      const url = getBestSrcFromImg(img);
      if (!url || url.startsWith('data:image/svg') || url.startsWith('blob:') || seenImageUrls.has(url)) return;
      if (!/^https?:\/\//i.test(url)) return;

      seenImageUrls.add(url);
      images.push({
        kind: 'image',
        url,
        poster: img.currentSrc || img.src || url,
        width: w,
        height: h,
        quality: w && h ? `${w}×${h}` : '图片',
        label: (img.alt || '').trim().slice(0, 40) || '页面图片',
        source: IS_X ? 'X/Twitter' : '页面图片'
      });
    });

    const ogImg = document.querySelector('meta[property="og:image"]')?.getAttribute('content');
    if (ogImg && /^https?:\/\//i.test(ogImg) && !seenImageUrls.has(ogImg)) {
      seenImageUrls.add(ogImg);
      images.push({
        kind: 'image',
        url: ogImg,
        poster: ogImg,
        quality: '封面图',
        label: '页面封面 (OG)',
        source: 'Meta'
      });
    }

    let platform = '通用网页';
    if (IS_X) platform = 'X / Twitter';
    else if (IS_BILI) platform = 'B站 (Bilibili)';
    else if (IS_YT) platform = 'YouTube';
    else if (IS_DOUYIN) platform = '抖音 (Douyin)';
    else if (IS_XHS) platform = '小红书';

    return {
      ok: true,
      platform,
      title: document.title,
      pageUrl: location.href,
      isBili: IS_BILI,
      isYT: IS_YT,
      isDouyin: IS_DOUYIN,
      ytMeta,
      videos,
      images: images.slice(0, 80)
    };
  }

  // -------------------- Observer, Shortcut (Alt+D) & Modular Plugin Lifecycle --------------------
  const IS_KNOWN_MEDIA_SITE = IS_X || IS_BILI || IS_YT || IS_DOUYIN || IS_XHS;

  function scanInPageButtons() {
    if (!downloaderPluginEnabled || document.hidden) return;
    if (IS_X) injectXDownloadButtons();
    else if (IS_BILI) injectBilibiliDownloadButton();
    else if (IS_YT) injectYouTubeDownloadButton();
    else if (IS_DOUYIN) injectDouyinDownloadButton();
    else if (document.querySelector('video')) injectGenericVideoDownloadButtons();
  }

  let scanDebounceTimer = null;
  function scheduleScanInPageButtons() {
    if (!downloaderPluginEnabled || document.hidden || scanDebounceTimer) return;
    scanDebounceTimer = setTimeout(() => {
      scanDebounceTimer = null;
      scanInPageButtons();
    }, 320);
  }

  // Zero-intrusion keyboard shortcut: Alt+D triggers download on any site
  document.addEventListener('keydown', async (e) => {
    if (!downloaderPluginEnabled) return;
    if (!e.altKey || e.ctrlKey || e.metaKey || e.code !== 'KeyD') return;
    const tag = (e.target?.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || e.target?.isContentEditable) return;
    e.preventDefault();
    if (IS_DOUYIN) {
      const payload = await resolveActiveDouyinAsync();
      const best = payload?.videos?.[0] || payload?.images?.[0];
      if (best) {
        const ext = best.ext || (best.kind === 'image' ? 'jpg' : 'mp4');
        await sendDownload(best.url, `${sanitizeName(payload.title || 'douyin')}.${ext}`, ext, best.kind, 'https://www.douyin.com/');
      } else {
        showMiniToast('CatHub: 暂未解析到当前抖音作品');
      }
    } else if (IS_BILI) {
      triggerBiliMergedDownload(null);
    } else {
      const v = document.querySelector('video');
      if (v) {
        triggerGenericVideoDownload(v, v);
      } else {
        showMiniToast('CatHub: 当前页面无视频，可拖图片下载或点右上角扩展图标');
      }
    }
  });

  let dlObserver = null;
  let dlIntervalId = null;
  let helperUiInitialized = false;

  function teardownDownloaderPlugin() {
    clearTimeout(scanDebounceTimer);
    scanDebounceTimer = null;
    if (dlObserver) {
      dlObserver.disconnect();
      dlObserver = null;
    }
    if (dlIntervalId) {
      clearInterval(dlIntervalId);
      dlIntervalId = null;
    }
    for (const rec of Array.from(adaptiveRecords)) {
      rec.cleanup();
    }
    closeDlMenu();
    closeAixMenu();
    document
      .querySelectorAll(
        '.cathub-x-dl-btn, .cathub-bili-toolbar-btn, .cathub-bili-dl-btn, .cathub-yt-action-btn, .cathub-yt-dl-btn, .cathub-douyin-native-btn, .cathub-native-ctrl-dl-btn, .cathub-adaptive-btn, #cathub-img-hover-bar, #cathub-drag-dropzone, #cathub-shared-dl-menu, #cathub-aix-douyin-menu'
      )
      .forEach((el) => el.remove());
    document.querySelectorAll('video').forEach((v) => {
      v.__cathubDlBtnInjected = false;
      v.__cathubAdaptiveAttached = false;
    });
  }

  function activateDownloaderPlugin() {
    if (!downloaderPluginEnabled) return;
    if (IS_KNOWN_MEDIA_SITE) {
      window.postMessage({ source: 'CATHUB_ISOLATED', type: 'REQUEST_SYNC' }, '*');
      setTimeout(() => window.postMessage({ source: 'CATHUB_ISOLATED', type: 'REQUEST_SYNC' }, '*'), 1200);
    }
    if (!helperUiInitialized) {
      helperUiInitialized = true;
      setupGenericImageHoverBar();
      setupDragToDownloadZone();
    }
    scanInPageButtons();
    if (!dlObserver) {
      dlObserver = new MutationObserver(() => scheduleScanInPageButtons());
      dlObserver.observe(document.documentElement, { childList: true, subtree: true });
    }
    if (!dlIntervalId) {
      dlIntervalId = setInterval(() => {
        if (downloaderPluginEnabled && !document.hidden) {
          scanInPageButtons();
          if (adaptiveRecords.size > 0) syncAllAdaptivePositions();
        }
      }, 4000);
    }
  }

  document.addEventListener('visibilitychange', () => {
    if (downloaderPluginEnabled && !document.hidden) scheduleScanInPageButtons();
  });

  if (chrome.storage?.local?.get) {
    chrome.storage.local.get(['cathub_plugins'], (res) => {
      downloaderPluginEnabled = res?.cathub_plugins?.downloader !== false;
      if (downloaderPluginEnabled) activateDownloaderPlugin();
      else teardownDownloaderPlugin();
    });
  } else {
    activateDownloaderPlugin();
  }

  chrome.storage?.onChanged?.addListener((changes, area) => {
    if (area !== 'local' || !changes.cathub_plugins?.newValue) return;
    const nextEnabled = changes.cathub_plugins.newValue.downloader !== false;
    if (nextEnabled === downloaderPluginEnabled) return;
    downloaderPluginEnabled = nextEnabled;
    if (downloaderPluginEnabled) activateDownloaderPlugin();
    else teardownDownloaderPlugin();
  });

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || !msg.type) return;

    if (msg.type === 'CATHUB_SCAN_DOM_MEDIA') {
      sendResponse(scanDomMedia());
      return false;
    }

    if (msg.type === 'CATHUB_GET_BILI_MERGED_MP4') {
      fetchBilibiliMergedMp4().then((item) => {
        sendResponse({ ok: Boolean(item), item });
      });
      return true;
    }
  });
})();
