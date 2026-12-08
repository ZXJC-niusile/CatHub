// CatHub Popup Hub Script
// Unified Speed Controller (fallback & remote) + Universal Media Downloader + Settings.

const HIGH_SPEEDS = [2.25, 2.5, 2.75, 3, 3.5, 3.75, 4, 4.5, 4.75, 5];
const STD_SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];

let activeTab = null;
let currentVideos = [];
let currentImages = [];
let currentDomInfo = null;

function showToast(msg) {
  const el = document.getElementById('popup-toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(el.__t);
  el.__t = setTimeout(() => el.classList.add('hidden'), 2000);
}

function formatBytes(bytes) {
  if (!bytes || bytes <= 0) return '';
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function sanitizeFilename(name) {
  return (name || `cathub_${Date.now()}`)
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, '_')
    .replace(/\s+/g, '_')
    .slice(0, 80);
}

// -------------------- Tabs & Navigation --------------------
document.querySelectorAll('.tab-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.tab-btn').forEach((b) => b.classList.remove('active'));
    document.querySelectorAll('.tab-panel').forEach((p) => p.classList.remove('active'));
    btn.classList.add('active');
    document.getElementById(`tab-${btn.dataset.tab}`).classList.add('active');
    if (btn.dataset.tab === 'media') {
      loadMediaForActiveTab();
    }
  });
});

document.querySelectorAll('.sub-tab').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.sub-tab').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    const isVideos = btn.dataset.sub === 'videos';
    document.getElementById('media-videos-list').classList.toggle('hidden', !isVideos);
    document.getElementById('media-images-wrap').classList.toggle('hidden', isVideos);
  });
});

document.getElementById('btn-open-newtab').addEventListener('click', () => {
  chrome.tabs.create({ url: chrome.runtime.getURL('newtab/newtab.html') });
});

// -------------------- Speed Controller --------------------
function renderSpeedButtons(activeRate = 1) {
  const highGrid = document.getElementById('high-speed-grid');
  const stdGrid = document.getElementById('std-speed-grid');
  highGrid.innerHTML = '';
  stdGrid.innerHTML = '';

  const makeBtn = (speed) => {
    const btn = document.createElement('button');
    btn.className = 'speed-btn' + (Math.abs(speed - activeRate) < 0.01 ? ' active' : '');
    btn.textContent = `${speed}x`;
    btn.addEventListener('click', () => setTabSpeed(speed));
    return btn;
  };

  HIGH_SPEEDS.forEach((s) => highGrid.appendChild(makeBtn(s)));
  STD_SPEEDS.forEach((s) => stdGrid.appendChild(makeBtn(s)));
}

async function queryVideoState() {
  const card = document.getElementById('video-status-card');
  const textEl = document.getElementById('video-status-text');
  const pillEl = document.getElementById('current-speed-badge');

  if (!activeTab?.id || /^(chrome|edge|about):/i.test(activeTab.url || '')) {
    textEl.textContent = '系统页面不支持视频倍速控制';
    renderSpeedButtons(1);
    return;
  }

  try {
    const res = await chrome.tabs.sendMessage(activeTab.id, { type: 'CATHUB_GET_VIDEO_STATE' });
    if (res && res.ok) {
      if (res.isLive) {
        card.className = 'status-card live';
        textEl.textContent = '检测到直播视频（已按设置跳过倍速）';
        pillEl.textContent = 'LIVE';
        renderSpeedButtons(1);
      } else if (res.nonLiveCount > 0) {
        card.className = 'status-card ready';
        textEl.textContent = `已检测到 ${res.nonLiveCount} 个非直播视频`;
        const rate = parseFloat(Number(res.currentRate || 1).toFixed(2));
        pillEl.textContent = `${rate}x`;
        renderSpeedButtons(rate);
      } else {
        card.className = 'status-card';
        textEl.textContent = '当前页面暂未检测到视频（点击倍速可强制尝试）';
        pillEl.textContent = '1x';
        renderSpeedButtons(1);
      }
      return;
    }
  } catch {
    // Content script might not be loaded yet; fallback will use scripting API
  }

  card.className = 'status-card';
  textEl.textContent = '点击下方倍速将直接应用到当前标签页视频';
  renderSpeedButtons(1);
}

async function setTabSpeed(rate) {
  if (!activeTab?.id) return;
  const num = Math.max(0.25, Math.min(16, Number(rate)));
  if (!Number.isFinite(num)) return;

  let applied = false;
  try {
    const res = await chrome.tabs.sendMessage(activeTab.id, { type: 'CATHUB_SET_SPEED', rate: num });
    applied = Boolean(res?.ok);
  } catch {
    applied = false;
  }

  // Fallback via chrome.scripting.executeScript across all frames (handles iframes / unhooked pages)
  if (!applied && !/^(chrome|edge|about):/i.test(activeTab.url || '')) {
    try {
      const results = await chrome.scripting.executeScript({
        target: { tabId: activeTab.id, allFrames: true },
        func: (r) => {
          let count = 0;
          document.querySelectorAll('video').forEach((v) => {
            if (v.readyState >= 1 && v.duration === Infinity) return;
            v.playbackRate = r;
            count++;
          });
          return count;
        },
        args: [num]
      });
      applied = results.some((r) => (r.result || 0) > 0);
    } catch {
      // ignore
    }
  }

  const label = `${parseFloat(num.toFixed(2))}x`;
  document.getElementById('current-speed-badge').textContent = label;
  renderSpeedButtons(num);
  showToast(applied ? `⚡ 已切换至 ${label}` : `已尝试设置 ${label}（未发现非直播视频）`);
}

document.getElementById('btn-reset-speed').addEventListener('click', () => setTabSpeed(1));
document.getElementById('btn-apply-custom-speed').addEventListener('click', () => {
  const val = parseFloat(document.getElementById('custom-speed-input').value);
  if (Number.isFinite(val)) setTabSpeed(val);
});

// -------------------- Universal Media Downloader --------------------
async function loadMediaForActiveTab() {
  if (!activeTab?.id) return;

  const [bgRes, domRes] = await Promise.all([
    chrome.runtime.sendMessage({ type: 'CATHUB_GET_TAB_MEDIA', tabId: activeTab.id }).catch(() => ({ items: [] })),
    chrome.tabs.sendMessage(activeTab.id, { type: 'CATHUB_SCAN_DOM_MEDIA' }).catch(() => null)
  ]);

  currentDomInfo = domRes;
  const videoMap = new Map();
  const imageMap = new Map();

  // Merge DOM & Hooked items first (better labels)
  if (domRes?.ok) {
    (domRes.videos || []).forEach((v) => {
      if (v.url) videoMap.set(v.url, v);
    });
    (domRes.images || []).forEach((img) => {
      if (img.url) imageMap.set(img.url, img);
    });
  }

  // Merge background network-sniffed items
  (bgRes?.items || []).forEach((item) => {
    if (!item?.url) return;
    if (item.kind === 'image') {
      if (!imageMap.has(item.url)) imageMap.set(item.url, item);
    } else {
      if (!videoMap.has(item.url)) videoMap.set(item.url, item);
    }
  });

  currentVideos = Array.from(videoMap.values());
  currentImages = Array.from(imageMap.values());

  document.getElementById('video-count').textContent = String(currentVideos.length);
  document.getElementById('image-count').textContent = String(currentImages.length);
  document.getElementById('media-count-badge').textContent = String(currentVideos.length + currentImages.length);

  renderPlatformActions();
  renderVideosList();
  renderImagesGrid();
}

function renderPlatformActions() {
  const box = document.getElementById('platform-actions');
  box.innerHTML = '';
  const url = activeTab?.url || '';

  if (url.includes('bilibili.com/video/')) {
    const btn = document.createElement('button');
    btn.className = 'platform-banner-btn';
    btn.textContent = '🎬 一键解析并下载 B站 完整 MP4（含声音）';
    btn.addEventListener('click', async () => {
      btn.textContent = '⏳ 正在解析 B站 MP4 直链...';
      try {
        const res = await chrome.tabs.sendMessage(activeTab.id, { type: 'CATHUB_GET_BILI_MERGED_MP4' });
        if (res?.ok && res.item) {
          const fname = `${sanitizeFilename(res.item.label)}.mp4`;
          await chrome.runtime.sendMessage({
            type: 'CATHUB_DOWNLOAD',
            url: res.item.url,
            filename: fname,
            ext: 'mp4',
            kind: 'video',
            referer: 'https://www.bilibili.com/'
          });
          showToast('⬇ 已开始下载 B站 完整 MP4！');
          loadMediaForActiveTab();
        } else {
          showToast('未能获取合并 MP4，请从下方列表下载 DASH 流');
        }
      } catch {
        showToast('解析失败，请刷新 B站 页面后重试');
      }
      btn.textContent = '🎬 一键解析并下载 B站 完整 MP4（含声音）';
    });
    box.appendChild(btn);
    box.classList.remove('hidden');
  } else if (url.includes('douyin.com')) {
    const activeVideo = currentVideos.find((v) => v.kind === 'video' && (v.quality || '').includes('当前播放')) || currentVideos.find((v) => v.kind === 'video');
    if (activeVideo) {
      const btn = document.createElement('button');
      btn.className = 'platform-banner-btn';
      btn.textContent = '⬇ 一键下载当前播放的抖音无水印视频 (MP4)';
      btn.addEventListener('click', async () => {
        const fname = `${sanitizeFilename(activeVideo.label || 'douyin_video')}.mp4`;
        const res = await chrome.runtime.sendMessage({
          type: 'CATHUB_DOWNLOAD',
          url: activeVideo.url,
          filename: fname,
          ext: 'mp4',
          kind: 'video',
          referer: 'https://www.douyin.com/'
        });
        showToast(res?.ok ? '⬇ 已开始下载抖音无水印视频！' : `下载失败: ${res?.error || '请点击页面右下角下载按钮'}`);
      });
      box.appendChild(btn);
      box.classList.remove('hidden');
    } else {
      box.classList.add('hidden');
    }
  } else if (url.includes('youtube.com/watch') || url.includes('youtube.com/shorts/')) {
    const btn = document.createElement('button');
    btn.className = 'platform-banner-btn';
    btn.textContent = '📋 复制 yt-dlp 高清下载命令（若直链受加密保护）';
    btn.addEventListener('click', async () => {
      const cmd = `yt-dlp -f "bestvideo+bestaudio/best" --merge-output-format mp4 "${url}"`;
      await navigator.clipboard.writeText(cmd);
      showToast('已复制 yt-dlp 命令到剪贴板');
    });
    box.appendChild(btn);
    box.classList.remove('hidden');
  } else {
    box.classList.add('hidden');
  }
}

function renderVideosList() {
  const container = document.getElementById('media-videos-list');
  container.innerHTML = '';

  if (currentVideos.length === 0) {
    container.innerHTML = `
      <div class="empty-state">
        暂未检测到视频/音频流。<br/>
        请先点击播放页面上的视频，然后点击右上角 <strong>↻ 刷新</strong>。
      </div>
    `;
    return;
  }

  currentVideos.forEach((item, idx) => {
    const row = document.createElement('div');
    row.className = 'media-item';

    const info = document.createElement('div');
    info.className = 'media-info';

    const title = document.createElement('div');
    title.className = 'media-title';
    title.textContent = item.label || activeTab?.title || `媒体 #${idx + 1}`;
    title.title = item.url;

    const meta = document.createElement('div');
    meta.className = 'media-meta';

    const srcTag = document.createElement('span');
    srcTag.className = 'tag' + (item.kind === 'audio' ? ' audio' : '');
    srcTag.textContent = item.source || (item.kind === 'audio' ? '音频' : '视频');
    meta.appendChild(srcTag);

    if (item.quality) {
      const q = document.createElement('span');
      q.textContent = item.quality;
      meta.appendChild(q);
    }
    if (item.ext) {
      const e = document.createElement('span');
      e.textContent = item.ext.toUpperCase();
      meta.appendChild(e);
    }
    if (item.size) {
      const s = document.createElement('span');
      s.textContent = formatBytes(item.size);
      meta.appendChild(s);
    }

    info.appendChild(title);
    info.appendChild(meta);

    const actions = document.createElement('div');
    actions.className = 'media-actions';

    const copyBtn = document.createElement('button');
    copyBtn.className = 'btn-ghost small';
    copyBtn.textContent = '复制';
    copyBtn.addEventListener('click', async () => {
      await navigator.clipboard.writeText(item.url);
      showToast('已复制媒体链接');
    });

    const dlBtn = document.createElement('button');
    dlBtn.className = 'btn-primary small';
    dlBtn.textContent = '下载';
    dlBtn.addEventListener('click', async () => {
      const ext = item.ext || (item.kind === 'audio' ? 'm4a' : 'mp4');
      const fname = `${sanitizeFilename(item.label || activeTab?.title || 'CatHub_Media')}_${idx + 1}.${ext}`;
      const res = await chrome.runtime.sendMessage({
        type: 'CATHUB_DOWNLOAD',
        url: item.url,
        filename: fname,
        ext,
        kind: item.kind,
        referer: item.referer || activeTab?.url || ''
      });
      showToast(res?.ok ? '⬇ 已开始下载！' : `下载失败: ${res?.error || '未知错误'}`);
    });

    actions.appendChild(copyBtn);
    actions.appendChild(dlBtn);

    row.appendChild(info);
    row.appendChild(actions);
    container.appendChild(row);
  });
}

function renderImagesGrid() {
  const grid = document.getElementById('media-images-grid');
  grid.innerHTML = '';

  if (currentImages.length === 0) {
    grid.innerHTML = `<div class="empty-state" style="grid-column:1/-1;">当前页面未扫描到大于 100px 的图片。</div>`;
    return;
  }

  currentImages.forEach((img, idx) => {
    const card = document.createElement('div');
    card.className = 'img-card';
    card.title = '点击下载原图';

    const el = document.createElement('img');
    el.src = img.poster || img.url;
    el.loading = 'lazy';

    const overlay = document.createElement('div');
    overlay.className = 'img-card-overlay';
    overlay.innerHTML = `<span>${img.quality || '原图'}</span><span>⬇</span>`;

    card.appendChild(el);
    card.appendChild(overlay);

    card.addEventListener('click', async () => {
      const fname = `${sanitizeFilename(activeTab?.title || 'CatHub_Img')}_${idx + 1}`;
      const res = await chrome.runtime.sendMessage({
        type: 'CATHUB_DOWNLOAD',
        url: img.url,
        filename: fname,
        ext: img.ext || '',
        kind: 'image',
        referer: activeTab?.url || ''
      });
      showToast(res?.ok ? '⬇ 已开始下载图片！' : '图片下载失败');
    });

    grid.appendChild(card);
  });
}

document.getElementById('btn-refresh-media').addEventListener('click', () => {
  loadMediaForActiveTab();
  showToast('已刷新页面媒体');
});

document.getElementById('btn-download-all-images').addEventListener('click', async () => {
  if (currentImages.length === 0) return;
  const count = Math.min(currentImages.length, 30);
  showToast(`⬇ 正在批量下载前 ${count} 张图片...`);
  for (let i = 0; i < count; i++) {
    const img = currentImages[i];
    await chrome.runtime.sendMessage({
      type: 'CATHUB_DOWNLOAD',
      url: img.url,
      filename: `${sanitizeFilename(activeTab?.title || 'CatHub_Img')}_${i + 1}`,
      ext: img.ext || '',
      kind: 'image',
      referer: activeTab?.url || ''
    });
  }
});

// -------------------- Settings --------------------
function initSettings() {
  const optDownloader = document.getElementById('opt-downloader-enabled');
  const optSpeed = document.getElementById('opt-speed-enabled');
  const optRemember = document.getElementById('opt-remember-speed');
  const optShortcuts = document.getElementById('opt-shortcuts-enabled');

  chrome.storage.local.get(['cathub_settings', 'cathub_plugins'], (res) => {
    const s = {
      speedEnabled: true,
      rememberSpeed: false,
      shortcutsEnabled: true,
      ...(res?.cathub_settings || {})
    };
    const p = {
      downloader: true,
      speed: s.speedEnabled,
      trending: true,
      ...(res?.cathub_plugins || {})
    };
    if (optDownloader) optDownloader.checked = p.downloader !== false;
    optSpeed.checked = p.speed !== false;
    optRemember.checked = s.rememberSpeed;
    optShortcuts.checked = s.shortcutsEnabled;
  });

  const save = () => {
    chrome.storage.local.get(['cathub_settings', 'cathub_plugins'], (res) => {
      const nextSettings = {
        ...(res?.cathub_settings || {}),
        speedEnabled: optSpeed.checked,
        rememberSpeed: optRemember.checked,
        shortcutsEnabled: optShortcuts.checked
      };
      const nextPlugins = {
        downloader: true,
        speed: true,
        trending: true,
        ...(res?.cathub_plugins || {}),
        downloader: optDownloader ? optDownloader.checked : true,
        speed: optSpeed.checked
      };
      chrome.storage.local.set({ cathub_settings: nextSettings, cathub_plugins: nextPlugins });
      showToast('插件开关已实时生效');
    });
  };

  if (optDownloader) optDownloader.addEventListener('change', save);
  optSpeed.addEventListener('change', save);
  optRemember.addEventListener('change', save);
  optShortcuts.addEventListener('change', save);
}

// -------------------- Init --------------------
(async function init() {
  initSettings();
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  activeTab = tab || null;
  await queryVideoState();
  // Preload media count badge quietly
  loadMediaForActiveTab();
})();
