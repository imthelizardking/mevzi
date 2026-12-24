/**
 * Mevzi — %100 Offline Importer & Share Codec
 * Supports:
 * - Google Maps / Google Earth .kml and .kmz (pure JS ZIP reader + built-in DecompressionStream)
 * - Mevzi / Google My Maps / Excel .csv
 * - Mevzi .json backups & .mevzi single-file share packages (with embedded attachments)
 * - Compact URL hash share links (#share=...) via CompressionStream('deflate-raw')
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./geo.js'));
  } else {
    root.MevziImporter = factory(root.MevziGeo);
  }
})(typeof self !== 'undefined' ? self : this, function (Geo) {
  'use strict';

  const decoder = new TextDecoder('utf-8');
  const encoder = new TextEncoder();

  /* ==================== Base64 / Base64URL Helpers ==================== */
  function bytesToBase64(bytes) {
    let bin = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return btoa(bin);
  }

  function base64ToBytes(b64) {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  function bytesToBase64Url(bytes) {
    return bytesToBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  function base64UrlToBytes(str) {
    let s = String(str || '').replace(/-/g, '+').replace(/_/g, '/');
    while (s.length % 4) s += '=';
    return base64ToBytes(s);
  }

  async function compressRaw(bytes) {
    if (typeof CompressionStream === 'undefined') return { compressed: false, data: bytes };
    const cs = new CompressionStream('deflate-raw');
    const writer = cs.writable.getWriter();
    writer.write(bytes);
    writer.close();
    const buf = await new Response(cs.readable).arrayBuffer();
    return { compressed: true, data: new Uint8Array(buf) };
  }

  async function decompressRaw(bytes) {
    if (typeof DecompressionStream === 'undefined') {
      throw new Error('Bu tarayıcı sıkıştırılmış KMZ/link açmayı (DecompressionStream) desteklemiyor.');
    }
    const ds = new DecompressionStream('deflate-raw');
    const writer = ds.writable.getWriter();
    writer.write(bytes);
    writer.close();
    const buf = await new Response(ds.readable).arrayBuffer();
    return new Uint8Array(buf);
  }

  /* ==================== Share Link Codec (#share=...) ==================== */
  async function encodeShareLink(pkgObj) {
    const jsonBytes = encoder.encode(JSON.stringify(pkgObj));
    const { compressed, data } = await compressRaw(jsonBytes);
    const prefix = compressed ? 'z1.' : 'r1.';
    return prefix + bytesToBase64Url(data);
  }

  async function decodeShareToken(token) {
    const t = String(token || '').trim();
    if (!t) throw new Error('Boş paylaşım linki.');
    let bytes;
    if (t.startsWith('z1.')) {
      bytes = await decompressRaw(base64UrlToBytes(t.slice(3)));
    } else if (t.startsWith('r1.')) {
      bytes = base64UrlToBytes(t.slice(3));
    } else {
      throw new Error('Geçersiz Mevzi paylaşım linki formatı.');
    }
    return JSON.parse(decoder.decode(bytes));
  }

  /* ==================== Pure JS ZIP Reader for .kmz ==================== */
  async function extractKmlFromKmz(arrayBuffer) {
    const bytes = new Uint8Array(arrayBuffer);
    const view = new DataView(arrayBuffer);

    // Locate End of Central Directory (EOCD: 0x06054b50)
    let eocdOff = -1;
    const minOff = Math.max(0, bytes.length - 65558);
    for (let i = bytes.length - 22; i >= minOff; i--) {
      if (view.getUint32(i, true) === 0x06054b50) {
        eocdOff = i;
        break;
      }
    }
    if (eocdOff < 0) throw new Error('Geçersiz KMZ (ZIP) arşivi.');

    const cdCount = view.getUint16(eocdOff + 10, true);
    let cdOff = view.getUint32(eocdOff + 16, true);
    const kmlTexts = [];

    for (let idx = 0; idx < cdCount; idx++) {
      if (cdOff + 46 > bytes.length || view.getUint32(cdOff, true) !== 0x02014b50) break;
      const method = view.getUint16(cdOff + 10, true);
      const compSize = view.getUint32(cdOff + 20, true);
      const nameLen = view.getUint16(cdOff + 28, true);
      const extraLen = view.getUint16(cdOff + 30, true);
      const commentLen = view.getUint16(cdOff + 32, true);
      const localOff = view.getUint32(cdOff + 42, true);

      const fileName = decoder.decode(bytes.subarray(cdOff + 46, cdOff + 46 + nameLen));
      cdOff += 46 + nameLen + extraLen + commentLen;

      if (!fileName.toLowerCase().endsWith('.kml')) continue;
      if (localOff + 30 > bytes.length || view.getUint32(localOff, true) !== 0x04034b50) continue;

      const lNameLen = view.getUint16(localOff + 26, true);
      const lExtraLen = view.getUint16(localOff + 28, true);
      const dataStart = localOff + 30 + lNameLen + lExtraLen;
      const compSlice = bytes.subarray(dataStart, dataStart + compSize);

      let plainBytes;
      if (method === 0) {
        plainBytes = compSlice;
      } else if (method === 8) {
        plainBytes = await decompressRaw(compSlice);
      } else {
        throw new Error(`Desteklenmeyen KMZ sıkıştırma yöntemi: ${method}`);
      }
      kmlTexts.push({ fileName, text: decoder.decode(plainBytes) });
    }

    if (!kmlTexts.length) throw new Error('KMZ arşivi içinde .kml dosyası bulunamadı.');
    // Prefer doc.kml first
    kmlTexts.sort((a, b) => (a.fileName.toLowerCase() === 'doc.kml' ? -1 : 1));
    return kmlTexts[0].text;
  }

  /* ==================== KML Parser (Google Maps / Earth / Mevzi) ==================== */
  function kmlColorToHex(kmlColor) {
    // KML uses aabbggrr -> convert to #rrggbb
    const c = String(kmlColor || '').trim().replace(/^#/, '');
    if (c.length === 8) {
      const bb = c.slice(2, 4), gg = c.slice(4, 6), rr = c.slice(6, 8);
      return `#${rr}${gg}${bb}`.toLowerCase();
    }
    return '#eab308';
  }

  function parseKml(kmlText, fallbackListName) {
    const parser = new DOMParser();
    const doc = parser.parseFromString(kmlText, 'text/xml');
    if (doc.querySelector('parsererror')) {
      throw new Error('KML XML ayrıştırılamadı.');
    }

    const docNameEl = doc.querySelector('Document > name') || doc.querySelector('Folder > name');
    const listName = (docNameEl && docNameEl.textContent.trim()) || fallbackListName || 'KML-Import';

    // Map shared <Style id="..."> colors
    const styleColors = new Map();
    doc.querySelectorAll('Style[id]').forEach((st) => {
      const colEl = st.querySelector('IconStyle > color');
      if (colEl && colEl.textContent) {
        styleColors.set('#' + st.getAttribute('id'), kmlColorToHex(colEl.textContent));
      }
    });
    // Resolve StyleMap -> normal Style
    doc.querySelectorAll('StyleMap[id]').forEach((sm) => {
      const pairs = [...sm.querySelectorAll('Pair')];
      const normal = pairs.find((p) => (p.querySelector('key')?.textContent || '').trim() === 'normal') || pairs[0];
      const url = normal?.querySelector('styleUrl')?.textContent?.trim();
      if (url && styleColors.has(url)) {
        styleColors.set('#' + sm.getAttribute('id'), styleColors.get(url));
      }
    });

    const placemarks = [...doc.querySelectorAll('Placemark')];
    const points = [];

    placemarks.forEach((pm, idx) => {
      const coordsEl = pm.querySelector('Point > coordinates') || pm.querySelector('coordinates');
      if (!coordsEl || !coordsEl.textContent) return;

      // Coordinates can be "lon,lat,alt" (or multiple space-separated tuples for lines/polygons -> take first)
      const firstTuple = coordsEl.textContent.trim().split(/\s+/)[0];
      const parts = firstTuple.split(',').map((n) => parseFloat(n));
      if (parts.length < 2 || !isFinite(parts[0]) || !isFinite(parts[1])) return;

      const lon = parts[0];
      const lat = parts[1];
      if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return;

      const name = (pm.querySelector('name')?.textContent || '').trim() || `Nokta-${idx + 1}`;
      let desc = (pm.querySelector('description')?.textContent || '').trim();
      // Strip simple HTML tags from Google Maps descriptions
      desc = desc.replace(/<br\s*\/?>/gi, ' · ').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
      if (desc.length > 160) desc = desc.slice(0, 157) + '...';

      // Determine folder name if nested inside a Folder
      let folderName = null;
      let parent = pm.parentElement;
      while (parent) {
        if (parent.localName === 'Folder') {
          const fn = parent.querySelector(':scope > name')?.textContent?.trim();
          if (fn) { folderName = fn; break; }
        }
        parent = parent.parentElement;
      }

      let color = '#eab308';
      const inlineColor = pm.querySelector('Style > IconStyle > color')?.textContent;
      const styleUrl = pm.querySelector('styleUrl')?.textContent?.trim();
      if (inlineColor) color = kmlColorToHex(inlineColor);
      else if (styleUrl && styleColors.has(styleUrl)) color = styleColors.get(styleUrl);

      points.push({
        name,
        lat,
        lon,
        note: desc,
        color,
        folder: folderName
      });
    });

    if (!points.length) {
      throw new Error('KML içinde geçerli koordinatlı Placemark bulunamadı.');
    }

    return {
      kind: 'list',
      listName,
      points
    };
  }

  /* ==================== CSV Parser (Mevzi / Google My Maps / Excel) ==================== */
  function parseCsvRows(text) {
    const clean = text.replace(/^\uFEFF/, '');
    const firstLine = clean.split(/\r?\n/)[0] || '';
    // Auto-detect delimiter (semicolon vs comma)
    const semiCount = (firstLine.match(/;/g) || []).length;
    const commaCount = (firstLine.match(/,/g) || []).length;
    const delim = semiCount > commaCount ? ';' : ',';

    const rows = [];
    let row = [];
    let cell = '';
    let inQuotes = false;

    for (let i = 0; i < clean.length; i++) {
      const ch = clean[i];
      if (inQuotes) {
        if (ch === '"' && clean[i + 1] === '"') {
          cell += '"';
          i++;
        } else if (ch === '"') {
          inQuotes = false;
        } else {
          cell += ch;
        }
      } else {
        if (ch === '"') {
          inQuotes = true;
        } else if (ch === delim) {
          row.push(cell.trim());
          cell = '';
        } else if (ch === '\r') {
          // ignore
        } else if (ch === '\n') {
          row.push(cell.trim());
          if (row.some((c) => c !== '')) rows.push(row);
          row = [];
          cell = '';
        } else {
          cell += ch;
        }
      }
    }
    if (cell !== '' || row.length) {
      row.push(cell.trim());
      if (row.some((c) => c !== '')) rows.push(row);
    }
    return rows;
  }

  function parseCsv(csvText, fallbackListName, parseOpts = {}) {
    const rows = parseCsvRows(csvText);
    if (rows.length < 2) throw new Error('CSV dosyası boş veya başlık/veri satırı eksik.');

    const headers = rows[0].map((h) => h.toLowerCase().trim());
    const idxOf = (...names) => headers.findIndex((h) => names.some((n) => h === n || h.includes(n)));

    const iName = idxOf('name', 'ad', 'isim', 'nokta', 'title');
    const iLat = idxOf('lat', 'enlem', 'y');
    const iLon = idxOf('lon', 'lng', 'boylam', 'x');
    const iUtm = idxOf('utm');
    const iMgrs = idxOf('mgrs');
    const iCoord = idxOf('coord', 'koordinat', 'wkt');
    const iNote = idxOf('note', 'not', 'desc', 'açıklama', 'aciklama');
    const iColor = idxOf('color', 'renk');

    const points = [];
    for (let r = 1; r < rows.length; r++) {
      const cols = rows[r];
      let lat = NaN, lon = NaN;

      if (iLat >= 0 && iLon >= 0 && cols[iLat] && cols[iLon]) {
        lat = parseFloat(cols[iLat].replace(',', '.'));
        lon = parseFloat(cols[iLon].replace(',', '.'));
      }
      if ((!isFinite(lat) || !isFinite(lon)) && Geo) {
        const tryCols = [iUtm, iMgrs, iCoord].filter((idx) => idx >= 0).map((idx) => cols[idx]);
        for (const raw of tryCols) {
          if (!raw) continue;
          // Support WKT POINT (lon lat) from Google My Maps CSV exports
          const wkt = raw.match(/POINT\s*\(\s*([+-]?\d+(?:\.\d+)?)\s+([+-]?\d+(?:\.\d+)?)\s*\)/i);
          if (wkt) {
            lon = parseFloat(wkt[1]);
            lat = parseFloat(wkt[2]);
            break;
          }
          const parsed = Geo.parseCoordinate(raw, parseOpts);
          if (parsed) {
            lat = parsed.lat;
            lon = parsed.lon;
            break;
          }
        }
      }

      if (!isFinite(lat) || !isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) continue;

      const name = (iName >= 0 && cols[iName]) ? cols[iName] : `Nokta-${points.length + 1}`;
      const note = (iNote >= 0 && cols[iNote]) ? cols[iNote] : '';
      const color = (iColor >= 0 && cols[iColor] && /^#[0-9a-f]{6}$/i.test(cols[iColor])) ? cols[iColor] : '#eab308';
      points.push({ name, lat, lon, note, color });
    }

    if (!points.length) {
      throw new Error('CSV içinde geçerli koordinat satırı bulunamadı (name, lat, lon veya utm/WKT beklenir).');
    }

    return {
      kind: 'list',
      listName: fallbackListName || 'CSV-Import',
      points
    };
  }

  /* ==================== Unified File Importer ==================== */
  async function parseFile(file, parseOpts = {}) {
    if (!file) throw new Error('Dosya seçilmedi.');
    const baseName = file.name.replace(/\.[^.]+$/, '').trim() || 'Import';
    const ext = (file.name.split('.').pop() || '').toLowerCase();

    if (ext === 'kmz') {
      const buf = await file.arrayBuffer();
      const kmlText = await extractKmlFromKmz(buf);
      return parseKml(kmlText, baseName);
    }

    if (ext === 'kml') {
      const text = await file.text();
      return parseKml(text, baseName);
    }

    if (ext === 'csv') {
      const text = await file.text();
      return parseCsv(text, baseName, parseOpts);
    }

    if (ext === 'json' || ext === 'mevzi') {
      const text = await file.text();
      const data = JSON.parse(text);
      if (data && data.app === 'mevzi' && (data.kind === 'share-log' || data.kind === 'share-list' || data.kind === 'full-backup')) {
        return data;
      }
      if (data && Array.isArray(data.points)) {
        // Standard Mevzi JSON backup
        const inferredList = (data.filter && data.filter !== '__ALL__')
          ? data.filter
          : (Array.isArray(data.lists) && data.lists.length === 1 ? data.lists[0].name : baseName);
        return {
          kind: 'backup',
          listName: inferredList,
          data
        };
      }
      throw new Error('Tanınmayan JSON formatı.');
    }

    throw new Error(`Desteklenmeyen dosya uzantısı: .${ext} (JSON, CSV, KML, KMZ veya .mevzi seçin).`);
  }

  return {
    bytesToBase64,
    base64ToBytes,
    encodeShareLink,
    decodeShareToken,
    extractKmlFromKmz,
    parseKml,
    parseCsv,
    parseFile
  };
});
