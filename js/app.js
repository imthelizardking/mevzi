/**
 * Mevzi — Main Application Controller
 */
(function () {
  'use strict';

  const Geo = window.MevziGeo;
  const XLSX = window.MevziXLSX;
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
    editPinColor: '#eab308'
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
    if (typeof row.noktaPointId === 'undefined') row.noktaPointId = row.oncePointId || null;
    if (!Array.isArray(row.attachments)) row.attachments = [];

    // Migrate old single `nokta` field into noktaUtm & noktaDd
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

  function renderLogUI() {
    const sel = $('logSelect');
    const nameInp = $('logNameInput');
    const tbody = $('logTableBody');
    if (!sel || !tbody) return;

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

    tbody.innerHTML = '';
    if (!log) return;

    const rows = log.rows && log.rows.length ? log.rows : [createEmptyLogRow(1)];
    if (!log.rows || !log.rows.length) log.rows = rows;

    rows.forEach((rawRow, rowIdx) => {
      const row = normalizeLogRow(rawRow);
      const tr = document.createElement('tr');
      const hasValidCoord = !!resolveLogRowPoint(row);

      tr.innerHTML = `
        <td><input type="text" class="log-cell-input" data-field="tarih" value="${escapeHtml(row.tarih)}"></td>
        <td><input type="text" class="log-cell-input" data-field="saat" value="${escapeHtml(row.saat)}" placeholder="SS:DD"></td>
        <td><input type="text" class="log-cell-input" data-field="kayitNo" value="${escapeHtml(row.kayitNo)}"></td>
        <td><input type="text" class="log-cell-input" data-field="senaryo" value="${escapeHtml(row.senaryo)}" placeholder="Senaryo"></td>
        <td><input type="text" class="log-cell-input" data-field="hiz" value="${escapeHtml(row.hiz)}" placeholder="Hız"></td>
        <td><input type="text" class="log-cell-input" data-field="bh" value="${escapeHtml(row.bh)}" placeholder="B.H."></td>
        <td><input type="text" class="log-cell-input" data-field="sistem" value="${escapeHtml(row.sistem)}" placeholder="Sistem"></td>
        <td><input type="text" class="log-cell-input" data-field="konfigurasyon" value="${escapeHtml(row.konfigurasyon)}" placeholder="Konfigürasyon"></td>
        <td>
          <div class="log-coord-cell">
            <input type="text" class="log-cell-input${hasValidCoord && row.noktaUtm ? ' is-coord' : ''}" data-field="noktaUtm" value="${escapeHtml(row.noktaUtm)}" placeholder="UTM / 546715, 4160461">
            <button type="button" class="log-fill-btn" title="Aktif koordinatı UTM & DD doldur">⌖</button>
          </div>
        </td>
        <td><input type="text" class="log-cell-input${hasValidCoord && row.noktaDd ? ' is-coord' : ''}" data-field="noktaDd" value="${escapeHtml(row.noktaDd)}" placeholder="39.9255, 32.8662"></td>
        <td><input type="text" class="log-cell-input" data-field="onceNotlar" value="${escapeHtml(row.onceNotlar)}" placeholder="Önce notlar"></td>
        <td><input type="text" class="log-cell-input" data-field="sonraNotlar" value="${escapeHtml(row.sonraNotlar)}" placeholder="Sonra notlar"></td>
        <td>
          <div class="log-att-cell">
            <label class="log-att-add" title="Görsel (otomatik OCR) veya dosya ekle">
              📎 Ekle
              <input type="file" class="log-att-input" multiple hidden>
            </label>
            <span class="log-att-ocr-badge hidden"></span>
          </div>
        </td>
        <td>
          <div class="log-row-actions">
            ${rowIdx > 0 ? '<button type="button" class="log-row-copy-up" title="Üstteki satırdan doldur (Kayıt No korunur, Saat boş kalır)">↑</button>' : ''}
            <button type="button" class="log-row-del" title="Satırı sil">×</button>
          </div>
        </td>
      `;

      // Render existing attachment chips & async image thumbnails
      const attCell = tr.querySelector('.log-att-cell');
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

      // Attachment file input
      tr.querySelector('.log-att-input').addEventListener('change', async (e) => {
        const files = [...(e.target.files || [])];
        e.target.value = '';
        await handleLogRowFiles(log, row, files, tr);
      });

      // Cell live input (instant debounced DD <-> UTM auto-fill while typing) + change save
      let liveCoordTimer = null;
      tr.querySelectorAll('.log-cell-input').forEach((inp) => {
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

      // Fill active coordinate into both UTM & DD
      tr.querySelector('.log-fill-btn').addEventListener('click', async () => {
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

      // Copy values from row above (keep current Kayıt No, leave Saat empty)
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

    // Sheet 1: Log Kayıtları (all requested columns + MGRS + attachment names)
    const sheet1Rows = [[
      'Tarih', 'Saat', 'Kayıt No', 'Senaryo', 'Hız', 'B.H.', 'Sistem', 'Konfigürasyon',
      'Nokta UTM', 'Nokta DD', 'Önce Notlar', 'Sonra Notlar', 'Görsel / Dosya', 'Nokta MGRS'
    ]];

    for (const rawRow of (log.rows || [])) {
      const r = normalizeLogRow(rawRow);
      const c = resolveLogRowPoint(r);
      const fmt = c ? Geo.formatAll(c.lat, c.lon) : null;
      const attNames = (r.attachments || []).map((a) => a.name).join(', ');

      sheet1Rows.push([
        r.tarih || '',
        r.saat || '',
        r.kayitNo || '',
        r.senaryo || '',
        r.hiz || '',
        r.bh || '',
        r.sistem || '',
        r.konfigurasyon || '',
        r.noktaUtm || (fmt && fmt.utm ? fmt.utm.formattedExact : ''),
        r.noktaDd || (fmt ? fmt.dd : ''),
        r.onceNotlar || '',
        r.sonraNotlar || '',
        attNames,
        fmt && fmt.mgrs ? fmt.mgrs.formatted : ''
      ]);
    }

    // Sheet 2: All points in this log's list (from Log table + manually added)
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

    const blob = XLSX.createWorkbookBlob([
      { name: 'Log Kayitlari', rows: sheet1Rows },
      { name: 'Liste Noktalari', rows: sheet2Rows }
    ]);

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

    // Quick Export button on Lists toolbar (switches to Export tab pre-selected to active list)
    $('btnQuickExport').addEventListener('click', () => {
      renderExportListSelect();
      const sel = $('exportListSelect');
      if (sel && state.activeListFilter) {
        sel.value = state.activeListFilter;
      }
      activateTab('backup');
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
      if (!file) return;
      try {
        const count = await DB.importJson(await file.text());
        await refreshAllData();
        showToast(`${count} nokta içe aktarıldı`);
      } catch (err) {
        showCmdOutput(`İçe aktarma hatası: ${escapeHtml(err.message)}`, 'error');
      }
      e.target.value = '';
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
