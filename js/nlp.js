/**
 * Mevzi — %100 Offline Natural Language to Command Engine (Zero Online AI)
 * Turkish + English intent classification, fuzzy matching, coordinate & math extraction
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./geo.js'));
  } else {
    root.MevziNLP = factory(root.MevziGeo);
  }
})(typeof self !== 'undefined' ? self : this, function (Geo) {
  'use strict';

  function normTr(s) {
    return String(s || '')
      .replace(/İ/g, 'i')
      .replace(/I/g, 'i')
      .toLowerCase()
      .replace(/ç/g, 'c')
      .replace(/ğ/g, 'g')
      .replace(/ı/g, 'i')
      .replace(/ö/g, 'o')
      .replace(/ş/g, 's')
      .replace(/ü/g, 'u')
      .trim();
  }

  function levenshtein(a, b) {
    const m = a.length, n = b.length;
    if (!m) return n;
    if (!n) return m;
    const dp = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
    for (let i = 0; i <= m; i++) dp[i][0] = i;
    for (let j = 0; j <= n; j++) dp[0][j] = j;
    for (let i = 1; i <= m; i++) {
      for (let j = 1; j <= n; j++) {
        const cost = a[i - 1] === b[j - 1] ? 0 : 1;
        dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
      }
    }
    return dp[m][n];
  }

  function fuzzyHas(tokens, keywords) {
    for (const tok of tokens) {
      if (tok.length < 2) continue;
      for (const kw of keywords) {
        if (tok === kw) return true;
        if (kw.length >= 4 && tok.length >= 4 && levenshtein(tok, kw) <= 1) return true;
        if (kw.length >= 6 && tok.startsWith(kw.slice(0, 5))) return true;
      }
    }
    return false;
  }

  function detectTargetFormat(tokens) {
    if (fuzzyHas(tokens, ['utm'])) return 'UTM';
    if (fuzzyHas(tokens, ['mgrs', 'askeri', 'grid'])) return 'MGRS';
    if (fuzzyHas(tokens, ['dms', 'dakika', 'saniye'])) return 'DMS';
    if (fuzzyHas(tokens, ['ddm'])) return 'DDM';
    if (fuzzyHas(tokens, ['dd', 'derece', 'ondalik', 'latlon', 'enlem'])) return 'DD';
    return null;
  }

  function findBestPoint(query, points) {
    if (!points || !points.length) return null;
    const q = normTr(query);
    if (!q) return null;

    // 1) Exact match
    let best = points.find((p) => normTr(p.name) === q);
    if (best) return best;

    // 2) Substring match inside query
    const sorted = [...points].sort((a, b) => b.name.length - a.name.length);
    best = sorted.find((p) => {
      const pn = normTr(p.name);
      return pn.length >= 2 && new RegExp(`(?:^|\\s)${pn.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:$|\\s|dan|den|tan|ten|in|un|e|a|i)`).test(q);
    });
    if (best) return best;

    // 3) Fuzzy token match
    const qTokens = q.split(/\s+/);
    let minDist = Infinity;
    let candidate = null;
    for (const p of points) {
      const pn = normTr(p.name);
      for (const t of qTokens) {
        if (t.length < 3 || pn.length < 3) continue;
        const d = levenshtein(t, pn);
        const maxAllowed = pn.length >= 6 ? 2 : 1;
        if (d <= maxAllowed && d < minDist) {
          minDist = d;
          candidate = p;
        }
      }
    }
    return candidate;
  }

  function findTwoPoints(query, points) {
    if (!points || points.length < 2) return [];
    const q = normTr(query);
    const found = [];
    const sorted = [...points].sort((a, b) => b.name.length - a.name.length);
    for (const p of sorted) {
      const pn = normTr(p.name);
      const idx = q.indexOf(pn);
      if (pn.length >= 2 && idx >= 0) {
        found.push({ point: p, idx });
      }
    }
    found.sort((a, b) => a.idx - b.idx);
    // Deduplicate
    const uniq = [];
    const seen = new Set();
    for (const f of found) {
      if (!seen.has(f.point.id)) {
        seen.add(f.point.id);
        uniq.push(f.point);
      }
    }
    return uniq.slice(0, 2);
  }

  function detectPinColor(tokens) {
    if (fuzzyHas(tokens, ['kirmizi', 'red', 'hedef'])) return '#ef4444';
    if (fuzzyHas(tokens, ['yesil', 'green', 'dost'])) return '#22c55e';
    if (fuzzyHas(tokens, ['mavi', 'blue'])) return '#38bdf8';
    if (fuzzyHas(tokens, ['turuncu', 'orange'])) return '#f97316';
    if (fuzzyHas(tokens, ['sari', 'yellow'])) return '#eab308';
    return '';
  }

  /**
   * Parse natural language input into structured command intent
   * context: { activeCoord: {lat, lon} | null, points: Array }
   */
  function parseCommand(rawInput, context = {}) {
    const raw = String(rawInput || '').trim();
    if (!raw) return { intent: 'EMPTY' };

    const norm = normTr(raw);
    const tokens = norm.split(/[\s,;]+/).filter(Boolean);
    const points = context.points || [];
    const activeCoord = context.activeCoord || null;
    const myLocation = context.myLocation || null;
    const parseOpts = context.parseOpts || {};
    const targetFormat = detectTargetFormat(tokens);

    // 1) HELP
    if (norm === '?' || fuzzyHas(tokens, ['yardim', 'help', 'komutlar', 'ornek', 'nasil'])) {
      return { intent: 'HELP' };
    }

    // 1b) MY LOCATION (GPS)
    const isDistQuery = fuzzyHas(tokens, ['mesafe', 'uzaklik', 'kerteriz', 'azimuth', 'azimut', 'dist', 'distance', 'bearing', 'dogu', 'kuzey', 'arasi']);
    if (!isDistQuery && fuzzyHas(tokens, ['konumum', 'neredeyim', 'gps', 'yerim', 'lokasyonum'])) {
      return { intent: 'MY_LOCATION' };
    }

    // 2) LIST POINTS / FIT PINS
    if (fuzzyHas(tokens, ['sigdir', 'odakla', 'fit']) && fuzzyHas(tokens, ['pin', 'pinler', 'pinleri', 'hepsi', 'noktalar'])) {
      return { intent: 'FIT_PINS' };
    }
    const hasSaveAction = tokens.some((t) => ['pinle', 'kaydet', 'ekle', 'isaretle', 'etiketle', 'save', 'store'].includes(t));
    if (!hasSaveAction && !Geo.parseCoordinate(raw, parseOpts) && fuzzyHas(tokens, ['listele', 'kayitlar', 'noktalar', 'mevziler', 'pinler', 'hepsi']) && !fuzzyHas(tokens, ['sil'])) {
      return { intent: 'LIST_POINTS' };
    }

    // 3) HISTORY
    if (fuzzyHas(tokens, ['gecmis', 'history', 'log'])) {
      return { intent: 'SHOW_HISTORY' };
    }

    // 4) EXPLICIT MATH: starts with "=" or "hesapla"/"calc"
    if (raw.startsWith('=') || fuzzyHas(tokens.slice(0, 2), ['hesapla', 'calc', 'math'])) {
      const expr = raw.replace(/^=/, '').replace(/^(?:hesapla|calc|math)\s*/i, '').trim();
      if (expr) {
        return { intent: 'MATH', expr };
      }
    }

    // 5) DELETE POINT
    if (fuzzyHas(tokens, ['sil', 'kaldir', 'delete', 'remove'])) {
      const pt = findBestPoint(raw, points);
      if (pt) return { intent: 'DELETE_POINT', point: pt };
      const cleaned = raw.replace(/(?:nokta|mevzi|kayit)?\s*(?:sil|kaldir|delete|remove)/gi, '').trim();
      return { intent: 'DELETE_POINT', name: cleaned, point: null };
    }

    // 6) SAVE / PIN POINT
    if (fuzzyHas(tokens, ['kaydet', 'pinle', 'pin', 'isaretle', 'etiketle', 'ekle', 'save', 'store'])) {
      const parsedCoord = Geo.parseCoordinate(raw, parseOpts);
      const pinColor = detectPinColor(tokens);
      let nameStr = raw;
      if (parsedCoord && parsedCoord.raw) {
        nameStr = nameStr.replace(parsedCoord.raw, ' ');
      }
      nameStr = nameStr
        .replace(/\b(?:kaydet|pinle|pin|isaretle|işaretle|etiketle|ekle|save|store|bunu|nokta|noktayi|noktayı|olarak|diye|adiyla|adıyla|adinda|adında|mevzi|koordinati|koordinatı|koordinat|et|kirmizi|kırmızı|yesil|yeşil|mavi|sari|sarı|turuncu|red|green|blue|yellow|orange)\b/gi, ' ')
        .replace(/[^\wçğıöşüÇĞİÖŞÜ\-\s]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
      const coord = parsedCoord ? { lat: parsedCoord.lat, lon: parsedCoord.lon } : activeCoord;
      return {
        intent: 'SAVE_POINT',
        name: nameStr || null,
        coord,
        color: pinColor,
        detectedFormat: parsedCoord ? parsedCoord.detectedFormat : null,
        note: parsedCoord ? parsedCoord.note : null,
        parsedCoord
      };
    }

    // 7) PROJECT / TARGET (from point + bearing + distance)
    // e.g. "ankara 45 derece 2500m", "buradan 1600 milyem 2 km", "hedef 90 deg 1500m"
    const angleMatch = norm.match(/(\d+(?:[.,]\d+)?)\s*(derece|deg|°|milyem|mil)\b/);
    const distMatch = norm.match(/(\d+(?:[.,]\d+)?)\s*(km|kilometre|m|metre|mt)\b/);
    if (angleMatch && distMatch) {
      let bearingDeg = parseFloat(angleMatch[1].replace(',', '.'));
      const angleUnit = angleMatch[2];
      if (angleUnit === 'milyem' || angleUnit === 'mil') {
        bearingDeg = (bearingDeg / 6400) * 360;
      }
      let distM = parseFloat(distMatch[1].replace(',', '.'));
      if (distMatch[2] === 'km' || distMatch[2] === 'kilometre') {
        distM *= 1000;
      }
      const parsedCoord = Geo.parseCoordinate(raw, parseOpts);
      const matchedPt = findBestPoint(raw, points);
      const origin = parsedCoord
        ? { lat: parsedCoord.lat, lon: parsedCoord.lon, label: parsedCoord.raw }
        : matchedPt
          ? { lat: matchedPt.lat, lon: matchedPt.lon, label: matchedPt.name }
          : activeCoord
            ? { lat: activeCoord.lat, lon: activeCoord.lon, label: 'Aktif Nokta' }
            : null;
      return {
        intent: 'PROJECT',
        origin,
        bearingDeg,
        distanceM: distM,
        targetFormat
      };
    }

    // 8) DISTANCE / BEARING / EAST / NORTH between two points or coordinates
    if (fuzzyHas(tokens, ['mesafe', 'uzaklik', 'kerteriz', 'azimuth', 'azimut', 'dist', 'distance', 'bearing', 'aralarindaki', 'arasi', 'dogu', 'kuzey'])) {
      const mentionsMyLoc = fuzzyHas(tokens, ['konumum', 'yerim', 'buradan', 'burasi', 'gps']);
      const pts = findTwoPoints(raw, points);
      if (mentionsMyLoc && myLocation && pts.length >= 1) {
        return {
          intent: 'DISTANCE',
          from: { lat: myLocation.lat, lon: myLocation.lon, label: 'Konumum' },
          to: { lat: pts[0].lat, lon: pts[0].lon, label: pts[0].name }
        };
      }
      if (pts.length === 2) {
        return {
          intent: 'DISTANCE',
          from: { lat: pts[0].lat, lon: pts[0].lon, label: pts[0].name },
          to: { lat: pts[1].lat, lon: pts[1].lon, label: pts[1].name }
        };
      }
      // Try splitting by "ile" / "to" / "->" / "-"
      const parts = raw.split(/\b(?:ile|to|ve)\b|->/i);
      if (parts.length >= 2) {
        const resolvePart = (part) => {
          const pNorm = normTr(part);
          if (myLocation && /\b(?:konumum|yerim|burasi|gps)\b/.test(pNorm)) {
            return { lat: myLocation.lat, lon: myLocation.lon, label: 'Konumum' };
          }
          const c = Geo.parseCoordinate(part, parseOpts);
          if (c) return { lat: c.lat, lon: c.lon, label: c.raw };
          const p = findBestPoint(part, points);
          if (p) return { lat: p.lat, lon: p.lon, label: p.name };
          return null;
        };
        const c1 = resolvePart(parts[0]);
        const c2 = resolvePart(parts[1]);
        if (c1 && c2) {
          return { intent: 'DISTANCE', from: c1, to: c2 };
        }
      }
      // Single point + activeCoord
      if (pts.length === 1 && activeCoord) {
        return {
          intent: 'DISTANCE',
          from: { lat: activeCoord.lat, lon: activeCoord.lon, label: 'Aktif Nokta' },
          to: { lat: pts[0].lat, lon: pts[0].lon, label: pts[0].name }
        };
      }
      return { intent: 'DISTANCE_NEED_POINTS' };
    }

    // 9) COORDINATE CONVERSION (any coordinate detected in text)
    const coord = Geo.parseCoordinate(raw, parseOpts);
    if (coord) {
      return {
        intent: 'CONVERT',
        coord,
        targetFormat
      };
    }

    // 10) SAVED POINT LOOKUP (e.g. "ankara utm", "tepe1 göster", "ankara")
    const pt = findBestPoint(raw, points);
    if (pt) {
      return {
        intent: 'SHOW_POINT',
        point: pt,
        targetFormat
      };
    }

    // 11) IMPLICIT MATH EXPRESSION (e.g. "125 * 4 + 30", "sin(30)", "deg2mil(90)")
    if (/^[0-9\s+\-*/^().,a-zA-Z]+$/.test(raw) && /[+\-*/^()]/.test(raw)) {
      try {
        const val = Geo.evalSafeMath(raw);
        return { intent: 'MATH', expr: raw, value: val };
      } catch (_) {}
    }

    return { intent: 'UNKNOWN', raw };
  }

  return {
    parseCommand,
    normTr
  };
});
