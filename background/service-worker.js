// CatHub Background Service Worker (Manifest V3)
// Handles network media sniffing, downloads with Referer rules, context menus, and cross-component messaging.

const MEDIA_EXT_RE = /\.(mp4|webm|m4v|mov|flv|m3u8|mpd|mp3|m4a|flac|aac|ogg|wav|opus|gif)(\?|$|#)/i;
const DOC_EXT_RE = /\.(pdf|docx?|pptx?|xlsx?|epub)(\?|$|#)/i;
const VIDEO_CDN_RE = /(douyinvod\.com|bytevcloudapi\.com|zjcdn\.com|snssdk\.com|xhscdn\.com|bilivideo\.(?:com|cn)|googlevideo\.com|video\.twimg\.com|tiktokcdn|kwaicdn|weibocdn)/i;
const IGNORE_URL_RE = /^(chrome|edge|chrome-extension|about|data|blob):/i;
const MAX_ITEMS_PER_TAB = 40;
const MAX_TRACKED_TABS = 30;

// Modular plugin switch state (synced with chrome.storage.local.cathub_plugins)
let downloaderPluginEnabled = true;
chrome.storage.local.get(['cathub_plugins'], (res) => {
  if (res?.cathub_plugins && typeof res.cathub_plugins.downloader === 'boolean') {
    downloaderPluginEnabled = res.cathub_plugins.downloader;
  }
});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.cathub_plugins?.newValue && typeof changes.cathub_plugins.newValue.downloader === 'boolean') {
    downloaderPluginEnabled = changes.cathub_plugins.newValue.downloader;
    if (!downloaderPluginEnabled) {
      tabMediaMap.clear();
      chrome.tabs.query({}, (tabs) => {
        for (const t of tabs || []) {
          if (typeof t.id === 'number') chrome.action.setBadgeText({ tabId: t.id, text: '' }).catch(() => {});
        }
      });
    }
  }
});

// In-memory cache backed by chrome.storage.session
const tabMediaMap = new Map();

async function loadSessionMedia() {
  try {
    const data = await chrome.storage.session.get('cathub_tab_media');
    if (data && data.cathub_tab_media) {
      for (const [tabIdStr, list] of Object.entries(data.cathub_tab_media)) {
        tabMediaMap.set(Number(tabIdStr), list);
      }
    }
  } catch (e) {
    // ignore
  }
}

let saveTimer = null;
function scheduleSaveSessionMedia() {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    try {
      const obj = {};
      for (const [tabId, list] of tabMediaMap.entries()) {
        obj[String(tabId)] = list;
      }
      await chrome.storage.session.set({ cathub_tab_media: obj });
    } catch (e) {
      // ignore
    }
  }, 400);
}

loadSessionMedia();

// Normalize URL for deduplication (strip range/rn/rbuf query params on streaming chunks)
function normalizeMediaKey(url) {
  try {
    const u = new URL(url);
    if (u.hostname.includes('googlevideo.com')) {
      u.searchParams.delete('range');
      u.searchParams.delete('rn');
      u.searchParams.delete('rbuf');
      u.searchParams.delete('ump');
      return `${u.origin}${u.pathname}?itag=${u.searchParams.get('itag') || ''}&mime=${u.searchParams.get('mime') || ''}`;
    }
    if (u.hostname.includes('douyinvod.com') || u.hostname.includes('zjcdn.com')) {
      // Douyin serves same video across mirror nodes with identical pathname or video_id param
      const vid = u.searchParams.get('video_id') || u.pathname;
      return `douyin:${vid}`;
    }
    return `${u.origin}${u.pathname}${u.search}`;
  } catch {
    return url;
  }
}

function updateTabBadge(tabId) {
  if (typeof tabId !== 'number' || tabId < 0) return;
  const list = tabMediaMap.get(tabId) || [];
  const count = list.filter((x) => x.kind === 'video' || x.kind === 'audio' || x.kind === 'stream').length;
  chrome.action.setBadgeBackgroundColor({ tabId, color: '#18181b' }).catch(() => {});
  chrome.action.setBadgeText({ tabId, text: count > 0 ? String(Math.min(count, 99)) : '' }).catch(() => {});
}

function addMediaToTab(tabId, item) {
  if (tabId < 0 || !item || !item.url || IGNORE_URL_RE.test(item.url)) return;
  let list = tabMediaMap.get(tabId);
  if (!list) {
    list = [];
    tabMediaMap.set(tabId, list);
    while (tabMediaMap.size > MAX_TRACKED_TABS) {
      tabMediaMap.delete(tabMediaMap.keys().next().value);
    }
  }
  const key = normalizeMediaKey(item.url);
  const existingIdx = list.findIndex((x) => normalizeMediaKey(x.url) === key);
  if (existingIdx >= 0) {
    const existing = list[existingIdx];
    list[existingIdx] = {
      ...existing,
      ...item,
      size: Math.max(existing.size || 0, item.size || 0),
      label: item.label || existing.label,
      quality: item.quality || existing.quality,
      awemeId: item.awemeId || existing.awemeId,
      poster: item.poster || existing.poster,
      timestamp: Date.now()
    };
  } else {
    list.unshift({
      ...item,
      timestamp: Date.now()
    });
    if (list.length > MAX_ITEMS_PER_TAB) {
      list.length = MAX_ITEMS_PER_TAB;
    }
  }
  updateTabBadge(tabId);
  scheduleSaveSessionMedia();
}

// AIX-grade Passive Network Sniffer via webRequest (handles 206 Content-Range, octet-stream on video CDNs, audio, docs)
chrome.webRequest.onHeadersReceived.addListener(
  (details) => {
    if (!downloaderPluginEnabled) return;
    if (details.tabId < 0 || IGNORE_URL_RE.test(details.url)) return;
    if (details.statusCode < 200 || details.statusCode >= 300) return;

    const headers = details.responseHeaders || [];
    let contentType = '';
    let contentLength = 0;
    let totalRangeSize = 0;

    for (const h of headers) {
      const name = (h.name || '').toLowerCase();
      if (name === 'content-type') contentType = (h.value || '').toLowerCase();
      if (name === 'content-length') contentLength = parseInt(h.value || '0', 10) || 0;
      if (name === 'content-range') {
        // e.g. "bytes 0-524287/18432910" -> extract true total file size 18432910
        const m = (h.value || '').match(/\/(\d+)\s*$/);
        if (m) totalRangeSize = parseInt(m[1], 10) || 0;
      }
    }

    const effectiveSize = Math.max(totalRangeSize, contentLength);
    const isVideoMime = contentType.startsWith('video/');
    const isAudioMime = contentType.startsWith('audio/');
    const isOctetVideoCdn =
      (contentType.includes('octet-stream') || contentType === '') &&
      (VIDEO_CDN_RE.test(details.url) || /mime_type=video/i.test(details.url));
    const isHlsDash =
      contentType.includes('mpegurl') ||
      contentType.includes('dash+xml') ||
      /\.(m3u8|mpd)(\?|$)/i.test(details.url);
    const isMediaExt = MEDIA_EXT_RE.test(details.url);
    const isDoc =
      contentType.includes('application/pdf') ||
      DOC_EXT_RE.test(details.url);

    if (!isVideoMime && !isAudioMime && !isOctetVideoCdn && !isHlsDash && !isMediaExt && !isDoc) return;

    // Skip tiny init/probe pings (< 30KB) unless m3u8/mpd/doc
    if (!isHlsDash && !isDoc && effectiveSize > 0 && effectiveSize < 30720) return;

    let kind = 'video';
    if (isDoc) {
      kind = 'doc';
    } else if (isAudioMime || /\.(mp3|m4a|flac|aac|ogg|wav|opus)(\?|$)/i.test(details.url) || /mime_type=audio/i.test(details.url)) {
      kind = 'audio';
    } else if (isHlsDash) {
      kind = 'stream';
    }

    let ext = 'mp4';
    if (isDoc) {
      ext = guessExtension(details.url, 'pdf');
    } else if (contentType.includes('webm') || /\.webm(\?|$)/i.test(details.url)) ext = 'webm';
    else if (contentType.includes('mpegurl') || /\.m3u8(\?|$)/i.test(details.url)) ext = 'm3u8';
    else if (contentType.includes('dash+xml') || /\.mpd(\?|$)/i.test(details.url)) ext = 'mpd';
    else if (contentType.includes('audio/mpeg') || /\.mp3(\?|$)/i.test(details.url)) ext = 'mp3';
    else if (contentType.includes('audio/mp4') || /\.m4a(\?|$)/i.test(details.url)) ext = 'm4a';
    else if (/\.flac(\?|$)/i.test(details.url)) ext = 'flac';
    else if (/\.flv(\?|$)/i.test(details.url)) ext = 'flv';
    else if (/\.mov(\?|$)/i.test(details.url)) ext = 'mov';
    else if (/\.m4s(\?|$)/i.test(details.url)) ext = 'm4s';

    let sourceTag = '网络嗅探';
    let referer = details.initiator || '';
    try {
      const host = new URL(details.url).hostname;
      if (host.includes('douyinvod') || host.includes('zjcdn') || host.includes('bytevcloudapi')) {
        sourceTag = '抖音';
        referer = 'https://www.douyin.com/';
      } else if (host.includes('xhscdn')) {
        sourceTag = '小红书';
        referer = 'https://www.xiaohongshu.com/';
      } else if (host.includes('twimg.com')) {
        sourceTag = 'X/Twitter';
        referer = 'https://x.com/';
      } else if (host.includes('bilivideo') || host.includes('akamaized')) {
        sourceTag = 'B站';
        referer = 'https://www.bilibili.com/';
      } else if (host.includes('googlevideo.com')) {
        sourceTag = 'YouTube';
      } else if (host.includes('kwaicdn')) {
        sourceTag = '快手';
      }
    } catch {
      // ignore
    }

    addMediaToTab(details.tabId, {
      url: details.url,
      kind,
      ext,
      mime: contentType,
      size: effectiveSize,
      source: sourceTag,
      referer
    });
  },
  { urls: ['<all_urls>'] },
  ['responseHeaders']
);

// Clean up tab media on navigation or tab close
chrome.tabs.onRemoved.addListener((tabId) => {
  if (tabMediaMap.delete(tabId)) {
    scheduleSaveSessionMedia();
  }
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.url) {
    // On SPA sites like Douyin/X, keep feed media if origin stayed the same; clear only on host change
    try {
      const list = tabMediaMap.get(tabId);
      if (list && list.length > 0) {
        const newHost = new URL(changeInfo.url).hostname;
        if (!newHost.includes('douyin.com') && !newHost.includes('x.com') && !newHost.includes('twitter.com')) {
          tabMediaMap.delete(tabId);
          updateTabBadge(tabId);
          scheduleSaveSessionMedia();
        }
      }
    } catch {
      tabMediaMap.delete(tabId);
      updateTabBadge(tabId);
      scheduleSaveSessionMedia();
    }
  }
});

// Setup default declarativeNetRequest rules for Bilibili, Douyin, and Xiaohongshu CDNs
async function setupDefaultDnrRules() {
  try {
    const existing = await chrome.declarativeNetRequest.getDynamicRules();
    const removeIds = existing.map((r) => r.id);
    await chrome.declarativeNetRequest.updateDynamicRules({
      removeRuleIds: removeIds,
      addRules: [
        {
          id: 1001,
          priority: 1,
          action: {
            type: 'modifyHeaders',
            requestHeaders: [{ header: 'Referer', operation: 'set', value: 'https://www.bilibili.com/' }]
          },
          condition: { urlFilter: 'bilivideo', resourceTypes: ['xmlhttprequest', 'media', 'other'] }
        },
        {
          id: 1002,
          priority: 1,
          action: {
            type: 'modifyHeaders',
            requestHeaders: [{ header: 'Referer', operation: 'set', value: 'https://www.bilibili.com/' }]
          },
          condition: { urlFilter: 'hdslb.com', resourceTypes: ['xmlhttprequest', 'media', 'image', 'other'] }
        },
        {
          id: 1003,
          priority: 1,
          action: {
            type: 'modifyHeaders',
            requestHeaders: [{ header: 'Referer', operation: 'set', value: 'https://www.douyin.com/' }]
          },
          condition: { urlFilter: 'douyinvod.com', resourceTypes: ['xmlhttprequest', 'media', 'other'] }
        },
        {
          id: 1004,
          priority: 1,
          action: {
            type: 'modifyHeaders',
            requestHeaders: [{ header: 'Referer', operation: 'set', value: 'https://www.douyin.com/' }]
          },
          condition: { urlFilter: 'zjcdn.com', resourceTypes: ['xmlhttprequest', 'media', 'other'] }
        },
        {
          id: 1005,
          priority: 1,
          action: {
            type: 'modifyHeaders',
            requestHeaders: [{ header: 'Referer', operation: 'set', value: 'https://www.xiaohongshu.com/' }]
          },
          condition: { urlFilter: 'xhscdn.com', resourceTypes: ['xmlhttprequest', 'media', 'image', 'other'] }
        }
      ]
    });
  } catch (e) {
    console.warn('[CatHub] DNR setup warning:', e);
  }
}

// Auto-inject into already-open tabs when extension is installed or reloaded
async function reinjectOpenTabs() {
  try {
    const tabs = await chrome.tabs.query({ url: ['http://*/*', 'https://*/*'] });
    for (const tab of tabs) {
      if (!tab.id) continue;
      chrome.scripting.insertCSS({ target: { tabId: tab.id, allFrames: true }, files: ['content/cathub-content.css'] }).catch(() => {});
      chrome.scripting.executeScript({ target: { tabId: tab.id, allFrames: true }, world: 'MAIN', files: ['content/main-world-hook.js'] }).catch(() => {});
      chrome.scripting.executeScript({
        target: { tabId: tab.id, allFrames: true },
        files: ['content/speed-controller.js', 'content/media-downloader.js']
      }).catch(() => {});
    }
  } catch {
    // ignore
  }
}

// Context menu for quick right-click download
chrome.runtime.onInstalled.addListener(() => {
  setupDefaultDnrRules();
  reinjectOpenTabs();
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: 'cathub-download-media',
      title: 'CatHub: 下载此图片/视频',
      contexts: ['image', 'video', 'audio']
    });
  });
});

chrome.runtime.onStartup.addListener(() => {
  setupDefaultDnrRules();
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === 'cathub-download-media' && info.srcUrl) {
    let url = info.srcUrl;
    // Upgrade Twitter images to original resolution
    if (url.includes('pbs.twimg.com/media/')) {
      try {
        const u = new URL(url);
        u.searchParams.set('name', 'orig');
        url = u.toString();
      } catch {
        // ignore
      }
    }
    const ext = guessExtension(url, info.mediaType === 'video' ? 'mp4' : info.mediaType === 'audio' ? 'mp3' : 'jpg');
    const filename = sanitizeFilename(`CatHub_${Date.now()}.${ext}`);
    performDownload(url, filename, tab?.url || '');
  }
});

function sanitizeFilename(name) {
  return (name || `cathub_${Date.now()}`)
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 140);
}

function guessExtension(url, fallback = 'mp4') {
  try {
    const u = new URL(url);
    const fmt = u.searchParams.get('format');
    if (fmt && /^[a-z0-9]{2,5}$/i.test(fmt)) return fmt.toLowerCase();
    const match = u.pathname.match(/\.([a-z0-9]{2,5})$/i);
    if (match) return match[1].toLowerCase();
  } catch {
    // ignore
  }
  return fallback;
}

let dynamicRuleSeq = 2000;

async function performDownload(url, filename, referer = '') {
  // If a custom referer is needed for a non-bilibili domain, temporarily attach a DNR rule
  let tempRuleId = null;
  if (referer && !url.includes('bilivideo') && !url.startsWith('blob:') && !url.startsWith('data:')) {
    try {
      const targetHost = new URL(url).hostname;
      if (targetHost && !targetHost.includes('twimg.com')) {
        tempRuleId = dynamicRuleSeq++;
        if (dynamicRuleSeq > 9000) dynamicRuleSeq = 2000;
        await chrome.declarativeNetRequest.updateDynamicRules({
          removeRuleIds: [tempRuleId],
          addRules: [
            {
              id: tempRuleId,
              priority: 2,
              action: {
                type: 'modifyHeaders',
                requestHeaders: [
                  { header: 'Referer', operation: 'set', value: referer }
                ]
              },
              condition: {
                urlFilter: `||${targetHost}/`,
                resourceTypes: ['other', 'xmlhttprequest', 'media', 'image']
              }
            }
          ]
        });
      }
    } catch {
      tempRuleId = null;
    }
  }

  return new Promise((resolve) => {
    const options = {
      url,
      saveAs: false
    };
    if (filename) {
      options.filename = `CatHub/${sanitizeFilename(filename)}`;
    }
    chrome.downloads.download(options, (downloadId) => {
      if (tempRuleId) {
        setTimeout(() => {
          chrome.declarativeNetRequest.updateDynamicRules({ removeRuleIds: [tempRuleId] }).catch(() => {});
        }, 15000);
      }
      if (chrome.runtime.lastError) {
        resolve({ ok: false, error: chrome.runtime.lastError.message });
      } else {
        resolve({ ok: true, downloadId });
      }
    });
  });
}

// Unified message router
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || !msg.type) return;

  if (msg.type === 'CATHUB_DOWNLOAD') {
    const ext = msg.ext || guessExtension(msg.url, msg.kind === 'image' ? 'jpg' : 'mp4');
    let filename = msg.filename || `CatHub_${Date.now()}.${ext}`;
    if (!/\.[a-z0-9]{2,5}$/i.test(filename)) {
      filename = `${filename}.${ext}`;
    }
    performDownload(msg.url, filename, msg.referer || sender?.tab?.url || '').then(sendResponse);
    return true;
  }

  if (msg.type === 'CATHUB_REGISTER_MEDIA') {
    const tabId = msg.tabId ?? sender?.tab?.id;
    if (typeof tabId === 'number' && Array.isArray(msg.items)) {
      for (const item of msg.items) {
        addMediaToTab(tabId, item);
      }
    }
    sendResponse({ ok: true });
    return false;
  }

  if (msg.type === 'CATHUB_GET_TAB_MEDIA') {
    const tabId = msg.tabId ?? sender?.tab?.id;
    const list = tabMediaMap.get(tabId) || [];
    sendResponse({ ok: true, items: list });
    return false;
  }

  if (msg.type === 'CATHUB_CLEAR_TAB_MEDIA') {
    const tabId = msg.tabId ?? sender?.tab?.id;
    tabMediaMap.delete(tabId);
    scheduleSaveSessionMedia();
    sendResponse({ ok: true });
    return false;
  }

  if (msg.type === 'CATHUB_FETCH_SITE_ICON') {
    fetchHighResSiteIcon(msg.url).then(sendResponse);
    return true;
  }

  if (msg.type === 'CATHUB_SEARCH_SITE_ICONS') {
    searchRecommendedSiteIcons(msg.name || '', msg.url || '').then(sendResponse);
    return true;
  }

  if (msg.type === 'CATHUB_FETCH_GH_TRENDING') {
    fetchGitHubTrending(msg.since || 'daily').then(sendResponse);
    return true;
  }
});

// ==================== Real High-Res Official Icon Fetcher (CORS-free in Service Worker) ====================
async function fetchWithTimeout(url, timeoutMs = 6000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { signal: controller.signal, redirect: 'follow' });
  } finally {
    clearTimeout(timer);
  }
}

function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

async function fetchImageAsDataUrl(imgUrl) {
  try {
    const resp = await fetchWithTimeout(imgUrl, 5500);
    if (!resp.ok) return null;
    const ct = (resp.headers.get('content-type') || '').toLowerCase();
    if (ct.includes('text/html') || ct.includes('application/json')) return null;

    const buf = await resp.arrayBuffer();
    if (!buf || buf.byteLength < 100 || buf.byteLength > 350000) return null;

    let mime = ct.split(';')[0].trim();
    if (!mime || !mime.startsWith('image/')) {
      if (/\.svg(\?|$)/i.test(imgUrl)) mime = 'image/svg+xml';
      else if (/\.png(\?|$)/i.test(imgUrl)) mime = 'image/png';
      else if (/\.webp(\?|$)/i.test(imgUrl)) mime = 'image/webp';
      else if (/\.jpe?g(\?|$)/i.test(imgUrl)) mime = 'image/jpeg';
      else mime = 'image/x-icon';
    }

    const b64 = arrayBufferToBase64(buf);
    return `data:${mime};base64,${b64}`;
  } catch {
    return null;
  }
}

function parseIconLinksFromHtml(html, baseUrl) {
  const candidates = [];
  const linkRe = /<link\b[^>]*>/gi;
  let match;
  while ((match = linkRe.exec(html)) !== null) {
    const tag = match[0];
    const relMatch = tag.match(/\brel\s*=\s*["']([^"']+)["']/i);
    const hrefMatch = tag.match(/\bhref\s*=\s*["']([^"']+)["']/i);
    if (!relMatch || !hrefMatch) continue;

    const rel = relMatch[1].toLowerCase();
    if (!rel.includes('icon')) continue;

    let resolvedUrl;
    try {
      resolvedUrl = new URL(hrefMatch[1].trim(), baseUrl).toString();
    } catch {
      continue;
    }

    // Score icon quality: prefer apple-touch-icon, SVG, and larger PNG sizes
    let score = 10;
    if (rel.includes('apple-touch-icon')) score += 60;
    if (/\.svg(\?|$)/i.test(resolvedUrl)) score += 50;
    if (/\.png(\?|$)/i.test(resolvedUrl)) score += 25;

    const sizesMatch = tag.match(/\bsizes\s*=\s*["'](\d+)x\d+["']/i);
    if (sizesMatch) {
      const sz = parseInt(sizesMatch[1], 10) || 0;
      if (sz >= 120) score += 55;
      else if (sz >= 64) score += 40;
      else if (sz >= 32) score += 20;
    }
    candidates.push({ url: resolvedUrl, score });
  }
  candidates.sort((a, b) => b.score - a.score);
  return candidates.map((c) => c.url);
}

async function fetchHighResSiteIcon(pageUrl) {
  try {
    const parsed = new URL(pageUrl);
    const origin = parsed.origin;
    const host = parsed.hostname;
    const tried = new Set();

    const tryCandidate = async (u) => {
      if (!u || tried.has(u)) return null;
      tried.add(u);
      return await fetchImageAsDataUrl(u);
    };

    // 1. Fetch site HTML and extract real <link rel="apple-touch-icon"> / <link rel="icon">
    try {
      const htmlResp = await fetchWithTimeout(pageUrl, 5000);
      if (htmlResp.ok) {
        const html = (await htmlResp.text()).slice(0, 60000);
        const iconUrls = parseIconLinksFromHtml(html, htmlResp.url || pageUrl);
        for (const u of iconUrls.slice(0, 5)) {
          const dataUrl = await tryCandidate(u);
          if (dataUrl) return { ok: true, dataUrl };
        }
      }
    } catch {
      // fallback below
    }

    // 2. Try standard high-res root paths
    for (const rootPath of [
      `${origin}/apple-touch-icon.png`,
      `${origin}/apple-touch-icon-precomposed.png`,
      `${origin}/favicon.svg`,
      `${origin}/favicon.png`,
      `${origin}/favicon.ico`
    ]) {
      const dataUrl = await tryCandidate(rootPath);
      if (dataUrl) return { ok: true, dataUrl };
    }

    // 3. Fallback to high-res favicon aggregator (works well for both global & CN domains)
    for (const agg of [
      `https://favicon.im/${encodeURIComponent(host)}?larger=true`,
      `https://icon.horse/icon/${encodeURIComponent(host)}`
    ]) {
      const dataUrl = await tryCandidate(agg);
      if (dataUrl) return { ok: true, dataUrl };
    }

    return { ok: false };
  } catch {
    return { ok: false };
  }
}

// ==================== Multi-Source Icon Recommender (Transparent Brand SVGs + Site Official Icons) ====================
const CN_NAME_TO_SLUGS = {
  '知乎': ['zhihu'],
  '小红书': ['xiaohongshu'],
  '抖音': ['tiktok'],
  '微博': ['sinaweibo'],
  '微信': ['wechat'],
  '豆瓣': ['douban'],
  '淘宝': ['taobao'],
  '京东': ['jd'],
  '网易云': ['neteasecloudmusic'],
  '百度': ['baidu'],
  '腾讯': ['tencentqq'],
  '哔哩哔哩': ['bilibili'],
  'b站': ['bilibili'],
  '阿里云': ['alibabacloud'],
  '掘金': ['juejin'],
  '力扣': ['leetcode'],
  '飞书': ['lark'],
  '推特': ['x'],
  '油管': ['youtube'],
  '谷歌': ['google'],
  '必应': ['microsoftbing']
};

function buildCandidateSlugs(name, url) {
  const slugs = new Set();
  const cleanName = (name || '').trim().toLowerCase();
  if (cleanName) {
    for (const [cn, arr] of Object.entries(CN_NAME_TO_SLUGS)) {
      if (cleanName.includes(cn)) arr.forEach((s) => slugs.add(s));
    }
    const asciiSlug = cleanName.replace(/[^a-z0-9]/g, '');
    if (asciiSlug.length >= 1 && asciiSlug.length <= 28) slugs.add(asciiSlug);
    const firstWord = cleanName.split(/[\s\-_./]+/)[0]?.replace(/[^a-z0-9]/g, '');
    if (firstWord && firstWord.length >= 2) slugs.add(firstWord);
  }
  if (url) {
    try {
      const host = new URL(/^[a-z]+:\/\//i.test(url) ? url : `https://${url}`).hostname.toLowerCase();
      const parts = host.replace(/^www\./, '').split('.');
      if (parts[0] && parts[0].length >= 1) slugs.add(parts[0].replace(/[^a-z0-9]/g, ''));
      if (parts.length >= 3 && parts[parts.length - 2].length >= 2) {
        slugs.add(parts[parts.length - 2].replace(/[^a-z0-9]/g, ''));
      }
    } catch {
      // ignore
    }
  }
  return Array.from(slugs).filter(Boolean).slice(0, 4);
}

async function searchRecommendedSiteIcons(name, url) {
  const results = [];
  const seen = new Set();
  const addResult = (label, dataUrl) => {
    if (!dataUrl || seen.has(dataUrl)) return;
    seen.add(dataUrl);
    results.push({ label, dataUrl });
  };

  const slugs = buildCandidateSlugs(name, url);
  const tasks = [];

  // 1. Official transparent brand SVGs (Simple Icons brand color & black + LobeHub AI color)
  for (const slug of slugs) {
    tasks.push(
      fetchImageAsDataUrl(`https://cdn.simpleicons.org/${encodeURIComponent(slug)}`).then((d) => {
        if (d) addResult('官方彩色透明标', d);
      })
    );
    tasks.push(
      fetchImageAsDataUrl(`https://cdn.simpleicons.org/${encodeURIComponent(slug)}/000000`).then((d) => {
        if (d) addResult('官方纯黑透明标', d);
      })
    );
    tasks.push(
      fetchImageAsDataUrl(`https://unpkg.com/@lobehub/icons-static-svg@latest/icons/${encodeURIComponent(slug)}-color.svg`).then((d) => {
        if (d) addResult('AI 品牌透明标', d);
      })
    );
  }

  // 2. Site's own official favicon / high-res icon if URL is provided
  if (url) {
    const normalized = /^[a-z]+:\/\//i.test(url) ? url : `https://${url}`;
    tasks.push(
      fetchHighResSiteIcon(normalized).then((res) => {
        if (res?.ok && res.dataUrl) addResult('网站原版图标', res.dataUrl);
      })
    );
  }

  await Promise.allSettled(tasks);
  return { ok: true, icons: results.slice(0, 8) };
}

// ==================== Real GitHub Trending Fetcher (Daily / Weekly / Monthly) ====================
function decodeHtmlEntities(str) {
  return (str || '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

async function fetchGitHubTrending(since = 'daily') {
  const validSince = ['daily', 'weekly', 'monthly'].includes(since) ? since : 'daily';
  try {
    const resp = await fetchWithTimeout(`https://github.com/trending?since=${validSince}`, 10000);
    if (!resp.ok) return { ok: false, error: `HTTP ${resp.status}` };
    const html = await resp.text();

    const repos = [];
    const articleRe = /<article\b[^>]*class="[^"]*Box-row[^"]*"[^>]*>([\s\S]*?)<\/article>/gi;
    let match;
    while ((match = articleRe.exec(html)) !== null && repos.length < 25) {
      const block = match[1];

      // Repo full name from <h2 ...><a href="/owner/repo">
      const repoMatch = block.match(/<h2[^>]*>[\s\S]*?<a[^>]*href="\/([^"/?#]+\/[^"/?#]+)"/i);
      if (!repoMatch) continue;
      const fullName = repoMatch[1].trim();

      // Description from <p ...>
      const descMatch = block.match(/<p[^>]*>([\s\S]*?)<\/p>/i);
      const description = descMatch ? decodeHtmlEntities(descMatch[1].replace(/<[^>]+>/g, '')) : '';

      // Language
      const langMatch = block.match(/itemprop="programmingLanguage"[^>]*>([\s\S]*?)<\/span>/i);
      const language = langMatch ? decodeHtmlEntities(langMatch[1]) : '';

      // Language dot color
      const colorMatch = block.match(/repo-language-color"[^>]*style="[^"]*background-color:\s*([^;"]+)/i);
      const langColor = colorMatch ? colorMatch[1].trim() : '#8b949e';

      // Total stars from /stargazers link
      const starsMatch = block.match(/href="\/[^"]+\/stargazers"[^>]*>[\s\S]*?<\/svg>([\s\S]*?)<\/a>/i);
      const stars = starsMatch ? decodeHtmlEntities(starsMatch[1]) : '';

      // Stars gained in period (e.g. "1,234 stars today")
      const periodMatch = block.match(/([\d,]+\s+stars?\s+(?:today|this week|this month))/i);
      const periodStars = periodMatch ? periodMatch[1].replace(/\s+/g, ' ').trim() : '';

      repos.push({
        fullName,
        url: `https://github.com/${fullName}`,
        description,
        language,
        langColor,
        stars,
        periodStars
      });
    }

    return { ok: true, since: validSince, repos, fetchedAt: Date.now() };
  } catch (e) {
    return { ok: false, error: e?.message || '网络请求失败' };
  }
}
