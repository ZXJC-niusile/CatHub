// CatHub Main-World Hook (runs at document_start in page MAIN world)
// 1. Hijacks HTMLMediaElement (play / playbackRate) to track all videos (including closed Shadow DOM) & enforce >2x speeds.
// 2. Passively extracts direct media URLs from X/Twitter GraphQL, Bilibili playinfo, and YouTube player responses.

(() => {
  if (window.__CATHUB_MAIN_HOOK_INSTALLED__) return;
  window.__CATHUB_MAIN_HOOK_INSTALLED__ = true;

  const SOURCE_TAG = 'CATHUB_MAIN_HOOK';

  // Persistent in-page cache so isolated content script never misses early document_start/DOMContentLoaded captures
  const capturedCache = {
    xByTweetId: new Map(),
    douyinById: new Map(),
    xhsItems: [],
    bili: null,
    yt: null
  };

  const MAX_CACHE_ENTRIES = 40;
  function setBoundedMap(map, key, val) {
    if (map.has(key)) map.delete(key);
    map.set(key, val);
    while (map.size > MAX_CACHE_ENTRIES) {
      map.delete(map.keys().next().value);
    }
  }

  function emit(type, payload) {
    try {
      if (type === 'X_MEDIA' && payload?.tweetId) {
        setBoundedMap(capturedCache.xByTweetId, payload.tweetId, payload);
      } else if (type === 'DOUYIN_MEDIA' && payload?.awemeId) {
        setBoundedMap(capturedCache.douyinById, payload.awemeId, payload);
      } else if (type === 'XHS_MEDIA' && Array.isArray(payload?.items)) {
        capturedCache.xhsItems = payload.items.slice(0, 40);
      } else if (type === 'BILI_MEDIA') {
        capturedCache.bili = payload;
      } else if (type === 'YT_MEDIA') {
        capturedCache.yt = payload;
      }
      window.postMessage({ source: SOURCE_TAG, type, payload }, '*');
    } catch {
      // ignore
    }
  }

  // ==================== 1. Video & playbackRate Hijacking ====================
  const trackedVideos = new Set();
  function trackVideo(v) {
    if (!v) return;
    trackedVideos.add(v);
    // Prune detached <video> elements so their hardware decode buffers can be GC'd immediately (saves RAM on 8GB machines!)
    if (trackedVideos.size > 16) {
      for (const item of trackedVideos) {
        if (item !== v && item.isConnected === false) {
          trackedVideos.delete(item);
        }
      }
      while (trackedVideos.size > 30) {
        trackedVideos.delete(trackedVideos.values().next().value);
      }
    }
  }
  const rateDesc = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'playbackRate');
  const origSetRate = rateDesc?.set;
  const origGetRate = rateDesc?.get;
  const origPlay = HTMLMediaElement.prototype.play;

  if (origSetRate && origGetRate) {
    Object.defineProperty(HTMLMediaElement.prototype, 'playbackRate', {
      configurable: true,
      enumerable: true,
      get() {
        return origGetRate.call(this);
      },
      set(val) {
        trackVideo(this);
        // If CatHub locked a target rate (>2x or explicit user choice), block site scripts from clamping/resetting it for 2.5s
        const lockedRate = this.__cathubLockedRate;
        const lockedAt = this.__cathubLockedAt || 0;
        if (
          lockedRate &&
          !this.__cathubInternalSet &&
          Math.abs(Number(val) - lockedRate) > 0.01 &&
          Date.now() - lockedAt < 2500
        ) {
          return origSetRate.call(this, lockedRate);
        }
        return origSetRate.call(this, val);
      }
    });
  }

  if (origPlay) {
    HTMLMediaElement.prototype.play = function (...args) {
      try {
        trackVideo(this);
        if (this.__cathubLockedRate && origSetRate) {
          this.__cathubInternalSet = true;
          origSetRate.call(this, this.__cathubLockedRate);
          this.__cathubInternalSet = false;
        }
      } catch {
        // ignore
      }
      return origPlay.apply(this, args);
    };
  }

  function applyMainWorldSpeed(rate) {
    const num = Math.max(0.25, Math.min(16, Number(rate)));
    if (!Number.isFinite(num)) return 0;

    // Collect both tracked videos (even closed Shadow DOM) and DOM videos/bwp-video
    const all = new Set(trackedVideos);
    document.querySelectorAll('video, bwp-video').forEach((v) => all.add(v));

    let count = 0;
    for (const v of all) {
      if (!v) continue;
      try {
        if (v.readyState >= 1 && v.duration === Infinity) continue;
        v.__cathubLockedRate = num;
        v.__cathubLockedAt = Date.now();
        v.__cathubInternalSet = true;
        if (origSetRate && v instanceof HTMLMediaElement) {
          origSetRate.call(v, num);
        } else {
          v.playbackRate = num;
        }
        v.__cathubInternalSet = false;
        count++;
      } catch {
        // ignore
      }
    }

    // Bilibili native player API hook if present (supports WASM bwp-video too)
    try {
      if (window.player && typeof window.player.setPlaybackRate === 'function') {
        window.player.setPlaybackRate(num);
      }
    } catch {
      // ignore
    }

    return count;
  }

  // Listen for commands from isolated content script
  window.addEventListener('message', (event) => {
    if (event.source !== window || !event.data || event.data.source !== 'CATHUB_ISOLATED') return;
    if (event.data.type === 'SET_SPEED') {
      const applied = applyMainWorldSpeed(event.data.rate);
      emit('SPEED_APPLIED', { rate: event.data.rate, applied });
    } else if (event.data.type === 'REQUEST_SYNC') {
      // Replay all early-captured media so document_idle content scripts never miss anything
      checkInitialGlobals();
      if (capturedCache.bili) {
        window.postMessage({ source: SOURCE_TAG, type: 'BILI_MEDIA', payload: capturedCache.bili }, '*');
      }
      if (capturedCache.yt) {
        window.postMessage({ source: SOURCE_TAG, type: 'YT_MEDIA', payload: capturedCache.yt }, '*');
      }
      for (const payload of capturedCache.xByTweetId.values()) {
        window.postMessage({ source: SOURCE_TAG, type: 'X_MEDIA', payload }, '*');
      }
      for (const payload of capturedCache.douyinById.values()) {
        window.postMessage({ source: SOURCE_TAG, type: 'DOUYIN_MEDIA', payload }, '*');
      }
      if (capturedCache.xhsItems.length > 0) {
        window.postMessage({ source: SOURCE_TAG, type: 'XHS_MEDIA', payload: { items: capturedCache.xhsItems } }, '*');
      }
    } else if (event.data.type === 'EXTRACT_DOUYIN_FIBER') {
      // AIX-style trick: read Douyin's active aweme directly from React Fiber on the active video slide!
      try {
        const targets = [
          document.querySelector('[data-e2e="feed-active-video"]'),
          document.querySelector('[data-e2e="feed-active-video"] video'),
          document.querySelector('.xgplayer video'),
          document.querySelector('video')
        ].filter(Boolean);

        let foundActiveId = null;
        for (const el of targets) {
          const fiberKey = Object.keys(el).find((k) => k.startsWith('__reactFiber$') || k.startsWith('__reactProps$'));
          if (!fiberKey) continue;
          let node = el[fiberKey];
          let steps = 0;
          while (node && steps < 55) {
            const props = node.memoizedProps || node;
            const candidate =
              props?.awemeInfo ||
              props?.aweme ||
              props?.data?.awemeInfo ||
              props?.data?.aweme ||
              (props?.aweme_id && props?.video ? props : null) ||
              (props?.awemeId && props?.video ? props : null);
            if (candidate && (candidate.aweme_id || candidate.awemeId)) {
              const id = String(candidate.aweme_id || candidate.awemeId);
              extractDouyinFromObject(candidate);
              foundActiveId = id;
              break;
            }
            node = node.return;
            steps++;
          }
          if (foundActiveId) break;
        }
        if (foundActiveId && capturedCache.douyinById.has(foundActiveId)) {
          emit('DOUYIN_ACTIVE_RESOLVED', capturedCache.douyinById.get(foundActiveId));
        }
      } catch {
        // ignore
      }
    } else if (event.data.type === 'EXTRACT_X_FIBER' && event.data.tweetId) {
      // Media-Harvest trick: inspect React fiber on the tweet article to extract video_info even on SSR/already-loaded tweets
      try {
        const links = document.querySelectorAll(`a[href*="/status/${event.data.tweetId}"]`);
        for (const link of links) {
          const article = link.closest('article');
          if (!article) continue;
          const fiberKey = Object.keys(article).find((k) => k.startsWith('__reactFiber$') || k.startsWith('__reactProps$'));
          if (!fiberKey) continue;
          let node = article[fiberKey];
          let steps = 0;
          while (node && steps < 40) {
            const props = node.memoizedProps || node;
            if (props) extractXMediaFromObject(props);
            node = node.return;
            steps++;
          }
        }
      } catch {
        // ignore
      }
    }
  });

  // ==================== 2. X / Twitter GraphQL Parser ====================
  function extractXMediaFromObject(obj, visited = new Set()) {
    if (!obj || typeof obj !== 'object' || visited.has(obj)) return;
    visited.add(obj);

    if (Array.isArray(obj)) {
      for (const item of obj) extractXMediaFromObject(item, visited);
      return;
    }

    const legacy = obj.legacy || obj;
    const tweetId = legacy.id_str || obj.rest_id;
    const extMedia = legacy?.extended_entities?.media;

    if (tweetId && Array.isArray(extMedia) && extMedia.length > 0) {
      const items = [];
      for (const m of extMedia) {
        if (m.type === 'video' || m.type === 'animated_gif') {
          const variants = (m.video_info?.variants || [])
            .filter((v) => v.content_type === 'video/mp4' && v.url)
            .sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0));
          if (variants.length > 0) {
            items.push({
              kind: 'video',
              tweetId,
              url: variants[0].url,
              variants: variants.map((v) => ({
                url: v.url,
                bitrate: v.bitrate || 0,
                quality: v.bitrate ? `${Math.round(v.bitrate / 1000)}kbps` : 'MP4'
              })),
              poster: m.media_url_https || '',
              ext: 'mp4',
              source: 'X/Twitter'
            });
          }
        } else if (m.type === 'photo' && m.media_url_https) {
          let origUrl = m.media_url_https;
          try {
            const u = new URL(origUrl);
            u.searchParams.set('name', 'orig');
            origUrl = u.toString();
          } catch {
            // ignore
          }
          items.push({
            kind: 'image',
            tweetId,
            url: origUrl,
            poster: m.media_url_https,
            ext: 'jpg',
            source: 'X/Twitter'
          });
        }
      }
      if (items.length > 0) {
        emit('X_MEDIA', { tweetId, items });
      }
    }

    for (const key of Object.keys(obj)) {
      const val = obj[key];
      if (val && typeof val === 'object') {
        extractXMediaFromObject(val, visited);
      }
    }
  }

  // ==================== 3. Bilibili PlayInfo Parser ====================
  const BILI_QN_MAP = {
    127: '8K 超高清',
    126: '杜比视界',
    125: 'HDR 真彩',
    120: '4K 超清',
    116: '1080P 60帧',
    112: '1080P+ 高码率',
    80: '1080P 高清',
    64: '720P 高清',
    32: '480P 清晰',
    16: '360P 流畅'
  };

  function parseBilibiliPlayInfo(data) {
    if (!data) return;
    const payload = data.data || data.result || data;
    if (!payload || typeof payload !== 'object') return;

    const items = [];
    const title = document.title.replace(/_哔哩哔哩.*$/, '').trim() || 'bilibili_video';

    if (Array.isArray(payload.durl)) {
      payload.durl.forEach((seg, idx) => {
        if (seg.url) {
          items.push({
            kind: 'video',
            url: seg.url,
            ext: seg.url.includes('.flv') ? 'flv' : 'mp4',
            size: seg.size || 0,
            quality: BILI_QN_MAP[payload.quality] || `${payload.quality || '直链'}P`,
            label: `${title} [完整音视频${payload.durl.length > 1 ? ` P${idx + 1}` : ''}]`,
            source: 'B站',
            referer: 'https://www.bilibili.com/'
          });
        }
      });
    }

    if (payload.dash) {
      const videos = payload.dash.video || [];
      const seenQn = new Set();
      for (const v of videos) {
        const url = v.baseUrl || v.base_url || (v.backupUrl && v.backupUrl[0]);
        if (!url) continue;
        const qKey = `${v.id}_${v.codecs || ''}`;
        if (seenQn.has(qKey)) continue;
        seenQn.add(qKey);
        items.push({
          kind: 'video',
          url,
          ext: 'm4s',
          quality: `${BILI_QN_MAP[v.id] || `${v.height || ''}p`} (仅视频轨)`,
          label: `${title} - ${v.width || ''}x${v.height || ''} ${v.codecs || ''}`,
          source: 'B站 DASH',
          referer: 'https://www.bilibili.com/'
        });
      }

      const audios = payload.dash.audio || [];
      if (audios.length > 0) {
        const bestAudio = audios.slice().sort((a, b) => (b.bandwidth || 0) - (a.bandwidth || 0))[0];
        const aUrl = bestAudio.baseUrl || bestAudio.base_url || (bestAudio.backupUrl && bestAudio.backupUrl[0]);
        if (aUrl) {
          items.push({
            kind: 'audio',
            url: aUrl,
            ext: 'm4a',
            quality: '最高音质 (音频轨)',
            label: `${title} [音频]`,
            source: 'B站 DASH',
            referer: 'https://www.bilibili.com/'
          });
        }
      }
    }

    if (items.length > 0) {
      emit('BILI_MEDIA', { items, title });
    }
  }

  // ==================== 4. YouTube Player Parser ====================
  function parseYouTubePlayerResponse(data) {
    if (!data || typeof data !== 'object') return;
    const videoDetails = data.videoDetails || {};
    const streamingData = data.streamingData || {};
    const title = videoDetails.title || document.title.replace(/ - YouTube$/, '').trim() || 'youtube_video';
    const videoId = videoDetails.videoId || '';
    const isLive = Boolean(videoDetails.isLive || (videoDetails.isLiveContent && streamingData.hlsManifestUrl));

    const items = [];
    const formats = streamingData.formats || [];
    for (const f of formats) {
      if (f.url) {
        items.push({
          kind: 'video',
          url: f.url,
          ext: (f.mimeType || '').includes('webm') ? 'webm' : 'mp4',
          size: parseInt(f.contentLength || '0', 10) || 0,
          quality: `${f.qualityLabel || f.quality || 'MP4'} (音画合并)`,
          label: title,
          source: 'YouTube'
        });
      }
    }

    const adaptive = streamingData.adaptiveFormats || [];
    for (const f of adaptive) {
      if (f.url) {
        const isAudio = (f.mimeType || '').startsWith('audio/');
        items.push({
          kind: isAudio ? 'audio' : 'video',
          url: f.url,
          ext: isAudio ? 'm4a' : ((f.mimeType || '').includes('webm') ? 'webm' : 'mp4'),
          size: parseInt(f.contentLength || '0', 10) || 0,
          quality: isAudio ? `音频 ${Math.round((f.bitrate || 0) / 1000)}kbps` : `${f.qualityLabel || ''} (仅视频)`,
          label: title,
          source: 'YouTube'
        });
      }
    }

    if (videoId) {
      items.push({
        kind: 'image',
        url: `https://i.ytimg.com/vi/${videoId}/maxresdefault.jpg`,
        poster: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
        ext: 'jpg',
        quality: '高清封面',
        label: `${title} (封面)`,
        source: 'YouTube'
      });
    }

    emit('YT_MEDIA', {
      videoId,
      title,
      isLive,
      hasEncryptedFormats:
        formats.some((f) => f.signatureCipher && !f.url) ||
        adaptive.some((f) => f.signatureCipher && !f.url),
      items
    });
  }

  // ==================== 4.5 Douyin (抖音) Watermark-Free Media Extractor (AIX-style) ====================
  function pickBestDouyinUrl(urlList) {
    if (!Array.isArray(urlList) || urlList.length === 0) return '';
    // Prefer direct douyinvod / zjcdn HTTPS URLs over redirector endpoints
    const preferred =
      urlList.find((u) => typeof u === 'string' && /^https:\/\//.test(u) && /douyinvod|zjcdn|bytevcloud/i.test(u)) ||
      urlList.find((u) => typeof u === 'string' && /^https?:\/\//.test(u)) ||
      '';
    return preferred.replace(/\/playwm\//g, '/play/');
  }

  function extractDouyinFromObject(obj, visited = new Set()) {
    if (!obj || typeof obj !== 'object' || visited.has(obj)) return;
    visited.add(obj);

    if (Array.isArray(obj)) {
      for (const item of obj) extractDouyinFromObject(item, visited);
      return;
    }

    // Match Douyin aweme item (feed, detail, search, profile, related, or React Fiber camelCase awemeInfo)
    const awemeId = obj.aweme_id || obj.awemeId;
    if (awemeId && (obj.video || obj.images)) {
      const desc = (obj.desc || '').replace(/\s+/g, ' ').trim();
      const author = obj.author?.nickname || obj.authorInfo?.nickname || '';
      const baseTitle = desc ? `${author ? `${author} - ` : ''}${desc}`.slice(0, 72) : `抖音_${awemeId}`;

      const getUrlList = (addr) => addr?.url_list || addr?.urlList || (Array.isArray(addr) ? addr : []);
      const cover = pickBestDouyinUrl(
        getUrlList(obj.video?.origin_cover || obj.video?.originCover || obj.video?.cover)
      );

      const videos = [];
      const seenRes = new Set();

      // 1. High-resolution bit_rate variants (deduplicated by resolution: 1080p, 720p, 576p, 540p, prefer H.264)
      const bitRates = obj.video?.bit_rate || obj.video?.bitRateList || [];
      if (Array.isArray(bitRates) && bitRates.length > 0) {
        const sorted = bitRates.slice().sort((a, b) => {
          const pa = a.play_addr || a.playAddr || {};
          const pb = b.play_addr || b.playAddr || {};
          const resA = Math.min(pa.width || a.width || 0, pa.height || a.height || 0);
          const resB = Math.min(pb.width || b.width || 0, pb.height || b.height || 0);
          if (resB !== resA) return resB - resA;
          // Same resolution -> prefer H.264 (is_h265 === 0), then highest bitrate / file size
          const codecDiff = (a.is_h265 || a.isH265 || 0) - (b.is_h265 || b.isH265 || 0);
          if (codecDiff !== 0) return codecDiff;
          return (b.bit_rate || pb.data_size || pb.dataSize || 0) - (a.bit_rate || pa.data_size || pa.dataSize || 0);
        });

        for (const br of sorted) {
          const playAddr = br.play_addr || br.playAddr || {};
          const rawList = getUrlList(playAddr);
          const url = pickBestDouyinUrl(rawList.length > 0 ? rawList : (br.playApi ? [br.playApi] : []));
          if (!url) continue;
          const w = playAddr.width || br.width || 0;
          const h = playAddr.height || br.height || 0;
          const shortSide = w && h ? Math.min(w, h) : 0;
          const resTag = shortSide ? `${shortSide}p` : (br.gear_name || br.gearName || '高清');
          if (seenRes.has(resTag)) continue;
          seenRes.add(resTag);
          videos.push({
            kind: 'video',
            awemeId: String(awemeId),
            url,
            ext: 'mp4',
            size: playAddr.data_size || playAddr.dataSize || 0,
            resTag,
            quality: `mp4 (${resTag})`,
            label: baseTitle,
            poster: cover,
            source: '抖音',
            referer: 'https://www.douyin.com/'
          });
        }
      }

      // 2. Fallback default play_addr
      const defaultPlayAddr = obj.video?.play_addr || obj.video?.playAddr || obj.video?.play_addr_h264;
      const defaultUrl = pickBestDouyinUrl(getUrlList(defaultPlayAddr));
      if (defaultUrl && videos.length === 0) {
        videos.push({
          kind: 'video',
          awemeId: String(awemeId),
          url: defaultUrl,
          ext: 'mp4',
          size: defaultPlayAddr?.data_size || 0,
          resTag: '高清',
          quality: 'mp4 (高清)',
          label: baseTitle,
          poster: cover,
          source: '抖音',
          referer: 'https://www.douyin.com/'
        });
      }

      // 3. Photo carousel (图文笔记)
      const images = [];
      if (Array.isArray(obj.images)) {
        obj.images.forEach((im, idx) => {
          const u = pickBestDouyinUrl(getUrlList(im));
          if (u) {
            images.push({
              kind: 'image',
              awemeId: String(awemeId),
              url: u,
              poster: u,
              ext: u.includes('.webp') ? 'webp' : 'jpg',
              quality: im.width && im.height ? `${im.width}×${im.height}` : '原图',
              label: `${baseTitle} 图${idx + 1}`,
              source: '抖音图文',
              referer: 'https://www.douyin.com/'
            });
          }
        });
      }

      // 4. Background music
      const musicUrl = pickBestDouyinUrl(getUrlList(obj.music?.play_url || obj.music?.playUrl));
      const music = musicUrl
        ? {
            kind: 'audio',
            awemeId: String(awemeId),
            url: musicUrl,
            ext: 'mp3',
            quality: 'mp3',
            label: obj.music?.title ? `${obj.music.title} (原声)` : `${baseTitle} (原声)`,
            source: '抖音音乐',
            referer: 'https://www.douyin.com/'
          }
        : null;

      if (videos.length > 0 || images.length > 0) {
        emit('DOUYIN_MEDIA', {
          awemeId: String(awemeId),
          title: baseTitle,
          author,
          desc,
          cover,
          videos: videos.slice(0, 6),
          images,
          music
        });
      }
      return;
    }

    for (const key of Object.keys(obj)) {
      const val = obj[key];
      if (val && typeof val === 'object') {
        extractDouyinFromObject(val, visited);
      }
    }
  }

  // ==================== 4.6 Xiaohongshu (小红书) Watermark-Free Media Extractor ====================
  function extractXhsFromObject(obj, visited = new Set()) {
    if (!obj || typeof obj !== 'object' || visited.has(obj)) return;
    visited.add(obj);
    if (Array.isArray(obj)) {
      for (const it of obj) extractXhsFromObject(it, visited);
      return;
    }
    const items = [];
    const noteCard = obj.note_card || obj.note || obj;
    if (noteCard && (noteCard.video?.media?.stream || Array.isArray(noteCard.image_list))) {
      const title = (noteCard.title || noteCard.desc || document.title || '小红书').slice(0, 60);
      const h264 = noteCard.video?.media?.stream?.h264;
      if (Array.isArray(h264) && h264[0]?.master_url) {
        items.push({
          kind: 'video',
          url: h264[0].master_url,
          ext: 'mp4',
          quality: '无水印 MP4',
          label: title,
          source: '小红书',
          referer: 'https://www.xiaohongshu.com/'
        });
      }
      if (Array.isArray(noteCard.image_list)) {
        noteCard.image_list.forEach((im, idx) => {
          const u = im.url_default || im.info_list?.[0]?.url;
          if (u) {
            items.push({
              kind: 'image',
              url: u,
              poster: u,
              ext: 'webp',
              quality: '无水印原图',
              label: `${title} #${idx + 1}`,
              source: '小红书',
              referer: 'https://www.xiaohongshu.com/'
            });
          }
        });
      }
      if (items.length > 0) {
        emit('XHS_MEDIA', { items });
        return;
      }
    }
    for (const k of Object.keys(obj)) {
      if (obj[k] && typeof obj[k] === 'object') extractXhsFromObject(obj[k], visited);
    }
  }

  // ==================== 5. Intercept fetch & XHR ====================
  const host = location.hostname;
  const isX = host.includes('x.com') || host.includes('twitter.com');
  const isBili = host.includes('bilibili.com');
  const isYT = host.includes('youtube.com');
  const isDouyin = host.includes('douyin.com');
  const isXhs = host.includes('xiaohongshu.com');

  if (isX || isBili || isYT || isDouyin || isXhs) {
    const origFetch = window.fetch;
    window.fetch = async function (...args) {
      const response = await origFetch.apply(this, args);
      try {
        const reqUrl = typeof args[0] === 'string' ? args[0] : args[0]?.url || '';
        if (isX && (reqUrl.includes('/i/api/graphql/') || reqUrl.includes('/2/timeline/'))) {
          response.clone().json().then((json) => extractXMediaFromObject(json)).catch(() => {});
        } else if (isBili && (reqUrl.includes('/x/player/wbi/playurl') || reqUrl.includes('/x/player/playurl'))) {
          response.clone().json().then((json) => parseBilibiliPlayInfo(json)).catch(() => {});
        } else if (isYT && reqUrl.includes('/youtubei/v1/player')) {
          response.clone().json().then((json) => parseYouTubePlayerResponse(json)).catch(() => {});
        } else if (isDouyin && (reqUrl.includes('/aweme/v1/web/') || reqUrl.includes('/aweme/v2/web/'))) {
          response.clone().json().then((json) => extractDouyinFromObject(json)).catch(() => {});
        } else if (isXhs && reqUrl.includes('/api/sns/web/v1/feed')) {
          response.clone().json().then((json) => extractXhsFromObject(json)).catch(() => {});
        }
      } catch {
        // ignore
      }
      return response;
    };

    const origOpen = XMLHttpRequest.prototype.open;
    const origSend = XMLHttpRequest.prototype.send;

    XMLHttpRequest.prototype.open = function (method, url, ...rest) {
      this.__cathubUrl = typeof url === 'string' ? url : '';
      return origOpen.call(this, method, url, ...rest);
    };

    XMLHttpRequest.prototype.send = function (...args) {
      this.addEventListener('load', function () {
        try {
          const url = this.__cathubUrl || '';
          if (this.responseType && this.responseType !== '' && this.responseType !== 'text') return;
          if (isX && (url.includes('/i/api/graphql/') || url.includes('/2/timeline/'))) {
            extractXMediaFromObject(JSON.parse(this.responseText));
          } else if (isBili && (url.includes('/x/player/wbi/playurl') || url.includes('/x/player/playurl'))) {
            parseBilibiliPlayInfo(JSON.parse(this.responseText));
          } else if (isYT && url.includes('/youtubei/v1/player')) {
            parseYouTubePlayerResponse(JSON.parse(this.responseText));
          } else if (isDouyin && (url.includes('/aweme/v1/web/') || url.includes('/aweme/v2/web/'))) {
            extractDouyinFromObject(JSON.parse(this.responseText));
          } else if (isXhs && url.includes('/api/sns/web/v1/feed')) {
            extractXhsFromObject(JSON.parse(this.responseText));
          }
        } catch {
          // ignore
        }
      });
      return origSend.apply(this, args);
    };
  }

  function checkInitialGlobals() {
    try {
      if (isBili && window.__playinfo__) parseBilibiliPlayInfo(window.__playinfo__);
      if (isYT) {
        const flexy = document.querySelector('ytd-watch-flexy');
        const resp = flexy?.playerData || window.ytInitialPlayerResponse;
        if (resp) parseYouTubePlayerResponse(resp);
      }
      if (isDouyin) {
        const renderData = document.getElementById('RENDER_DATA');
        if (renderData && renderData.textContent) {
          try {
            extractDouyinFromObject(JSON.parse(decodeURIComponent(renderData.textContent)));
          } catch {
            // ignore
          }
        }
      }
      if (isXhs && window.__INITIAL_STATE__) {
        extractXhsFromObject(window.__INITIAL_STATE__);
      }
    } catch {
      // ignore
    }
  }

  if (isYT) {
    window.addEventListener('yt-navigate-finish', () => setTimeout(checkInitialGlobals, 600));
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', checkInitialGlobals);
  } else {
    checkInitialGlobals();
  }
  setTimeout(checkInitialGlobals, 1500);
})();
