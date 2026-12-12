(() => {
  'use strict';

  const VIDEO_EXT_RE = /\.(mov|mp4|m4v|mkv|webm|avi)$/i;
  const UA = typeof navigator !== 'undefined' ? navigator.userAgent || '' : '';
  const IS_IOS =
    /iPad|iPhone|iPod/i.test(UA) ||
    (typeof navigator !== 'undefined' &&
      navigator.platform === 'MacIntel' &&
      navigator.maxTouchPoints > 1);
  const IS_ANDROID = /Android/i.test(UA);
  const IS_IN_APP_BROWSER =
    /FBAN|FBAV|FB_IAB|FBIOS|FB4A|Instagram|Line\/|MicroMessenger|Threads/i.test(UA);
  const IS_MOBILE =
    IS_IOS ||
    /Android|Mobile|Silk|Kindle|BlackBerry|Opera Mini|IEMobile/i.test(UA) ||
    (typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(pointer: coarse)').matches);
  const SUPPORTS_DIR_PICKER =
    typeof window !== 'undefined' && typeof window.showDirectoryPicker === 'function' && !IS_MOBILE;
  const MAX_AUDIO_DECODE_BYTES = IS_MOBILE ? 30 * 1024 * 1024 : 150 * 1024 * 1024;
  const ANALYSIS_CONCURRENCY = IS_MOBILE ? 1 : 2;
  const EXPORT_CONCURRENCY_MAX = IS_MOBILE ? 1 : 3;
  const PROBE_TIMEOUT_MS = IS_MOBILE ? 30000 : 15000;
  const SEEK_TIMEOUT_MS = IS_MOBILE ? 6000 : 4000;
  const DEMO_SAMPLE_VIDEOS = [
    { url: './samples/demo_tokyo.mp4', filename: 'demo_tokyo.mp4' },
    { url: './samples/demo_kawaguchiko.mp4', filename: 'demo_kawaguchiko.mp4' },
    { url: './samples/demo_kamakura_slowmo.mp4', filename: 'demo_kamakura_slowmo.mp4' },
  ];

  const STRATEGY_LABELS = {
    balanced: '綜合',
    motion: '動態',
    audio: '聲音',
    visual: '質感',
  };

  const state = {
    videos: [],
    selectedId: null,
    globalSeconds: 2,
    strategy: 'balanced',
    quality: IS_MOBILE ? '1080p' : 'original',
    fade: false,
    defaultMuteAudio: true,
    subFolderName: 'highlights_2s',
    subFolderCustom: false,
    outputParentHandle: null,
    previewMode: 'original',
    loopHighlight: true,
    playAllMode: false,
    isBusy: false,
    combinedExportResult: null,
    exportingProgress: new Map(),
    errorById: new Map(),
    dragState: null,
    subtitleDragState: null,
    rafId: null,
    audioCtx: null,
    subtitle: {
      enabled: true,
      showCity: true,
      showCountry: false,
      showDate: true,
      showTime: true,
      showSeconds: false,
      showDevice: false,
      showCustom: false,
      posPreset: 'bl',
      xPct: 4,
      yPct: 93,
      align: 'left',
      valign: 'bottom',
      sizePct: 3.4,
      style: 'box',
      layout: 'single',
    },
  };

  const el = {};

  function $(id) {
    return document.getElementById(id);
  }

  function round2(n) {
    return Math.round(n * 100) / 100;
  }

  function formatSec(sec) {
    const num = Number(sec);
    if (!Number.isFinite(num)) return '0.00';
    return num.toFixed(2);
  }

  function formatBytes(bytes) {
    const n = Number(bytes) || 0;
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    return `${(n / (1024 * 1024)).toFixed(2)} MB`;
  }

  function makeId() {
    if (window.crypto && typeof window.crypto.randomUUID === 'function') {
      return window.crypto.randomUUID();
    }
    return `vid_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 9)}`;
  }

  function getSelectedVideo() {
    return state.videos.find((v) => v.id === state.selectedId) || null;
  }

  function showBanner(text, type = 'info') {
    el.statusBannerText.textContent = text;
    el.statusBanner.classList.remove('is-hidden', 'is-error', 'is-success');
    if (type === 'error') el.statusBanner.classList.add('is-error');
    if (type === 'success') el.statusBanner.classList.add('is-success');
  }

  function hideBanner() {
    el.statusBanner.classList.add('is-hidden');
  }

  function setProgress(visible, label = '', done = 0, total = 0) {
    if (!visible) {
      el.queueProgressBox.classList.add('is-hidden');
      return;
    }
    el.queueProgressBox.classList.remove('is-hidden');
    el.queueProgressLabel.textContent = label;
    el.queueProgressCount.textContent = `${done} / ${total}`;
    const pct = total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 0;
    el.queueProgressFill.style.width = `${pct}%`;
  }

  function detectRecorderProfiles(requireAudio) {
    if (typeof window.MediaRecorder === 'undefined') {
      return [];
    }
    const withAudioCandidates = [
      { mimeType: 'video/mp4;codecs=avc1.42E01E,mp4a.40.2', ext: 'mp4', label: 'MP4' },
      { mimeType: 'video/mp4;codecs=avc1.4D401E,mp4a.40.2', ext: 'mp4', label: 'MP4' },
      { mimeType: 'video/mp4;codecs=avc1,mp4a.40.2', ext: 'mp4', label: 'MP4' },
      { mimeType: 'video/mp4', ext: 'mp4', label: 'MP4' },
      { mimeType: 'video/webm;codecs=vp9,opus', ext: 'webm', label: 'WebM' },
      { mimeType: 'video/webm;codecs=vp8,opus', ext: 'webm', label: 'WebM' },
      { mimeType: 'video/webm', ext: 'webm', label: 'WebM' },
    ];
    const videoOnlyCandidates = [
      { mimeType: 'video/mp4;codecs=avc1.42E01E', ext: 'mp4', label: 'MP4' },
      { mimeType: 'video/mp4', ext: 'mp4', label: 'MP4' },
      { mimeType: 'video/webm;codecs=vp9', ext: 'webm', label: 'WebM' },
      { mimeType: 'video/webm;codecs=vp8', ext: 'webm', label: 'WebM' },
      { mimeType: 'video/webm', ext: 'webm', label: 'WebM' },
    ];
    const list = requireAudio
      ? [...withAudioCandidates, ...videoOnlyCandidates]
      : [...videoOnlyCandidates, ...withAudioCandidates];
    const supported = [];
    const seen = new Set();
    for (const item of list) {
      if (seen.has(item.mimeType)) continue;
      seen.add(item.mimeType);
      if (typeof MediaRecorder.isTypeSupported !== 'function' || MediaRecorder.isTypeSupported(item.mimeType)) {
        supported.push(item);
      }
    }
    supported.push({ mimeType: '', ext: 'webm', label: 'WebM' });
    return supported;
  }

  function initInAppBrowserBanner() {
    if (!IS_IN_APP_BROWSER || !el.inAppBrowserBanner || !el.inAppBrowserText) return;

    const appName = /FBAN|FBAV|FB_IAB|FBIOS|FB4A/i.test(UA)
      ? 'Facebook'
      : /Instagram/i.test(UA)
        ? 'Instagram'
        : /Line\//i.test(UA)
          ? 'LINE'
          : 'App';

    if (IS_ANDROID && /^https?:$/i.test(window.location.protocol)) {
      el.inAppBrowserText.textContent = `偵測到使用 ${appName} 內建瀏覽器，下載影片可能會失敗。建議點擊「以 Chrome 開啟」切至外部瀏覽器。`;
      if (el.openExternalBrowserBtn) {
        const scheme = window.location.protocol.replace(':', '');
        const hostPath = `${window.location.host}${window.location.pathname}${window.location.search}${window.location.hash}`;
        const fallback = encodeURIComponent(window.location.href);
        el.openExternalBrowserBtn.href = `intent://${hostPath}#Intent;scheme=${scheme};package=com.android.chrome;S.browser_fallback_url=${fallback};end`;
        el.openExternalBrowserBtn.classList.remove('is-hidden');
      }
    } else if (IS_IOS) {
      el.inAppBrowserText.textContent = `偵測到使用 ${appName} 內建瀏覽器，下載與存檔可能會受限。請點選角落「⋯」或分享圖示 → 選擇「在外部瀏覽器（Safari）開啟」，或先複製網址貼到 Safari。`;
      if (el.copyPageUrlBtn) {
        el.copyPageUrlBtn.classList.remove('btn-secondary');
        el.copyPageUrlBtn.classList.add('btn-primary');
      }
    } else {
      el.inAppBrowserText.textContent = `偵測到使用 ${appName} 內建瀏覽器，下載影片可能會受限。建議複製網址改以系統瀏覽器開啟。`;
    }

    el.inAppBrowserBanner.classList.remove('is-hidden');

    if (el.copyPageUrlBtn) {
      el.copyPageUrlBtn.addEventListener('click', async () => {
        const url = window.location.href;
        let copied = false;
        if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
          try {
            await navigator.clipboard.writeText(url);
            copied = true;
          } catch {
            copied = false;
          }
        }
        if (!copied) {
          const ta = document.createElement('textarea');
          ta.value = url;
          ta.setAttribute('readonly', '');
          ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0;';
          document.body.appendChild(ta);
          ta.select();
          try {
            copied = document.execCommand('copy');
          } catch {
            copied = false;
          }
          ta.remove();
        }
        if (copied) {
          el.copyPageUrlBtn.textContent = '已複製網址 ✓';
          setTimeout(() => {
            if (el.copyPageUrlBtn) el.copyPageUrlBtn.textContent = '複製網址';
          }, 2500);
        }
      });
    }

    if (el.dismissInAppBtn) {
      el.dismissInAppBtn.addEventListener('click', () => {
        el.inAppBrowserBanner.classList.add('is-hidden');
      });
    }
  }

  function initFormatBadge() {
    if (!el.formatBadge) return;
    const hasWebCodecs =
      typeof window.VideoEncoder === 'function' && typeof window.VideoFrame === 'function';
    if (hasWebCodecs) {
      el.formatBadge.classList.add('is-hidden');
      return;
    }
    const profiles = detectRecorderProfiles(true);
    if (profiles.length === 0) {
      el.formatBadge.textContent = '此瀏覽器不支援輸出';
      el.formatBadge.classList.remove('is-hidden');
      return;
    }
    el.formatBadge.classList.add('is-hidden');
  }

  function ensureAudioContext() {
    if (!state.audioCtx) {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (Ctx) {
        state.audioCtx = new Ctx();
      }
    }
    if (state.audioCtx && state.audioCtx.state === 'suspended') {
      state.audioCtx.resume().catch(() => {});
    }
    return state.audioCtx;
  }

  /* Pure math & highlight selection helpers */
  function percentile(sortedVals, p) {
    if (sortedVals.length === 0) return 0;
    if (sortedVals.length === 1) return sortedVals[0];
    const idx = (sortedVals.length - 1) * p;
    const lo = Math.floor(idx);
    const hi = Math.ceil(idx);
    if (lo === hi) return sortedVals[lo];
    const frac = idx - lo;
    return sortedVals[lo] * (1 - frac) + sortedVals[hi] * frac;
  }

  function normalizeSeries(values, fallbackWhenFlat = 0) {
    if (values.length === 0) return [];
    const sorted = [...values].sort((a, b) => a - b);
    let low = percentile(sorted, 0.05);
    let high = percentile(sorted, 0.95);
    if (high - low < 1e-6) {
      low = sorted[0];
      high = sorted[sorted.length - 1];
    }
    const span = high - low;
    if (span < 1e-6) {
      return values.map(() => fallbackWhenFlat);
    }
    return values.map((v) => Math.max(0, Math.min(1, (v - low) / span)));
  }

  function getWeights(strategy, hasAudio) {
    switch (strategy) {
      case 'motion':
        return hasAudio
          ? { motion: 0.75, visual: 0.15, audio: 0.1 }
          : { motion: 0.8, visual: 0.2, audio: 0 };
      case 'audio':
        if (hasAudio) return { audio: 0.7, motion: 0.2, visual: 0.1 };
        return { motion: 0.65, visual: 0.35, audio: 0 };
      case 'visual':
        return hasAudio
          ? { visual: 0.6, motion: 0.3, audio: 0.1 }
          : { visual: 0.65, motion: 0.35, audio: 0 };
      case 'balanced':
      default:
        return hasAudio
          ? { motion: 0.45, audio: 0.35, visual: 0.2 }
          : { motion: 0.65, visual: 0.35, audio: 0 };
    }
  }

  function deriveReason(breakdown, hasAudio, strategy) {
    const { motion, audio, visual } = breakdown;
    if (strategy === 'motion') return '依畫面動態強度自動鎖定動作最豐富區段';
    if (strategy === 'audio' && hasAudio) return '依音軌峰值自動鎖定聲音最活躍區段';
    if (strategy === 'visual') return '依對比、銳利度與色彩鎖定畫面質感最佳區段';

    if (hasAudio && motion >= 0.55 && audio >= 0.55) {
      return '畫面動態高峰與聲音活躍同步區段';
    }
    if (motion >= audio && motion >= visual) {
      return '畫面動作變化最豐富區段';
    }
    if (hasAudio && audio >= motion && audio >= visual) {
      return '音量與聲音能量峰值區段';
    }
    if (visual >= motion && visual >= audio) {
      return '畫面對比、清晰度與色彩最佳區段';
    }
    return '綜合動態與視聽表現最佳區段';
  }

  function selectHighlight(signals, targetSecondsInput, strategy = 'balanced', speedInput = 1) {
    const speed = Math.max(0.1, Math.min(2, Number(speedInput) || 1));
    const targetOutputSeconds = Math.max(0.25, Math.min(300, Number(targetSecondsInput) || 2));
    const targetSourceSeconds = Math.max(0.1, targetOutputSeconds * speed);
    const { samples, step, duration, hasAudio } = signals;
    const weights = getWeights(strategy, hasAudio);

    const scores = samples.map((s, idx) => {
      let val = s.motion * weights.motion + s.audio * weights.audio + s.visual * weights.visual;
      if (duration > targetSourceSeconds + 0.6) {
        if (idx === 0 || s.t >= duration - step * 1.4) {
          val *= 0.9;
        }
      }
      return Math.round(Math.max(0, Math.min(1, val)) * 1000) / 1000;
    });

    const clamped = targetSourceSeconds >= duration - 0.05;
    if (clamped) {
      const n = Math.max(1, samples.length);
      const avgScore = scores.reduce((a, b) => a + b, 0) / n;
      const breakdown = {
        motion: round2(samples.reduce((a, s) => a + s.motion, 0) / n),
        audio: round2(samples.reduce((a, s) => a + s.audio, 0) / n),
        visual: round2(samples.reduce((a, s) => a + s.visual, 0) / n),
      };
      const outDur = round2(duration / speed);
      return {
        start: 0,
        end: round2(duration),
        duration: round2(duration),
        outputDuration: outDur,
        targetSeconds: round2(targetOutputSeconds),
        speed,
        strategy,
        clamped: true,
        manual: false,
        score: Math.round(avgScore * 100),
        reason: '影片長度短於或等於目標秒數，已完整保留',
        curve: scores,
        breakdown,
      };
    }

    const winCount = Math.max(1, Math.min(samples.length, Math.round(targetSourceSeconds / step)));
    let bestIdx = 0;
    let bestWindowScore = -1;

    for (let i = 0; i <= samples.length - winCount; i++) {
      const candidateStart = samples[i].t;
      if (candidateStart + targetSourceSeconds > duration + step * 0.5 && i > 0) {
        break;
      }
      let sum = 0;
      let peak = 0;
      for (let j = 0; j < winCount; j++) {
        const sc = scores[i + j];
        sum += sc;
        if (sc > peak) peak = sc;
      }
      const mean = sum / winCount;
      const winScore = 0.8 * mean + 0.2 * peak;
      if (winScore > bestWindowScore) {
        bestWindowScore = winScore;
        bestIdx = i;
      }
    }

    let start = samples[bestIdx].t;
    const end = Math.min(duration, round2(start + targetSourceSeconds));
    start = Math.max(0, round2(end - targetSourceSeconds));
    const srcDur = round2(end - start);

    const endIdx = Math.min(samples.length, bestIdx + winCount);
    const winSlice = samples.slice(bestIdx, endIdx);
    const wn = Math.max(1, winSlice.length);
    const breakdown = {
      motion: round2(winSlice.reduce((a, s) => a + s.motion, 0) / wn),
      audio: round2(winSlice.reduce((a, s) => a + s.audio, 0) / wn),
      visual: round2(winSlice.reduce((a, s) => a + s.visual, 0) / wn),
    };

    return {
      start,
      end,
      duration: srcDur,
      outputDuration: round2(srcDur / speed),
      targetSeconds: round2(targetOutputSeconds),
      speed,
      strategy,
      clamped: false,
      manual: false,
      score: Math.round(Math.max(0, bestWindowScore) * 100),
      reason: deriveReason(breakdown, hasAudio, strategy),
      curve: scores,
      breakdown,
    };
  }

  function updateManualSelection(video, startInput, endInput) {
    const speed = video.speed || 1;
    const dur = video.meta.duration;
    const minSpan = Math.max(0.1, 0.25 * speed);
    let start = Math.max(0, Math.min(Math.max(0, dur - minSpan), Number(startInput) || 0));
    let end = Math.max(start + minSpan, Math.min(dur, Number(endInput) || start + minSpan));
    if (end > dur) {
      end = dur;
      start = Math.max(0, end - minSpan);
    }
    start = round2(start);
    end = round2(end);
    const srcDur = round2(end - start);
    const outDur = round2(srcDur / speed);

    const { samples, step } = video.signals;
    const iStart = Math.max(0, Math.floor(start / step));
    const iEnd = Math.min(samples.length, Math.max(iStart + 1, Math.ceil(end / step)));
    const slice = samples.slice(iStart, iEnd);
    const n = Math.max(1, slice.length);
    const curve = video.selection.curve || samples.map(() => 0.5);
    const scoreSlice = curve.slice(iStart, iEnd);
    const meanScore = scoreSlice.reduce((a, b) => a + b, 0) / Math.max(1, scoreSlice.length);

    video.selection = {
      ...video.selection,
      start,
      end,
      duration: srcDur,
      outputDuration: outDur,
      targetSeconds: outDur,
      speed,
      manual: true,
      clamped: srcDur >= dur - 0.05,
      score: Math.round(meanScore * 100),
      reason: '已手動微調精華區間',
      breakdown: {
        motion: round2(slice.reduce((a, s) => a + s.motion, 0) / n),
        audio: round2(slice.reduce((a, s) => a + s.audio, 0) / n),
        visual: round2(slice.reduce((a, s) => a + s.visual, 0) / n),
      },
    };
  }

  /* Pure-JS Store-Method PKZIP Writer */
  const CRC_TABLE = (() => {
    const table = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
      let c = i;
      for (let k = 0; k < 8; k++) {
        c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      }
      table[i] = c >>> 0;
    }
    return table;
  })();

  function crc32Bytes(u8) {
    let crc = 0xffffffff;
    for (let i = 0; i < u8.length; i++) {
      crc = CRC_TABLE[(crc ^ u8[i]) & 0xff] ^ (crc >>> 8);
    }
    return (crc ^ 0xffffffff) >>> 0;
  }

  function getDosTimeDate(date = new Date()) {
    const year = Math.max(1980, date.getFullYear());
    const dosTime =
      ((date.getHours() & 0x1f) << 11) |
      ((date.getMinutes() & 0x3f) << 5) |
      ((date.getSeconds() >> 1) & 0x1f);
    const dosDate =
      (((year - 1980) & 0x7f) << 9) |
      (((date.getMonth() + 1) & 0x0f) << 5) |
      (date.getDate() & 0x1f);
    return { dosTime, dosDate };
  }

  function buildZipBytes(entries) {
    const encoder = new TextEncoder();
    const { dosTime, dosDate } = getDosTimeDate(new Date());
    const localParts = [];
    const centralParts = [];
    let offset = 0;

    for (const entry of entries) {
      const data = entry.data instanceof Uint8Array ? entry.data : new Uint8Array(entry.data);
      const nameBytes = encoder.encode(entry.name);
      const crc = crc32Bytes(data);
      const size = data.length;

      const lfh = new Uint8Array(30);
      const lView = new DataView(lfh.buffer);
      lView.setUint32(0, 0x04034b50, true);
      lView.setUint16(4, 20, true);
      lView.setUint16(6, 0x0800, true);
      lView.setUint16(8, 0, true);
      lView.setUint16(10, dosTime, true);
      lView.setUint16(12, dosDate, true);
      lView.setUint32(14, crc, true);
      lView.setUint32(18, size, true);
      lView.setUint32(22, size, true);
      lView.setUint16(26, nameBytes.length, true);
      lView.setUint16(28, 0, true);
      localParts.push(lfh, nameBytes, data);

      const cdh = new Uint8Array(46);
      const cView = new DataView(cdh.buffer);
      cView.setUint32(0, 0x02014b50, true);
      cView.setUint16(4, 20, true);
      cView.setUint16(6, 20, true);
      cView.setUint16(8, 0x0800, true);
      cView.setUint16(10, 0, true);
      cView.setUint16(12, dosTime, true);
      cView.setUint16(14, dosDate, true);
      cView.setUint32(16, crc, true);
      cView.setUint32(20, size, true);
      cView.setUint32(24, size, true);
      cView.setUint16(28, nameBytes.length, true);
      cView.setUint16(30, 0, true);
      cView.setUint16(32, 0, true);
      cView.setUint16(34, 0, true);
      cView.setUint16(36, 0, true);
      cView.setUint32(38, 0, true);
      cView.setUint32(42, offset, true);
      centralParts.push(cdh, nameBytes);

      offset += 30 + nameBytes.length + size;
    }

    let centralSize = 0;
    for (const p of centralParts) centralSize += p.length;

    const eocd = new Uint8Array(22);
    const eView = new DataView(eocd.buffer);
    eView.setUint32(0, 0x06054b50, true);
    eView.setUint16(4, 0, true);
    eView.setUint16(6, 0, true);
    eView.setUint16(8, entries.length, true);
    eView.setUint16(10, entries.length, true);
    eView.setUint32(12, centralSize, true);
    eView.setUint32(16, offset, true);
    eView.setUint16(20, 0, true);

    const totalLen = offset + centralSize + 22;
    const out = new Uint8Array(totalLen);
    let cursor = 0;
    for (const part of localParts) {
      out.set(part, cursor);
      cursor += part.length;
    }
    for (const part of centralParts) {
      out.set(part, cursor);
      cursor += part.length;
    }
    out.set(eocd, cursor);
    return out;
  }

  /* Pure-JS Original Video FPS Analyzer (MP4/MOV container moov/stts + rVFC fallback) */
  const STANDARD_FPS_LIST = [
    { fps: 24000 / 1001, label: 23.98, ticks360k: 15015 },
    { fps: 24, label: 24, ticks360k: 15000 },
    { fps: 25, label: 25, ticks360k: 14400 },
    { fps: 30000 / 1001, label: 29.97, ticks360k: 12012 },
    { fps: 30, label: 30, ticks360k: 12000 },
    { fps: 48, label: 48, ticks360k: 7500 },
    { fps: 50, label: 50, ticks360k: 7200 },
    { fps: 60000 / 1001, label: 59.94, ticks360k: 6006 },
    { fps: 60, label: 60, ticks360k: 6000 },
    { fps: 120000 / 1001, label: 119.88, ticks360k: 3003 },
    { fps: 120, label: 120, ticks360k: 3000 },
    { fps: 240000 / 1001, label: 239.76, ticks360k: 1502 },
    { fps: 240, label: 240, ticks360k: 1500 },
  ];

  function normalizeFpsInfo(rawFps) {
    const clamped = Number.isFinite(rawFps) && rawFps >= 5 && rawFps <= 480 ? rawFps : 30;
    let bestStd = null;
    let bestErr = Infinity;
    for (const std of STANDARD_FPS_LIST) {
      const relErr = Math.abs(clamped - std.fps) / std.fps;
      if (relErr < bestErr) {
        bestErr = relErr;
        bestStd = std;
      }
    }
    if (bestStd && bestErr <= 0.00045) {
      return { fps: bestStd.fps, displayFps: bestStd.label, ticks360k: bestStd.ticks360k };
    }
    const rounded = round2(clamped);
    return {
      fps: clamped,
      displayFps: rounded,
      ticks360k: Math.max(1, Math.round(360000 / clamped)),
    };
  }

  function computeEffectiveOutputFps(sourceFps, speed = 1) {
    const safeSrc = Number(sourceFps) || 30;
    const safeSpeed = Math.max(0.1, Math.min(2, Number(speed) || 1));
    const rawTarget = safeSrc * safeSpeed;
    // Cap output FPS at 60 for universal H.264 hardware/QuickTime playback compatibility
    const capped = rawTarget > 60.5 ? (rawTarget > 59.9 && Math.abs(safeSrc - 240000 / 1001) < 1 ? 60000 / 1001 : 60) : rawTarget;
    return normalizeFpsInfo(capped);
  }

  function formatFps(displayFps) {
    const n = Number(displayFps);
    if (!Number.isFinite(n) || n <= 0) return '30';
    return Math.abs(n - Math.round(n)) < 0.01 ? String(Math.round(n)) : n.toFixed(2);
  }

  function readAscii(u8, offset, len) {
    let s = '';
    for (let i = 0; i < len; i++) s += String.fromCharCode(u8[offset + i]);
    return s;
  }

  function iterIsoBoxes(u8, dv, start, end, cb) {
    let pos = start;
    while (pos + 8 <= end) {
      let size = dv.getUint32(pos, false);
      const type = readAscii(u8, pos + 4, 4);
      let headerLen = 8;
      if (size === 1 && pos + 16 <= end) {
        const hi = dv.getUint32(pos + 8, false);
        const lo = dv.getUint32(pos + 12, false);
        size = hi * 4294967296 + lo;
        headerLen = 16;
      } else if (size === 0) {
        size = end - pos;
      }
      if (size < headerLen || pos + size > end) break;
      cb(type, pos + headerLen, pos + size);
      pos += size;
    }
  }

  function parseMoovVideoFps(moovU8) {
    const dv = new DataView(moovU8.buffer, moovU8.byteOffset, moovU8.byteLength);
    let foundFps = null;

    iterIsoBoxes(moovU8, dv, 0, moovU8.length, (type, tStart, tEnd) => {
      if (foundFps !== null || type !== 'trak') return;
      let isVideo = false;
      let timescale = 0;
      const sttsEntries = [];

      iterIsoBoxes(moovU8, dv, tStart, tEnd, (cType, cStart, cEnd) => {
        if (cType !== 'mdia') return;
        iterIsoBoxes(moovU8, dv, cStart, cEnd, (mType, mStart, mEnd) => {
          if (mType === 'mdhd' && mStart + 20 <= mEnd) {
            const version = moovU8[mStart];
            if (version === 1 && mStart + 32 <= mEnd) {
              timescale = dv.getUint32(mStart + 20, false);
            } else if (version === 0 && mStart + 20 <= mEnd) {
              timescale = dv.getUint32(mStart + 12, false);
            }
          } else if (mType === 'hdlr' && mStart + 12 <= mEnd) {
            if (readAscii(moovU8, mStart + 8, 4) === 'vide') isVideo = true;
          } else if (mType === 'minf') {
            iterIsoBoxes(moovU8, dv, mStart, mEnd, (nType, nStart, nEnd) => {
              if (nType !== 'stbl') return;
              iterIsoBoxes(moovU8, dv, nStart, nEnd, (sType, sStart, sEnd) => {
                if (sType !== 'stts' || sStart + 8 > sEnd) return;
                const entryCount = dv.getUint32(sStart + 4, false);
                const maxEntries = Math.min(entryCount, Math.floor((sEnd - sStart - 8) / 8));
                for (let i = 0; i < maxEntries; i++) {
                  const count = dv.getUint32(sStart + 8 + i * 8, false);
                  const delta = dv.getUint32(sStart + 12 + i * 8, false);
                  if (count > 0 && delta > 0) {
                    sttsEntries.push({ count, delta });
                  }
                }
              });
            });
          }
        });
      });

      if (!isVideo || timescale <= 0 || sttsEntries.length === 0) return;

      let totalSamples = 0;
      let totalTicks = 0;
      for (const entry of sttsEntries) {
        totalSamples += entry.count;
        totalTicks += entry.count * entry.delta;
      }
      if (totalSamples <= 0 || totalTicks <= 0) return;

      const avgFps = (totalSamples * timescale) / totalTicks;
      foundFps = {
        ...normalizeFpsInfo(avgFps),
        source: 'container',
        totalFrames: totalSamples,
      };
    });

    return foundFps;
  }

  /* Offline World + Taiwan + Japan + Asia City Gazetteer (Zero External API) */
  const CITY_GAZETTEER = [
    // Taiwan
    [25.033, 121.565, '台北', '台灣'], [25.012, 121.465, '新北', '台灣'], [25.128, 121.739, '基隆', '台灣'],
    [25.109, 121.845, '九份', '台灣'], [25.172, 121.441, '淡水', '台灣'], [25.078, 121.233, '桃園機場', '台灣'],
    [24.993, 121.301, '桃園', '台灣'], [24.804, 120.968, '新竹', '台灣'], [24.56, 120.821, '苗栗', '台灣'],
    [24.147, 120.674, '台中', '台灣'], [24.075, 120.543, '彰化', '台灣'], [23.91, 120.687, '南投', '台灣'],
    [23.857, 120.916, '日月潭', '台灣'], [23.709, 120.543, '雲林', '台灣'], [23.48, 120.449, '嘉義', '台灣'],
    [23.511, 120.803, '阿里山', '台灣'], [22.999, 120.227, '台南', '台灣'], [22.627, 120.301, '高雄', '台灣'],
    [22.671, 120.488, '屏東', '台灣'], [21.946, 120.798, '墾丁', '台灣'], [24.757, 121.753, '宜蘭', '台灣'],
    [23.987, 121.601, '花蓮', '台灣'], [24.159, 121.622, '太魯閣', '台灣'], [22.758, 121.144, '台東', '台灣'],
    [23.571, 119.579, '澎湖', '台灣'], [24.436, 118.318, '金門', '台灣'], [26.157, 119.951, '馬祖', '台灣'],
    // Japan
    [35.681, 139.767, '東京', '日本'], [35.444, 139.638, '橫濱', '日本'], [35.319, 139.547, '鎌倉', '日本'],
    [35.233, 139.107, '箱根', '日本'], [35.502, 138.765, '河口湖', '日本'], [35.772, 140.393, '成田', '日本'],
    [35.607, 140.106, '千葉', '日本'], [35.862, 139.645, '埼玉', '日本'], [36.758, 139.599, '日光', '日本'],
    [36.348, 138.597, '輕井澤', '日本'], [34.694, 135.502, '大阪', '日本'], [35.012, 135.768, '京都', '日本'],
    [34.884, 135.8, '宇治', '日本'], [34.685, 135.805, '奈良', '日本'], [34.69, 135.196, '神戶', '日本'],
    [34.815, 134.685, '姬路', '日本'], [34.226, 135.167, '和歌山', '日本'], [43.062, 141.354, '札幌', '日本'],
    [43.191, 140.995, '小樽', '日本'], [41.769, 140.729, '函館', '日本'], [43.771, 142.365, '旭川', '日本'],
    [43.342, 142.383, '富良野', '日本'], [43.589, 142.467, '美瑛', '日本'], [42.564, 140.824, '洞爺湖', '日本'],
    [42.412, 141.106, '登別', '日本'], [38.268, 140.869, '仙台', '日本'], [40.824, 140.74, '青森', '日本'],
    [39.702, 141.154, '盛岡', '日本'], [39.72, 140.102, '秋田', '日本'], [38.255, 140.339, '山形', '日本'],
    [37.761, 140.475, '福島', '日本'], [35.181, 136.906, '名古屋', '日本'], [36.146, 137.252, '高山', '日本'],
    [36.257, 136.906, '白川鄉', '日本'], [36.561, 136.656, '金澤', '日本'], [36.696, 137.214, '富山', '日本'],
    [37.916, 139.036, '新潟', '日本'], [36.649, 138.195, '長野', '日本'], [36.238, 137.972, '松本', '日本'],
    [34.976, 138.383, '靜岡', '日本'], [35.096, 139.072, '熱海', '日本'], [34.385, 132.455, '廣島', '日本'],
    [34.296, 132.32, '宮島', '日本'], [34.655, 133.919, '岡山', '日本'], [34.585, 133.772, '倉敷', '日本'],
    [35.501, 134.235, '鳥取', '日本'], [35.468, 133.048, '松江', '日本'], [34.343, 134.047, '高松', '日本'],
    [33.839, 132.766, '松山', '日本'], [33.56, 133.531, '高知', '日本'], [34.07, 134.555, '德島', '日本'],
    [33.59, 130.402, '福岡', '日本'], [32.75, 129.878, '長崎', '日本'], [32.803, 130.708, '熊本', '日本'],
    [33.238, 131.613, '大分', '日本'], [33.266, 131.356, '由布院', '日本'], [33.285, 131.491, '別府', '日本'],
    [31.597, 130.557, '鹿兒島', '日本'], [31.908, 131.42, '宮崎', '日本'], [26.212, 127.679, '那霸', '日本'],
    [24.341, 124.156, '石垣島', '日本'], [24.805, 125.281, '宮古島', '日本'],
    // Korea
    [37.566, 126.978, '首爾', '韓國'], [37.456, 126.705, '仁川', '韓國'], [35.18, 129.076, '釜山', '韓國'],
    [33.499, 126.531, '濟州', '韓國'], [35.871, 128.601, '大邱', '韓國'], [36.35, 127.385, '大田', '韓國'],
    [35.16, 126.851, '光州', '韓國'], [35.856, 129.225, '慶州', '韓國'], [37.752, 128.876, '江陵', '韓國'],
    [35.824, 127.148, '全州', '韓國'], [37.264, 127.029, '水原', '韓國'],
    // HK / Macau / China / SE Asia
    [22.319, 114.169, '香港', '香港'], [22.199, 113.544, '澳門', '澳門'], [31.23, 121.474, '上海', '中國'],
    [39.904, 116.407, '北京', '中國'], [22.543, 114.058, '深圳', '中國'], [23.129, 113.264, '廣州', '中國'],
    [30.274, 120.155, '杭州', '中國'], [31.299, 120.585, '蘇州', '中國'], [30.573, 104.067, '成都', '中國'],
    [29.563, 106.552, '重慶', '中國'], [24.479, 118.089, '廈門', '中國'], [34.342, 108.94, '西安', '中國'],
    [32.06, 118.797, '南京', '中國'], [36.067, 120.383, '青島', '中國'],
    [13.756, 100.502, '曼谷', '泰國'], [18.788, 98.985, '清邁', '泰國'], [7.88, 98.392, '普吉島', '泰國'],
    [12.924, 100.882, '芭達雅', '泰國'], [1.352, 103.82, '新加坡', '新加坡'], [3.139, 101.687, '吉隆坡', '馬來西亞'],
    [5.414, 100.329, '檳城', '馬來西亞'], [2.189, 102.25, '馬六甲', '馬來西亞'], [5.98, 116.074, '亞庇', '馬來西亞'],
    [10.823, 106.63, '胡志明市', '越南'], [21.028, 105.854, '河內', '越南'], [16.054, 108.202, '峴港', '越南'],
    [10.289, 103.984, '富國島', '越南'], [14.599, 120.984, '馬尼拉', '菲律賓'], [10.316, 123.885, '宿霧', '菲律賓'],
    [11.967, 121.925, '長灘島', '菲律賓'], [-8.409, 115.189, '峇里島', '印尼'], [-6.209, 106.846, '雅加達', '印尼'],
    [11.556, 104.928, '金邊', '柬埔寨'], [13.363, 103.856, '暹粒', '柬埔寨'],
    // Europe
    [51.507, -0.128, '倫敦', '英國'], [55.953, -3.188, '愛丁堡', '英國'], [48.857, 2.352, '巴黎', '法國'],
    [43.71, 7.262, '尼斯', '法國'], [45.764, 4.836, '里昂', '法國'], [43.297, 5.37, '馬賽', '法國'],
    [41.903, 12.496, '羅馬', '義大利'], [45.464, 9.19, '米蘭', '義大利'], [45.441, 12.316, '威尼斯', '義大利'],
    [43.77, 11.256, '佛羅倫斯', '義大利'], [40.852, 14.268, '拿坡里', '義大利'], [41.387, 2.169, '巴塞隆納', '西班牙'],
    [40.417, -3.704, '馬德里', '西班牙'], [37.389, -5.984, '塞維亞', '西班牙'], [38.722, -9.139, '里斯本', '葡萄牙'],
    [41.158, -8.629, '波多', '葡萄牙'], [52.368, 4.904, '阿姆斯特丹', '荷蘭'], [50.85, 4.352, '布魯塞爾', '比利時'],
    [52.52, 13.405, '柏林', '德國'], [48.135, 11.582, '慕尼黑', '德國'], [50.111, 8.682, '法蘭克福', '德國'],
    [53.551, 9.994, '漢堡', '德國'], [47.377, 8.542, '蘇黎世', '瑞士'], [46.204, 6.143, '日內瓦', '瑞士'],
    [47.05, 8.309, '琉森', '瑞士'], [46.686, 7.863, '因特拉肯', '瑞士'], [48.208, 16.374, '維也納', '奧地利'],
    [47.81, 13.055, '薩爾茨堡', '奧地利'], [50.076, 14.438, '布拉格', '捷克'], [47.498, 19.04, '布達佩斯', '匈牙利'],
    [52.23, 21.012, '華沙', '波蘭'], [37.984, 23.728, '雅典', '希臘'], [36.393, 25.462, '聖托里尼', '希臘'],
    [41.008, 28.978, '伊斯坦堡', '土耳其'], [64.147, -21.943, '雷克雅維克', '冰島'], [59.914, 10.752, '奧斯陸', '挪威'],
    [59.329, 18.069, '斯德哥爾摩', '瑞典'], [55.676, 12.568, '哥本哈根', '丹麥'], [60.17, 24.938, '赫爾辛基', '芬蘭'],
    // Americas, Oceania & Middle East
    [40.713, -74.006, '紐約', '美國'], [34.052, -118.244, '洛杉磯', '美國'], [37.775, -122.419, '舊金山', '美國'],
    [47.606, -122.332, '西雅圖', '美國'], [36.17, -115.14, '拉斯維加斯', '美國'], [41.878, -87.63, '芝加哥', '美國'],
    [42.36, -71.059, '波士頓', '美國'], [25.762, -80.192, '邁阿密', '美國'], [38.907, -77.037, '華盛頓', '美國'],
    [21.307, -157.858, '檀香山', '美國'], [49.283, -123.121, '溫哥華', '加拿大'], [43.653, -79.383, '多倫多', '加拿大'],
    [45.502, -73.567, '蒙特婁', '加拿大'], [51.178, -115.571, '班夫', '加拿大'],
    [-33.869, 151.209, '雪梨', '澳洲'], [-37.814, 144.963, '墨爾本', '澳洲'], [-27.47, 153.025, '布里斯本', '澳洲'],
    [-28.017, 153.4, '黃金海岸', '澳洲'], [-31.951, 115.86, '伯斯', '澳洲'], [-36.849, 174.763, '奧克蘭', '紐西蘭'],
    [-45.031, 168.663, '皇后鎮', '紐西蘭'], [-43.532, 172.636, '基督城', '紐西蘭'],
    [25.205, 55.271, '杜拜', '阿聯'], [24.454, 54.377, '阿布達比', '阿聯'],
  ];

  function haversineKm(lat1, lon1, lat2, lon2) {
    const R = 6371;
    const dLat = ((lat2 - lat1) * Math.PI) / 180;
    const dLon = ((lon2 - lon1) * Math.PI) / 180;
    const a =
      Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos((lat1 * Math.PI) / 180) *
        Math.cos((lat2 * Math.PI) / 180) *
        Math.sin(dLon / 2) *
        Math.sin(dLon / 2);
    return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }

  function parseIso6709(raw) {
    if (!raw) return null;
    const m = String(raw).trim().match(/([+-]\d+(?:\.\d+)?)([+-]\d+(?:\.\d+)?)/);
    if (!m) return null;
    const lat = parseFloat(m[1]);
    const lon = parseFloat(m[2]);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
    if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
    return { lat, lon };
  }

  function resolveCityFromCoords(lat, lon) {
    let best = null;
    let bestDist = Infinity;
    for (const entry of CITY_GAZETTEER) {
      const d = haversineKm(lat, lon, entry[0], entry[1]);
      if (d < bestDist) {
        bestDist = d;
        best = entry;
      }
    }
    if (best && bestDist <= 90) {
      return {
        city: best[2],
        country: best[3],
        distanceKm: Math.round(bestDist * 10) / 10,
        hasGps: true,
      };
    }
    const ns = lat >= 0 ? 'N' : 'S';
    const ew = lon >= 0 ? 'E' : 'W';
    return {
      city: `${Math.abs(lat).toFixed(2)}°${ns}, ${Math.abs(lon).toFixed(2)}°${ew}`,
      country: '',
      distanceKm: Math.round(bestDist),
      hasGps: true,
    };
  }

  function decodeUtf8(u8, start, end) {
    return new TextDecoder('utf-8').decode(u8.subarray(start, end)).replace(/\0+$/g, '').trim();
  }

  function formatDatePartsFromDateObj(d) {
    const pad = (n) => String(n).padStart(2, '0');
    return {
      date: `${d.getFullYear()}/${pad(d.getMonth() + 1)}/${pad(d.getDate())}`,
      time: `${pad(d.getHours())}:${pad(d.getMinutes())}`,
      timeSec: `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`,
    };
  }

  function parseLocalDateTimeString(rawStr) {
    if (!rawStr) return null;
    const m = String(rawStr)
      .trim()
      .match(/^(\d{4})[-/](\d{2})[-/](\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?/);
    if (!m) return null;
    const sec = m[6] || '00';
    return {
      date: `${m[1]}/${m[2]}/${m[3]}`,
      time: `${m[4]}:${m[5]}`,
      timeSec: `${m[4]}:${m[5]}:${sec}`,
      raw: String(rawStr).trim(),
    };
  }

  function parseMoovQuickTimeMeta(moovU8, fallbackLastModified) {
    const dv = new DataView(moovU8.buffer, moovU8.byteOffset, moovU8.byteLength);
    const tags = Object.create(null);
    let mvhdCreationMs = 0;

    function parseMetaContainer(mStart, mEnd) {
      if (mEnd - mStart < 8) return;
      const probeType = readAscii(moovU8, mStart + 4, 4);
      const knownKids = new Set(['hdlr', 'keys', 'ilst', 'free', 'mdir', 'mdta']);
      let childStart = mStart;
      if (!knownKids.has(probeType) && mStart + 12 <= mEnd) {
        const shiftedType = readAscii(moovU8, mStart + 8, 4);
        if (knownKids.has(shiftedType)) {
          childStart = mStart + 4;
        }
      }

      const keyMap = new Map();
      let ilstRange = null;

      iterIsoBoxes(moovU8, dv, childStart, mEnd, (cType, cStart, cEnd) => {
        if (cType === 'keys' && cStart + 8 <= cEnd) {
          const entryCount = dv.getUint32(cStart + 4, false);
          let pos = cStart + 8;
          for (let idx = 1; idx <= entryCount && pos + 8 <= cEnd; idx++) {
            const keySize = dv.getUint32(pos, false);
            if (keySize < 8 || pos + keySize > cEnd) break;
            const keyName = decodeUtf8(moovU8, pos + 8, pos + keySize);
            if (keyName) keyMap.set(idx, keyName);
            pos += keySize;
          }
        } else if (cType === 'ilst') {
          ilstRange = { start: cStart, end: cEnd };
        }
      });

      if (ilstRange) {
        let pos = ilstRange.start;
        while (pos + 8 <= ilstRange.end) {
          const itemSize = dv.getUint32(pos, false);
          if (itemSize < 8 || pos + itemSize > ilstRange.end) break;
          const keyIdx = dv.getUint32(pos + 4, false);
          const keyName = keyMap.get(keyIdx) || readAscii(moovU8, pos + 4, 4);

          iterIsoBoxes(moovU8, dv, pos + 8, pos + itemSize, (dType, dStart, dEnd) => {
            if (dType !== 'data' || dStart + 8 > dEnd) return;
            const dataType = dv.getUint32(dStart, false);
            if (dataType === 1 || dataType === 0) {
              const val = decodeUtf8(moovU8, dStart + 8, dEnd);
              if (val && keyName && !tags[keyName]) {
                tags[keyName] = val;
              }
            }
          });
          pos += itemSize;
        }
      }
    }

    iterIsoBoxes(moovU8, dv, 0, moovU8.length, (type, start, end) => {
      if (type === 'mvhd' && start + 12 <= end) {
        const ver = moovU8[start];
        let macSec = 0;
        if (ver === 1 && start + 12 <= end) {
          macSec = dv.getUint32(start + 4, false) * 4294967296 + dv.getUint32(start + 8, false);
        } else if (ver === 0) {
          macSec = dv.getUint32(start + 4, false);
        }
        const unixMs = (macSec - 2082844800) * 1000;
        if (unixMs > 631152000000 && unixMs < 4102444800000) {
          mvhdCreationMs = unixMs;
        }
      } else if (type === 'meta') {
        parseMetaContainer(start, end);
      } else if (type === 'udta') {
        iterIsoBoxes(moovU8, dv, start, end, (uType, uStart, uEnd) => {
          if (uType === 'meta') {
            parseMetaContainer(uStart, uEnd);
          } else if (uType === '\xa9xyz' || uType === '\xa9day') {
            if (uStart + 4 <= uEnd) {
              const strLen = dv.getUint16(uStart, false);
              const valEnd = Math.min(uEnd, uStart + 4 + strLen);
              const val = decodeUtf8(moovU8, uStart + 4, valEnd);
              if (val && !tags[uType]) tags[uType] = val;
            }
          }
        });
      }
    });

    const rawGps = tags['com.apple.quicktime.location.ISO6709'] || tags['\xa9xyz'] || '';
    const coords = parseIso6709(rawGps);
    const loc = coords
      ? resolveCityFromCoords(coords.lat, coords.lon)
      : { city: '', country: '', hasGps: false };

    const rawDate = tags['com.apple.quicktime.creationdate'] || tags['\xa9day'] || '';
    let dt = parseLocalDateTimeString(rawDate);
    let dateSource = 'quicktime';
    if (!dt && mvhdCreationMs > 0) {
      dt = formatDatePartsFromDateObj(new Date(mvhdCreationMs));
      dateSource = 'mvhd';
    }
    if (!dt && fallbackLastModified) {
      dt = formatDatePartsFromDateObj(new Date(fallbackLastModified));
      dateSource = 'file';
    }
    if (!dt) {
      dt = { date: '', time: '', timeSec: '' };
      dateSource = 'none';
    }

    return {
      city: loc.city,
      country: loc.country,
      hasGps: loc.hasGps,
      lat: coords ? coords.lat : null,
      lon: coords ? coords.lon : null,
      date: dt.date,
      time: dt.time,
      timeSec: dt.timeSec,
      dateSource,
      device: tags['com.apple.quicktime.model'] || '',
      customText: '',
    };
  }

  async function readMoovBufferFromFile(file) {
    const fileSize = file.size;
    let offset = 0;
    let steps = 0;
    while (offset + 8 <= fileSize && steps < 64) {
      steps++;
      const hdrBuf = await file.slice(offset, Math.min(fileSize, offset + 16)).arrayBuffer();
      const hdr = new Uint8Array(hdrBuf);
      if (hdr.length < 8) break;
      const dv = new DataView(hdr.buffer);
      let boxSize = dv.getUint32(0, false);
      const boxType = readAscii(hdr, 4, 4);
      let headerLen = 8;

      if (boxSize === 1 && hdr.length >= 16) {
        const hi = dv.getUint32(8, false);
        const lo = dv.getUint32(12, false);
        boxSize = hi * 4294967296 + lo;
        headerLen = 16;
      } else if (boxSize === 0) {
        boxSize = fileSize - offset;
      }
      if (boxSize < headerLen || offset + boxSize > fileSize) break;

      if (boxType === 'moov') {
        const payloadSize = boxSize - headerLen;
        if (payloadSize > 32 * 1024 * 1024) return null;
        const moovBuf = await file
          .slice(offset + headerLen, offset + boxSize)
          .arrayBuffer();
        return new Uint8Array(moovBuf);
      }
      offset += boxSize;
    }
    return null;
  }

  async function detectMp4MovInfoFromFile(file) {
    const moovU8 = await readMoovBufferFromFile(file);
    if (!moovU8) {
      const dt = file.lastModified
        ? formatDatePartsFromDateObj(new Date(file.lastModified))
        : { date: '', time: '', timeSec: '' };
      return {
        fpsInfo: null,
        clipMeta: {
          city: '',
          country: '',
          hasGps: false,
          lat: null,
          lon: null,
          date: dt.date,
          time: dt.time,
          timeSec: dt.timeSec,
          dateSource: file.lastModified ? 'file' : 'none',
          device: '',
          customText: '',
        },
      };
    }
    return {
      fpsInfo: parseMoovVideoFps(moovU8),
      clipMeta: parseMoovQuickTimeMeta(moovU8, file.lastModified),
    };
  }

  async function measureFpsViaPlayback(probeEl, duration) {
    if (typeof probeEl.requestVideoFrameCallback !== 'function') {
      return { ...normalizeFpsInfo(30), source: 'default' };
    }
    const wasAttached = Boolean(probeEl.parentNode);
    if (!wasAttached) {
      probeEl.style.cssText =
        'position:fixed;left:-9999px;top:-9999px;width:2px;height:2px;opacity:0.01;pointer-events:none;';
      document.body.appendChild(probeEl);
    }

    try {
      await seekVideo(probeEl, Math.min(0.1, Math.max(0, duration - 0.5)));
      probeEl.playbackRate = 0.5;

      const mediaTimes = [];
      await new Promise((resolve) => {
        let done = false;
        let rvfcId = null;
        const finish = () => {
          if (done) return;
          done = true;
          if (rvfcId !== null && typeof probeEl.cancelVideoFrameCallback === 'function') {
            probeEl.cancelVideoFrameCallback(rvfcId);
          }
          clearTimeout(timer);
          probeEl.pause();
          resolve();
        };
        const timer = setTimeout(finish, 950);
        const onFrame = (_now, meta) => {
          if (done) return;
          const mt = meta && typeof meta.mediaTime === 'number' ? meta.mediaTime : probeEl.currentTime;
          if (mediaTimes.length === 0 || mt > mediaTimes[mediaTimes.length - 1] + 0.001) {
            mediaTimes.push(mt);
          }
          if (mediaTimes.length >= 14 || probeEl.ended) {
            finish();
            return;
          }
          rvfcId = probeEl.requestVideoFrameCallback(onFrame);
        };
        probeEl
          .play()
          .then(() => {
            rvfcId = probeEl.requestVideoFrameCallback(onFrame);
          })
          .catch(finish);
      });

      probeEl.playbackRate = 1.0;
      const deltas = [];
      for (let i = 1; i < mediaTimes.length; i++) {
        const d = mediaTimes[i] - mediaTimes[i - 1];
        if (d > 0.003 && d < 0.25) deltas.push(d);
      }
      if (deltas.length >= 3) {
        deltas.sort((a, b) => a - b);
        const med = deltas[Math.floor(deltas.length / 2)];
        return { ...normalizeFpsInfo(1 / med), source: 'measured' };
      }
      return { ...normalizeFpsInfo(30), source: 'default' };
    } finally {
      probeEl.playbackRate = 1.0;
      if (!wasAttached) probeEl.remove();
    }
  }

  async function detectOriginalFpsAndMeta(file, probeEl, duration) {
    let containerInfo = null;
    try {
      containerInfo = await detectMp4MovInfoFromFile(file);
    } catch {
      containerInfo = null;
    }

    let fpsInfo = containerInfo?.fpsInfo || null;
    if (!fpsInfo) {
      try {
        fpsInfo = await measureFpsViaPlayback(probeEl, duration);
      } catch {
        fpsInfo = { ...normalizeFpsInfo(30), source: 'default' };
      }
    }

    const clipMeta = containerInfo?.clipMeta || {
      city: '',
      country: '',
      hasGps: false,
      lat: null,
      lon: null,
      ...(file.lastModified
        ? formatDatePartsFromDateObj(new Date(file.lastModified))
        : { date: '', time: '', timeSec: '' }),
      dateSource: file.lastModified ? 'file' : 'none',
      device: '',
      customText: '',
    };

    return { fpsInfo, clipMeta };
  }

  /* Video Probing & Signal Analysis (Browser Native) */
  function inferVideoMime(file) {
    if (file?.type && file.type.startsWith('video/')) return file.type;
    const name = String(file?.name || '').toLowerCase();
    if (name.endsWith('.mov')) return IS_IOS ? 'video/quicktime' : 'video/mp4';
    if (name.endsWith('.webm')) return 'video/webm';
    return 'video/mp4';
  }

  let iosUnlockedVideoEl = null;

  function unlockIosVideoPool() {
    if (!IS_IOS || typeof document === 'undefined' || !document.body) return;
    if (!iosUnlockedVideoEl) {
      iosUnlockedVideoEl = createHiddenVideoEl(true);
    }
    try {
      const p = iosUnlockedVideoEl.play();
      if (p && typeof p.catch === 'function') p.catch(() => {});
    } catch {
      /* ignore */
    }
  }

  function parseMp4VideoTrackForWebCodecs(u8) {
    const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    let moovStart = -1;
    let moovEnd = -1;
    let pos = 0;
    while (pos + 8 <= u8.length) {
      let size = dv.getUint32(pos, false);
      const type = readAscii(u8, pos + 4, 4);
      let hdr = 8;
      if (size === 1 && pos + 16 <= u8.length) {
        size = dv.getUint32(pos + 8, false) * 4294967296 + dv.getUint32(pos + 12, false);
        hdr = 16;
      } else if (size === 0) {
        size = u8.length - pos;
      }
      if (size < hdr || pos + size > u8.length) break;
      if (type === 'moov') {
        moovStart = pos + hdr;
        moovEnd = pos + size;
        break;
      }
      pos += size;
    }
    if (moovStart < 0) return null;

    let bestTrack = null;

    iterIsoBoxes(u8, dv, moovStart, moovEnd, (tType, tStart, tEnd) => {
      if (bestTrack || tType !== 'trak') return;
      let isVide = false;
      let rotation = 0;
      let tkhdW = 0;
      let tkhdH = 0;
      let mdhdTimescale = 0;
      let mdhdDuration = 0;
      let stsdRange = null;
      let sttsRange = null;
      let cttsRange = null;
      let stszRange = null;
      let stscRange = null;
      let stcoRange = null;
      let co64Range = null;
      let stssRange = null;

      iterIsoBoxes(u8, dv, tStart, tEnd, (cType, cStart, cEnd) => {
        if (cType === 'tkhd' && cStart + 84 <= cEnd) {
          const ver = u8[cStart];
          const matOff = ver === 1 ? cStart + 52 : cStart + 40;
          const dimOff = matOff + 36;
          if (dimOff + 8 <= cEnd) {
            const a = dv.getInt32(matOff, false) / 65536;
            const b = dv.getInt32(matOff + 4, false) / 65536;
            const angle = Math.round((Math.atan2(b, a) * 180) / Math.PI);
            rotation = ((angle % 360) + 360) % 360;
            if (rotation !== 0 && rotation !== 90 && rotation !== 180 && rotation !== 270) {
              rotation = (Math.round(rotation / 90) * 90) % 360;
            }
            tkhdW = Math.round(dv.getUint32(dimOff, false) / 65536);
            tkhdH = Math.round(dv.getUint32(dimOff + 4, false) / 65536);
          }
        } else if (cType === 'mdia') {
          iterIsoBoxes(u8, dv, cStart, cEnd, (mType, mStart, mEnd) => {
            if (mType === 'mdhd' && mStart + 20 <= mEnd) {
              const ver = u8[mStart];
              if (ver === 1 && mStart + 32 <= mEnd) {
                mdhdTimescale = dv.getUint32(mStart + 20, false);
                mdhdDuration =
                  dv.getUint32(mStart + 24, false) * 4294967296 + dv.getUint32(mStart + 28, false);
              } else {
                mdhdTimescale = dv.getUint32(mStart + 12, false);
                mdhdDuration = dv.getUint32(mStart + 16, false);
              }
            } else if (mType === 'hdlr' && mStart + 12 <= mEnd) {
              if (readAscii(u8, mStart + 8, 4) === 'vide') isVide = true;
            } else if (mType === 'minf') {
              iterIsoBoxes(u8, dv, mStart, mEnd, (nType, nStart, nEnd) => {
                if (nType !== 'stbl') return;
                iterIsoBoxes(u8, dv, nStart, nEnd, (sType, sStart, sEnd) => {
                  if (sType === 'stsd') stsdRange = [sStart, sEnd];
                  else if (sType === 'stts') sttsRange = [sStart, sEnd];
                  else if (sType === 'ctts') cttsRange = [sStart, sEnd];
                  else if (sType === 'stsz') stszRange = [sStart, sEnd];
                  else if (sType === 'stsc') stscRange = [sStart, sEnd];
                  else if (sType === 'stco') stcoRange = [sStart, sEnd];
                  else if (sType === 'co64') co64Range = [sStart, sEnd];
                  else if (sType === 'stss') stssRange = [sStart, sEnd];
                });
              });
            }
          });
        }
      });

      if (!isVide || !stsdRange || !sttsRange || !stszRange || !stscRange || (!stcoRange && !co64Range) || !mdhdTimescale) {
        return;
      }

      // Parse VisualSampleEntry inside stsd
      const [sdStart, sdEnd] = stsdRange;
      if (sdStart + 16 > sdEnd) return;
      const entryStart = sdStart + 8;
      const entrySize = dv.getUint32(entryStart, false);
      const entryEnd = Math.min(sdEnd, entryStart + entrySize);
      const fourcc = readAscii(u8, entryStart + 4, 4);
      if (entryStart + 86 > entryEnd) return;
      const codedWidth = dv.getUint16(entryStart + 32, false) || tkhdW;
      const codedHeight = dv.getUint16(entryStart + 34, false) || tkhdH;
      if (!codedWidth || !codedHeight) return;

      let codec = '';
      let description = null;
      const hex2 = (n) => n.toString(16).padStart(2, '0');

      iterIsoBoxes(u8, dv, entryStart + 86, entryEnd, (bType, bStart, bEnd) => {
        if (bType === 'avcC' && bEnd - bStart >= 4) {
          description = u8.slice(bStart, bEnd);
          codec = `avc1.${hex2(description[1])}${hex2(description[2])}${hex2(description[3])}`;
        } else if (bType === 'hvcC' && bEnd - bStart >= 23) {
          description = u8.slice(bStart, bEnd);
          const profileSpace = (description[1] >> 6) & 0x03;
          const tierFlag = (description[1] >> 5) & 0x01;
          const profileIdc = description[1] & 0x1f;
          const compat = dv.getUint32(bStart + 2, false);
          let revCompat = 0;
          for (let bit = 0; bit < 32; bit++) {
            if (compat & (1 << bit)) revCompat |= 1 << (31 - bit);
          }
          const levelIdc = description[12];
          const spacePrefix = ['', 'A', 'B', 'C'][profileSpace] || '';
          const tierChar = tierFlag ? 'H' : 'L';
          const tag = fourcc === 'hev1' ? 'hev1' : 'hvc1';
          codec = `${tag}.${spacePrefix}${profileIdc}.${(revCompat >>> 0).toString(16).toUpperCase()}.${tierChar}${levelIdc}.B0`;
        }
      });

      // Parse stsz (sample sizes)
      const [szStart, szEnd] = stszRange;
      if (szStart + 12 > szEnd) return;
      const uniformSize = dv.getUint32(szStart + 4, false);
      const sampleCount = dv.getUint32(szStart + 8, false);
      if (sampleCount === 0 || sampleCount > 500000) return;
      const sizes = new Uint32Array(sampleCount);
      if (uniformSize > 0) {
        sizes.fill(uniformSize);
      } else {
        const avail = Math.min(sampleCount, Math.floor((szEnd - szStart - 12) / 4));
        for (let i = 0; i < avail; i++) {
          sizes[i] = dv.getUint32(szStart + 12 + i * 4, false);
        }
      }

      // Parse stts (decoding durations)
      const [tsStart, tsEnd] = sttsRange;
      const tsCount = dv.getUint32(tsStart + 4, false);
      const dts = new Float64Array(sampleCount);
      const durs = new Uint32Array(sampleCount);
      let sIdx = 0;
      let curDts = 0;
      for (let i = 0; i < tsCount && tsStart + 8 + (i + 1) * 8 <= tsEnd && sIdx < sampleCount; i++) {
        const cnt = dv.getUint32(tsStart + 8 + i * 8, false);
        const delta = dv.getUint32(tsStart + 12 + i * 8, false);
        for (let k = 0; k < cnt && sIdx < sampleCount; k++) {
          dts[sIdx] = curDts;
          durs[sIdx] = delta;
          curDts += delta;
          sIdx++;
        }
      }

      // Parse ctts (composition time offsets)
      const pts = new Float64Array(dts);
      if (cttsRange) {
        const [ctStart, ctEnd] = cttsRange;
        const ctVer = u8[ctStart];
        const ctCount = dv.getUint32(ctStart + 4, false);
        let ci = 0;
        for (let i = 0; i < ctCount && ctStart + 8 + (i + 1) * 8 <= ctEnd && ci < sampleCount; i++) {
          const cnt = dv.getUint32(ctStart + 8 + i * 8, false);
          const off =
            ctVer === 1
              ? dv.getInt32(ctStart + 12 + i * 8, false)
              : dv.getUint32(ctStart + 12 + i * 8, false);
          for (let k = 0; k < cnt && ci < sampleCount; k++) {
            pts[ci] = Math.max(0, dts[ci] + off);
            ci++;
          }
        }
      }

      // Parse chunk offsets (stco / co64)
      const chunkOffsets = [];
      if (co64Range) {
        const [coStart, coEnd] = co64Range;
        const coCount = dv.getUint32(coStart + 4, false);
        for (let i = 0; i < coCount && coStart + 8 + (i + 1) * 8 <= coEnd; i++) {
          const hi = dv.getUint32(coStart + 8 + i * 8, false);
          const lo = dv.getUint32(coStart + 12 + i * 8, false);
          chunkOffsets.push(hi * 4294967296 + lo);
        }
      } else {
        const [coStart, coEnd] = stcoRange;
        const coCount = dv.getUint32(coStart + 4, false);
        for (let i = 0; i < coCount && coStart + 8 + (i + 1) * 4 <= coEnd; i++) {
          chunkOffsets.push(dv.getUint32(coStart + 8 + i * 4, false));
        }
      }

      // Parse stsc (sample-to-chunk)
      const [scStart, scEnd] = stscRange;
      const scCount = dv.getUint32(scStart + 4, false);
      const stscEntries = [];
      for (let i = 0; i < scCount && scStart + 8 + (i + 1) * 12 <= scEnd; i++) {
        stscEntries.push({
          firstChunk: dv.getUint32(scStart + 8 + i * 12, false),
          samplesPerChunk: dv.getUint32(scStart + 12 + i * 12, false),
        });
      }

      // Parse stss (sync samples / keyframes)
      const syncSet = stssRange ? new Set() : null;
      if (stssRange) {
        const [ssStart, ssEnd] = stssRange;
        const ssCount = dv.getUint32(ssStart + 4, false);
        for (let i = 0; i < ssCount && ssStart + 8 + (i + 1) * 4 <= ssEnd; i++) {
          syncSet.add(dv.getUint32(ssStart + 8 + i * 4, false) - 1);
        }
      }

      // Build flat sample list
      const samples = new Array(sampleCount);
      let sampleCursor = 0;
      for (let eIdx = 0; eIdx < stscEntries.length && sampleCursor < sampleCount; eIdx++) {
        const entry = stscEntries[eIdx];
        const nextFirst =
          eIdx + 1 < stscEntries.length ? stscEntries[eIdx + 1].firstChunk : chunkOffsets.length + 1;
        for (let chunkNum = entry.firstChunk; chunkNum < nextFirst && sampleCursor < sampleCount; chunkNum++) {
          const baseOff = chunkOffsets[chunkNum - 1];
          if (baseOff === undefined) break;
          let curOff = baseOff;
          for (let k = 0; k < entry.samplesPerChunk && sampleCursor < sampleCount; k++) {
            const sz = sizes[sampleCursor];
            const ptsSec = pts[sampleCursor] / mdhdTimescale;
            const durSec = (durs[sampleCursor] || 1) / mdhdTimescale;
            samples[sampleCursor] = {
              offset: curOff,
              size: sz,
              ptsSec,
              ptsUs: Math.round(ptsSec * 1000000),
              durationUs: Math.max(1000, Math.round(durSec * 1000000)),
              isKey: syncSet ? syncSet.has(sampleCursor) : true,
            };
            curOff += sz;
            sampleCursor++;
          }
        }
      }
      if (sampleCursor === 0) return;
      if (sampleCursor < sampleCount) samples.length = sampleCursor;

      const durationSec =
        mdhdDuration > 0
          ? mdhdDuration / mdhdTimescale
          : Math.max(0.1, curDts / mdhdTimescale);
      const displayWidth = rotation === 90 || rotation === 270 ? codedHeight : codedWidth;
      const displayHeight = rotation === 90 || rotation === 270 ? codedWidth : codedHeight;

      bestTrack = {
        codedWidth,
        codedHeight,
        displayWidth,
        displayHeight,
        rotation,
        timescale: mdhdTimescale,
        durationSec: Math.round(durationSec * 1000) / 1000,
        fps: durationSec > 0 ? samples.length / durationSec : 30,
        fourcc,
        codec,
        description,
        samples,
      };
    });

    return bestTrack;
  }

  function drawRotatedFrameContain(ctx, frame, rotation, dstW, dstH) {
    const srcW = frame.displayWidth || frame.codedWidth || dstW;
    const srcH = frame.displayHeight || frame.codedHeight || dstH;
    const swapped = rotation === 90 || rotation === 270;
    const effW = swapped ? srcH : srcW;
    const effH = swapped ? srcW : srcH;
    const scale = Math.min(dstW / effW, dstH / effH);
    const dw = Math.round(srcW * scale);
    const dh = Math.round(srcH * scale);

    ctx.save();
    ctx.fillStyle = '#000000';
    ctx.fillRect(0, 0, dstW, dstH);
    ctx.translate(dstW / 2, dstH / 2);
    if (rotation) {
      ctx.rotate((rotation * Math.PI) / 180);
    }
    ctx.drawImage(frame, -dw / 2, -dh / 2, dw, dh);
    ctx.restore();
  }

  async function decodeSamplesWithWebCodecs(u8, track, sampleIndicesToFeed, onDecodedFrame) {
    if (
      typeof window.VideoDecoder !== 'function' ||
      typeof window.EncodedVideoChunk !== 'function' ||
      !track.codec ||
      !track.description
    ) {
      throw new Error('WebCodecs VideoDecoder 不可用');
    }

    const cfg = {
      codec: track.codec,
      codedWidth: track.codedWidth,
      codedHeight: track.codedHeight,
      description: track.description,
    };
    const support = await VideoDecoder.isConfigSupported(cfg);
    if (!support || !support.supported) {
      throw new Error(`VideoDecoder 不支援編碼 ${track.codec}`);
    }

    let decErr = null;
    const decoder = new VideoDecoder({
      output: (frame) => {
        try {
          onDecodedFrame(frame);
        } finally {
          try {
            frame.close();
          } catch {
            /* ignore */
          }
        }
      },
      error: (err) => {
        decErr = err;
      },
    });

    try {
      decoder.configure(cfg);
      for (const idx of sampleIndicesToFeed) {
        if (decErr) break;
        const s = track.samples[idx];
        if (!s || s.offset + s.size > u8.length) continue;
        // Backpressure to avoid overwhelming mobile memory
        while (decoder.decodeQueueSize > 12 && !decErr) {
          await new Promise((r) => setTimeout(r, 8));
        }
        if (decErr) break;
        const chunk = new EncodedVideoChunk({
          type: s.isKey ? 'key' : 'delta',
          timestamp: s.ptsUs,
          duration: s.durationUs,
          data: u8.subarray(s.offset, s.offset + s.size),
        });
        decoder.decode(chunk);
      }
      await decoder.flush();
      if (decErr) throw decErr;
    } finally {
      try {
        if (decoder.state !== 'closed') decoder.close();
      } catch {
        /* ignore */
      }
    }
  }

  function collectSampleIndicesForTimes(samples, targetTimesSec) {
    const keyIndices = [];
    for (let i = 0; i < samples.length; i++) {
      if (samples[i].isKey) keyIndices.push(i);
    }
    if (keyIndices.length === 0) keyIndices.push(0);

    const ranges = [];
    const targetSamplePtsUs = [];
    for (const tSec of targetTimesSec) {
      let bestIdx = 0;
      let bestDist = Infinity;
      for (let i = 0; i < samples.length; i++) {
        const d = Math.abs(samples[i].ptsSec - tSec);
        if (d < bestDist) {
          bestDist = d;
          bestIdx = i;
        }
      }
      let keyIdx = 0;
      for (let k = keyIndices.length - 1; k >= 0; k--) {
        if (keyIndices[k] <= bestIdx) {
          keyIdx = keyIndices[k];
          break;
        }
      }
      targetSamplePtsUs.push(samples[bestIdx].ptsUs);
      ranges.push([keyIdx, bestIdx]);
    }

    // Merge overlapping GOP ranges so each sample is decoded at most once
    ranges.sort((a, b) => a[0] - b[0]);
    const merged = [];
    for (const r of ranges) {
      if (merged.length > 0 && r[0] <= merged[merged.length - 1][1] + 1) {
        merged[merged.length - 1][1] = Math.max(merged[merged.length - 1][1], r[1]);
      } else {
        merged.push([r[0], r[1]]);
      }
    }
    const indices = [];
    for (const [a, b] of merged) {
      for (let i = a; i <= b; i++) indices.push(i);
    }
    return { indices, targetSamplePtsUs };
  }

  function collectSampleIndicesForRange(samples, startSec, endSec) {
    let firstIdx = 0;
    for (let i = 0; i < samples.length; i++) {
      if (samples[i].ptsSec >= startSec - 0.02) {
        firstIdx = i;
        break;
      }
    }
    let keyIdx = 0;
    for (let i = firstIdx; i >= 0; i--) {
      if (samples[i].isKey) {
        keyIdx = i;
        break;
      }
    }
    let lastIdx = samples.length - 1;
    for (let i = firstIdx; i < samples.length; i++) {
      if (samples[i].ptsSec > endSec + 0.05) {
        lastIdx = Math.min(samples.length - 1, i + 4);
        break;
      }
    }
    const indices = [];
    for (let i = keyIdx; i <= lastIdx; i++) indices.push(i);
    return indices;
  }

  function createHiddenVideoEl(muted = true) {
    const v = document.createElement('video');
    v.muted = Boolean(muted);
    if (muted) {
      v.defaultMuted = true;
      v.setAttribute('muted', '');
      v.autoplay = true;
      v.setAttribute('autoplay', '');
      v.volume = 0;
    } else {
      v.volume = 1;
    }
    v.playsInline = true;
    v.setAttribute('playsinline', '');
    v.setAttribute('webkit-playsinline', '');
    v.preload = 'auto';
    // Keep 16x16 px unoccluded in viewport (z-index 9999, opacity 0.01) so iOS WebKit never treats it as hidden
    v.style.cssText =
      'position:fixed;left:0;top:0;width:16px;height:16px;opacity:0.01;pointer-events:none;z-index:9999;';
    document.body.appendChild(v);
    return v;
  }

  function inspectAndFaststartMp4Mov(u8) {
    const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    const boxes = [];
    let pos = 0;
    while (pos + 8 <= u8.length) {
      let size = dv.getUint32(pos, false);
      const type = readAscii(u8, pos + 4, 4);
      let headerLen = 8;
      if (size === 1 && pos + 16 <= u8.length) {
        const hi = dv.getUint32(pos + 8, false);
        const lo = dv.getUint32(pos + 12, false);
        size = hi * 4294967296 + lo;
        headerLen = 16;
      } else if (size === 0) {
        size = u8.length - pos;
      }
      if (size < headerLen || pos + size > u8.length) break;
      boxes.push({ type, start: pos, end: pos + size, size });
      pos += size;
    }

    const moovIdx = boxes.findIndex((b) => b.type === 'moov');
    const mdatIdx = boxes.findIndex((b) => b.type === 'mdat');
    if (moovIdx < 0) return { parts: null, relocated: false, codec: '' };

    const moovBox = boxes[moovIdx];
    const moovSlice = u8.subarray(moovBox.start, moovBox.end);
    const sdv = new DataView(moovSlice.buffer, moovSlice.byteOffset, moovSlice.byteLength);
    const moovHdr = sdv.getUint32(0, false) === 1 ? 16 : 8;
    let videoCodec = '';
    iterIsoBoxes(moovSlice, sdv, moovHdr, moovSlice.length, (type, tStart, tEnd) => {
      if (videoCodec || type !== 'trak') return;
      let isVide = false;
      let foundFourcc = '';
      iterIsoBoxes(moovSlice, sdv, tStart, tEnd, (cType, cStart, cEnd) => {
        if (cType !== 'mdia') return;
        iterIsoBoxes(moovSlice, sdv, cStart, cEnd, (mType, mStart, mEnd) => {
          if (mType === 'hdlr' && mStart + 12 <= mEnd) {
            if (readAscii(moovSlice, mStart + 8, 4) === 'vide') isVide = true;
          } else if (mType === 'minf') {
            iterIsoBoxes(moovSlice, sdv, mStart, mEnd, (nType, nStart, nEnd) => {
              if (nType !== 'stbl') return;
              iterIsoBoxes(moovSlice, sdv, nStart, nEnd, (sType, sStart, sEnd) => {
                if (sType === 'stsd' && sStart + 16 <= sEnd) {
                  foundFourcc = readAscii(moovSlice, sStart + 12, 4);
                }
              });
            });
          }
        });
      });
      if (isVide && foundFourcc) videoCodec = foundFourcc;
    });

    if (mdatIdx < 0 || moovIdx < mdatIdx) {
      return { parts: null, relocated: false, codec: videoCodec };
    }

    const moovCopy = u8.slice(moovBox.start, moovBox.end);
    const moovLen = moovCopy.length;
    const insertAfterIdx = boxes[0]?.type === 'ftyp' ? 0 : -1;
    const insertBytePos = insertAfterIdx >= 0 ? boxes[insertAfterIdx].end : 0;

    const mdv = new DataView(moovCopy.buffer, moovCopy.byteOffset, moovCopy.byteLength);
    const CONTAINER_TYPES = new Set(['moov', 'trak', 'mdia', 'minf', 'stbl', 'edts']);
    let overflowed = false;

    function patchOffsets(start, end) {
      iterIsoBoxes(moovCopy, mdv, start, end, (type, cStart, cEnd) => {
        if (overflowed) return;
        if (CONTAINER_TYPES.has(type)) {
          patchOffsets(cStart, cEnd);
        } else if (type === 'stco' && cStart + 8 <= cEnd) {
          const count = mdv.getUint32(cStart + 4, false);
          const maxCount = Math.min(count, Math.floor((cEnd - cStart - 8) / 4));
          for (let i = 0; i < maxCount; i++) {
            const offPos = cStart + 8 + i * 4;
            const oldOff = mdv.getUint32(offPos, false);
            if (oldOff >= insertBytePos && oldOff < moovBox.start) {
              const nextOff = oldOff + moovLen;
              if (nextOff > 0xffffffff) {
                overflowed = true;
                return;
              }
              mdv.setUint32(offPos, nextOff >>> 0, false);
            }
          }
        } else if (type === 'co64' && cStart + 8 <= cEnd) {
          const count = mdv.getUint32(cStart + 4, false);
          const maxCount = Math.min(count, Math.floor((cEnd - cStart - 8) / 8));
          for (let i = 0; i < maxCount; i++) {
            const offPos = cStart + 8 + i * 8;
            const hi = mdv.getUint32(offPos, false);
            const lo = mdv.getUint32(offPos + 4, false);
            const oldOff = hi * 4294967296 + lo;
            if (oldOff >= insertBytePos && oldOff < moovBox.start) {
              const nextOff = oldOff + moovLen;
              mdv.setUint32(offPos, Math.floor(nextOff / 4294967296) >>> 0, false);
              mdv.setUint32(offPos + 4, nextOff >>> 0, false);
            }
          }
        }
      });
    }

    patchOffsets(moovHdr, moovLen);
    if (overflowed) return { parts: null, relocated: false, codec: videoCodec };

    const parts = [];
    for (let i = 0; i < boxes.length; i++) {
      if (i === moovIdx) continue;
      if (i === insertAfterIdx) {
        parts.push(u8.subarray(boxes[i].start, boxes[i].end));
        parts.push(moovCopy);
      } else {
        if (insertAfterIdx < 0 && i === 0) {
          parts.push(moovCopy);
        }
        parts.push(u8.subarray(boxes[i].start, boxes[i].end));
      }
    }
    return { parts, relocated: true, codec: videoCodec };
  }

  function destroyHiddenVideoEl(v) {
    if (!v) return;
    try {
      v.pause();
      if ('srcObject' in v) v.srcObject = null;
      v.replaceChildren();
      v.removeAttribute('src');
      v.load();
    } catch {
      /* ignore */
    }
    if (v.parentNode) v.remove();
  }

  function attachAndLoadVideo(v, { url = '', blob = null, mime = '', useSourceTag = false }) {
    v.replaceChildren();
    v.removeAttribute('src');
    if ('srcObject' in v) {
      try {
        v.srcObject = null;
      } catch {
        /* ignore */
      }
    }
    if (blob && 'srcObject' in v) {
      v.srcObject = blob;
    } else if (useSourceTag) {
      const srcEl = document.createElement('source');
      srcEl.src = url;
      if (mime) srcEl.type = mime;
      srcEl.addEventListener('error', () => {
        v.dispatchEvent(new Event('error'));
      });
      v.appendChild(srcEl);
    } else {
      v.src = url;
    }
    v.load();
  }

  function createVideoReadyWaiter(v, timeoutMs, errDecodeMsg, errTimeoutMsg) {
    let settled = false;
    let metaNudged = false;
    let metaFallbackTimer = null;
    let delayedKickTimer = null;
    let timer = null;
    let lastPlayErr = '';

    const hasValidMeta = () =>
      Boolean(v.duration && Number.isFinite(v.duration) && v.videoWidth > 0 && v.videoHeight > 0);

    const kickstart = () => {
      if (settled) return;
      try {
        const p = v.play();
        if (p && typeof p.then === 'function') {
          p.then(() => {
            if (settled) return;
            try {
              v.pause();
            } catch {
              /* ignore */
            }
            if (hasValidMeta() && v.readyState >= 2) finishOkRef();
          }).catch((e) => {
            lastPlayErr = e?.name || 'playErr';
          });
        }
      } catch (e) {
        lastPlayErr = e?.name || 'playThrow';
      }
    };

    let finishOkRef = () => {};

    const promise = new Promise((resolve, reject) => {
      const cleanup = () => {
        if (timer !== null) clearTimeout(timer);
        if (metaFallbackTimer !== null) clearTimeout(metaFallbackTimer);
        if (delayedKickTimer !== null) clearTimeout(delayedKickTimer);
        v.removeEventListener('loadeddata', onFrameReady);
        v.removeEventListener('canplay', onFrameReady);
        v.removeEventListener('playing', onFrameReady);
        v.removeEventListener('timeupdate', onFrameReady);
        v.removeEventListener('seeked', onFrameReady);
        v.removeEventListener('loadedmetadata', onMeta);
        v.removeEventListener('error', onError);
      };

      const finishOk = () => {
        if (settled) return;
        settled = true;
        cleanup();
        try {
          v.pause();
        } catch {
          /* ignore */
        }
        resolve(v);
      };
      finishOkRef = finishOk;

      const onFrameReady = () => {
        if (settled || !hasValidMeta()) return;
        finishOk();
      };

      const onMeta = () => {
        if (settled || !hasValidMeta()) return;
        if (v.readyState >= 2) {
          finishOk();
          return;
        }
        if (!metaNudged) {
          metaNudged = true;
          kickstart();
          try {
            if (v.currentTime === 0) {
              v.currentTime = Math.min(0.01, Math.max(0.001, v.duration * 0.01));
            }
          } catch {
            /* ignore seek error */
          }
          metaFallbackTimer = setTimeout(() => {
            if (!settled && hasValidMeta()) finishOk();
          }, 2500);
        }
      };

      const onError = () => {
        if (settled) return;
        settled = true;
        cleanup();
        const code = v.error ? v.error.code : 0;
        const err = new Error(errDecodeMsg);
        err.mediaDiag = { rs: v.readyState, ns: v.networkState, err: code, pe: lastPlayErr };
        reject(err);
      };

      timer = setTimeout(() => {
        if (settled) return;
        if (hasValidMeta()) {
          finishOk();
          return;
        }
        settled = true;
        cleanup();
        const code = v.error ? v.error.code : 0;
        const err = new Error(errTimeoutMsg);
        err.mediaDiag = { rs: v.readyState, ns: v.networkState, err: code, pe: lastPlayErr };
        reject(err);
      }, timeoutMs);

      v.addEventListener('loadeddata', onFrameReady);
      v.addEventListener('canplay', onFrameReady);
      v.addEventListener('playing', onFrameReady);
      v.addEventListener('timeupdate', onFrameReady);
      v.addEventListener('seeked', onFrameReady);
      v.addEventListener('loadedmetadata', onMeta);
      v.addEventListener('error', onError);
    });

    const triggerInitialLoad = () => {
      if (!IS_MOBILE) return;

    if (el.playerVideo) el.playerVideo.controls = true;
      kickstart();
      delayedKickTimer = setTimeout(() => {
        if (!settled && v.readyState < 2) kickstart();
      }, 350);
    };

    return { promise, triggerInitialLoad };
  }

  function seekVideo(videoEl, timeSec, timeoutMs = SEEK_TIMEOUT_MS) {
    return new Promise((resolve) => {
      const target = Math.max(0, timeSec);
      if (Math.abs(videoEl.currentTime - target) < 0.015 && videoEl.readyState >= 2) {
        return resolve();
      }
      const effectiveTarget =
        target === 0 && videoEl.currentTime === 0 && videoEl.readyState < 2
          ? Math.min(0.01, Math.max(0.001, (videoEl.duration || 1) * 0.01))
          : target;
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        videoEl.removeEventListener('seeked', finish);
        resolve();
      };
      const timer = setTimeout(finish, timeoutMs);
      videoEl.addEventListener('seeked', finish, { once: true });
      try {
        videoEl.currentTime = effectiveTarget;
      } catch {
        finish();
      }
    });
  }

  async function tryProbeOnce(loadOpts, timeoutMs, decodeMsg, timeoutMsg, usePool = false) {
    const usingPool = Boolean(usePool && IS_IOS && iosUnlockedVideoEl);
    const v = usingPool ? iosUnlockedVideoEl : createHiddenVideoEl(true);
    const { promise, triggerInitialLoad } = createVideoReadyWaiter(
      v,
      timeoutMs,
      decodeMsg,
      timeoutMsg
    );
    attachAndLoadVideo(v, loadOpts);
    triggerInitialLoad();
    try {
      await promise;
      return { videoEl: v, isPooled: usingPool };
    } catch (err) {
      if (usingPool) {
        try {
          v.pause();
          v.replaceChildren();
          v.removeAttribute('src');
        } catch {
          /* ignore */
        }
      } else {
        destroyHiddenVideoEl(v);
      }
      throw err;
    }
  }

  async function probeVideoFile(file, initialUrl) {
    const filename = file.name;
    const decodeMsg = `瀏覽器無法解碼「${filename}」，建議改用 H.264 MP4 或使用 Safari / 支援該編碼的瀏覽器`;
    const timeoutMsg = `讀取「${filename}」逾時或格式不支援`;
    const stageLogs = [];
    const fmtDiag = (tag, err) => {
      const d = err?.mediaDiag;
      if (!d) return `${tag}:${err?.name || 'err'}`;
      return `${tag}:rs${d.rs}/ns${d.ns}/e${d.err}${d.pe ? `/p:${d.pe}` : ''}`;
    };
    let lastErr = null;
    let sawNotAllowed = false;

    // Stage 1: Direct blob URL (on iOS try pre-unlocked video element first)
    try {
      const res = await tryProbeOnce(
        { url: initialUrl, useSourceTag: false },
        IS_IOS ? 3000 : IS_MOBILE ? 5000 : PROBE_TIMEOUT_MS,
        decodeMsg,
        timeoutMsg,
        IS_IOS
      );
      return { videoEl: res.videoEl, isPooled: res.isPooled, objectUrl: initialUrl };
    } catch (err) {
      lastErr = err;
      if (err?.mediaDiag?.pe === 'NotAllowedError') sawNotAllowed = true;
      stageLogs.push(fmtDiag('S1', err));
    }

    // Stage 2 & 3 (mobile fallback): Read into memory, relocate moov atom to front (faststart), try video/mp4 & video/quicktime
    let fastMp4Url = null;
    let fastQtUrl = null;
    let codecTag = '';
    let faststarted = false;
    let fileBytes = null;
    if (IS_MOBILE && file.size > 0 && file.size <= 150 * 1024 * 1024) {
      try {
        const arrBuf = await file.arrayBuffer();
        const u8 = new Uint8Array(arrBuf);
        fileBytes = u8;
        const fsInfo = inspectAndFaststartMp4Mov(u8);
        codecTag = fsInfo.codec || '';
        faststarted = fsInfo.relocated;
        const blobParts = fsInfo.parts || [u8];

        const mp4Blob = new Blob(blobParts, { type: 'video/mp4' });
        fastMp4Url = URL.createObjectURL(mp4Blob);

        // If iOS already blocked <video> autoplay with NotAllowedError, jump straight to WebCodecs demuxer (fast!)
        if (!(IS_IOS && sawNotAllowed)) {
          // Stage 2a: faststart video/mp4 via <source>
          try {
            const res2 = await tryProbeOnce(
              { url: fastMp4Url, mime: 'video/mp4', useSourceTag: true },
              4500,
              decodeMsg,
              timeoutMsg,
              IS_IOS
            );
            URL.revokeObjectURL(initialUrl);
            return { videoEl: res2.videoEl, isPooled: res2.isPooled, objectUrl: fastMp4Url };
          } catch (err2) {
            lastErr = err2;
            if (err2?.mediaDiag?.pe === 'NotAllowedError') sawNotAllowed = true;
            stageLogs.push(fmtDiag('S2', err2));
          }

          // Stage 2b: faststart video/mp4 direct video.src
          if (!(IS_IOS && sawNotAllowed)) {
            try {
              const res2b = await tryProbeOnce(
                { url: fastMp4Url, useSourceTag: false },
                4000,
                decodeMsg,
                timeoutMsg,
                false
              );
              URL.revokeObjectURL(initialUrl);
              return { videoEl: res2b.videoEl, isPooled: res2b.isPooled, objectUrl: fastMp4Url };
            } catch (err2b) {
              lastErr = err2b;
              if (err2b?.mediaDiag?.pe === 'NotAllowedError') sawNotAllowed = true;
              stageLogs.push(fmtDiag('S3', err2b));
            }
          }

          // Stage 3: faststart video/quicktime direct video.src (if source is QuickTime MOV)
          if (!(IS_IOS && sawNotAllowed) && (/\.mov$/i.test(filename) || file.type === 'video/quicktime')) {
            const qtBlob = new Blob(blobParts, { type: 'video/quicktime' });
            fastQtUrl = URL.createObjectURL(qtBlob);
            try {
              const res3 = await tryProbeOnce(
                { url: fastQtUrl, useSourceTag: false },
                4000,
                decodeMsg,
                timeoutMsg,
                IS_IOS
              );
              URL.revokeObjectURL(initialUrl);
              URL.revokeObjectURL(fastMp4Url);
              return { videoEl: res3.videoEl, isPooled: res3.isPooled, objectUrl: fastQtUrl };
            } catch (err3) {
              lastErr = err3;
              if (err3?.mediaDiag?.pe === 'NotAllowedError') sawNotAllowed = true;
              stageLogs.push(fmtDiag('S4', err3));
            }
          }
        }
      } catch (readErr) {
        stageLogs.push(`read:${readErr?.name || 'err'}`);
      }
    }

    // Stage 4 (WebCodecs / Pure-JS MP4 demuxer fallback): bypasses iOS <video> NotAllowedError & Low Power Mode!
    if (fileBytes) {
      const wcTrack = parseMp4VideoTrackForWebCodecs(fileBytes);
      if (wcTrack && wcTrack.durationSec > 0 && wcTrack.displayWidth > 0 && wcTrack.displayHeight > 0) {
        const bestUrl = fastMp4Url || fastQtUrl || initialUrl;
        if (fastMp4Url && bestUrl !== fastMp4Url) URL.revokeObjectURL(fastMp4Url);
        if (fastQtUrl && bestUrl !== fastQtUrl) URL.revokeObjectURL(fastQtUrl);
        if (bestUrl !== initialUrl) URL.revokeObjectURL(initialUrl);
        return {
          videoEl: null,
          isPooled: false,
          objectUrl: bestUrl,
          webCodecsDemux: { u8: fileBytes, track: wcTrack },
        };
      }
    }

    if (fastMp4Url) URL.revokeObjectURL(fastMp4Url);
    if (fastQtUrl) URL.revokeObjectURL(fastQtUrl);

    const lowPowerHint =
      IS_IOS && sawNotAllowed ? '；偵測到系統阻擋自動解碼，請確認未開啟 iPhone「低耗電模式」並以 Safari 開啟' : '';
    const extra = [
      stageLogs.join(' | '),
      codecTag ? `codec:${codecTag}` : '',
      `fs:${faststarted ? 1 : 0}`,
      IS_IOS ? 'iOS' : IS_MOBILE ? 'Mob' : 'Desk',
      file.type || 'none',
      formatBytes(file.size),
    ]
      .filter(Boolean)
      .join(' · ');
    throw new Error(`${lastErr?.message || timeoutMsg}${lowPowerHint}（${extra}）`);
  }

  function computeFrameMetrics(imgData, w, h, prevLuma) {
    const data = imgData.data;
    const totalPx = w * h;
    const luma = new Float32Array(totalPx);
    const hist = new Uint32Array(256);

    let sumY = 0;
    let sumSat = 0;
    let sumDiff = 0;
    let highChangePx = 0;

    for (let i = 0, p = 0; i < totalPx; i++, p += 4) {
      const r = data[p];
      const g = data[p + 1];
      const b = data[p + 2];
      const y = 0.299 * r + 0.587 * g + 0.114 * b;
      luma[i] = y;
      sumY += y;

      const yBin = y < 0 ? 0 : y > 255 ? 255 : y | 0;
      hist[yBin]++;

      const maxC = r > g ? (r > b ? r : b) : g > b ? g : b;
      const minC = r < g ? (r < b ? r : b) : g < b ? g : b;
      sumSat += maxC - minC;

      if (prevLuma) {
        const d = Math.abs(y - prevLuma[i]);
        sumDiff += d;
        if (d > 32) highChangePx++;
      }
    }

    let gradSum = 0;
    let gradCount = 0;
    for (let y = 0; y < h - 1; y++) {
      const rowOffset = y * w;
      for (let x = 0; x < w - 1; x++) {
        const idx = rowOffset + x;
        gradSum += Math.abs(luma[idx + 1] - luma[idx]) + Math.abs(luma[idx + w] - luma[idx]);
        gradCount++;
      }
    }

    const p5Target = totalPx * 0.05;
    const p95Target = totalPx * 0.95;
    let cum = 0;
    let yLow = 0;
    let yHigh = 255;
    let foundLow = false;
    for (let b = 0; b < 256; b++) {
      cum += hist[b];
      if (!foundLow && cum >= p5Target) {
        yLow = b;
        foundLow = true;
      }
      if (cum >= p95Target) {
        yHigh = b;
        break;
      }
    }

    const yavg = sumY / Math.max(1, totalPx);
    const meanDiff = prevLuma ? sumDiff / Math.max(1, totalPx) : 0;
    const highRatio = prevLuma ? highChangePx / Math.max(1, totalPx) : 0;
    const motionRaw = meanDiff + 255 * highRatio * 0.35;
    const sharpnessRaw = gradSum / Math.max(1, gradCount);
    const contrastRaw = Math.max(0, yHigh - yLow);
    const satRaw = sumSat / Math.max(1, totalPx);

    return { luma, yavg, motionRaw, sharpnessRaw, contrastRaw, satRaw };
  }

  async function decodeAudioStats(file, times, step) {
    if (file.size > MAX_AUDIO_DECODE_BYTES) {
      return { hasAudio: false, rmsList: times.map(() => -70), peakList: times.map(() => -70) };
    }
    const ctx = ensureAudioContext();
    if (!ctx) {
      return { hasAudio: false, rmsList: times.map(() => -70), peakList: times.map(() => -70) };
    }
    try {
      const arrBuf = await file.arrayBuffer();
      const audioBuf = await Promise.race([
        ctx.decodeAudioData(arrBuf),
        new Promise((_, reject) => setTimeout(() => reject(new Error('audio decode timeout')), 5000)),
      ]);
      const sr = audioBuf.sampleRate;
      const nCh = Math.min(2, audioBuf.numberOfChannels);
      if (nCh === 0 || audioBuf.length === 0) {
        return { hasAudio: false, rmsList: times.map(() => -70), peakList: times.map(() => -70) };
      }
      const ch0 = audioBuf.getChannelData(0);
      const ch1 = nCh > 1 ? audioBuf.getChannelData(1) : null;
      const rmsList = [];
      const peakList = [];
      let maxRms = -70;

      for (let i = 0; i < times.length; i++) {
        const t0 = times[i];
        const t1 = t0 + step;
        const s0 = Math.max(0, Math.min(audioBuf.length - 1, Math.floor(t0 * sr)));
        const s1 = Math.max(s0 + 1, Math.min(audioBuf.length, Math.ceil(t1 * sr)));
        let sumSq = 0;
        let peak = 0;
        const stride = Math.max(1, Math.floor((s1 - s0) / 800));
        let count = 0;
        for (let s = s0; s < s1; s += stride) {
          const sample = ch1 ? 0.5 * (ch0[s] + ch1[s]) : ch0[s];
          const abs = Math.abs(sample);
          sumSq += sample * sample;
          if (abs > peak) peak = abs;
          count++;
        }
        const rms = Math.sqrt(sumSq / Math.max(1, count));
        const rmsDb = Math.max(-70, Math.min(0, 20 * Math.log10(Math.max(1e-4, rms))));
        const peakDb = Math.max(-70, Math.min(0, 20 * Math.log10(Math.max(1e-4, peak))));
        if (rmsDb > maxRms) maxRms = rmsDb;
        rmsList.push(rmsDb);
        peakList.push(peakDb);
      }

      if (maxRms <= -65) {
        return { hasAudio: false, rmsList, peakList };
      }
      return { hasAudio: true, rmsList, peakList };
    } catch {
      return { hasAudio: false, rmsList: times.map(() => -70), peakList: times.map(() => -70) };
    }
  }

  async function analyzeLocalVideoFile(file, targetSeconds, strategy) {
    let objectUrl = URL.createObjectURL(file);
    let probeEl = null;
    let isPooledProbe = false;

    try {
      const probed = await probeVideoFile(file, objectUrl);
      probeEl = probed.videoEl;
      isPooledProbe = Boolean(probed.isPooled);
      objectUrl = probed.objectUrl;
      const wcDemux = probed.webCodecsDemux || null;

      const duration = wcDemux
        ? wcDemux.track.durationSec
        : Math.round(probeEl.duration * 1000) / 1000;
      const width = wcDemux ? wcDemux.track.displayWidth : probeEl.videoWidth;
      const height = wcDemux ? wcDemux.track.displayHeight : probeEl.videoHeight;
      const { fpsInfo: rawFpsInfo, clipMeta } = await detectOriginalFpsAndMeta(
        file,
        probeEl,
        duration
      );
      const fpsInfo =
        rawFpsInfo?.source === 'default' && wcDemux?.track?.fps > 0
          ? { ...normalizeFpsInfo(wcDemux.track.fps), source: 'demux' }
          : rawFpsInfo;
      const isSlowMo = fpsInfo.fps >= 100;
      const defaultSpeed = isSlowMo ? 0.25 : 1;

      const step = IS_MOBILE
        ? Math.max(0.35, Math.min(1.5, Math.round((duration / 18) * 20) / 20))
        : isSlowMo && duration <= 8
          ? 0.15
          : duration <= 12
            ? 0.25
            : Math.max(0.25, Math.min(1.0, Math.round((duration / 40) * 20) / 20));
      const bucketCount = Math.max(2, Math.ceil(duration / step));
      const times = Array.from({ length: bucketCount }, (_, i) =>
        Math.min(Math.max(0, duration - 0.04), round2(i * step))
      );

      const aw = 96;
      const ah = Math.max(2, Math.round((96 * height) / width) & ~1);
      const analysisCanvas = document.createElement('canvas');
      analysisCanvas.width = aw;
      analysisCanvas.height = ah;
      const aCtx = analysisCanvas.getContext('2d', { willReadFrequently: true });

      const tileCount = IS_MOBILE ? 8 : 10;
      const tileW = IS_MOBILE ? 120 : 160;
      const tileH = Math.max(40, Math.round((tileW * height) / width) & ~1);
      const stripCanvas = document.createElement('canvas');
      stripCanvas.width = tileW * tileCount;
      stripCanvas.height = tileH;
      const stripCtx = stripCanvas.getContext('2d');

      const posterW = IS_MOBILE ? 240 : 320;
      const posterH = Math.max(60, Math.round((posterW * height) / width) & ~1);
      const posterCanvas = document.createElement('canvas');
      posterCanvas.width = posterW;
      posterCanvas.height = posterH;
      const pCtx = posterCanvas.getContext('2d');
      let posterCaptured = false;

      const rawFrames = [];
      let prevLuma = null;
      const tileStep = bucketCount / tileCount;
      let nextTileIdx = 0;

      if (wcDemux) {
        const { u8, track } = wcDemux;
        const { indices, targetSamplePtsUs } = collectSampleIndicesForTimes(track.samples, times);
        const bucketCaptured = new Array(times.length).fill(false);
        const midBucketIdx = Math.floor(times.length / 2);
        const tileCanvas = document.createElement('canvas');
        tileCanvas.width = tileW;
        tileCanvas.height = tileH;
        const tCtx = tileCanvas.getContext('2d');
        let hasTileFrame = false;

        try {
          await decodeSamplesWithWebCodecs(u8, track, indices, (frame) => {
            const fTs = frame.timestamp;
            for (let bi = 0; bi < times.length; bi++) {
              if (bucketCaptured[bi]) continue;
              if (Math.abs(fTs - targetSamplePtsUs[bi]) <= 45000) {
                bucketCaptured[bi] = true;
                drawRotatedFrameContain(aCtx, frame, track.rotation, aw, ah);
                const imgData = aCtx.getImageData(0, 0, aw, ah);
                const metrics = computeFrameMetrics(imgData, aw, ah, prevLuma);
                prevLuma = metrics.luma;
                rawFrames[bi] = metrics;

                const targetBucketForTile = Math.min(
                  times.length - 1,
                  Math.floor((nextTileIdx + 0.5) * tileStep)
                );
                if (nextTileIdx < tileCount && bi >= targetBucketForTile) {
                  drawRotatedFrameContain(tCtx, frame, track.rotation, tileW, tileH);
                  hasTileFrame = true;
                  stripCtx.drawImage(tileCanvas, nextTileIdx * tileW, 0);
                  nextTileIdx++;
                }
                if (!posterCaptured && bi >= midBucketIdx) {
                  drawRotatedFrameContain(pCtx, frame, track.rotation, posterW, posterH);
                  posterCaptured = true;
                }
              }
            }
          });
        } catch (wcErr) {
          console.warn('[WebCodecs analyze fallback]', wcErr);
        }

        if (hasTileFrame) {
          while (nextTileIdx < tileCount) {
            stripCtx.drawImage(tileCanvas, nextTileIdx * tileW, 0);
            nextTileIdx++;
          }
        }

        // Fill any missing buckets neutrally so analysis always completes cleanly
        let lastValid = null;
        for (let bi = 0; bi < times.length; bi++) {
          if (rawFrames[bi]) {
            lastValid = rawFrames[bi];
          } else {
            rawFrames[bi] = lastValid || {
              luma: null,
              yavg: 120,
              motionRaw: 0,
              sharpnessRaw: 10,
              contrastRaw: 20,
              satRaw: 0.2,
            };
          }
        }
        if (!posterCaptured) {
          pCtx.fillStyle = '#151820';
          pCtx.fillRect(0, 0, posterW, posterH);
        }
      } else {
        for (let i = 0; i < times.length; i++) {
          await seekVideo(probeEl, times[i]);
          aCtx.drawImage(probeEl, 0, 0, aw, ah);
          const imgData = aCtx.getImageData(0, 0, aw, ah);
          const metrics = computeFrameMetrics(imgData, aw, ah, prevLuma);
          prevLuma = metrics.luma;
          rawFrames.push(metrics);

          const targetBucketForTile = Math.min(
            times.length - 1,
            Math.floor((nextTileIdx + 0.5) * tileStep)
          );
          if (nextTileIdx < tileCount && i >= targetBucketForTile) {
            stripCtx.drawImage(probeEl, nextTileIdx * tileW, 0, tileW, tileH);
            nextTileIdx++;
          }
        }
        while (nextTileIdx < tileCount) {
          stripCtx.drawImage(probeEl, nextTileIdx * tileW, 0, tileW, tileH);
          nextTileIdx++;
        }
      }

      if (rawFrames.length > 1) {
        rawFrames[0].motionRaw = rawFrames[1].motionRaw;
      }

      const filmstripUrl = stripCanvas.toDataURL('image/jpeg', 0.78);
      const audioStats = await decodeAudioStats(file, times, step);

      const motionNorm = normalizeSeries(
        rawFrames.map((f) => f.motionRaw),
        0
      );
      const visualBase = normalizeSeries(
        rawFrames.map(
          (f) => 0.45 * f.contrastRaw + 0.35 * f.sharpnessRaw + 0.2 * f.satRaw
        ),
        0.5
      );
      const visualNorm = visualBase.map((val, i) => {
        const yavg = rawFrames[i].yavg;
        let penalty = 1.0;
        if (yavg < 22 || yavg > 238) penalty = 0.35;
        else if (yavg < 35 || yavg > 225) penalty = 0.75;
        return Math.round(val * penalty * 1000) / 1000;
      });

      const audioNorm = audioStats.hasAudio
        ? normalizeSeries(
            audioStats.rmsList.map((rms, i) => 0.7 * rms + 0.3 * audioStats.peakList[i]),
            0
          )
        : new Array(times.length).fill(0);

      const samples = times.map((t, i) => ({
        t: round2(i * step),
        motion: Math.round(motionNorm[i] * 1000) / 1000,
        audio: Math.round(audioNorm[i] * 1000) / 1000,
        visual: visualNorm[i],
        yavg: Math.round(rawFrames[i].yavg * 10) / 10,
        rmsDb: Math.round(audioStats.rmsList[i] * 10) / 10,
      }));

      const signals = {
        step,
        duration,
        hasAudio: audioStats.hasAudio,
        samples,
      };

      const selection = selectHighlight(signals, targetSeconds, strategy, defaultSpeed);

      if (!wcDemux && probeEl) {
        await seekVideo(probeEl, (selection.start + selection.end) / 2);
        pCtx.drawImage(probeEl, 0, 0, posterW, posterH);
      }
      const posterUrl = posterCanvas.toDataURL('image/jpeg', 0.84);

      return {
        id: makeId(),
        name: file.name,
        file,
        objectUrl,
        meta: {
          duration,
          width,
          height,
          fps: fpsInfo.fps,
          displayFps: fpsInfo.displayFps,
          ticks360k: fpsInfo.ticks360k,
          fpsSource: fpsInfo.source,
          isSlowMo,
          sizeBytes: file.size,
          hasAudio: audioStats.hasAudio,
        },
        signals,
        selection,
        strategy: strategy || state.strategy,
        clipMeta,
        speed: defaultSpeed,
        muteAudio: state.defaultMuteAudio,
        filmstripUrl,
        posterUrl,
        useWebCodecsDecode: Boolean(wcDemux),
        exportResult: null,
      };
    } catch (err) {
      URL.revokeObjectURL(objectUrl);
      throw err;
    } finally {
      if (isPooledProbe && probeEl) {
        try {
          probeEl.pause();
          probeEl.replaceChildren();
          probeEl.removeAttribute('src');
        } catch {
          /* ignore */
        }
      } else {
        destroyHiddenVideoEl(probeEl);
      }
    }
  }

  /* Pure-Canvas Subtitle Overlay Renderer & WYSIWYG Helpers */
  const SUBTITLE_POS_PRESETS = {
    tl: { xPct: 4, yPct: 7, align: 'left', valign: 'top' },
    tc: { xPct: 50, yPct: 7, align: 'center', valign: 'top' },
    tr: { xPct: 96, yPct: 7, align: 'right', valign: 'top' },
    ml: { xPct: 4, yPct: 50, align: 'left', valign: 'middle' },
    mc: { xPct: 50, yPct: 50, align: 'center', valign: 'middle' },
    mr: { xPct: 96, yPct: 50, align: 'right', valign: 'middle' },
    bl: { xPct: 4, yPct: 93, align: 'left', valign: 'bottom' },
    bc: { xPct: 50, yPct: 93, align: 'center', valign: 'bottom' },
    br: { xPct: 96, yPct: 93, align: 'right', valign: 'bottom' },
  };

  function buildSubtitleLines(video, cfg) {
    if (!video || !cfg || !cfg.enabled) return [];
    const m = video.clipMeta || {};
    const city = cfg.showCity ? (m.city || '').trim() : '';
    const country = cfg.showCountry ? (m.country || '').trim() : '';
    let locPart = '';
    if (city && country && city !== country) locPart = `${city}, ${country}`;
    else locPart = city || country;

    const datePart = cfg.showDate ? (m.date || '').trim() : '';
    let timePart = '';
    if (cfg.showTime) {
      const rawTime = (m.timeSec || m.time || '').trim();
      if (rawTime) {
        timePart = cfg.showSeconds ? rawTime : rawTime.slice(0, 5);
      }
    }
    const dtPart = [datePart, timePart].filter(Boolean).join(' ');
    const devicePart = cfg.showDevice ? (m.device || '').trim() : '';
    const customPart = cfg.showCustom ? (m.customText || '').trim() : '';

    if (cfg.layout === 'double') {
      const line1 = [locPart, customPart].filter(Boolean).join(' · ');
      const line2 = [dtPart, devicePart].filter(Boolean).join(' · ');
      if (line1 && line2) return [line1, line2];
      if (line1) return [line1];
      if (line2) return [line2];
      return [];
    }

    const single = [locPart, dtPart, devicePart, customPart].filter(Boolean).join(' · ');
    return single ? [single] : [];
  }

  function getSubtitleSignature(video, cfg) {
    if (!cfg || !cfg.enabled) return 'off';
    const lines = buildSubtitleLines(video, cfg);
    if (lines.length === 0) return 'empty';
    return JSON.stringify({
      lines,
      x: cfg.xPct,
      y: cfg.yPct,
      a: cfg.align,
      v: cfg.valign,
      s: cfg.sizePct,
      st: cfg.style,
      l: cfg.layout,
    });
  }

  function fillRoundedRect(ctx, x, y, w, h, r) {
    const rad = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + rad, y);
    ctx.arcTo(x + w, y, x + w, y + h, rad);
    ctx.arcTo(x + w, y + h, x, y + h, rad);
    ctx.arcTo(x, y + h, x, y, rad);
    ctx.arcTo(x, y, x + w, y, rad);
    ctx.closePath();
  }

  function drawSubtitleOverlay(ctx, w, h, video, cfg) {
    const lines = buildSubtitleLines(video, cfg);
    if (lines.length === 0) return;

    const baseFontPx = Math.max(14, Math.round((h * (Number(cfg.sizePct) || 3.4)) / 100));
    const subFontPx = Math.max(12, Math.round(baseFontPx * 0.78));
    const fontFamily =
      '-apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang TC", "Noto Sans TC", "Microsoft JhengHei", sans-serif';

    ctx.save();
    ctx.textBaseline = 'top';

    const mainFont = `700 ${baseFontPx}px ${fontFamily}`;
    const subFont = `500 ${subFontPx}px ${fontFamily}`;

    ctx.font = mainFont;
    const mainW = ctx.measureText(lines[0]).width;
    let subW = 0;
    if (lines.length > 1) {
      ctx.font = subFont;
      subW = ctx.measureText(lines[1]).width;
    }

    const lineGap = lines.length > 1 ? Math.round(baseFontPx * 0.24) : 0;
    const textW = Math.max(mainW, subW);
    const textH =
      lines.length > 1
        ? Math.round(baseFontPx * 1.18 + lineGap + subFontPx * 1.18)
        : Math.round(baseFontPx * 1.22);

    const isShadowOnly = cfg.style === 'shadow';
    const padX = isShadowOnly ? Math.round(baseFontPx * 0.2) : Math.round(baseFontPx * 0.58);
    const padY = isShadowOnly ? Math.round(baseFontPx * 0.12) : Math.round(baseFontPx * 0.34);
    const boxW = Math.min(w * 0.94, textW + padX * 2);
    const boxH = textH + padY * 2;

    let anchorX = (w * (Number(cfg.xPct) || 4)) / 100;
    let anchorY = (h * (Number(cfg.yPct) || 93)) / 100;

    let boxX = anchorX;
    if (cfg.align === 'center') boxX = anchorX - boxW / 2;
    else if (cfg.align === 'right') boxX = anchorX - boxW;

    let boxY = anchorY;
    if (cfg.valign === 'middle') boxY = anchorY - boxH / 2;
    else if (cfg.valign === 'bottom') boxY = anchorY - boxH;

    const margin = Math.max(8, Math.round(Math.min(w, h) * 0.015));
    boxX = Math.max(margin, Math.min(w - boxW - margin, boxX));
    boxY = Math.max(margin, Math.min(h - boxH - margin, boxY));

    if (cfg.style === 'box') {
      const rad = Math.max(4, Math.round(baseFontPx * 0.24));
      fillRoundedRect(ctx, boxX, boxY, boxW, boxH, rad);
      ctx.fillStyle = 'rgba(14, 16, 20, 0.64)';
      ctx.fill();
      ctx.lineWidth = Math.max(1, Math.round(h / 720));
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.22)';
      ctx.stroke();
    } else if (cfg.style === 'cinema') {
      const rad = Math.max(2, Math.round(baseFontPx * 0.12));
      fillRoundedRect(ctx, boxX, boxY, boxW, boxH, rad);
      ctx.fillStyle = 'rgba(10, 12, 16, 0.78)';
      ctx.fill();
      const barW = Math.max(3, Math.round(baseFontPx * 0.12));
      ctx.fillStyle = '#F59E0B';
      ctx.fillRect(boxX, boxY, barW, boxH);
    }

    ctx.shadowColor = isShadowOnly ? 'rgba(0, 0, 0, 0.92)' : 'rgba(0, 0, 0, 0.55)';
    ctx.shadowBlur = isShadowOnly ? Math.round(baseFontPx * 0.35) : Math.round(baseFontPx * 0.12);
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = Math.max(1, Math.round(baseFontPx * 0.06));

    let textX = boxX + padX;
    ctx.textAlign = 'left';
    if (cfg.align === 'center') {
      textX = boxX + boxW / 2;
      ctx.textAlign = 'center';
    } else if (cfg.align === 'right') {
      textX = boxX + boxW - padX;
      ctx.textAlign = 'right';
    }

    ctx.font = mainFont;
    ctx.fillStyle = '#FFFFFF';
    ctx.fillText(lines[0], textX, boxY + padY, boxW - padX * 2);

    if (lines.length > 1) {
      ctx.font = subFont;
      ctx.fillStyle = 'rgba(243, 245, 249, 0.88)';
      ctx.fillText(
        lines[1],
        textX,
        boxY + padY + Math.round(baseFontPx * 1.18) + lineGap,
        boxW - padX * 2
      );
    }

    ctx.restore();
  }

  /* Pure-Browser Highlight Clip Export (Canvas + Web Audio + MediaRecorder) */
  function computeTargetDimensions(origW, origH, quality) {
    let w = origW;
    let h = origH;
    if (quality === '1080p') {
      const maxDim = Math.max(origW, origH);
      if (maxDim > 1920) {
        const scale = 1920 / maxDim;
        w = origW * scale;
        h = origH * scale;
      }
    } else if (quality === '720p') {
      const maxDim = Math.max(origW, origH);
      if (maxDim > 1280) {
        const scale = 1280 / maxDim;
        w = origW * scale;
        h = origH * scale;
      }
    }
    w = Math.max(2, Math.floor(w / 2) * 2);
    h = Math.max(2, Math.floor(h / 2) * 2);
    return { width: w, height: h };
  }

  function buildOutputFilename(origName, start, end, ext, muteAudio = false, speed = 1) {
    const rawName = String(origName || 'video');
    const dotIdx = rawName.lastIndexOf('.');
    const baseRaw = dotIdx > 0 ? rawName.slice(0, dotIdx) : rawName;
    const base =
      baseRaw
        .replace(/[\x00-\x1f\x7f]+/g, '')
        .replace(/[^\w.\-\u4e00-\u9fff]+/g, '_')
        .replace(/\.{2,}/g, '_')
        .replace(/^[._]+|[._]+$/g, '')
        .slice(0, 80) || 'video';
    const safeExt = String(ext || 'mp4')
      .replace(/[^a-zA-Z0-9]+/g, '')
      .toLowerCase() || 'mp4';
    const sTag = start.toFixed(2).replace(/\.?0+$/, (m) => (m === '.00' ? '' : m));
    const eTag = end.toFixed(2).replace(/\.?0+$/, (m) => (m === '.00' ? '' : m));
    const speedTag = speed && Math.abs(speed - 1) > 0.001 ? `_${speed}x` : '';
    const muteTag = muteAudio ? '_mute' : '';
    return `${base}_highlight_${sTag}s-${eTag}s${speedTag}${muteTag}.${safeExt}`;
  }

  function createSupportedRecorder(stream, bitrate, hasAudioTrack) {
    const profiles = detectRecorderProfiles(hasAudioTrack);
    let lastErr = null;
    for (const p of profiles) {
      try {
        const opts = { videoBitsPerSecond: bitrate };
        if (p.mimeType) opts.mimeType = p.mimeType;
        const rec = new MediaRecorder(stream, opts);
        return { recorder: rec, profile: p };
      } catch (err) {
        lastErr = err;
      }
    }
    if (lastErr) throw lastErr;
    throw new Error('瀏覽器無法建立 MediaRecorder 錄製器');
  }

  /* Pure-JS Zero-Dependency ISO BMFF MP4 Muxer (faststart: ftyp -> moov -> mdat) */
  function concatU8(arrays) {
    let total = 0;
    for (const a of arrays) total += a.length;
    const out = new Uint8Array(total);
    let off = 0;
    for (const a of arrays) {
      out.set(a, off);
      off += a.length;
    }
    return out;
  }

  function mp4Box(type, ...payloads) {
    let bodyLen = 0;
    for (const p of payloads) bodyLen += p.length;
    const out = new Uint8Array(8 + bodyLen);
    const dv = new DataView(out.buffer);
    dv.setUint32(0, 8 + bodyLen, false);
    out[4] = type.charCodeAt(0);
    out[5] = type.charCodeAt(1);
    out[6] = type.charCodeAt(2);
    out[7] = type.charCodeAt(3);
    let off = 8;
    for (const p of payloads) {
      out.set(p, off);
      off += p.length;
    }
    return out;
  }

  function mp4FullBox(type, version, flags, ...payloads) {
    const hdr = new Uint8Array(4);
    hdr[0] = version & 0xff;
    hdr[1] = (flags >>> 16) & 0xff;
    hdr[2] = (flags >>> 8) & 0xff;
    hdr[3] = flags & 0xff;
    return mp4Box(type, hdr, ...payloads);
  }

  function u32Bytes(n) {
    const b = new Uint8Array(4);
    new DataView(b.buffer).setUint32(0, n >>> 0, false);
    return b;
  }

  function asciiBytes(str) {
    const b = new Uint8Array(str.length);
    for (let i = 0; i < str.length; i++) b[i] = str.charCodeAt(i) & 0xff;
    return b;
  }

  function buildAudioSpecificConfig(sampleRate, channels) {
    const freqTable = [
      96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350,
    ];
    let freqIdx = freqTable.indexOf(sampleRate);
    if (freqIdx < 0) freqIdx = 3; // 48000 fallback
    const objType = 2; // AAC-LC
    const ch = Math.max(1, Math.min(7, channels));
    const b0 = ((objType & 0x1f) << 3) | ((freqIdx & 0x0e) >> 1);
    const b1 = ((freqIdx & 0x01) << 7) | ((ch & 0x0f) << 3);
    return new Uint8Array([b0, b1]);
  }

  function buildEsdsBox(ascBytes, bitrate = 192000) {
    const asc = ascBytes instanceof Uint8Array ? ascBytes : new Uint8Array(ascBytes);
    // DecoderSpecificInfo (tag 0x05)
    const dsi = new Uint8Array(2 + asc.length);
    dsi[0] = 0x05;
    dsi[1] = asc.length;
    dsi.set(asc, 2);

    // DecoderConfigDescriptor (tag 0x04)
    const dcdBodyLen = 13 + dsi.length;
    const dcd = new Uint8Array(2 + dcdBodyLen);
    const dcdView = new DataView(dcd.buffer);
    dcd[0] = 0x04;
    dcd[1] = dcdBodyLen;
    dcd[2] = 0x40; // MPEG-4 Audio
    dcd[3] = 0x15; // AudioStream (0x05 << 2) | 1
    dcd[4] = 0x00;
    dcd[5] = 0x18;
    dcd[6] = 0x00; // bufferSizeDB
    dcdView.setUint32(7, bitrate, false); // maxBitrate
    dcdView.setUint32(11, bitrate, false); // avgBitrate
    dcd.set(dsi, 15);

    // SLConfigDescriptor (tag 0x06)
    const sl = new Uint8Array([0x06, 0x01, 0x02]);

    // ES_Descriptor (tag 0x03)
    const esBodyLen = 3 + dcd.length + sl.length;
    const es = new Uint8Array(2 + esBodyLen);
    es[0] = 0x03;
    es[1] = esBodyLen;
    es[2] = 0x00;
    es[3] = 0x02; // ES_ID
    es[4] = 0x00; // flags
    es.set(dcd, 5);
    es.set(sl, 5 + dcd.length);

    return mp4FullBox('esds', 0, 0, es);
  }

  function buildSttsBox(deltas) {
    const runs = [];
    for (const d of deltas) {
      const safeDelta = Math.max(1, Math.round(d));
      if (runs.length > 0 && runs[runs.length - 1].delta === safeDelta) {
        runs[runs.length - 1].count++;
      } else {
        runs.push({ count: 1, delta: safeDelta });
      }
    }
    const body = new Uint8Array(4 + runs.length * 8);
    const dv = new DataView(body.buffer);
    dv.setUint32(0, runs.length, false);
    for (let i = 0; i < runs.length; i++) {
      dv.setUint32(4 + i * 8, runs[i].count, false);
      dv.setUint32(8 + i * 8, runs[i].delta, false);
    }
    return mp4FullBox('stts', 0, 0, body);
  }

  function buildStssBox(keyIndices1Based) {
    const body = new Uint8Array(4 + keyIndices1Based.length * 4);
    const dv = new DataView(body.buffer);
    dv.setUint32(0, keyIndices1Based.length, false);
    for (let i = 0; i < keyIndices1Based.length; i++) {
      dv.setUint32(4 + i * 4, keyIndices1Based[i], false);
    }
    return mp4FullBox('stss', 0, 0, body);
  }

  function buildStscSingleSampleBox() {
    const body = new Uint8Array(16);
    const dv = new DataView(body.buffer);
    dv.setUint32(0, 1, false); // entry count
    dv.setUint32(4, 1, false); // first_chunk
    dv.setUint32(8, 1, false); // samples_per_chunk
    dv.setUint32(12, 1, false); // sample_description_index
    return mp4FullBox('stsc', 0, 0, body);
  }

  function buildStszBox(sizes) {
    const body = new Uint8Array(8 + sizes.length * 4);
    const dv = new DataView(body.buffer);
    dv.setUint32(0, 0, false); // variable sample size
    dv.setUint32(4, sizes.length, false);
    for (let i = 0; i < sizes.length; i++) {
      dv.setUint32(8 + i * 4, sizes[i], false);
    }
    return mp4FullBox('stsz', 0, 0, body);
  }

  function buildStcoBox(offsets) {
    const body = new Uint8Array(4 + offsets.length * 4);
    const dv = new DataView(body.buffer);
    dv.setUint32(0, offsets.length, false);
    for (let i = 0; i < offsets.length; i++) {
      dv.setUint32(4 + i * 4, offsets[i] >>> 0, false);
    }
    return mp4FullBox('stco', 0, 0, body);
  }

  function buildDinfBox() {
    const urlBox = mp4FullBox('url ', 0, 1);
    const drefBody = concatU8([u32Bytes(1), urlBox]);
    return mp4Box('dinf', mp4FullBox('dref', 0, 0, drefBody));
  }

  function buildMatrixBytes() {
    const m = new Uint8Array(36);
    const dv = new DataView(m.buffer);
    dv.setUint32(0, 0x00010000, false);
    dv.setUint32(16, 0x00010000, false);
    dv.setUint32(32, 0x40000000, false);
    return m;
  }

  function buildMp4Bytes({
    width,
    height,
    videoTimescale = 90000,
    videoSamples, // [{ data: Uint8Array, durationTicks: number, isKey: boolean }]
    avcC, // Uint8Array
    audioSamples = [], // [{ data: Uint8Array, durationTicks: number }]
    audioSampleRate = 48000,
    audioChannels = 2,
    audioSpecificConfig = null,
    audioBitrate = 192000,
  }) {
    const ftyp = mp4Box(
      'ftyp',
      asciiBytes('isom'),
      u32Bytes(0x00000200),
      asciiBytes('isomiso2avc1mp41')
    );

    const hasAudio = audioSamples.length > 0;
    const videoDurationTicks = videoSamples.reduce((s, x) => s + x.durationTicks, 0);
    const videoDurationMs = Math.max(1, Math.round((videoDurationTicks / videoTimescale) * 1000));
    const audioDurationTicks = audioSamples.reduce((s, x) => s + x.durationTicks, 0);
    const audioDurationMs = hasAudio
      ? Math.max(1, Math.round((audioDurationTicks / audioSampleRate) * 1000))
      : 0;
    const movieDurationMs = Math.max(videoDurationMs, audioDurationMs);

    const buildMoov = (videoOffsets, audioOffsets) => {
      // mvhd (version 0)
      const mvhdBody = new Uint8Array(96);
      const mv = new DataView(mvhdBody.buffer);
      mv.setUint32(8, 1000, false); // timescale = 1000
      mv.setUint32(12, movieDurationMs, false);
      mv.setUint32(16, 0x00010000, false); // rate 1.0
      mv.setUint16(20, 0x0100, false); // volume 1.0
      mvhdBody.set(buildMatrixBytes(), 32);
      mv.setUint32(92, hasAudio ? 3 : 2, false); // next_track_ID
      const mvhd = mp4FullBox('mvhd', 0, 0, mvhdBody);

      // Video track
      const vtkhdBody = new Uint8Array(80);
      const vtv = new DataView(vtkhdBody.buffer);
      vtv.setUint32(8, 1, false); // track_ID = 1
      vtv.setUint32(16, videoDurationMs, false);
      vtkhdBody.set(buildMatrixBytes(), 36);
      vtv.setUint32(72, (width & 0xffff) << 16, false);
      vtv.setUint32(76, (height & 0xffff) << 16, false);
      const vtkhd = mp4FullBox('tkhd', 0, 3, vtkhdBody);

      const vmdhdBody = new Uint8Array(20);
      const vmv = new DataView(vmdhdBody.buffer);
      vmv.setUint32(8, videoTimescale, false);
      vmv.setUint32(12, videoDurationTicks, false);
      vmv.setUint16(16, 0x55c4, false); // und
      const vmdhd = mp4FullBox('mdhd', 0, 0, vmdhdBody);

      const vhdlr = mp4FullBox(
        'hdlr',
        0,
        0,
        u32Bytes(0),
        asciiBytes('vide'),
        new Uint8Array(12),
        asciiBytes('VideoHandler\0')
      );

      const vmhd = mp4FullBox('vmhd', 0, 1, new Uint8Array(8));

      // avc1 visual sample entry
      const avc1Header = new Uint8Array(78);
      const a1v = new DataView(avc1Header.buffer);
      a1v.setUint16(6, 1, false); // data_reference_index
      a1v.setUint16(24, width, false);
      a1v.setUint16(26, height, false);
      a1v.setUint32(28, 0x00480000, false); // 72 dpi
      a1v.setUint32(32, 0x00480000, false); // 72 dpi
      a1v.setUint16(40, 1, false); // frame_count
      a1v.setUint16(74, 0x0018, false); // depth 24
      a1v.setInt16(76, -1, false); // pre_defined

      const colrBody = new Uint8Array(11);
      colrBody.set(asciiBytes('nclx'), 0);
      const colrView = new DataView(colrBody.buffer);
      colrView.setUint16(4, 1, false); // bt709 primaries
      colrView.setUint16(6, 1, false); // bt709 transfer
      colrView.setUint16(8, 1, false); // bt709 matrix
      colrBody[10] = 0; // limited range
      const colrBox = mp4Box('colr', colrBody);

      const avcCBox = mp4Box('avcC', avcC instanceof Uint8Array ? avcC : new Uint8Array(avcC));
      const avc1Box = mp4Box('avc1', avc1Header, avcCBox, colrBox);
      const vstsd = mp4FullBox('stsd', 0, 0, u32Bytes(1), avc1Box);

      const keyIndices = [];
      for (let i = 0; i < videoSamples.length; i++) {
        if (videoSamples[i].isKey) keyIndices.push(i + 1);
      }
      if (keyIndices.length === 0) keyIndices.push(1);

      const vstbl = mp4Box(
        'stbl',
        vstsd,
        buildSttsBox(videoSamples.map((s) => s.durationTicks)),
        buildStssBox(keyIndices),
        buildStscSingleSampleBox(),
        buildStszBox(videoSamples.map((s) => s.data.length)),
        buildStcoBox(videoOffsets)
      );
      const vtrak = mp4Box(
        'trak',
        vtkhd,
        mp4Box('mdia', vmdhd, vhdlr, mp4Box('minf', vmhd, buildDinfBox(), vstbl))
      );

      if (!hasAudio) {
        return mp4Box('moov', mvhd, vtrak);
      }

      // Audio track
      const atkhdBody = new Uint8Array(80);
      const atv = new DataView(atkhdBody.buffer);
      atv.setUint32(8, 2, false); // track_ID = 2
      atv.setUint32(16, audioDurationMs, false);
      atv.setUint16(32, 0x0100, false); // volume 1.0
      atkhdBody.set(buildMatrixBytes(), 36);
      const atkhd = mp4FullBox('tkhd', 0, 3, atkhdBody);

      const amdhdBody = new Uint8Array(20);
      const amv = new DataView(amdhdBody.buffer);
      amv.setUint32(8, audioSampleRate, false);
      amv.setUint32(12, audioDurationTicks, false);
      amv.setUint16(16, 0x55c4, false);
      const amdhd = mp4FullBox('mdhd', 0, 0, amdhdBody);

      const ahdlr = mp4FullBox(
        'hdlr',
        0,
        0,
        u32Bytes(0),
        asciiBytes('soun'),
        new Uint8Array(12),
        asciiBytes('SoundHandler\0')
      );
      const smhd = mp4FullBox('smhd', 0, 0, new Uint8Array(4));

      const mp4aHeader = new Uint8Array(28);
      const m4v = new DataView(mp4aHeader.buffer);
      m4v.setUint16(6, 1, false); // data_reference_index
      m4v.setUint16(16, audioChannels, false);
      m4v.setUint16(18, 16, false); // sampleSize
      m4v.setUint32(24, (audioSampleRate & 0xffff) << 16, false);

      const asc =
        audioSpecificConfig && audioSpecificConfig.length > 0
          ? audioSpecificConfig
          : buildAudioSpecificConfig(audioSampleRate, audioChannels);
      const esdsBox = buildEsdsBox(asc, audioBitrate);
      const mp4aBox = mp4Box('mp4a', mp4aHeader, esdsBox);
      const astsd = mp4FullBox('stsd', 0, 0, u32Bytes(1), mp4aBox);

      const astbl = mp4Box(
        'stbl',
        astsd,
        buildSttsBox(audioSamples.map((s) => s.durationTicks)),
        buildStscSingleSampleBox(),
        buildStszBox(audioSamples.map((s) => s.data.length)),
        buildStcoBox(audioOffsets)
      );
      const atrak = mp4Box(
        'trak',
        atkhd,
        mp4Box('mdia', amdhd, ahdlr, mp4Box('minf', smhd, buildDinfBox(), astbl))
      );
      return mp4Box('moov', mvhd, vtrak, atrak);
    };

    // Pass 1: measure moov size with zero offsets
    const placeholderMoov = buildMoov(
      new Array(videoSamples.length).fill(0),
      new Array(audioSamples.length).fill(0)
    );
    const mdatDataStart = ftyp.length + placeholderMoov.length + 8;

    let cursor = mdatDataStart;
    const videoOffsets = new Array(videoSamples.length);
    for (let i = 0; i < videoSamples.length; i++) {
      videoOffsets[i] = cursor;
      cursor += videoSamples[i].data.length;
    }
    const audioOffsets = new Array(audioSamples.length);
    for (let i = 0; i < audioSamples.length; i++) {
      audioOffsets[i] = cursor;
      cursor += audioSamples[i].data.length;
    }

    // Pass 2: build final moov with exact mdat byte offsets
    const finalMoov = buildMoov(videoOffsets, audioOffsets);
    const mdatChunks = [
      ...videoSamples.map((s) => s.data),
      ...audioSamples.map((s) => s.data),
    ];
    const mdat = mp4Box('mdat', ...mdatChunks);
    return concatU8([ftyp, finalMoov, mdat]);
  }

  async function pickVideoEncoderConfig(width, height, bitrate, framerate) {
    const mbPerFrame = Math.ceil(width / 16) * Math.ceil(height / 16);
    const mbPerSec = mbPerFrame * Math.max(24, framerate || 30);

    let codecs;
    if (mbPerSec > 983040 || width > 3840 || height > 2160) {
      // Level 5.2 (4K @ 60fps / 1080p @ 120fps+)
      codecs = ['avc1.640034', 'avc1.4d0034', 'avc1.42e034', 'avc1.640033'];
    } else if (mbPerSec > 522240 || width > 2048 || height > 1088) {
      // Level 5.1 (4K @ 30fps / 1440p @ 60fps)
      codecs = ['avc1.640033', 'avc1.4d0033', 'avc1.42e033', 'avc1.64002a'];
    } else if (mbPerSec > 245760 || framerate > 32) {
      // Level 4.2 (1080p @ 60fps)
      codecs = ['avc1.64002a', 'avc1.4d002a', 'avc1.42e02a', 'avc1.640033'];
    } else {
      // Level 4.0 (1080p @ 30fps or below)
      codecs = ['avc1.640028', 'avc1.4d0028', 'avc1.42e028', 'avc1.42001f'];
    }

    const hwModes = ['prefer-hardware', 'no-preference'];
    const latencyModes = ['realtime', undefined];

    for (const latencyMode of latencyModes) {
      for (const hardwareAcceleration of hwModes) {
        for (const codec of codecs) {
          const cfg = {
            codec,
            width,
            height,
            bitrate,
            framerate,
            hardwareAcceleration,
            avc: { format: 'avc' },
          };
          if (latencyMode) cfg.latencyMode = latencyMode;
          try {
            const res = await VideoEncoder.isConfigSupported(cfg);
            if (res && res.supported) {
              return { ...cfg, ...(res.config || {}), avc: { format: 'avc' } };
            }
          } catch {
            /* try next codec */
          }
        }
      }
    }
    return null;
  }

  async function encodeAudioSliceAac(file, startSec, endSec, useFade, speed = 1) {
    if (typeof window.AudioEncoder !== 'function' || typeof window.AudioData !== 'function') {
      return null;
    }
    if (file.size > MAX_AUDIO_DECODE_BYTES) return null;
    const ctx = ensureAudioContext();
    if (!ctx) return null;

    let audioBuf;
    try {
      const raw = await file.arrayBuffer();
      audioBuf = await Promise.race([
        ctx.decodeAudioData(raw),
        new Promise((_, reject) => setTimeout(() => reject(new Error('audio decode timeout')), 5000)),
      ]);
    } catch {
      return null;
    }

    const sr = audioBuf.sampleRate;
    const channels = Math.min(2, audioBuf.numberOfChannels);
    if (channels === 0 || audioBuf.length === 0) return null;

    const safeSpeed = Math.max(0.1, Math.min(2, Number(speed) || 1));
    const startSample = Math.max(0, Math.min(audioBuf.length - 1, Math.floor(startSec * sr)));
    const endSample = Math.max(
      startSample + 256,
      Math.min(audioBuf.length, Math.ceil(endSec * sr))
    );
    const srcSpan = endSample - startSample;
    const totalOutSamples = Math.round(srcSpan / safeSpeed);
    if (totalOutSamples < 512) return null;

    const cfg = {
      codec: 'mp4a.40.2',
      sampleRate: sr,
      numberOfChannels: channels,
      bitrate: 192000,
    };
    try {
      const support = await AudioEncoder.isConfigSupported(cfg);
      if (!support || !support.supported) return null;
    } catch {
      return null;
    }

    const audioSamples = [];
    let ascBytes = null;
    let encError = null;

    const encoder = new AudioEncoder({
      output: (chunk, meta) => {
        if (!ascBytes && meta?.decoderConfig?.description) {
          const desc = meta.decoderConfig.description;
          ascBytes =
            desc instanceof Uint8Array
              ? new Uint8Array(desc)
              : new Uint8Array(desc.buffer || desc);
        }
        const data = new Uint8Array(chunk.byteLength);
        chunk.copyTo(data);
        audioSamples.push({ data, durationTicks: 1024 });
      },
      error: (err) => {
        encError = err;
      },
    });

    encoder.configure(cfg);

    const fadeSamples = useFade
      ? Math.min(Math.floor(0.25 * sr), Math.floor(totalOutSamples / 3))
      : 0;
    const frameSize = 1024;
    const srcChannels = [];
    for (let c = 0; c < channels; c++) {
      srcChannels.push(audioBuf.getChannelData(c));
    }

    for (let offset = 0; offset < totalOutSamples; offset += frameSize) {
      if (encError) break;
      const count = Math.min(frameSize, totalOutSamples - offset);
      const planar = new Float32Array(count * channels);
      for (let c = 0; c < channels; c++) {
        const src = srcChannels[c];
        const chBase = c * count;
        for (let i = 0; i < count; i++) {
          const outIdx = offset + i;
          let sample = 0;
          if (Math.abs(safeSpeed - 1) < 0.001) {
            sample = src[startSample + outIdx] || 0;
          } else {
            const fPos = startSample + outIdx * safeSpeed;
            const i0 = Math.min(audioBuf.length - 1, Math.floor(fPos));
            const i1 = Math.min(audioBuf.length - 1, i0 + 1);
            const frac = fPos - i0;
            sample = (src[i0] || 0) * (1 - frac) + (src[i1] || 0) * frac;
          }
          if (fadeSamples > 0) {
            if (outIdx < fadeSamples) {
              sample *= outIdx / fadeSamples;
            } else if (outIdx > totalOutSamples - fadeSamples) {
              sample *= Math.max(0, (totalOutSamples - outIdx) / fadeSamples);
            }
          }
          planar[chBase + i] = sample;
        }
      }
      const audioData = new AudioData({
        format: 'f32-planar',
        sampleRate: sr,
        numberOfFrames: count,
        numberOfChannels: channels,
        timestamp: Math.round((offset / sr) * 1000000),
        data: planar,
      });
      encoder.encode(audioData);
      audioData.close();
    }

    await encoder.flush();
    encoder.close();
    if (encError || audioSamples.length === 0) return null;

    return {
      audioSamples,
      audioSampleRate: sr,
      audioChannels: channels,
      audioSpecificConfig: ascBytes || buildAudioSpecificConfig(sr, channels),
      audioBitrate: 192000,
    };
  }

  async function exportWithWebCodecs(video, opts, onProgress) {
    if (
      typeof window.VideoEncoder !== 'function' ||
      typeof window.VideoFrame !== 'function'
    ) {
      throw new Error('WebCodecs 不可用');
    }

    const { start, duration, quality, fade, muteAudio = false, speed = 1 } = opts;
    const safeSpeed = Math.max(0.1, Math.min(2, Number(speed) || 1));
    const end = round2(Math.min(video.meta.duration, start + duration));
    const sourceDuration = Math.max(0.1, round2(end - start));
    const outputDuration = Math.max(0.25, round2(sourceDuration / safeSpeed));
    const dims = computeTargetDimensions(video.meta.width, video.meta.height, quality);
    const pixels = dims.width * dims.height;
    const sourceFps = video.meta.fps || 30;
    const outFpsInfo = computeEffectiveOutputFps(sourceFps, safeSpeed);
    const targetFps = outFpsInfo.fps;
    const displayFps = outFpsInfo.displayFps;
    const exactTicks360k = outFpsInfo.ticks360k;
    const fpsBitrateScale = Math.max(1, Math.min(2.2, targetFps / 30));
    const baseBitrate =
      pixels >= 1920 * 1080 ? 12000000 : pixels >= 1280 * 720 ? 7000000 : 4000000;
    const bitrate = Math.round(baseBitrate * fpsBitrateScale);
    const useFade = Boolean(fade) && outputDuration >= 1.0;

    const encCfg = await pickVideoEncoderConfig(
      dims.width,
      dims.height,
      bitrate,
      Math.round(targetFps * 100) / 100
    );
    if (!encCfg) {
      throw new Error('找不到支援的 H.264 硬體編碼設定');
    }

    const recVideo = createHiddenVideoEl(true);

    const canvas = document.createElement('canvas');
    canvas.width = dims.width;
    canvas.height = dims.height;
    const ctx = canvas.getContext('2d', { alpha: false });

    const rawVideoChunks = [];
    let avcC = null;
    let encErr = null;

    const videoEncoder = new VideoEncoder({
      output: (chunk, meta) => {
        if (!avcC && meta?.decoderConfig?.description) {
          const desc = meta.decoderConfig.description;
          avcC =
            desc instanceof Uint8Array
              ? new Uint8Array(desc)
              : new Uint8Array(desc.buffer || desc);
        }
        const data = new Uint8Array(chunk.byteLength);
        chunk.copyTo(data);
        rawVideoChunks.push({
          data,
          timestampUs: chunk.timestamp,
          isKey: chunk.type === 'key',
        });
      },
      error: (err) => {
        encErr = err;
      },
    });

    try {
      videoEncoder.configure(encCfg);
      // Adaptive slow-down keeps decode <= ~16fps wall-clock (handles 30/60/120/240fps without drops)
      const minDecodeRate = IS_IOS ? (sourceFps <= 35 ? 0.5 : 0.25) : 0.0625;
      const decodeRate = opts.forceSlowDecodeRate
        ? opts.forceSlowDecodeRate
        : Math.max(
            minDecodeRate,
            Math.min(sourceDuration <= 6 ? 0.5 : 0.7, Math.round((16 / sourceFps) * 160) / 160)
          );

      const keyInterval = Math.max(15, Math.round(targetFps));
      // When sourceFps * speed > capped output FPS (e.g. 240fps played at 1x -> 60fps), subsample evenly
      const effectiveSrcFpsNeeded = targetFps / safeSpeed;
      const minSourceGapSec =
        sourceFps > effectiveSrcFpsNeeded * 1.15
          ? (1 / effectiveSrcFpsNeeded) * 0.85
          : Math.min(0.002, (1 / sourceFps) * 0.45);
      let firstMediaTime = null;
      let lastMediaTime = -1;
      let frameCount = 0;
      let lastPct = -1;
      let lastProgressTs = 0;

      const encodeSourceFrame = (source, mediaTime, rotation = 0) => {
        if (encErr) return;
        if (firstMediaTime === null) firstMediaTime = mediaTime;
        const relSrcSec = Math.max(0, mediaTime - firstMediaTime);
        const relOutSec = relSrcSec / safeSpeed;
        const tsUs = Math.round(relOutSec * 1000000);

        if (useFade) {
          ctx.fillStyle = '#000000';
          ctx.fillRect(0, 0, dims.width, dims.height);
          let alpha = 1.0;
          if (relOutSec < 0.25) alpha = Math.max(0, relOutSec / 0.25);
          else if (relOutSec > outputDuration - 0.25)
            alpha = Math.max(0, (outputDuration - relOutSec) / 0.25);
          ctx.globalAlpha = alpha;
          if (rotation !== null) {
            drawRotatedFrameContain(ctx, source, rotation, dims.width, dims.height);
          } else {
            ctx.drawImage(source, 0, 0, dims.width, dims.height);
          }
          if (opts.subtitle) {
            drawSubtitleOverlay(ctx, dims.width, dims.height, video, opts.subtitle);
          }
          ctx.globalAlpha = 1.0;
        } else {
          if (rotation !== null) {
            drawRotatedFrameContain(ctx, source, rotation, dims.width, dims.height);
          } else {
            ctx.drawImage(source, 0, 0, dims.width, dims.height);
          }
          if (opts.subtitle) {
            drawSubtitleOverlay(ctx, dims.width, dims.height, video, opts.subtitle);
          }
        }

        const vf = new VideoFrame(canvas, { timestamp: tsUs });
        const keyFrame = frameCount === 0 || frameCount % keyInterval === 0;
        videoEncoder.encode(vf, { keyFrame });
        vf.close();
        frameCount++;
        lastMediaTime = mediaTime;

        const nowTs = performance.now();
        const pct = Math.max(0, Math.min(92, Math.round((relSrcSec / sourceDuration) * 92)));
        if (pct !== lastPct && (pct - lastPct >= 5 || nowTs - lastProgressTs >= 180)) {
          lastPct = pct;
          lastProgressTs = nowTs;
          onProgress(pct);
        }
      };

      const encodeCurrentFrame = (mediaTime) => encodeSourceFrame(recVideo, mediaTime, null);

      let htmlDecodeFailed = Boolean(video.useWebCodecsDecode);
      if (!htmlDecodeFailed) {
        try {
          const { promise: readyPromise, triggerInitialLoad } = createVideoReadyWaiter(
            recVideo,
            IS_MOBILE ? 5000 : PROBE_TIMEOUT_MS,
            '無法載入影片進行編碼',
            '載入影片串流逾時'
          );
          attachAndLoadVideo(recVideo, {
            url: video.objectUrl,
            mime: inferVideoMime(video.file),
            useSourceTag: IS_IOS,
          });
          triggerInitialLoad();
          await readyPromise;
        await seekVideo(recVideo, start, 6000);
        recVideo.playbackRate = decodeRate;

        await new Promise((resolve, reject) => {
          let done = false;
          let rvfcId = null;
          let rafId = null;
          let safetyTimer = null;

          const finish = () => {
            if (done) return;
            done = true;
            if (rvfcId !== null && typeof recVideo.cancelVideoFrameCallback === 'function') {
              recVideo.cancelVideoFrameCallback(rvfcId);
            }
            if (rafId !== null) cancelAnimationFrame(rafId);
            if (safetyTimer !== null) clearTimeout(safetyTimer);
            recVideo.pause();
            resolve();
          };

          const step = (_now, metadata) => {
            if (done) return;
            if (encErr) {
              finish();
              return;
            }
            const mt =
              metadata && typeof metadata.mediaTime === 'number'
                ? metadata.mediaTime
                : recVideo.currentTime;

            if (mt >= start - 0.02 && (lastMediaTime < 0 || mt - lastMediaTime >= minSourceGapSec)) {
              if (mt <= end + 0.008) {
                encodeCurrentFrame(mt);
              }
            }

            if (mt >= end - 0.004 || recVideo.ended) {
              finish();
              return;
            }

            if (typeof recVideo.requestVideoFrameCallback === 'function') {
              rvfcId = recVideo.requestVideoFrameCallback(step);
            } else {
              rafId = requestAnimationFrame(() => step(performance.now(), null));
            }
          };

          recVideo.addEventListener('ended', finish, { once: true });
          const maxWallMs = Math.ceil((sourceDuration / decodeRate + 5.0) * 1000);
          safetyTimer = setTimeout(finish, maxWallMs);

          recVideo
            .play()
            .then(() => {
              if (typeof recVideo.requestVideoFrameCallback === 'function') {
                rvfcId = recVideo.requestVideoFrameCallback(step);
              } else {
                rafId = requestAnimationFrame(() => step(performance.now(), null));
              }
            })
            .catch((err) => {
              done = true;
              clearTimeout(safetyTimer);
              reject(err);
            });
        });
      } catch (htmlErr) {
        if (frameCount < 2) {
          htmlDecodeFailed = true;
          console.warn('[WebCodecs export HTML5 decode failed, trying VideoDecoder]', htmlErr);
        } else {
          throw htmlErr;
        }
      }
      }

      if (htmlDecodeFailed || frameCount < 2) {
        const arrBuf = await video.file.arrayBuffer();
        const u8 = new Uint8Array(arrBuf);
        const wcTrack = parseMp4VideoTrackForWebCodecs(u8);
        if (!wcTrack) throw new Error('無法以 WebCodecs 解碼影片');
        const rangeIndices = collectSampleIndicesForRange(wcTrack.samples, start, end);
        await decodeSamplesWithWebCodecs(u8, wcTrack, rangeIndices, (frame) => {
          const mt = frame.timestamp / 1000000;
          if (mt >= start - 0.02 && mt <= end + 0.008) {
            if (lastMediaTime < 0 || mt - lastMediaTime >= minSourceGapSec) {
              encodeSourceFrame(frame, mt, wcTrack.rotation);
            }
          }
        });
      }

      await videoEncoder.flush();
      if (encErr) throw encErr;
      if (rawVideoChunks.length < 2 || !avcC) {
        throw new Error('WebCodecs 輸出影格不足或缺少 avcC');
      }

      // Lock frame durations in 360000 timescale (exact integer for 23.976/24/25/29.97/30/50/59.94/60fps)
      const videoTimescale = 360000;
      const nominalFrameUs = 1000000 / targetFps;
      const videoSamples = rawVideoChunks.map((chunk, i) => {
        let durationTicks = exactTicks360k;
        if (i < rawVideoChunks.length - 1) {
          const diffUs = rawVideoChunks[i + 1].timestampUs - chunk.timestampUs;
          if (diffUs > nominalFrameUs * 1.35) {
            durationTicks = Math.max(1, Math.round((diffUs / 1000000) * videoTimescale));
          }
        }
        return {
          data: chunk.data,
          durationTicks,
          isKey: chunk.isKey,
        };
      });

      let audioTrack = null;
      if (!muteAudio) {
        onProgress(95);
        const actualStart = firstMediaTime !== null ? firstMediaTime : start;
        const actualEnd = Math.max(
          actualStart + 0.1,
          lastMediaTime > actualStart ? lastMediaTime + 1 / sourceFps : end
        );
        audioTrack = await encodeAudioSliceAac(
          video.file,
          actualStart,
          actualEnd,
          useFade,
          safeSpeed
        );
      }

      const mp4Bytes = buildMp4Bytes({
        width: dims.width,
        height: dims.height,
        videoTimescale,
        videoSamples,
        avcC,
        audioSamples: audioTrack ? audioTrack.audioSamples : [],
        audioSampleRate: audioTrack ? audioTrack.audioSampleRate : 48000,
        audioChannels: audioTrack ? audioTrack.audioChannels : 2,
        audioSpecificConfig: audioTrack ? audioTrack.audioSpecificConfig : null,
        audioBitrate: audioTrack ? audioTrack.audioBitrate : 192000,
      });

      onProgress(100);
      const blob = new Blob([mp4Bytes], { type: 'video/mp4' });
      const actualDur = round2(
        videoSamples.reduce((s, x) => s + x.durationTicks, 0) / videoTimescale
      );
      const filename = buildOutputFilename(
        video.name,
        start,
        end,
        'mp4',
        muteAudio,
        safeSpeed
      );
      const url = URL.createObjectURL(blob);

      return {
        blob,
        url,
        filename,
        sizeBytes: blob.size,
        start: round2(start),
        end,
        duration: sourceDuration,
        outputDuration: actualDur || outputDuration,
        speed: safeSpeed,
        fps: displayFps,
        frameCount: videoSamples.length,
        expectedFrames: Math.max(1, Math.round(outputDuration * targetFps)),
        muted: Boolean(muteAudio),
        subtitleSig: getSubtitleSignature(video, opts.subtitle),
        ext: 'mp4',
        mimeType: 'video/mp4',
        exportedAt: new Date().toISOString(),
      };
    } finally {
      try {
        if (videoEncoder.state !== 'closed') videoEncoder.close();
      } catch {
        /* ignore */
      }
      destroyHiddenVideoEl(recVideo);
    }
  }

  async function exportWithMediaRecorder(video, opts, onProgress) {
    const { start, duration, quality, fade, muteAudio = false, speed = 1 } = opts;
    const safeSpeed = Math.max(0.1, Math.min(2, Number(speed) || 1));
    const end = round2(Math.min(video.meta.duration, start + duration));
    const clipDuration = Math.max(0.1, round2(end - start));
    const outDur = Math.max(0.25, round2(clipDuration / safeSpeed));
    const dims = computeTargetDimensions(video.meta.width, video.meta.height, quality);
    const pixels = dims.width * dims.height;
    const bitrate =
      pixels >= 1920 * 1080 ? 12000000 : pixels >= 1280 * 720 ? 7000000 : 4000000;
    const useFade = Boolean(fade) && outDur >= 1.0;

    const recVideo = createHiddenVideoEl(Boolean(muteAudio));
    recVideo.playbackRate = safeSpeed;
    let active = true;
    let safetyTimer = null;
    let stream = null;
    let canvasStream = null;
    let sourceNode = null;
    let gainNode = null;
    let destNode = null;

    try {
      const { promise: readyPromise, triggerInitialLoad } = createVideoReadyWaiter(
        recVideo,
        PROBE_TIMEOUT_MS,
        '無法載入影片進行輸出',
        '載入輸出串流逾時'
      );
      attachAndLoadVideo(recVideo, {
        url: video.objectUrl,
        mime: inferVideoMime(video.file),
        useSourceTag: IS_IOS,
      });
      triggerInitialLoad();
      await readyPromise;

      await seekVideo(recVideo, start, 6000);

      const canvas = document.createElement('canvas');
      canvas.width = dims.width;
      canvas.height = dims.height;
      const ctx = canvas.getContext('2d', { alpha: false, desynchronized: true });

      ctx.fillStyle = '#000000';
      ctx.fillRect(0, 0, dims.width, dims.height);
      ctx.drawImage(recVideo, 0, 0, dims.width, dims.height);
      if (opts.subtitle) {
        drawSubtitleOverlay(ctx, dims.width, dims.height, video, opts.subtitle);
      }

      canvasStream = canvas.captureStream(0);
      let canvasVideoTrack = canvasStream.getVideoTracks()[0];
      if (!canvasVideoTrack || typeof canvasVideoTrack.requestFrame !== 'function') {
        for (const t of canvasStream.getTracks()) t.stop();
        const captureFps = Math.min(IS_MOBILE ? 30 : 60, Math.max(15, Math.round(video.meta.fps || 30)));
        canvasStream = canvas.captureStream(captureFps);
        canvasVideoTrack = canvasStream.getVideoTracks()[0] || null;
      }
      let combinedTracks = [...canvasStream.getVideoTracks()];

      const audioCtx = muteAudio ? null : ensureAudioContext();
      let hasAudioTrack = false;

      if (!muteAudio && audioCtx) {
        try {
          sourceNode = audioCtx.createMediaElementSource(recVideo);
          gainNode = audioCtx.createGain();
          destNode = audioCtx.createMediaStreamDestination();
          sourceNode.connect(gainNode);
          gainNode.connect(destNode);
          const audioTracks = destNode.stream.getAudioTracks();
          if (audioTracks.length > 0) {
            combinedTracks = [...combinedTracks, ...audioTracks];
            hasAudioTrack = true;
          }
        } catch {
          hasAudioTrack = false;
        }
      }

      stream = new MediaStream(combinedTracks);
      const { recorder, profile } = createSupportedRecorder(stream, bitrate, hasAudioTrack);
      const chunks = [];

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) {
          chunks.push(ev.data);
        }
      };

      if (gainNode && audioCtx) {
        const now = audioCtx.currentTime;
        if (useFade) {
          gainNode.gain.setValueAtTime(0.001, now);
          gainNode.gain.linearRampToValueAtTime(1.0, now + 0.25);
          gainNode.gain.setValueAtTime(1.0, now + Math.max(0.25, clipDuration - 0.25));
          gainNode.gain.linearRampToValueAtTime(0.001, now + clipDuration);
        } else {
          gainNode.gain.setValueAtTime(1.0, now);
        }
      }

      const stopPromise = new Promise((resolve, reject) => {
        recorder.onstop = () => resolve();
        recorder.onerror = (ev) => reject(ev?.error || new Error('錄製過程發生錯誤'));
      });

      let rvfcHandle = null;
      let rafHandle = null;
      let lastPct = -1;
      let lastProgressTs = 0;

      const finishRecording = () => {
        if (!active) return;
        active = false;
        if (rvfcHandle !== null && typeof recVideo.cancelVideoFrameCallback === 'function') {
          recVideo.cancelVideoFrameCallback(rvfcHandle);
        }
        if (rafHandle !== null) cancelAnimationFrame(rafHandle);
        if (safetyTimer !== null) clearTimeout(safetyTimer);
        recVideo.pause();
        if (recorder.state !== 'inactive') {
          try {
            recorder.stop();
          } catch {
            /* ignore */
          }
        }
      };

      const drawFrame = () => {
        if (!active) return;
        const cur = recVideo.currentTime;
        const elapsed = Math.max(0, cur - start);
        const pct = Math.max(0, Math.min(99, Math.round((elapsed / clipDuration) * 100)));
        const nowTs = performance.now();
        if (pct !== lastPct && (pct - lastPct >= 5 || nowTs - lastProgressTs >= 180)) {
          lastPct = pct;
          lastProgressTs = nowTs;
          onProgress(pct);
        }

        if (useFade) {
          ctx.fillStyle = '#000000';
          ctx.fillRect(0, 0, dims.width, dims.height);
          let alpha = 1.0;
          if (elapsed < 0.25) alpha = Math.max(0, elapsed / 0.25);
          else if (elapsed > clipDuration - 0.25)
            alpha = Math.max(0, (clipDuration - elapsed) / 0.25);
          ctx.globalAlpha = alpha;
          ctx.drawImage(recVideo, 0, 0, dims.width, dims.height);
          if (opts.subtitle) {
            drawSubtitleOverlay(ctx, dims.width, dims.height, video, opts.subtitle);
          }
          ctx.globalAlpha = 1.0;
        } else {
          ctx.drawImage(recVideo, 0, 0, dims.width, dims.height);
          if (opts.subtitle) {
            drawSubtitleOverlay(ctx, dims.width, dims.height, video, opts.subtitle);
          }
        }
        if (canvasVideoTrack && typeof canvasVideoTrack.requestFrame === 'function') {
          canvasVideoTrack.requestFrame();
        }

        if (cur >= end - 0.015 || recVideo.ended) {
          finishRecording();
          return;
        }

        if (typeof recVideo.requestVideoFrameCallback === 'function') {
          rvfcHandle = recVideo.requestVideoFrameCallback(drawFrame);
        } else {
          rafHandle = requestAnimationFrame(drawFrame);
        }
      };

      if (IS_IOS) recorder.start(250);
      else recorder.start();
      if (canvasVideoTrack && typeof canvasVideoTrack.requestFrame === 'function') {
        canvasVideoTrack.requestFrame();
      }
      recVideo.addEventListener('ended', finishRecording, { once: true });
      safetyTimer = setTimeout(finishRecording, (outDur + 3.5) * 1000);

      recVideo.playbackRate = safeSpeed;
      try {
        await recVideo.play();
      } catch (playErr) {
        // Fallback to muted playback if iOS blocks unmuted autoplay after async steps
        if (!recVideo.muted) {
          recVideo.muted = true;
          recVideo.defaultMuted = true;
          recVideo.setAttribute('muted', '');
          await recVideo.play();
        } else {
          throw playErr;
        }
      }
      if (typeof recVideo.requestVideoFrameCallback === 'function') {
        rvfcHandle = recVideo.requestVideoFrameCallback(drawFrame);
      } else {
        rafHandle = requestAnimationFrame(drawFrame);
      }

      await stopPromise;
      onProgress(100);

      const finalMime = recorder.mimeType || profile.mimeType || 'video/webm';
      const ext = finalMime.includes('mp4') ? 'mp4' : 'webm';
      const blob = new Blob(chunks, { type: finalMime });
      if (blob.size === 0) {
        throw new Error('輸出檔案大小為 0，請確認分頁保持在前景');
      }

      const filename = buildOutputFilename(video.name, start, end, ext, muteAudio, safeSpeed);
      const url = URL.createObjectURL(blob);
      return {
        blob,
        url,
        filename,
        sizeBytes: blob.size,
        start: round2(start),
        end,
        duration: clipDuration,
        outputDuration: outDur,
        speed: safeSpeed,
        muted: Boolean(muteAudio),
        subtitleSig: getSubtitleSignature(video, opts.subtitle),
        ext,
        mimeType: finalMime,
        exportedAt: new Date().toISOString(),
      };
    } finally {
      active = false;
      if (safetyTimer !== null) clearTimeout(safetyTimer);
      if (stream) {
        for (const track of stream.getTracks()) track.stop();
      }
      if (canvasStream) {
        for (const track of canvasStream.getTracks()) track.stop();
      }
      if (sourceNode) sourceNode.disconnect();
      if (gainNode) gainNode.disconnect();
      if (destNode) destNode.disconnect();
      destroyHiddenVideoEl(recVideo);
    }
  }

  async function exportSingleVideoBlob(video, opts, onProgress) {
    if (
      typeof window.VideoEncoder === 'function' &&
      typeof window.VideoFrame === 'function'
    ) {
      try {
        return await exportWithWebCodecs(video, opts, onProgress);
      } catch (err) {
        console.warn('[WebCodecs fallback]', err);
      }
    }
    return exportWithMediaRecorder(video, opts, onProgress);
  }

  function drawVideoFrameContain(ctx, recVideo, dstW, dstH) {
    const srcW = recVideo.videoWidth || dstW;
    const srcH = recVideo.videoHeight || dstH;
    ctx.fillStyle = '#000000';
    ctx.fillRect(0, 0, dstW, dstH);
    const scale = Math.min(dstW / srcW, dstH / srcH);
    const dw = Math.round(srcW * scale);
    const dh = Math.round(srcH * scale);
    const dx = Math.floor((dstW - dw) / 2);
    const dy = Math.floor((dstH - dh) / 2);
    ctx.drawImage(recVideo, dx, dy, dw, dh);
  }

  async function encodeCombinedAudioAac(segments) {
    const hasAnyAudio = segments.some((s) => !s.muteAudio);
    if (!hasAnyAudio) return null;
    if (typeof window.AudioEncoder !== 'function' || typeof window.AudioData !== 'function') {
      return null;
    }
    const audioCtx = ensureAudioContext();
    if (!audioCtx) return null;

    const sr = 48000;
    const channels = 2;
    const cfg = {
      codec: 'mp4a.40.2',
      sampleRate: sr,
      numberOfChannels: channels,
      bitrate: 192000,
    };
    try {
      const support = await AudioEncoder.isConfigSupported(cfg);
      if (!support || !support.supported) return null;
    } catch {
      return null;
    }

    const segSampleCounts = segments.map((s) => Math.max(1, Math.round(s.outDuration * sr)));
    const totalOutSamples = segSampleCounts.reduce((acc, n) => acc + n, 0);
    if (totalOutSamples < 512) return null;

    const outLeft = new Float32Array(totalOutSamples);
    const outRight = new Float32Array(totalOutSamples);
    let writeOffset = 0;
    let decodedAny = false;

    for (let idx = 0; idx < segments.length; idx++) {
      const seg = segments[idx];
      const segLen = segSampleCounts[idx];
      if (!seg.muteAudio && seg.file && seg.file.size <= MAX_AUDIO_DECODE_BYTES) {
        try {
          const raw = await seg.file.arrayBuffer();
          const audioBuf = await Promise.race([
            audioCtx.decodeAudioData(raw),
            new Promise((_, reject) =>
              setTimeout(() => reject(new Error('audio decode timeout')), 5000)
            ),
          ]);
          const srcSr = audioBuf.sampleRate;
          const srcChCount = audioBuf.numberOfChannels;
          if (srcChCount > 0 && audioBuf.length > 0) {
            const srcL = audioBuf.getChannelData(0);
            const srcR = srcChCount > 1 ? audioBuf.getChannelData(1) : srcL;
            const safeSpeed = Math.max(0.1, Math.min(2, Number(seg.speed) || 1));
            const startSrcSample = Math.max(0, Math.min(audioBuf.length - 1, seg.start * srcSr));
            const stepPerOutSample = (srcSr / sr) * safeSpeed;
            const fadeSamples = seg.useFade
              ? Math.min(Math.floor(0.25 * sr), Math.floor(segLen / 3))
              : 0;

            for (let i = 0; i < segLen; i++) {
              const fPos = startSrcSample + i * stepPerOutSample;
              if (fPos >= audioBuf.length - 1) break;
              const i0 = Math.floor(fPos);
              const i1 = Math.min(audioBuf.length - 1, i0 + 1);
              const frac = fPos - i0;
              let sL = (srcL[i0] || 0) * (1 - frac) + (srcL[i1] || 0) * frac;
              let sR = (srcR[i0] || 0) * (1 - frac) + (srcR[i1] || 0) * frac;
              if (fadeSamples > 0) {
                let gain = 1;
                if (i < fadeSamples) gain = i / fadeSamples;
                else if (i > segLen - fadeSamples) gain = Math.max(0, (segLen - i) / fadeSamples);
                sL *= gain;
                sR *= gain;
              }
              outLeft[writeOffset + i] = sL;
              outRight[writeOffset + i] = sR;
            }
            decodedAny = true;
          }
        } catch {
          /* keep silence for this segment */
        }
      }
      writeOffset += segLen;
    }

    if (!decodedAny) return null;

    const audioSamples = [];
    let ascBytes = null;
    let encError = null;
    const encoder = new AudioEncoder({
      output: (chunk, meta) => {
        if (!ascBytes && meta?.decoderConfig?.description) {
          const desc = meta.decoderConfig.description;
          ascBytes =
            desc instanceof Uint8Array
              ? new Uint8Array(desc)
              : new Uint8Array(desc.buffer || desc);
        }
        const data = new Uint8Array(chunk.byteLength);
        chunk.copyTo(data);
        audioSamples.push({ data, durationTicks: 1024 });
      },
      error: (err) => {
        encError = err;
      },
    });

    encoder.configure(cfg);
    const frameSize = 1024;
    for (let offset = 0; offset < totalOutSamples; offset += frameSize) {
      if (encError) break;
      const count = Math.min(frameSize, totalOutSamples - offset);
      const planar = new Float32Array(count * channels);
      planar.set(outLeft.subarray(offset, offset + count), 0);
      planar.set(outRight.subarray(offset, offset + count), count);
      const audioData = new AudioData({
        format: 'f32-planar',
        sampleRate: sr,
        numberOfFrames: count,
        numberOfChannels: channels,
        timestamp: Math.round((offset / sr) * 1000000),
        data: planar,
      });
      encoder.encode(audioData);
      audioData.close();
    }

    await encoder.flush();
    encoder.close();
    if (encError || audioSamples.length === 0) return null;

    return {
      audioSamples,
      audioSampleRate: sr,
      audioChannels: channels,
      audioSpecificConfig: ascBytes || buildAudioSpecificConfig(sr, channels),
      audioBitrate: 192000,
    };
  }

  async function exportCombinedWithWebCodecs(videos, opts, onProgress) {
    if (
      typeof window.VideoEncoder !== 'function' ||
      typeof window.VideoFrame !== 'function'
    ) {
      throw new Error('WebCodecs 不可用');
    }

    const first = videos[0];
    const dims = computeTargetDimensions(first.meta.width, first.meta.height, opts.quality);
    const pixels = dims.width * dims.height;
    let maxEffFps = 30;
    for (const v of videos) {
      const info = computeEffectiveOutputFps(v.meta.fps || 30, v.speed || 1);
      if (info.fps > maxEffFps) maxEffFps = info.fps;
    }
    const targetFps = maxEffFps >= 48 ? 60 : 30;
    const videoTimescale = 360000;
    const exactTicks360k = Math.round(videoTimescale / targetFps);
    const frameDurationUs = Math.round(1000000 / targetFps);
    const fpsBitrateScale = Math.max(1, Math.min(2.0, targetFps / 30));
    const baseBitrate =
      pixels >= 1920 * 1080 ? 12000000 : pixels >= 1280 * 720 ? 7000000 : 4000000;
    const bitrate = Math.round(baseBitrate * fpsBitrateScale);

    const encCfg = await pickVideoEncoderConfig(dims.width, dims.height, bitrate, targetFps);
    if (!encCfg) {
      throw new Error('找不到支援的 H.264 硬體編碼設定');
    }

    const canvas = document.createElement('canvas');
    canvas.width = dims.width;
    canvas.height = dims.height;
    const ctx = canvas.getContext('2d', { alpha: false });

    const rawVideoChunks = [];
    let avcC = null;
    let encErr = null;

    const videoEncoder = new VideoEncoder({
      output: (chunk, meta) => {
        if (!avcC && meta?.decoderConfig?.description) {
          const desc = meta.decoderConfig.description;
          avcC =
            desc instanceof Uint8Array
              ? new Uint8Array(desc)
              : new Uint8Array(desc.buffer || desc);
        }
        const data = new Uint8Array(chunk.byteLength);
        chunk.copyTo(data);
        rawVideoChunks.push({
          data,
          timestampUs: chunk.timestamp,
          isKey: chunk.type === 'key',
        });
      },
      error: (err) => {
        encErr = err;
      },
    });

    const audioSegments = [];
    let timelineOffsetUs = 0;
    let lastEncodedTsUs = -1;
    let totalFrameCount = 0;
    const keyInterval = Math.max(15, targetFps);

    try {
      videoEncoder.configure(encCfg);

      for (let clipIdx = 0; clipIdx < videos.length; clipIdx++) {
        if (encErr) throw encErr;
        const video = videos[clipIdx];
        const safeSpeed = Math.max(0.1, Math.min(2, Number(video.speed) || 1));
        const start = video.selection.start;
        const end = round2(Math.min(video.meta.duration, start + video.selection.duration));
        const sourceDuration = Math.max(0.1, round2(end - start));
        const outputDuration = Math.max(0.25, round2(sourceDuration / safeSpeed));
        const sourceFps = video.meta.fps || 30;
        const useFade = Boolean(opts.fade) && outputDuration >= 1.0;

        onProgress({
          clipIndex: clipIdx,
          totalClips: videos.length,
          clipName: video.name,
          pct: Math.round((clipIdx / videos.length) * 90),
        });

        const recVideo = createHiddenVideoEl(true);
        let firstMediaTime = null;
        let lastMediaTime = -1;
        let clipFrameCount = 0;
        let clipLastOutSec = 0;

        try {
          const minDecodeRate = IS_IOS ? (sourceFps <= 35 ? 0.5 : 0.25) : 0.0625;
          const decodeRate = Math.max(
            minDecodeRate,
            Math.min(sourceDuration <= 6 ? 0.5 : 0.7, Math.round((16 / sourceFps) * 160) / 160)
          );

          const effectiveSrcFpsNeeded = targetFps / safeSpeed;
          const minSourceGapSec =
            sourceFps > effectiveSrcFpsNeeded * 1.15
              ? (1 / effectiveSrcFpsNeeded) * 0.85
              : Math.min(0.002, (1 / sourceFps) * 0.45);
          let lastProgressTs = 0;

          const encodeSourceFrame = (source, mediaTime, rotation = null) => {
            if (encErr) return;
            if (firstMediaTime === null) firstMediaTime = mediaTime;
            const relSrcSec = Math.max(0, mediaTime - firstMediaTime);
            const relOutSec = relSrcSec / safeSpeed;
            let tsUs = timelineOffsetUs + Math.round(relOutSec * 1000000);
            if (tsUs <= lastEncodedTsUs) {
              tsUs = lastEncodedTsUs + Math.max(1000, Math.round(frameDurationUs / 2));
            }
            lastEncodedTsUs = tsUs;
            clipLastOutSec = Math.max(clipLastOutSec, relOutSec);

            if (useFade) {
              ctx.fillStyle = '#000000';
              ctx.fillRect(0, 0, dims.width, dims.height);
              let alpha = 1.0;
              if (relOutSec < 0.25) alpha = Math.max(0, relOutSec / 0.25);
              else if (relOutSec > outputDuration - 0.25)
                alpha = Math.max(0, (outputDuration - relOutSec) / 0.25);
              ctx.globalAlpha = alpha;
              if (rotation !== null) {
                drawRotatedFrameContain(ctx, source, rotation, dims.width, dims.height);
              } else {
                drawVideoFrameContain(ctx, source, dims.width, dims.height);
              }
              if (opts.subtitle) {
                drawSubtitleOverlay(ctx, dims.width, dims.height, video, opts.subtitle);
              }
              ctx.globalAlpha = 1.0;
            } else {
              if (rotation !== null) {
                drawRotatedFrameContain(ctx, source, rotation, dims.width, dims.height);
              } else {
                drawVideoFrameContain(ctx, source, dims.width, dims.height);
              }
              if (opts.subtitle) {
                drawSubtitleOverlay(ctx, dims.width, dims.height, video, opts.subtitle);
              }
            }

            const vf = new VideoFrame(canvas, { timestamp: tsUs });
            const keyFrame = clipFrameCount === 0 || totalFrameCount % keyInterval === 0;
            videoEncoder.encode(vf, { keyFrame });
            vf.close();
            clipFrameCount++;
            totalFrameCount++;
            lastMediaTime = mediaTime;

            const nowTs = performance.now();
            if (nowTs - lastProgressTs >= 180) {
              lastProgressTs = nowTs;
              const clipFrac = Math.max(0, Math.min(1, relSrcSec / sourceDuration));
              const pct = Math.round(((clipIdx + clipFrac) / videos.length) * 90);
              onProgress({
                clipIndex: clipIdx,
                totalClips: videos.length,
                clipName: video.name,
                pct,
              });
            }
          };

          const encodeFrame = (mediaTime) => encodeSourceFrame(recVideo, mediaTime, null);

          let htmlClipFailed = Boolean(video.useWebCodecsDecode);
          if (!htmlClipFailed) {
            try {
              const { promise: readyPromise, triggerInitialLoad } = createVideoReadyWaiter(
                recVideo,
                IS_MOBILE ? 5000 : PROBE_TIMEOUT_MS,
                `無法載入影片「${video.name}」進行合併`,
                `載入影片「${video.name}」逾時`
              );
              attachAndLoadVideo(recVideo, {
                url: video.objectUrl,
                mime: inferVideoMime(video.file),
                useSourceTag: IS_IOS,
              });
              triggerInitialLoad();
              await readyPromise;
            await seekVideo(recVideo, start, 6000);
            recVideo.playbackRate = decodeRate;

            await new Promise((resolve, reject) => {
              let done = false;
              let rvfcId = null;
              let rafId = null;
              let safetyTimer = null;

              const finish = () => {
                if (done) return;
                done = true;
                if (rvfcId !== null && typeof recVideo.cancelVideoFrameCallback === 'function') {
                  recVideo.cancelVideoFrameCallback(rvfcId);
                }
                if (rafId !== null) cancelAnimationFrame(rafId);
                if (safetyTimer !== null) clearTimeout(safetyTimer);
                recVideo.pause();
                resolve();
              };

              const step = (_now, metadata) => {
                if (done) return;
                if (encErr) {
                  finish();
                  return;
                }
                const mt =
                  metadata && typeof metadata.mediaTime === 'number'
                    ? metadata.mediaTime
                    : recVideo.currentTime;

                if (mt >= start - 0.02 && (lastMediaTime < 0 || mt - lastMediaTime >= minSourceGapSec)) {
                  if (mt <= end + 0.008) {
                    encodeFrame(mt);
                  }
                }

                if (mt >= end - 0.004 || recVideo.ended) {
                  finish();
                  return;
                }

                if (typeof recVideo.requestVideoFrameCallback === 'function') {
                  rvfcId = recVideo.requestVideoFrameCallback(step);
                } else {
                  rafId = requestAnimationFrame(() => step(performance.now(), null));
                }
              };

              recVideo.addEventListener('ended', finish, { once: true });
              const maxWallMs = Math.ceil((sourceDuration / decodeRate + 5.0) * 1000);
              safetyTimer = setTimeout(finish, maxWallMs);

              recVideo
                .play()
                .then(() => {
                  if (typeof recVideo.requestVideoFrameCallback === 'function') {
                    rvfcId = recVideo.requestVideoFrameCallback(step);
                  } else {
                    rafId = requestAnimationFrame(() => step(performance.now(), null));
                  }
                })
                .catch((err) => {
                  done = true;
                  clearTimeout(safetyTimer);
                  reject(err);
                });
            });
          } catch (htmlClipErr) {
            if (clipFrameCount < 2) {
              htmlClipFailed = true;
              console.warn('[Combined WebCodecs HTML5 decode failed, trying VideoDecoder]', htmlClipErr);
            } else {
              throw htmlClipErr;
            }
          }
          }

          if (htmlClipFailed || clipFrameCount < 2) {
            const arrBuf = await video.file.arrayBuffer();
            const u8 = new Uint8Array(arrBuf);
            const wcTrack = parseMp4VideoTrackForWebCodecs(u8);
            if (!wcTrack) throw new Error(`無法以 WebCodecs 解碼「${video.name}」`);
            const rangeIndices = collectSampleIndicesForRange(wcTrack.samples, start, end);
            await decodeSamplesWithWebCodecs(u8, wcTrack, rangeIndices, (frame) => {
              const mt = frame.timestamp / 1000000;
              if (mt >= start - 0.02 && mt <= end + 0.008) {
                if (lastMediaTime < 0 || mt - lastMediaTime >= minSourceGapSec) {
                  encodeSourceFrame(frame, mt, wcTrack.rotation);
                }
              }
            });
          }
        } finally {
          destroyHiddenVideoEl(recVideo);
        }

        const actualClipOutSec = Math.max(
          frameDurationUs / 1000000,
          clipLastOutSec + frameDurationUs / 1000000
        );
        const actualStart = firstMediaTime !== null ? firstMediaTime : start;
        const actualEnd = Math.max(
          actualStart + 0.1,
          lastMediaTime > actualStart ? lastMediaTime + 1 / sourceFps : end
        );
        audioSegments.push({
          file: video.file,
          start: actualStart,
          end: actualEnd,
          outDuration: actualClipOutSec,
          speed: safeSpeed,
          muteAudio: Boolean(video.muteAudio),
          useFade,
        });
        timelineOffsetUs = Math.max(
          lastEncodedTsUs + frameDurationUs,
          timelineOffsetUs + Math.round(actualClipOutSec * 1000000)
        );
      }

      await videoEncoder.flush();
      if (encErr) throw encErr;
      if (rawVideoChunks.length < 2 || !avcC) {
        throw new Error('合併輸出影格不足或缺少 avcC');
      }

      const maxTicksPerFrame = Math.round(videoTimescale * 0.5);
      const videoSamples = rawVideoChunks.map((chunk, i) => {
        let durationTicks = exactTicks360k;
        if (i < rawVideoChunks.length - 1) {
          const diffUs = rawVideoChunks[i + 1].timestampUs - chunk.timestampUs;
          if (diffUs > 0) {
            durationTicks = Math.max(
              1,
              Math.min(maxTicksPerFrame, Math.round((diffUs / 1000000) * videoTimescale))
            );
          }
        }
        return {
          data: chunk.data,
          durationTicks,
          isKey: chunk.isKey,
        };
      });

      onProgress({
        clipIndex: videos.length - 1,
        totalClips: videos.length,
        clipName: '音訊合併與封裝 MP4',
        pct: 94,
      });

      const audioTrack = await encodeCombinedAudioAac(audioSegments);
      const mp4Bytes = buildMp4Bytes({
        width: dims.width,
        height: dims.height,
        videoTimescale,
        videoSamples,
        avcC,
        audioSamples: audioTrack ? audioTrack.audioSamples : [],
        audioSampleRate: audioTrack ? audioTrack.audioSampleRate : 48000,
        audioChannels: audioTrack ? audioTrack.audioChannels : 2,
        audioSpecificConfig: audioTrack ? audioTrack.audioSpecificConfig : null,
        audioBitrate: audioTrack ? audioTrack.audioBitrate : 192000,
      });

      onProgress({
        clipIndex: videos.length - 1,
        totalClips: videos.length,
        clipName: '完成',
        pct: 100,
      });

      const blob = new Blob([mp4Bytes], { type: 'video/mp4' });
      const actualDur = round2(
        videoSamples.reduce((s, x) => s + x.durationTicks, 0) / videoTimescale
      );
      const subFolder = getActiveSubFolderName();
      const filename = `${subFolder}_combined_${videos.length}clips_${Math.max(1, Math.round(actualDur))}s.mp4`;
      const url = URL.createObjectURL(blob);

      return {
        blob,
        url,
        filename,
        sizeBytes: blob.size,
        clipCount: videos.length,
        outputDuration: actualDur,
        fps: targetFps,
        ext: 'mp4',
        mimeType: 'video/mp4',
        sig: getCombinedSignature(),
        exportedAt: new Date().toISOString(),
      };
    } finally {
      try {
        if (videoEncoder.state !== 'closed') videoEncoder.close();
      } catch {
        /* ignore */
      }
    }
  }

  async function exportCombinedWithMediaRecorder(videos, opts, onProgress) {
    const first = videos[0];
    const dims = computeTargetDimensions(first.meta.width, first.meta.height, opts.quality);
    const pixels = dims.width * dims.height;
    const bitrate =
      pixels >= 1920 * 1080 ? 12000000 : pixels >= 1280 * 720 ? 7000000 : 4000000;

    const canvas = document.createElement('canvas');
    canvas.width = dims.width;
    canvas.height = dims.height;
    const ctx = canvas.getContext('2d', { alpha: false, desynchronized: true });
    ctx.fillStyle = '#000000';
    ctx.fillRect(0, 0, dims.width, dims.height);

    let canvasStream = canvas.captureStream(0);
    let canvasVideoTrack = canvasStream.getVideoTracks()[0];
    if (!canvasVideoTrack || typeof canvasVideoTrack.requestFrame !== 'function') {
      for (const t of canvasStream.getTracks()) t.stop();
      canvasStream = canvas.captureStream(30);
      canvasVideoTrack = canvasStream.getVideoTracks()[0] || null;
    }

    const wantAudio = videos.some((v) => !v.muteAudio);
    const audioCtx = wantAudio ? ensureAudioContext() : null;
    let destNode = null;
    let hasAudioTrack = false;
    let combinedTracks = [...canvasStream.getVideoTracks()];

    if (wantAudio && audioCtx) {
      try {
        destNode = audioCtx.createMediaStreamDestination();
        const audioTracks = destNode.stream.getAudioTracks();
        if (audioTracks.length > 0) {
          combinedTracks = [...combinedTracks, ...audioTracks];
          hasAudioTrack = true;
        }
      } catch {
        hasAudioTrack = false;
      }
    }

    const stream = new MediaStream(combinedTracks);
    const { recorder, profile } = createSupportedRecorder(stream, bitrate, hasAudioTrack);
    const chunks = [];
    recorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) chunks.push(ev.data);
    };
    const stopPromise = new Promise((resolve, reject) => {
      recorder.onstop = () => resolve();
      recorder.onerror = (ev) => reject(ev?.error || new Error('合併錄製發生錯誤'));
    });

    let totalOutDur = 0;
    try {
      if (IS_IOS) recorder.start(250);
      else recorder.start();

      for (let clipIdx = 0; clipIdx < videos.length; clipIdx++) {
        const video = videos[clipIdx];
        const safeSpeed = Math.max(0.1, Math.min(2, Number(video.speed) || 1));
        const start = video.selection.start;
        const end = round2(Math.min(video.meta.duration, start + video.selection.duration));
        const clipDuration = Math.max(0.1, round2(end - start));
        const outDur = Math.max(0.25, round2(clipDuration / safeSpeed));
        const useFade = Boolean(opts.fade) && outDur >= 1.0;
        totalOutDur += outDur;

        onProgress({
          clipIndex: clipIdx,
          totalClips: videos.length,
          clipName: video.name,
          pct: Math.round((clipIdx / videos.length) * 95),
        });

        const recVideo = createHiddenVideoEl(Boolean(video.muteAudio));
        recVideo.playbackRate = safeSpeed;
        let sourceNode = null;
        let gainNode = null;

        try {
          const { promise: readyPromise, triggerInitialLoad } = createVideoReadyWaiter(
            recVideo,
            PROBE_TIMEOUT_MS,
            `無法載入影片「${video.name}」進行合併`,
            `載入影片「${video.name}」逾時`
          );
          attachAndLoadVideo(recVideo, {
            url: video.objectUrl,
            mime: inferVideoMime(video.file),
            useSourceTag: IS_IOS,
          });
          triggerInitialLoad();
          await readyPromise;
          await seekVideo(recVideo, start, 6000);

          if (!video.muteAudio && audioCtx && destNode) {
            try {
              sourceNode = audioCtx.createMediaElementSource(recVideo);
              gainNode = audioCtx.createGain();
              sourceNode.connect(gainNode);
              gainNode.connect(destNode);
              const now = audioCtx.currentTime;
              if (useFade) {
                gainNode.gain.setValueAtTime(0.001, now);
                gainNode.gain.linearRampToValueAtTime(1.0, now + 0.25);
                gainNode.gain.setValueAtTime(1.0, now + Math.max(0.25, outDur - 0.25));
                gainNode.gain.linearRampToValueAtTime(0.001, now + outDur);
              } else {
                gainNode.gain.setValueAtTime(1.0, now);
              }
            } catch {
              /* ignore audio routing error */
            }
          }

          await new Promise((resolve, reject) => {
            let active = true;
            let rvfcHandle = null;
            let rafHandle = null;
            let safetyTimer = null;
            let lastProgressTs = 0;

            const finishClip = () => {
              if (!active) return;
              active = false;
              if (rvfcHandle !== null && typeof recVideo.cancelVideoFrameCallback === 'function') {
                recVideo.cancelVideoFrameCallback(rvfcHandle);
              }
              if (rafHandle !== null) cancelAnimationFrame(rafHandle);
              if (safetyTimer !== null) clearTimeout(safetyTimer);
              recVideo.pause();
              resolve();
            };

            const drawFrame = () => {
              if (!active) return;
              const cur = recVideo.currentTime;
              const elapsed = Math.max(0, cur - start);
              const nowTs = performance.now();
              if (nowTs - lastProgressTs >= 180) {
                lastProgressTs = nowTs;
                const frac = Math.max(0, Math.min(1, elapsed / clipDuration));
                onProgress({
                  clipIndex: clipIdx,
                  totalClips: videos.length,
                  clipName: video.name,
                  pct: Math.round(((clipIdx + frac) / videos.length) * 95),
                });
              }

              if (useFade) {
                ctx.fillStyle = '#000000';
                ctx.fillRect(0, 0, dims.width, dims.height);
                let alpha = 1.0;
                if (elapsed < 0.25) alpha = Math.max(0, elapsed / 0.25);
                else if (elapsed > clipDuration - 0.25)
                  alpha = Math.max(0, (clipDuration - elapsed) / 0.25);
                ctx.globalAlpha = alpha;
                drawVideoFrameContain(ctx, recVideo, dims.width, dims.height);
                if (opts.subtitle) {
                  drawSubtitleOverlay(ctx, dims.width, dims.height, video, opts.subtitle);
                }
                ctx.globalAlpha = 1.0;
              } else {
                drawVideoFrameContain(ctx, recVideo, dims.width, dims.height);
                if (opts.subtitle) {
                  drawSubtitleOverlay(ctx, dims.width, dims.height, video, opts.subtitle);
                }
              }
              if (canvasVideoTrack && typeof canvasVideoTrack.requestFrame === 'function') {
                canvasVideoTrack.requestFrame();
              }

              if (cur >= end - 0.015 || recVideo.ended) {
                finishClip();
                return;
              }

              if (typeof recVideo.requestVideoFrameCallback === 'function') {
                rvfcHandle = recVideo.requestVideoFrameCallback(drawFrame);
              } else {
                rafHandle = requestAnimationFrame(drawFrame);
              }
            };

            recVideo.addEventListener('ended', finishClip, { once: true });
            safetyTimer = setTimeout(finishClip, (outDur + 3.5) * 1000);
            recVideo.playbackRate = safeSpeed;
            recVideo
              .play()
              .then(() => {
                if (typeof recVideo.requestVideoFrameCallback === 'function') {
                  rvfcHandle = recVideo.requestVideoFrameCallback(drawFrame);
                } else {
                  rafHandle = requestAnimationFrame(drawFrame);
                }
              })
              .catch(async (playErr) => {
                if (!recVideo.muted) {
                  try {
                    recVideo.muted = true;
                    recVideo.defaultMuted = true;
                    recVideo.setAttribute('muted', '');
                    await recVideo.play();
                    if (typeof recVideo.requestVideoFrameCallback === 'function') {
                      rvfcHandle = recVideo.requestVideoFrameCallback(drawFrame);
                    } else {
                      rafHandle = requestAnimationFrame(drawFrame);
                    }
                    return;
                  } catch (e2) {
                    finishClip();
                    reject(e2);
                    return;
                  }
                }
                finishClip();
                reject(playErr);
              });
          });
        } finally {
          if (sourceNode) sourceNode.disconnect();
          if (gainNode) gainNode.disconnect();
          destroyHiddenVideoEl(recVideo);
        }
      }

      if (recorder.state !== 'inactive') {
        recorder.stop();
      }
      await stopPromise;
      onProgress({
        clipIndex: videos.length - 1,
        totalClips: videos.length,
        clipName: '完成',
        pct: 100,
      });

      const finalMime = recorder.mimeType || profile.mimeType || 'video/webm';
      const ext = finalMime.includes('mp4') ? 'mp4' : 'webm';
      const blob = new Blob(chunks, { type: finalMime });
      if (blob.size === 0) {
        throw new Error('合併輸出檔案大小為 0，請確認分頁保持在前景');
      }
      const subFolder = getActiveSubFolderName();
      const filename = `${subFolder}_combined_${videos.length}clips_${Math.max(1, Math.round(totalOutDur))}s.${ext}`;
      const url = URL.createObjectURL(blob);

      return {
        blob,
        url,
        filename,
        sizeBytes: blob.size,
        clipCount: videos.length,
        outputDuration: round2(totalOutDur),
        ext,
        mimeType: finalMime,
        sig: getCombinedSignature(),
        exportedAt: new Date().toISOString(),
      };
    } finally {
      for (const track of stream.getTracks()) track.stop();
      for (const track of canvasStream.getTracks()) track.stop();
      if (destNode) destNode.disconnect();
    }
  }

  async function exportCombinedVideoBlob(videos, opts, onProgress) {
    if (
      typeof window.VideoEncoder === 'function' &&
      typeof window.VideoFrame === 'function'
    ) {
      try {
        return await exportCombinedWithWebCodecs(videos, opts, onProgress);
      } catch (err) {
        console.warn('[WebCodecs combined fallback]', err);
      }
    }
    return exportCombinedWithMediaRecorder(videos, opts, onProgress);
  }

  async function runWithConcurrency(items, limit, worker) {
    const results = new Array(items.length);
    let cursor = 0;
    async function next() {
      while (cursor < items.length) {
        const idx = cursor++;
        results[idx] = await worker(items[idx], idx);
      }
    }
    const workers = Array.from({ length: Math.min(limit, items.length) }, () => next());
    await Promise.all(workers);
    return results;
  }

  function triggerBlobDownload(url, filename) {
    if (typeof url !== 'string' || !url.startsWith('blob:')) return;
    const a = document.createElement('a');
    a.href = url;
    a.download = String(filename || 'highlight.mp4');
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  function sanitizeFolderName(raw) {
    const cleaned = String(raw || '')
      .replace(/[\x00-\x1f\x7f]+/g, '')
      .trim()
      .replace(/[\\/:*?"<>|]+/g, '_')
      .replace(/\.{2,}/g, '_')
      .replace(/^[._]+|[._]+$/g, '')
      .trim()
      .slice(0, 64);
    if (!cleaned || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(cleaned)) {
      return 'highlights_output';
    }
    return cleaned;
  }

  function getActiveSubFolderName() {
    const val = sanitizeFolderName(el.subFolderInput?.value || state.subFolderName);
    state.subFolderName = val;
    return val;
  }

  function updateOutputTargetUI() {
    const sub = getActiveSubFolderName();
    if (state.outputParentHandle) {
      el.outputTargetLabel.textContent = `輸出目標：${state.outputParentHandle.name} / ${sub}`;
      el.chooseOutputDirBtn.textContent = `目標：${state.outputParentHandle.name}`;
    } else if (IS_MOBILE) {
      el.outputTargetLabel.textContent = '輸出目標：直接下載或分享保存';
      el.chooseOutputDirBtn.textContent = '設定輸出資料夾';
    } else {
      el.outputTargetLabel.textContent = `輸出目標：尚未指定資料夾（一鍵輸出將自動分別下載，ZIP 內含 ${sub}）`;
      el.chooseOutputDirBtn.textContent = '設定輸出資料夾';
    }
  }

  function canShareVideoBlob() {
    return (
      IS_MOBILE &&
      typeof navigator !== 'undefined' &&
      typeof navigator.share === 'function' &&
      typeof navigator.canShare === 'function'
    );
  }

  async function shareExportedVideo(video) {
    if (!video?.exportResult?.blob || !canShareVideoBlob()) return;
    const { blob, filename, mimeType } = video.exportResult;
    const shareFile = new File([blob], filename, { type: mimeType || 'video/mp4' });
    if (!navigator.canShare({ files: [shareFile] })) {
      triggerBlobDownload(video.exportResult.url, filename);
      return;
    }
    try {
      await navigator.share({ files: [shareFile], title: filename });
    } catch (err) {
      if (err && err.name === 'AbortError') return;
      triggerBlobDownload(video.exportResult.url, filename);
    }
  }

  function applyPlatformAdaptations() {
    el.qualitySelect.value = state.quality;
    const isNarrow =
      typeof window.matchMedia === 'function' && window.matchMedia('(max-width: 720px)').matches;
    const mobileUi = IS_MOBILE || isNarrow;

    if (el.pickFolderBtn) el.pickFolderBtn.classList.toggle('is-hidden', mobileUi);
    if (el.pickFolderQueueBtn) el.pickFolderQueueBtn.classList.toggle('is-hidden', mobileUi);
    if (el.chooseOutputDirBtn) el.chooseOutputDirBtn.classList.toggle('is-hidden', mobileUi);

    if (mobileUi) {
      if (el.playerVideo && IS_MOBILE) el.playerVideo.controls = true;
      if (el.pickFilesBtn) {
        el.pickFilesBtn.classList.remove('btn-secondary');
        el.pickFilesBtn.classList.add('btn-primary');
        el.pickFilesBtn.textContent = '從相簿／檔案選取影片';
      }
      if (el.dropzoneTitle) {
        el.dropzoneTitle.textContent = '選取多支影片，自動挑出精華並快速輸出';
      }
      if (el.dropzoneDesc) {
        el.dropzoneDesc.textContent =
          '點擊「從相簿／檔案選取影片」即可挑選多支影片，自動分析畫面動態與質感並剪出精華；全部於本機離線處理，影片不會上傳至任何伺服器。';
      }
      if (el.dropzoneHint) {
        el.dropzoneHint.textContent =
          '建議一次選取 1–5 支短片以維持最佳流暢度；支援分別輸出各支短片或合併成一部影片';
      }
    } else {
      if (el.pickFilesBtn) {
        el.pickFilesBtn.classList.remove('btn-primary');
        el.pickFilesBtn.classList.add('btn-secondary');
        el.pickFilesBtn.textContent = '選取多支影片';
      }
      if (el.dropzoneTitle) {
        el.dropzoneTitle.textContent = '選取多支影片，指定秒數一鍵輸出至同層子資料夾';
      }
      if (el.dropzoneDesc) {
        el.dropzoneDesc.textContent =
          '點擊「選擇影片資料夾」可直接讀入整個資料夾的影片，並於同資料夾內自動建立子資料夾分別輸出；也可拖曳或選取多支影片後一鍵批次輸出。全部於本機離線完成，不依賴任何套件。';
      }
      if (el.dropzoneHint) {
        el.dropzoneHint.textContent =
          '支援瀏覽器可播放的 MP4、MOV、M4V、WebM 格式；Chrome / Edge 支援直接寫入同層子資料夾，其餘瀏覽器自動逐一下載並提供含子資料夾的 ZIP';
      }
    }
  }

  async function writeBlobToDirHandle(dirHandle, filename, blob) {
    const fileHandle = await dirHandle.getFileHandle(filename, { create: true });
    const writable = await fileHandle.createWritable();
    await writable.write(blob);
    await writable.close();
  }

  async function writeBlobToSubFolder(parentHandle, subFolderName, filename, blob) {
    const subDir = await parentHandle.getDirectoryHandle(subFolderName, { create: true });
    await writeBlobToDirHandle(subDir, filename, blob);
  }

  async function pickSourceFolderAndLoad() {
    if (state.isBusy) return;
    if (SUPPORTS_DIR_PICKER) {
      try {
        const dirHandle = await window.showDirectoryPicker({ mode: 'readwrite' });
        state.outputParentHandle = dirHandle;
        updateOutputTargetUI();

        const files = [];
        for await (const entry of dirHandle.values()) {
          if (entry.kind !== 'file') continue;
          if (entry.name.startsWith('.')) continue;
          if (!VIDEO_EXT_RE.test(entry.name)) continue;
          const f = await entry.getFile();
          files.push(f);
        }
        files.sort((a, b) => a.name.localeCompare(b.name, 'en'));
        if (files.length === 0) {
          showBanner(`在「${dirHandle.name}」資料夾中找不到支援的影片檔案`, 'error');
          return;
        }
        await handleSelectedFiles(files);
        return;
      } catch (err) {
        if (err && err.name === 'AbortError') return;
        // Fall through to webkitdirectory picker if file:// blocks showDirectoryPicker
      }
    }
    el.folderFallbackInput.click();
  }

  async function chooseOutputParentDir() {
    if (!SUPPORTS_DIR_PICKER) {
      showBanner(
        '目前瀏覽器不支援直接寫入本機資料夾；點擊「一鍵批次輸出全部」將自動分別下載所有短片，或使用「打包下載 ZIP」取得子資料夾',
        'info'
      );
      return;
    }
    try {
      const dirHandle = await window.showDirectoryPicker({ mode: 'readwrite' });
      state.outputParentHandle = dirHandle;
      updateOutputTargetUI();
      showBanner(
        `已指定輸出位置：將在「${dirHandle.name}」內建立「${getActiveSubFolderName()}」資料夾存放短片`,
        'success'
      );
    } catch (err) {
      if (err && err.name === 'AbortError') return;
      showBanner(
        '瀏覽器安全限制目前無法直接寫入本機資料夾，將自動改以分別下載與 ZIP 子資料夾模式輸出',
        'info'
      );
    }
  }

  /* UI Rendering */
  function isExportSynced(video) {
    if (!video.exportResult) return false;
    return (
      Math.abs(video.exportResult.start - video.selection.start) < 0.05 &&
      Math.abs(video.exportResult.duration - video.selection.duration) < 0.05 &&
      Math.abs((video.exportResult.speed || 1) - (video.speed || 1)) < 0.001 &&
      Boolean(video.exportResult.muted) === Boolean(video.muteAudio) &&
      (video.exportResult.subtitleSig || 'off') ===
        getSubtitleSignature(video, state.subtitle)
    );
  }

  function syncMuteAllCheckbox() {
    const total = state.videos.length;
    if (total === 0) {
      el.muteAllCheckbox.checked = state.defaultMuteAudio;
      el.muteAllCheckbox.indeterminate = false;
      return;
    }
    const mutedCount = state.videos.filter((v) => Boolean(v.muteAudio)).length;
    el.muteAllCheckbox.checked = mutedCount === total;
    el.muteAllCheckbox.indeterminate = mutedCount > 0 && mutedCount < total;
  }

  function getCombinedSignature() {
    const items = state.videos.map((v) => [
      v.id,
      round2(v.selection.start),
      round2(v.selection.duration),
      round2(v.speed || 1),
      Boolean(v.muteAudio),
      getSubtitleSignature(v, state.subtitle),
    ]);
    return JSON.stringify({
      quality: state.quality,
      fade: Boolean(state.fade),
      items,
    });
  }

  function estimateCombinedDurationSec() {
    let total = 0;
    for (const v of state.videos) {
      const speed = Math.max(0.1, Math.min(2, Number(v.speed) || 1));
      total += (v.selection?.duration || 0) / speed;
    }
    return round2(total);
  }

  function updateCombinedExportUI() {
    const total = state.videos.length;
    const estDur = estimateCombinedDurationSec();

    if (el.exportCombinedBtn) {
      el.exportCombinedBtn.disabled = total === 0 || state.isBusy;
      el.exportCombinedBtn.textContent =
        total > 0 ? `合併成一部影片 (${total} 支)` : '合併輸出成一部影片';
    }
    if (el.exportCombinedBottomBtn) {
      el.exportCombinedBottomBtn.disabled = total === 0 || state.isBusy;
      el.exportCombinedBottomBtn.textContent =
        total > 0 ? `合併全部 ${total} 支精華成一部影片` : '合併全部精華成一部影片';
    }
    if (el.combinedSummaryText) {
      el.combinedSummaryText.textContent =
        total > 0 ? `共 ${total} 支精華 · 約 ${formatSec(estDur)} 秒` : '尚未加入影片';
    }

    const res = state.combinedExportResult;
    if (el.combinedExportResult) {
      if (res && res.url) {
        const synced = res.sig === getCombinedSignature();
        el.combinedExportResult.classList.remove('is-hidden');
        el.combinedExportInfo.textContent = synced
          ? `已合併：${res.filename}（${formatSec(res.outputDuration)} 秒 · ${formatBytes(res.sizeBytes)}）`
          : `舊合併檔：${res.filename}（清單或區間已調整，可重新合併）`;
        if (typeof res.url === 'string' && res.url.startsWith('blob:')) {
          el.combinedDownloadLink.href = res.url;
        }
        el.combinedDownloadLink.download = res.filename;
        if (el.combinedShareBtn) {
          el.combinedShareBtn.classList.toggle('is-hidden', !canShareVideoBlob());
        }
      } else {
        el.combinedExportResult.classList.add('is-hidden');
      }
    }
  }

  function setMobileTab(tabName) {
    const valid = ['trim', 'subtitle', 'queue', 'export'].includes(tabName) ? tabName : 'trim';
    document.body.dataset.mobileTab = valid;
    if (el.mobileTabBar) {
      for (const btn of el.mobileTabBar.querySelectorAll('.mobile-tab-btn')) {
        const active = btn.dataset.mobileTab === valid;
        btn.classList.toggle('is-active', active);
        btn.setAttribute('aria-selected', String(active));
      }
    }
    requestAnimationFrame(() => {
      const video = getSelectedVideo();
      if (video && valid === 'trim') {
        drawEnergyCurve(video);
      }
      renderSubtitlePreview();
    });
  }

  function updateTopBarState() {
    const total = state.videos.length;
    const exportedCount = state.videos.filter((v) => Boolean(v.exportResult)).length;

    document.body.classList.toggle('has-videos', total > 0);
    if (!document.body.dataset.mobileTab) {
      document.body.dataset.mobileTab = 'trim';
    }
    if (el.mobileQueueTabCount) {
      el.mobileQueueTabCount.textContent = String(total);
    }

    el.headerClipBadge.textContent = `${total} 支影片`;
    el.queueHeading.textContent = `影片清單 (${total})`;
    el.exportedCountLabel.textContent = `已輸出 ${exportedCount} / ${total} 支`;
    syncMuteAllCheckbox();

    el.batchExportBtn.disabled = total === 0 || state.isBusy;
    if (el.playAllHighlightsBtn) {
      el.playAllHighlightsBtn.disabled = total === 0;
    }
    el.batchExportBtn.textContent =
      total > 0 ? `分別輸出各支短片 (${total} 支)` : '分別輸出各支短片';

    el.downloadAllSeparateBtn.disabled = exportedCount === 0 || state.isBusy;
    el.downloadZipBtn.disabled = exportedCount === 0 || state.isBusy;
    el.clearQueueBtn.disabled = total === 0 || state.isBusy;
    el.applyAllSecondsBtn.disabled = total === 0 || state.isBusy;
    if (el.loadDemoVideosBtn) el.loadDemoVideosBtn.disabled = state.isBusy;
    if (el.loadDemoQueueBtn) el.loadDemoQueueBtn.disabled = state.isBusy;

    for (const btn of el.presetPills.querySelectorAll('.pill-btn')) {
      const val = Number(btn.dataset.seconds);
      btn.classList.toggle('is-active', Math.abs(val - state.globalSeconds) < 0.01);
    }

    updateCombinedExportUI();
  }

  function makeSpan(text, className = '') {
    const span = document.createElement('span');
    if (className) span.className = className;
    span.textContent = text;
    return span;
  }

  function updateActiveVideoBadge() {
    if (!el.activeVideoBadge) return;
    const total = state.videos.length;
    const idx = state.videos.findIndex((v) => v.id === state.selectedId);
    if (total === 0 || idx < 0) {
      el.activeVideoBadge.textContent = '';
      el.activeVideoBadge.classList.remove('is-playing');
      return;
    }
    el.activeVideoBadge.textContent = `當前 ${idx + 1} / ${total}`;
    el.activeVideoBadge.classList.toggle('is-playing', !el.playerVideo.paused);
  }

  function scrollSelectedQueueRowIntoView() {
    const selectedRow = el.queueList?.querySelector('.queue-row.is-selected');
    if (!selectedRow) return;
    const scrollBody = el.queueList.closest('.queue-scroll-body');
    const candidates = [el.queueList, scrollBody].filter(Boolean);
    const container = candidates.find((node) => {
      if (node.clientHeight <= 0) return false;
      const overflowY = getComputedStyle(node).overflowY;
      return (overflowY === 'auto' || overflowY === 'scroll') && node.scrollHeight > node.clientHeight + 2;
    });
    if (!container) return;

    const cRect = container.getBoundingClientRect();
    const rRect = selectedRow.getBoundingClientRect();
    const pad = 8;
    if (rRect.top < cRect.top + pad) {
      container.scrollTo({
        top: Math.max(0, container.scrollTop - (cRect.top + pad - rRect.top)),
        behavior: 'smooth',
      });
    } else if (rRect.bottom > cRect.bottom - pad) {
      container.scrollTo({
        top: container.scrollTop + (rRect.bottom - (cRect.bottom - pad)),
        behavior: 'smooth',
      });
    }
  }

  function renderQueue() {
    updateTopBarState();
    updateActiveVideoBadge();

    if (state.videos.length === 0) {
      el.queueEmptyHint.classList.remove('is-hidden');
      el.queueList.replaceChildren();
      return;
    }
    el.queueEmptyHint.classList.add('is-hidden');

    const isPlaying = !el.playerVideo.paused;
    const frag = document.createDocumentFragment();
    for (let idx = 0; idx < state.videos.length; idx++) {
      const video = state.videos[idx];
      const isSelected = video.id === state.selectedId;
      const li = document.createElement('li');
      li.className = `queue-row${isSelected ? ' is-selected' : ''}${isSelected && isPlaying ? ' is-playing' : ''}`;
      li.dataset.id = video.id;
      li.setAttribute('role', 'option');
      li.setAttribute('aria-selected', String(isSelected));

      const exportPct = state.exportingProgress.get(video.id);
      const isExporting = exportPct !== undefined;
      const errText = state.errorById.get(video.id);
      const hasExport = Boolean(video.exportResult);
      const synced = isExportSynced(video);

      const statusPill = document.createElement('span');
      if (isExporting) {
        statusPill.className = 'status-pill is-busy';
        statusPill.textContent = `輸出中 ${exportPct}%`;
      } else if (errText) {
        statusPill.className = 'status-pill is-error';
        statusPill.title = String(errText);
        statusPill.textContent = '失敗';
      } else if (hasExport && synced) {
        statusPill.className = 'status-pill is-done';
        statusPill.textContent = '已輸出';
      } else if (hasExport && !synced) {
        statusPill.className = 'status-pill is-busy';
        statusPill.textContent = '區間已調';
      } else {
        statusPill.className = 'status-pill';
        statusPill.textContent = `評分 ${video.selection.score} 分`;
      }

      const rowTop = document.createElement('div');
      rowTop.className = 'queue-row-top';

      const thumbWrap = document.createElement('div');
      thumbWrap.className = 'queue-thumb-wrap';

      const thumb = document.createElement('img');
      thumb.className = 'queue-thumb';
      if (typeof video.posterUrl === 'string' && video.posterUrl.startsWith('data:image/')) {
        thumb.src = video.posterUrl;
      }
      thumb.alt = `${video.name} 縮圖`;
      thumbWrap.appendChild(thumb);

      const thumbIndex = document.createElement('span');
      thumbIndex.className = 'queue-thumb-index tabular';
      thumbIndex.textContent = String(idx + 1);
      thumbWrap.appendChild(thumbIndex);

      rowTop.appendChild(thumbWrap);

      const rowInfo = document.createElement('div');
      rowInfo.className = 'queue-row-info';

      const rowNameLine = document.createElement('div');
      rowNameLine.className = 'queue-row-name-line';
      if (isSelected) {
        const curPill = document.createElement('span');
        curPill.className = 'queue-current-pill';
        curPill.textContent = '當前';
        rowNameLine.appendChild(curPill);
      }

      const rowName = document.createElement('div');
      rowName.className = 'queue-row-name';
      rowName.title = video.name;
      rowName.textContent = video.name;
      rowNameLine.appendChild(rowName);
      rowInfo.appendChild(rowNameLine);

      const rowSub = document.createElement('div');
      rowSub.className = 'queue-row-sub tabular';
      rowSub.appendChild(makeSpan(`原長 ${formatSec(video.meta.duration)} 秒`));
      rowSub.appendChild(makeSpan('·'));
      rowSub.appendChild(makeSpan(`${formatFps(video.meta.displayFps)} fps`));

      const metaTagParts = [];
      if (video.clipMeta?.city) metaTagParts.push(video.clipMeta.city);
      if (video.clipMeta?.date) metaTagParts.push(video.clipMeta.date);
      if (metaTagParts.length > 0) {
        rowSub.appendChild(makeSpan('·'));
        rowSub.appendChild(makeSpan(metaTagParts.join(' ')));
      }

      rowSub.appendChild(makeSpan('·'));
      rowSub.appendChild(
        makeSpan(`原片 ${formatSec(video.selection.start)}–${formatSec(video.selection.end)} 秒`)
      );
      rowInfo.appendChild(rowSub);
      rowTop.appendChild(rowInfo);
      li.appendChild(rowTop);

      const rowBottom = document.createElement('div');
      rowBottom.className = 'queue-row-bottom';

      const secLabel = document.createElement('label');
      secLabel.className = 'row-sec-control';
      secLabel.title = '調整這支影片的輸出秒數';
      secLabel.appendChild(makeSpan('輸出'));

      const secInput = document.createElement('input');
      secInput.type = 'number';
      secInput.className = 'row-sec-input tabular';
      secInput.min = '0.5';
      secInput.max = '120';
      secInput.step = '0.5';
      secInput.value = String(video.selection.targetSeconds);
      secInput.dataset.action = 'row-seconds';
      secInput.dataset.id = video.id;
      secInput.setAttribute('aria-label', `${video.name} 輸出秒數`);
      secLabel.appendChild(secInput);
      secLabel.appendChild(makeSpan('秒'));
      rowBottom.appendChild(secLabel);

      const stratLabel = document.createElement('label');
      stratLabel.className = 'row-sec-control';
      stratLabel.dataset.action = 'stop-prop';
      stratLabel.title = '調整這支影片的挑選偏好';
      stratLabel.appendChild(makeSpan('偏好'));

      const stratSelect = document.createElement('select');
      stratSelect.className = 'row-strategy-select';
      stratSelect.dataset.action = 'row-strategy';
      stratSelect.dataset.id = video.id;
      stratSelect.setAttribute('aria-label', `${video.name} 挑選偏好`);
      const curStrat = video.strategy || state.strategy;
      for (const [val, text] of Object.entries(STRATEGY_LABELS)) {
        const opt = document.createElement('option');
        opt.value = val;
        opt.textContent = text;
        if (val === curStrat) opt.selected = true;
        stratSelect.appendChild(opt);
      }
      stratLabel.appendChild(stratSelect);
      rowBottom.appendChild(stratLabel);

      if (video.meta.isSlowMo || (video.speed && video.speed < 1)) {
        rowBottom.appendChild(makeSpan(`慢動作 ${video.speed}×`, 'status-pill is-busy'));
      }

      const muteLabel = document.createElement('label');
      muteLabel.className = 'toggle-wrap';
      muteLabel.dataset.action = 'stop-prop';
      muteLabel.title = '輸出此影片時移除背景音效';

      const muteInput = document.createElement('input');
      muteInput.type = 'checkbox';
      muteInput.dataset.action = 'row-mute';
      muteInput.dataset.id = video.id;
      muteInput.checked = Boolean(video.muteAudio);
      muteInput.setAttribute('aria-label', `移除 ${video.name} 背景音效`);
      muteLabel.appendChild(muteInput);
      muteLabel.appendChild(makeSpan('移除音效'));
      rowBottom.appendChild(muteLabel);

      const statusGroup = document.createElement('div');
      statusGroup.className = 'row-status-group';
      statusGroup.appendChild(statusPill);

      const rowActions = document.createElement('div');
      rowActions.className = 'row-actions';

      if (
        hasExport &&
        synced &&
        typeof video.exportResult.url === 'string' &&
        video.exportResult.url.startsWith('blob:')
      ) {
        const dlLink = document.createElement('a');
        dlLink.className = 'btn btn-success btn-sm';
        dlLink.href = video.exportResult.url;
        dlLink.download = video.exportResult.filename;
        dlLink.dataset.action = 'stop-prop';
        dlLink.textContent = '下載';
        rowActions.appendChild(dlLink);
      } else {
        const expBtn = document.createElement('button');
        expBtn.type = 'button';
        expBtn.className = 'btn btn-secondary btn-sm';
        expBtn.dataset.action = 'export-one';
        expBtn.dataset.id = video.id;
        expBtn.disabled = isExporting;
        expBtn.textContent = '輸出';
        rowActions.appendChild(expBtn);
      }

      const remBtn = document.createElement('button');
      remBtn.type = 'button';
      remBtn.className = 'btn btn-ghost btn-sm';
      remBtn.dataset.action = 'remove-one';
      remBtn.dataset.id = video.id;
      remBtn.setAttribute('aria-label', `移除 ${video.name}`);
      remBtn.textContent = '移除';
      rowActions.appendChild(remBtn);

      statusGroup.appendChild(rowActions);
      rowBottom.appendChild(statusGroup);
      li.appendChild(rowBottom);
      frag.appendChild(li);
    }

    el.queueList.replaceChildren(frag);
  }

  function drawEnergyCurve(video) {
    const canvas = el.energyCanvas;
    const track = el.timelineTrack;
    const rect = track.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    const dpr = window.devicePixelRatio || 1;
    const w = Math.round(rect.width * dpr);
    const h = Math.round(rect.height * dpr);
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }

    const ctx = canvas.getContext('2d');
    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, rect.width, rect.height);

    const samples = video.signals?.samples || [];
    const curve = video.selection?.curve || [];
    if (samples.length === 0) {
      ctx.restore();
      return;
    }

    const width = rect.width;
    const height = rect.height;
    const padTop = 18;
    const padBottom = 6;
    const usableH = Math.max(10, height - padTop - padBottom);
    const duration = Math.max(0.1, video.meta.duration);

    const xForSample = (i) => Math.max(0, Math.min(width, (samples[i].t / duration) * width));

    ctx.beginPath();
    for (let i = 0; i < samples.length; i++) {
      const x = i === samples.length - 1 ? width : xForSample(i);
      const y = height - padBottom - samples[i].motion * usableH;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.78)';
    ctx.lineWidth = 1.3;
    ctx.stroke();

    if (video.signals.hasAudio) {
      ctx.beginPath();
      for (let i = 0; i < samples.length; i++) {
        const x = i === samples.length - 1 ? width : xForSample(i);
        const y = height - padBottom - samples[i].audio * usableH;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.strokeStyle = 'rgba(167, 139, 250, 0.78)';
      ctx.lineWidth = 1.3;
      ctx.stroke();
    }

    if (curve.length === samples.length) {
      ctx.beginPath();
      ctx.moveTo(0, height);
      for (let i = 0; i < curve.length; i++) {
        const x = i === curve.length - 1 ? width : xForSample(i);
        const y = height - padBottom - curve[i] * usableH;
        ctx.lineTo(x, y);
      }
      ctx.lineTo(width, height);
      ctx.closePath();
      const grad = ctx.createLinearGradient(0, padTop, 0, height);
      grad.addColorStop(0, 'rgba(245, 158, 11, 0.34)');
      grad.addColorStop(1, 'rgba(245, 158, 11, 0.03)');
      ctx.fillStyle = grad;
      ctx.fill();

      ctx.beginPath();
      for (let i = 0; i < curve.length; i++) {
        const x = i === curve.length - 1 ? width : xForSample(i);
        const y = height - padBottom - curve[i] * usableH;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.strokeStyle = '#F59E0B';
      ctx.lineWidth = 2;
      ctx.stroke();
    }

    ctx.restore();
  }

  function updateSelectionWindowVisual(video) {
    const dur = Math.max(0.1, video.meta.duration);
    const { start, end, duration, outputDuration } = video.selection;
    const speed = video.speed || 1;
    const outSec = outputDuration || round2(duration / speed);
    const leftPct = Math.max(0, Math.min(100, (start / dur) * 100));
    const widthPct = Math.max(1.5, Math.min(100 - leftPct, (duration / dur) * 100));

    el.selectionWindow.style.left = `${leftPct}%`;
    el.selectionWindow.style.width = `${widthPct}%`;
    el.selectionWindowTag.textContent = `${formatSec(start)}s – ${formatSec(end)}s`;

    el.timecodeRange.textContent =
      speed < 1
        ? `原片 ${formatSec(start)} → ${formatSec(end)} 秒 (${speed}×)`
        : `${formatSec(start)} 秒 → ${formatSec(end)} 秒`;
    el.timecodeDuration.textContent = `輸出 ${formatSec(outSec)} 秒`;
  }

  function updatePlayheadVisual() {
    const video = getSelectedVideo();
    if (!video) return;

    if (state.previewMode === 'exported' && video.exportResult) {
      const t = el.playerVideo.currentTime || 0;
      const exportSpeed = video.exportResult.speed || 1;
      const absTime = video.selection.start + t * exportSpeed;
      const pct = Math.max(0, Math.min(100, (absTime / Math.max(0.1, video.meta.duration)) * 100));
      el.playheadCursor.style.left = `${pct}%`;
      el.playheadTimeText.textContent = `目前 ${formatSec(t)} 秒`;
      return;
    }

    const t = el.playerVideo.currentTime || 0;
    const pct = Math.max(0, Math.min(100, (t / Math.max(0.1, video.meta.duration)) * 100));
    el.playheadCursor.style.left = `${pct}%`;
    el.playheadTimeText.textContent = `目前 ${formatSec(t)} 秒`;
  }

  function updatePlayButtonState() {
    const paused = el.playerVideo.paused;
    const isPlayingAll = !paused && state.playAllMode;
    const isPlayingHighlight =
      !paused && !state.playAllMode && (state.previewMode === 'exported' || state.loopHighlight);
    const isPlayingFull =
      !paused && !state.playAllMode && state.previewMode === 'original' && !state.loopHighlight;

    el.playHighlightBtn.textContent = isPlayingHighlight
      ? state.previewMode === 'exported'
        ? '❚❚ 輸出'
        : '❚❚ 精華'
      : state.previewMode === 'exported'
        ? '▶ 輸出'
        : '▶ 精華';

    if (el.playFullBtn) {
      el.playFullBtn.textContent = isPlayingFull ? '❚❚ 原片' : '▶ 原片';
    }
    if (el.playAllHighlightsBtn) {
      el.playAllHighlightsBtn.textContent = isPlayingAll ? '❚❚ 全部' : '▶ 全部精華';
    }
    if (el.activeVideoBadge) {
      el.activeVideoBadge.classList.toggle('is-playing', !paused);
    }
    if (el.queueList) {
      const selectedRow = el.queueList.querySelector('.queue-row.is-selected');
      if (selectedRow) {
        selectedRow.classList.toggle('is-playing', !paused);
      }
    }
  }

  function getRenderedVideoBox(video) {
    const vpRect = el.videoViewport.getBoundingClientRect();
    if (vpRect.width <= 0 || vpRect.height <= 0 || !video) {
      return { left: 0, top: 0, width: 0, height: 0 };
    }
    const vidRatio = video.meta.width / Math.max(1, video.meta.height);
    const vpRatio = vpRect.width / vpRect.height;
    let renderW = vpRect.width;
    let renderH = vpRect.height;
    if (vidRatio > vpRatio) {
      renderH = vpRect.width / vidRatio;
    } else {
      renderW = vpRect.height * vidRatio;
    }
    return {
      left: (vpRect.width - renderW) / 2,
      top: (vpRect.height - renderH) / 2,
      width: renderW,
      height: renderH,
    };
  }

  function renderSubtitlePreview() {
    const video = getSelectedVideo();
    const cfg = state.subtitle;
    const lines = video && state.previewMode === 'original' ? buildSubtitleLines(video, cfg) : [];

    if (!video || state.previewMode !== 'original' || !cfg.enabled || lines.length === 0) {
      el.subtitlePreviewStage.classList.add('is-hidden');
      return;
    }

    const box = getRenderedVideoBox(video);
    if (box.width <= 0 || box.height <= 0) {
      el.subtitlePreviewStage.classList.add('is-hidden');
      return;
    }

    el.subtitlePreviewStage.classList.remove('is-hidden');
    el.subtitlePreviewStage.style.left = `${box.left}px`;
    el.subtitlePreviewStage.style.top = `${box.top}px`;
    el.subtitlePreviewStage.style.width = `${box.width}px`;
    el.subtitlePreviewStage.style.height = `${box.height}px`;

    const fontPx = Math.max(10, (box.height * (Number(cfg.sizePct) || 3.4)) / 100);
    const subFontPx = Math.max(9, fontPx * 0.78);
    const isShadow = cfg.style === 'shadow';
    const padX = isShadow ? Math.round(fontPx * 0.2) : Math.round(fontPx * 0.58);
    const padY = isShadow ? Math.round(fontPx * 0.12) : Math.round(fontPx * 0.34);

    const pBox = el.subtitlePreviewBox;
    const safeStyle = ['box', 'shadow', 'cinema'].includes(cfg.style) ? cfg.style : 'box';
    pBox.className = `subtitle-preview-box style-${safeStyle}`;
    pBox.style.padding = `${padY}px ${padX}px`;
    pBox.style.textAlign = cfg.align;
    pBox.style.left = `${cfg.xPct}%`;
    pBox.style.top = `${cfg.yPct}%`;

    const tx = cfg.align === 'center' ? '-50%' : cfg.align === 'right' ? '-100%' : '0%';
    const ty = cfg.valign === 'middle' ? '-50%' : cfg.valign === 'bottom' ? '-100%' : '0%';
    pBox.style.transform = `translate(${tx}, ${ty})`;

    pBox.replaceChildren();
    const mainEl = document.createElement('div');
    mainEl.className = 'subtitle-line-main';
    mainEl.style.fontSize = `${fontPx.toFixed(1)}px`;
    mainEl.textContent = lines[0];
    pBox.appendChild(mainEl);

    if (lines.length > 1) {
      const subEl = document.createElement('div');
      subEl.className = 'subtitle-line-sub';
      subEl.style.fontSize = `${subFontPx.toFixed(1)}px`;
      subEl.textContent = lines[1];
      pBox.appendChild(subEl);
    }
  }

  function renderSubtitlePanel(video) {
    const cfg = state.subtitle;
    el.subtitleEnabledCheckbox.checked = cfg.enabled;
    el.subtitleConfigBody.classList.toggle('is-hidden', !cfg.enabled);
    el.subtitleSizeSelect.value = String(cfg.sizePct);
    el.subtitleStyleSelect.value = cfg.style;
    el.subtitleLayoutSelect.value = cfg.layout;

    el.subShowCity.checked = cfg.showCity;
    el.subShowCountry.checked = cfg.showCountry;
    el.subShowDate.checked = cfg.showDate;
    el.subShowTime.checked = cfg.showTime;
    el.subShowSeconds.checked = cfg.showSeconds;
    el.subShowDevice.checked = cfg.showDevice;
    el.subShowCustom.checked = cfg.showCustom;

    el.subtitleXRange.value = String(cfg.xPct);
    el.subtitleYRange.value = String(cfg.yPct);
    el.subtitleXVal.textContent = `${cfg.xPct}%`;
    el.subtitleYVal.textContent = `${cfg.yPct}%`;

    for (const btn of el.subtitlePosGrid.querySelectorAll('.pos-btn')) {
      btn.classList.toggle('is-active', btn.dataset.pos === cfg.posPreset);
    }

    if (!video) return;
    const m = video.clipMeta || {};
    if (m.hasGps) {
      el.clipGpsBadge.textContent = m.city
        ? `已從 GPS 辨識：${m.city}`
        : '已讀取 GPS 座標';
    } else {
      el.clipGpsBadge.textContent = m.city ? `手動地點：${m.city}` : '原片無 GPS 地點';
    }

    if (document.activeElement !== el.clipCityInput) el.clipCityInput.value = m.city || '';
    if (document.activeElement !== el.clipCountryInput)
      el.clipCountryInput.value = m.country || '';
    if (document.activeElement !== el.clipDateInput) el.clipDateInput.value = m.date || '';
    if (document.activeElement !== el.clipTimeInput)
      el.clipTimeInput.value = m.timeSec || m.time || '';
    if (document.activeElement !== el.clipCustomTextInput)
      el.clipCustomTextInput.value = m.customText || '';
  }

  function renderStage(reloadVideoSrc = false) {
    const video = getSelectedVideo();
    if (!video) {
      el.emptyState.classList.remove('is-hidden');
      el.inspectorStage.classList.add('is-hidden');
      el.playerVideo.pause();
      el.playerVideo.replaceChildren();
      el.playerVideo.removeAttribute('src');
      el.playerVideo.load();
      return;
    }

    el.emptyState.classList.add('is-hidden');
    el.inspectorStage.classList.remove('is-hidden');

    updateActiveVideoBadge();
    el.activeVideoName.textContent = video.name;
    const effOutFps = computeEffectiveOutputFps(video.meta.fps, video.speed || 1);
    const fpsLabel =
      video.meta.isSlowMo || (video.speed && video.speed < 1)
        ? `慢動作 ${formatFps(video.meta.displayFps)} fps → 輸出 ${formatFps(effOutFps.displayFps)} fps`
        : `${formatFps(video.meta.displayFps)} fps`;
    el.activeVideoMeta.textContent = `${video.meta.width} × ${video.meta.height} · ${fpsLabel} · ${formatBytes(video.meta.sizeBytes)} · 原長 ${formatSec(video.meta.duration)} 秒`;

    const hasExport = Boolean(video.exportResult);
    if (el.previewModeGroup) {
      el.previewModeGroup.classList.toggle('is-hidden', !hasExport);
    }
    el.modeExportedBtn.disabled = !hasExport;
    if (state.previewMode === 'exported' && !hasExport) {
      state.previewMode = 'original';
    }
    el.modeOriginalBtn.classList.toggle('is-active', state.previewMode === 'original');
    el.modeOriginalBtn.setAttribute('aria-pressed', String(state.previewMode === 'original'));
    el.modeExportedBtn.classList.toggle('is-active', state.previewMode === 'exported');
    el.modeExportedBtn.setAttribute('aria-pressed', String(state.previewMode === 'exported'));

    el.scoreBadge.textContent = `精華評分 ${video.selection.score} 分`;
    el.reasonText.textContent = video.selection.reason;
    el.clampedBadge.classList.toggle('is-hidden', !video.selection.clamped);
    el.legendAudio.classList.toggle('is-hidden', !video.signals.hasAudio);

    const bd = video.selection.breakdown || { motion: 0, audio: 0, visual: 0 };
    el.breakdownText.textContent = video.signals.hasAudio
      ? `動態 ${Math.round(bd.motion * 100)} · 聲音 ${Math.round(bd.audio * 100)} · 質感 ${Math.round(bd.visual * 100)}`
      : `動態 ${Math.round(bd.motion * 100)} · 質感 ${Math.round(bd.visual * 100)}`;

    el.activeSecondsInput.value = video.selection.targetSeconds;
    if (el.clipSecondsInput) {
      el.clipSecondsInput.value = video.selection.targetSeconds;
    }
    if (el.clipPresetPills) {
      for (const btn of el.clipPresetPills.querySelectorAll('.pill-btn')) {
        const val = Number(btn.dataset.seconds);
        btn.classList.toggle('is-active', Math.abs(val - video.selection.targetSeconds) < 0.01);
      }
    }
    if (el.clipStrategyControl) {
      const clipStrat = video.strategy || state.strategy;
      for (const btn of el.clipStrategyControl.querySelectorAll('.seg-btn')) {
        const active = btn.dataset.strategy === clipStrat;
        btn.classList.toggle('is-active', active);
        btn.setAttribute('aria-pressed', String(active));
      }
    }
    el.activeSpeedSelect.value = String(video.speed || 1);
    el.activeMuteCheckbox.checked = Boolean(video.muteAudio);
    el.playerVideo.muted = state.previewMode === 'original' ? Boolean(video.muteAudio) : false;
    el.playerVideo.playbackRate = state.previewMode === 'original' ? video.speed || 1 : 1;
    el.exportSingleBtn.disabled = state.exportingProgress.has(video.id) || state.isBusy;

    if (hasExport) {
      el.activeExportMeta.classList.remove('is-hidden');
      const synced = isExportSynced(video);
      el.activeExportInfo.textContent = synced
        ? `已輸出：${video.exportResult.filename} (${formatBytes(video.exportResult.sizeBytes)})`
        : `舊輸出檔：${video.exportResult.filename}（區間已調整，可重新輸出）`;
      if (typeof video.exportResult.url === 'string' && video.exportResult.url.startsWith('blob:')) {
        el.activeDownloadLink.href = video.exportResult.url;
      } else {
        el.activeDownloadLink.removeAttribute('href');
      }
      el.activeDownloadLink.download = video.exportResult.filename;
      if (el.activeShareBtn) {
        el.activeShareBtn.classList.toggle('is-hidden', !canShareVideoBlob());
      }
    } else {
      el.activeExportMeta.classList.add('is-hidden');
    }

    if (el.timelineFilmstrip.getAttribute('src') !== video.filmstripUrl) {
      el.timelineFilmstrip.src = video.filmstripUrl;
    }

    updateSelectionWindowVisual(video);
    renderSubtitlePanel(video);
    updateCombinedExportUI();
    requestAnimationFrame(() => {
      drawEnergyCurve(video);
      renderSubtitlePreview();
    });

    if (reloadVideoSrc) {
      const targetSrc =
        state.previewMode === 'exported' && video.exportResult
          ? video.exportResult.url
          : video.objectUrl;
      const targetMime =
        state.previewMode === 'exported' && video.exportResult
          ? video.exportResult.mimeType || 'video/mp4'
          : inferVideoMime(video.file);
      el.playerVideo.pause();
      el.playerVideo.loop = state.previewMode === 'exported';
      attachAndLoadVideo(el.playerVideo, {
        url: targetSrc,
        mime: targetMime,
        useSourceTag: IS_IOS,
      });
      updatePlayButtonState();
    }
  }

  function selectVideoById(id) {
    if (state.selectedId === id) return;
    state.selectedId = id;
    state.previewMode = 'original';
    state.loopHighlight = true;
    renderQueue();
    scrollSelectedQueueRowIntoView();
    renderStage(true);
  }

  async function handleSelectedFiles(fileList) {
    const files = Array.from(fileList || []).filter(
      (f) => f.type.startsWith('video/') || VIDEO_EXT_RE.test(f.name)
    );
    if (files.length === 0) {
      showBanner('未偵測到支援的影片格式（支援 MP4、MOV、M4V、MKV、WebM）', 'error');
      return;
    }
    if (state.isBusy) return;

    state.isBusy = true;
    hideBanner();
    updateTopBarState();

    const total = files.length;
    let completed = 0;
    const failures = [];

    setProgress(true, `準備分析 ${total} 支影片...`, 0, total);

    try {
      await runWithConcurrency(files, ANALYSIS_CONCURRENCY, async (file) => {
        setProgress(true, `分析動態與聲音中：${file.name}`, completed, total);
        try {
          const record = await analyzeLocalVideoFile(
            file,
            state.globalSeconds,
            state.strategy
          );
          const wasEmpty = state.videos.length === 0;
          state.videos.push(record);
          if (wasEmpty) {
            state.selectedId = record.id;
            renderStage(true);
          }
        } catch (err) {
          failures.push(`${file.name}（${err.message}）`);
        }
        completed++;
        setProgress(true, `已完成分析 ${completed} / ${total}`, completed, total);
        renderQueue();
      });

      if (failures.length > 0) {
        showBanner(`部分影片無法解析：${failures.join('、')}`, 'error');
      } else {
        showBanner(`已完成 ${completed} 支影片分析，並自動挑出最佳精華區段`, 'success');
      }
    } finally {
      state.isBusy = false;
      setProgress(false);
      renderQueue();
      renderStage(false);
    }
  }

  function reselectVideo(videoId, targetSeconds, strategy) {
    const video = state.videos.find((v) => v.id === videoId);
    if (!video) return;
    const effStrategy = strategy || video.strategy || state.strategy;
    video.strategy = effStrategy;
    video.selection = selectHighlight(video.signals, targetSeconds, effStrategy, video.speed || 1);
    renderQueue();
    if (state.selectedId === videoId) {
      renderStage(false);
      if (state.previewMode === 'original' && !el.playerVideo.paused) {
        el.playerVideo.currentTime = video.selection.start;
      }
    }
  }

  function applySecondsToAll(secondsVal) {
    const sec = Math.max(0.5, Math.min(120, Number(secondsVal) || 2));
    if (state.videos.length > 0) {
      const ok = window.confirm(`確定要將全部 ${state.videos.length} 支短片的秒數替換為 ${sec} 秒嗎？`);
      if (!ok) {
        el.globalSecondsInput.value = state.globalSeconds;
        updateTopBarState();
        return;
      }
    }
    state.globalSeconds = sec;
    el.globalSecondsInput.value = sec;
    if (!state.subFolderCustom) {
      state.subFolderName = `highlights_${sec}s`;
      el.subFolderInput.value = state.subFolderName;
      updateOutputTargetUI();
    }
    updateTopBarState();

    if (state.videos.length === 0) return;
    for (const v of state.videos) {
      const clipStrat = v.strategy || state.strategy;
      v.selection = selectHighlight(v.signals, sec, clipStrat, v.speed || 1);
    }
    renderQueue();
    renderStage(false);
    showBanner(`已將全部 ${state.videos.length} 支影片套用為 ${sec} 秒並重新鎖定精華`, 'success');
  }

  function applyStrategyToAll(strategy) {
    if (state.videos.length > 0) {
      const label = STRATEGY_LABELS[strategy] || strategy;
      const ok = window.confirm(
        `確定要將全部 ${state.videos.length} 支短片的挑選偏好替換為「${label}」嗎？`
      );
      if (!ok) return;
    }
    state.strategy = strategy;
    for (const btn of el.strategyControl.querySelectorAll('.seg-btn')) {
      const active = btn.dataset.strategy === strategy;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', String(active));
    }
    if (state.videos.length === 0) return;
    for (const v of state.videos) {
      v.strategy = strategy;
      v.selection = selectHighlight(v.signals, v.selection.targetSeconds, strategy, v.speed || 1);
    }
    renderQueue();
    renderStage(false);
    showBanner(
      `已將全部 ${state.videos.length} 支影片的挑選偏好替換為「${STRATEGY_LABELS[strategy] || strategy}」`,
      'success'
    );
  }

  function updateRowProgressText(videoId, pct) {
    const escapedId =
      typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
        ? CSS.escape(videoId)
        : String(videoId).replace(/["\\]/g, '\\$&');
    const pill = el.queueList.querySelector(
      `.queue-row[data-id="${escapedId}"] .row-status-group .status-pill`
    );
    if (pill) {
      pill.textContent = `輸出中 ${pct}%`;
    }
  }

  async function exportSingle(videoId) {
    const video = state.videos.find((v) => v.id === videoId);
    if (!video || state.exportingProgress.has(videoId)) return;

    el.playerVideo.pause();
    ensureAudioContext();
    state.exportingProgress.set(videoId, 0);
    state.errorById.delete(videoId);
    renderQueue();
    renderStage(false);

    try {
      const result = await exportSingleVideoBlob(
        video,
        {
          start: video.selection.start,
          duration: video.selection.duration,
          quality: state.quality,
          fade: state.fade,
          speed: video.speed || 1,
          muteAudio: Boolean(video.muteAudio),
          subtitle: { ...state.subtitle },
        },
        (pct) => {
          state.exportingProgress.set(videoId, pct);
          updateRowProgressText(videoId, pct);
        }
      );
      if (video.exportResult?.url) {
        URL.revokeObjectURL(video.exportResult.url);
      }
      video.exportResult = result;

      const subFolder = getActiveSubFolderName();
      if (state.outputParentHandle) {
        try {
          await writeBlobToSubFolder(
            state.outputParentHandle,
            subFolder,
            result.filename,
            result.blob
          );
          showBanner(
            `已輸出精華短片至「${state.outputParentHandle.name} / ${subFolder} / ${result.filename}」`,
            'success'
          );
        } catch {
          triggerBlobDownload(result.url, result.filename);
          showBanner(
            `已輸出並下載精華短片：${result.filename} (${formatBytes(result.sizeBytes)})`,
            'success'
          );
        }
      } else {
        triggerBlobDownload(result.url, result.filename);
        showBanner(
          `已輸出並下載精華短片：${result.filename} (${formatBytes(result.sizeBytes)})`,
          'success'
        );
      }
    } catch (err) {
      state.errorById.set(videoId, err.message);
      showBanner(`輸出 ${video.name} 失敗：${err.message}`, 'error');
    } finally {
      state.exportingProgress.delete(videoId);
      renderQueue();
      renderStage(false);
    }
  }

  function computeBatchConcurrency(videoList) {
    if (IS_MOBILE) return 1;
    const hasWebCodecs =
      typeof window.VideoEncoder === 'function' && typeof window.VideoFrame === 'function';
    if (!hasWebCodecs) return 1;
    const hasHeavyVideo = videoList.some(
      (v) => v.meta.width > 2048 || v.meta.height > 2048 || (v.meta.fps || 30) > 35
    );
    const cap = hasHeavyVideo ? 2 : EXPORT_CONCURRENCY_MAX;
    return Math.max(1, Math.min(cap, videoList.length));
  }

  async function exportBatchAll() {
    if (state.isBusy || state.videos.length === 0) return;
    el.playerVideo.pause();
    ensureAudioContext();

    const subFolder = getActiveSubFolderName();

    // If browser supports direct folder write and user hasn't chosen a folder yet, ask once inside user gesture
    if (!state.outputParentHandle && SUPPORTS_DIR_PICKER) {
      try {
        const chosen = await window.showDirectoryPicker({ mode: 'readwrite' });
        state.outputParentHandle = chosen;
        updateOutputTargetUI();
      } catch {
        // User skipped or file:// restricted -> proceed with automatic separate downloads
      }
    }

    state.isBusy = true;
    hideBanner();
    const total = state.videos.length;
    const normalVideos = state.videos.filter((v) => (v.meta.fps || 30) < 100);
    const slowMoVideos = state.videos.filter((v) => (v.meta.fps || 30) >= 100);
    const parallelConcurrency =
      normalVideos.length > 0 ? computeBatchConcurrency(normalVideos) : 1;
    let finished = 0;
    let okCount = 0;
    let savedToDirCount = 0;
    let failCount = 0;
    const usedFilenames = new Set();
    const frameDropRetries = [];

    // Serialize filesystem writes via promise queue so parallel encoders never race on folder I/O
    let writeChain = Promise.resolve();
    const enqueueDiskWrite = (task) => {
      const next = writeChain.then(task, task);
      writeChain = next.catch(() => {});
      return next;
    };

    let subDirHandle = null;
    if (state.outputParentHandle) {
      try {
        subDirHandle = await state.outputParentHandle.getDirectoryHandle(subFolder, {
          create: true,
        });
      } catch {
        subDirHandle = null;
      }
    }

    const reserveUniqueFilename = (rawFilename) => {
      let name = rawFilename;
      if (usedFilenames.has(name)) {
        const dotIdx = name.lastIndexOf('.');
        const base = dotIdx > 0 ? name.slice(0, dotIdx) : name;
        const extPart = dotIdx > 0 ? name.slice(dotIdx) : '';
        let seq = 2;
        while (usedFilenames.has(`${base}_${seq}${extPart}`)) seq++;
        name = `${base}_${seq}${extPart}`;
      }
      usedFilenames.add(name);
      return name;
    };

    const persistExportResult = async (result) => {
      if (!subDirHandle) return false;
      return enqueueDiskWrite(async () => {
        for (let wAttempt = 0; wAttempt < 2; wAttempt++) {
          try {
            await writeBlobToDirHandle(subDirHandle, result.filename, result.blob);
            return true;
          } catch {
            /* retry once */
          }
        }
        return false;
      });
    };

    for (const v of state.videos) {
      state.exportingProgress.set(v.id, 0);
      state.errorById.delete(v.id);
    }
    renderQueue();
    renderStage(false);
    const initLabel =
      normalVideos.length > 0
        ? `正在同時輸出多支短片（並行 ${parallelConcurrency} 路 · 請保持此分頁在前景）...`
        : '正在專注輸出慢動作高幀率影片（請保持此分頁在前景）...';
    setProgress(true, initLabel, 0, total);

    try {
      const processBatchItem = async (video, isParallelRun) => {
        try {
          let result = null;
          let lastExportErr = null;
          for (let attempt = 0; attempt < 2; attempt++) {
            try {
              result = await exportSingleVideoBlob(
                video,
                {
                  start: video.selection.start,
                  duration: video.selection.duration,
                  quality: state.quality,
                  fade: state.fade,
                  speed: video.speed || 1,
                  muteAudio: Boolean(video.muteAudio),
                  subtitle: { ...state.subtitle },
                },
                (pct) => {
                  state.exportingProgress.set(video.id, pct);
                  updateRowProgressText(video.id, pct);
                }
              );
              lastExportErr = null;
              break;
            } catch (err) {
              lastExportErr = err;
            }
          }
          if (lastExportErr || !result) {
            throw lastExportErr || new Error('輸出失敗');
          }

          // If parallel contention caused > 10% dropped frames, queue for clean solo re-encode
          if (
            isParallelRun &&
            result.frameCount &&
            result.expectedFrames &&
            result.expectedFrames >= 10 &&
            result.frameCount < result.expectedFrames * 0.9
          ) {
            URL.revokeObjectURL(result.url);
            frameDropRetries.push(video);
            return;
          }

          result.filename = reserveUniqueFilename(result.filename);

          if (video.exportResult?.url) {
            URL.revokeObjectURL(video.exportResult.url);
          }
          video.exportResult = result;
          okCount++;

          if (subDirHandle) {
            const written = await persistExportResult(result);
            if (written) {
              savedToDirCount++;
            } else {
              triggerBlobDownload(result.url, result.filename);
            }
          }
        } catch (err) {
          state.errorById.set(video.id, err.message);
          failCount++;
        } finally {
          if (!frameDropRetries.includes(video)) {
            state.exportingProgress.delete(video.id);
            finished++;
            setProgress(
              true,
              `輸出進度（請保持分頁在前景）：${finished} / ${total}`,
              finished,
              total
            );
            renderQueue();
            if (state.selectedId === video.id) {
              renderStage(false);
            }
          }
        }
      };

      if (normalVideos.length > 0) {
        await runWithConcurrency(normalVideos, parallelConcurrency, (v) =>
          processBatchItem(v, parallelConcurrency > 1)
        );
      }
      for (const slowVid of slowMoVideos) {
        setProgress(
          true,
          `正在專注處理慢動作高幀率影片：${slowVid.name} (${finished} / ${total})`,
          finished,
          total
        );
        await processBatchItem(slowVid, false);
      }

      // Solo safety-net pass only for any clip that detected frame drops under parallel load
      for (const video of frameDropRetries) {
        try {
          state.exportingProgress.set(video.id, 0);
          setProgress(true, `偵測到負載較高，正在單獨補錄確保滿幀：${video.name}`, finished, total);
          const result = await exportSingleVideoBlob(
            video,
            {
              start: video.selection.start,
              duration: video.selection.duration,
              quality: state.quality,
              fade: state.fade,
              speed: video.speed || 1,
              muteAudio: Boolean(video.muteAudio),
              subtitle: { ...state.subtitle },
              forceSlowDecodeRate: 0.35,
            },
            (pct) => {
              state.exportingProgress.set(video.id, pct);
              updateRowProgressText(video.id, pct);
            }
          );
          result.filename = reserveUniqueFilename(result.filename);
          if (video.exportResult?.url) {
            URL.revokeObjectURL(video.exportResult.url);
          }
          video.exportResult = result;
          okCount++;
          if (subDirHandle) {
            const written = await persistExportResult(result);
            if (written) {
              savedToDirCount++;
            } else {
              triggerBlobDownload(result.url, result.filename);
            }
          }
        } catch (err) {
          state.errorById.set(video.id, err.message);
          failCount++;
        } finally {
          state.exportingProgress.delete(video.id);
          finished++;
          setProgress(true, `補錄完成進度：${finished} / ${total}`, finished, total);
          renderQueue();
          if (state.selectedId === video.id) {
            renderStage(false);
          }
        }
      }

      if (failCount === 0) {
        if (subDirHandle && savedToDirCount === okCount) {
          showBanner(
            `一鍵同時輸出完成！共 ${okCount} 支短片已全部寫入「${state.outputParentHandle.name} / ${subFolder}」資料夾`,
            'success'
          );
        } else if (subDirHandle && savedToDirCount > 0) {
          showBanner(
            `已完成全部 ${okCount} 支短片（${savedToDirCount} 支寫入「${subFolder}」，其餘已自動下載）`,
            'success'
          );
        } else if (IS_MOBILE && okCount > 1) {
          showBanner(
            `已完成全部 ${okCount} 支精華短片！請至「清單」逐支下載／分享保存，或點選下方合併成一部影片`,
            'success'
          );
        } else {
          downloadAllSeparate();
          showBanner(
            `已完成全部 ${okCount} 支精華短片並自動分別下載；亦可點選「打包下載 ZIP」取得含 ${subFolder} 子資料夾的壓縮檔`,
            'success'
          );
        }
      } else {
        showBanner(`已完成 ${okCount} 支，另有 ${failCount} 支輸出失敗`, 'error');
      }
    } finally {
      state.isBusy = false;
      setTimeout(() => setProgress(false), 700);
      renderQueue();
      renderStage(false);
    }
  }

  function downloadAllSeparate() {
    const ready = state.videos.filter((v) => v.exportResult?.url);
    if (ready.length === 0) return;

    ready.forEach((v, idx) => {
      setTimeout(() => {
        triggerBlobDownload(v.exportResult.url, v.exportResult.filename);
      }, idx * 260);
    });
  }

  async function downloadZipBatch() {
    const ready = state.videos.filter((v) => v.exportResult?.blob);
    if (ready.length === 0) return;

    const subFolder = getActiveSubFolderName();
    el.downloadZipBtn.disabled = true;
    try {
      const entries = [];
      for (const v of ready) {
        const buf = await v.exportResult.blob.arrayBuffer();
        entries.push({
          name: `${subFolder}/${v.exportResult.filename}`,
          data: new Uint8Array(buf),
        });
      }
      const zipBytes = buildZipBytes(entries);
      const zipBlob = new Blob([zipBytes], { type: 'application/zip' });
      const zipUrl = URL.createObjectURL(zipBlob);
      triggerBlobDownload(zipUrl, `${subFolder}_${ready.length}clips.zip`);
      setTimeout(() => URL.revokeObjectURL(zipUrl), 15000);
      showBanner(`已打包下載含 ${subFolder} 子資料夾的 ZIP 壓縮檔（共 ${ready.length} 支短片）`, 'success');
    } catch (err) {
      showBanner(`打包 ZIP 失敗：${err.message}`, 'error');
    } finally {
      updateTopBarState();
    }
  }

  function revokeVideoUrls(video) {
    if (video.objectUrl) URL.revokeObjectURL(video.objectUrl);
    if (video.exportResult?.url) URL.revokeObjectURL(video.exportResult.url);
  }

  function removeVideo(id) {
    const idx = state.videos.findIndex((v) => v.id === id);
    if (idx < 0) return;
    const [removed] = state.videos.splice(idx, 1);
    revokeVideoUrls(removed);
    state.errorById.delete(id);
    if (state.selectedId === id) {
      state.selectedId = state.videos[0]?.id || null;
      state.previewMode = 'original';
      renderStage(true);
    }
    renderQueue();
  }

  async function shareCombinedVideo() {
    const res = state.combinedExportResult;
    if (!res?.blob || !canShareVideoBlob()) return;
    try {
      const file = new File([res.blob], res.filename, { type: res.mimeType || 'video/mp4' });
      if (navigator.canShare && !navigator.canShare({ files: [file] })) {
        triggerBlobDownload(res.url, res.filename);
        return;
      }
      await navigator.share({ files: [file], title: res.filename });
    } catch (err) {
      if (err?.name === 'AbortError') return;
      triggerBlobDownload(res.url, res.filename);
    }
  }

  async function exportCombinedAll() {
    if (state.videos.length === 0 || state.isBusy) return;
    const videos = [...state.videos];
    const total = videos.length;
    const subFolder = getActiveSubFolderName();

    state.isBusy = true;
    el.playerVideo.pause();
    updateTopBarState();
    setProgress(true, `準備合併 ${total} 支精華影片...`, 0, 100);

    try {
      let subDirHandle = null;
      if (state.outputParentHandle) {
        try {
          subDirHandle = await ensureOutputSubDirectory();
        } catch (err) {
          showBanner(`無法存取指定輸出資料夾，將改為下載合併檔案：${err.message}`, 'error');
        }
      }

      const result = await exportCombinedVideoBlob(
        videos,
        {
          quality: state.quality,
          fade: state.fade,
          subtitle: state.subtitle,
        },
        ({ clipIndex, totalClips, clipName, pct }) => {
          setProgress(
            true,
            `合併中 (${clipIndex + 1} / ${totalClips})：${clipName}`,
            pct,
            100
          );
        }
      );

      if (state.combinedExportResult?.url) {
        URL.revokeObjectURL(state.combinedExportResult.url);
      }
      state.combinedExportResult = result;

      let savedToDir = false;
      if (subDirHandle) {
        try {
          await writeBlobToDirectory(subDirHandle, result.filename, result.blob);
          savedToDir = true;
        } catch {
          savedToDir = false;
        }
      }

      if (savedToDir) {
        showBanner(
          `合併完成！共 ${total} 支精華（${formatSec(result.outputDuration)} 秒）已寫入「${state.outputParentHandle.name} / ${subFolder} / ${result.filename}」`,
          'success'
        );
      } else if (IS_MOBILE) {
        showBanner(
          `合併完成！共 ${total} 支精華（${formatSec(result.outputDuration)} 秒），請點選下方「下載合併影片」或「分享／存到相簿」保存`,
          'success'
        );
      } else {
        triggerBlobDownload(result.url, result.filename);
        showBanner(
          `合併完成！已將 ${total} 支精華合併為「${result.filename}」（${formatSec(result.outputDuration)} 秒）並開始下載`,
          'success'
        );
      }
    } catch (err) {
      showBanner(`合併輸出失敗：${err.message}`, 'error');
    } finally {
      state.isBusy = false;
      setTimeout(() => setProgress(false), 700);
      renderQueue();
      renderStage(false);
    }
  }

  function clearAllVideos() {
    if (state.videos.length === 0 || state.isBusy) return;
    for (const v of state.videos) {
      revokeVideoUrls(v);
    }
    if (state.combinedExportResult?.url) {
      URL.revokeObjectURL(state.combinedExportResult.url);
    }
    state.combinedExportResult = null;
    state.videos = [];
    state.selectedId = null;
    state.errorById.clear();
    renderQueue();
    renderStage(true);
    hideBanner();
  }

  function togglePlayHighlight() {
    const video = getSelectedVideo();
    if (!video) return;

    const isPlayingHighlight =
      !el.playerVideo.paused &&
      !state.playAllMode &&
      (state.previewMode === 'exported' || state.loopHighlight);
    state.playAllMode = false;
    if (isPlayingHighlight) {
      el.playerVideo.pause();
      updatePlayButtonState();
      return;
    }

    state.loopHighlight = state.previewMode === 'original';
    el.playerVideo.playbackRate = state.previewMode === 'original' ? video.speed || 1 : 1;
    if (state.previewMode === 'original') {
      const { start, end } = video.selection;
      if (el.playerVideo.currentTime < start || el.playerVideo.currentTime >= end - 0.05) {
        el.playerVideo.currentTime = start;
      }
    }
    el.playerVideo.play().catch(() => {});
    updatePlayButtonState();
  }

  function playFullSource() {
    const video = getSelectedVideo();
    if (!video) return;

    const isPlayingFull =
      !el.playerVideo.paused &&
      !state.playAllMode &&
      state.previewMode === 'original' &&
      !state.loopHighlight;
    state.playAllMode = false;
    if (isPlayingFull) {
      el.playerVideo.pause();
      updatePlayButtonState();
      return;
    }

    if (state.previewMode !== 'original') {
      state.previewMode = 'original';
      renderStage(true);
    }
    state.loopHighlight = false;
    el.playerVideo.playbackRate = video.speed || 1;
    if (el.playerVideo.currentTime >= video.meta.duration - 0.1) {
      el.playerVideo.currentTime = 0;
    }
    el.playerVideo.play().catch(() => {});
    updatePlayButtonState();
  }

  function togglePlayAllHighlights() {
    if (state.videos.length === 0) return;

    if (state.playAllMode && !el.playerVideo.paused) {
      state.playAllMode = false;
      el.playerVideo.pause();
      updatePlayButtonState();
      return;
    }

    const first = state.videos[0];
    state.playAllMode = true;
    state.previewMode = 'original';
    state.loopHighlight = true;

    if (state.selectedId !== first.id) {
      state.selectedId = first.id;
      renderQueue();
      scrollSelectedQueueRowIntoView();
      renderStage(true);
    } else {
      el.playerVideo.playbackRate = first.speed || 1;
      el.playerVideo.currentTime = first.selection.start;
      el.playerVideo.play().catch(() => {});
    }
    updatePlayButtonState();
  }

  function advancePlayAllToNextClip() {
    const idx = state.videos.findIndex((v) => v.id === state.selectedId);
    if (idx < 0 || idx + 1 >= state.videos.length) {
      state.playAllMode = false;
      el.playerVideo.pause();
      updatePlayButtonState();
      return;
    }
    const nextVideo = state.videos[idx + 1];
    state.selectedId = nextVideo.id;
    state.previewMode = 'original';
    state.loopHighlight = true;
    renderQueue();
    scrollSelectedQueueRowIntoView();
    renderStage(true);
    updatePlayButtonState();
  }

  function stopPlayheadLoop() {
    if (state.rafId !== null) {
      cancelAnimationFrame(state.rafId);
      state.rafId = null;
    }
  }

  function startPlayheadLoop() {
    if (state.rafId !== null) return;
    function tick() {
      const video = getSelectedVideo();
      if (!video || el.playerVideo.paused) {
        state.rafId = null;
        return;
      }
      if (state.previewMode === 'original' && state.loopHighlight) {
        const { start, end } = video.selection;
        if (el.playerVideo.currentTime >= end - 0.03) {
          if (state.playAllMode) {
            state.rafId = null;
            advancePlayAllToNextClip();
            return;
          }
          el.playerVideo.currentTime = start;
        } else if (el.playerVideo.currentTime < start - 0.2) {
          el.playerVideo.currentTime = start;
        }
      }
      updatePlayheadVisual();
      state.rafId = requestAnimationFrame(tick);
    }
    state.rafId = requestAnimationFrame(tick);
  }

  function bindTimelineInteractions() {
    el.selectionWindow.addEventListener('pointerdown', (e) => {
      const video = getSelectedVideo();
      if (!video || video.selection.clamped) return;
      e.stopPropagation();
      e.preventDefault();

      if (state.previewMode !== 'original') {
        state.previewMode = 'original';
        renderStage(true);
      }

      el.playerVideo.pause();
      el.selectionWindow.setPointerCapture(e.pointerId);
      const rect = el.timelineTrack.getBoundingClientRect();

      state.dragState = {
        pointerId: e.pointerId,
        startX: e.clientX,
        origStart: video.selection.start,
        clipDur: video.selection.duration,
        trackWidth: Math.max(1, rect.width),
        videoId: video.id,
        moved: false,
      };
    });

    el.selectionWindow.addEventListener('pointermove', (e) => {
      const ds = state.dragState;
      if (!ds || e.pointerId !== ds.pointerId) return;
      const video = state.videos.find((v) => v.id === ds.videoId);
      if (!video) return;

      const dx = e.clientX - ds.startX;
      if (Math.abs(dx) > 2) ds.moved = true;

      const deltaSec = (dx / ds.trackWidth) * video.meta.duration;
      const maxStart = Math.max(0, video.meta.duration - ds.clipDur);
      const nextStart = round2(Math.max(0, Math.min(maxStart, ds.origStart + deltaSec)));
      const nextEnd = round2(Math.min(video.meta.duration, nextStart + ds.clipDur));

      updateManualSelection(video, nextStart, nextEnd);
      updateSelectionWindowVisual(video);
      if (el.playerVideo.readyState >= 1) {
        el.playerVideo.currentTime = nextStart;
        updatePlayheadVisual();
      }
    });

    const finishDrag = (e) => {
      const ds = state.dragState;
      if (!ds || e.pointerId !== ds.pointerId) return;
      state.dragState = null;
      try {
        el.selectionWindow.releasePointerCapture(e.pointerId);
      } catch {
        /* ignore */
      }
      const video = state.videos.find((v) => v.id === ds.videoId);
      if (video && ds.moved) {
        renderQueue();
        if (state.selectedId === video.id) renderStage(false);
      }
    };

    el.selectionWindow.addEventListener('pointerup', finishDrag);
    el.selectionWindow.addEventListener('pointercancel', finishDrag);

    el.timelineTrack.addEventListener('click', (e) => {
      const video = getSelectedVideo();
      if (!video) return;
      if (e.target.closest('.selection-window') && !e.shiftKey) return;

      const rect = el.timelineTrack.getBoundingClientRect();
      const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
      const clickTime = ratio * video.meta.duration;

      if (e.shiftKey && !video.selection.clamped) {
        const clipDur = video.selection.duration;
        const maxStart = Math.max(0, video.meta.duration - clipDur);
        const nextStart = round2(Math.max(0, Math.min(maxStart, clickTime - clipDur / 2)));
        const nextEnd = round2(Math.min(video.meta.duration, nextStart + clipDur));
        updateManualSelection(video, nextStart, nextEnd);
        renderQueue();
        renderStage(false);
      }

      if (state.previewMode === 'original' && el.playerVideo.readyState >= 1) {
        state.loopHighlight =
          clickTime >= video.selection.start && clickTime <= video.selection.end;
        el.playerVideo.currentTime = clickTime;
        updatePlayheadVisual();
      }
    });

    const ro = new ResizeObserver(() => {
      const video = getSelectedVideo();
      if (video) {
        drawEnergyCurve(video);
        renderSubtitlePreview();
      }
    });
    ro.observe(el.timelineTrack);
    ro.observe(el.videoViewport);

    // Direct drag-to-reposition subtitle on video viewport
    el.subtitlePreviewBox.addEventListener('pointerdown', (e) => {
      const video = getSelectedVideo();
      if (!video || !state.subtitle.enabled) return;
      e.preventDefault();
      e.stopPropagation();
      el.subtitlePreviewBox.setPointerCapture(e.pointerId);
      const stageRect = el.subtitlePreviewStage.getBoundingClientRect();
      state.subtitleDragState = {
        pointerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        origXPct: state.subtitle.xPct,
        origYPct: state.subtitle.yPct,
        stageW: Math.max(1, stageRect.width),
        stageH: Math.max(1, stageRect.height),
      };
    });

    el.subtitlePreviewBox.addEventListener('pointermove', (e) => {
      const ds = state.subtitleDragState;
      if (!ds || e.pointerId !== ds.pointerId) return;
      const dxPct = ((e.clientX - ds.startX) / ds.stageW) * 100;
      const dyPct = ((e.clientY - ds.startY) / ds.stageH) * 100;
      const nextX = Math.max(2, Math.min(98, Math.round(ds.origXPct + dxPct)));
      const nextY = Math.max(4, Math.min(96, Math.round(ds.origYPct + dyPct)));
      state.subtitle.xPct = nextX;
      state.subtitle.yPct = nextY;
      state.subtitle.posPreset = 'custom';
      renderSubtitlePanel(getSelectedVideo());
      renderSubtitlePreview();
    });

    const finishSubDrag = (e) => {
      const ds = state.subtitleDragState;
      if (!ds || e.pointerId !== ds.pointerId) return;
      state.subtitleDragState = null;
      try {
        el.subtitlePreviewBox.releasePointerCapture(e.pointerId);
      } catch {
        /* ignore */
      }
      renderQueue();
    };
    el.subtitlePreviewBox.addEventListener('pointerup', finishSubDrag);
    el.subtitlePreviewBox.addEventListener('pointercancel', finishSubDrag);
  }

  function bindSubtitleControls() {
    const updateSubAndRefresh = () => {
      renderSubtitlePanel(getSelectedVideo());
      renderSubtitlePreview();
      renderQueue();
    };

    el.subtitleEnabledCheckbox.addEventListener('change', (e) => {
      state.subtitle.enabled = e.target.checked;
      updateSubAndRefresh();
    });

    el.subtitleSizeSelect.addEventListener('change', (e) => {
      state.subtitle.sizePct = Number(e.target.value) || 3.4;
      updateSubAndRefresh();
    });

    el.subtitleStyleSelect.addEventListener('change', (e) => {
      state.subtitle.style = e.target.value;
      updateSubAndRefresh();
    });

    el.subtitleLayoutSelect.addEventListener('change', (e) => {
      state.subtitle.layout = e.target.value;
      updateSubAndRefresh();
    });

    const fieldBindings = [
      ['subShowCity', 'showCity'],
      ['subShowCountry', 'showCountry'],
      ['subShowDate', 'showDate'],
      ['subShowTime', 'showTime'],
      ['subShowSeconds', 'showSeconds'],
      ['subShowDevice', 'showDevice'],
      ['subShowCustom', 'showCustom'],
    ];
    for (const [elKey, prop] of fieldBindings) {
      el[elKey].addEventListener('change', (e) => {
        state.subtitle[prop] = e.target.checked;
        updateSubAndRefresh();
      });
    }

    el.subtitlePosGrid.addEventListener('click', (e) => {
      const btn = e.target.closest('.pos-btn');
      if (!btn) return;
      const preset = SUBTITLE_POS_PRESETS[btn.dataset.pos];
      if (!preset) return;
      state.subtitle.posPreset = btn.dataset.pos;
      state.subtitle.xPct = preset.xPct;
      state.subtitle.yPct = preset.yPct;
      state.subtitle.align = preset.align;
      state.subtitle.valign = preset.valign;
      updateSubAndRefresh();
    });

    el.subtitleXRange.addEventListener('input', (e) => {
      state.subtitle.xPct = Number(e.target.value);
      state.subtitle.posPreset = 'custom';
      renderSubtitlePanel(getSelectedVideo());
      renderSubtitlePreview();
    });
    el.subtitleXRange.addEventListener('change', () => renderQueue());

    el.subtitleYRange.addEventListener('input', (e) => {
      state.subtitle.yPct = Number(e.target.value);
      state.subtitle.posPreset = 'custom';
      renderSubtitlePanel(getSelectedVideo());
      renderSubtitlePreview();
    });
    el.subtitleYRange.addEventListener('change', () => renderQueue());

    const bindClipMetaInput = (inputEl, key, syncTimeSec = false) => {
      inputEl.addEventListener('input', (e) => {
        const video = getSelectedVideo();
        if (!video) return;
        if (!video.clipMeta) video.clipMeta = {};
        const val = e.target.value;
        video.clipMeta[key] = val;
        if (syncTimeSec) {
          video.clipMeta.time = val.slice(0, 5);
          video.clipMeta.timeSec = val;
        }
        if (key === 'customText' && val.trim() && !state.subtitle.showCustom) {
          state.subtitle.showCustom = true;
          el.subShowCustom.checked = true;
        }
        renderSubtitlePreview();
        renderQueue();
      });
    };
    bindClipMetaInput(el.clipCityInput, 'city');
    bindClipMetaInput(el.clipCountryInput, 'country');
    bindClipMetaInput(el.clipDateInput, 'date');
    bindClipMetaInput(el.clipTimeInput, 'time', true);
    bindClipMetaInput(el.clipCustomTextInput, 'customText');

    el.fillMissingCityBtn.addEventListener('click', () => {
      const active = getSelectedVideo();
      if (!active || !active.clipMeta) return;
      const city = (active.clipMeta.city || '').trim();
      const country = (active.clipMeta.country || '').trim();
      if (!city) {
        showBanner('請先在目前影片填入或選擇有地點的影片，再套用至無地點影片', 'info');
        return;
      }
      let updated = 0;
      for (const v of state.videos) {
        if (!v.clipMeta) v.clipMeta = {};
        if (!(v.clipMeta.city || '').trim()) {
          v.clipMeta.city = city;
          if (country && !(v.clipMeta.country || '').trim()) {
            v.clipMeta.country = country;
          }
          updated++;
        }
      }
      renderQueue();
      renderSubtitlePreview();
      showBanner(
        updated > 0
          ? `已將「${city}」補齊套用至 ${updated} 支無 GPS 地點的影片`
          : '清單內所有影片皆已有城市名稱',
        'success'
      );
    });
  }

  async function loadDemoVideos() {
    if (state.isBusy) return;
    state.isBusy = true;
    hideBanner();
    updateTopBarState();

    const total = DEMO_SAMPLE_VIDEOS.length;
    let fetched = 0;
    const demoFiles = [];
    setProgress(true, `正在載入示範影片（0 / ${total}）...`, 0, total);

    try {
      for (const item of DEMO_SAMPLE_VIDEOS) {
        const res = await fetch(item.url, { credentials: 'omit' });
        if (!res.ok) {
          throw new Error(`無法載入 ${item.filename}（HTTP ${res.status}）`);
        }
        const blob = await res.blob();
        demoFiles.push(
          new File([blob], item.filename, { type: 'video/mp4', lastModified: 0 })
        );
        fetched++;
        setProgress(true, `已載入示範影片（${fetched} / ${total}）...`, fetched, total);
      }
    } catch (err) {
      state.isBusy = false;
      setProgress(false);
      updateTopBarState();
      showBanner(`載入示範影片失敗：${err.message}`, 'error');
      return;
    }

    state.isBusy = false;
    await handleSelectedFiles(demoFiles);
  }

  function bindEvents() {
    el.dismissBannerBtn.addEventListener('click', hideBanner);

    el.pickFolderBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      pickSourceFolderAndLoad();
    });

    el.pickFolderQueueBtn.addEventListener('click', () => {
      pickSourceFolderAndLoad();
    });

    el.chooseOutputDirBtn.addEventListener('click', () => {
      chooseOutputParentDir();
    });

    el.pickFilesBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      unlockIosVideoPool();
      el.fileInput.click();
    });

    el.loadDemoVideosBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      unlockIosVideoPool();
      loadDemoVideos();
    });

    el.loadDemoQueueBtn.addEventListener('click', () => {
      unlockIosVideoPool();
      loadDemoVideos();
    });

    el.addMoreBtn.addEventListener('click', () => {
      unlockIosVideoPool();
      el.fileInput.click();
    });

    if (el.mobileQuickAddBtn) {
      el.mobileQuickAddBtn.addEventListener('click', () => {
        unlockIosVideoPool();
        el.fileInput.click();
      });
    }

    if (el.mobileTabBar) {
      el.mobileTabBar.addEventListener('click', (e) => {
        const btn = e.target.closest('.mobile-tab-btn');
        if (!btn) return;
        setMobileTab(btn.dataset.mobileTab);
      });
    }

    el.folderFallbackInput.addEventListener('change', (e) => {
      if (e.target.files?.length) {
        const topLevelFiles = Array.from(e.target.files).filter((f) => {
          const rel = f.webkitRelativePath || '';
          return !rel || rel.split('/').length <= 2;
        });
        handleSelectedFiles(topLevelFiles.length > 0 ? topLevelFiles : e.target.files);
        e.target.value = '';
      }
    });

    el.dropzone.addEventListener('click', (e) => {
      if (e.target.closest('button')) return;
      unlockIosVideoPool();
      el.fileInput.click();
    });

    el.dropzone.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        if (e.target.closest('button')) return;
        e.preventDefault();
        el.fileInput.click();
      }
    });

    el.fileInput.addEventListener('change', (e) => {
      if (e.target.files?.length) {
        handleSelectedFiles(e.target.files);
        e.target.value = '';
      }
    });

    for (const target of [el.dropzone, el.queuePane]) {
      target.addEventListener('dragover', (e) => {
        e.preventDefault();
        target.classList.add('is-dragover');
      });
      target.addEventListener('dragleave', (e) => {
        if (!target.contains(e.relatedTarget)) {
          target.classList.remove('is-dragover');
        }
      });
      target.addEventListener('drop', (e) => {
        e.preventDefault();
        target.classList.remove('is-dragover');
        if (e.dataTransfer?.files?.length) {
          handleSelectedFiles(e.dataTransfer.files);
        }
      });
    }

    el.presetPills.addEventListener('click', (e) => {
      const btn = e.target.closest('.pill-btn');
      if (!btn) return;
      applySecondsToAll(Number(btn.dataset.seconds));
    });

    el.globalSecondsInput.addEventListener('change', () => {
      applySecondsToAll(el.globalSecondsInput.value);
    });

    el.globalSecondsInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        applySecondsToAll(el.globalSecondsInput.value);
      }
    });

    el.applyAllSecondsBtn.addEventListener('click', () => {
      applySecondsToAll(el.globalSecondsInput.value);
    });

    el.strategyControl.addEventListener('click', (e) => {
      const btn = e.target.closest('.seg-btn');
      if (!btn) return;
      applyStrategyToAll(btn.dataset.strategy);
    });

    el.qualitySelect.addEventListener('change', (e) => {
      state.quality = e.target.value;
    });

    el.muteAllCheckbox.addEventListener('change', (e) => {
      const checked = e.target.checked;
      state.defaultMuteAudio = checked;
      for (const v of state.videos) {
        v.muteAudio = checked;
      }
      renderQueue();
      renderStage(false);
    });

    el.activeSpeedSelect.addEventListener('change', (e) => {
      const video = getSelectedVideo();
      if (!video) return;
      video.speed = Number(e.target.value) || 1;
      reselectVideo(video.id, video.selection.targetSeconds, video.strategy || state.strategy);
    });

    el.activeMuteCheckbox.addEventListener('change', (e) => {
      const video = getSelectedVideo();
      if (!video) return;
      video.muteAudio = e.target.checked;
      renderQueue();
      renderStage(false);
    });

    el.fadeCheckbox.addEventListener('change', (e) => {
      state.fade = e.target.checked;
    });

    el.subFolderInput.addEventListener('input', () => {
      state.subFolderCustom = true;
      state.subFolderName = sanitizeFolderName(el.subFolderInput.value);
      updateOutputTargetUI();
    });

    el.subFolderInput.addEventListener('blur', () => {
      el.subFolderInput.value = getActiveSubFolderName();
      updateOutputTargetUI();
    });

    el.batchExportBtn.addEventListener('click', exportBatchAll);
    el.downloadAllSeparateBtn.addEventListener('click', downloadAllSeparate);
    el.downloadZipBtn.addEventListener('click', downloadZipBatch);
    if (el.exportCombinedBtn) {
      el.exportCombinedBtn.addEventListener('click', exportCombinedAll);
    }
    if (el.exportCombinedBottomBtn) {
      el.exportCombinedBottomBtn.addEventListener('click', exportCombinedAll);
    }
    if (el.combinedShareBtn) {
      el.combinedShareBtn.addEventListener('click', shareCombinedVideo);
    }
    el.clearQueueBtn.addEventListener('click', clearAllVideos);

    el.modeOriginalBtn.addEventListener('click', () => {
      if (state.previewMode === 'original') return;
      state.previewMode = 'original';
      state.loopHighlight = true;
      renderStage(true);
    });

    el.modeExportedBtn.addEventListener('click', () => {
      const video = getSelectedVideo();
      if (!video?.exportResult || state.previewMode === 'exported') return;
      state.previewMode = 'exported';
      state.loopHighlight = false;
      renderStage(true);
    });

    el.playHighlightBtn.addEventListener('click', togglePlayHighlight);
    el.playFullBtn.addEventListener('click', playFullSource);
    if (el.playAllHighlightsBtn) {
      el.playAllHighlightsBtn.addEventListener('click', togglePlayAllHighlights);
    }

    el.resetAutoBtn.addEventListener('click', () => {
      const video = getSelectedVideo();
      if (!video) return;
      reselectVideo(video.id, video.selection.targetSeconds, video.strategy || state.strategy);
    });

    el.activeSecondsInput.addEventListener('change', () => {
      const video = getSelectedVideo();
      if (!video) return;
      const sec = Math.max(0.5, Math.min(120, Number(el.activeSecondsInput.value) || 3));
      el.activeSecondsInput.value = sec;
      reselectVideo(video.id, sec, video.strategy || state.strategy);
    });

    if (el.clipPresetPills) {
      el.clipPresetPills.addEventListener('click', (e) => {
        const btn = e.target.closest('.pill-btn');
        const video = getSelectedVideo();
        if (!btn || !video) return;
        const sec = Number(btn.dataset.seconds) || 2;
        reselectVideo(video.id, sec, video.strategy || state.strategy);
      });
    }

    if (el.clipSecondsInput) {
      const applyClipSec = () => {
        const video = getSelectedVideo();
        if (!video) return;
        const sec = Math.max(0.5, Math.min(120, Number(el.clipSecondsInput.value) || 2));
        el.clipSecondsInput.value = sec;
        reselectVideo(video.id, sec, video.strategy || state.strategy);
      };
      el.clipSecondsInput.addEventListener('change', applyClipSec);
      el.clipSecondsInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') applyClipSec();
      });
    }

    if (el.clipStrategyControl) {
      el.clipStrategyControl.addEventListener('click', (e) => {
        const btn = e.target.closest('.seg-btn');
        const video = getSelectedVideo();
        if (!btn || !video) return;
        reselectVideo(video.id, video.selection.targetSeconds, btn.dataset.strategy);
      });
    }

    el.exportSingleBtn.addEventListener('click', () => {
      const video = getSelectedVideo();
      if (video) exportSingle(video.id);
    });

    if (el.activeShareBtn) {
      el.activeShareBtn.addEventListener('click', () => {
        const video = getSelectedVideo();
        if (video) shareExportedVideo(video);
      });
    }

    el.queueList.addEventListener('click', (e) => {
      const stopEl = e.target.closest('[data-action="stop-prop"]');
      if (stopEl) {
        e.stopPropagation();
        return;
      }

      const exportBtn = e.target.closest('[data-action="export-one"]');
      if (exportBtn) {
        e.stopPropagation();
        exportSingle(exportBtn.dataset.id);
        return;
      }

      const removeBtn = e.target.closest('[data-action="remove-one"]');
      if (removeBtn) {
        e.stopPropagation();
        removeVideo(removeBtn.dataset.id);
        return;
      }

      if (e.target.closest('[data-action="row-seconds"]') || e.target.closest('[data-action="row-strategy"]')) {
        e.stopPropagation();
        return;
      }

      const row = e.target.closest('.queue-row');
      if (row) {
        state.playAllMode = false;
        selectVideoById(row.dataset.id);
      }
    });

    el.queueList.addEventListener('change', (e) => {
      const muteInput = e.target.closest('[data-action="row-mute"]');
      if (muteInput) {
        const target = state.videos.find((v) => v.id === muteInput.dataset.id);
        if (target) {
          target.muteAudio = muteInput.checked;
          renderQueue();
          if (state.selectedId === target.id) {
            renderStage(false);
          }
        }
        return;
      }
      const stratSelect = e.target.closest('[data-action="row-strategy"]');
      if (stratSelect) {
        const target = state.videos.find((v) => v.id === stratSelect.dataset.id);
        if (target) {
          reselectVideo(target.id, target.selection.targetSeconds, stratSelect.value);
        }
        return;
      }
      const input = e.target.closest('[data-action="row-seconds"]');
      if (!input) return;
      const target = state.videos.find((v) => v.id === input.dataset.id);
      const sec = Math.max(0.5, Math.min(120, Number(input.value) || 2));
      input.value = sec;
      reselectVideo(input.dataset.id, sec, target?.strategy || state.strategy);
    });

    el.playerVideo.addEventListener('loadedmetadata', () => {
      const video = getSelectedVideo();
      if (video) {
        el.playerVideo.playbackRate = state.previewMode === 'original' ? video.speed || 1 : 1;
        if (state.previewMode === 'original' && state.loopHighlight) {
          el.playerVideo.currentTime = video.selection.start;
        }
        if (state.playAllMode) {
          el.playerVideo.play().catch(() => {
            state.playAllMode = false;
            updatePlayButtonState();
          });
        }
      }
      updatePlayheadVisual();
    });

    el.playerVideo.addEventListener('play', () => {
      updatePlayButtonState();
      startPlayheadLoop();
    });
    el.playerVideo.addEventListener('pause', () => {
      stopPlayheadLoop();
      updatePlayButtonState();
      updatePlayheadVisual();
    });
    el.playerVideo.addEventListener('ended', () => {
      stopPlayheadLoop();
      if (state.playAllMode) {
        advancePlayAllToNextClip();
        return;
      }
      updatePlayButtonState();
      updatePlayheadVisual();
    });

    document.addEventListener('keydown', (e) => {
      const tag = document.activeElement?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

      if (e.code === 'Space') {
        if (tag === 'BUTTON' || tag === 'A') return;
        if (getSelectedVideo()) {
          e.preventDefault();
          togglePlayHighlight();
        }
      } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        if (state.videos.length <= 1) return;
        e.preventDefault();
        const idx = state.videos.findIndex((v) => v.id === state.selectedId);
        const nextIdx =
          e.key === 'ArrowDown'
            ? (idx + 1) % state.videos.length
            : (idx - 1 + state.videos.length) % state.videos.length;
        selectVideoById(state.videos[nextIdx].id);
      }
    });

    bindTimelineInteractions();
    bindSubtitleControls();
  }

  function cacheDom() {
    const ids = [
      'inAppBrowserBanner',
      'inAppBrowserText',
      'openExternalBrowserBtn',
      'copyPageUrlBtn',
      'dismissInAppBtn',
      'headerClipBadge',
      'formatBadge',
      'mobileQuickAddBtn',
      'mobileTabBar',
      'mobileQueueTabCount',
      'topbarControls',
      'globalSecondsGroup',
      'strategyGroup',
      'exportOptsGroup',
      'mobileQueueGlobalsSlot',
      'clipPresetPills',
      'clipSecondsInput',
      'clipStrategyControl',
      'presetPills',
      'globalSecondsInput',
      'applyAllSecondsBtn',
      'strategyControl',
      'qualitySelect',
      'subFolderInput',
      'chooseOutputDirBtn',
      'muteAllCheckbox',
      'fadeCheckbox',
      'batchExportBtn',
      'downloadAllSeparateBtn',
      'downloadZipBtn',
      'exportCombinedBtn',
      'exportCombinedBottomBtn',
      'combinedSummaryText',
      'combinedExportResult',
      'combinedExportInfo',
      'combinedShareBtn',
      'combinedDownloadLink',
      'statusBanner',
      'statusBannerText',
      'dismissBannerBtn',
      'fileInput',
      'folderFallbackInput',
      'emptyState',
      'dropzone',
      'dropzoneTitle',
      'dropzoneDesc',
      'dropzoneHint',
      'pickFolderBtn',
      'pickFilesBtn',
      'loadDemoVideosBtn',
      'loadDemoQueueBtn',
      'inspectorStage',
      'activeVideoBadge',
      'activeVideoName',
      'activeVideoMeta',
      'previewModeGroup',
      'modeOriginalBtn',
      'modeExportedBtn',
      'videoViewport',
      'playerVideo',
      'subtitlePreviewStage',
      'subtitlePreviewBox',
      'playHighlightBtn',
      'playFullBtn',
      'playAllHighlightsBtn',
      'resetAutoBtn',
      'timecodeRange',
      'timecodeDuration',
      'playheadTimeText',
      'scoreBadge',
      'reasonText',
      'clampedBadge',
      'legendAudio',
      'timelineTrack',
      'timelineFilmstrip',
      'energyCanvas',
      'selectionWindow',
      'selectionWindowTag',
      'playheadCursor',
      'breakdownText',
      'subtitleEnabledCheckbox',
      'clipGpsBadge',
      'subtitleSizeSelect',
      'subtitleStyleSelect',
      'subtitleLayoutSelect',
      'subtitleConfigBody',
      'subShowCity',
      'subShowCountry',
      'subShowDate',
      'subShowTime',
      'subShowSeconds',
      'subShowDevice',
      'subShowCustom',
      'subtitlePosGrid',
      'subtitleXRange',
      'subtitleYRange',
      'subtitleXVal',
      'subtitleYVal',
      'clipCityInput',
      'clipCountryInput',
      'clipDateInput',
      'clipTimeInput',
      'clipCustomTextInput',
      'fillMissingCityBtn',
      'activeSecondsInput',
      'activeSpeedSelect',
      'activeMuteCheckbox',
      'exportSingleBtn',
      'activeExportMeta',
      'activeExportInfo',
      'activeShareBtn',
      'activeDownloadLink',
      'queuePane',
      'queueHeading',
      'pickFolderQueueBtn',
      'addMoreBtn',
      'clearQueueBtn',
      'queueProgressBox',
      'queueProgressLabel',
      'queueProgressCount',
      'queueProgressFill',
      'queueEmptyHint',
      'queueList',
      'outputTargetLabel',
      'exportedCountLabel',
    ];
    for (const id of ids) {
      el[id] = $(id);
    }
  }

  function syncResponsiveControlPlacement() {
    if (
      !el.topbarControls ||
      !el.globalSecondsGroup ||
      !el.strategyGroup ||
      !el.exportOptsGroup ||
      !el.mobileQueueGlobalsSlot
    ) {
      return;
    }
    const isNarrow =
      typeof window.matchMedia === 'function' && window.matchMedia('(max-width: 720px)').matches;
    if (isNarrow) {
      if (el.globalSecondsGroup.parentElement !== el.mobileQueueGlobalsSlot) {
        el.mobileQueueGlobalsSlot.appendChild(el.globalSecondsGroup);
      }
      if (el.strategyGroup.parentElement !== el.mobileQueueGlobalsSlot) {
        el.mobileQueueGlobalsSlot.appendChild(el.strategyGroup);
      }
    } else {
      if (el.globalSecondsGroup.parentElement !== el.topbarControls) {
        el.topbarControls.insertBefore(el.globalSecondsGroup, el.exportOptsGroup);
      }
      if (el.strategyGroup.parentElement !== el.topbarControls) {
        el.topbarControls.insertBefore(el.strategyGroup, el.exportOptsGroup);
      }
    }
  }

  document.addEventListener('DOMContentLoaded', () => {
    cacheDom();
    applyPlatformAdaptations();
    syncResponsiveControlPlacement();
    if (typeof window.matchMedia === 'function') {
      const mq = window.matchMedia('(max-width: 720px)');
      if (typeof mq.addEventListener === 'function') {
        mq.addEventListener('change', () => {
          applyPlatformAdaptations();
          syncResponsiveControlPlacement();
        });
      }
    }
    initInAppBrowserBanner();
    initFormatBadge();
    updateOutputTargetUI();
    bindEvents();
    updateTopBarState();
  });
})();
