/**
 * Mevzi — %100 Offline Executive Log Summarizer & Lightweight Text Intelligence
 * Rules:
 * - Zero external dependencies, 100% offline.
 * - Never includes clock time (`saat`), CEP/CEP50, or attachment counts.
 * - Uses `senaryo` names directly as written.
 * - Treats `bh` (B.H.) strictly as a discrete categorical value (never numeric mean).
 * - Applies 4-layer offline Turkish text intelligence to `onceNotlar` & `sonraNotlar`:
 *   1) Turkish normalization, light suffix stemming & fuzzy bigram clustering
 *   2) Clause-level polarity + negation handling
 *   3) Intra-row & inter-row Before -> After transition / resolution tracking
 *   4) Lift-verified cross-parameter correlation (senaryo / sistem / konfigurasyon / bh)
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.MevziSummarizer = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  /* ==================== Turkish Text & Stemming Helpers ==================== */
  const TR_FOLD_MAP = {
    'ç': 'c', 'Ç': 'c',
    'ğ': 'g', 'Ğ': 'g',
    'ı': 'i', 'İ': 'i', 'I': 'i',
    'ö': 'o', 'Ö': 'o',
    'ş': 's', 'Ş': 's',
    'ü': 'u', 'Ü': 'u'
  };

  function trLower(s) {
    return String(s || '').toLocaleLowerCase('tr-TR').trim();
  }

  function trFold(s) {
    return trLower(s).replace(/[çÇğĞıİIöÖşŞüÜ]/g, (ch) => TR_FOLD_MAP[ch] || ch);
  }

  function cleanNote(s) {
    return String(s || '')
      .replace(/\s+/g, ' ')
      .replace(/^[\s\-–—•*:;,.]+|[\s\-–—•*:;,.]+$/g, '')
      .trim();
  }

  function ensurePeriod(s) {
    const t = String(s || '').trim();
    if (!t) return '';
    return /[.!?]$/.test(t) ? t : t + '.';
  }

  function capitalizeTr(s) {
    const t = String(s || '').trim();
    if (!t) return '';
    return t[0].toLocaleUpperCase('tr-TR') + t.slice(1);
  }

  function lowerFirstTr(s) {
    const t = String(s || '').trim();
    if (!t) return '';
    // Keep acronyms (e.g. GPS, UTM, RF, B.H.) intact
    if (t.length >= 2 && t[0] === t[0].toLocaleUpperCase('tr-TR') && t[1] === t[1].toLocaleUpperCase('tr-TR')) {
      return t;
    }
    return t[0].toLocaleLowerCase('tr-TR') + t.slice(1);
  }

  const STOPWORDS = new Set([
    've', 'ile', 'bir', 'bu', 'su', 'o', 'da', 'de', 'ki', 'icin', 'gibi', 'gore',
    'daha', 'cok', 'az', 'en', 'her', 'tum', 'olan', 'olarak', 'uzere', 'sonra',
    'once', 'kadar', 'ama', 'fakat', 'ancak', 'lakin', 'veya', 'ya', 'hem',
    'oldu', 'edildi', 'yapildi', 'var', 'ise', 'tarafindan', 'esnasinda', 'sirasinda'
  ]);

  const SUFFIX_RE = /(?:lari|leri|lar|ler|ndan|nden|dan|den|tan|ten|daki|deki|taki|teki|inda|inde|nda|nde|da|de|ta|te|nin|nun|in|un|iyor|yor|ildi|uldu|aldi|eld[iu]|misti|mustu|mis|mus|dir|tir|dur|tur|di|ti|du|tu|si|su|yi|yu|ca|ce|lik|luk|ci|cu)$/;

  function stemToken(tok) {
    let w = tok;
    for (let pass = 0; pass < 2; pass++) {
      if (w.length <= 4) break;
      const next = w.replace(SUFFIX_RE, '');
      if (next.length >= 3 && next !== w) w = next;
      else break;
    }
    return w;
  }

  function tokenizeStems(text) {
    const folded = trFold(text).replace(/[^a-z0-9\s]/g, ' ');
    const rawTokens = folded.split(/\s+/).filter(Boolean);
    const stems = [];
    for (const t of rawTokens) {
      if (t.length < 2 || STOPWORDS.has(t)) continue;
      stems.push(stemToken(t));
    }
    return stems;
  }

  function charBigrams(text) {
    const s = trFold(text).replace(/[^a-z0-9]/g, '');
    const set = new Set();
    for (let i = 0; i < s.length - 1; i++) {
      set.add(s.slice(i, i + 2));
    }
    return set;
  }

  function setJaccard(a, b) {
    if (!a.size || !b.size) return 0;
    let inter = 0;
    for (const x of a) if (b.has(x)) inter++;
    return inter / (a.size + b.size - inter);
  }

  function setDice(a, b) {
    if (!a.size || !b.size) return 0;
    let inter = 0;
    for (const x of a) if (b.has(x)) inter++;
    return (2 * inter) / (a.size + b.size);
  }

  function noteSimilarity(a, b) {
    if (a.folded === b.folded) return 1;
    if (a.folded.length >= 6 && b.folded.length >= 6) {
      if (a.folded.includes(b.folded) || b.folded.includes(a.folded)) return 0.85;
    }
    const jTok = setJaccard(a.stemSet, b.stemSet);
    const dBi = setDice(a.bigrams, b.bigrams);
    return 0.6 * jTok + 0.4 * dBi;
  }

  function hasDiacritics(s) {
    return /[çğıöşüÇĞİÖŞÜ]/.test(s);
  }

  function clusterNotes(items) {
    const prepared = items.map((it) => {
      const clean = cleanNote(it.text);
      const folded = trFold(clean).replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
      const stems = tokenizeStems(clean);
      return {
        ...it,
        clean,
        folded,
        stemSet: new Set(stems),
        bigrams: charBigrams(clean)
      };
    }).filter((x) => x.clean.length > 0);

    const clusters = [];
    for (const item of prepared) {
      let best = null;
      let bestScore = 0;
      for (const cl of clusters) {
        const sc = noteSimilarity(item, cl.anchor);
        if (sc >= 0.52 && sc > bestScore) {
          bestScore = sc;
          best = cl;
        }
      }
      if (best) {
        best.items.push(item);
        // Prefer readable Turkish-diacritic version if similar length
        if (!hasDiacritics(best.label) && hasDiacritics(item.clean) && item.clean.length <= best.label.length + 12) {
          best.label = item.clean;
        } else if (item.clean.length < best.label.length && item.clean.length >= 6 && hasDiacritics(item.clean) === hasDiacritics(best.label)) {
          best.label = item.clean;
        }
      } else {
        clusters.push({
          anchor: item,
          label: item.clean,
          items: [item]
        });
      }
    }

    clusters.sort((a, b) => b.items.length - a.items.length || a.items[0].rowIdx - b.items[0].rowIdx);
    return clusters;
  }

  /* ==================== Layer 2: Clause-Level Polarity & Negation ==================== */
  const LEX_ABORTED = [
    'iptal', 'durdurul', 'yapilamadi', 'ertelendi', 'pas gec', 'atlandi',
    'yarim kal', 'sonlandirildi', 'sonlandir', 'vazgecil'
  ];
  const LEX_ISSUE = [
    'hata', 'ariza', 'kopma', 'koptu', 'kayip', 'kaybi', 'sapma', 'sapti',
    'gecikme', 'gecikti', 'titreme', 'parazit', 'kesinti', 'kesildi', 'bozuk',
    'takilma', 'takildi', 'basarisiz', 'yetersiz', 'sorun', 'problem', 'risk',
    'uyari', 'dusuk', 'bozul', 'kayma', 'baglanamadi', 'okunamadi', 'yanlis',
    'eksik', 'yavas', 'isinma', 'isindi', 'kilitlen', 'donma', 'dondu', 'iska',
    'sikinti', 'olumsuz', 'anormal', 'dalgalanma', 'gurultu', 'zayif', 'aksaklik',
    'carpma', 'dustu', 'dusme', 'kiril', 'kacan', 'kacir', 'algilanamadi', 'gorunmedi'
  ];
  const LEX_ADJUSTMENT = [
    'degistir', 'guncelle', 'artir', 'azalt', 'kalibre', 'kalibrasyon', 'yeniden',
    'revize', 'ayarla', 'ayar', 'degisim', 'sifirla', 'reset', 'temizlen', 'kontrol',
    'duzelt', 'mudahale', 'yonlendir', 'yenilen', 'sarj', 'batarya', 'anten',
    'filtre', 'frekans', 'mod degis', 'yeniden baslat', 'kablo', 'konnektor', 'bakim',
    'hazirlik', 'test oncesi', 'olcum'
  ];
  const LEX_NOMINAL = [
    'normal', 'sorunsuz', 'stabil', 'basarili', 'basari', 'tamamlan', 'tamam', 'temiz',
    'uygun', 'hazir', 'sabit', 'net', 'olagan', 'duzgun', 'iyi', 'beklendigi',
    'isabet', 'dogru', 'giderildi', 'cozuldu', 'duzeldi', 'iyilesti', 'normale don',
    'tekrarlanmadi', 'basariyla', 'olumlu', 'kararli', 'akici', 'kesintisiz', 'dengeli', 'guvenli'
  ];
  const LEX_NEGATORS = [
    'yok', 'degil', 'olmadi', 'kalmadi', 'gorulmedi', 'yasanmadi',
    'tekrarlanmadi', 'giderildi', 'cozuldu', 'duzeldi', 'engellendi', 'kalkti'
  ];

  // Phrases where "yok" itself indicates a problem rather than negating one
  const ISSUE_WITH_YOK = ['sinyal yok', 'gps yok', 'baglanti yok', 'veri yok', 'goruntu yok', 'ses yok', 'guc yok'];

  function wordMatchesStem(word, stem) {
    if (stem.includes(' ')) return false;
    return word === stem || (stem.length >= 3 && word.startsWith(stem));
  }

  function matchLexicon(folded, words, list) {
    for (const kw of list) {
      if (kw.includes(' ')) {
        if (folded.includes(kw)) return kw;
      } else {
        for (const w of words) {
          if (wordMatchesStem(w, kw)) return kw;
        }
      }
    }
    return null;
  }

  function classifyClause(rawClause) {
    const folded = trFold(rawClause);
    if (!folded) return { kind: 'empty', resolvedInline: false };

    const words = folded.split(/[^a-z0-9]+/).filter(Boolean);
    if (!words.length) return { kind: 'empty', resolvedInline: false };

    // Generalized Turkish privative suffix (-siz/-sız/-suz/-süz) morphology handler:
    // e.g. "sorunsuz", "hatasız", "kesintisiz", "kayıpsız" -> privative of issue = NOMINAL
    // e.g. "başarısız", "uygunsuz", "kararsız", "dengesiz" -> privative of nominal = ISSUE
    let hasPrivativeNominal = false;
    let hasPrivativeIssue = false;
    const nonPrivativeWords = [];

    for (const w of words) {
      const privMatch = w.match(/^([a-z]{3,}?)(?:siz|suz)(?:lik|luk|ca|ce|dir|dur)?$/);
      if (privMatch) {
        const base = privMatch[1];
        const baseIsIssue = LEX_ISSUE.some((kw) => !kw.includes(' ') && wordMatchesStem(base, kw));
        const baseIsNom = LEX_NOMINAL.some((kw) => !kw.includes(' ') && wordMatchesStem(base, kw));
        if (baseIsIssue && !baseIsNom) {
          hasPrivativeNominal = true;
          continue; // Do not let "sorunsuz" trigger "sorun" in LEX_ISSUE!
        }
        if (baseIsNom && !baseIsIssue) {
          hasPrivativeIssue = true;
          continue;
        }
      }
      nonPrivativeWords.push(w);
    }

    const hasAbort = !!matchLexicon(folded, nonPrivativeWords, LEX_ABORTED);
    const hasYokIssue = !!ISSUE_WITH_YOK.find((p) => folded.includes(p));
    const hasIssue = hasPrivativeIssue || hasYokIssue || !!matchLexicon(folded, nonPrivativeWords, LEX_ISSUE);
    const hasAdj = !!matchLexicon(folded, nonPrivativeWords, LEX_ADJUSTMENT);
    const hasNom = hasPrivativeNominal || !!matchLexicon(folded, nonPrivativeWords, LEX_NOMINAL);
    const hasNeg = !hasYokIssue && !!matchLexicon(folded, nonPrivativeWords, LEX_NEGATORS);

    if (hasAbort && !hasNeg) return { kind: 'aborted', resolvedInline: false };

    // Negated issue -> resolved / nominal (e.g. "sorun yok", "kopma olmadı", "hata giderildi")
    if (hasIssue && hasNeg) {
      return { kind: 'nominal', resolvedInline: true };
    }

    // Negated nominal -> issue (e.g. "stabil değil", "başarılı olmadı")
    if (hasNom && !hasIssue && /\b(degil|olmadi)\b/.test(folded)) {
      return { kind: 'issue', resolvedInline: false };
    }

    if (hasIssue) return { kind: 'issue', resolvedInline: false };
    if (hasAdj) return { kind: 'adjustment', resolvedInline: false };
    if (hasNom) return { kind: 'nominal', resolvedInline: false };
    return { kind: 'neutral', resolvedInline: false };
  }

  function toCleanPhrase(text) {
    return cleanNote(text)
      .replace(/\s+(?:yapıldı|yapildi|edildi|gerçekleştirildi|gerceklestirildi|yaşandı|yasandi|oldu|alındı|alindi)$/i, '')
      .trim() || cleanNote(text);
  }

  function classifyNote(rawText) {
    const clean = cleanNote(rawText);
    if (!clean) return { kind: 'empty', resolvedInline: false, clauses: [] };

    // Split on punctuation and Turkish contrast/sequence conjunctions
    const parts = clean
      .split(/[.;\n]+|\b(?:ancak|fakat|ama|lakin|sonrasinda|sonrasında|ardindan|ardından)\b/i)
      .map((p) => p.trim())
      .filter(Boolean);

    const results = (parts.length ? parts : [clean]).map(classifyClause).filter((r) => r.kind !== 'empty');
    if (!results.length) return { kind: 'empty', resolvedInline: false, clauses: [] };

    const kinds = results.map((r) => r.kind);
    const last = results[results.length - 1];

    // Inline resolution pattern: earlier clause had issue, later clause resolved / turned nominal
    const hadEarlierIssue = kinds.slice(0, -1).includes('issue');
    if (hadEarlierIssue && last.kind === 'nominal') {
      return { kind: 'nominal', resolvedInline: true, clauses: results };
    }

    if (kinds.includes('aborted')) return { kind: 'aborted', resolvedInline: false, clauses: results };
    if (kinds.includes('issue')) return { kind: 'issue', resolvedInline: false, clauses: results };
    if (kinds.includes('adjustment')) return { kind: 'adjustment', resolvedInline: false, clauses: results };
    if (kinds.includes('nominal')) return { kind: 'nominal', resolvedInline: results.some((r) => r.resolvedInline), clauses: results };
    return { kind: 'neutral', resolvedInline: false, clauses: results };
  }

  /* ==================== Distribution & Formatting Helpers ==================== */
  function countDiscrete(values) {
    const map = new Map();
    for (const raw of values) {
      const v = String(raw || '').trim();
      if (!v) continue;
      const key = trFold(v);
      const prev = map.get(key);
      if (prev) {
        prev.count++;
        if (!hasDiacritics(prev.label) && hasDiacritics(v)) prev.label = v;
      } else {
        map.set(key, { key, label: v, count: 1 });
      }
    }
    return [...map.values()].sort((a, b) => b.count - a.count || a.label.localeCompare(b.label, 'tr'));
  }

  function joinListTr(items) {
    const arr = items.filter(Boolean);
    if (!arr.length) return '';
    if (arr.length === 1) return arr[0];
    if (arr.length === 2) return `${arr[0]} ve ${arr[1]}`;
    return `${arr.slice(0, -1).join(', ')} ve ${arr[arr.length - 1]}`;
  }

  function formatDistItems(dist, maxItems = 4, showCountWhenSingle = false) {
    if (!dist.length) return '';
    const top = dist.slice(0, maxItems);
    const totalDistinct = dist.length;
    const formatted = top.map((d) => (dist.length === 1 && !showCountWhenSingle) ? d.label : `${d.label} (${d.count})`);
    if (totalDistinct > maxItems) {
      const rem = totalDistinct - maxItems;
      formatted.push(`diğer ${rem} değer`);
    }
    return joinListTr(formatted);
  }

  function parseNumericValue(raw) {
    const s = String(raw || '').trim();
    if (!s) return null;
    // Extract first signed decimal number (handles "120 km/h", "118,5", "95 m/s")
    const m = s.match(/^[+-]?\d+(?:[.,]\d+)?/);
    if (!m) return null;
    const n = parseFloat(m[0].replace(',', '.'));
    return isFinite(n) ? n : null;
  }

  function formatTrNum(n) {
    if (Math.abs(n - Math.round(n)) < 1e-9) return String(Math.round(n));
    return n.toFixed(1).replace('.', ',');
  }

  function parseDateKey(dateStr) {
    const m = String(dateStr || '').trim().match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})$/);
    if (!m) return null;
    return Number(m[3]) * 10000 + Number(m[2]) * 100 + Number(m[1]);
  }

  function formatDateSpan(rows) {
    const uniq = [];
    const seen = new Set();
    for (const r of rows) {
      const d = String(r.tarih || '').trim();
      if (d && !seen.has(d)) {
        seen.add(d);
        uniq.push({ str: d, key: parseDateKey(d) });
      }
    }
    if (!uniq.length) return '';
    if (uniq.length === 1) return `${uniq[0].str} tarihinde`;
    if (uniq.every((u) => u.key !== null)) {
      uniq.sort((a, b) => a.key - b.key);
    }
    return `${uniq[0].str}–${uniq[uniq.length - 1].str} tarihleri arasında`;
  }

  function isRowNonEmpty(r) {
    const customVals = r.custom && typeof r.custom === 'object' ? Object.values(r.custom) : [];
    const fields = [
      r.senaryo, r.hiz, r.bh, r.sistem, r.konfigurasyon,
      r.noktaUtm, r.noktaDd, r.onceNotlar, r.sonraNotlar, ...customVals
    ];
    return fields.some((v) => String(v || '').trim().length > 0);
  }

  /* ==================== Layer 4: Lift-Verified Parameter Correlation ==================== */
  function findParameterCorrelations(rows, problemIndices, customCols) {
    const P = problemIndices.size;
    const N = rows.length;
    if (P === 0 || N < 3) return [];

    const dims = [
      { key: 'senaryo', label: 'senaryo', get: (r) => r.senaryo },
      { key: 'konfigurasyon', label: 'konfigürasyon', get: (r) => r.konfigurasyon },
      { key: 'bh', label: 'B.H.', get: (r) => r.bh },
      { key: 'sistem', label: 'sistem', get: (r) => r.sistem }
    ];
    for (const c of (customCols || [])) {
      dims.push({ key: c.key, label: c.label, get: (r) => (r.custom && r.custom[c.key]) || '' });
    }

    const findings = [];
    const baseRate = P / N;

    for (const dim of dims) {
      const allDist = countDiscrete(rows.map(dim.get));
      // Must have at least 2 distinct values across the log to be a real differentiating factor
      if (allDist.length < 2) continue;

      const probVals = rows.filter((_, idx) => problemIndices.has(idx)).map(dim.get);
      const probDist = countDiscrete(probVals);
      if (!probDist.length) continue;

      const top = probDist[0];
      const shareOfProblems = top.count / P;
      const totalWithVal = allDist.find((d) => d.key === top.key)?.count || top.count;
      const rateInVal = top.count / totalWithVal;
      const lift = baseRate > 0 ? rateInVal / baseRate : 0;

      // Require clear statistical concentration & meaningful lift
      const minCount = P >= 2 ? 2 : 1;
      if (top.count >= minCount && shareOfProblems >= 0.65 && lift >= 1.25 && rateInVal > baseRate) {
        findings.push({
          dimKey: dim.key,
          dimLabel: dim.label,
          value: top.label,
          probCount: top.count,
          totalWithVal,
          shareOfProblems,
          lift
        });
      }
    }

    findings.sort((a, b) => (b.shareOfProblems * b.lift) - (a.shareOfProblems * a.lift));
    return findings.slice(0, 2);
  }

  /* ==================== Main Executive Summary Generator ==================== */
  function summarizeLog(log, options = {}) {
    const detail = options.detail === 'short' ? 'short' : 'normal';
    if (!log) {
      return {
        title: 'Yönetici Özeti',
        text: 'Özetlenecek aktif log bulunamadı.',
        sentences: ['Özetlenecek aktif log bulunamadı.'],
        stats: { totalRows: 0 }
      };
    }

    const allRows = Array.isArray(log.rows) ? log.rows : [];
    const activeRows = allRows.filter(isRowNonEmpty);
    const rows = activeRows.length ? activeRows : allRows;
    const total = rows.length;
    const logName = String(log.name || 'Log').trim();
    const customCols = Array.isArray(log.columns) ? log.columns.filter((c) => c && c.type === 'custom') : [];

    if (!activeRows.length) {
      const msg = `"${logName}" logunda henüz özetlenecek veri girişi bulunmamaktadır.`;
      return {
        title: `Yönetici Özeti — ${logName}`,
        text: msg,
        sentences: [msg],
        stats: { totalRows: 0 }
      };
    }

    const sentences = [];

    // 1. Kapsam (Tarih + Log Adı + Toplam Kayıt — SAAT YOK)
    const dateSpan = formatDateSpan(rows);
    const scopePrefix = dateSpan ? `${dateSpan} ` : '';
    sentences.push(ensurePeriod(`${scopePrefix}"${logName}" kapsamında toplam ${total} kayıt gerçekleştirilmiştir`));

    // 2. Üst Bilgi Bağlamı (detaylı modda hemen eklenir; kısa modda sona opsiyonel)
    const headerNote = cleanNote(log.headerNote || '');
    if (headerNote && detail === 'normal') {
      const normHead = lowerFirstTr(headerNote);
      if (headerNote.length <= 160) {
        sentences.push(ensurePeriod(`Üst bilgi notlarına göre çalışma, ${normHead} bağlamında yürütülmüştür`));
      } else {
        sentences.push(ensurePeriod(`Üst bilgi notu: ${capitalizeTr(headerNote.slice(0, 175).trim())}…`));
      }
    }

    // 3. Senaryo (isim doğrudan), Sistem, Konfigürasyon ve Ayrık B.H.
    const senaryoDist = countDiscrete(rows.map((r) => r.senaryo));
    const sistemDist = countDiscrete(rows.map((r) => r.sistem));
    const konfDist = countDiscrete(rows.map((r) => r.konfigurasyon));
    const bhDist = countDiscrete(rows.map((r) => r.bh));

    const setupParts = [];
    if (senaryoDist.length === 1) {
      setupParts.push(`${senaryoDist[0].label} senaryosunda`);
    } else if (senaryoDist.length > 1) {
      setupParts.push(`${formatDistItems(senaryoDist, 4)} senaryolarında`);
    }

    if (sistemDist.length === 1) {
      setupParts.push(`${sistemDist[0].label} sistemi ile`);
    } else if (sistemDist.length > 1) {
      setupParts.push(`${formatDistItems(sistemDist, 3)} sistemleri ile`);
    }

    if (konfDist.length === 1) {
      setupParts.push(`${konfDist[0].label} konfigürasyonunda`);
    } else if (konfDist.length > 1) {
      setupParts.push(`${formatDistItems(konfDist, 3)} konfigürasyonlarında`);
    }

    if (setupParts.length) {
      sentences.push(ensurePeriod(`Kayıtlar ${setupParts.join(', ')} uygulanmıştır`));
    }

    // 4. Ayrık B.H. (asla numerik ortalama alınmaz) + Hız (numerik özet)
    const paramParts = [];
    if (bhDist.length === 1) {
      paramParts.push(`ayrık B.H. değeri tüm ilgili kayıtlarda ${bhDist[0].label} olarak kaydedilmiştir`);
    } else if (bhDist.length > 1) {
      paramParts.push(`ayrık B.H. değerleri ${formatDistItems(bhDist, 5)} şeklinde dağılmıştır`);
    }

    const hizRaw = rows.map((r) => String(r.hiz || '').trim()).filter(Boolean);
    if (hizRaw.length) {
      const hizNums = hizRaw.map(parseNumericValue).filter((n) => n !== null);
      if (hizNums.length >= Math.ceil(hizRaw.length * 0.7)) {
        const minH = Math.min(...hizNums);
        const maxH = Math.max(...hizNums);
        const avgH = hizNums.reduce((s, x) => s + x, 0) / hizNums.length;
        if (Math.abs(maxH - minH) < 1e-9) {
          paramParts.push(`hız değeri ${formatTrNum(minH)} seviyesinde sabit kalmıştır`);
        } else {
          paramParts.push(`hız değerleri ${formatTrNum(minH)}–${formatTrNum(maxH)} aralığında (ortalama ${formatTrNum(avgH)}) ölçülmüştür`);
        }
      } else {
        const hizDist = countDiscrete(hizRaw);
        paramParts.push(`hız değerleri ${formatDistItems(hizDist, 4)} olarak kaydedilmiştir`);
      }
    }

    if (paramParts.length) {
      sentences.push(ensurePeriod(capitalizeTr(paramParts.join('; '))));
    }

    // 5. Dinamik Özel Sütunlar (dolu olanlar varsa — detaylı modda veya az cümle varsa)
    if (customCols.length && detail === 'normal') {
      const customSummaries = [];
      for (const col of customCols) {
        const vals = rows.map((r) => String((r.custom && r.custom[col.key]) || '').trim()).filter(Boolean);
        if (!vals.length) continue;
        const dist = countDiscrete(vals);
        const nums = vals.map(parseNumericValue).filter((n) => n !== null);
        if (nums.length === vals.length && dist.length > 4) {
          const mn = Math.min(...nums);
          const mx = Math.max(...nums);
          customSummaries.push(`${col.label}: ${formatTrNum(mn)}–${formatTrNum(mx)}`);
        } else {
          customSummaries.push(`${col.label}: ${formatDistItems(dist, 3)}`);
        }
      }
      if (customSummaries.length) {
        sentences.push(ensurePeriod(`Ek izlenen parametrelerde ${joinListTr(customSummaries.slice(0, 3))} değerleri kaydedilmiştir`));
      }
    }

    // 6. Koordinat kapsami (yalnizca kac kayitta konum alindigi — CEP50 YOK)
    const coordCount = rows.filter((r) => String(r.noktaUtm || '').trim() || String(r.noktaDd || '').trim()).length;
    if (coordCount > 0 && detail === 'normal') {
      if (coordCount === total) {
        sentences.push('Tüm kayıtlarda geçerli koordinat bilgisi kayıt altına alınmıştır.');
      } else {
        sentences.push(`Toplam ${total} kaydın ${coordCount} tanesinde koordinat bilgisi kaydedilmiştir.`);
      }
    }

    // 7. Önce & Sonra Hafif Offline Intelligence Analizi
    const analyzed = rows.map((r, idx) => {
      const recNo = String(r.kayitNo || (idx + 1)).trim();
      const onceText = cleanNote(r.onceNotlar || '');
      const sonraText = cleanNote(r.sonraNotlar || '');
      const onceCls = classifyNote(onceText);
      const sonraCls = classifyNote(sonraText);
      return {
        rowIdx: idx,
        recNo,
        row: r,
        onceText,
        sonraText,
        onceCls,
        sonraCls
      };
    });

    // 7a. Önce Notları (Hazırlık / Müdahale / Ön Koşul Temaları — sadece detaylı modda)
    const onceItems = analyzed
      .filter((a) => a.onceText)
      .map((a) => ({ text: a.onceText, rowIdx: a.rowIdx, recNo: a.recNo, kind: a.onceCls.kind }));

    if (onceItems.length && detail === 'normal') {
      const onceIssues = onceItems.filter((x) => x.kind === 'issue');
      const oncePrep = onceItems.filter((x) => x.kind !== 'issue');
      const parts = [];
      if (oncePrep.length) {
        const cl = clusterNotes(oncePrep);
        const repeated = cl.filter((c) => c.items.length >= 2);
        const chosen = (repeated.length ? repeated : cl).slice(0, 3);
        const topLabels = chosen.map((c) => {
          const lbl = lowerFirstTr(toCleanPhrase(c.label));
          return c.items.length > 1 ? `${lbl} (${c.items.length})` : lbl;
        });
        parts.push(`kayıt öncesi notlarda ağırlıklı olarak ${joinListTr(topLabels)} hazırlıkları öne çıkmıştır`);
      }
      if (onceIssues.length) {
        const clIss = clusterNotes(onceIssues);
        const topIss = clIss.slice(0, 2).map((c) => lowerFirstTr(toCleanPhrase(c.label)));
        parts.push(`${onceIssues.length} kayıtta öncül uyarı olarak ${joinListTr(topIss)} belirtilmiştir`);
      }
      if (parts.length) {
        sentences.push(ensurePeriod(capitalizeTr(parts.join('; '))));
      }
    }

    // 7b. Sonra Notları (Polarite Dağılımı + Kümelenmiş Kritik Kayıtlar)
    const sonraRows = analyzed.filter((a) => a.sonraText);
    const problemIndices = new Set();
    const issueRows = [];
    const abortRows = [];
    const nominalRows = [];
    const neutralSonraRows = [];

    for (const a of sonraRows) {
      if (a.sonraCls.kind === 'aborted') {
        abortRows.push(a);
        problemIndices.add(a.rowIdx);
      } else if (a.sonraCls.kind === 'issue') {
        issueRows.push(a);
        problemIndices.add(a.rowIdx);
      } else if (a.sonraCls.kind === 'nominal' || a.sonraCls.kind === 'adjustment') {
        nominalRows.push(a);
      } else {
        neutralSonraRows.push(a);
      }
    }

    if (sonraRows.length) {
      const outcomeParts = [];
      if (nominalRows.length) {
        if (nominalRows.length === sonraRows.length && !issueRows.length && !abortRows.length) {
          const inlineRes = nominalRows.filter((x) => x.sonraCls.resolvedInline).length;
          if (inlineRes > 0) {
            outcomeParts.push(`sonuç notu girilen tüm kayıtlar (${nominalRows.length}) olumsuz bir etki kalmaksızın olağan tamamlanmıştır`);
          } else {
            outcomeParts.push(`sonuç notlarına göre kayıtların tamamı (${nominalRows.length}) olağan şekilde tamamlanmıştır`);
          }
        } else {
          outcomeParts.push(`${nominalRows.length} kayıt olağan tamamlanmıştır`);
        }
      }

      if (issueRows.length) {
        const issClusters = clusterNotes(issueRows.map((a) => ({ text: a.sonraText, rowIdx: a.rowIdx, recNo: a.recNo })));
        const issDesc = issClusters.slice(0, 2).map((cl) => {
          const refs = cl.items.map((i) => `#${i.recNo}`).slice(0, 4).join(', ');
          const extra = cl.items.length > 4 ? '…' : '';
          return `${cl.items.length} kayıtta (Kayıt ${refs}${extra}) ${lowerFirstTr(toCleanPhrase(cl.label))}`;
        });
        outcomeParts.push(`${joinListTr(issDesc)} bulgusu bildirilmiştir`);
      }

      if (abortRows.length) {
        const abRefs = abortRows.map((a) => `#${a.recNo}`).slice(0, 4).join(', ');
        const abClusters = clusterNotes(abortRows.map((a) => ({ text: a.sonraText, rowIdx: a.rowIdx, recNo: a.recNo })));
        const abReason = abClusters.length ? ` (${lowerFirstTr(abClusters[0].label)})` : '';
        outcomeParts.push(`${abortRows.length} kayıt (Kayıt ${abRefs}) iptal/durdurma ile sonuçlanmıştır${abReason}`);
      }

      if (neutralSonraRows.length && (!outcomeParts.length || detail === 'normal')) {
        const neuClusters = clusterNotes(neutralSonraRows.map((a) => ({ text: a.sonraText, rowIdx: a.rowIdx, recNo: a.recNo })));
        const topNeu = neuClusters.slice(0, 2).map((c) => {
          const lbl = lowerFirstTr(c.label);
          return c.items.length > 1 ? `${lbl} (${c.items.length})` : lbl;
        });
        if (!outcomeParts.length) {
          outcomeParts.push(`kayıt sonrası gözlemlerde başlıca ${joinListTr(topNeu)} not edilmiştir`);
        } else {
          outcomeParts.push(`ek gözlem olarak ${joinListTr(topNeu)} kaydedilmiştir`);
        }
      }

      if (outcomeParts.length) {
        sentences.push(ensurePeriod(capitalizeTr(outcomeParts.join('; '))));
      }
    }

    // 7c. Önce -> Sonra Geçiş / Çözüm Takibi & Lift-Doğrulamalı Parametre Korelasyonu
    const insightParts = [];
    const correlations = findParameterCorrelations(rows, problemIndices, customCols);
    if (correlations.length) {
      const corrDesc = correlations.map((c) => {
        if (c.dimKey === 'senaryo') return `${c.value} senaryosunda`;
        if (c.dimKey === 'bh') return `B.H. ${c.value}`;
        return `${c.value} (${c.dimLabel})`;
      });
      if (correlations.length === 1 && correlations[0].dimKey === 'senaryo') {
        insightParts.push(`bildirilen aksaklıkların ağırlıklı olarak ${corrDesc[0]} yoğunlaştığı görülmektedir`);
      } else {
        insightParts.push(`bildirilen aksaklıkların ağırlıklı olarak ${joinListTr(corrDesc)} koşullarında yoğunlaştığı görülmektedir`);
      }
    }

    // Resolution tracking across sequence
    if (problemIndices.size > 0) {
      const probArr = [...problemIndices].sort((a, b) => a - b);
      const lastProbIdx = probArr[probArr.length - 1];
      const firstProbIdx = probArr[0];
      const laterRows = analyzed.slice(lastProbIdx + 1);
      const laterNominal = laterRows.filter((a) => a.sonraCls.kind === 'nominal' || a.sonraCls.kind === 'adjustment');

      // Check if an adjustment happened in onceNotlar right at recovery (after last problem)
      const interveningAdj = laterRows.find((a) =>
        (a.onceCls.kind === 'adjustment' || a.onceText.length > 0) &&
        (a.sonraCls.kind === 'nominal' || a.sonraCls.kind === 'neutral')
      );

      if (laterNominal.length >= 1) {
        if (interveningAdj && interveningAdj.onceText) {
          insightParts.push(
            `Kayıt #${interveningAdj.recNo} öncesinde yapılan "${lowerFirstTr(toCleanPhrase(interveningAdj.onceText))}" müdahalesi sonrasında sorunun tekrarlanmadığı gözlenmiştir`
          );
        } else {
          insightParts.push(
            `sonraki ${laterNominal.length} kayıtta benzer bir aksaklık tekrarlanmamış ve çalışma olağan akışına dönmüştür`
          );
        }
      } else if (lastProbIdx === analyzed.length - 1) {
        const lastProb = analyzed[lastProbIdx];
        insightParts.push(
          `son kayıtta da (Kayıt #${lastProb.recNo}) gözlenen "${lowerFirstTr(lastProb.sonraText)}" bulgusu nedeniyle çalışma sonrası ek teknik inceleme önerilmektedir`
        );
      }
    }

    if (insightParts.length) {
      sentences.push(ensurePeriod(capitalizeTr(insightParts.join('; '))));
    }

    // 8. Kapanış Cümlesi (özet en az ~5 cümleye ulaşsın ve yönetici kapanışı versin)
    const minTarget = detail === 'short' ? 4 : 5;
    if (sentences.length < minTarget || detail === 'normal') {
      if (problemIndices.size === 0 && sonraRows.length > 0) {
        sentences.push('Genel değerlendirmede çalışma planlandığı kapsamda kritik bir aksaklık yaşanmadan tamamlanmıştır.');
      } else if (problemIndices.size === 0 && sonraRows.length === 0) {
        sentences.push('Kayıt sonrası sonuç notu girilmediğinden değerlendirme yalnızca kaydedilen operasyonel parametreler üzerinden oluşturulmuştur.');
      }
    }

    // Cap at 10 sentences cleanly
    const finalSentences = sentences.slice(0, detail === 'short' ? 6 : 10);

    return {
      title: `Yönetici Özeti — ${logName}`,
      text: finalSentences.join(' '),
      sentences: finalSentences,
      stats: {
        totalRows: total,
        sentenceCount: finalSentences.length,
        issueCount: issueRows.length,
        abortCount: abortRows.length,
        nominalCount: nominalRows.length
      }
    };
  }

  return {
    summarizeLog,
    classifyNote,
    clusterNotes
  };
});
