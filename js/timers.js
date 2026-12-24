/**
 * Mevzi — %100 Offline Persistent Stopwatch & Countdown Timer
 * Wall-clock timestamp architecture (Date.now() + localStorage):
 * Never resets when switching tabs, switching apps, or locking phone screen.
 * Countdown always remembers the last entered duration.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.MevziTimers = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const STORAGE_KEY = 'mevzi_timers_state_v1';

  function defaultState() {
    return {
      sw: {
        running: false,
        startedAt: null,
        accumulatedMs: 0,
        laps: [] // [{ num, totalMs, splitMs }]
      },
      cd: {
        running: false,
        endAt: null,
        remainingMs: 300000, // 5 min initial default
        lastInputSec: 300,   // always preserved across resets & reloads
        finished: false,
        usageCounts: {},     // { "120": 3, "300": 5 }
        recentSecs: [60]     // most recent used durations (newest first)
      }
    };
  }

  function loadState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return defaultState();
      const parsed = JSON.parse(raw);
      const def = defaultState();
      return {
        sw: { ...def.sw, ...(parsed.sw || {}) },
        cd: { ...def.cd, ...(parsed.cd || {}) }
      };
    } catch (_) {
      return defaultState();
    }
  }

  function saveState(st) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(st));
    } catch (_) {}
  }

  function formatMs(ms, showTenths = true) {
    const safe = Math.max(0, Math.floor(ms));
    const hrs = Math.floor(safe / 3600000);
    const mins = Math.floor((safe % 3600000) / 60000);
    const secs = Math.floor((safe % 60000) / 1000);
    const tenths = Math.floor((safe % 1000) / 100);
    const base = `${String(hrs).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
    return showTenths ? `${base}.${tenths}` : base;
  }

  function formatCompact(ms) {
    const safe = Math.max(0, Math.ceil(ms / 1000));
    const hrs = Math.floor(safe / 3600);
    const mins = Math.floor((safe % 3600) / 60);
    const secs = safe % 60;
    if (hrs > 0) return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
    return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }

  function formatPresetLabel(totalSec) {
    const s = Math.max(1, Math.floor(totalSec));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const rem = s % 60;
    if (h > 0) return rem > 0 ? `${h}sa ${m}dk` : (m > 0 ? `${h}sa ${m}dk` : `${h}sa`);
    if (m > 0) return rem > 0 ? `${m}:${String(rem).padStart(2, '0')}` : `${m}dk`;
    return `${rem}sn`;
  }

  function computeSmartPresets(cd) {
    const counts = cd.usageCounts || {};
    const recent = Array.isArray(cd.recentSecs) ? cd.recentSecs : [];
    const fallbacks = [300, 600, 60];

    // Top 2 most frequently used durations
    const lastUsed = recent[0] || 0;
    const sortedFreq = Object.entries(counts)
      .map(([k, v]) => ({ sec: Number(k), count: Number(v) }))
      .filter((x) => x.sec > 0 && x.count > 0)
      .sort((a, b) => {
        if (b.count !== a.count) return b.count - a.count;
        if (a.sec === lastUsed && b.sec !== lastUsed) return 1;
        if (b.sec === lastUsed && a.sec !== lastUsed) return -1;
        return a.sec - b.sec;
      });

    const top2 = [];
    for (const item of sortedFreq) {
      if (top2.length >= 2) break;
      top2.push({ sec: item.sec, kind: 'freq', count: item.count, label: `★ ${formatPresetLabel(item.sec)}`, title: `En sık kullanılan (${item.count} kez)` });
    }
    for (const fb of fallbacks) {
      if (top2.length >= 2) break;
      if (!top2.some((x) => x.sec === fb)) {
        top2.push({ sec: fb, kind: 'freq', count: 0, label: `★ ${formatPresetLabel(fb)}`, title: 'Sık kullanılan varsayılan' });
      }
    }

    // 3rd slot: Last used duration (prefer a distinct recent one if available, else lastInputSec)
    let lastSec = recent.find((sec) => sec > 0 && !top2.some((t) => t.sec === sec));
    if (!lastSec) {
      lastSec = recent[0] || cd.lastInputSec || 60;
    }
    const lastSlot = {
      sec: lastSec,
      kind: 'last',
      count: counts[String(lastSec)] || 0,
      label: `↺ ${formatPresetLabel(lastSec)}`,
      title: 'Son kullanılan süre'
    };

    return [...top2, lastSlot];
  }

  function playAlertBeep() {
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      [0, 0.22, 0.44].forEach((offset) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.value = 880;
        gain.gain.setValueAtTime(0.18, ctx.currentTime + offset);
        gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + offset + 0.16);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(ctx.currentTime + offset);
        osc.stop(ctx.currentTime + offset + 0.17);
      });
    } catch (_) {}
  }

  class TimerController {
    constructor(options = {}) {
      this.state = loadState();
      this.onTick = options.onTick || null;
      this.onCountdownFinish = options.onCountdownFinish || null;
      this._interval = null;

      // Re-sync immediately when returning from another app/tab
      document.addEventListener('visibilitychange', () => {
        if (!document.hidden) this.tick();
      });
      window.addEventListener('focus', () => this.tick());
      window.addEventListener('storage', (e) => {
        if (e.key === STORAGE_KEY) {
          this.state = loadState();
          this.tick();
        }
      });

      this._ensureLoop();
      this.tick();
    }

    _ensureLoop() {
      if (this._interval) return;
      this._interval = setInterval(() => this.tick(), 100);
    }

    getStopwatchMs() {
      const sw = this.state.sw;
      return sw.accumulatedMs + (sw.running && sw.startedAt ? Math.max(0, Date.now() - sw.startedAt) : 0);
    }

    getCountdownMs() {
      const cd = this.state.cd;
      if (cd.running && cd.endAt) {
        return Math.max(0, cd.endAt - Date.now());
      }
      return Math.max(0, cd.remainingMs);
    }

    /* Stopwatch Controls */
    swStartPause() {
      const sw = this.state.sw;
      if (sw.running) {
        sw.accumulatedMs = this.getStopwatchMs();
        sw.running = false;
        sw.startedAt = null;
      } else {
        sw.running = true;
        sw.startedAt = Date.now();
      }
      saveState(this.state);
      this.tick();
    }

    swLap() {
      const totalMs = this.getStopwatchMs();
      if (totalMs <= 0) return;
      const laps = this.state.sw.laps;
      const prevTotal = laps.length ? laps[0].totalMs : 0;
      laps.unshift({
        num: laps.length + 1,
        totalMs,
        splitMs: Math.max(0, totalMs - prevTotal)
      });
      if (laps.length > 50) laps.length = 50;
      saveState(this.state);
      this.tick();
    }

    swReset() {
      this.state.sw = { running: false, startedAt: null, accumulatedMs: 0, laps: [] };
      saveState(this.state);
      this.tick();
    }

    /* Countdown Controls (always preserves lastInputSec) */
    cdSetDurationSeconds(totalSec) {
      const cleanSec = Math.max(1, Math.min(359999, Math.floor(Number(totalSec) || 0)));
      this.state.cd.lastInputSec = cleanSec;
      this.state.cd.running = false;
      this.state.cd.endAt = null;
      this.state.cd.remainingMs = cleanSec * 1000;
      this.state.cd.finished = false;
      saveState(this.state);
      this.tick();
    }

    cdStartPause() {
      const cd = this.state.cd;
      if (cd.running) {
        cd.remainingMs = this.getCountdownMs();
        cd.running = false;
        cd.endAt = null;
      } else {
        let rem = cd.remainingMs;
        const freshStart = rem <= 0 || cd.finished || Math.abs(rem - cd.lastInputSec * 1000) < 500;
        if (rem <= 0 || cd.finished) {
          rem = Math.max(1, cd.lastInputSec) * 1000;
        }
        if (freshStart) {
          const usedSec = Math.max(1, Math.floor(cd.lastInputSec || rem / 1000));
          cd.usageCounts = cd.usageCounts || {};
          cd.usageCounts[String(usedSec)] = (cd.usageCounts[String(usedSec)] || 0) + 1;
          cd.recentSecs = [usedSec, ...(Array.isArray(cd.recentSecs) ? cd.recentSecs.filter((x) => x !== usedSec) : [])].slice(0, 10);
        }
        cd.remainingMs = rem;
        cd.endAt = Date.now() + rem;
        cd.running = true;
        cd.finished = false;
      }
      saveState(this.state);
      this.tick();
    }

    cdReset() {
      // Reset restores the exact last entered duration!
      const sec = Math.max(1, this.state.cd.lastInputSec || 300);
      this.state.cd.running = false;
      this.state.cd.endAt = null;
      this.state.cd.remainingMs = sec * 1000;
      this.state.cd.finished = false;
      saveState(this.state);
      this.tick();
    }

    getSnapshot() {
      const swMs = this.getStopwatchMs();
      const cdMs = this.getCountdownMs();
      const lastSec = Math.max(1, this.state.cd.lastInputSec || 300);
      return {
        sw: {
          running: this.state.sw.running,
          ms: swMs,
          formatted: formatMs(swMs, true),
          compact: formatCompact(swMs),
          laps: this.state.sw.laps
        },
        cd: {
          running: this.state.cd.running,
          ms: cdMs,
          formatted: formatMs(cdMs, false),
          compact: formatCompact(cdMs),
          finished: this.state.cd.finished,
          lastInputSec: lastSec,
          lastH: Math.floor(lastSec / 3600),
          lastM: Math.floor((lastSec % 3600) / 60),
          lastS: lastSec % 60,
          presets: computeSmartPresets(this.state.cd)
        }
      };
    }

    tick() {
      const cd = this.state.cd;
      if (cd.running && cd.endAt && Date.now() >= cd.endAt) {
        cd.running = false;
        cd.endAt = null;
        cd.remainingMs = 0;
        cd.finished = true;
        saveState(this.state);
        playAlertBeep();
        if (this.onCountdownFinish) this.onCountdownFinish(cd.lastInputSec);
      }
      if (this.onTick) {
        this.onTick(this.getSnapshot());
      }
    }
  }

  return {
    TimerController,
    formatMs,
    formatCompact
  };
});
