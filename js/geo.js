/**
 * Mevzi — %100 Offline WGS84 Geodesy Engine
 * Formats: DD, DMS, DDM, UTM, MGRS + Vincenty Distance/Bearing + Safe Math Parser
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.MevziGeo = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // WGS84 Ellipsoid Constants
  const WGS84_A = 6378137.0;
  const WGS84_F = 1 / 298.257223563;
  const WGS84_B = WGS84_A * (1 - WGS84_F);
  const WGS84_E2 = 2 * WGS84_F - WGS84_F * WGS84_F;
  const WGS84_EP2 = WGS84_E2 / (1 - WGS84_E2);
  const UTM_K0 = 0.9996;

  const DEG2RAD = Math.PI / 180;
  const RAD2DEG = 180 / Math.PI;
  const MGRS_BANDS = 'CDEFGHJKLMNPQRSTUVWX';
  const MGRS_COL_SETS = ['ABCDEFGH', 'JKLMNPQR', 'STUVWXYZ'];
  const MGRS_ROW_SETS = [
    'ABCDEFGHJKLMNPQRSTUV',
    'FGHJKLMNPQRSTUVABCDE'
  ];

  // Latitude band minimum northing (meters) for MGRS 2,000,000m cycle resolution
  const BAND_MIN_NORTHING = {
    C: 1100000, D: 2000000, E: 2800000, F: 3700000, G: 4600000,
    H: 5500000, J: 6400000, K: 7300000, L: 8200000, M: 9100000,
    N: 0, P: 800000, Q: 1700000, R: 2600000, S: 3500000,
    T: 4400000, U: 5300000, V: 6200000, W: 7000000, X: 7900000
  };

  function clampLat(lat) {
    return Math.max(-90, Math.min(90, lat));
  }

  function normLon(lon) {
    let x = ((lon + 180) % 360 + 360) % 360 - 180;
    if (x === -180 && lon > 0) x = 180;
    return x;
  }

  function getLatitudeBand(lat) {
    if (lat < -80 || lat > 84) return null;
    if (lat >= 72) return 'X';
    const idx = Math.floor((lat + 80) / 8);
    return MGRS_BANDS[Math.max(0, Math.min(MGRS_BANDS.length - 1, idx))];
  }

  function getUtmZone(lat, lon) {
    lon = normLon(lon);
    let zone = Math.floor((lon + 180) / 6) + 1;
    // Norway special zone
    if (lat >= 56.0 && lat < 64.0 && lon >= 3.0 && lon < 12.0) {
      zone = 32;
    }
    // Svalbard special zones
    if (lat >= 72.0 && lat < 84.0) {
      if (lon >= 0.0 && lon < 9.0) zone = 31;
      else if (lon >= 9.0 && lon < 21.0) zone = 33;
      else if (lon >= 21.0 && lon < 33.0) zone = 35;
      else if (lon >= 33.0 && lon < 42.0) zone = 37;
    }
    return zone;
  }

  /**
   * Convert WGS84 Lat/Lon (DD) to UTM
   */
  function latLonToUtm(lat, lon, forceZone) {
    if (!isFinite(lat) || !isFinite(lon)) throw new Error('Geçersiz koordinat.');
    if (lat < -80 || lat > 84) {
      throw new Error('UTM yalnızca 80°S ile 84°N enlemleri arasında tanımlıdır.');
    }
    lon = normLon(lon);
    const zone = forceZone || getUtmZone(lat, lon);
    const band = getLatitudeBand(lat);
    const hemisphere = lat >= 0 ? 'N' : 'S';

    const latRad = lat * DEG2RAD;
    const lonRad = lon * DEG2RAD;
    const lonOrigin = ((zone - 1) * 6 - 180 + 3) * DEG2RAD;

    const sinLat = Math.sin(latRad);
    const cosLat = Math.cos(latRad);
    const tanLat = Math.tan(latRad);

    const N = WGS84_A / Math.sqrt(1 - WGS84_E2 * sinLat * sinLat);
    const T = tanLat * tanLat;
    const C = WGS84_EP2 * cosLat * cosLat;
    const A = cosLat * (lonRad - lonOrigin);

    const e2 = WGS84_E2;
    const e4 = e2 * e2;
    const e6 = e4 * e2;

    const M = WGS84_A * (
      (1 - e2 / 4 - 3 * e4 / 64 - 5 * e6 / 256) * latRad -
      (3 * e2 / 8 + 3 * e4 / 32 + 45 * e6 / 1024) * Math.sin(2 * latRad) +
      (15 * e4 / 256 + 45 * e6 / 1024) * Math.sin(4 * latRad) -
      (35 * e6 / 3072) * Math.sin(6 * latRad)
    );

    const easting = UTM_K0 * N * (
      A +
      (1 - T + C) * Math.pow(A, 3) / 6 +
      (5 - 18 * T + T * T + 72 * C - 58 * WGS84_EP2) * Math.pow(A, 5) / 120
    ) + 500000.0;

    let northing = UTM_K0 * (
      M + N * tanLat * (
        A * A / 2 +
        (5 - T + 9 * C + 4 * C * C) * Math.pow(A, 4) / 24 +
        (61 - 58 * T + T * T + 600 * C - 330 * WGS84_EP2) * Math.pow(A, 6) / 720
      )
    );

    if (lat < 0) {
      northing += 10000000.0;
    }

    // Grid convergence angle (degrees)
    const convergence = Math.atan(Math.tan(lonRad - lonOrigin) * sinLat) * RAD2DEG;

    return {
      zone,
      band,
      hemisphere,
      easting,
      northing,
      convergence,
      formatted: `${zone}${band} ${Math.round(easting)}E ${Math.round(northing)}N`,
      formattedExact: `${zone}${band} ${easting.toFixed(2)}E ${northing.toFixed(2)}N`,
      formattedHemi: `${zone}${hemisphere} ${easting.toFixed(2)} ${northing.toFixed(2)}`
    };
  }

  /**
   * Convert UTM to WGS84 Lat/Lon (DD)
   * bandOrHemi: 'C'..'X', 'N', 'S', 'NORTH', 'SOUTH'
   */
  function utmToLatLon(zone, easting, northing, bandOrHemi) {
    if (!Number.isInteger(zone) || zone < 1 || zone > 60) {
      throw new Error('UTM zone 1 ile 60 arasında olmalıdır.');
    }
    if (!isFinite(easting) || !isFinite(northing)) {
      throw new Error('Geçersiz UTM Easting/Northing değeri.');
    }
    if (easting < 100000 || easting > 900000) {
      throw new Error('UTM Easting 100.000–900.000 aralığında olmalıdır.');
    }
    if (northing < 0 || northing > 10000000) {
      throw new Error('UTM Northing 0–10.000.000 aralığında olmalıdır.');
    }

    const token = String(bandOrHemi || 'N').trim().toUpperCase();
    let isSouth = false;
    let note = null;

    if (token === 'SOUTH' || token === 'GÜNEY' || token === 'GUNEY') {
      isSouth = true;
    } else if (token === 'NORTH' || token === 'KUZEY') {
      isSouth = false;
    } else if (token.length === 1 && MGRS_BANDS.includes(token)) {
      if (token === 'S') {
        // S is both MGRS Band S (32°N–40°N, e.g. Turkey) and Hemisphere South.
        // In Band S (North), Northing is ~3,540,000–4,430,000m.
        // In Southern Hemisphere, Northing is typically > 5,000,000m (equator=10M) unless far south (< -45°S).
        if (northing > 5000000) {
          isSouth = true;
          note = 'S harfi yüksek Northing nedeniyle Güney yarımküre olarak yorumlandı.';
        } else {
          isSouth = false;
          note = 'S harfi MGRS 32°–40°N enlem bandı olarak yorumlandı (Güney yarımküre için "South" yazın).';
        }
      } else {
        isSouth = token < 'N';
      }
    } else {
      throw new Error(`Geçersiz UTM band/yarımküre harfi: ${bandOrHemi}`);
    }

    const x = easting - 500000.0;
    const y = isSouth ? northing - 10000000.0 : northing;

    const e2 = WGS84_E2;
    const e4 = e2 * e2;
    const e6 = e4 * e2;
    const e1 = (1 - Math.sqrt(1 - e2)) / (1 + Math.sqrt(1 - e2));

    const M = y / UTM_K0;
    const mu = M / (WGS84_A * (1 - e2 / 4 - 3 * e4 / 64 - 5 * e6 / 256));

    const phi1 = mu +
      (3 * e1 / 2 - 27 * Math.pow(e1, 3) / 32) * Math.sin(2 * mu) +
      (21 * e1 * e1 / 16 - 55 * Math.pow(e1, 4) / 32) * Math.sin(4 * mu) +
      (151 * Math.pow(e1, 3) / 96) * Math.sin(6 * mu) +
      (1097 * Math.pow(e1, 4) / 512) * Math.sin(8 * mu);

    const sinPhi1 = Math.sin(phi1);
    const cosPhi1 = Math.cos(phi1);
    const tanPhi1 = Math.tan(phi1);

    const N1 = WGS84_A / Math.sqrt(1 - e2 * sinPhi1 * sinPhi1);
    const T1 = tanPhi1 * tanPhi1;
    const C1 = WGS84_EP2 * cosPhi1 * cosPhi1;
    const R1 = WGS84_A * (1 - e2) / Math.pow(1 - e2 * sinPhi1 * sinPhi1, 1.5);
    const D = x / (N1 * UTM_K0);

    let latRad = phi1 - (N1 * tanPhi1 / R1) * (
      D * D / 2 -
      (5 + 3 * T1 + 10 * C1 - 4 * C1 * C1 - 9 * WGS84_EP2) * Math.pow(D, 4) / 24 +
      (61 + 90 * T1 + 298 * C1 + 45 * T1 * T1 - 252 * WGS84_EP2 - 3 * C1 * C1) * Math.pow(D, 6) / 720
    );

    const lonOrigin = ((zone - 1) * 6 - 180 + 3) * DEG2RAD;
    let lonRad = lonOrigin + (
      D -
      (1 + 2 * T1 + C1) * Math.pow(D, 3) / 6 +
      (5 - 2 * C1 + 28 * T1 - 3 * C1 * C1 + 8 * WGS84_EP2 + 24 * T1 * T1) * Math.pow(D, 5) / 120
    ) / cosPhi1;

    return {
      lat: clampLat(latRad * RAD2DEG),
      lon: normLon(lonRad * RAD2DEG),
      note
    };
  }

  /**
   * Convert WGS84 Lat/Lon to MGRS
   * precision: 1..5 (5 = 1 meter)
   */
  function latLonToMgrs(lat, lon, precision) {
    const prec = Math.max(1, Math.min(5, precision || 5));
    const utm = latLonToUtm(lat, lon);
    const colSet = MGRS_COL_SETS[(utm.zone - 1) % 3];
    const rowSet = MGRS_ROW_SETS[(utm.zone - 1) % 2];

    const colIdx = Math.floor(utm.easting / 100000) - 1;
    const rowIdx = Math.floor(utm.northing / 100000) % 20;

    if (colIdx < 0 || colIdx >= colSet.length) {
      throw new Error('MGRS 100km grid sütunu hesaplanamadı.');
    }

    const colLetter = colSet[colIdx];
    const rowLetter = rowSet[rowIdx];

    const eRem = Math.floor(utm.easting % 100000);
    const nRem = Math.floor(utm.northing % 100000);

    const div = Math.pow(10, 5 - prec);
    const eStr = String(Math.floor(eRem / div)).padStart(prec, '0');
    const nStr = String(Math.floor(nRem / div)).padStart(prec, '0');

    return {
      gzd: `${utm.zone}${utm.band}`,
      square: `${colLetter}${rowLetter}`,
      easting: eStr,
      northing: nStr,
      precision: prec,
      formatted: `${utm.zone}${utm.band} ${colLetter}${rowLetter} ${eStr} ${nStr}`,
      compact: `${utm.zone}${utm.band}${colLetter}${rowLetter}${eStr}${nStr}`
    };
  }

  /**
   * Convert MGRS string to WGS84 Lat/Lon (center of grid cell)
   */
  function mgrsToLatLon(mgrsStr) {
    const clean = String(mgrsStr).toUpperCase().replace(/\s+/g, '');
    const m = clean.match(/^(\d{1,2})([C-HJ-NP-X])([A-HJ-NP-Z])([A-HJ-NP-V])(\d{2,10})?$/);
    if (!m) throw new Error('Geçersiz MGRS formatı.');

    const zone = parseInt(m[1], 10);
    const band = m[2];
    const colLetter = m[3];
    const rowLetter = m[4];
    const digits = m[5] || '';

    if (zone < 1 || zone > 60) throw new Error('MGRS zone 1-60 arası olmalıdır.');
    if (digits.length % 2 !== 0) throw new Error('MGRS sayısal bölümü çift haneli olmalıdır.');

    const colSet = MGRS_COL_SETS[(zone - 1) % 3];
    const rowSet = MGRS_ROW_SETS[(zone - 1) % 2];

    const colIdx = colSet.indexOf(colLetter);
    const rowIdx = rowSet.indexOf(rowLetter);
    if (colIdx < 0 || rowIdx < 0) {
      throw new Error(`Geçersiz MGRS 100km grid karesi (${colLetter}${rowLetter}) Zone ${zone} için.`);
    }

    const half = digits.length / 2;
    const scale = Math.pow(10, 5 - half);
    const ePart = half > 0 ? parseInt(digits.slice(0, half), 10) * scale + scale / 2 : 50000;
    const nPart = half > 0 ? parseInt(digits.slice(half), 10) * scale + scale / 2 : 50000;

    const easting = (colIdx + 1) * 100000 + ePart;

    const minN = BAND_MIN_NORTHING[band];
    const rowBase = rowIdx * 100000;
    let northing = rowBase + nPart;
    while (northing < minN) {
      northing += 2000000;
    }

    const isSouth = band < 'N';
    return utmToLatLon(zone, easting, northing, isSouth ? 'SOUTH' : 'NORTH');
  }

  /**
   * Format DD -> DMS & DDM
   */
  function ddToDmsParts(val, isLat) {
    const hemi = isLat ? (val >= 0 ? 'N' : 'S') : (val >= 0 ? 'E' : 'W');
    const abs = Math.abs(val);
    let d = Math.floor(abs);
    const minFloat = (abs - d) * 60;
    let m = Math.floor(minFloat);
    let s = (minFloat - m) * 60;
    if (s >= 59.995) {
      s = 0;
      m += 1;
      if (m >= 60) {
        m = 0;
        d += 1;
      }
    }
    return { d, m, s, hemi, minFloat };
  }

  function formatAll(lat, lon) {
    lat = clampLat(lat);
    lon = normLon(lon);
    const latP = ddToDmsParts(lat, true);
    const lonP = ddToDmsParts(lon, false);

    let utm = null;
    let mgrs = null;
    let utmError = null;
    try {
      utm = latLonToUtm(lat, lon);
      mgrs = latLonToMgrs(lat, lon, 5);
    } catch (e) {
      utmError = e.message;
    }

    return {
      lat,
      lon,
      dd: `${lat.toFixed(6)}, ${lon.toFixed(6)}`,
      ddSigned: `${Math.abs(lat).toFixed(6)}° ${latP.hemi}, ${Math.abs(lon).toFixed(6)}° ${lonP.hemi}`,
      dms: `${latP.d}° ${String(latP.m).padStart(2, '0')}' ${latP.s.toFixed(2).padStart(5, '0')}" ${latP.hemi}, ${lonP.d}° ${String(lonP.m).padStart(2, '0')}' ${lonP.s.toFixed(2).padStart(5, '0')}" ${lonP.hemi}`,
      ddm: `${latP.d}° ${latP.minFloat.toFixed(4).padStart(7, '0')}' ${latP.hemi}, ${lonP.d}° ${lonP.minFloat.toFixed(4).padStart(7, '0')}' ${lonP.hemi}`,
      utm,
      mgrs,
      utmError
    };
  }

  function mapDir(ch) {
    const c = String(ch || '').toUpperCase();
    if (c === 'N' || c === 'K') return 'N';
    if (c === 'S' || c === 'G') return 'S';
    if (c === 'E' || c === 'D') return 'E';
    if (c === 'W' || c === 'B') return 'W';
    return '';
  }

  /**
   * Smart coordinate parser: detects MGRS, UTM (with or without zone), DMS, DDM, DD automatically
   * options: { defaultZone?: number, defaultHemisphere?: 'N'|'S' }
   */
  function parseCoordinate(input, options = {}) {
    if (!input || typeof input !== 'string') return null;
    const defaultZone = Number.isInteger(options.defaultZone) ? options.defaultZone : 36;
    const defaultHemi = (options.defaultHemisphere === 'S') ? 'S' : 'N';

    let s = input
      .trim()
      .replace(/[“”″]/g, '"')
      .replace(/[‘’′`]/g, "'")
      .replace(/[º˚]/g, '°')
      .replace(/\b(?:lat(?:itude)?|enlem|lon(?:gitude)?|lng|boylam|easting|northing|utm)\s*[:=]?\s*/gi, ' ')
      .replace(/\s+/g, ' ')
      .trim();

    if (!s) return null;

    // 1) Try MGRS: e.g. "36S VK 88565 19555" or "36SVK8856519555"
    const mgrsMatch = s.toUpperCase().match(/\b(\d{1,2})\s*([C-HJ-NP-X])\s*([A-HJ-NP-Z])([A-HJ-NP-V])\s*(\d{1,5})\s*(\d{1,5})\b/) ||
      s.toUpperCase().match(/\b(\d{1,2})([C-HJ-NP-X])([A-HJ-NP-Z])([A-HJ-NP-V])(\d{2,10})\b/);
    if (mgrsMatch) {
      try {
        const joined = mgrsMatch.length === 7
          ? `${mgrsMatch[1]}${mgrsMatch[2]}${mgrsMatch[3]}${mgrsMatch[4]}${mgrsMatch[5]}${mgrsMatch[6]}`
          : `${mgrsMatch[1]}${mgrsMatch[2]}${mgrsMatch[3]}${mgrsMatch[4]}${mgrsMatch[5]}`;
        const res = mgrsToLatLon(joined);
        return { lat: res.lat, lon: res.lon, detectedFormat: 'MGRS', raw: mgrsMatch[0], note: res.note };
      } catch (_) {}
    }

    // 2a) Try UTM with Zone + Band/Hemisphere: "36S 488565 4419555", "36T 488565.2E, 4419555.8N"
    const utmRe = /\b(\d{1,2})\s*([C-HJ-NP-X]|NORTH|SOUTH|KUZEY|GÜNEY|GUNEY)\s*[,;:\s/-]+\s*[EX]?\s*[:=]?\s*(\d{6}(?:\.\d+)?)\s*E?\s*[,;:\s/-]+\s*[NY]?\s*[:=]?\s*(\d{6,7}(?:\.\d+)?)\s*N?\b/i;
    const utmMatch = s.match(utmRe);
    if (utmMatch) {
      const zone = parseInt(utmMatch[1], 10);
      const band = utmMatch[2];
      const easting = parseFloat(utmMatch[3]);
      const northing = parseFloat(utmMatch[4]);
      if (zone >= 1 && zone <= 60) {
        try {
          const res = utmToLatLon(zone, easting, northing, band);
          return { lat: res.lat, lon: res.lon, detectedFormat: 'UTM', raw: utmMatch[0], note: res.note };
        } catch (_) {}
      }
    }

    // 2b) Try UTM with numeric Zone only (no band letter): "36 546715 4160461" or "36, 546715, 4160461"
    const utmZoneOnlyRe = /\b(?:Z(?:ONE)?)?\s*(\d{1,2})\s*[,;:\s/-]+\s*(\d{6}(?:\.\d+)?)\s*E?\s*[,;:\s/-]+\s*(\d{6,7}(?:\.\d+)?)\s*N?\b/i;
    const utmZoneOnly = s.match(utmZoneOnlyRe);
    if (utmZoneOnly) {
      const zone = parseInt(utmZoneOnly[1], 10);
      const easting = parseFloat(utmZoneOnly[2]);
      const northing = parseFloat(utmZoneOnly[3]);
      if (zone >= 1 && zone <= 60 && easting >= 100000 && easting <= 900000 && northing >= 0 && northing <= 10000000) {
        try {
          const res = utmToLatLon(zone, easting, northing, defaultHemi === 'S' ? 'SOUTH' : 'NORTH');
          return {
            lat: res.lat, lon: res.lon, detectedFormat: 'UTM', raw: utmZoneOnly[0],
            note: `Band harfi verilmedi — Zone ${zone}${defaultHemi} olarak yorumlandı.`
          };
        } catch (_) {}
      }
    }

    // 2c) Try Zoneless UTM pair: "546715, 4160461" or "E:546715 N:4160461" or "4160461, 546715"
    const utmBareRe = /\b([ENXY])?\s*[:=]?\s*(\d{6,7}(?:\.\d+)?)\s*([EN])?\s*[,;:\s/]+\s*([ENXY])?\s*[:=]?\s*(\d{6,7}(?:\.\d+)?)\s*([EN])?\b/i;
    const utmBare = s.match(utmBareRe);
    if (utmBare) {
      const tag1 = (utmBare[1] || utmBare[3] || '').toUpperCase();
      const tag2 = (utmBare[4] || utmBare[6] || '').toUpperCase();
      const n1 = parseFloat(utmBare[2]);
      const n2 = parseFloat(utmBare[5]);
      let easting = n1, northing = n2;
      if ((tag1 === 'N' || tag1 === 'Y') && (tag2 === 'E' || tag2 === 'X')) {
        easting = n2; northing = n1;
      } else if (!tag1 && !tag2 && n1 > 900000 && n2 >= 100000 && n2 <= 900000) {
        // Auto-swap when Northing (7 digits) is given before Easting (6 digits)
        easting = n2; northing = n1;
      }
      if (easting >= 100000 && easting <= 900000 && northing >= 0 && northing <= 10000000) {
        try {
          const res = utmToLatLon(defaultZone, easting, northing, defaultHemi === 'S' ? 'SOUTH' : 'NORTH');
          return {
            lat: res.lat,
            lon: res.lon,
            detectedFormat: 'UTM',
            raw: utmBare[0],
            zoneAssumed: true,
            assumedZone: defaultZone,
            assumedHemi: defaultHemi,
            utmRaw: { easting, northing },
            note: `UTM Zone belirtilmedi — varsayılan Zone ${defaultZone}${defaultHemi} kullanıldı. Farklı bir dilim için aşağıdan zone seçin.`
          };
        } catch (_) {}
      }
    }

    // 3) Try DMS: 39°55'31.8"N 32°51'58.3"E (supports Turkish K/G/D/B as well)
    const dmsSingle = /([NSEWKGDB])?\s*(\d{1,3})\s*[°d]\s*(\d{1,2})\s*['m]\s*(\d{1,2}(?:[.,]\d+)?)\s*(?:"|''|s)?\s*([NSEWKGDB])?/gi;
    const dmsMatches = [...s.matchAll(dmsSingle)];
    if (dmsMatches.length >= 2) {
      const p1 = dmsMatches[0];
      const p2 = dmsMatches[1];
      const val1 = parseInt(p1[2], 10) + parseInt(p1[3], 10) / 60 + parseFloat(p1[4].replace(',', '.')) / 3600;
      const val2 = parseInt(p2[2], 10) + parseInt(p2[3], 10) / 60 + parseFloat(p2[4].replace(',', '.')) / 3600;
      const h1 = mapDir(p1[1] || p1[5]);
      const h2 = mapDir(p2[1] || p2[5]);
      const signed1 = (h1 === 'S' || h1 === 'W') ? -val1 : val1;
      const signed2 = (h2 === 'S' || h2 === 'W') ? -val2 : val2;
      let lat = signed1, lon = signed2;
      if ((h1 === 'E' || h1 === 'W') && (h2 === 'N' || h2 === 'S')) {
        lat = signed2; lon = signed1;
      }
      if (Math.abs(lat) <= 90 && Math.abs(lon) <= 180) {
        return { lat, lon, detectedFormat: 'DMS', raw: `${p1[0]} ${p2[0]}`, note: null };
      }
    }

    // 4) Try DDM: 39°55.530'N 32°51.972'E
    const ddmSingle = /([NSEWKGDB])?\s*(\d{1,3})\s*[°d]\s*(\d{1,2}(?:[.,]\d+)?)\s*['m]?\s*([NSEWKGDB])?/gi;
    const ddmMatches = [...s.matchAll(ddmSingle)].filter(m => m[0].includes('°') || m[0].includes("'"));
    if (ddmMatches.length >= 2) {
      const p1 = ddmMatches[0];
      const p2 = ddmMatches[1];
      const val1 = parseInt(p1[2], 10) + parseFloat(p1[3].replace(',', '.')) / 60;
      const val2 = parseInt(p2[2], 10) + parseFloat(p2[3].replace(',', '.')) / 60;
      const h1 = mapDir(p1[1] || p1[4]);
      const h2 = mapDir(p2[1] || p2[4]);
      const signed1 = (h1 === 'S' || h1 === 'W') ? -val1 : val1;
      const signed2 = (h2 === 'S' || h2 === 'W') ? -val2 : val2;
      let lat = signed1, lon = signed2;
      if ((h1 === 'E' || h1 === 'W') && (h2 === 'N' || h2 === 'S')) {
        lat = signed2; lon = signed1;
      }
      if (Math.abs(lat) <= 90 && Math.abs(lon) <= 180) {
        return { lat, lon, detectedFormat: 'DDM', raw: `${p1[0]} ${p2[0]}`, note: null };
      }
    }

    // 5a) Try DD with at least one decimal or direction letter (must not attach to a word like "guney-2")
    const ddDecRe = /(?<![a-zA-ZçğıöşüÇĞİÖŞÜ\d])([NSEWKGDB])?\s*([+-]?\d{1,3}\.\d+)\s*°?\s*([NSEWKGDB])?\s*[,;/|·.\s]+\s*([NSEWKGDB])?\s*([+-]?\d{1,3}\.\d+)\s*°?\s*([NSEWKGDB])?(?![a-zA-ZçğıöşüÇĞİÖŞÜ\d])/i;
    const ddDec = s.match(ddDecRe);
    if (ddDec) {
      let v1 = parseFloat(ddDec[2]);
      let v2 = parseFloat(ddDec[5]);
      const h1 = mapDir(ddDec[1] || ddDec[3]);
      const h2 = mapDir(ddDec[4] || ddDec[6]);
      if (h1 === 'S' || h1 === 'W') v1 = -Math.abs(v1);
      if (h2 === 'S' || h2 === 'W') v2 = -Math.abs(v2);
      let lat = v1, lon = v2;
      if ((h1 === 'E' || h1 === 'W') && (h2 === 'N' || h2 === 'S')) {
        lat = v2; lon = v1;
      }
      if (Math.abs(lat) <= 90 && Math.abs(lon) <= 180) {
        return { lat, lon, detectedFormat: 'DD', raw: ddDec[0], note: null };
      }
    }

    // 5b) Try DD with Turkish comma decimals: "39,9255 32,8662" or "37,594058 N, 33,525767 E"
    const ddCommaRe = /(?<![a-zA-ZçğıöşüÇĞİÖŞÜ\d])([NSEWKGDB])?\s*([+-]?\d{1,3},\d+)\s*°?\s*([NSEWKGDB])?\s*[,;/|·\s]+\s*([NSEWKGDB])?\s*([+-]?\d{1,3},\d+)\s*°?\s*([NSEWKGDB])?(?![a-zA-ZçğıöşüÇĞİÖŞÜ\d])/i;
    const ddComma = s.match(ddCommaRe);
    if (ddComma) {
      let v1 = parseFloat(ddComma[2].replace(',', '.'));
      let v2 = parseFloat(ddComma[5].replace(',', '.'));
      const h1 = mapDir(ddComma[1] || ddComma[3]);
      const h2 = mapDir(ddComma[4] || ddComma[6]);
      if (h1 === 'S' || h1 === 'W') v1 = -Math.abs(v1);
      if (h2 === 'S' || h2 === 'W') v2 = -Math.abs(v2);
      let lat = v1, lon = v2;
      if ((h1 === 'E' || h1 === 'W') && (h2 === 'N' || h2 === 'S')) {
        lat = v2; lon = v1;
      }
      if (Math.abs(lat) <= 90 && Math.abs(lon) <= 180) {
        return { lat, lon, detectedFormat: 'DD', raw: ddComma[0], note: null };
      }
    }

    // 5c) Try integer DD pair only for direct manual input (disabled in strictOcr) and require space after comma or explicit direction letters
    if (!options.strictOcr) {
      const ddIntRe = /(?<![a-zA-ZçğıöşüÇĞİÖŞÜ\d-])([NSEWKGDB])?\s*([+-]?\d{1,3})\s*°?\s*([NSEWKGDB])?\s*(?:[,;/]\s+|\s+)\s*([NSEWKGDB])?\s*([+-]?\d{1,3})\s*°?\s*([NSEWKGDB])?(?![a-zA-ZçğıöşüÇĞİÖŞÜ\d.,%])/i;
      const ddInt = s.match(ddIntRe);
      if (ddInt && (/[,;/]/.test(ddInt[0]) || ddInt[1] || ddInt[3] || ddInt[4] || ddInt[6])) {
        let v1 = parseFloat(ddInt[2]);
        let v2 = parseFloat(ddInt[5]);
        const h1 = mapDir(ddInt[1] || ddInt[3]);
        const h2 = mapDir(ddInt[4] || ddInt[6]);
        if (h1 === 'S' || h1 === 'W') v1 = -Math.abs(v1);
        if (h2 === 'S' || h2 === 'W') v2 = -Math.abs(v2);
        let lat = v1, lon = v2;
        if ((h1 === 'E' || h1 === 'W') && (h2 === 'N' || h2 === 'S')) {
          lat = v2; lon = v1;
        }
        if (Math.abs(lat) <= 90 && Math.abs(lon) <= 180) {
          return { lat, lon, detectedFormat: 'DD', raw: ddInt[0], note: null };
        }
      }
    }

    return null;
  }

  function scoreCandidate(cand) {
    if (!cand) return 0;
    const raw = String(cand.raw || '');
    if (cand.detectedFormat === 'MGRS') return 100;
    if (cand.detectedFormat === 'UTM') return cand.zoneAssumed ? 75 : 95;
    if (cand.detectedFormat === 'DMS' || cand.detectedFormat === 'DDM') return 90;
    if (cand.detectedFormat === 'DD') {
      let score = 50;
      if (/[NSEWKGDB]/i.test(raw)) score += 25;
      if (/\d[.,]\d{4,}/.test(raw)) score += 20;
      else if (/\d[.,]\d{2,}/.test(raw)) score += 8;
      return score;
    }
    return 10;
  }

  /**
   * Extract all coordinate candidates from noisy OCR / multi-line text (ranked by confidence)
   */
  function extractAllCoordinates(text, options = {}) {
    if (!text) return [];
    const results = [];
    const seen = new Set();
    const ocrOpts = { ...options, strictOcr: true };

    const lines = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    const chunks = [...lines, text.replace(/\r?\n/g, ' ')];

    for (const chunk of chunks) {
      const variants = [chunk];
      const repaired = chunk
        .replace(/[—–_=|~{}©®]+/g, ' ')
        .replace(/(?<=\d)[OoQ]|[OoQ](?=\d)/g, '0')
        .replace(/(?<=\d)[lI]|[lI](?=\d)/g, '1')
        .replace(/(?<=\d)B(?=\d)/g, '8')
        .replace(/(?<=\d)S(?=\d)/g, '5')
        .replace(/(?<=\d)Z(?=\d)/g, '2')
        .replace(/(\d)\s*\.\s*(\d)/g, '$1.$2')
        .replace(/(\d{1,3}),(\d{4,8})/g, '$1.$2')
        .replace(/([NSEW])\.(?=\s*\d)/gi, '$1,');
      if (repaired !== chunk) variants.push(repaired);

      for (const v of variants) {
        const parsed = parseCoordinate(v, ocrOpts);
        if (parsed) {
          const key = `${parsed.lat.toFixed(5)},${parsed.lon.toFixed(5)}`;
          if (!seen.has(key)) {
            seen.add(key);
            parsed._score = scoreCandidate(parsed);
            results.push(parsed);
          }
        }
      }
    }
    return results.sort((a, b) => (b._score || 0) - (a._score || 0));
  }

  /**
   * Inverse Vincenty on WGS84: distance (m), initial bearing (deg & 6400 NATO mil), back bearing
   */
  function distanceAndBearing(lat1, lon1, lat2, lon2) {
    const phi1 = lat1 * DEG2RAD;
    const phi2 = lat2 * DEG2RAD;
    const L = (lon2 - lon1) * DEG2RAD;

    const U1 = Math.atan((1 - WGS84_F) * Math.tan(phi1));
    const U2 = Math.atan((1 - WGS84_F) * Math.tan(phi2));
    const sinU1 = Math.sin(U1), cosU1 = Math.cos(U1);
    const sinU2 = Math.sin(U2), cosU2 = Math.cos(U2);

    let lam = L;
    let lamP, iter = 0;
    let sinSigma, cosSigma, sigma, sinAlpha, cos2Alpha, cos2SigmaM;

    do {
      const sinLam = Math.sin(lam), cosLam = Math.cos(lam);
      sinSigma = Math.sqrt(
        Math.pow(cosU2 * sinLam, 2) +
        Math.pow(cosU1 * sinU2 - sinU1 * cosU2 * cosLam, 2)
      );
      if (sinSigma === 0) {
        return {
          distanceM: 0, distanceKm: 0,
          eastM: 0, northM: 0,
          gridEastM: 0, gridNorthM: 0, sameUtmZone: true, gridZone: null,
          bearingDeg: 0, backBearingDeg: 0, bearingMil: 0, backBearingMil: 0
        };
      }
      cosSigma = sinU1 * sinU2 + cosU1 * cosU2 * cosLam;
      sigma = Math.atan2(sinSigma, cosSigma);
      sinAlpha = cosU1 * cosU2 * sinLam / sinSigma;
      cos2Alpha = 1 - sinAlpha * sinAlpha;
      cos2SigmaM = cos2Alpha === 0 ? 0 : cosSigma - 2 * sinU1 * sinU2 / cos2Alpha;
      const C = (WGS84_F / 16) * cos2Alpha * (4 + WGS84_F * (4 - 3 * cos2Alpha));
      lamP = lam;
      lam = L + (1 - C) * WGS84_F * sinAlpha * (
        sigma + C * sinSigma * (cos2SigmaM + C * cosSigma * (-1 + 2 * cos2SigmaM * cos2SigmaM))
      );
    } while (Math.abs(lam - lamP) > 1e-12 && ++iter < 100);

    const uSq = cos2Alpha * (WGS84_A * WGS84_A - WGS84_B * WGS84_B) / (WGS84_B * WGS84_B);
    const A = 1 + uSq / 16384 * (4096 + uSq * (-768 + uSq * (320 - 175 * uSq)));
    const B = uSq / 1024 * (256 + uSq * (-128 + uSq * (74 - 47 * uSq)));
    const dSigma = B * sinSigma * (
      cos2SigmaM + B / 4 * (
        cosSigma * (-1 + 2 * cos2SigmaM * cos2SigmaM) -
        B / 6 * cos2SigmaM * (-3 + 4 * sinSigma * sinSigma) * (-3 + 4 * cos2SigmaM * cos2SigmaM)
      )
    );

    const distanceM = WGS84_B * A * (sigma - dSigma);
    const fwdAz = Math.atan2(cosU2 * Math.sin(lam), cosU1 * sinU2 - sinU1 * cosU2 * Math.cos(lam));
    const revAz = Math.atan2(cosU1 * Math.sin(lam), -sinU1 * cosU2 + cosU1 * sinU2 * Math.cos(lam));

    const bearingDeg = ((fwdAz * RAD2DEG) + 360) % 360;
    const backBearingDeg = ((revAz * RAD2DEG) + 180 + 360) % 360;

    // Local geodesic East / North components (True North reference from P1)
    const eastM = distanceM * Math.sin(fwdAz);
    const northM = distanceM * Math.cos(fwdAz);

    // UTM Grid East / North delta (projected into P1's UTM zone)
    let gridEastM = null, gridNorthM = null, sameUtmZone = false, gridZone = null;
    try {
      const u1 = latLonToUtm(lat1, lon1);
      const u2Native = latLonToUtm(lat2, lon2);
      sameUtmZone = (u1.zone === u2Native.zone && u1.hemisphere === u2Native.hemisphere);
      const u2InZ1 = sameUtmZone ? u2Native : latLonToUtm(lat2, lon2, u1.zone);
      gridEastM = u2InZ1.easting - u1.easting;
      gridNorthM = u2InZ1.northing - u1.northing;
      gridZone = `${u1.zone}${u1.band}`;
    } catch (_) {}

    return {
      distanceM,
      distanceKm: distanceM / 1000,
      eastM,
      northM,
      gridEastM,
      gridNorthM,
      sameUtmZone,
      gridZone,
      bearingDeg,
      backBearingDeg,
      bearingMil: (bearingDeg / 360) * 6400,
      backBearingMil: (backBearingDeg / 360) * 6400
    };
  }

  /**
   * Direct Vincenty on WGS84: starting point + bearing (deg) + distance (m) -> target point
   */
  function destinationPoint(lat1, lon1, bearingDeg, distanceM) {
    const phi1 = lat1 * DEG2RAD;
    const lam1 = lon1 * DEG2RAD;
    const alpha1 = bearingDeg * DEG2RAD;
    const sinA1 = Math.sin(alpha1), cosA1 = Math.cos(alpha1);

    const tanU1 = (1 - WGS84_F) * Math.tan(phi1);
    const cosU1 = 1 / Math.sqrt(1 + tanU1 * tanU1);
    const sinU1 = tanU1 * cosU1;

    const sigma1 = Math.atan2(tanU1, cosA1);
    const sinA = cosU1 * sinA1;
    const cos2A = 1 - sinA * sinA;
    const uSq = cos2A * (WGS84_A * WGS84_A - WGS84_B * WGS84_B) / (WGS84_B * WGS84_B);
    const A = 1 + uSq / 16384 * (4096 + uSq * (-768 + uSq * (320 - 175 * uSq)));
    const B = uSq / 1024 * (256 + uSq * (-128 + uSq * (74 - 47 * uSq)));

    let sigma = distanceM / (WGS84_B * A);
    let sigmaP, cos2SigmaM, sinSigma, cosSigma, iter = 0;
    do {
      cos2SigmaM = Math.cos(2 * sigma1 + sigma);
      sinSigma = Math.sin(sigma);
      cosSigma = Math.cos(sigma);
      const dSigma = B * sinSigma * (
        cos2SigmaM + B / 4 * (
          cosSigma * (-1 + 2 * cos2SigmaM * cos2SigmaM) -
          B / 6 * cos2SigmaM * (-3 + 4 * sinSigma * sinSigma) * (-3 + 4 * cos2SigmaM * cos2SigmaM)
        )
      );
      sigmaP = sigma;
      sigma = distanceM / (WGS84_B * A) + dSigma;
    } while (Math.abs(sigma - sigmaP) > 1e-12 && ++iter < 100);

    const tmp = sinU1 * sinSigma - cosU1 * cosSigma * cosA1;
    const phi2 = Math.atan2(
      sinU1 * cosSigma + cosU1 * sinSigma * cosA1,
      (1 - WGS84_F) * Math.sqrt(sinA * sinA + tmp * tmp)
    );
    const lam = Math.atan2(sinSigma * sinA1, cosU1 * cosSigma - sinU1 * sinSigma * cosA1);
    const C = (WGS84_F / 16) * cos2A * (4 + WGS84_F * (4 - 3 * cos2A));
    const L = lam - (1 - C) * WGS84_F * sinA * (
      sigma + C * sinSigma * (cos2SigmaM + C * cosSigma * (-1 + 2 * cos2SigmaM * cos2SigmaM))
    );

    return {
      lat: clampLat(phi2 * RAD2DEG),
      lon: normLon((lam1 + L) * RAD2DEG)
    };
  }

  /**
   * Safe recursive-descent math expression evaluator (no eval / no Function)
   */
  function evalSafeMath(expr) {
    const src = String(expr).replace(/,/g, '.').replace(/\s+/g, '');
    if (!src) throw new Error('Boş matematik ifadesi.');
    let pos = 0;

    function peek() { return src[pos]; }
    function consume() { return src[pos++]; }

    function parseExpr() {
      let left = parseTerm();
      while (peek() === '+' || peek() === '-') {
        const op = consume();
        const right = parseTerm();
        left = op === '+' ? left + right : left - right;
      }
      return left;
    }

    function parseTerm() {
      let left = parsePower();
      while (peek() === '*' || peek() === '/' || peek() === '%') {
        const op = consume();
        const right = parsePower();
        if (op === '*') left *= right;
        else if (op === '/') {
          if (right === 0) throw new Error('Sıfıra bölme hatası.');
          left /= right;
        } else {
          left %= right;
        }
      }
      return left;
    }

    function parsePower() {
      let base = parseUnary();
      if (peek() === '^') {
        consume();
        const exp = parsePower();
        base = Math.pow(base, exp);
      }
      return base;
    }

    function parseUnary() {
      if (peek() === '+') { consume(); return parseUnary(); }
      if (peek() === '-') { consume(); return -parseUnary(); }
      return parsePrimary();
    }

    function parsePrimary() {
      if (peek() === '(') {
        consume();
        const val = parseExpr();
        if (consume() !== ')') throw new Error('Kapanmamış parantez.');
        return val;
      }
      // Number
      const numMatch = src.slice(pos).match(/^(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/);
      if (numMatch) {
        pos += numMatch[0].length;
        return parseFloat(numMatch[0]);
      }
      // Identifier (constants or functions, may include digits like deg2mil/mil2deg)
      const idMatch = src.slice(pos).match(/^[a-zA-Z_][a-zA-Z0-9_]*/);
      if (idMatch) {
        const id = idMatch[0].toLowerCase();
        pos += idMatch[0].length;
        if (id === 'pi') return Math.PI;
        if (id === 'e') return Math.E;
        if (peek() === '(') {
          consume();
          const arg = parseExpr();
          if (consume() !== ')') throw new Error(`Fonksiyon parantezi kapanmadı: ${id}`);
          switch (id) {
            case 'sin': return Math.sin(arg * DEG2RAD);
            case 'cos': return Math.cos(arg * DEG2RAD);
            case 'tan': return Math.tan(arg * DEG2RAD);
            case 'asin': return Math.asin(arg) * RAD2DEG;
            case 'acos': return Math.acos(arg) * RAD2DEG;
            case 'atan': return Math.atan(arg) * RAD2DEG;
            case 'sqrt': return Math.sqrt(arg);
            case 'abs': return Math.abs(arg);
            case 'log': return Math.log10(arg);
            case 'ln': return Math.log(arg);
            case 'round': return Math.round(arg);
            case 'deg2mil': return (arg / 360) * 6400;
            case 'mil2deg': return (arg / 6400) * 360;
            default: throw new Error(`Bilinmeyen fonksiyon: ${id}`);
          }
        }
        throw new Error(`Bilinmeyen sembol: ${id}`);
      }
      throw new Error(`Beklenmeyen karakter: "${peek() || 'EOF'}"`);
    }

    const result = parseExpr();
    if (pos < src.length) throw new Error(`İfade sonu geçersiz: "${src.slice(pos)}"`);
    if (!isFinite(result)) throw new Error('Sonuç tanımsız.');
    return result;
  }

  /**
   * Compute CEP50 (Circular Error Probable 50%) from a set of points
   * points: Array<{ lat, lon, name? }> (at least 2 points)
   * refPoint?: { lat, lon, label? } | null  (if null, uses MPI = Mean Point of Impact)
   */
  function computeCep50(points, refPoint = null) {
    if (!Array.isArray(points) || points.length < 2) {
      throw new Error('CEP50 hesabı için en az 2 nokta seçilmelidir.');
    }

    const n = points.length;
    // Reference origin for local tangent-plane ENU projection
    const lat0 = refPoint ? refPoint.lat : (points.reduce((s, p) => s + p.lat, 0) / n);
    const lon0 = refPoint ? refPoint.lon : (points.reduce((s, p) => s + p.lon, 0) / n);

    // Project each point into local East/North meters relative to (lat0, lon0) using WGS84 Vincenty
    const localPts = points.map((p) => {
      const db = distanceAndBearing(lat0, lon0, p.lat, p.lon);
      return { x: db.eastM, y: db.northM, lat: p.lat, lon: p.lon, name: p.name || '' };
    });

    // Mean Point of Impact (MPI) in local ENU meters
    const meanX = localPts.reduce((s, p) => s + p.x, 0) / n;
    const meanY = localPts.reduce((s, p) => s + p.y, 0) / n;

    // Convert MPI back to WGS84 lat/lon
    const mpiDist = Math.hypot(meanX, meanY);
    let mpiLat = lat0, mpiLon = lon0;
    if (mpiDist > 1e-4) {
      const mpiBearing = ((Math.atan2(meanX, meanY) * RAD2DEG) + 360) % 360;
      const mpiGeo = destinationPoint(lat0, lon0, mpiBearing, mpiDist);
      mpiLat = mpiGeo.lat;
      mpiLon = mpiGeo.lon;
    }

    // Unbiased sample covariance around MPI (N-1)
    let sxx = 0, syy = 0, sxy = 0;
    for (const p of localPts) {
      const dx = p.x - meanX;
      const dy = p.y - meanY;
      sxx += dx * dx;
      syy += dy * dy;
      sxy += dx * dy;
    }
    const denom = n - 1;
    sxx /= denom;
    syy /= denom;
    sxy /= denom;

    const sigmaX = Math.sqrt(Math.max(0, sxx));
    const sigmaY = Math.sqrt(Math.max(0, syy));

    // Principal axes eigenvalues (rotation-invariant bivariate normal sigmas)
    const tr = sxx + syy;
    const diff = sxx - syy;
    const disc = Math.sqrt(Math.max(0, diff * diff + 4 * sxy * sxy));
    const lam1 = Math.max(0, (tr + disc) / 2);
    const lam2 = Math.max(0, (tr - disc) / 2);
    const sigmaMajor = Math.sqrt(lam1);
    const sigmaMinor = Math.sqrt(lam2);

    // Parametric CEP50 around MPI (standard bivariate normal approximation)
    let cep50Parametric = 0;
    if (sigmaMajor > 0) {
      const ratio = sigmaMinor / sigmaMajor;
      if (ratio >= 0.3) {
        cep50Parametric = 0.5887 * (sigmaMajor + sigmaMinor);
      } else {
        // High eccentricity elliptical formula (Grubbs / linear limit 0.6745*sigmaMajor)
        cep50Parametric = 0.6745 * sigmaMajor + 0.25 * sigmaMinor;
      }
    }

    // Radial distances from chosen center (refPoint if provided, else MPI)
    const cx = refPoint ? 0 : meanX;
    const cy = refPoint ? 0 : meanY;
    const radii = localPts.map((p) => Math.hypot(p.x - cx, p.y - cy)).sort((a, b) => a - b);

    const mid = Math.floor(n / 2);
    const cep50Empirical = (n % 2 === 1) ? radii[mid] : (radii[mid - 1] + radii[mid]) / 2;
    const meanRadius = radii.reduce((s, r) => s + r, 0) / n;
    const maxRadius = radii[n - 1];
    const minRadius = radii[0];

    // DRMS & R95 (around MPI)
    const drms = Math.sqrt(sxx + syy);
    const r95Parametric = 2.08 * cep50Parametric; // exact for circular normal (2.4477/1.1774 = 2.0789)

    // Bias from refPoint to MPI (if refPoint specified)
    let bias = null;
    if (refPoint) {
      bias = distanceAndBearing(refPoint.lat, refPoint.lon, mpiLat, mpiLon);
    }

    return {
      count: n,
      mode: refPoint ? 'TARGET' : 'MPI',
      center: {
        lat: refPoint ? refPoint.lat : mpiLat,
        lon: refPoint ? refPoint.lon : mpiLon,
        label: refPoint ? (refPoint.label || 'Hedef') : 'MPI'
      },
      mpi: { lat: mpiLat, lon: mpiLon },
      cep50: refPoint ? cep50Empirical : cep50Parametric,
      cep50Parametric,
      cep50Empirical,
      r95: r95Parametric,
      drms,
      sigmaX,
      sigmaY,
      sigmaMajor,
      sigmaMinor,
      meanRadius,
      minRadius,
      maxRadius,
      bias
    };
  }

  return {
    latLonToUtm,
    utmToLatLon,
    latLonToMgrs,
    mgrsToLatLon,
    formatAll,
    parseCoordinate,
    extractAllCoordinates,
    distanceAndBearing,
    destinationPoint,
    computeCep50,
    evalSafeMath,
    getUtmZone,
    getLatitudeBand
  };
});
