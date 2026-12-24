/**
 * Mevzi — Main Application Controller
 */
(function () {
  'use strict';

  const Geo = window.MevziGeo;
  const XLSX = window.MevziXLSX;
  const Importer = window.MevziImporter;
  const Timers = window.MevziTimers;
  const Summarizer = window.MevziSummarizer;
  const DB = window.MevziDB;
  const NLP = window.MevziNLP;
  const OCR = window.MevziOCR;
  const { OfflineMap } = window.MevziMap;

  const LS_MYLOC_KEY = 'mevzi_mylocation_v1';
  const LS_LAST_LISTS_KEY = 'mevzi_last_selected_lists_v1';

  const state = {
    activeCoord: null, // { lat, lon, label }
    myLocation: null, // { lat, lon, accuracyM, manual }
    points: [],
    lists: [],
    logs: [],
    activeLogId: null,
    activeListFilter: '__ALL__', // '__ALL__' or listName
    selectedAddLists: [DB.DEFAULT_LIST], // remembered in localStorage
    selectedEditLists: [DB.DEFAULT_LIST],
    selectedPointIds: new Set(), // checked points for CEP50
    history: [],
    map: null,
    lastOcrFile: null,
    selectedPinColor: '#eab308',
    editPinColor: '#eab308',
    pendingImport: null, // incoming package awaiting conflict resolution
    pendingShare: null,  // current share modal payload
    timerCtrl: null
  };

  const $ = (id) => document.getElementById(id);

  // Embed mode support (?embed=1)
  if (new URLSearchParams(window.location.search).get('embed') === '1') {
    document.body.classList.add('embed-mode');
  }

  let toastTimer = null;
  function showToast(msg) {
    const el = $('toast');
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add('hidden'), 2400);
  }

  function showCmdOutput(html, type = 'info') {
    const el = $('cmdOutput');
    el.className = 'cmd-output';
    if (type === 'error') el.classList.add('is-error');
    if (type === 'success') el.classList.add('is-success');
    el.innerHTML = html;
    el.classList.remove('hidden');
  }

  function hideCmdOutput() {
    $('cmdOutput').classList.add('hidden');
  }

  function escapeHtml(s) {
    return String(s || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function getParseOpts() {
    const sel = $('defaultUtmZone');
    const val = (sel && sel.value) || '36N';
    const zone = parseInt(val, 10) || 36;
    const hemi = val.endsWith('S') ? 'S' : 'N';
    return { defaultZone: zone, defaultHemisphere: hemi };
  }

  function getVisiblePoints() {
    if (state.activeListFilter === '__ALL__') return state.points;
    return state.points.filter((p) => (p.lists || [DB.DEFAULT_LIST]).includes(state.activeListFilter));
  }

  /* Remember last selected lists for Nokta Ekle */
  function loadLastSelectedLists() {
    try {
      const raw = localStorage.getItem(LS_LAST_LISTS_KEY);
      if (!raw) return [DB.DEFAULT_LIST];
      const arr = JSON.parse(raw);
      if (Array.isArray(arr) && arr.length) return arr.map(String);
    } catch (_) {}
    return [DB.DEFAULT_LIST];
  }

  function saveLastSelectedLists(listsArr) {
    try {
      localStorage.setItem(LS_LAST_LISTS_KEY, JSON.stringify(listsArr));
    } catch (_) {}
  }

  function persistMyLocation(loc) {
    try {
      if (!loc) localStorage.removeItem(LS_MYLOC_KEY);
      else localStorage.setItem(LS_MYLOC_KEY, JSON.stringify(loc));
    } catch (_) {}
  }

  function loadSavedMyLocation() {
    try {
      const raw = localStorage.getItem(LS_MYLOC_KEY);
      if (!raw) return null;
      const obj = JSON.parse(raw);
      if (obj && isFinite(obj.lat) && isFinite(obj.lon)) return obj;
    } catch (_) {}
    return null;
  }

  /* Mobile Slide-Over Drawers Controller */
  function isMobileLayout() {
    return window.innerWidth <= 860;
  }

  function openMobileDrawer(drawerId) {
    closeMobileDrawers();
    const el = $(drawerId);
    if (!el) return;
    el.classList.add('open');
    $('drawerBackdrop').classList.remove('hidden');
  }

  function closeMobileDrawers() {
    document.querySelectorAll('.mobile-drawer.open').forEach((d) => d.classList.remove('open'));
    $('drawerBackdrop').classList.add('hidden');
  }

  function renderMyLocationBar() {
    const dot = $('myLocDot');
    const txt = $('myLocText');
    const meta = $('myLocMeta');
    const btnCopy = $('btnLocCopy');
    const btnFocus = $('btnLocFocus');
    const btnClear = $('btnLocClear');

    if (!state.myLocation) {
      dot.classList.remove('active');
      txt.textContent = 'Belirlenmedi (Haritadan "Konum Seç")';
      meta.textContent = '';
      meta.classList.add('hidden');
      btnCopy.classList.add('hidden');
      btnFocus.classList.add('hidden');
      btnClear.classList.add('hidden');
      return;
    }

    const loc = state.myLocation;
    const fmt = Geo.formatAll(loc.lat, loc.lon);
    dot.classList.add('active');
    txt.textContent = fmt.utm ? `${fmt.utm.formattedExact}  ·  ${fmt.dd}` : fmt.dd;
    meta.textContent = loc.manual ? '(Manuel)' : (loc.accuracyM ? `(±${Math.round(loc.accuracyM)} m)` : '');
    meta.classList.toggle('hidden', !meta.textContent);
    btnCopy.classList.remove('hidden');
    btnFocus.classList.remove('hidden');
    btnClear.classList.remove('hidden');
  }

  function applyMyLocation(lat, lon, accuracyM = null, manual = false, focus = true) {
    state.myLocation = { lat, lon, accuracyM, manual };
    persistMyLocation(state.myLocation);
    renderMyLocationBar();
    populateMeasureSelects();
    if (state.map) {
      state.map.setMyLocation(lat, lon, accuracyM, manual);
      if (focus) state.map.focusOn(lat, lon, Math.max(state.map.zoom, 35));
    }
  }

  function clearMyLocation() {
    state.myLocation = null;
    persistMyLocation(null);
    renderMyLocationBar();
    populateMeasureSelects();
    if (state.map) state.map.setMyLocation(null, null);
    showToast('Konum işareti temizlendi');
  }

  function showZoneAssumedNote(noteEl, noteText, utmRaw, onZoneSwitch) {
    noteEl.innerHTML = '';
    const span = document.createElement('span');
    span.textContent = noteText;
    noteEl.appendChild(span);

    if (utmRaw) {
      const bar = document.createElement('span');
      bar.className = 'zone-quick-bar';
      ['35N', '36N', '37N', '38N'].forEach((zStr) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'zone-quick-btn';
        b.textContent = zStr;
        b.addEventListener('click', () => {
          const sel = $('defaultUtmZone');
          if (sel) sel.value = zStr;
          onZoneSwitch(parseInt(zStr, 10), zStr.endsWith('S') ? 'S' : 'N');
        });
        bar.appendChild(b);
      });
      noteEl.appendChild(bar);
    }
    noteEl.classList.remove('hidden');
  }

  function setCoordinate(lat, lon, options = {}) {
    const {
      detectedFormat = 'DD',
      targetFormat = null,
      note = null,
      utmRaw = null,
      zoneAssumed = false,
      label = '',
      raw = null,
      recordHistory = true,
      focusMap = true
    } = options;

    const fmt = Geo.formatAll(lat, lon);
    state.activeCoord = { lat: fmt.lat, lon: fmt.lon, label: label || fmt.dd };

    $('outDD').textContent = fmt.dd;
    $('outDMS').textContent = fmt.dms;
    $('outDDM').textContent = fmt.ddm;

    if (fmt.utm) {
      $('outUTM').textContent = fmt.utm.formattedExact;
      $('outUTMSub').textContent = `Hemi: ${fmt.utm.formattedHemi}  |  Grid Conv: ${fmt.utm.convergence.toFixed(3)}°`;
    } else {
      $('outUTM').textContent = fmt.utmError || 'Tanımsız';
      $('outUTMSub').textContent = '';
    }

    $('outMGRS').textContent = fmt.mgrs ? fmt.mgrs.formatted : (fmt.utmError || 'Tanımsız');

    const badge = $('detectedBadge');
    badge.textContent = `Girdi: ${detectedFormat}`;
    badge.classList.remove('hidden');

    const noteEl = $('coordNote');
    if (note && zoneAssumed && utmRaw) {
      showZoneAssumedNote(noteEl, note, utmRaw, (newZone, newHemi) => {
        const res = Geo.utmToLatLon(newZone, utmRaw.easting, utmRaw.northing, newHemi === 'S' ? 'SOUTH' : 'NORTH');
        setCoordinate(res.lat, res.lon, {
          detectedFormat: 'UTM',
          label,
          raw: `${newZone}${newHemi} ${utmRaw.easting} ${utmRaw.northing}`,
          note: `Zone ${newZone}${newHemi} seçildi.`,
          zoneAssumed: true,
          utmRaw,
          recordHistory: false,
          focusMap: true
        });
      });
    } else if (note) {
      noteEl.textContent = note;
      noteEl.classList.remove('hidden');
    } else {
      noteEl.classList.add('hidden');
    }

    document.querySelectorAll('.format-row').forEach((row) => {
      row.classList.toggle('highlighted', targetFormat && row.dataset.fmt === targetFormat);
    });

    if (state.map) {
      state.map.setMeasureLine(null);
      state.map.setActivePoint(fmt.lat, fmt.lon, label || (fmt.utm ? `${fmt.utm.zone}${fmt.utm.band}` : ''));
      if (focusMap) {
        state.map.focusOn(fmt.lat, fmt.lon, Math.max(state.map.zoom, 10));
      }
    }

    if (recordHistory) {
      DB.addHistory({
        raw: raw || fmt.dd,
        format: detectedFormat,
        lat: fmt.lat,
        lon: fmt.lon
      }).then(refreshHistory).catch(() => {});
    }
  }

  /* Two-Point Metrics */
  function formatSignedMeters(val, posLabel, negLabel) {
    const sign = val >= 0 ? '+' : '−';
    const abs = Math.abs(val);
    const dir = val >= 0 ? posLabel : negLabel;
    const primary = abs >= 1000 ? `${sign}${(abs / 1000).toFixed(3)} km` : `${sign}${abs.toFixed(1)} m`;
    const secondary = abs >= 1000 ? `${sign}${Math.round(abs)} m (${dir})` : `${dir}`;
    return { primary, secondary };
  }

  function formatMeters(m) {
    return m >= 1000 ? `${(m / 1000).toFixed(3)} km` : `${m.toFixed(1)} m`;
  }

  function renderTwoPointMetrics(from, to) {
    const res = Geo.distanceAndBearing(from.lat, from.lon, to.lat, to.lon);
    const distPrimary = formatMeters(res.distanceM);
    const distSub = res.distanceM >= 1000 ? `${Math.round(res.distanceM)} m` : `${res.distanceKm.toFixed(4)} km`;

    const eastFmt = formatSignedMeters(res.eastM, 'Doğu', 'Batı');
    const northFmt = formatSignedMeters(res.northM, 'Kuzey', 'Güney');

    $('mDist').textContent = distPrimary;
    $('mDistSub').textContent = distSub;
    $('mEast').textContent = eastFmt.primary;
    $('mEastSub').textContent = eastFmt.secondary;
    $('mNorth').textContent = northFmt.primary;
    $('mNorthSub').textContent = northFmt.secondary;
    $('mBearing').textContent = `${res.bearingDeg.toFixed(2)}°`;
    $('mBearingSub').textContent = `${Math.round(res.bearingMil)} mil · Geri: ${res.backBearingDeg.toFixed(1)}°`;

    const pairBadge = $('measurePairBadge');
    pairBadge.textContent = `${from.label} → ${to.label}`;
    pairBadge.classList.remove('hidden');

    const gridSub = $('mGridSub');
    if (res.gridEastM !== null && res.gridNorthM !== null) {
      const ge = `${res.gridEastM >= 0 ? '+' : '−'}${Math.abs(res.gridEastM).toFixed(1)} m`;
      const gn = `${res.gridNorthM >= 0 ? '+' : '−'}${Math.abs(res.gridNorthM).toFixed(1)} m`;
      gridSub.textContent = `UTM Grid (${res.gridZone}${res.sameUtmZone ? '' : ' ortak projeksiyon'}): ΔE = ${ge}  |  ΔN = ${gn}`;
      gridSub.classList.remove('hidden');
    } else {
      gridSub.classList.add('hidden');
    }

    if (state.map) {
      state.map.setMeasureLine({
        from,
        to,
        distText: `${res.distanceM >= 1000 ? res.distanceKm.toFixed(2) + ' km' : Math.round(res.distanceM) + ' m'} · ${res.bearingDeg.toFixed(1)}°`
      });
      const cLat = (from.lat + to.lat) / 2;
      const cLon = (from.lon + to.lon) / 2;
      const cosF = Math.max(0.25, Math.cos((cLat * Math.PI) / 180));
      const dLat = Math.max(0.002, Math.abs(to.lat - from.lat) * 1.8);
      const dLon = Math.max(0.003, Math.abs(to.lon - from.lon) * 1.8) * cosF;
      const zLat = (state.map.height / dLat) * (360 / state.map.width);
      const zLon = 360 / dLon;
      state.map.focusOn(cLat, cLon, Math.max(1.1, Math.min(80000, Math.min(zLat, zLon))));
    }

    showCmdOutput(
      `<strong>${escapeHtml(from.label)} → ${escapeHtml(to.label)}</strong><br>` +
      `Mesafe: <code>${distPrimary}</code> · Doğu (ΔE): <code>${eastFmt.primary}</code> · Kuzey (ΔN): <code>${northFmt.primary}</code> · Bearing: <code>${res.bearingDeg.toFixed(2)}°</code> (<code>${Math.round(res.bearingMil)} mil</code>)`,
      'success'
    );
    return res;
  }

  function populateMeasureSelects() {
    const selA = $('selPointA');
    const selB = $('selPointB');
    const cepSel = $('cepCenterSelect');
    if (!selA || !selB) return;

    const prevA = selA.value;
    const prevB = selB.value;
    const prevCep = cepSel ? cepSel.value : '__mpi__';

    const opts = [
      { value: '__active__', label: 'Aktif Nokta' },
      { value: '__myloc__', label: state.myLocation ? (state.myLocation.manual ? 'Konumum (Manuel)' : `Konumum (±${Math.round(state.myLocation.accuracyM || 0)}m)`) : 'Konumum (alınmadı)' },
      ...state.points.map((p) => ({ value: `pin:${p.id}`, label: `[${(p.lists || [DB.DEFAULT_LIST]).join(', ')}] ${p.name}` })),
      { value: '__manual__', label: 'Manuel Koordinat Gir...' }
    ];

    const fill = (sel, prev, fallbackIdx) => {
      sel.innerHTML = '';
      opts.forEach((o) => {
        const opt = document.createElement('option');
        opt.value = o.value;
        opt.textContent = o.label;
        sel.appendChild(opt);
      });
      if (prev && opts.some((o) => o.value === prev)) {
        sel.value = prev;
      } else if (opts[fallbackIdx]) {
        sel.value = opts[fallbackIdx].value;
      }
    };

    fill(selA, prevA, state.points.length >= 1 ? 2 : 0);
    fill(selB, prevB, state.points.length >= 2 ? 3 : (state.points.length === 1 ? 0 : opts.length - 1));
    syncManualInputs();

    if (cepSel) {
      cepSel.innerHTML = '';
      const cepOpts = [
        { value: '__mpi__', label: 'Merkez: MPI (Ortalama)' },
        { value: '__active__', label: 'Hedef: Aktif Nokta' },
        ...state.points.map((p) => ({ value: `pin:${p.id}`, label: `Hedef: ${p.name}` }))
      ];
      cepOpts.forEach((o) => {
        const opt = document.createElement('option');
        opt.value = o.value;
        opt.textContent = o.label;
        cepSel.appendChild(opt);
      });
      cepSel.value = cepOpts.some((o) => o.value === prevCep) ? prevCep : '__mpi__';
    }
  }

  function syncManualInputs() {
    $('manualPointA').classList.toggle('hidden', $('selPointA').value !== '__manual__');
    $('manualPointB').classList.toggle('hidden', $('selPointB').value !== '__manual__');
  }

  function resolveEndpoint(selId, manualId, fallbackLabel) {
    const val = $(selId).value;
    if (val === '__active__') {
      if (!state.activeCoord) throw new Error(`${fallbackLabel} için aktif koordinat yok.`);
      return { lat: state.activeCoord.lat, lon: state.activeCoord.lon, label: state.activeCoord.label || 'Aktif Nokta' };
    }
    if (val === '__myloc__') {
      if (!state.myLocation) throw new Error('Önce "Konumum" veya "Konum Seç" ile mevcut konumunuzu belirleyin.');
      return { lat: state.myLocation.lat, lon: state.myLocation.lon, label: 'Konumum' };
    }
    if (val === '__manual__') {
      const raw = $(manualId).value.trim();
      const parsed = Geo.parseCoordinate(raw, getParseOpts());
      if (!parsed) throw new Error(`${fallbackLabel} koordinatı anlaşılamadı: "${raw}"`);
      return { lat: parsed.lat, lon: parsed.lon, label: parsed.raw };
    }
    if (val.startsWith('pin:')) {
      const id = Number(val.slice(4));
      const p = state.points.find((x) => x.id === id);
      if (!p) throw new Error(`${fallbackLabel} noktası bulunamadı.`);
      return { lat: p.lat, lon: p.lon, label: p.name };
    }
    throw new Error(`${fallbackLabel} seçimi geçersiz.`);
  }

  /* GPS / OS Current Location + Accuracy Guard + Manual Fallback */
  function showLocationActionBanner(reasonText, lowAccuracyPos = null) {
    const out = $('cmdOutput');
    out.className = 'cmd-output is-error';
    out.innerHTML = `<div>${escapeHtml(reasonText)}</div><div class="inline-action-bar"></div>`;
    const bar = out.querySelector('.inline-action-bar');

    const btnPick = document.createElement('button');
    btnPick.type = 'button';
    btnPick.className = 'btn btn-primary btn-xs';
    btnPick.textContent = 'Haritadan Konumumu İşaretle';
    btnPick.addEventListener('click', () => {
      closeMobileDrawers();
      if (state.map) state.map.setPickLocationMode(true);
      showToast('Haritada bulunduğun noktaya tıkla');
    });
    bar.appendChild(btnPick);

    const btnUseActive = document.createElement('button');
    btnUseActive.type = 'button';
    btnUseActive.className = 'btn btn-secondary btn-xs';
    btnUseActive.textContent = 'Aktif Koordinatı Konumum Yap';
    btnUseActive.addEventListener('click', () => {
      if (!state.activeCoord) return;
      applyMyLocation(state.activeCoord.lat, state.activeCoord.lon, null, true, true);
      showCmdOutput(`Konumum manuel ayarlandı: <code>${state.activeCoord.lat.toFixed(6)}, ${state.activeCoord.lon.toFixed(6)}</code>`, 'success');
      showToast('Konumum işaretlendi');
    });
    bar.appendChild(btnUseActive);

    if (lowAccuracyPos) {
      const btnUseAnyway = document.createElement('button');
      btnUseAnyway.type = 'button';
      btnUseAnyway.className = 'btn btn-ghost btn-xs';
      btnUseAnyway.textContent = 'Yine de Bu Tahmini Göster';
      btnUseAnyway.addEventListener('click', () => {
        applyMyLocation(lowAccuracyPos.latitude, lowAccuracyPos.longitude, lowAccuracyPos.accuracy, false, true);
        showCmdOutput(
          `Düşük doğruluklu ağ tahmini gösteriliyor: <code>${lowAccuracyPos.latitude.toFixed(5)}, ${lowAccuracyPos.longitude.toFixed(5)}</code> (±${formatMeters(lowAccuracyPos.accuracy)})`,
          'info'
        );
      });
      bar.appendChild(btnUseAnyway);
    }

    if (state.myLocation) {
      const btnClear = document.createElement('button');
      btnClear.type = 'button';
      btnClear.className = 'btn btn-danger btn-xs';
      btnClear.textContent = 'Mevcut İşareti Sil';
      btnClear.addEventListener('click', () => {
        clearMyLocation();
        hideCmdOutput();
      });
      bar.appendChild(btnClear);
    }

    out.classList.remove('hidden');
    if (isMobileLayout()) openMobileDrawer('drawerLeft');
  }

  function locateUser() {
    if (!('geolocation' in navigator)) {
      showLocationActionBanner('Bu tarayıcı Geolocation (GPS) desteklemiyor. Doğru konum için haritadan işaretleyin.');
      return;
    }
    showCmdOutput('Cihaz konumu sorgulanıyor (GPS)...', 'info');
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const { latitude, longitude, accuracy } = pos.coords;
        // Desktop PCs without GPS return coarse IP/Wi-Fi estimates (often 2 km - 300 km off)
        if (accuracy > 2000) {
          showLocationActionBanner(
            `Tarayıcı donanımsal GPS değil, kaba IP/ağ tahmini döndürdü (±${formatMeters(accuracy)} sapma — yanlış şehir/bölge olabilir). Doğru konum için haritadan işaretleyin veya telefonda GPS ile açın.`,
            { latitude, longitude, accuracy }
          );
          return;
        }

        applyMyLocation(latitude, longitude, accuracy, false, true);
        setCoordinate(latitude, longitude, {
          detectedFormat: 'GPS',
          label: 'Konumum',
          raw: `${latitude.toFixed(6)}, ${longitude.toFixed(6)}`,
          focusMap: false
        });
        const warn = accuracy > 250 ? ' (düşük doğruluk — ağ/Wi-Fi tahmini)' : '';
        showCmdOutput(
          `Konum tespit edildi: <code>${latitude.toFixed(6)}, ${longitude.toFixed(6)}</code> (doğruluk: <code>±${Math.round(accuracy)} m</code>${warn})`,
          accuracy > 250 ? 'info' : 'success'
        );
        showToast('Konumum haritada işaretlendi');
      },
      (err) => {
        const reasons = {
          1: 'Konum izni reddedildi (tarayıcı veya OS konum izni kapalı).',
          2: 'Cihaz GPS/OS konum servisi konum döndüremedi (masaüstü PC\'de GPS çipi yok/kapalı olabilir).',
          3: 'Konum isteği zaman aşımına uğradı.'
        };
        showLocationActionBanner(reasons[err.code] || `Konum alınamadı: ${err.message}`);
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 }
    );
  }

  /* CEP50 Calculation on Selected Points */
  function updateSelectedCountUI() {
    // Prune IDs that no longer exist
    const validIds = new Set(state.points.map((p) => p.id));
    for (const id of [...state.selectedPointIds]) {
      if (!validIds.has(id)) state.selectedPointIds.delete(id);
    }
    $('selectedCount').textContent = String(state.selectedPointIds.size);
  }

  function runCep50Calculation() {
    const selectedPts = state.points.filter((p) => state.selectedPointIds.has(p.id));
    if (selectedPts.length < 2) {
      showCmdOutput('CEP50 hesabı için listeden en az <strong>2 nokta</strong> işaretleyin (kutucuklardan seçin).', 'error');
      return;
    }

    let refPoint = null;
    const centerVal = $('cepCenterSelect').value;
    if (centerVal === '__active__' && state.activeCoord) {
      refPoint = { lat: state.activeCoord.lat, lon: state.activeCoord.lon, label: state.activeCoord.label || 'Aktif Nokta' };
    } else if (centerVal.startsWith('pin:')) {
      const id = Number(centerVal.slice(4));
      const p = state.points.find((x) => x.id === id);
      if (p) refPoint = { lat: p.lat, lon: p.lon, label: p.name };
    }

    try {
      const res = Geo.computeCep50(selectedPts, refPoint);
      const mpiFmt = Geo.formatAll(res.mpi.lat, res.mpi.lon);

      $('cepResultTitle').textContent = refPoint
        ? `CEP50 Analizi (${res.count} nokta · Hedef: ${refPoint.label})`
        : `CEP50 Analizi (${res.count} nokta · Merkez: MPI)`;

      $('cepValMain').textContent = formatMeters(res.cep50);
      $('cepValSub').textContent = refPoint
        ? `Hedef Medyan · MPI Parametrik: ${formatMeters(res.cep50Parametric)}`
        : `Parametrik · Medyan (Ampirik): ${formatMeters(res.cep50Empirical)}`;

      $('cepMpiVal').textContent = mpiFmt.dd;
      $('cepMpiSub').textContent = mpiFmt.utm ? mpiFmt.utm.formatted : '';

      $('cepR95Val').textContent = `${formatMeters(res.r95)} / ${formatMeters(res.drms)}`;
      $('cepSigmaSub').textContent = `σE: ${formatMeters(res.sigmaX)} · σN: ${formatMeters(res.sigmaY)}`;

      if (res.bias) {
        $('cepExtraLabel').textContent = 'Hedefe Sapma (MPI Bias)';
        $('cepExtraVal').textContent = `${formatMeters(res.bias.distanceM)} · ${res.bias.bearingDeg.toFixed(1)}°`;
        const bE = formatSignedMeters(res.bias.eastM, 'D', 'B');
        const bN = formatSignedMeters(res.bias.northM, 'K', 'G');
        $('cepExtraSub').textContent = `ΔE ${bE.primary} · ΔN ${bN.primary} · Max ${formatMeters(res.maxRadius)}`;
      } else {
        $('cepExtraLabel').textContent = 'Ort. / Max Yarıçap';
        $('cepExtraVal').textContent = `${formatMeters(res.meanRadius)} / ${formatMeters(res.maxRadius)}`;
        $('cepExtraSub').textContent = `Min: ${formatMeters(res.minRadius)} · Ana eksen: ${formatMeters(res.sigmaMajor)} / ${formatMeters(res.sigmaMinor)}`;
      }

      $('cepResultBox').classList.remove('hidden');
      $('btnClearCepOverlay').classList.remove('hidden');

      if (state.map) {
        state.map.setCepOverlay({
          center: res.center,
          mpi: res.mpi,
          cep50M: res.cep50,
          r95M: res.r95
        });
        const fitR = Math.max(res.maxRadius, res.r95, res.cep50, 50);
        state.map.fitRadius(res.center.lat, res.center.lon, fitR);
      }

      showCmdOutput(
        `<strong>CEP50 (${res.count} nokta):</strong> <code>${formatMeters(res.cep50)}</code> · R95: <code>${formatMeters(res.r95)}</code> · MPI: <code>${mpiFmt.dd}</code>`,
        'success'
      );
    } catch (err) {
      showCmdOutput(escapeHtml(err.message), 'error');
    }
  }

  /* Command Execution */
  async function executeCommand(rawText) {
    const text = String(rawText || '').trim();
    if (!text) return;

    const cmd = NLP.parseCommand(text, {
      activeCoord: state.activeCoord,
      myLocation: state.myLocation,
      points: state.points,
      parseOpts: getParseOpts()
    });

    switch (cmd.intent) {
      case 'EMPTY':
        return;

      case 'HELP':
        $('helpModal').classList.remove('hidden');
        return;

      case 'MY_LOCATION':
        locateUser();
        return;

      case 'FIT_PINS':
        if (state.map && state.map.fitPoints()) {
          showCmdOutput(`Harita görünür noktalara sığdırıldı.`, 'success');
        } else {
          showCmdOutput('Haritada sığdırılacak nokta yok.', 'error');
        }
        return;

      case 'LIST_POINTS': {
        activateTab('points');
        const vis = getVisiblePoints();
        if (!vis.length) {
          showCmdOutput('Kayıtlı nokta yok. Örnek: <code>pinle tepe1 39.9255 32.8662</code>');
        } else {
          const names = vis.map((p) => `<code>${escapeHtml(p.name)}</code>`).join(', ');
          showCmdOutput(`Noktalar (${vis.length}): ${names}`, 'success');
        }
        return;
      }

      case 'SHOW_HISTORY':
        activateTab('history');
        showCmdOutput(`Son ${state.history.length} dönüşüm geçmiş sekmesinde gösteriliyor.`);
        return;

      case 'CONVERT':
        hideCmdOutput();
        setCoordinate(cmd.coord.lat, cmd.coord.lon, {
          detectedFormat: cmd.coord.detectedFormat,
          targetFormat: cmd.targetFormat,
          note: cmd.coord.note,
          zoneAssumed: cmd.coord.zoneAssumed,
          utmRaw: cmd.coord.utmRaw,
          raw: text
        });
        if (cmd.targetFormat) {
          showCmdOutput(`<strong>${cmd.coord.detectedFormat} → ${cmd.targetFormat}</strong> dönüştürüldü.`, 'success');
        }
        return;

      case 'SHOW_POINT':
        setCoordinate(cmd.point.lat, cmd.point.lon, {
          detectedFormat: 'NOKTA',
          targetFormat: cmd.targetFormat,
          label: cmd.point.name,
          raw: cmd.point.name,
          recordHistory: false
        });
        showCmdOutput(`Nokta yüklendi: <strong>${escapeHtml(cmd.point.name)}</strong> [${escapeHtml((cmd.point.lists || [DB.DEFAULT_LIST]).join(', '))}]`, 'success');
        return;

      case 'SAVE_POINT': {
        if (!cmd.coord) {
          showCmdOutput('Eklenecek koordinat yok. Örnek: <code>pinle tepe1 546715, 4160461</code>', 'error');
          return;
        }
        const name = cmd.name || `Nokta-${state.points.length + 1}`;
        const lists = state.selectedAddLists.length ? [...state.selectedAddLists] : [DB.DEFAULT_LIST];
        try {
          const saved = await DB.savePoint({
            name,
            lat: cmd.coord.lat,
            lon: cmd.coord.lon,
            color: cmd.color || state.selectedPinColor,
            lists
          });
          await refreshAllData();
          setCoordinate(saved.lat, saved.lon, {
            detectedFormat: cmd.detectedFormat || 'NOKTA',
            note: cmd.note || null,
            zoneAssumed: cmd.parsedCoord ? cmd.parsedCoord.zoneAssumed : false,
            utmRaw: cmd.parsedCoord ? cmd.parsedCoord.utmRaw : null,
            label: saved.name,
            recordHistory: true
          });
          showCmdOutput(`Nokta eklendi: <strong>${escapeHtml(saved.name)}</strong> [${escapeHtml(saved.lists.join(', '))}] (<code>${saved.lat.toFixed(6)}, ${saved.lon.toFixed(6)}</code>)`, 'success');
          showToast(`${saved.name} eklendi`);
        } catch (err) {
          showCmdOutput(escapeHtml(err.message), 'error');
        }
        return;
      }

      case 'DELETE_POINT': {
        if (!cmd.point) {
          showCmdOutput(`Silinecek nokta bulunamadı: <code>${escapeHtml(cmd.name || '')}</code>`, 'error');
          return;
        }
        await DB.deletePoint(cmd.point.id);
        state.selectedPointIds.delete(cmd.point.id);
        await refreshAllData();
        showCmdOutput(`Silindi: <strong>${escapeHtml(cmd.point.name)}</strong>`, 'success');
        showToast(`${cmd.point.name} silindi`);
        return;
      }

      case 'DISTANCE':
        renderTwoPointMetrics(cmd.from, cmd.to);
        return;

      case 'DISTANCE_NEED_POINTS':
        showCmdOutput('Mesafe için iki nokta gerekli. Örnek: <code>tepe1 ile tepe2 mesafe</code>', 'error');
        return;

      case 'PROJECT': {
        if (!cmd.origin) {
          showCmdOutput('Başlangıç noktası gerekli. Örnek: <code>tepe1 45 derece 2500m</code>', 'error');
          return;
        }
        const target = Geo.destinationPoint(cmd.origin.lat, cmd.origin.lon, cmd.bearingDeg, cmd.distanceM);
        setCoordinate(target.lat, target.lon, {
          detectedFormat: 'HESAP',
          targetFormat: cmd.targetFormat,
          label: 'Hedef',
          raw: text
        });
        if (state.map) {
          state.map.setMeasureLine({
            from: cmd.origin,
            to: { lat: target.lat, lon: target.lon, label: 'Hedef' },
            distText: `${cmd.distanceM >= 1000 ? (cmd.distanceM / 1000).toFixed(2) + ' km' : Math.round(cmd.distanceM) + ' m'} · ${cmd.bearingDeg.toFixed(1)}°`
          });
        }
        const mil = (cmd.bearingDeg / 360) * 6400;
        showCmdOutput(
          `<strong>Hedef Hesaplandı</strong> (${escapeHtml(cmd.origin.label)} + <code>${cmd.bearingDeg.toFixed(2)}° / ${Math.round(mil)} mil</code>, <code>${cmd.distanceM} m</code>) → <code>${target.lat.toFixed(6)}, ${target.lon.toFixed(6)}</code>`,
          'success'
        );
        return;
      }

      case 'MATH': {
        try {
          const val = typeof cmd.value === 'number' ? cmd.value : Geo.evalSafeMath(cmd.expr);
          const nice = Number.isInteger(val) ? String(val) : Number(val.toFixed(8)).toString();
          showCmdOutput(`Matematik: <code>${escapeHtml(cmd.expr)}</code> = <strong><code>${nice}</code></strong>`, 'success');
        } catch (err) {
          showCmdOutput(`Hesaplama hatası: ${escapeHtml(err.message)}`, 'error');
        }
        return;
      }

      default:
        showCmdOutput(
          `Komut veya koordinat anlaşılamadı: <code>${escapeHtml(text)}</code>. Örnekler için <strong>Komutlar (?)</strong> butonuna tıklayın.`,
          'error'
        );
    }
  }

  /* OCR Handling */
  async function runOcr(file, targetMode = 'main') {
    if (!file) return;
    state.lastOcrFile = file;

    const progWrap = $('ocrProgressWrap');
    const progBar = $('ocrProgressBar');
    const statusText = $('ocrStatusText');
    const pinStatus = $('pinOcrStatus');

    progWrap.classList.remove('hidden');
    progBar.style.width = '5%';
    statusText.textContent = 'Görsel işleniyor...';
    if (targetMode === 'pin' && pinStatus) {
      pinStatus.textContent = 'Fotoğraf okunuyor (%5)...';
      pinStatus.classList.remove('hidden');
    }

    try {
      const result = await OCR.recognize(
        file,
        { parseOpts: getParseOpts() },
        (pct, status) => {
          progBar.style.width = `${pct}%`;
          statusText.textContent = `${status} (${pct}%)`;
          if (targetMode === 'pin' && pinStatus) {
            pinStatus.textContent = `Fotoğraf okunuyor: ${status} (${pct}%)`;
          }
        }
      );

      $('ocrPreviewImg').src = result.previewDataUrl;
      $('ocrTextArea').value = result.text;
      $('ocrConf').textContent = result.confidence ? `(güven: %${Math.round(result.confidence)})` : '';
      $('ocrResultWrap').classList.remove('hidden');

      const found = parseOcrTextAndApply(result.text, targetMode);
      if (targetMode === 'pin' && pinStatus) {
        if (found.length) {
          pinStatus.textContent = `Okundu [${found[0].detectedFormat}]: ${found[0].raw} — Nokta adı yazıp "Nokta Ekle"ye basın.`;
        } else {
          pinStatus.textContent = 'Fotoğrafta otomatik koordinat bulunamadı; üstteki OCR metnini düzenleyebilirsiniz.';
        }
      }
    } catch (err) {
      showCmdOutput(`OCR hatası: ${escapeHtml(err.message)}`, 'error');
      if (targetMode === 'pin' && pinStatus) {
        pinStatus.textContent = `OCR hatası: ${err.message}`;
      }
    } finally {
      setTimeout(() => progWrap.classList.add('hidden'), 600);
    }
  }

  function parseOcrTextAndApply(text, targetMode = 'main') {
    const candidates = Geo.extractAllCoordinates(text, getParseOpts());
    const wrap = $('ocrCandidates');
    wrap.innerHTML = '';

    if (!candidates.length) {
      wrap.innerHTML = '<span class="muted-note">Otomatik koordinat bulunamadı — metni elle düzeltip tekrar deneyin.</span>';
      return [];
    }

    candidates.forEach((cand, idx) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'candidate-btn';
      btn.textContent = `[${cand.detectedFormat}] ${cand.raw}`;
      btn.addEventListener('click', () => {
        $('cmdInput').value = cand.raw;
        $('pointCoordInput').value = cand.raw;
        setCoordinate(cand.lat, cand.lon, {
          detectedFormat: `OCR · ${cand.detectedFormat}`,
          note: cand.note,
          zoneAssumed: cand.zoneAssumed,
          utmRaw: cand.utmRaw,
          raw: cand.raw
        });
        showToast('OCR koordinatı uygulandı');
      });
      wrap.appendChild(btn);

      if (idx === 0) {
        $('cmdInput').value = cand.raw;
        $('pointCoordInput').value = cand.raw;
        setCoordinate(cand.lat, cand.lon, {
          detectedFormat: `OCR · ${cand.detectedFormat}`,
          note: cand.note,
          zoneAssumed: cand.zoneAssumed,
          utmRaw: cand.utmRaw,
          raw: cand.raw
        });
        showCmdOutput(`Fotoğraftan koordinat okundu (<strong>${cand.detectedFormat}</strong>): <code>${escapeHtml(cand.raw)}</code>`, 'success');
        if (targetMode === 'pin' && !$('pointNameInput').value.trim()) {
          $('pointNameInput').focus();
        }
      }
    });
    return candidates;
  }

  /* Multi-list Chip Picker Renderer */
  function renderMultiListPicker(containerEl, selectedArr, onChange) {
    containerEl.innerHTML = '';
    state.lists.forEach((l) => {
      const isSel = selectedArr.includes(l.name);
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `ml-chip${isSel ? ' selected' : ''}`;
      btn.dataset.list = l.name;
      btn.textContent = isSel ? `✓ ${l.name}` : l.name;
      btn.addEventListener('click', () => {
        let next;
        if (selectedArr.includes(l.name)) {
          if (selectedArr.length === 1) {
            showToast('En az 1 liste seçili kalmalı');
            return;
          }
          next = selectedArr.filter((x) => x !== l.name);
        } else {
          next = [...selectedArr, l.name];
        }
        onChange(next);
      });
      containerEl.appendChild(btn);
    });
  }

  /* Point Editing */
  function openEditPinModal(pin) {
    $('editPinId').value = String(pin.id);
    $('editPinName').value = pin.name;
    $('editPinCoord').value = `${pin.lat.toFixed(6)}, ${pin.lon.toFixed(6)}`;
    $('editPinNote').value = pin.note || '';

    state.selectedEditLists = [...(pin.lists && pin.lists.length ? pin.lists : [DB.DEFAULT_LIST])];
    renderEditListsPicker();

    state.editPinColor = pin.color || '#eab308';
    document.querySelectorAll('#editPinColorPicker .color-dot').forEach((d) => {
      d.classList.toggle('active', d.dataset.color === state.editPinColor);
    });

    $('editPinModal').classList.remove('hidden');
    $('editPinName').focus();
  }

  function renderEditListsPicker() {
    renderMultiListPicker($('editPointListsPicker'), state.selectedEditLists, (next) => {
      state.selectedEditLists = next;
      renderEditListsPicker();
    });
  }

  function closeEditPinModal() {
    $('editPinModal').classList.add('hidden');
  }

  function renderAddListsPicker() {
    // Filter out any deleted lists, ensure at least 1 selected
    const validNames = new Set(state.lists.map((l) => l.name));
    state.selectedAddLists = state.selectedAddLists.filter((n) => validNames.has(n));
    if (!state.selectedAddLists.length) state.selectedAddLists = [DB.DEFAULT_LIST];
    saveLastSelectedLists(state.selectedAddLists);

    renderMultiListPicker($('addPointListsPicker'), state.selectedAddLists, (next) => {
      state.selectedAddLists = next;
      saveLastSelectedLists(next);
      renderAddListsPicker();
    });
  }

  function renderExportListSelect() {
    const sel = $('exportListSelect');
    if (!sel) return;
    const prev = sel.value || '__ALL__';
    sel.innerHTML = '';
    const allOpt = document.createElement('option');
    allOpt.value = '__ALL__';
    allOpt.textContent = `Tüm Listeler (${state.points.length} nokta)`;
    sel.appendChild(allOpt);
    state.lists.forEach((l) => {
      const cnt = state.points.filter((p) => (p.lists || [DB.DEFAULT_LIST]).includes(l.name)).length;
      const opt = document.createElement('option');
      opt.value = l.name;
      opt.textContent = `${l.name} (${cnt} nokta)`;
      sel.appendChild(opt);
    });
    if (prev && [...sel.options].some((o) => o.value === prev)) {
      sel.value = prev;
    } else if (state.activeListFilter !== '__ALL__' && [...sel.options].some((o) => o.value === state.activeListFilter)) {
      sel.value = state.activeListFilter;
    }
  }

  function renderListsUI() {
    renderAddListsPicker();
    renderExportListSelect();

    const bar = $('listsBar');
    bar.innerHTML = '';

    const allBtn = document.createElement('button');
    allBtn.type = 'button';
    allBtn.className = `list-pill${state.activeListFilter === '__ALL__' ? ' active' : ''}`;
    allBtn.textContent = `Tümü (${state.points.length})`;
    allBtn.addEventListener('click', () => {
      state.activeListFilter = '__ALL__';
      renderListsUI();
      renderPointsList();
      if (state.map) state.map.setSavedPoints(getVisiblePoints());
    });
    bar.appendChild(allBtn);

    state.lists.forEach((l) => {
      const count = state.points.filter((p) => (p.lists || [DB.DEFAULT_LIST]).includes(l.name)).length;
      const pill = document.createElement('div');
      pill.className = `list-pill${state.activeListFilter === l.name ? ' active' : ''}`;

      const lbl = document.createElement('span');
      lbl.textContent = `${l.name} (${count})`;
      lbl.addEventListener('click', () => {
        state.activeListFilter = l.name;
        renderListsUI();
        renderPointsList();
        if (state.map) {
          state.map.setSavedPoints(getVisiblePoints());
          if (count > 0) state.map.fitPoints();
        }
      });
      pill.appendChild(lbl);

      if (l.name !== DB.DEFAULT_LIST) {
        const del = document.createElement('button');
        del.type = 'button';
        del.className = 'list-pill-del';
        del.title = `"${l.name}" listesini sil`;
        del.textContent = '×';
        del.addEventListener('click', async (e) => {
          e.stopPropagation();
          await DB.deleteList(l.name, false);
          if (state.activeListFilter === l.name) state.activeListFilter = '__ALL__';
          await refreshAllData();
          showToast(`"${l.name}" silindi`);
        });
        pill.appendChild(del);
      }

      bar.appendChild(pill);
    });

    // Show Clone / Share List buttons only when a specific list is selected
    const hasSpecificList = state.activeListFilter !== '__ALL__';
    const btnCloneL = $('btnCloneList');
    const btnShareL = $('btnShareList');
    if (btnCloneL) btnCloneL.classList.toggle('hidden', !hasSpecificList);
    if (btnShareL) btnShareL.classList.toggle('hidden', !hasSpecificList);
  }

  async function refreshAllData() {
    const [lists, points] = await Promise.all([DB.getLists(), DB.getPoints()]);
    state.lists = lists;
    state.points = points;
    if (state.activeListFilter !== '__ALL__' && !lists.some((l) => l.name === state.activeListFilter)) {
      state.activeListFilter = '__ALL__';
    }
    $('pointsCount').textContent = String(state.points.length);
    const dockCnt = $('dockPointsCount');
    if (dockCnt) dockCnt.textContent = String(state.points.length);
    updateSelectedCountUI();
    renderListsUI();
    renderPointsList();
    populateMeasureSelects();
    updateLogSyncBadge();
    if (state.map) state.map.setSavedPoints(getVisiblePoints());
  }

  function renderPointsList() {
    const q = NLP.normTr($('dbSearchInput').value);
    const visible = getVisiblePoints();
    const filtered = visible.filter((p) =>
      !q ||
      NLP.normTr(p.name).includes(q) ||
      NLP.normTr(p.note).includes(q) ||
      (p.lists || []).some((l) => NLP.normTr(l).includes(q))
    );
    const list = $('pointsList');
    list.innerHTML = '';

    if (!filtered.length) {
      list.innerHTML = '<div class="empty-state">Bu listede nokta yok. Nokta Ekle kutusundan ekleyebilirsiniz.</div>';
      return;
    }

    for (const p of filtered) {
      const fmt = Geo.formatAll(p.lat, p.lon);
      const isChecked = state.selectedPointIds.has(p.id);
      const listBadges = (p.lists || [DB.DEFAULT_LIST])
        .map((ln) => `<span class="pin-list-badge">${escapeHtml(ln)}</span>`)
        .join('');

      const div = document.createElement('div');
      div.className = 'record-item';
      div.innerHTML = `
        <input type="checkbox" class="point-check" ${isChecked ? 'checked' : ''} title="CEP50 hesabı için seç">
        <div class="record-info">
          <div class="record-title">
            <span class="pin-swatch" style="background:${escapeHtml(p.color || '#eab308')}"></span>
            ${escapeHtml(p.name)}
            ${listBadges}
            ${p.note ? `<small class="muted-note">· ${escapeHtml(p.note)}</small>` : ''}
          </div>
          <div class="record-sub">${fmt.dd} · ${fmt.utm ? fmt.utm.formatted : ''}</div>
        </div>
        <div class="record-actions">
          <button type="button" class="btn btn-ghost btn-xs act-edit" title="Nokta bilgilerini düzenle">Düzenle</button>
          <button type="button" class="btn btn-ghost btn-xs act-focus" title="Haritada yakından odakla">Odakla</button>
          <button type="button" class="btn btn-ghost btn-xs act-dist" title="Aktif nokta ile mesafe ölç">Mesafe</button>
          <button type="button" class="btn btn-danger btn-xs act-del" title="Sil">Sil</button>
        </div>
      `;

      div.querySelector('.point-check').addEventListener('change', (e) => {
        if (e.target.checked) state.selectedPointIds.add(p.id);
        else state.selectedPointIds.delete(p.id);
        updateSelectedCountUI();
      });

      div.querySelector('.record-info').addEventListener('click', () => {
        setCoordinate(p.lat, p.lon, { detectedFormat: 'NOKTA', label: p.name, recordHistory: false, focusMap: true });
      });

      div.querySelector('.act-edit').addEventListener('click', () => {
        openEditPinModal(p);
        renderEditListsPicker();
      });

      div.querySelector('.act-focus').addEventListener('click', () => {
        setCoordinate(p.lat, p.lon, { detectedFormat: 'NOKTA', label: p.name, recordHistory: false, focusMap: false });
        if (state.map) state.map.focusOn(p.lat, p.lon, Math.max(state.map.zoom, 120));
        if (isMobileLayout()) closeMobileDrawers();
      });

      div.querySelector('.act-dist').addEventListener('click', () => {
        if (!state.activeCoord) {
          showToast('Önce aktif bir koordinat seçin');
          return;
        }
        renderTwoPointMetrics(
          { lat: state.activeCoord.lat, lon: state.activeCoord.lon, label: state.activeCoord.label || 'Aktif Nokta' },
          { lat: p.lat, lon: p.lon, label: p.name }
        );
        if (isMobileLayout()) closeMobileDrawers();
      });

      div.querySelector('.act-del').addEventListener('click', async () => {
        await DB.deletePoint(p.id);
        state.selectedPointIds.delete(p.id);
        await refreshAllData();
        showToast(`${p.name} silindi`);
      });

      list.appendChild(div);
    }
  }

  async function refreshHistory() {
    state.history = await DB.getHistory(30);
    $('historyCount').textContent = String(state.history.length);
    const list = $('historyList');
    list.innerHTML = '';

    if (!state.history.length) {
      list.innerHTML = '<div class="empty-state">Henüz dönüşüm geçmişi yok.</div>';
      return;
    }

    for (const h of state.history) {
      const div = document.createElement('div');
      div.className = 'record-item';
      const timeStr = new Date(h.createdAt).toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' });
      div.innerHTML = `
        <div class="record-info">
          <div class="record-title">${escapeHtml(h.raw)}</div>
          <div class="record-sub">[${escapeHtml(h.format)}] ${h.lat.toFixed(6)}, ${h.lon.toFixed(6)} · ${timeStr}</div>
        </div>
      `;
      div.querySelector('.record-info').addEventListener('click', () => {
        $('cmdInput').value = h.raw;
        setCoordinate(h.lat, h.lon, { detectedFormat: h.format, recordHistory: false });
      });
      list.appendChild(div);
    }
  }

  function activateTab(tabName) {
    document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.dataset.tab === tabName));
    document.querySelectorAll('.tab-body').forEach((b) => b.classList.toggle('active', b.id === `tab-${tabName}`));
  }

  function downloadFile(filename, content, mime) {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }

  function handleMapMeasureChange(stats) {
    const bar = $('mapMeasureBar');
    const summary = $('mapMeasureSummary');
    const btn = $('btnMapMeasure');

    btn.classList.toggle('btn-measure-active', stats.mode);
    bar.classList.toggle('hidden', !stats.mode && stats.points.length === 0);

    const n = stats.points.length;
    if (n === 0) {
      summary.textContent = 'Haritada ölçmek istediğiniz noktalara (veya kayıtlı noktalara) tıklayın.';
      return;
    }
    if (n === 1) {
      const p0 = stats.points[0];
      summary.innerHTML = `Nokta 1${p0.label ? ' (' + escapeHtml(p0.label) + ')' : ''}: <code>${p0.lat.toFixed(5)}, ${p0.lon.toFixed(5)}</code> — İkinci noktaya tıklayın.`;
      return;
    }

    const fmtDist = (m) => m >= 1000 ? `${(m / 1000).toFixed(3)} km (${Math.round(m)} m)` : `${m.toFixed(1)} m`;
    const lastSeg = stats.segments[stats.segments.length - 1];
    const eastFmt = formatSignedMeters(stats.direct.eastM, 'Doğu', 'Batı');
    const northFmt = formatSignedMeters(stats.direct.northM, 'Kuzey', 'Güney');

    let html = `<strong>Toplam (${n} nokta):</strong> <code>${fmtDist(stats.totalDistanceM)}</code>`;
    if (n > 2) {
      html += ` · Kuş uçuşu: <code>${fmtDist(stats.direct.distanceM)}</code>`;
    }
    html += `<br>Son Segment: <code>${fmtDist(lastSeg.distanceM)}</code> · Bearing: <code>${lastSeg.bearingDeg.toFixed(1)}°</code> (<code>${Math.round(lastSeg.bearingMil)} mil</code>)`;
    html += ` · Net ΔE: <code>${eastFmt.primary}</code> · Net ΔN: <code>${northFmt.primary}</code>`;

    if (n >= 3 && stats.areaM2 > 0) {
      const areaStr = stats.areaM2 >= 1000000
        ? `${(stats.areaM2 / 1000000).toFixed(3)} km²`
        : stats.areaM2 >= 10000
          ? `${(stats.areaM2 / 10000).toFixed(2)} ha`
          : `${Math.round(stats.areaM2)} m²`;
      html += ` · Alan: <code>${areaStr}</code>`;
    }
    summary.innerHTML = html;

    $('mDist').textContent = formatMeters(stats.totalDistanceM);
    $('mDistSub').textContent = n > 2
      ? `Rota (${n} nokta) · Kuş uçuşu: ${formatMeters(stats.direct.distanceM)}`
      : `${Math.round(stats.totalDistanceM)} m`;
    $('mEast').textContent = eastFmt.primary;
    $('mEastSub').textContent = eastFmt.secondary;
    $('mNorth').textContent = northFmt.primary;
    $('mNorthSub').textContent = northFmt.secondary;
    $('mBearing').textContent = `${lastSeg.bearingDeg.toFixed(2)}°`;
    $('mBearingSub').textContent = `${Math.round(lastSeg.bearingMil)} mil · Geri: ${lastSeg.backBearingDeg.toFixed(1)}°`;
    const pairBadge = $('measurePairBadge');
    pairBadge.textContent = `Harita Ölçümü (${n} nokta)`;
    pairBadge.classList.remove('hidden');
  }

  /* ==================== LOG KAYDI MODULE ==================== */
  function todayStr() {
    const d = new Date();
    return `${String(d.getDate()).padStart(2, '0')}.${String(d.getMonth() + 1).padStart(2, '0')}.${d.getFullYear()}`;
  }

  function nowTimeStr() {
    const d = new Date();
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  }

  function createEmptyLogRow(kayitNo, templateRow = null) {
    if (templateRow) {
      const t = normalizeLogRow(templateRow);
      return {
        rid: `r_${Date.now()}_${Math.floor(Math.random() * 10000)}`,
        tarih: t.tarih || todayStr(),
        saat: '', // Saat intentionally blank on new/copied row
        kayitNo: String(kayitNo || 1),
        senaryo: t.senaryo || '',
        hiz: t.hiz || '',
        bh: t.bh || '',
        sistem: t.sistem || '',
        konfigurasyon: t.konfigurasyon || '',
        noktaUtm: t.noktaUtm || '',
        noktaDd: t.noktaDd || '',
        onceNotlar: t.onceNotlar || '',
        sonraNotlar: t.sonraNotlar || '',
        custom: t.custom ? { ...t.custom } : {},
        noktaPointId: null,
        attachments: []
      };
    }
    return {
      rid: `r_${Date.now()}_${Math.floor(Math.random() * 10000)}`,
      tarih: todayStr(),
      saat: '', // Saat intentionally blank by default
      kayitNo: String(kayitNo || 1),
      senaryo: '',
      hiz: '',
      bh: '',
      sistem: '',
      konfigurasyon: '',
      noktaUtm: '',
      noktaDd: '',
      onceNotlar: '',
      sonraNotlar: '',
      custom: {},
      noktaPointId: null,
      attachments: []
    };
  }

  function normalizeLogRow(row) {
    if (typeof row.saat === 'undefined') row.saat = '';
    if (typeof row.bh === 'undefined') row.bh = '';
    if (typeof row.sistem === 'undefined') row.sistem = '';
    if (typeof row.onceNotlar === 'undefined') row.onceNotlar = row.once || '';
    if (typeof row.sonraNotlar === 'undefined') row.sonraNotlar = row.sonra || '';
    if (typeof row.noktaUtm === 'undefined') row.noktaUtm = '';
    if (typeof row.noktaDd === 'undefined') row.noktaDd = '';
    if (!row.custom || typeof row.custom !== 'object') row.custom = {};
    if (typeof row.noktaPointId === 'undefined') row.noktaPointId = row.oncePointId || null;
    if (!Array.isArray(row.attachments)) row.attachments = [];

    if (row.nokta && !row.noktaUtm && !row.noktaDd) {
      const res = resolveLogCoordValue(row.nokta);
      if (res) {
        const fmt = Geo.formatAll(res.lat, res.lon);
        row.noktaUtm = fmt.utm ? fmt.utm.formatted : '';
        row.noktaDd = fmt.dd;
      } else {
        row.noktaUtm = row.nokta;
      }
    }
    return row;
  }

  function getActiveLog() {
    return state.logs.find((l) => l.id === state.activeLogId) || state.logs[0] || null;
  }

  function resolveLogCoordValue(val) {
    const s = String(val || '').trim();
    if (!s) return null;
    const parsed = Geo.parseCoordinate(s, getParseOpts());
    if (parsed) return { lat: parsed.lat, lon: parsed.lon, format: parsed.detectedFormat };
    const match = state.points.find((p) => p.nameLower === s.toLowerCase());
    if (match) return { lat: match.lat, lon: match.lon, format: 'NOKTA', existingPoint: match };
    return null;
  }

  function resolveLogRowPoint(row) {
    return resolveLogCoordValue(row.noktaDd) || resolveLogCoordValue(row.noktaUtm);
  }

  async function syncLogRowCoord(log, row, sourceField) {
    // sourceField: 'noktaUtm' | 'noktaDd' | 'both'
    const rawVal = sourceField === 'noktaUtm'
      ? row.noktaUtm
      : (sourceField === 'noktaDd' ? row.noktaDd : (row.noktaDd || row.noktaUtm));
    const resolved = resolveLogCoordValue(rawVal);
    if (!resolved) return false;

    const fmt = Geo.formatAll(resolved.lat, resolved.lon);
    row.noktaUtm = fmt.utm ? fmt.utm.formatted : '';
    row.noktaDd = fmt.dd;

    const listName = log.name;
    if (resolved.existingPoint) {
      const ep = resolved.existingPoint;
      const lists = ep.lists || [DB.DEFAULT_LIST];
      if (!lists.includes(listName)) {
        await DB.savePoint({ ...ep, lists: [...lists, listName] });
      }
      row.noktaPointId = ep.id;
      return true;
    }

    const recNo = String(row.kayitNo || '').trim() || '1';
    const ptName = `${log.name}-K${recNo}`;
    const noteParts = [
      row.senaryo,
      row.hiz ? `Hız:${row.hiz}` : '',
      row.bh ? `B.H.:${row.bh}` : '',
      row.sistem,
      row.konfigurasyon,
      row.onceNotlar ? `Önce:${row.onceNotlar}` : '',
      row.sonraNotlar ? `Sonra:${row.sonraNotlar}` : ''
    ].filter(Boolean);

    const existing = row.noktaPointId ? state.points.find((p) => p.id === row.noktaPointId) : null;
    const saved = await DB.savePoint({
      id: existing ? existing.id : undefined,
      name: existing ? existing.name : ptName,
      lat: resolved.lat,
      lon: resolved.lon,
      note: noteParts.join(' · '),
      color: existing ? existing.color : '#38bdf8',
      lists: existing ? [...new Set([...(existing.lists || []), listName])] : [listName]
    });
    row.noktaPointId = saved.id;
    return true;
  }

  // Cache object URLs for image thumbnails
  const thumbUrlCache = new Map();

  async function openAttachmentPreview(attMeta) {
    const rec = await DB.getAttachment(attMeta.id);
    if (!rec || !rec.blob) {
      showToast('Dosya bulunamadı');
      return;
    }
    const url = URL.createObjectURL(rec.blob);
    if (attMeta.isImage) {
      $('imgPreviewTitle').textContent = rec.name;
      $('imgPreviewEl').src = url;
      const dl = $('imgPreviewDownload');
      dl.href = url;
      dl.download = rec.name;
      $('imgPreviewModal').classList.remove('hidden');
    } else {
      const a = document.createElement('a');
      a.href = url;
      a.download = rec.name;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 5000);
    }
  }

  async function handleLogRowFiles(log, row, files, trEl) {
    if (!files || !files.length) return;
    const ocrBadge = trEl.querySelector('.log-att-ocr-badge');

    for (const file of files) {
      const isImage = file.type && file.type.startsWith('image/');
      const savedMeta = await DB.saveAttachment({
        name: file.name,
        mime: file.type || 'application/octet-stream',
        size: file.size,
        blob: file
      });
      row.attachments.push({
        id: savedMeta.id,
        name: savedMeta.name,
        mime: savedMeta.mime,
        size: savedMeta.size,
        isImage: !!isImage
      });
      await persistActiveLog(log);

      // If image attached, run 100% offline OCR to extract coordinate into Nokta UTM & DD!
      if (isImage) {
        if (ocrBadge) {
          ocrBadge.textContent = 'OCR...';
          ocrBadge.classList.remove('hidden');
        }
        try {
          const ocrRes = await OCR.recognize(file, { parseOpts: getParseOpts() }, (pct, st) => {
            if (ocrBadge) ocrBadge.textContent = st ? `${st.slice(0, 12)} %${pct}` : `OCR %${pct}`;
          });
          const candidates = Geo.extractAllCoordinates(ocrRes.text, getParseOpts());
          if (candidates.length > 0) {
            const c = candidates[0];
            const fmt = Geo.formatAll(c.lat, c.lon);
            row.noktaUtm = fmt.utm ? fmt.utm.formatted : '';
            row.noktaDd = fmt.dd;
            await syncLogRowCoord(log, row, 'noktaDd');
            await persistActiveLog(log);
            await refreshAllData();
            showToast(`Görselden koordinat süzüldü: ${row.noktaUtm || row.noktaDd}`);
          } else {
            showToast(`Görsel eklendi (koordinat tespit edilmedi)`);
          }
        } catch (_) {
          showToast('Görsel eklendi (OCR atlandı)');
        } finally {
          if (ocrBadge) ocrBadge.classList.add('hidden');
        }
      } else {
        showToast(`Dosya eklendi: ${file.name}`);
      }
    }
    renderLogUI();
  }

  async function persistActiveLog(log) {
    const saved = await DB.saveLog(log);
    const idx = state.logs.findIndex((l) => l.id === saved.id);
    if (idx >= 0) state.logs[idx] = saved;
    else state.logs.unshift(saved);
    state.activeLogId = saved.id;
    return saved;
  }

  function updateLogSyncBadge() {
    const badge = $('logSyncBadge');
    const log = getActiveLog();
    if (!badge || !log) return;
    const ptsInList = state.points.filter((p) => (p.lists || []).includes(log.name));
    badge.textContent = `Senkron Liste: "${log.name}" · Toplam ${ptsInList.length} nokta (tablo + elle eklenen)`;
  }

  function openAddColumnModal(afterColKey = null) {
    const log = getActiveLog();
    if (!log) return;
    const cols = DB.normalizeLogColumns(log.columns);
    const sel = $('newColAfterSelect');
    sel.innerHTML = '';

    const firstOpt = document.createElement('option');
    firstOpt.value = '__START__';
    firstOpt.textContent = 'En başa (# sonrası)';
    sel.appendChild(firstOpt);

    cols.forEach((c) => {
      const opt = document.createElement('option');
      opt.value = c.key;
      opt.textContent = `"${c.label}" sütunundan sonra`;
      sel.appendChild(opt);
    });

    if (afterColKey && cols.some((c) => c.key === afterColKey)) {
      sel.value = afterColKey;
    } else {
      sel.value = cols[cols.length - 1].key;
    }
    $('newColNameInput').value = '';
    $('addColModal').classList.remove('hidden');
    $('newColNameInput').focus();
  }

  function renderLogHeaderMeta(log) {
    const noteEl = $('logHeaderNoteInput');
    const attList = $('logHeaderAttList');
    if (!noteEl || !attList) return;

    noteEl.value = log.headerNote || '';
    attList.innerHTML = '';

    (log.headerAttachments || []).forEach((att, idx) => {
      const chip = document.createElement('span');
      chip.className = 'log-att-chip';
      const nameEl = document.createElement('span');
      nameEl.className = 'log-att-name';
      nameEl.textContent = `${att.isImage ? '🖼' : '📄'} ${att.name}`;
      nameEl.title = `${att.name} (açmak için tıkla)`;
      nameEl.addEventListener('click', () => openAttachmentPreview(att));
      chip.appendChild(nameEl);

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'log-att-del';
      delBtn.textContent = '×';
      delBtn.title = 'Üst bilgi ekini sil';
      delBtn.addEventListener('click', async () => {
        log.headerAttachments.splice(idx, 1);
        await DB.deleteAttachment(att.id).catch(() => {});
        await persistActiveLog(log);
        renderLogHeaderMeta(log);
      });
      chip.appendChild(delBtn);
      attList.appendChild(chip);
    });
  }

  function getColWidthStyle(key) {
    const widths = {
      tarih: 'width:90px',
      saat: 'width:62px',
      kayitNo: 'width:68px',
      senaryo: 'min-width:96px',
      hiz: 'width:68px',
      bh: 'width:70px',
      sistem: 'min-width:90px',
      konfigurasyon: 'min-width:104px',
      noktaUtm: 'min-width:168px',
      noktaDd: 'min-width:152px',
      onceNotlar: 'min-width:120px',
      sonraNotlar: 'min-width:120px',
      attachments: 'min-width:142px'
    };
    return widths[key] || 'min-width:105px';
  }

  function renderLogUI() {
    const sel = $('logSelect');
    const nameInp = $('logNameInput');
    const thead = $('logTableHead');
    const tbody = $('logTableBody');
    if (!sel || !tbody || !thead) return;

    const log = getActiveLog();
    sel.innerHTML = '';
    state.logs.forEach((l) => {
      const opt = document.createElement('option');
      opt.value = String(l.id);
      opt.textContent = `${l.name} (${(l.rows || []).length} satır)`;
      sel.appendChild(opt);
    });
    if (log) {
      sel.value = String(log.id);
      nameInp.value = log.name;
    }

    thead.innerHTML = '';
    tbody.innerHTML = '';
    if (!log) return;

    log.columns = DB.normalizeLogColumns(log.columns);
    renderLogHeaderMeta(log);

    // 1) Dynamic Header Row with `#` first + per-column `+` insert-right & custom `×` delete
    const headTr = document.createElement('tr');
    const seqTh = document.createElement('th');
    seqTh.style.cssText = 'width:36px;text-align:center;';
    seqTh.innerHTML = `<div class="log-th-inner" style="justify-content:center;"><span>#</span><button type="button" class="log-col-insert" data-after="__START__" title="# sonrasına yeni sütun ekle">+</button></div>`;
    headTr.appendChild(seqTh);

    log.columns.forEach((col, colIdx) => {
      const th = document.createElement('th');
      th.style.cssText = getColWidthStyle(col.key);
      const isCustom = col.type === 'custom';
      th.innerHTML = `
        <div class="log-th-inner">
          <span>${escapeHtml(col.label)}</span>
          <span class="log-th-btns">
            <button type="button" class="log-col-insert" data-after="${escapeHtml(col.key)}" title="'${escapeHtml(col.label)}' sağına yeni sütun ekle">+</button>
            ${isCustom ? `<button type="button" class="log-col-del" data-col-idx="${colIdx}" title="'${escapeHtml(col.label)}' sütununu sil">×</button>` : ''}
          </span>
        </div>
      `;
      headTr.appendChild(th);
    });

    const actTh = document.createElement('th');
    actTh.style.width = '54px';
    headTr.appendChild(actTh);
    thead.appendChild(headTr);

    // Bind header `+` and custom `×` buttons
    thead.querySelectorAll('.log-col-insert').forEach((btn) => {
      btn.addEventListener('click', () => openAddColumnModal(btn.dataset.after));
    });
    thead.querySelectorAll('.log-col-del').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const idx = Number(btn.dataset.colIdx);
        const removed = log.columns[idx];
        if (!removed || removed.type !== 'custom') return;
        log.columns.splice(idx, 1);
        await persistActiveLog(log);
        renderLogUI();
        showToast(`"${removed.label}" sütunu silindi`);
      });
    });

    // 2) Dynamic Rows
    const rows = log.rows && log.rows.length ? log.rows : [createEmptyLogRow(1)];
    if (!log.rows || !log.rows.length) log.rows = rows;

    rows.forEach((rawRow, rowIdx) => {
      const row = normalizeLogRow(rawRow);
      const tr = document.createElement('tr');
      const hasValidCoord = !!resolveLogRowPoint(row);

      // Sequence `#` cell
      const seqTd = document.createElement('td');
      seqTd.className = 'log-seq-cell';
      seqTd.textContent = String(rowIdx + 1);
      tr.appendChild(seqTd);

      // Build cells following log.columns order
      log.columns.forEach((col) => {
        const td = document.createElement('td');
        if (col.key === 'noktaUtm') {
          td.innerHTML = `
            <div class="log-coord-cell">
              <input type="text" class="log-cell-input${hasValidCoord && row.noktaUtm ? ' is-coord' : ''}" data-field="noktaUtm" value="${escapeHtml(row.noktaUtm)}" placeholder="UTM / 546715, 4160461">
              <button type="button" class="log-fill-btn" title="Aktif koordinatı UTM & DD doldur">⌖</button>
            </div>
          `;
        } else if (col.key === 'noktaDd') {
          td.innerHTML = `<input type="text" class="log-cell-input${hasValidCoord && row.noktaDd ? ' is-coord' : ''}" data-field="noktaDd" value="${escapeHtml(row.noktaDd)}" placeholder="39.9255, 32.8662">`;
        } else if (col.key === 'attachments') {
          td.innerHTML = `
            <div class="log-att-cell">
              <label class="log-att-add" title="Görsel (otomatik OCR) veya dosya ekle">
                📎 Ekle
                <input type="file" class="log-att-input" multiple hidden>
              </label>
              <span class="log-att-ocr-badge hidden"></span>
            </div>
          `;
        } else if (col.type === 'custom') {
          const val = (row.custom && row.custom[col.key]) || '';
          td.innerHTML = `<input type="text" class="log-cell-input" data-custom-key="${escapeHtml(col.key)}" value="${escapeHtml(val)}" placeholder="${escapeHtml(col.label)}">`;
        } else {
          const ph = col.key === 'saat' ? 'SS:DD' : (col.key === 'tarih' || col.key === 'kayitNo' ? '' : col.label);
          td.innerHTML = `<input type="text" class="log-cell-input" data-field="${escapeHtml(col.key)}" value="${escapeHtml(row[col.key] || '')}"${ph ? ` placeholder="${escapeHtml(ph)}"` : ''}>`;
        }
        tr.appendChild(td);
      });

      // Row actions cell
      const actTd = document.createElement('td');
      actTd.innerHTML = `
        <div class="log-row-actions">
          ${rowIdx > 0 ? '<button type="button" class="log-row-copy-up" title="Üstteki satırdan doldur (Kayıt No korunur, Saat boş kalır)">↑</button>' : ''}
          <button type="button" class="log-row-del" title="Satırı sil">×</button>
        </div>
      `;
      tr.appendChild(actTd);

      // Render existing row attachments
      const attCell = tr.querySelector('.log-att-cell');
      if (attCell) {
        (row.attachments || []).forEach((att, attIdx) => {
          const chip = document.createElement('span');
          chip.className = 'log-att-chip';

          if (att.isImage) {
            const img = document.createElement('img');
            img.className = 'log-att-thumb';
            img.alt = att.name;
            img.title = `${att.name} (önizle)`;
            img.addEventListener('click', () => openAttachmentPreview(att));
            chip.appendChild(img);

            if (thumbUrlCache.has(att.id)) {
              img.src = thumbUrlCache.get(att.id);
            } else {
              DB.getAttachment(att.id).then((rec) => {
                if (rec && rec.blob) {
                  const u = URL.createObjectURL(rec.blob);
                  thumbUrlCache.set(att.id, u);
                  img.src = u;
                }
              }).catch(() => {});
            }
          }

          const nameEl = document.createElement('span');
          nameEl.className = 'log-att-name';
          nameEl.textContent = att.name;
          nameEl.title = att.name;
          nameEl.addEventListener('click', () => openAttachmentPreview(att));
          chip.appendChild(nameEl);

          const delBtn = document.createElement('button');
          delBtn.type = 'button';
          delBtn.className = 'log-att-del';
          delBtn.textContent = '×';
          delBtn.title = 'Eki kaldır';
          delBtn.addEventListener('click', async () => {
            row.attachments.splice(attIdx, 1);
            await DB.deleteAttachment(att.id).catch(() => {});
            await persistActiveLog(log);
            renderLogUI();
          });
          chip.appendChild(delBtn);

          attCell.appendChild(chip);
        });

        const attInp = tr.querySelector('.log-att-input');
        if (attInp) {
          attInp.addEventListener('change', async (e) => {
            const files = [...(e.target.files || [])];
            e.target.value = '';
            await handleLogRowFiles(log, row, files, tr);
          });
        }
      }

      // Builtin + custom cell handlers
      let liveCoordTimer = null;
      tr.querySelectorAll('.log-cell-input').forEach((inp) => {
        const customKey = inp.dataset.customKey;
        if (customKey) {
          inp.addEventListener('change', async () => {
            row.custom[customKey] = inp.value.trim();
            await persistActiveLog(log);
          });
          return;
        }

        const field = inp.dataset.field;
        if (field === 'noktaUtm' || field === 'noktaDd') {
          inp.addEventListener('input', () => {
            row[field] = inp.value;
            clearTimeout(liveCoordTimer);
            liveCoordTimer = setTimeout(() => {
              const res = resolveLogCoordValue(inp.value);
              const utmInp = tr.querySelector('[data-field="noktaUtm"]');
              const ddInp = tr.querySelector('[data-field="noktaDd"]');
              if (res) {
                const fmt = Geo.formatAll(res.lat, res.lon);
                if (field === 'noktaDd') {
                  row.noktaUtm = fmt.utm ? fmt.utm.formatted : '';
                  if (utmInp) { utmInp.value = row.noktaUtm; utmInp.classList.add('is-coord'); }
                  inp.classList.add('is-coord');
                } else {
                  row.noktaDd = fmt.dd;
                  if (ddInp) { ddInp.value = row.noktaDd; ddInp.classList.add('is-coord'); }
                  inp.classList.add('is-coord');
                }
              } else {
                inp.classList.remove('is-coord');
              }
            }, 280);
          });
        }

        inp.addEventListener('change', async () => {
          clearTimeout(liveCoordTimer);
          row[field] = inp.value.trim();
          let synced = false;
          if (field === 'noktaUtm' || field === 'noktaDd') {
            synced = await syncLogRowCoord(log, row, field);
            const utmInp = tr.querySelector('[data-field="noktaUtm"]');
            const ddInp = tr.querySelector('[data-field="noktaDd"]');
            if (synced) {
              if (utmInp) { utmInp.value = row.noktaUtm; utmInp.classList.add('is-coord'); }
              if (ddInp) { ddInp.value = row.noktaDd; ddInp.classList.add('is-coord'); }
            }
          } else if (row.noktaPointId && ['senaryo', 'hiz', 'bh', 'sistem', 'konfigurasyon', 'onceNotlar', 'sonraNotlar'].includes(field)) {
            await syncLogRowCoord(log, row, 'both');
          }
          await persistActiveLog(log);
          if (synced) {
            await refreshAllData();
            showToast(`"${log.name}" listesine nokta eklendi`);
          } else {
            updateLogSyncBadge();
          }
        });
      });

      const fillBtn = tr.querySelector('.log-fill-btn');
      if (fillBtn) {
        fillBtn.addEventListener('click', async () => {
          if (!state.activeCoord) {
            showToast('Aktif koordinat yok');
            return;
          }
          const fmt = Geo.formatAll(state.activeCoord.lat, state.activeCoord.lon);
          row.noktaUtm = fmt.utm ? fmt.utm.formatted : '';
          row.noktaDd = fmt.dd;
          await syncLogRowCoord(log, row, 'noktaDd');
          await persistActiveLog(log);
          await refreshAllData();
          renderLogUI();
          showToast(`Nokta dolduruldu ve "${log.name}" listesine eklendi`);
        });
      }

      const copyUpBtn = tr.querySelector('.log-row-copy-up');
      if (copyUpBtn) {
        copyUpBtn.addEventListener('click', async () => {
          const prev = normalizeLogRow(rows[rowIdx - 1]);
          row.tarih = prev.tarih;
          row.saat = '';
          row.senaryo = prev.senaryo;
          row.hiz = prev.hiz;
          row.bh = prev.bh;
          row.sistem = prev.sistem;
          row.konfigurasyon = prev.konfigurasyon;
          row.noktaUtm = prev.noktaUtm;
          row.noktaDd = prev.noktaDd;
          row.onceNotlar = prev.onceNotlar;
          row.sonraNotlar = prev.sonraNotlar;
          row.custom = prev.custom ? { ...prev.custom } : {};
          await persistActiveLog(log);
          renderLogUI();
          showToast('Üstteki satırdan dolduruldu (Saat boş bırakıldı)');
        });
      }

      tr.querySelector('.log-row-del').addEventListener('click', async () => {
        for (const att of (row.attachments || [])) {
          await DB.deleteAttachment(att.id).catch(() => {});
        }
        if (log.rows.length <= 1) {
          log.rows[0] = createEmptyLogRow(1);
        } else {
          log.rows.splice(rowIdx, 1);
        }
        await persistActiveLog(log);
        renderLogUI();
      });

      tbody.appendChild(tr);
    });

    updateLogSyncBadge();
  }

  async function initLogs() {
    state.logs = await DB.getLogs();
    if (!state.logs.length) {
      const first = await DB.saveLog({
        name: `Log-${new Date().toISOString().slice(0, 10)}`,
        rows: [createEmptyLogRow(1)]
      });
      state.logs = [first];
    }
    state.activeLogId = state.logs[0].id;
    renderLogUI();
  }

  async function exportActiveLogToExcel() {
    const log = getActiveLog();
    if (!log) return;

    const cols = DB.normalizeLogColumns(log.columns);
    // Sheet 1: '#' + exact dynamic columns order + Nokta MGRS
    const headerRow = ['#', ...cols.map((c) => c.label), 'Nokta MGRS'];
    const sheet1Rows = [headerRow];

    (log.rows || []).forEach((rawRow, idx) => {
      const r = normalizeLogRow(rawRow);
      const c = resolveLogRowPoint(r);
      const fmt = c ? Geo.formatAll(c.lat, c.lon) : null;

      const outRow = [idx + 1];
      cols.forEach((col) => {
        if (col.key === 'noktaUtm') {
          outRow.push(r.noktaUtm || (fmt && fmt.utm ? fmt.utm.formattedExact : ''));
        } else if (col.key === 'noktaDd') {
          outRow.push(r.noktaDd || (fmt ? fmt.dd : ''));
        } else if (col.key === 'attachments') {
          outRow.push((r.attachments || []).map((a) => a.name).join(', '));
        } else if (col.type === 'custom') {
          outRow.push((r.custom && r.custom[col.key]) || '');
        } else {
          outRow.push(r[col.key] || '');
        }
      });
      outRow.push(fmt && fmt.mgrs ? fmt.mgrs.formatted : '');
      sheet1Rows.push(outRow);
    });

    // Sheet 2: All points in this log's list
    const tablePointIds = new Set();
    (log.rows || []).forEach((rawRow) => {
      const r = normalizeLogRow(rawRow);
      if (r.noktaPointId) tablePointIds.add(r.noktaPointId);
    });
    const listPoints = state.points.filter((p) => (p.lists || []).includes(log.name));
    const sheet2Rows = [['Nokta Adı', 'Kaynak', 'UTM', 'DD', 'MGRS', 'Not']];
    for (const p of listPoints) {
      const fmt = Geo.formatAll(p.lat, p.lon);
      sheet2Rows.push([
        p.name,
        tablePointIds.has(p.id) ? 'Log Tablosu' : 'Elle Eklenen',
        fmt.utm ? fmt.utm.formattedExact : '',
        fmt.dd,
        fmt.mgrs ? fmt.mgrs.formatted : '',
        p.note || ''
      ]);
    }

    const sheets = [
      { name: 'Log Kayitlari', rows: sheet1Rows },
      { name: 'Liste Noktalari', rows: sheet2Rows }
    ];

    // Sheet 3: Header note & header attachments (if present)
    if (log.headerNote || (log.headerAttachments && log.headerAttachments.length)) {
      sheets.push({
        name: 'Ust Bilgi',
        rows: [
          ['Alan', 'Değer'],
          ['Log Adı', log.name],
          ['Üst Bilgi Notu', log.headerNote || ''],
          ['Üst Bilgi Ekleri', (log.headerAttachments || []).map((a) => a.name).join(', ')]
        ]
      });
    }

    const blob = XLSX.createWorkbookBlob(sheets);
    const slug = log.name.toLowerCase().replace(/[^a-z0-9çğıöşü-]+/gi, '-') || 'log';
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `mevzi-${slug}-${new Date().toISOString().slice(0, 10)}.xlsx`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    showToast(`Excel indirildi: ${log.name}.xlsx`);
  }

  /* ==================== SHARE + CONFLICT RESOLUTION + UNIFIED IMPORT ==================== */
  async function serializeAttachments(attList) {
    const out = [];
    for (const a of (attList || [])) {
      const rec = await DB.getAttachment(a.id).catch(() => null);
      if (rec && rec.blob) {
        const buf = await rec.blob.arrayBuffer();
        out.push({
          name: rec.name,
          mime: rec.mime,
          size: rec.size,
          isImage: !!a.isImage,
          b64: Importer.bytesToBase64(new Uint8Array(buf))
        });
      }
    }
    return out;
  }

  async function restoreAttachments(serializedList) {
    const out = [];
    for (const s of (serializedList || [])) {
      if (!s || !s.b64) continue;
      const bytes = Importer.base64ToBytes(s.b64);
      const blob = new Blob([bytes], { type: s.mime || 'application/octet-stream' });
      const saved = await DB.saveAttachment({ name: s.name, mime: s.mime, size: bytes.length, blob });
      out.push({ ...saved, isImage: !!s.isImage });
    }
    return out;
  }

  async function openShareModal(kind, targetObj) {
    let fullPkg, linkPkg, title, summary, attCount = 0;

    if (kind === 'list') {
      const listName = targetObj;
      const pts = state.points
        .filter((p) => (p.lists || []).includes(listName))
        .map((p) => ({ name: p.name, lat: p.lat, lon: p.lon, note: p.note || '', color: p.color || '#eab308' }));
      fullPkg = { app: 'mevzi', version: 3, kind: 'share-list', name: listName, points: pts };
      linkPkg = fullPkg;
      title = `Liste Paylaş: ${listName}`;
      summary = `${pts.length} nokta tek-seferlik paket veya sunucusuz link olarak paylaşılabilir.`;
    } else {
      const log = targetObj;
      const headerAttsFull = await serializeAttachments(log.headerAttachments);
      attCount += headerAttsFull.length;

      const rowsFull = [];
      const rowsLink = [];
      for (const rawRow of (log.rows || [])) {
        const r = normalizeLogRow(rawRow);
        const rAtts = await serializeAttachments(r.attachments);
        attCount += rAtts.length;
        const baseRow = {
          tarih: r.tarih, saat: r.saat, kayitNo: r.kayitNo, senaryo: r.senaryo,
          hiz: r.hiz, bh: r.bh, sistem: r.sistem, konfigurasyon: r.konfigurasyon,
          noktaUtm: r.noktaUtm, noktaDd: r.noktaDd, onceNotlar: r.onceNotlar,
          sonraNotlar: r.sonraNotlar, custom: r.custom || {}
        };
        rowsFull.push({ ...baseRow, embeddedAttachments: rAtts });
        rowsLink.push(baseRow);
      }

      const listPts = state.points
        .filter((p) => (p.lists || []).includes(log.name))
        .map((p) => ({ name: p.name, lat: p.lat, lon: p.lon, note: p.note || '', color: p.color || '#eab308' }));

      fullPkg = {
        app: 'mevzi', version: 3, kind: 'share-log', name: log.name,
        log: {
          name: log.name,
          columns: DB.normalizeLogColumns(log.columns),
          headerNote: log.headerNote || '',
          embeddedHeaderAttachments: headerAttsFull,
          rows: rowsFull
        },
        points: listPts
      };

      linkPkg = {
        app: 'mevzi', version: 3, kind: 'share-log', name: log.name,
        log: {
          name: log.name,
          columns: DB.normalizeLogColumns(log.columns),
          headerNote: log.headerNote || '',
          embeddedHeaderAttachments: [],
          rows: rowsLink
        },
        points: listPts
      };

      title = `Log Paylaş: ${log.name}`;
      summary = `${rowsFull.length} satır, ${listPts.length} nokta${attCount ? ` ve ${attCount} dosya/görsel eki` : ''}.`;
    }

    const token = await Importer.encodeShareLink(linkPkg);
    const baseUrl = window.location.href.split('#')[0];
    const shareUrl = `${baseUrl}#share=${token}`;

    state.pendingShare = { fullPkg, shareUrl, filename: `mevzi-${(fullPkg.name || 'paket').toLowerCase().replace(/[^a-z0-9çğıöşü-]+/gi, '-')}.mevzi` };

    $('shareModalTitle').textContent = title;
    $('shareModalSummary').textContent = summary;
    $('shareLinkInput').value = shareUrl.length <= 16000 ? shareUrl : '(Paket çok büyük — .mevzi dosya paketini kullanın)';
    $('btnCopyShareLink').disabled = shareUrl.length > 16000;
    $('shareLinkNote').textContent = attCount > 0
      ? `Not: ${attCount} görsel/dosya eki yalnızca .mevzi paket dosyasına dahildir; link metin/koordinat/satırları taşır.`
      : 'Tüm veri URL içine sıkıştırılır (sunucuya gönderilmez). Karşı taraf linki açınca otomatik içe aktarılır.';

    const canNativeShare = typeof navigator.share === 'function' && typeof navigator.canShare === 'function';
    $('btnShareNative').classList.toggle('hidden', !canNativeShare);
    $('shareModal').classList.remove('hidden');
  }

  function suggestUniqueName(baseName, existingNamesSet) {
    let n = 2;
    let candidate = `${baseName} (${n})`;
    while (existingNamesSet.has(candidate.toLowerCase())) {
      n++;
      candidate = `${baseName} (${n})`;
    }
    return candidate;
  }

  async function exportFullBackupPackage() {
    showToast('Komple yedek hazırlanıyor...');
    const [lists, points, logs, history] = await Promise.all([
      DB.getLists(), DB.getPoints(), DB.getLogs(), DB.getHistory(50)
    ]);

    let totalAtts = 0;
    const serializedLogs = [];
    for (const log of logs) {
      const headerAtts = await serializeAttachments(log.headerAttachments);
      totalAtts += headerAtts.length;
      const rows = [];
      for (const rawRow of (log.rows || [])) {
        const r = normalizeLogRow(rawRow);
        const rAtts = await serializeAttachments(r.attachments);
        totalAtts += rAtts.length;
        rows.push({
          tarih: r.tarih, saat: r.saat, kayitNo: r.kayitNo, senaryo: r.senaryo,
          hiz: r.hiz, bh: r.bh, sistem: r.sistem, konfigurasyon: r.konfigurasyon,
          noktaUtm: r.noktaUtm, noktaDd: r.noktaDd, onceNotlar: r.onceNotlar,
          sonraNotlar: r.sonraNotlar, custom: r.custom || {},
          embeddedAttachments: rAtts
        });
      }
      serializedLogs.push({
        name: log.name,
        columns: DB.normalizeLogColumns(log.columns),
        headerNote: log.headerNote || '',
        embeddedHeaderAttachments: headerAtts,
        rows
      });
    }

    const pkg = {
      app: 'mevzi',
      version: 3,
      kind: 'full-backup',
      exportedAt: new Date().toISOString(),
      lists,
      points: points.map((p) => ({
        name: p.name, lat: p.lat, lon: p.lon, note: p.note || '',
        color: p.color || '#eab308', lists: p.lists || [DB.DEFAULT_LIST]
      })),
      logs: serializedLogs,
      history
    };

    const filename = `mevzi-komple-yedek-${new Date().toISOString().slice(0, 10)}.mevzi`;
    downloadFile(filename, JSON.stringify(pkg), 'application/json');
    showToast(`Komple yedek indirildi (${lists.length} liste, ${points.length} nokta, ${serializedLogs.length} log, ${totalAtts} ek)`);
  }

  function openImportConflictModal(incoming) {
    state.pendingImport = incoming;

    const warnBox = $('conflictWarnBox');
    const targetInput = $('conflictTargetName');
    const targetFieldWrap = targetInput.closest('.field-lbl');
    const btnRename = $('btnConflictRename');
    const btnMerge = $('btnConflictMerge');
    const btnOverwrite = $('btnConflictOverwrite');

    // Special clean UX for Full Backup (everything: all lists, points, logs & attachments)
    if (incoming.kind === 'full-backup') {
      const lCnt = (incoming.lists || []).length;
      const pCnt = (incoming.points || []).length;
      const logCnt = (incoming.logs || []).length;
      if (targetFieldWrap) targetFieldWrap.classList.add('hidden');
      $('conflictModalTitle').textContent = 'Komple Mevzi Yedeği İçe Aktar';
      $('conflictModalDesc').textContent = `Bu pakette ${lCnt} liste, ${pCnt} nokta ve ${logCnt} log (tüm sütun & ekleriyle) bulunuyor.`;
      warnBox.textContent = 'Mevcut verilerle birleştirebilir veya mevcut tüm verilerin üzerine yazabilirsiniz.';
      warnBox.classList.remove('hidden');
      btnRename.classList.add('hidden');
      btnMerge.textContent = 'Mevcutla Birleştir (Güvenli)';
      btnMerge.classList.remove('hidden');
      btnOverwrite.textContent = 'Üzerine Yaz (Tümünü Değiştir)';
      btnOverwrite.classList.remove('hidden');
      $('conflictModal').classList.remove('hidden');
      return;
    }

    if (targetFieldWrap) targetFieldWrap.classList.remove('hidden');
    btnRename.classList.remove('hidden');
    btnMerge.textContent = 'Mevcutla Birleştir';
    btnOverwrite.textContent = 'Üzerine Yaz';

    const isLog = incoming.kind === 'share-log';
    const rawName = incoming.name || incoming.listName || 'Import';
    const existingListNames = new Set(state.lists.map((l) => l.name.toLowerCase()));
    const existingLogNames = new Set(state.logs.map((l) => l.name.toLowerCase()));
    const hasConflict = isLog
      ? (existingLogNames.has(rawName.toLowerCase()) || existingListNames.has(rawName.toLowerCase()))
      : existingListNames.has(rawName.toLowerCase());

    const ptsCount = incoming.kind === 'backup'
      ? (incoming.data.points || []).length
      : (incoming.points || []).length;
    const rowsCount = isLog && incoming.log ? (incoming.log.rows || []).length : 0;

    $('conflictModalTitle').textContent = hasConflict
      ? 'İsim Çakışması Tespit Edildi'
      : (isLog ? 'Log Paketi İçe Aktar' : 'Liste İçe Aktar');

    $('conflictModalDesc').textContent = isLog
      ? `Gelen Log: "${rawName}" (${rowsCount} satır, ${ptsCount} nokta).`
      : `Gelen Liste: "${rawName}" (${ptsCount} nokta).`;

    if (hasConflict) {
      const suggested = suggestUniqueName(rawName, isLog ? new Set([...existingListNames, ...existingLogNames]) : existingListNames);
      targetInput.value = suggested;
      warnBox.textContent = `"${rawName}" adında mevcut bir ${isLog ? 'log/liste' : 'liste'} zaten var. Nasıl işlem yapılsın?`;
      warnBox.classList.remove('hidden');
      btnRename.textContent = 'Yeni İsimle Ekle';
      btnMerge.classList.remove('hidden');
      btnOverwrite.classList.remove('hidden');
    } else {
      targetInput.value = rawName;
      warnBox.classList.add('hidden');
      btnRename.textContent = 'İçe Aktar';
      btnMerge.classList.add('hidden');
      btnOverwrite.classList.add('hidden');
    }

    $('conflictModal').classList.remove('hidden');
  }

  async function applyPendingImport(mode) {
    // mode: 'rename' | 'merge' | 'overwrite'
    const inc = state.pendingImport;
    if (!inc) return;

    const origName = inc.name || inc.listName || 'Import';
    const chosenName = (mode === 'rename' ? $('conflictTargetName').value.trim() : origName) || origName;

    try {
      if (inc.kind === 'full-backup') {
        if (mode === 'overwrite') {
          for (const p of state.points) await DB.deletePoint(p.id);
          for (const l of state.logs) await DB.deleteLog(l.id);
          for (const ls of state.lists) {
            if (ls.name !== DB.DEFAULT_LIST) await DB.deleteList(ls.name, true).catch(() => {});
          }
          state.points = [];
          state.logs = [];
        }

        for (const l of (inc.lists || [])) {
          if (l && l.name) await DB.createList(l.name).catch(() => {});
        }

        let ptCount = 0;
        for (const p of (inc.points || [])) {
          if (!p || !p.name || !isFinite(p.lat) || !isFinite(p.lon)) continue;
          const match = state.points.find((x) => x.nameLower === p.name.toLowerCase());
          const pLists = Array.isArray(p.lists) && p.lists.length ? p.lists : [DB.DEFAULT_LIST];
          await DB.savePoint({
            id: match ? match.id : undefined,
            name: p.name,
            lat: Number(p.lat),
            lon: Number(p.lon),
            note: p.note || '',
            color: p.color || '#eab308',
            lists: match ? [...new Set([...(match.lists || []), ...pLists])] : pLists
          });
          ptCount++;
        }

        const existingLogNames = new Set((await DB.getLogs()).map((x) => x.name.toLowerCase()));
        let logCount = 0;
        for (const incomingLog of (inc.logs || [])) {
          const restoredHeaderAtts = await restoreAttachments(incomingLog.embeddedHeaderAttachments);
          const restoredRows = [];
          for (const r of (incomingLog.rows || [])) {
            const rAtts = await restoreAttachments(r.embeddedAttachments);
            const clean = normalizeLogRow({ ...r });
            delete clean.embeddedAttachments;
            clean.rid = `r_${Date.now()}_${Math.floor(Math.random() * 100000)}`;
            clean.attachments = rAtts;
            restoredRows.push(clean);
          }
          let targetLogName = incomingLog.name || `Log-${logCount + 1}`;
          if (mode === 'merge' && existingLogNames.has(targetLogName.toLowerCase())) {
            targetLogName = suggestUniqueName(targetLogName, existingLogNames);
          }
          existingLogNames.add(targetLogName.toLowerCase());
          const saved = await DB.saveLog({
            name: targetLogName,
            columns: incomingLog.columns,
            headerNote: incomingLog.headerNote || '',
            headerAttachments: restoredHeaderAtts,
            rows: restoredRows
          });
          state.activeLogId = saved.id;
          logCount++;
        }

        state.logs = await DB.getLogs();
        state.activeListFilter = '__ALL__';
        await refreshAllData();
        renderLogUI();
        if (state.map && ptCount > 0) state.map.fitPoints();
        showToast(`Komple yedek yüklendi (${ptCount} nokta, ${logCount} log)`);
      } else if (inc.kind === 'share-log') {
        const incomingLog = inc.log;
        const existingLog = state.logs.find((l) => l.name.toLowerCase() === chosenName.toLowerCase());

        // Restore embedded attachments
        const restoredHeaderAtts = await restoreAttachments(incomingLog.embeddedHeaderAttachments);
        const restoredRows = [];
        for (const r of (incomingLog.rows || [])) {
          const rAtts = await restoreAttachments(r.embeddedAttachments);
          const clean = normalizeLogRow({ ...r });
          delete clean.embeddedAttachments;
          clean.rid = `r_${Date.now()}_${Math.floor(Math.random() * 100000)}`;
          clean.attachments = rAtts;
          restoredRows.push(clean);
        }

        if (mode === 'overwrite' && existingLog) {
          // Remove points belonging solely to overwritten list or detach list tag
          for (const p of state.points) {
            if ((p.lists || []).includes(existingLog.name)) {
              const rem = p.lists.filter((x) => x !== existingLog.name);
              if (rem.length) await DB.savePoint({ ...p, lists: rem });
              else await DB.deletePoint(p.id);
            }
          }
          const saved = await DB.saveLog({
            id: existingLog.id,
            name: existingLog.name,
            columns: incomingLog.columns,
            headerNote: incomingLog.headerNote || '',
            headerAttachments: restoredHeaderAtts,
            rows: restoredRows
          });
          state.activeLogId = saved.id;
        } else if (mode === 'merge' && existingLog) {
          // Merge columns, header note, attachments & rows
          const mergedCols = DB.normalizeLogColumns(existingLog.columns);
          const colKeys = new Set(mergedCols.map((c) => c.key));
          for (const c of (incomingLog.columns || [])) {
            if (!colKeys.has(c.key)) mergedCols.push(c);
          }
          const mergedNote = [existingLog.headerNote, incomingLog.headerNote].filter(Boolean).join('\n');
          const saved = await DB.saveLog({
            id: existingLog.id,
            name: existingLog.name,
            columns: mergedCols,
            headerNote: mergedNote,
            headerAttachments: [...(existingLog.headerAttachments || []), ...restoredHeaderAtts],
            rows: [...(existingLog.rows || []), ...restoredRows]
          });
          state.activeLogId = saved.id;
        } else {
          const saved = await DB.saveLog({
            name: chosenName,
            columns: incomingLog.columns,
            headerNote: incomingLog.headerNote || '',
            headerAttachments: restoredHeaderAtts,
            rows: restoredRows
          });
          state.activeLogId = saved.id;
        }

        // Import associated points into chosenName list
        for (const p of (inc.points || [])) {
          if (p.name && isFinite(p.lat) && isFinite(p.lon)) {
            const match = state.points.find((x) => x.nameLower === p.name.toLowerCase());
            const lists = match ? [...new Set([...(match.lists || []), chosenName])] : [chosenName];
            await DB.savePoint({
              id: match ? match.id : undefined,
              name: p.name, lat: p.lat, lon: p.lon,
              note: p.note || '', color: p.color || '#eab308', lists
            });
          }
        }

        state.logs = await DB.getLogs();
        await refreshAllData();
        renderLogUI();
        showToast(`Log "${chosenName}" içe aktarıldı (${restoredRows.length} satır)`);
      } else {
        // List / KML / KMZ / CSV / JSON backup
        const targetList = chosenName;
        const ptsToImport = inc.kind === 'backup' ? (inc.data.points || []) : (inc.points || []);

        if (mode === 'overwrite') {
          for (const p of state.points) {
            if ((p.lists || []).includes(targetList)) {
              const rem = p.lists.filter((x) => x !== targetList);
              if (rem.length) await DB.savePoint({ ...p, lists: rem });
              else await DB.deletePoint(p.id);
            }
          }
        }

        await DB.createList(targetList);
        let importedCount = 0;
        for (const p of ptsToImport) {
          if (!p || !isFinite(p.lat) || !isFinite(p.lon)) continue;
          const ptName = String(p.name || `Nokta-${importedCount + 1}`).trim();
          const match = state.points.find((x) => x.nameLower === ptName.toLowerCase());
          if (match && mode === 'merge') {
            const lists = [...new Set([...(match.lists || []), targetList])];
            await DB.savePoint({ ...match, lists });
          } else {
            await DB.savePoint({
              name: ptName,
              lat: Number(p.lat),
              lon: Number(p.lon),
              note: p.note || '',
              color: p.color || '#eab308',
              lists: match ? [...new Set([...(match.lists || []), targetList])] : [targetList]
            });
          }
          importedCount++;
        }

        state.activeListFilter = targetList;
        await refreshAllData();
        if (state.map && importedCount > 0) state.map.fitPoints();
        showToast(`"${targetList}" listesine ${importedCount} nokta aktarıldı`);
      }
    } catch (err) {
      showCmdOutput(`İçe aktarma hatası: ${escapeHtml(err.message)}`, 'error');
    } finally {
      state.pendingImport = null;
      $('conflictModal').classList.add('hidden');
    }
  }

  async function handleUnifiedImportFile(file) {
    if (!file) return;
    try {
      const parsed = await Importer.parseFile(file, getParseOpts());
      openImportConflictModal(parsed);
    } catch (err) {
      showCmdOutput(`Dosya okuma hatası: ${escapeHtml(err.message)}`, 'error');
    }
  }

  /* ==================== PERSISTENT TIMERS (STOPWATCH & COUNTDOWN) ==================== */
  function initTimersUI() {
    if (!Timers) return;
    let lastCdInputSynced = null;
    let lastPresetsSig = '';

    state.timerCtrl = new Timers.TimerController({
      onTick: (snap) => {
        // Stopwatch UI
        $('swDisplay').textContent = snap.sw.formatted;
        $('btnSwStartPause').textContent = snap.sw.running ? 'Duraklat' : (snap.sw.ms > 0 ? 'Devam' : 'Başlat');
        const swPill = $('swStatePill');
        swPill.textContent = snap.sw.running ? 'Çalışıyor' : (snap.sw.ms > 0 ? 'Duraklatıldı' : 'Hazır');
        swPill.className = `timer-state-pill${snap.sw.running ? ' running' : ''}`;

        // Render laps only when count changes
        const lapsEl = $('swLapsList');
        if (Number(lapsEl.dataset.count || -1) !== snap.sw.laps.length) {
          lapsEl.dataset.count = String(snap.sw.laps.length);
          lapsEl.innerHTML = snap.sw.laps.map((l) =>
            `<div class="lap-row"><span>Tur #${l.num}</span><span>+${Timers.formatMs(l.splitMs, true)}</span><strong>${Timers.formatMs(l.totalMs, true)}</strong></div>`
          ).join('');
        }

        // Countdown UI
        const cdDisp = $('cdDisplay');
        cdDisp.textContent = snap.cd.formatted;
        cdDisp.classList.toggle('is-finished', snap.cd.finished);
        $('btnCdStartPause').textContent = snap.cd.running ? 'Duraklat' : 'Başlat';
        const cdPill = $('cdStatePill');
        cdPill.textContent = snap.cd.finished ? 'Süre Doldu!' : (snap.cd.running ? 'Çalışıyor' : 'Hazır');
        cdPill.className = `timer-state-pill${snap.cd.finished ? ' finished' : (snap.cd.running ? ' running' : '')}`;

        // Render 3 smart presets (2 most frequent + 1 last used) only when changed
        const presets = snap.cd.presets || [];
        const sig = presets.map((p) => `${p.kind}:${p.sec}:${p.count}`).join('|');
        if (sig !== lastPresetsSig) {
          lastPresetsSig = sig;
          const wrap = $('cdSmartPresets');
          if (wrap) {
            wrap.innerHTML = '';
            presets.forEach((p) => {
              const btn = document.createElement('button');
              btn.type = 'button';
              btn.className = 'btn btn-ghost btn-xs cd-preset';
              btn.dataset.sec = String(p.sec);
              btn.dataset.kind = p.kind;
              btn.title = p.title;
              btn.textContent = p.label;
              btn.addEventListener('click', () => state.timerCtrl.cdSetDurationSeconds(p.sec));
              wrap.appendChild(btn);
            });
          }
        }

        // Sync inputs only when lastInputSec changed and user isn't actively typing in them
        const activeId = document.activeElement && document.activeElement.id;
        const editingCd = ['cdInputH', 'cdInputM', 'cdInputS'].includes(activeId);
        if (!editingCd && lastCdInputSynced !== snap.cd.lastInputSec) {
          lastCdInputSynced = snap.cd.lastInputSec;
          $('cdInputH').value = String(snap.cd.lastH);
          $('cdInputM').value = String(snap.cd.lastM);
          $('cdInputS').value = String(snap.cd.lastS);
        }

        // Live badge on mobile dock Timer tab
        const dockBtn = $('dockTimerBtn');
        if (dockBtn) {
          if (snap.cd.running) {
            dockBtn.textContent = `⏱️ ${snap.cd.compact}`;
            dockBtn.classList.add('dock-btn-running');
          } else if (snap.sw.running) {
            dockBtn.textContent = `⏱️ ${snap.sw.compact}`;
            dockBtn.classList.add('dock-btn-running');
          } else {
            dockBtn.textContent = '⏱️ Sayaç';
            dockBtn.classList.remove('dock-btn-running');
          }
        }
      },
      onCountdownFinish: () => {
        showToast('⏱️ Geri sayaç süresi doldu!');
      }
    });

    $('btnSwStartPause').addEventListener('click', () => state.timerCtrl.swStartPause());
    $('btnSwLap').addEventListener('click', () => state.timerCtrl.swLap());
    $('btnSwReset').addEventListener('click', () => state.timerCtrl.swReset());

    const applyCdInputs = () => {
      const h = Math.max(0, Math.min(99, parseInt($('cdInputH').value, 10) || 0));
      const m = Math.max(0, Math.min(59, parseInt($('cdInputM').value, 10) || 0));
      const s = Math.max(0, Math.min(59, parseInt($('cdInputS').value, 10) || 0));
      const total = h * 3600 + m * 60 + s;
      if (total > 0) state.timerCtrl.cdSetDurationSeconds(total);
    };
    ['cdInputH', 'cdInputM', 'cdInputS'].forEach((id) => {
      $(id).addEventListener('change', applyCdInputs);
    });
    $('btnCdStartPause').addEventListener('click', () => state.timerCtrl.cdStartPause());
    $('btnCdReset').addEventListener('click', () => state.timerCtrl.cdReset());
  }

  /* Initialization */
  async function init() {
    await DB.init();
    state.selectedAddLists = loadLastSelectedLists();

    state.map = new OfflineMap($('offlineMapCanvas'), {
      onPick: (lat, lon) => {
        $('cmdInput').value = `${lat.toFixed(6)}, ${lon.toFixed(6)}`;
        setCoordinate(lat, lon, {
          detectedFormat: 'HARİTA',
          focusMap: false,
          raw: `${lat.toFixed(6)}, ${lon.toFixed(6)}`
        });
      },
      onPinClick: (pin) => {
        setCoordinate(pin.lat, pin.lon, {
          detectedFormat: 'NOKTA',
          label: pin.name,
          focusMap: false,
          recordHistory: false
        });
        showCmdOutput(
          `Nokta seçildi: <strong>${escapeHtml(pin.name)}</strong> [${escapeHtml((pin.lists || [DB.DEFAULT_LIST]).join(', '))}]${pin.note ? ' — ' + escapeHtml(pin.note) : ''}`,
          'success'
        );
      },
      onSetLocationPick: (lat, lon) => {
        applyMyLocation(lat, lon, null, true, false);
        setCoordinate(lat, lon, {
          detectedFormat: 'KONUMUM',
          label: 'Konumum',
          focusMap: false,
          recordHistory: false
        });
        showCmdOutput(`Konumum haritada işaretlendi: <code>${lat.toFixed(6)}, ${lon.toFixed(6)}</code>`, 'success');
        showToast('Konumum güncellendi');
      },
      onMeasureChange: handleMapMeasureChange
    });

    await Promise.all([refreshAllData(), refreshHistory()]);
    await initLogs();
    await refreshAllData();
    initTimersUI();

    // Check if opened via one-time offline Share Link (#share=...) on load OR hashchange
    async function checkShareHash() {
      if (window.location.hash && window.location.hash.startsWith('#share=')) {
        const token = window.location.hash.slice('#share='.length);
        try {
          const pkg = await Importer.decodeShareToken(token);
          history.replaceState(null, '', window.location.pathname + window.location.search);
          openImportConflictModal(pkg);
        } catch (err) {
          showCmdOutput(`Paylaşım linki açılamadı: ${escapeHtml(err.message)}`, 'error');
        }
      }
    }
    window.addEventListener('hashchange', checkShareHash);
    await checkShareHash();

    // Restore last known / manually set location (skip coarse >2km IP guesses)
    const savedLoc = loadSavedMyLocation();
    if (savedLoc && (savedLoc.manual || !savedLoc.accuracyM || savedLoc.accuracyM <= 2000)) {
      applyMyLocation(savedLoc.lat, savedLoc.lon, savedLoc.accuracyM, savedLoc.manual, false);
    } else {
      renderMyLocationBar();
    }

    // Mobile Drawers wiring
    document.querySelectorAll('[data-open-drawer]').forEach((btn) => {
      btn.addEventListener('click', () => openMobileDrawer(btn.dataset.openDrawer));
    });
    document.querySelectorAll('.drawer-close-btn').forEach((btn) => {
      btn.addEventListener('click', closeMobileDrawers);
    });
    $('drawerBackdrop').addEventListener('click', closeMobileDrawers);
    $('btnCepShowMap').addEventListener('click', closeMobileDrawers);

    // Persistent Konumum Bar buttons (Default copy = UTM)
    $('btnLocClear').addEventListener('click', clearMyLocation);
    $('btnLocFocus').addEventListener('click', () => {
      if (!state.myLocation) return;
      closeMobileDrawers();
      if (state.map) state.map.focusOn(state.myLocation.lat, state.myLocation.lon, Math.max(state.map.zoom, 40));
    });
    $('btnLocCopy').addEventListener('click', async () => {
      if (!state.myLocation) return;
      const fmt = Geo.formatAll(state.myLocation.lat, state.myLocation.lon);
      const val = fmt.utm ? fmt.utm.formattedExact : fmt.dd;
      try {
        await navigator.clipboard.writeText(val);
        showToast(`UTM kopyalandı: ${val}`);
      } catch (_) {
        const ta = document.createElement('textarea');
        ta.value = val;
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
        showToast(`UTM kopyalandı: ${val}`);
      }
    });

    // Seed initial coordinate view
    setCoordinate(39.925533, 32.866287, {
      detectedFormat: 'DD',
      label: 'Ankara',
      recordHistory: false,
      focusMap: true
    });

    // Command form
    $('cmdForm').addEventListener('submit', (e) => {
      e.preventDefault();
      executeCommand($('cmdInput').value);
    });

    // Copy buttons
    document.querySelectorAll('.copy-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const val = $(btn.dataset.target).textContent;
        if (!val || val === '—') return;
        try {
          await navigator.clipboard.writeText(val);
          showToast('Kopyalandı');
        } catch (_) {
          const ta = document.createElement('textarea');
          ta.value = val;
          document.body.appendChild(ta);
          ta.select();
          document.execCommand('copy');
          document.body.removeChild(ta);
          showToast('Kopyalandı');
        }
      });
    });

    // Color Pickers
    document.querySelectorAll('#pinColorPicker .color-dot').forEach((dot) => {
      dot.addEventListener('click', () => {
        document.querySelectorAll('#pinColorPicker .color-dot').forEach((d) => d.classList.remove('active'));
        dot.classList.add('active');
        state.selectedPinColor = dot.dataset.color;
      });
    });
    document.querySelectorAll('#editPinColorPicker .color-dot').forEach((dot) => {
      dot.addEventListener('click', () => {
        document.querySelectorAll('#editPinColorPicker .color-dot').forEach((d) => d.classList.remove('active'));
        dot.classList.add('active');
        state.editPinColor = dot.dataset.color;
      });
    });

    // Nokta Ekle submit (multi-list + persists last selection)
    $('savePointForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const name = $('pointNameInput').value.trim();
      if (!name) {
        showToast('Nokta adı girin');
        $('pointNameInput').focus();
        return;
      }

      const rawCoord = $('pointCoordInput').value.trim();
      let targetLat, targetLon, detFmt = 'NOKTA', noteWarn = null, zoneAssumed = false, utmRaw = null;

      if (rawCoord) {
        const parsed = Geo.parseCoordinate(rawCoord, getParseOpts());
        if (!parsed) {
          showCmdOutput(`Koordinat anlaşılamadı: <code>${escapeHtml(rawCoord)}</code> (DD, UTM, Zone'suz UTM, DMS veya MGRS girin)`, 'error');
          $('pointCoordInput').focus();
          return;
        }
        targetLat = parsed.lat;
        targetLon = parsed.lon;
        detFmt = parsed.detectedFormat;
        noteWarn = parsed.note;
        zoneAssumed = !!parsed.zoneAssumed;
        utmRaw = parsed.utmRaw || null;
      } else if (state.activeCoord) {
        targetLat = state.activeCoord.lat;
        targetLon = state.activeCoord.lon;
      } else {
        showToast('Koordinat girin veya haritadan seçin');
        return;
      }

      const note = $('pointNoteInput').value.trim();
      const chosenLists = state.selectedAddLists.length ? [...state.selectedAddLists] : [DB.DEFAULT_LIST];
      saveLastSelectedLists(chosenLists);

      const saved = await DB.savePoint({
        name,
        lat: targetLat,
        lon: targetLon,
        note,
        color: state.selectedPinColor,
        lists: chosenLists
      });

      $('pointNameInput').value = '';
      $('pointCoordInput').value = '';
      $('pointNoteInput').value = '';
      $('pinOcrStatus').classList.add('hidden');
      await refreshAllData();
      setCoordinate(saved.lat, saved.lon, {
        detectedFormat: detFmt,
        note: noteWarn,
        zoneAssumed,
        utmRaw,
        label: saved.name,
        raw: rawCoord || saved.name,
        focusMap: true
      });
      showCmdOutput(`Nokta eklendi: <strong>${escapeHtml(saved.name)}</strong> [${escapeHtml(saved.lists.join(', '))}]`, 'success');
      showToast(`${saved.name} eklendi`);
    });

    // Edit Point submit
    $('editPinForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const id = Number($('editPinId').value);
      const name = $('editPinName').value.trim();
      const rawCoord = $('editPinCoord').value.trim();
      const note = $('editPinNote').value.trim();
      const chosenLists = state.selectedEditLists.length ? [...state.selectedEditLists] : [DB.DEFAULT_LIST];

      const parsed = Geo.parseCoordinate(rawCoord, getParseOpts());
      if (!parsed) {
        showToast('Koordinat geçersiz');
        $('editPinCoord').focus();
        return;
      }

      const saved = await DB.savePoint({
        id,
        name,
        lat: parsed.lat,
        lon: parsed.lon,
        note,
        color: state.editPinColor,
        lists: chosenLists
      });

      closeEditPinModal();
      await refreshAllData();
      setCoordinate(saved.lat, saved.lon, {
        detectedFormat: 'NOKTA',
        label: saved.name,
        recordHistory: false,
        focusMap: true
      });
      showCmdOutput(`Nokta güncellendi: <strong>${escapeHtml(saved.name)}</strong> [${escapeHtml(saved.lists.join(', '))}]`, 'success');
      showToast(`${saved.name} güncellendi`);
    });
    $('btnCloseEditPin').addEventListener('click', closeEditPinModal);
    $('btnCancelEditPin').addEventListener('click', closeEditPinModal);
    $('editPinModal').addEventListener('click', (e) => {
      if (e.target === $('editPinModal')) closeEditPinModal();
    });

    // Quick Export, Clone List, Share List & Unified Import on Lists toolbar
    $('btnQuickExport').addEventListener('click', () => {
      renderExportListSelect();
      const sel = $('exportListSelect');
      if (sel && state.activeListFilter) {
        sel.value = state.activeListFilter;
      }
      activateTab('backup');
    });

    $('btnCloneList').addEventListener('click', async () => {
      if (state.activeListFilter === '__ALL__') return;
      const existing = new Set(state.lists.map((l) => l.name.toLowerCase()));
      const newName = suggestUniqueName(state.activeListFilter, existing);
      const res = await DB.cloneList(state.activeListFilter, newName);
      state.activeListFilter = res.name;
      await refreshAllData();
      showToast(`"${res.name}" listesi kopyalandı (${res.count} nokta)`);
    });

    $('btnShareList').addEventListener('click', () => {
      if (state.activeListFilter === '__ALL__') return;
      openShareModal('list', state.activeListFilter);
    });

    $('quickImportFileInput').addEventListener('change', async (e) => {
      const file = e.target.files[0];
      e.target.value = '';
      if (file) await handleUnifiedImportFile(file);
    });

    // New List Form
    $('newListForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const name = $('newListInput').value.trim();
      if (!name) return;
      await DB.createList(name);
      $('newListInput').value = '';
      state.activeListFilter = name;
      await refreshAllData();
      showToast(`"${name}" listesi oluşturuldu`);
    });

    // CEP50 Selection & Calculation buttons
    $('btnSelectAllVisible').addEventListener('click', () => {
      const vis = getVisiblePoints();
      vis.forEach((p) => state.selectedPointIds.add(p.id));
      updateSelectedCountUI();
      renderPointsList();
    });
    $('btnClearSelection').addEventListener('click', () => {
      state.selectedPointIds.clear();
      updateSelectedCountUI();
      renderPointsList();
    });
    $('btnCalcCep50').addEventListener('click', runCep50Calculation);
    $('btnClearCepOverlay').addEventListener('click', () => {
      if (state.map) state.map.setCepOverlay(null);
      $('cepResultBox').classList.add('hidden');
      $('btnClearCepOverlay').classList.add('hidden');
    });
    $('btnCloseCepBox').addEventListener('click', () => {
      $('cepResultBox').classList.add('hidden');
    });

    // Nokta Ekle Photo OCR
    $('pinPhotoInput').addEventListener('change', (e) => {
      if (e.target.files[0]) runOcr(e.target.files[0], 'pin');
      e.target.value = '';
    });

    // Batch Add
    $('btnToggleBatchPin').addEventListener('click', () => $('batchPinWrap').classList.toggle('hidden'));
    $('btnCloseBatchPin').addEventListener('click', () => $('batchPinWrap').classList.add('hidden'));
    $('btnRunBatchPin').addEventListener('click', async () => {
      const lines = $('batchPinArea').value.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      if (!lines.length) {
        showToast('En az 1 satır girin');
        return;
      }
      const chosenLists = state.selectedAddLists.length ? [...state.selectedAddLists] : [DB.DEFAULT_LIST];
      saveLastSelectedLists(chosenLists);
      let added = 0;
      const failed = [];
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const parsed = Geo.parseCoordinate(line, getParseOpts());
        if (!parsed) {
          failed.push(line);
          continue;
        }
        let name = line.replace(parsed.raw, ' ').replace(/[:|;,\t]+/g, ' ').trim();
        if (!name) name = `Nokta-${state.points.length + added + 1}`;
        await DB.savePoint({
          name,
          lat: parsed.lat,
          lon: parsed.lon,
          color: state.selectedPinColor,
          lists: chosenLists
        });
        added++;
      }
      await refreshAllData();
      if (added > 0 && state.map) state.map.fitPoints();
      if (failed.length) {
        showCmdOutput(`${added} nokta eklendi. Okunamayan (${failed.length}): <code>${escapeHtml(failed.join(' | '))}</code>`, added ? 'info' : 'error');
      } else {
        $('batchPinArea').value = '';
        $('batchPinWrap').classList.add('hidden');
        showCmdOutput(`${added} nokta [${escapeHtml(chosenLists.join(', '))}] listelerine eklendi.`, 'success');
        showToast(`${added} nokta eklendi`);
      }
    });

    // Main OCR file
    $('ocrFileInput').addEventListener('change', (e) => {
      if (e.target.files[0]) runOcr(e.target.files[0]);
      e.target.value = '';
    });

    $('btnParseOcrText').addEventListener('click', () => parseOcrTextAndApply($('ocrTextArea').value));

    // Drag & Drop OCR
    const dz = $('ocrDropZone');
    dz.addEventListener('dragover', (e) => { e.preventDefault(); dz.classList.add('drag-over'); });
    dz.addEventListener('dragleave', () => dz.classList.remove('drag-over'));
    dz.addEventListener('drop', (e) => {
      e.preventDefault();
      dz.classList.remove('drag-over');
      const file = e.dataTransfer.files[0];
      if (file && file.type.startsWith('image/')) runOcr(file);
    });

    // Clipboard Paste
    window.addEventListener('paste', (e) => {
      const items = e.clipboardData && e.clipboardData.items;
      if (!items) return;
      for (const item of items) {
        if (item.type.startsWith('image/')) {
          e.preventDefault();
          runOcr(item.getAsFile());
          return;
        }
      }
    });

    // Map manual location picker
    $('btnMapSetLoc').addEventListener('click', () => {
      closeMobileDrawers();
      if (state.map) state.map.setPickLocationMode(true);
      showToast('Haritada bulunduğun yere tıkla');
    });

    // Two-Point Measure form
    $('selPointA').addEventListener('change', syncManualInputs);
    $('selPointB').addEventListener('change', syncManualInputs);
    $('btnSwapAB').addEventListener('click', () => {
      const aSel = $('selPointA').value, bSel = $('selPointB').value;
      const aMan = $('manualPointA').value, bMan = $('manualPointB').value;
      $('selPointA').value = bSel;
      $('selPointB').value = aSel;
      $('manualPointA').value = bMan;
      $('manualPointB').value = aMan;
      syncManualInputs();
    });
    $('measureForm').addEventListener('submit', (e) => {
      e.preventDefault();
      try {
        const from = resolveEndpoint('selPointA', 'manualPointA', 'Başlangıç (A)');
        const to = resolveEndpoint('selPointB', 'manualPointB', 'Hedef (B)');
        renderTwoPointMetrics(from, to);
      } catch (err) {
        showCmdOutput(escapeHtml(err.message), 'error');
      }
    });

    // Map controls
    $('btnMapMeasure').addEventListener('click', () => {
      if (!state.map) return;
      state.map.setMeasureMode(!state.map.measureMode);
    });
    $('btnMeasureUndo').addEventListener('click', () => {
      if (state.map) state.map.undoMeasurePoint();
    });
    $('btnMeasureClear').addEventListener('click', () => {
      if (state.map) state.map.clearMeasurePath();
    });
    $('btnMeasureDone').addEventListener('click', () => {
      if (state.map) state.map.setMeasureMode(false);
    });
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        if (state.map && state.map.measureMode) state.map.setMeasureMode(false);
        closeMobileDrawers();
      }
    });
    $('mapGridMode').addEventListener('change', (e) => {
      if (state.map) state.map.setGridMode(e.target.value);
    });
    $('btnMapZoomIn').addEventListener('click', () => state.map.zoomBy(2.0));
    $('btnMapZoomOut').addEventListener('click', () => state.map.zoomBy(0.5));
    $('btnMapFitPins').addEventListener('click', () => {
      if (!state.map.fitPoints()) showToast('Kayıtlı nokta yok');
    });
    $('btnMapTR').addEventListener('click', () => state.map.focusOn(39.0, 35.2, 6.2));
    $('btnMapWorld').addEventListener('click', () => state.map.resetWorld());

    // Tabs & Search
    document.querySelectorAll('.tab').forEach((t) => {
      t.addEventListener('click', () => activateTab(t.dataset.tab));
    });
    $('dbSearchInput').addEventListener('input', renderPointsList);

    // Clear history
    $('btnClearHistory').addEventListener('click', async () => {
      await DB.clearHistory();
      await refreshHistory();
      showToast('Geçmiş temizlendi');
    });

    // Backup & Google Maps/Earth Export (List-scoped KML, CSV, JSON)
    function exportSlug() {
      const scope = ($('exportListSelect') && $('exportListSelect').value) || '__ALL__';
      const dateStr = new Date().toISOString().slice(0, 10);
      const tag = scope === '__ALL__' ? 'tumu' : scope.toLowerCase().replace(/[^a-z0-9çğıöşü-]+/gi, '-');
      return { scope, base: `mevzi-${tag}-${dateStr}` };
    }

    $('btnExportFullBackup').addEventListener('click', exportFullBackupPackage);
    $('btnExportKml').addEventListener('click', async () => {
      const { scope, base } = exportSlug();
      const kml = await DB.exportKml(Geo, scope);
      downloadFile(`${base}.kml`, kml, 'application/vnd.google-earth.kml+xml;charset=utf-8');
      showToast('KML indirildi (Google Maps / Earth uyumlu)');
    });
    $('btnExportJson').addEventListener('click', async () => {
      const { scope, base } = exportSlug();
      const json = await DB.exportJson(scope);
      downloadFile(`${base}.json`, json, 'application/json');
    });
    $('btnExportCsv').addEventListener('click', async () => {
      const { scope, base } = exportSlug();
      const csv = await DB.exportCsv(Geo, scope);
      downloadFile(`${base}.csv`, csv, 'text/csv;charset=utf-8');
    });
    $('importJsonInput').addEventListener('change', async (e) => {
      const file = e.target.files[0];
      e.target.value = '';
      if (file) await handleUnifiedImportFile(file);
    });

    // Log Kaydı Controls
    $('logSelect').addEventListener('change', (e) => {
      state.activeLogId = Number(e.target.value);
      renderLogUI();
    });

    $('logNameInput').addEventListener('change', async () => {
      const log = getActiveLog();
      if (!log) return;
      const oldName = log.name;
      const newName = $('logNameInput').value.trim();
      if (!newName || newName === oldName) {
        $('logNameInput').value = oldName;
        return;
      }
      log.name = newName;
      await persistActiveLog(log);
      // Also attach points that were in oldName list to newName list so nothing is lost
      for (const p of state.points) {
        if ((p.lists || []).includes(oldName) && !(p.lists || []).includes(newName)) {
          await DB.savePoint({ ...p, lists: [...p.lists, newName] });
        }
      }
      await refreshAllData();
      renderLogUI();
      showToast(`Log adı "${newName}" olarak güncellendi`);
    });

    $('btnAddLogRow').addEventListener('click', async () => {
      const log = getActiveLog();
      if (!log) return;
      const maxNo = (log.rows || []).reduce((m, r) => {
        const n = parseInt(r.kayitNo, 10);
        return isFinite(n) && n > m ? n : m;
      }, 0);
      log.rows.push(createEmptyLogRow(maxNo + 1));
      await persistActiveLog(log);
      renderLogUI();
    });

    $('btnCopyPrevLogRow').addEventListener('click', async () => {
      const log = getActiveLog();
      if (!log) return;
      const maxNo = (log.rows || []).reduce((m, r) => {
        const n = parseInt(r.kayitNo, 10);
        return isFinite(n) && n > m ? n : m;
      }, 0);
      const lastRow = log.rows && log.rows.length ? log.rows[log.rows.length - 1] : null;
      log.rows.push(createEmptyLogRow(maxNo + 1, lastRow));
      await persistActiveLog(log);
      renderLogUI();
      showToast(`Satır #${maxNo + 1} üsttekinden kopyalandı (Saat boş)`);
    });

    $('btnCloseImgPreview').addEventListener('click', () => $('imgPreviewModal').classList.add('hidden'));
    $('imgPreviewModal').addEventListener('click', (e) => {
      if (e.target === $('imgPreviewModal')) $('imgPreviewModal').classList.add('hidden');
    });

    $('btnNewLog').addEventListener('click', async () => {
      const base = `Log-${new Date().toISOString().slice(0, 10)}`;
      let candidate = base;
      let idx = 2;
      while (state.logs.some((l) => l.name.toLowerCase() === candidate.toLowerCase())) {
        candidate = `${base}-${idx++}`;
      }
      const created = await DB.saveLog({
        name: candidate,
        rows: [createEmptyLogRow(1)]
      });
      state.logs.unshift(created);
      state.activeLogId = created.id;
      await refreshAllData();
      renderLogUI();
      $('logNameInput').focus();
      $('logNameInput').select();
      showToast(`Yeni log oluşturuldu: ${created.name}`);
    });

    $('btnDeleteLog').addEventListener('click', async () => {
      const log = getActiveLog();
      if (!log) return;
      await DB.deleteLog(log.id);
      state.logs = state.logs.filter((l) => l.id !== log.id);
      if (!state.logs.length) {
        await initLogs();
      } else {
        state.activeLogId = state.logs[0].id;
        renderLogUI();
      }
      showToast(`Log silindi: ${log.name}`);
    });

    $('btnShowLogList').addEventListener('click', () => {
      const log = getActiveLog();
      if (!log) return;
      state.activeListFilter = log.name;
      activateTab('points');
      renderListsUI();
      renderPointsList();
      if (state.map) {
        state.map.setSavedPoints(getVisiblePoints());
        state.map.fitPoints();
      }
      if (isMobileLayout()) openMobileDrawer('drawerRight');
      showToast(`"${log.name}" listesi gösteriliyor`);
    });

    $('btnAddManualToLogList').addEventListener('click', () => {
      const log = getActiveLog();
      if (!log) return;
      state.selectedAddLists = [log.name];
      saveLastSelectedLists(state.selectedAddLists);
      renderAddListsPicker();
      if (isMobileLayout()) openMobileDrawer('drawerLeft');
      $('pointNameInput').focus();
      showToast(`Nokta Ekle listesi "${log.name}" seçildi`);
    });

    $('btnExportLogXlsx').addEventListener('click', exportActiveLogToExcel);

    // Log Clone, Share, Dynamic Column & Header Meta wiring
    $('btnCloneLog').addEventListener('click', async () => {
      const log = getActiveLog();
      if (!log) return;
      const existing = new Set([...state.logs.map((l) => l.name.toLowerCase()), ...state.lists.map((l) => l.name.toLowerCase())]);
      const newName = suggestUniqueName(log.name, existing);
      const cloned = await DB.cloneLog(log, newName);
      state.logs.unshift(cloned);
      state.activeLogId = cloned.id;
      await refreshAllData();
      renderLogUI();
      showToast(`Log kopyalandı: "${cloned.name}"`);
    });

    $('btnShareLog').addEventListener('click', () => {
      const log = getActiveLog();
      if (log) openShareModal('log', log);
    });

    // Executive Log Summary Modal (active log only, 100% offline)
    let summaryDetailMode = 'normal';
    function renderActiveLogSummary() {
      const log = getActiveLog();
      if (!log || !Summarizer) return;
      const res = Summarizer.summarizeLog(log, { detail: summaryDetailMode });
      $('summaryModalTitle').textContent = res.title;
      $('summaryOutputText').value = res.text;
      const st = res.stats || {};
      const badgeParts = [`${st.sentenceCount || 0} cümle`, `${st.totalRows || 0} kayıt`];
      if (st.issueCount) badgeParts.push(`${st.issueCount} bulgu`);
      if (st.abortCount) badgeParts.push(`${st.abortCount} iptal`);
      $('summaryStatsBadge').textContent = badgeParts.join(' · ');
      document.querySelectorAll('.summary-mode-btn').forEach((btn) => {
        const active = btn.dataset.detail === summaryDetailMode;
        btn.classList.toggle('active', active);
        btn.classList.toggle('btn-primary', active);
        btn.classList.toggle('btn-ghost', !active);
      });
      const shareBtn = $('btnShareSummary');
      if (shareBtn) shareBtn.classList.toggle('hidden', typeof navigator.share !== 'function');
    }

    $('btnSummarizeLog').addEventListener('click', () => {
      renderActiveLogSummary();
      $('summaryModal').classList.remove('hidden');
    });
    $('btnCloseSummaryModal').addEventListener('click', () => $('summaryModal').classList.add('hidden'));
    $('summaryModal').addEventListener('click', (e) => {
      if (e.target === $('summaryModal')) $('summaryModal').classList.add('hidden');
    });
    document.querySelectorAll('.summary-mode-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        summaryDetailMode = btn.dataset.detail || 'normal';
        renderActiveLogSummary();
      });
    });
    $('btnRegenerateSummary').addEventListener('click', () => {
      renderActiveLogSummary();
      showToast('Özet güncellendi');
    });
    $('btnCopySummary').addEventListener('click', async () => {
      const val = $('summaryOutputText').value.trim();
      if (!val) return;
      try {
        await navigator.clipboard.writeText(val);
        showToast('Yönetici özeti kopyalandı');
      } catch (_) {
        $('summaryOutputText').select();
        document.execCommand('copy');
        showToast('Yönetici özeti kopyalandı');
      }
    });
    $('btnShareSummary').addEventListener('click', async () => {
      const text = $('summaryOutputText').value.trim();
      if (!text || typeof navigator.share !== 'function') return;
      try {
        await navigator.share({ title: $('summaryModalTitle').textContent, text });
      } catch (_) {}
    });

    $('btnOpenAddCol').addEventListener('click', () => openAddColumnModal(null));
    $('btnCloseAddCol').addEventListener('click', () => $('addColModal').classList.add('hidden'));
    $('btnCancelAddCol').addEventListener('click', () => $('addColModal').classList.add('hidden'));
    $('addColModal').addEventListener('click', (e) => {
      if (e.target === $('addColModal')) $('addColModal').classList.add('hidden');
    });
    $('addColForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const log = getActiveLog();
      if (!log) return;
      const label = $('newColNameInput').value.trim();
      if (!label) return;
      const afterKey = $('newColAfterSelect').value;
      const cols = DB.normalizeLogColumns(log.columns);
      const newCol = { key: `col_${Date.now()}_${Math.floor(Math.random() * 1000)}`, label, type: 'custom' };
      if (afterKey === '__START__') {
        cols.unshift(newCol);
      } else {
        const idx = cols.findIndex((c) => c.key === afterKey);
        if (idx >= 0) cols.splice(idx + 1, 0, newCol);
        else cols.push(newCol);
      }
      log.columns = cols;
      await persistActiveLog(log);
      $('addColModal').classList.add('hidden');
      renderLogUI();
      showToast(`"${label}" sütunu eklendi`);
    });

    $('logHeaderNoteInput').addEventListener('change', async () => {
      const log = getActiveLog();
      if (!log) return;
      log.headerNote = $('logHeaderNoteInput').value.trim();
      await persistActiveLog(log);
    });

    $('logHeaderFileInput').addEventListener('change', async (e) => {
      const log = getActiveLog();
      const files = [...(e.target.files || [])];
      e.target.value = '';
      if (!log || !files.length) return;
      for (const file of files) {
        const saved = await DB.saveAttachment({
          name: file.name,
          mime: file.type || 'application/octet-stream',
          size: file.size,
          blob: file
        });
        log.headerAttachments = log.headerAttachments || [];
        log.headerAttachments.push({ ...saved, isImage: !!(file.type && file.type.startsWith('image/')) });
      }
      await persistActiveLog(log);
      renderLogHeaderMeta(log);
      showToast(`${files.length} üst bilgi eki eklendi`);
    });

    // Share Modal wiring
    $('btnCloseShareModal').addEventListener('click', () => $('shareModal').classList.add('hidden'));
    $('shareModal').addEventListener('click', (e) => {
      if (e.target === $('shareModal')) $('shareModal').classList.add('hidden');
    });
    $('btnShareDownloadPkg').addEventListener('click', () => {
      if (!state.pendingShare) return;
      downloadFile(state.pendingShare.filename, JSON.stringify(state.pendingShare.fullPkg), 'application/json');
      showToast(`Paket indirildi: ${state.pendingShare.filename}`);
    });
    $('btnShareNative').addEventListener('click', async () => {
      if (!state.pendingShare) return;
      try {
        const file = new File([JSON.stringify(state.pendingShare.fullPkg)], state.pendingShare.filename, { type: 'application/json' });
        if (navigator.canShare && navigator.canShare({ files: [file] })) {
          await navigator.share({ title: state.pendingShare.fullPkg.name, files: [file] });
        } else {
          await navigator.share({ title: state.pendingShare.fullPkg.name, url: state.pendingShare.shareUrl });
        }
      } catch (_) {}
    });
    $('btnCopyShareLink').addEventListener('click', async () => {
      const val = $('shareLinkInput').value;
      if (!val || val.startsWith('(')) return;
      try {
        await navigator.clipboard.writeText(val);
        showToast('Paylaşım linki kopyalandı');
      } catch (_) {
        $('shareLinkInput').select();
        document.execCommand('copy');
        showToast('Paylaşım linki kopyalandı');
      }
    });

    // Conflict Resolution Modal wiring
    $('btnCloseConflictModal').addEventListener('click', () => {
      state.pendingImport = null;
      $('conflictModal').classList.add('hidden');
    });
    $('conflictModal').addEventListener('click', (e) => {
      if (e.target === $('conflictModal')) {
        state.pendingImport = null;
        $('conflictModal').classList.add('hidden');
      }
    });
    $('btnConflictRename').addEventListener('click', () => applyPendingImport('rename'));
    $('btnConflictMerge').addEventListener('click', () => applyPendingImport('merge'));
    $('btnConflictOverwrite').addEventListener('click', () => applyPendingImport('overwrite'));

    // Help Modal
    $('btnHelp').addEventListener('click', () => $('helpModal').classList.remove('hidden'));
    $('btnCloseHelp').addEventListener('click', () => $('helpModal').classList.add('hidden'));
    $('helpModal').addEventListener('click', (e) => {
      if (e.target === $('helpModal')) $('helpModal').classList.add('hidden');
    });

    // Offline Service Worker
    if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    }
  }

  document.addEventListener('DOMContentLoaded', init);
})();
