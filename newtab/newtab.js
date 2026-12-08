// CatHub New Tab Page
// Pure minimalist icon canvas + edge-triggered slide-out control drawer (Left or Right).

const PRESET_SHORTCUTS_V2 = [
  { id: 'p01', name: 'ChatGPT', url: 'https://chatgpt.com/' },
  { id: 'p02', name: 'Google Gemini', url: 'https://gemini.google.com/u/0/app?pageId=none' },
  { id: 'p03', name: 'DeepSeek', url: 'https://chat.deepseek.com/' },
  { id: 'p04', name: '启航考研', url: 'https://www.iqihang.com/ark/myCourse' },
  { id: 'p05', name: 'GitHub', url: 'https://github.com/' },
  { id: 'p06', name: '哔哩哔哩', url: 'https://www.bilibili.com/' },
  { id: 'p07', name: 'DeepWiki', url: 'https://deepwiki.com/' },
  { id: 'p08', name: '阿里云', url: 'https://www.aliyun.com/' },
  { id: 'p09', name: '魔搭社区', url: 'https://www.modelscope.cn/home' },
  { id: 'p10', name: '火山引擎', url: 'https://www.volcengine.com/' },
  { id: 'p11', name: 'AutoDL', url: 'https://www.autodl.com/login?url=%2Fconsole%2Finstance%2Flist' },
  { id: 'p12', name: 'QQ邮箱', url: 'https://mail.qq.com/?cancel_login=true&from=session_timeout' },
  { id: 'p13', name: '腾讯企业邮箱', url: 'https://exmail.qq.com/login' },
  { id: 'p14', name: 'GitHub Pages', url: 'https://zxjc-niusile.github.io/' },
  { id: 'p15', name: '北信科教务处', url: 'https://jxgl.bistu.edu.cn/' },
  { id: 'p16', name: '超星学习通', url: 'https://passport2.chaoxing.com/login?fid=12&refer=http%3A%2F%2Fi.mooc.chaoxing.com%2Fspace%2Findex%3Ft%3D1592829485206&space=2' },
  { id: 'p17', name: 'Litmaps', url: 'https://www.litmaps.com/' },
  { id: 'p18', name: 'Scite', url: 'https://scite.ai/' },
  { id: 'p19', name: 'arXivLabs', url: 'https://info.arxiv.org/labs/showcase.html#arxiv-bibliographic-explorer' },
  { id: 'p20', name: '秘塔AI搜索', url: 'https://metaso.cn/' },
  { id: 'p21', name: 'Datawhale', url: 'https://www.datawhale.cn/' },
  { id: 'p22', name: '飞书云文档', url: 'https://acnuo7ce6xno.feishu.cn/drive/home/recents/' },
  { id: 'p23', name: 'OpenAlex', url: 'https://openalex.org/' },
  { id: 'p24', name: 'Devin', url: 'https://app.devin.ai/org/2632590648' },
  { id: 'p25', name: 'X', url: 'https://x.com/home' }
];

const DEFAULT_APPEARANCE = {
  mode: 'system',         // light | dark | system | browser
  drawerSide: 'left',     // left | right
  showTrending: true,     // drawer toggle: enable/disable top-right Trending trigger button
  browserColor: '#c8dde0',
  customImage: '',
  wallpaperVisible: true,
  savedWallpapers: [],
  cardOpacity: 25,        // 0..85 (%)
  bgBlur: 0,              // 0..24 (px)
  scrimOpacity: 20        // 0..75 (%)
};

// Genuine official transparent-background brand marks (0ms local load)
const CURATED_OFFICIAL_ICONS = {
  'x.com': './icons/x.svg',
  'chatgpt.com': './icons/chatgpt.svg',
  'chat.deepseek.com': './icons/deepseek.svg',
  'www.bilibili.com': './icons/bilibili.svg',
  'www.aliyun.com': './icons/aliyun.svg',
  'www.modelscope.cn': './icons/modelscope.svg',
  'app.devin.ai': './icons/devin.svg',
  'feishu.cn': './icons/feishu.png',
  'www.litmaps.com': './icons/litmaps.svg',
  'openalex.org': './icons/openalex.png',
  'metaso.cn': './icons/metaso.png',
  'exmail.qq.com': './icons/exmail.png',
  'www.datawhale.cn': './icons/datawhale.png',
  'jxgl.bistu.edu.cn': './icons/bistu.png',
  'mail.qq.com': './icons/qqmail.png',
  'passport2.chaoxing.com': './icons/chaoxing.png'
};

const MONOGRAM_GRADIENTS = [
  'linear-gradient(135deg, #3f3f46, #18181b)',
  'linear-gradient(135deg, #0ea5e9, #2563eb)',
  'linear-gradient(135deg, #10b981, #059669)',
  'linear-gradient(135deg, #f59e0b, #ea580c)',
  'linear-gradient(135deg, #ec4899, #db2777)',
  'linear-gradient(135deg, #14b8a6, #0d9488)'
];

let shortcuts = [];
let appearance = { ...DEFAULT_APPEARANCE };
let iconCache = {};
let dragSrcIndex = null;

const systemDarkMQ = window.matchMedia('(prefers-color-scheme: dark)');

function isHexColorLight(hex) {
  const m = (hex || '').replace('#', '').match(/^([0-9a-f]{6})$/i);
  if (!m) return true;
  const r = parseInt(m[1].slice(0, 2), 16);
  const g = parseInt(m[1].slice(2, 4), 16);
  const b = parseInt(m[1].slice(4, 6), 16);
  return (r * 299 + g * 587 + b * 114) / 1000 > 145;
}

function getCuratedOfficialIcon(host) {
  if (!host) return null;
  if (CURATED_OFFICIAL_ICONS[host]) return CURATED_OFFICIAL_ICONS[host];
  for (const key of Object.keys(CURATED_OFFICIAL_ICONS)) {
    if (host.endsWith('.' + key)) return CURATED_OFFICIAL_ICONS[key];
  }
  return null;
}

function showToast(text) {
  const el = document.getElementById('newtab-toast');
  el.textContent = text;
  el.classList.remove('hidden');
  clearTimeout(el.__t);
  el.__t = setTimeout(() => el.classList.add('hidden'), 2000);
}

function normalizeUrl(raw) {
  const trimmed = (raw || '').trim();
  if (!trimmed) return '';
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed)) return trimmed;
  return `https://${trimmed}`;
}

function getHostname(url) {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return '';
  }
}

function getNativeFaviconUrl(url, size = 64) {
  try {
    const u = new URL(chrome.runtime.getURL('/_favicon/'));
    u.searchParams.set('pageUrl', url);
    u.searchParams.set('size', String(size));
    return u.toString();
  } catch {
    return '';
  }
}

function getMonogramGradient(seed) {
  let hash = 0;
  for (let i = 0; i < seed.length; i++) {
    hash = ((hash << 5) - hash + seed.charCodeAt(i)) | 0;
  }
  return MONOGRAM_GRADIENTS[Math.abs(hash) % MONOGRAM_GRADIENTS.length];
}

const iconFetchInFlight = new Set();

function saveIconCache() {
  chrome.storage.local.set({ cathub_icon_cache_v2: iconCache });
}

function requestRealOfficialIcon(url, host, imgEl, fallbackFn) {
  if (!host || iconFetchInFlight.has(host)) return;
  iconFetchInFlight.add(host);

  chrome.runtime.sendMessage({ type: 'CATHUB_FETCH_SITE_ICON', url }, (res) => {
    iconFetchInFlight.delete(host);
    if (res?.ok && res.dataUrl) {
      iconCache[host] = res.dataUrl;
      saveIconCache();
      if (imgEl && document.contains(imgEl)) {
        imgEl.src = res.dataUrl;
        const box = imgEl.parentElement;
        if (box) {
          box.classList.remove('monogram-tile');
          box.style.background = '';
        }
      }
    } else if (fallbackFn && imgEl && (!imgEl.complete || imgEl.naturalWidth < 16)) {
      fallbackFn();
    }
  });
}

// -------------------- Configurable Single-Edge Slide-Out Drawer (Left or Right) --------------------
const edgeTrigger = document.getElementById('drawer-edge-trigger');
const sideDrawer = document.getElementById('side-drawer');
let drawerCloseTimer = null;

function openDrawer() {
  clearTimeout(drawerCloseTimer);
  sideDrawer.classList.add('open');
}

function scheduleCloseDrawer() {
  clearTimeout(drawerCloseTimer);
  drawerCloseTimer = setTimeout(() => {
    const active = document.activeElement;
    if (active && sideDrawer.contains(active) && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA')) {
      return;
    }
    sideDrawer.classList.remove('open');
  }, 60);
}

edgeTrigger.addEventListener('mouseenter', openDrawer);
edgeTrigger.addEventListener('mouseleave', scheduleCloseDrawer);
sideDrawer.addEventListener('mouseenter', () => clearTimeout(drawerCloseTimer));
sideDrawer.addEventListener('mouseleave', scheduleCloseDrawer);
document.addEventListener('click', (e) => {
  if (!sideDrawer.contains(e.target) && !edgeTrigger.contains(e.target)) {
    sideDrawer.classList.remove('open');
  }
});

// Subtle icon button in drawer header to swap Left / Right side
document.getElementById('btn-swap-drawer-side').addEventListener('click', () => {
  const nextSide = appearance.drawerSide === 'right' ? 'left' : 'right';
  appearance.drawerSide = nextSide;
  sideDrawer.classList.add('no-transition');
  document.body.dataset.drawerSide = nextSide;
  void sideDrawer.offsetWidth;
  sideDrawer.classList.remove('no-transition');
  saveAppearance();
  showToast(nextSide === 'left' ? '控制面板已切换至左侧弹出' : '控制面板已切换至右侧弹出');
});

// -------------------- GitHub Trending Floating Panel (Drawer Toggle + Concurrent Pre-fetch & Local Cache) --------------------
const trendingToggleBtn = document.getElementById('btn-trending-toggle');
const trendingPanel = document.getElementById('trending-panel');
const trendingListEl = document.getElementById('trending-list');
const hoverCardEl = document.getElementById('trending-hover-card');
const pluginSwitchListEl = document.getElementById('plugin-switch-list');

// Extensible Modular Plugin Registry (add future features here!)
const PLUGIN_REGISTRY = [
  { id: 'downloader', name: '全能媒体下载', desc: '音视频/图片自适应下载与拖图保存' },
  { id: 'speed', name: '视频倍速控制', desc: '原生倍速劫持，支持 2.25x–5x 播放' },
  { id: 'trending', name: 'GitHub Trending', desc: '新标签页右侧实时热榜与中文简译' }
];
let pluginState = { downloader: true, speed: true, trending: true };
let currentTrendingSince = 'daily';
let trendingCache = {}; // persisted in chrome.storage.local: { daily, weekly, monthly }
const repoDetailCache = {};
const TRENDING_TTL_MS = 15 * 60 * 1000;
let prefetchAllPromise = null;

let hoverShowTimer = null;
let hoverHideTimer = null;
let activeHoverRepo = null;

function hasChinese(str) {
  return /[\u4e00-\u9fa5]/.test(str || '');
}

async function translateToChinese(text) {
  if (!text || hasChinese(text)) return '';
  try {
    const u = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=zh-CN&dt=t&q=${encodeURIComponent(text.slice(0, 400))}`;
    const resp = await fetch(u);
    if (!resp.ok) return '';
    const data = await resp.json();
    if (Array.isArray(data?.[0])) {
      return data[0].map((seg) => seg[0] || '').join('').trim();
    }
  } catch {
    // ignore
  }
  return '';
}

async function fetchRepoBriefDetail(repo) {
  if (repoDetailCache[repo.fullName]) return repoDetailCache[repo.fullName];

  const [zhDesc, apiMeta] = await Promise.all([
    translateToChinese(repo.description),
    fetch(`https://api.github.com/repos/${repo.fullName}`)
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null)
  ]);

  const detail = {
    zhDesc,
    fullDesc: apiMeta?.description || repo.description || '暂无项目简介',
    topics: Array.isArray(apiMeta?.topics) ? apiMeta.topics.slice(0, 6) : [],
    forks: apiMeta?.forks_count,
    license: apiMeta?.license?.spdx_id && apiMeta.license.spdx_id !== 'NOASSERTION' ? apiMeta.license.spdx_id : '',
    pushedAt: apiMeta?.pushed_at ? apiMeta.pushed_at.slice(0, 10) : ''
  };

  repoDetailCache[repo.fullName] = detail;
  return detail;
}

function renderHoverCardContent(repo, detail = null) {
  hoverCardEl.innerHTML = '';

  const title = document.createElement('div');
  title.className = 'thc-title';
  title.textContent = repo.fullName;
  hoverCardEl.appendChild(title);

  const fullDesc = detail?.fullDesc || repo.description || '暂无项目简介';
  if (detail?.zhDesc) {
    const zh = document.createElement('div');
    zh.className = 'thc-zh';
    zh.textContent = detail.zhDesc;
    hoverCardEl.appendChild(zh);

    const orig = document.createElement('div');
    orig.className = 'thc-orig';
    orig.textContent = fullDesc;
    hoverCardEl.appendChild(orig);
  } else {
    const descEl = document.createElement('div');
    descEl.className = 'thc-zh';
    descEl.textContent = fullDesc;
    hoverCardEl.appendChild(descEl);
    if (!detail && !hasChinese(fullDesc)) {
      const loadingHint = document.createElement('div');
      loadingHint.className = 'thc-orig';
      loadingHint.textContent = '正在加载中文简介与项目标签...';
      hoverCardEl.appendChild(loadingHint);
    }
  }

  if (detail?.topics && detail.topics.length > 0) {
    const topicsWrap = document.createElement('div');
    topicsWrap.className = 'thc-topics';
    detail.topics.forEach((t) => {
      const chip = document.createElement('span');
      chip.className = 'thc-topic';
      chip.textContent = `#${t}`;
      topicsWrap.appendChild(chip);
    });
    hoverCardEl.appendChild(topicsWrap);
  }

  const stats = document.createElement('div');
  stats.className = 'thc-stats';
  if (repo.language) {
    const s = document.createElement('span');
    s.textContent = repo.language;
    stats.appendChild(s);
  }
  if (repo.stars) {
    const s = document.createElement('span');
    s.textContent = `★ ${repo.stars}`;
    stats.appendChild(s);
  }
  if (typeof detail?.forks === 'number') {
    const s = document.createElement('span');
    s.textContent = `Fork ${detail.forks.toLocaleString()}`;
    stats.appendChild(s);
  }
  if (detail?.license) {
    const s = document.createElement('span');
    s.textContent = detail.license;
    stats.appendChild(s);
  }
  if (detail?.pushedAt) {
    const s = document.createElement('span');
    s.textContent = `更新 ${detail.pushedAt}`;
    stats.appendChild(s);
  }
  hoverCardEl.appendChild(stats);

  const links = document.createElement('div');
  links.className = 'thc-links';

  const ghLink = document.createElement('a');
  ghLink.className = 'thc-link-btn primary';
  ghLink.href = repo.url;
  ghLink.target = '_blank';
  ghLink.rel = 'noopener noreferrer';
  ghLink.textContent = '打开 GitHub';

  const dwLink = document.createElement('a');
  dwLink.className = 'thc-link-btn';
  dwLink.href = `https://deepwiki.com/${repo.fullName}`;
  dwLink.target = '_blank';
  dwLink.rel = 'noopener noreferrer';
  dwLink.textContent = 'DeepWiki 解析';

  links.appendChild(ghLink);
  links.appendChild(dwLink);
  hoverCardEl.appendChild(links);
}

function positionHoverCard(anchorEl) {
  const panelRect = trendingPanel.getBoundingClientRect();
  const itemRect = anchorEl.getBoundingClientRect();
  const cardW = 310;
  const left = Math.max(12, panelRect.left - cardW - 12);
  hoverCardEl.style.left = `${Math.round(left)}px`;
  hoverCardEl.classList.remove('hidden');

  const cardH = hoverCardEl.offsetHeight || 180;
  let top = itemRect.top;
  if (top + cardH > window.innerHeight - 16) {
    top = Math.max(16, window.innerHeight - cardH - 16);
  }
  hoverCardEl.style.top = `${Math.round(top)}px`;
}

function showHoverCardForRepo(repo, anchorEl) {
  clearTimeout(hoverHideTimer);
  activeHoverRepo = repo.fullName;
  const cached = repoDetailCache[repo.fullName] || null;
  renderHoverCardContent(repo, cached);
  positionHoverCard(anchorEl);

  if (!cached) {
    fetchRepoBriefDetail(repo).then((detail) => {
      if (activeHoverRepo === repo.fullName && !hoverCardEl.classList.contains('hidden')) {
        renderHoverCardContent(repo, detail);
        positionHoverCard(anchorEl);
      }
    });
  }
}

function scheduleHideHoverCard() {
  clearTimeout(hoverShowTimer);
  clearTimeout(hoverHideTimer);
  hoverHideTimer = setTimeout(() => {
    hoverCardEl.classList.add('hidden');
    activeHoverRepo = null;
  }, 120);
}

hoverCardEl.addEventListener('mouseenter', () => clearTimeout(hoverHideTimer));
hoverCardEl.addEventListener('mouseleave', scheduleHideHoverCard);
trendingListEl.addEventListener('scroll', () => {
  hoverCardEl.classList.add('hidden');
  activeHoverRepo = null;
}, { passive: true });

function renderTrendingRepos(repos) {
  trendingListEl.innerHTML = '';
  if (!repos || repos.length === 0) {
    trendingListEl.innerHTML = '<div class="trending-state">暂无榜单数据，请点击右上角刷新重试。</div>';
    return;
  }

  repos.forEach((repo, idx) => {
    const a = document.createElement('a');
    a.className = 'trending-item';
    a.href = repo.url;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';

    a.addEventListener('mouseenter', () => {
      clearTimeout(hoverHideTimer);
      clearTimeout(hoverShowTimer);
      hoverShowTimer = setTimeout(() => showHoverCardForRepo(repo, a), 220);
    });
    a.addEventListener('mouseleave', scheduleHideHoverCard);

    const name = document.createElement('div');
    name.className = 'tr-repo-name';
    name.textContent = `${idx + 1}. ${repo.fullName}`;
    a.appendChild(name);

    if (repo.description) {
      const desc = document.createElement('div');
      desc.className = 'tr-repo-desc';
      desc.textContent = repo.description;
      a.appendChild(desc);
    }

    const meta = document.createElement('div');
    meta.className = 'tr-repo-meta';

    if (repo.language) {
      const lang = document.createElement('span');
      lang.className = 'tr-lang';
      const dot = document.createElement('span');
      dot.className = 'tr-lang-dot';
      dot.style.background = repo.langColor || '#8b949e';
      lang.appendChild(dot);
      lang.appendChild(document.createTextNode(repo.language));
      meta.appendChild(lang);
    }

    if (repo.stars) {
      const st = document.createElement('span');
      st.textContent = `★ ${repo.stars}`;
      meta.appendChild(st);
    }

    if (repo.periodStars) {
      const ps = document.createElement('span');
      ps.className = 'tr-period-stars';
      ps.textContent = `+${repo.periodStars.replace(/\s*stars?\s*/i, ' ')}`;
      meta.appendChild(ps);
    }

    a.appendChild(meta);
    trendingListEl.appendChild(a);
  });
}

// Direct fallback parser inside newtab (works even if service worker hasn't restarted yet!)
async function fetchTrendingDirectly(since) {
  const validSince = ['daily', 'weekly', 'monthly'].includes(since) ? since : 'daily';
  try {
    const resp = await fetch(`https://github.com/trending?since=${validSince}`);
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const html = await resp.text();
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const repos = [];
    doc.querySelectorAll('article.Box-row').forEach((art) => {
      if (repos.length >= 25) return;
      const link = art.querySelector('h2 a[href]');
      if (!link) return;
      const fullName = link.getAttribute('href').replace(/^\//, '').trim();
      const description = (art.querySelector('p')?.textContent || '').replace(/\s+/g, ' ').trim();
      const language = (art.querySelector('[itemprop="programmingLanguage"]')?.textContent || '').trim();
      const langColor = art.querySelector('.repo-language-color')?.style?.backgroundColor || '#8b949e';
      const stars = (art.querySelector('a[href$="/stargazers"]')?.textContent || '').replace(/\s+/g, ' ').trim();
      const periodMatch = (art.textContent || '').match(/([\d,]+\s+stars?\s+(?:today|this week|this month))/i);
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
    });
    if (repos.length > 0) return { ok: true, repos };
  } catch {
    // fallback to GitHub REST API below
  }

  try {
    const days = validSince === 'monthly' ? 30 : validSince === 'weekly' ? 7 : 1;
    const d = new Date(Date.now() - days * 86400 * 1000).toISOString().slice(0, 10);
    const resp = await fetch(`https://api.github.com/search/repositories?q=created:>=${d}&sort=stars&order=desc&per_page=20`);
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const json = await resp.json();
    const repos = (json.items || []).map((r) => ({
      fullName: r.full_name,
      url: r.html_url,
      description: r.description || '',
      language: r.language || '',
      langColor: '#38bdf8',
      stars: String(r.stargazers_count || 0),
      periodStars: ''
    }));
    if (repos.length > 0) return { ok: true, repos };
  } catch (e) {
    return { ok: false, error: e?.message || '网络请求失败' };
  }
  return { ok: false, error: '未获取到榜单数据' };
}

async function fetchOneTrendingPeriod(since) {
  let res = await new Promise((resolve) => {
    try {
      chrome.runtime.sendMessage({ type: 'CATHUB_FETCH_GH_TRENDING', since }, (r) => {
        if (chrome.runtime.lastError) resolve(null);
        else resolve(r || null);
      });
    } catch {
      resolve(null);
    }
  });
  if (!res?.ok || !Array.isArray(res.repos) || res.repos.length === 0) {
    res = await fetchTrendingDirectly(since);
  }
  if (res?.ok && Array.isArray(res.repos) && res.repos.length > 0) {
    trendingCache[since] = { repos: res.repos, fetchedAt: Date.now() };
    return trendingCache[since];
  }
  return null;
}

function saveTrendingCache() {
  chrome.storage.local.set({ cathub_gh_trending_cache: trendingCache });
}

// Concurrently fetch daily + weekly + monthly together so switching tabs is ALWAYS 0ms instant!
async function syncAllTrendingPeriods(forceRefresh = false) {
  const periods = ['daily', 'weekly', 'monthly'];
  const needFetch = periods.filter((p) => {
    if (forceRefresh) return true;
    const c = trendingCache[p];
    return !c || !Array.isArray(c.repos) || c.repos.length === 0 || (Date.now() - c.fetchedAt >= TRENDING_TTL_MS);
  });

  if (needFetch.length === 0) return;

  if (!prefetchAllPromise || forceRefresh) {
    prefetchAllPromise = Promise.all(
      needFetch.map(async (p) => {
        const result = await fetchOneTrendingPeriod(p);
        // Update UI immediately if the user is currently viewing this period
        if (result && currentTrendingSince === p && !trendingPanel.classList.contains('hidden')) {
          renderTrendingRepos(result.repos);
        }
      })
    ).then(() => {
      saveTrendingCache();
      prefetchAllPromise = null;
      // If active tab still has no data after all attempts, show error
      if (!trendingCache[currentTrendingSince]?.repos?.length && !trendingPanel.classList.contains('hidden')) {
        trendingListEl.innerHTML = '<div class="trending-state">拉取失败（请检查 GitHub 网络连接），请点右上角刷新重试。</div>';
      }
    });
  }
  return prefetchAllPromise;
}

function showTrendingPeriod(since, forceRefresh = false) {
  currentTrendingSince = since;
  document.querySelectorAll('#trending-tabs .tr-tab').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.since === since);
  });

  const cached = trendingCache[since];
  if (!forceRefresh && cached?.repos?.length > 0) {
    renderTrendingRepos(cached.repos);
  } else {
    trendingListEl.innerHTML = '<div class="trending-state">正在同步拉取每日 / 每周 / 每月榜单...</div>';
  }

  // Trigger concurrent sync for all 3 periods in background
  syncAllTrendingPeriods(forceRefresh);
}

function applyTrendingVisibility() {
  const enabled = pluginState.trending !== false;
  // Drawer switch controls whether the top-right Trending button is enabled; panel itself stays hidden until clicked!
  if (trendingToggleBtn) trendingToggleBtn.classList.toggle('hidden', !enabled);
  if (!enabled) {
    trendingPanel.classList.add('hidden');
    hoverCardEl.classList.add('hidden');
    activeHoverRepo = null;
  }
}

function savePluginState(changedId) {
  chrome.storage.local.set({ cathub_plugins: { ...pluginState } });
  // Keep legacy keys in sync for backward compatibility
  if (changedId === 'trending') {
    appearance.showTrending = Boolean(pluginState.trending);
    saveAppearance();
    applyTrendingVisibility();
    if (pluginState.trending) syncAllTrendingPeriods(false);
  } else if (changedId === 'speed') {
    chrome.storage.local.get(['cathub_settings'], (res) => {
      chrome.storage.local.set({
        cathub_settings: { ...(res?.cathub_settings || {}), speedEnabled: Boolean(pluginState.speed) }
      });
    });
  }
}

function renderPluginSwitches() {
  if (!pluginSwitchListEl) return;
  pluginSwitchListEl.innerHTML = '';
  for (const p of PLUGIN_REGISTRY) {
    const row = document.createElement('div');
    row.className = 'plugin-switch-row';

    const info = document.createElement('div');
    info.className = 'plugin-switch-info';
    const nameEl = document.createElement('div');
    nameEl.className = 'plugin-switch-name';
    nameEl.textContent = p.name;
    const descEl = document.createElement('div');
    descEl.className = 'plugin-switch-desc';
    descEl.textContent = p.desc;
    info.appendChild(nameEl);
    info.appendChild(descEl);

    const label = document.createElement('label');
    label.className = 'mini-switch';
    label.title = `开启或关闭 ${p.name}`;
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.checked = pluginState[p.id] !== false;
    input.dataset.pluginId = p.id;
    const slider = document.createElement('span');
    slider.className = 'mini-slider';

    input.addEventListener('change', (e) => {
      const enabled = e.target.checked;
      pluginState[p.id] = enabled;
      savePluginState(p.id);
      showToast(`${p.name}已${enabled ? '开启' : '关闭'}`);
    });

    label.appendChild(input);
    label.appendChild(slider);
    row.appendChild(info);
    row.appendChild(label);
    pluginSwitchListEl.appendChild(row);
  }
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  if (changes.cathub_plugins?.newValue) {
    pluginState = { downloader: true, speed: true, trending: true, ...changes.cathub_plugins.newValue };
    renderPluginSwitches();
    applyTrendingVisibility();
  }
});

trendingToggleBtn.addEventListener('click', (e) => {
  e.stopPropagation();
  const willShow = trendingPanel.classList.contains('hidden');
  trendingPanel.classList.toggle('hidden', !willShow);
  if (willShow) {
    showTrendingPeriod(currentTrendingSince, false);
  } else {
    hoverCardEl.classList.add('hidden');
    activeHoverRepo = null;
  }
});

document.getElementById('btn-trending-close').addEventListener('click', () => {
  trendingPanel.classList.add('hidden');
  hoverCardEl.classList.add('hidden');
  activeHoverRepo = null;
});

document.getElementById('btn-trending-refresh').addEventListener('click', () => {
  showTrendingPeriod(currentTrendingSince, true);
  showToast('正在同步刷新每日 / 每周 / 每月榜单...');
});

document.querySelectorAll('#trending-tabs .tr-tab').forEach((btn) => {
  btn.addEventListener('click', () => showTrendingPeriod(btn.dataset.since, false));
});

// -------------------- Appearance & Wallpaper --------------------
function saveAppearance() {
  chrome.storage.local.set({ cathub_appearance: appearance }, () => {
    if (chrome.runtime.lastError) showToast('保存壁纸失败：图片过大');
  });
}

function renderSavedWallpapers() {
  const row = document.getElementById('saved-wallpapers-row');
  if (!row) return;
  const list = Array.isArray(appearance.savedWallpapers) ? appearance.savedWallpapers : [];
  if (list.length === 0) {
    row.classList.add('hidden');
    row.innerHTML = '';
    return;
  }
  row.classList.remove('hidden');
  row.innerHTML = '';

  list.forEach((wp, idx) => {
    const thumb = document.createElement('div');
    thumb.className = 'wp-thumb' + (wp === appearance.customImage ? ' active' : '');
    thumb.style.backgroundImage = `url("${wp}")`;
    thumb.title = '点击切换此壁纸';
    thumb.addEventListener('click', () => {
      appearance.customImage = wp;
      appearance.wallpaperVisible = true;
      applyAppearance();
      saveAppearance();
    });

    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'wp-thumb-del';
    del.textContent = '×';
    del.title = '删除此壁纸';
    del.addEventListener('click', (e) => {
      e.stopPropagation();
      appearance.savedWallpapers.splice(idx, 1);
      if (appearance.customImage === wp) {
        appearance.customImage = appearance.savedWallpapers[0] || '';
      }
      applyAppearance();
      saveAppearance();
    });

    thumb.appendChild(del);
    row.appendChild(thumb);
  });
}

function setNewCustomWallpaper(imageSrc, toastMsg) {
  if (!Array.isArray(appearance.savedWallpapers)) appearance.savedWallpapers = [];
  appearance.savedWallpapers = [
    imageSrc,
    ...appearance.savedWallpapers.filter((x) => x !== imageSrc)
  ].slice(0, 4);
  appearance.customImage = imageSrc;
  appearance.wallpaperVisible = true;
  applyAppearance();
  saveAppearance();
  if (toastMsg) showToast(toastMsg);
}

function applyAppearance() {
  const root = document.documentElement;
  const body = document.body;
  const bgLayer = document.getElementById('custom-bg-layer');

  if (appearance.mode === 'custom') {
    appearance.mode = appearance.customTone === 'dark' ? 'light' : 'dark';
  }
  body.dataset.mode = appearance.mode;
  body.dataset.drawerSide = appearance.drawerSide === 'right' ? 'right' : 'left';

  let resolved = 'dark';
  if (appearance.mode === 'light') {
    resolved = 'light';
  } else if (appearance.mode === 'dark') {
    resolved = 'dark';
  } else if (appearance.mode === 'browser') {
    const col = appearance.browserColor || '#c8dde0';
    root.style.setProperty('--browser-solid-color', col);
    resolved = isHexColorLight(col) ? 'light' : 'dark';
  } else {
    resolved = systemDarkMQ.matches ? 'dark' : 'light';
  }
  body.dataset.resolvedTheme = resolved;

  const hasWallpaper = Boolean(appearance.customImage);
  const showWallpaper = hasWallpaper && appearance.wallpaperVisible !== false;

  if (showWallpaper) {
    bgLayer.style.backgroundImage = `url("${appearance.customImage}")`;
    body.classList.add('has-custom-bg');
    const cardAlpha = (appearance.cardOpacity ?? 25) / 100;
    root.style.setProperty('--card-alpha', String(cardAlpha));
    root.style.setProperty('--card-hover-alpha', String(Math.min(0.92, cardAlpha + 0.16)));
    root.style.setProperty('--bg-blur', `${appearance.bgBlur ?? 0}px`);
    root.style.setProperty('--scrim-alpha', String((appearance.scrimOpacity ?? 20) / 100));
  } else {
    body.classList.remove('has-custom-bg');
    bgLayer.style.backgroundImage = '';
    root.style.removeProperty('--card-alpha');
    root.style.removeProperty('--card-hover-alpha');
    root.style.removeProperty('--bg-blur');
    root.style.removeProperty('--scrim-alpha');
  }

  // Sync segmented controls
  document.querySelectorAll('#mode-grid .seg-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.mode === appearance.mode);
  });

  const browserBar = document.getElementById('browser-color-bar');
  const browserPicker = document.getElementById('browser-color-picker');
  if (browserBar) browserBar.classList.toggle('hidden', appearance.mode !== 'browser');
  if (browserPicker && appearance.browserColor) browserPicker.value = appearance.browserColor;

  document.getElementById('wallpaper-toggle-wrap').classList.toggle('hidden', !hasWallpaper);
  document.getElementById('toggle-wallpaper-visible').checked = showWallpaper;
  document.getElementById('btn-clear-custom-bg').classList.toggle('hidden', !hasWallpaper);
  document.getElementById('wallpaper-adjust-section').classList.toggle('hidden', !showWallpaper);

  document.getElementById('slider-scrim-opacity').value = String(appearance.scrimOpacity ?? 20);
  document.getElementById('val-scrim-opacity').textContent = `${appearance.scrimOpacity ?? 20}%`;

  document.getElementById('slider-bg-blur').value = String(appearance.bgBlur ?? 0);
  document.getElementById('val-bg-blur').textContent = `${appearance.bgBlur ?? 0}px`;

  document.getElementById('slider-card-opacity').value = String(appearance.cardOpacity ?? 25);
  document.getElementById('val-card-opacity').textContent = `${appearance.cardOpacity ?? 25}%`;

  renderSavedWallpapers();
}

systemDarkMQ.addEventListener('change', () => {
  if (appearance.mode === 'system') applyAppearance();
});

document.querySelectorAll('#mode-grid .seg-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    appearance.mode = btn.dataset.mode;
    applyAppearance();
    saveAppearance();
  });
});

document.getElementById('browser-color-picker').addEventListener('input', (e) => {
  appearance.browserColor = e.target.value;
  appearance.mode = 'browser';
  applyAppearance();
  saveAppearance();
});

document.getElementById('btn-eyedropper').addEventListener('click', async () => {
  if (!window.EyeDropper) {
    showToast('当前浏览器不支持吸色器，请点击左侧色块选择');
    return;
  }
  try {
    const res = await new window.EyeDropper().open();
    if (res?.sRGBHex) {
      appearance.browserColor = res.sRGBHex;
      appearance.mode = 'browser';
      applyAppearance();
      saveAppearance();
      showToast(`已吸取浏览器颜色 ${res.sRGBHex}`);
    }
  } catch {
    // cancelled
  }
});

document.getElementById('slider-scrim-opacity').addEventListener('input', (e) => {
  appearance.scrimOpacity = parseInt(e.target.value, 10);
  applyAppearance();
  saveAppearance();
});

document.getElementById('slider-bg-blur').addEventListener('input', (e) => {
  appearance.bgBlur = parseInt(e.target.value, 10);
  applyAppearance();
  saveAppearance();
});

document.getElementById('slider-card-opacity').addEventListener('input', (e) => {
  appearance.cardOpacity = parseInt(e.target.value, 10);
  applyAppearance();
  saveAppearance();
});

document.getElementById('custom-bg-file').addEventListener('change', (e) => {
  const file = e.target.files?.[0];
  e.target.value = '';
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    const img = new Image();
    img.onload = () => {
      const maxW = 1920;
      const scale = Math.min(1, maxW / img.width);
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(img.width * scale);
      canvas.height = Math.round(img.height * scale);
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      setNewCustomWallpaper(canvas.toDataURL('image/jpeg', 0.85), '已切换为新上传的壁纸');
    };
    img.src = reader.result;
  };
  reader.readAsDataURL(file);
});

document.getElementById('btn-apply-bg-url').addEventListener('click', () => {
  const url = document.getElementById('custom-bg-url').value.trim();
  if (!url) return;
  setNewCustomWallpaper(normalizeUrl(url), '已应用自定义壁纸链接');
});

document.getElementById('toggle-wallpaper-visible').addEventListener('change', (e) => {
  appearance.wallpaperVisible = e.target.checked;
  applyAppearance();
  saveAppearance();
  showToast(appearance.wallpaperVisible ? '已恢复显示自定义壁纸' : '已暂时隐藏壁纸');
});

document.getElementById('btn-clear-custom-bg').addEventListener('click', () => {
  appearance.customImage = '';
  appearance.wallpaperVisible = true;
  document.getElementById('custom-bg-url').value = '';
  applyAppearance();
  saveAppearance();
  showToast('已删除当前壁纸');
});

// -------------------- Shortcuts CRUD & Drag-Drop (No "+" tile on main grid!) --------------------
function saveShortcuts() {
  chrome.storage.local.set({ cathub_shortcuts: shortcuts, cathub_shortcuts_ver: 3 });
}

function renderShortcuts() {
  const grid = document.getElementById('shortcuts-grid');
  grid.innerHTML = '';

  shortcuts.forEach((item, index) => {
    const card = document.createElement('a');
    card.className = 'shortcut-card';
    card.href = item.url;
    card.draggable = true;
    card.dataset.index = String(index);

    const iconBox = document.createElement('div');
    iconBox.className = 'shortcut-icon-box';

    const host = getHostname(item.url);
    const curatedIcon = getCuratedOfficialIcon(host);

    if (item.customIcon) {
      const img = document.createElement('img');
      img.src = item.customIcon;
      img.alt = item.name;
      iconBox.appendChild(img);
    } else if (curatedIcon) {
      const img = document.createElement('img');
      img.src = curatedIcon;
      img.alt = item.name;
      iconBox.appendChild(img);
    } else if (host && iconCache[host]) {
      const img = document.createElement('img');
      img.src = iconCache[host];
      img.alt = item.name;
      iconBox.appendChild(img);
    } else {
      const applyMonogram = () => {
        if (iconCache[host]) return;
        iconBox.innerHTML = '';
        iconBox.classList.add('monogram-tile');
        iconBox.style.background = getMonogramGradient(host || item.name);
        iconBox.textContent = (item.name || '?').slice(0, 2);
      };

      const img = document.createElement('img');
      img.alt = item.name;
      img.src = getNativeFaviconUrl(item.url, 64) || '';
      img.onerror = applyMonogram;
      iconBox.appendChild(img);
      requestRealOfficialIcon(item.url, host, img, applyMonogram);
    }

    const title = document.createElement('div');
    title.className = 'shortcut-title';
    title.textContent = item.name;

    const actions = document.createElement('div');
    actions.className = 'shortcut-actions';

    const editBtn = document.createElement('button');
    editBtn.type = 'button';
    editBtn.className = 'mini-action-btn';
    editBtn.title = '编辑';
    editBtn.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/></svg>`;
    editBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      openModal(item);
    });

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'mini-action-btn danger';
    delBtn.title = '删除';
    delBtn.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 6 6 18M6 6l12 12"/></svg>`;
    delBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      shortcuts.splice(index, 1);
      saveShortcuts();
      renderShortcuts();
      showToast(`已移除 ${item.name}`);
    });

    actions.appendChild(editBtn);
    actions.appendChild(delBtn);

    const iconWrap = document.createElement('div');
    iconWrap.className = 'shortcut-icon-wrap';
    iconWrap.appendChild(iconBox);
    iconWrap.appendChild(actions);

    card.appendChild(iconWrap);
    card.appendChild(title);

    card.addEventListener('dragstart', () => {
      dragSrcIndex = index;
      card.classList.add('dragging');
    });
    card.addEventListener('dragend', () => {
      card.classList.remove('dragging');
      dragSrcIndex = null;
    });
    card.addEventListener('dragover', (e) => e.preventDefault());
    card.addEventListener('drop', (e) => {
      e.preventDefault();
      if (dragSrcIndex === null || dragSrcIndex === index) return;
      const [moved] = shortcuts.splice(dragSrcIndex, 1);
      shortcuts.splice(index, 0, moved);
      saveShortcuts();
      renderShortcuts();
    });

    grid.appendChild(card);
  });
}

// -------------------- Add/Edit Modal + Smart Icon Recommendations --------------------
const modal = document.getElementById('shortcut-modal');
const form = document.getElementById('shortcut-form');
const nameInput = document.getElementById('shortcut-name');
const urlInput = document.getElementById('shortcut-url');
const customIconInput = document.getElementById('shortcut-custom-icon');
const previewBox = document.getElementById('modal-icon-preview');
const suggestStatusEl = document.getElementById('icon-suggestions-status');
const suggestGridEl = document.getElementById('icon-suggestions-grid');

let suggestTimer = null;
let suggestReqSeq = 0;

function updateModalIconPreview(src) {
  previewBox.innerHTML = '';
  if (src) {
    const img = document.createElement('img');
    img.src = src;
    previewBox.appendChild(img);
  } else {
    const span = document.createElement('span');
    span.className = 'preview-placeholder';
    span.textContent = '自动';
    previewBox.appendChild(span);
  }
}

function triggerIconRecommendations() {
  const name = nameInput.value.trim();
  const url = urlInput.value.trim();
  if (!name && !url) {
    suggestStatusEl.classList.add('hidden');
    suggestGridEl.classList.add('hidden');
    suggestGridEl.innerHTML = '';
    return;
  }

  const seq = ++suggestReqSeq;
  suggestStatusEl.textContent = '正在推荐该网站的官方图标...';
  suggestStatusEl.classList.remove('hidden');

  chrome.runtime.sendMessage({ type: 'CATHUB_SEARCH_SITE_ICONS', name, url }, (res) => {
    if (seq !== suggestReqSeq) return;
    const icons = res?.icons || [];
    suggestGridEl.innerHTML = '';

    if (icons.length === 0) {
      suggestStatusEl.textContent = '未匹配到推荐图标，可直接上传 PNG / JPG / SVG 或保存后自动获取';
      suggestGridEl.classList.add('hidden');
      return;
    }

    suggestStatusEl.textContent = `找到 ${icons.length} 个推荐图标（点击选用）：`;
    suggestGridEl.classList.remove('hidden');

    icons.forEach((ic) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'icon-suggest-item' + (customIconInput.value === ic.dataUrl ? ' active' : '');
      btn.title = ic.label;

      const img = document.createElement('img');
      img.src = ic.dataUrl;
      img.alt = ic.label;
      btn.appendChild(img);

      btn.addEventListener('click', () => {
        customIconInput.value = ic.dataUrl;
        updateModalIconPreview(ic.dataUrl);
        suggestGridEl.querySelectorAll('.icon-suggest-item').forEach((el) => el.classList.remove('active'));
        btn.classList.add('active');
      });

      suggestGridEl.appendChild(btn);
    });
  });
}

function scheduleIconRecommendations() {
  clearTimeout(suggestTimer);
  suggestTimer = setTimeout(triggerIconRecommendations, 450);
}

nameInput.addEventListener('input', scheduleIconRecommendations);
urlInput.addEventListener('input', scheduleIconRecommendations);
document.getElementById('btn-search-icons').addEventListener('click', triggerIconRecommendations);

function openModal(item = null) {
  sideDrawer.classList.remove('open');
  document.getElementById('modal-title').textContent = item ? '编辑快捷网站' : '添加快捷网站';
  document.getElementById('shortcut-id').value = item ? item.id : '';
  nameInput.value = item ? item.name : '';
  urlInput.value = item ? item.url : '';
  customIconInput.value = item ? (item.customIcon || '') : '';
  updateModalIconPreview(customIconInput.value);
  suggestStatusEl.classList.add('hidden');
  suggestGridEl.classList.add('hidden');
  suggestGridEl.innerHTML = '';
  modal.classList.remove('hidden');
  nameInput.focus();
  if (item) triggerIconRecommendations();
}

function closeModal() {
  clearTimeout(suggestTimer);
  modal.classList.add('hidden');
}

document.getElementById('btn-drawer-add').addEventListener('click', () => openModal(null));

document.getElementById('shortcut-icon-file').addEventListener('change', (e) => {
  const file = e.target.files?.[0];
  e.target.value = '';
  if (!file) return;

  const isSvg = file.type === 'image/svg+xml' || /\.svg$/i.test(file.name);
  const reader = new FileReader();

  if (isSvg) {
    reader.onload = () => {
      customIconInput.value = reader.result;
      updateModalIconPreview(reader.result);
      suggestGridEl.querySelectorAll('.icon-suggest-item').forEach((el) => el.classList.remove('active'));
      showToast('已载入 SVG 矢量图标，点击保存生效');
    };
    reader.readAsDataURL(file);
    return;
  }

  reader.onload = () => {
    const img = new Image();
    img.onload = () => {
      const size = 128;
      const canvas = document.createElement('canvas');
      canvas.width = size;
      canvas.height = size;
      const ctx = canvas.getContext('2d');
      const scale = Math.min(size / img.width, size / img.height);
      const w = img.width * scale;
      const h = img.height * scale;
      ctx.drawImage(img, (size - w) / 2, (size - h) / 2, w, h);
      const dataUrl = canvas.toDataURL('image/png');
      customIconInput.value = dataUrl;
      updateModalIconPreview(dataUrl);
      suggestGridEl.querySelectorAll('.icon-suggest-item').forEach((el) => el.classList.remove('active'));
      showToast('已载入自定义图标，点击保存生效');
    };
    img.src = reader.result;
  };
  reader.readAsDataURL(file);
});

document.getElementById('btn-clear-shortcut-icon').addEventListener('click', () => {
  customIconInput.value = '';
  updateModalIconPreview('');
  suggestGridEl.querySelectorAll('.icon-suggest-item').forEach((el) => el.classList.remove('active'));
  showToast('已恢复默认图标，点击保存生效');
});

document.getElementById('btn-modal-close').addEventListener('click', closeModal);
document.getElementById('btn-modal-cancel').addEventListener('click', closeModal);
modal.addEventListener('click', (e) => {
  if (e.target === modal) closeModal();
});

form.addEventListener('submit', (e) => {
  e.preventDefault();
  const id = document.getElementById('shortcut-id').value;
  const name = nameInput.value.trim();
  const url = normalizeUrl(urlInput.value);
  const customIcon = customIconInput.value.trim();
  if (!name || !url) return;

  if (id) {
    const idx = shortcuts.findIndex((s) => s.id === id);
    if (idx >= 0) shortcuts[idx] = { ...shortcuts[idx], name, url, customIcon };
    showToast('快捷方式已更新');
  } else {
    shortcuts.push({ id: `s_${Date.now()}`, name, url, customIcon });
    showToast(`已添加 ${name}`);
  }
  saveShortcuts();
  renderShortcuts();
  closeModal();
});

document.getElementById('btn-refresh-icons').addEventListener('click', () => {
  iconCache = {};
  saveIconCache();
  renderShortcuts();
  showToast('正在后台重新获取全部站点高清官方图标...');
});

// -------------------- Init --------------------
chrome.storage.local.get(
  ['cathub_shortcuts', 'cathub_shortcuts_ver', 'cathub_appearance', 'cathub_icon_cache_v2', 'cathub_gh_trending_cache', 'cathub_plugins', 'cathub_settings'],
  (res) => {
    if (res?.cathub_icon_cache_v2 && typeof res.cathub_icon_cache_v2 === 'object') {
      iconCache = res.cathub_icon_cache_v2;
    }
    if (res?.cathub_gh_trending_cache && typeof res.cathub_gh_trending_cache === 'object') {
      trendingCache = res.cathub_gh_trending_cache;
    }
    if (res?.cathub_appearance) {
      appearance = { ...DEFAULT_APPEARANCE, ...res.cathub_appearance };
    }
    pluginState = {
      downloader: true,
      speed: res?.cathub_settings?.speedEnabled !== false,
      trending: appearance.showTrending !== false,
      ...(res?.cathub_plugins || {})
    };
    applyAppearance();
    renderPluginSwitches();
    applyTrendingVisibility();
    // Pre-sync all 3 periods quietly ONLY when GitHub Trending plugin is enabled
    if (pluginState.trending !== false) {
      syncAllTrendingPeriods(false);
    }

  if (res?.cathub_shortcuts_ver >= 2 && Array.isArray(res?.cathub_shortcuts)) {
    shortcuts = res.cathub_shortcuts;
    if ((res?.cathub_shortcuts_ver || 0) < 3) {
      if (!shortcuts.some((s) => getHostname(s.url) === 'x.com')) {
        shortcuts.push({ id: 'p25', name: 'X', url: 'https://x.com/home' });
      }
      saveShortcuts();
    }
  } else {
    const existingCustom = Array.isArray(res?.cathub_shortcuts)
      ? res.cathub_shortcuts.filter((s) => !/^s[1-6]$/.test(s.id))
      : [];
    const presetUrls = new Set(PRESET_SHORTCUTS_V2.map((p) => p.url));
    shortcuts = [
      ...PRESET_SHORTCUTS_V2.map((p) => ({ ...p })),
      ...existingCustom.filter((c) => !presetUrls.has(c.url))
    ];
    saveShortcuts();
  }
  renderShortcuts();
});
