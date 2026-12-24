/**
 * Mevzi — %100 Offline Local Database (IndexedDB + localStorage fallback)
 * Stores: points (with listName & color), lists, history
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.MevziDB = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const DB_NAME = 'mevzi_db';
  const DB_VERSION = 4;
  const MAX_HISTORY = 50;
  const DEFAULT_LIST = 'Genel';
  const LS_POINTS_KEY = 'mevzi_points_v1';
  const LS_LISTS_KEY = 'mevzi_lists_v1';
  const LS_LOGS_KEY = 'mevzi_logs_v1';
  const LS_HISTORY_KEY = 'mevzi_history_v1';

  let db = null;
  let useFallback = false;

  function openIDB() {
    return new Promise((resolve, reject) => {
      if (typeof indexedDB === 'undefined') {
        reject(new Error('IndexedDB unavailable'));
        return;
      }
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = (e) => {
        const d = e.target.result;
        if (!d.objectStoreNames.contains('points')) {
          const ps = d.createObjectStore('points', { keyPath: 'id', autoIncrement: true });
          ps.createIndex('nameLower', 'nameLower', { unique: false });
        }
        if (!d.objectStoreNames.contains('lists')) {
          d.createObjectStore('lists', { keyPath: 'name' });
        }
        if (!d.objectStoreNames.contains('logs')) {
          d.createObjectStore('logs', { keyPath: 'id', autoIncrement: true });
        }
        if (!d.objectStoreNames.contains('attachments')) {
          d.createObjectStore('attachments', { keyPath: 'id', autoIncrement: true });
        }
        if (!d.objectStoreNames.contains('history')) {
          d.createObjectStore('history', { keyPath: 'id', autoIncrement: true });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async function init() {
    try {
      db = await openIDB();
      useFallback = false;
    } catch (_) {
      useFallback = true;
    }
    await ensureDefaultList();
    return !useFallback;
  }

  function lsRead(key, fallback = []) {
    try {
      return JSON.parse(localStorage.getItem(key) || JSON.stringify(fallback));
    } catch (_) {
      return fallback;
    }
  }

  function lsWrite(key, val) {
    try {
      localStorage.setItem(key, JSON.stringify(val));
    } catch (_) {}
  }

  function idbTx(storeName, mode, fn) {
    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, mode);
      const store = tx.objectStore(storeName);
      let res;
      try {
        res = fn(store);
      } catch (e) {
        reject(e);
        return;
      }
      if (res && typeof res.onsuccess !== 'undefined') {
        res.onsuccess = () => resolve(res.result);
        res.onerror = () => reject(res.error);
      } else {
        tx.oncomplete = () => resolve(res);
        tx.onerror = () => reject(tx.error);
      }
    });
  }

  /* Lists API */
  async function ensureDefaultList() {
    const lists = await getLists();
    if (!lists.some((l) => l.name === DEFAULT_LIST)) {
      await createList(DEFAULT_LIST);
    }
  }

  async function getLists() {
    let items;
    if (useFallback) {
      items = lsRead(LS_LISTS_KEY, []);
    } else {
      items = await idbTx('lists', 'readonly', (s) => s.getAll());
    }
    const map = new Map();
    map.set(DEFAULT_LIST, { name: DEFAULT_LIST, createdAt: 0 });
    for (const it of items) {
      if (it && it.name) map.set(it.name, it);
    }
    return [...map.values()].sort((a, b) => {
      if (a.name === DEFAULT_LIST) return -1;
      if (b.name === DEFAULT_LIST) return 1;
      return (a.createdAt || 0) - (b.createdAt || 0);
    });
  }

  async function createList(name) {
    const clean = String(name || '').trim();
    if (!clean) throw new Error('Liste adı boş olamaz.');
    const rec = { name: clean, createdAt: Date.now() };
    if (useFallback) {
      const arr = lsRead(LS_LISTS_KEY, []);
      if (!arr.some((l) => l.name.toLowerCase() === clean.toLowerCase())) {
        arr.push(rec);
        lsWrite(LS_LISTS_KEY, arr);
      }
      return rec;
    }
    await idbTx('lists', 'readwrite', (s) => s.put(rec));
    return rec;
  }

  function normalizeLists(rawLists, fallbackListName) {
    let arr = [];
    if (Array.isArray(rawLists)) {
      arr = rawLists.map((x) => String(x || '').trim()).filter(Boolean);
    } else if (typeof rawLists === 'string' && rawLists.trim()) {
      arr = [rawLists.trim()];
    }
    if (!arr.length && fallbackListName && String(fallbackListName).trim()) {
      arr = [String(fallbackListName).trim()];
    }
    if (!arr.length) arr = [DEFAULT_LIST];
    return [...new Set(arr)];
  }

  async function deleteList(name, deletePoints = false) {
    if (!name || name === DEFAULT_LIST) throw new Error('Varsayılan "Genel" listesi silinemez.');
    const pts = await getPoints();
    for (const p of pts) {
      const pLists = normalizeLists(p.lists, p.listName);
      if (pLists.includes(name)) {
        const remaining = pLists.filter((l) => l !== name);
        if (deletePoints && remaining.length === 0) {
          await deletePoint(p.id);
        } else {
          await savePoint({ ...p, lists: remaining.length ? remaining : [DEFAULT_LIST] });
        }
      }
    }
    if (useFallback) {
      const arr = lsRead(LS_LISTS_KEY, []).filter((l) => l.name !== name);
      lsWrite(LS_LISTS_KEY, arr);
      return;
    }
    await idbTx('lists', 'readwrite', (s) => s.delete(name));
  }

  /* Points API */
  async function getPoints() {
    let items;
    if (useFallback) {
      items = lsRead(LS_POINTS_KEY, []);
    } else {
      items = await idbTx('points', 'readonly', (s) => s.getAll());
    }
    return items
      .map((p) => {
        const lists = normalizeLists(p.lists, p.listName);
        return {
          ...p,
          lists,
          listName: lists[0],
          color: p.color || '#eab308'
        };
      })
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  }

  async function savePoint({ id, name, lat, lon, note = '', color = '', listName = '', lists = null }) {
    const cleanName = String(name || '').trim();
    if (!cleanName) throw new Error('Nokta adı boş olamaz.');
    const now = Date.now();
    const existing = await getPoints();
    const match = id
      ? existing.find((p) => p.id === id)
      : existing.find((p) => p.nameLower === cleanName.toLowerCase());

    const finalLists = normalizeLists(
      lists && lists.length ? lists : (listName ? [listName] : (match ? match.lists : [DEFAULT_LIST])),
      DEFAULT_LIST
    );

    for (const ln of finalLists) {
      if (ln !== DEFAULT_LIST) {
        await createList(ln).catch(() => {});
      }
    }

    const record = {
      name: cleanName,
      nameLower: cleanName.toLowerCase(),
      lat: Number(lat),
      lon: Number(lon),
      note: String(note || '').trim(),
      color: color || (match && match.color) || '#eab308',
      lists: finalLists,
      listName: finalLists[0],
      createdAt: match ? match.createdAt : now,
      updatedAt: now
    };
    if (match) record.id = match.id;

    if (useFallback) {
      let arr = lsRead(LS_POINTS_KEY, []);
      if (match) {
        arr = arr.map((p) => (p.id === match.id ? record : p));
      } else {
        record.id = Date.now() + Math.floor(Math.random() * 1000);
        arr.push(record);
      }
      lsWrite(LS_POINTS_KEY, arr);
      return record;
    }

    const newId = await idbTx('points', 'readwrite', (s) => s.put(record));
    record.id = newId;
    return record;
  }

  async function deletePoint(id) {
    if (useFallback) {
      const arr = lsRead(LS_POINTS_KEY, []).filter((p) => p.id !== id);
      lsWrite(LS_POINTS_KEY, arr);
      return;
    }
    await idbTx('points', 'readwrite', (s) => s.delete(id));
  }

  /* Logs API (each log session has rows, dynamic columns, headerNote, headerAttachments & synced list name) */
  const DEFAULT_LOG_COLUMNS = [
    { key: 'tarih', label: 'Tarih', type: 'builtin' },
    { key: 'saat', label: 'Saat', type: 'builtin' },
    { key: 'kayitNo', label: 'Kayıt No', type: 'builtin' },
    { key: 'senaryo', label: 'Senaryo', type: 'builtin' },
    { key: 'hiz', label: 'Hız', type: 'builtin' },
    { key: 'bh', label: 'B.H.', type: 'builtin' },
    { key: 'sistem', label: 'Sistem', type: 'builtin' },
    { key: 'konfigurasyon', label: 'Konfigürasyon', type: 'builtin' },
    { key: 'noktaUtm', label: 'Nokta UTM', type: 'builtin' },
    { key: 'noktaDd', label: 'Nokta DD', type: 'builtin' },
    { key: 'onceNotlar', label: 'Önce Notlar', type: 'builtin' },
    { key: 'sonraNotlar', label: 'Sonra Notlar', type: 'builtin' },
    { key: 'attachments', label: 'Görsel / Dosya', type: 'builtin' }
  ];

  function normalizeLogColumns(cols) {
    if (!Array.isArray(cols) || !cols.length) {
      return DEFAULT_LOG_COLUMNS.map((c) => ({ ...c }));
    }
    const existingKeys = new Set(cols.map((c) => c.key));
    const result = cols.map((c) => ({ key: c.key, label: c.label, type: c.type || 'custom' }));
    // Ensure all builtin columns exist (migration safety)
    for (const def of DEFAULT_LOG_COLUMNS) {
      if (!existingKeys.has(def.key)) result.push({ ...def });
    }
    return result;
  }

  async function getLogs() {
    let items;
    if (useFallback) {
      items = lsRead(LS_LOGS_KEY, []);
    } else {
      items = await idbTx('logs', 'readonly', (s) => s.getAll());
    }
    return items
      .map((l) => ({
        ...l,
        columns: normalizeLogColumns(l.columns),
        headerNote: typeof l.headerNote === 'string' ? l.headerNote : '',
        headerAttachments: Array.isArray(l.headerAttachments) ? l.headerAttachments : []
      }))
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  }

  async function saveLog(logObj) {
    const now = Date.now();
    const cleanName = String(logObj.name || '').trim() || `Log-${new Date().toISOString().slice(0, 10)}`;
    const record = {
      name: cleanName,
      columns: normalizeLogColumns(logObj.columns),
      headerNote: typeof logObj.headerNote === 'string' ? logObj.headerNote : '',
      headerAttachments: Array.isArray(logObj.headerAttachments) ? logObj.headerAttachments : [],
      rows: Array.isArray(logObj.rows) ? logObj.rows : [],
      createdAt: logObj.createdAt || now,
      updatedAt: now
    };
    if (logObj.id) record.id = logObj.id;

    // Ensure a matching list exists with the log's name
    await createList(cleanName).catch(() => {});

    if (useFallback) {
      let arr = lsRead(LS_LOGS_KEY, []);
      if (record.id) {
        arr = arr.map((x) => (x.id === record.id ? record : x));
      } else {
        record.id = Date.now() + Math.floor(Math.random() * 1000);
        arr.push(record);
      }
      lsWrite(LS_LOGS_KEY, arr);
      return record;
    }

    const newId = await idbTx('logs', 'readwrite', (s) => s.put(record));
    record.id = newId;
    return record;
  }

  async function cloneList(sourceListName, newListName) {
    const cleanNew = String(newListName || '').trim();
    if (!cleanNew) throw new Error('Yeni liste adı boş olamaz.');
    await createList(cleanNew);
    const pts = filterByList(await getPoints(), sourceListName);
    let copied = 0;
    for (const p of pts) {
      const lists = normalizeLists(p.lists, p.listName);
      if (!lists.includes(cleanNew)) {
        await savePoint({ ...p, lists: [...lists, cleanNew] });
      }
      copied++;
    }
    return { name: cleanNew, count: copied };
  }

  async function cloneLog(sourceLog, newLogName) {
    const cleanNew = String(newLogName || '').trim();
    if (!cleanNew) throw new Error('Yeni log adı boş olamaz.');

    // Duplicate attachments so deleting one log does not break the clone
    const cloneAttList = async (attArr) => {
      const out = [];
      for (const a of (attArr || [])) {
        const rec = await getAttachment(a.id).catch(() => null);
        if (rec && rec.blob) {
          const saved = await saveAttachment({ name: rec.name, mime: rec.mime, size: rec.size, blob: rec.blob });
          out.push({ ...a, id: saved.id });
        }
      }
      return out;
    };

    const newHeaderAtts = await cloneAttList(sourceLog.headerAttachments);
    const newRows = [];
    for (const r of (sourceLog.rows || [])) {
      const clonedAtts = await cloneAttList(r.attachments);
      newRows.push({
        ...r,
        rid: `r_${Date.now()}_${Math.floor(Math.random() * 100000)}`,
        custom: r.custom ? { ...r.custom } : {},
        noktaPointId: null,
        attachments: clonedAtts
      });
    }

    // Clone the associated list points into the new log's list as well
    await cloneList(sourceLog.name, cleanNew);

    return await saveLog({
      name: cleanNew,
      columns: normalizeLogColumns(sourceLog.columns),
      headerNote: sourceLog.headerNote || '',
      headerAttachments: newHeaderAtts,
      rows: newRows
    });
  }

  async function deleteLog(id) {
    if (useFallback) {
      const arr = lsRead(LS_LOGS_KEY, []).filter((x) => x.id !== id);
      lsWrite(LS_LOGS_KEY, arr);
      return;
    }
    await idbTx('logs', 'readwrite', (s) => s.delete(id));
  }

  /* Attachments API (stores arbitrary files & images offline in IndexedDB as Blob) */
  const memAttachments = new Map();

  async function saveAttachment({ name, mime, size, blob }) {
    const rec = {
      name: String(name || 'dosya'),
      mime: String(mime || 'application/octet-stream'),
      size: Number(size || (blob && blob.size) || 0),
      blob,
      createdAt: Date.now()
    };
    if (useFallback) {
      const id = Date.now() + Math.floor(Math.random() * 10000);
      rec.id = id;
      memAttachments.set(id, rec);
      return { id, name: rec.name, mime: rec.mime, size: rec.size };
    }
    const id = await idbTx('attachments', 'readwrite', (s) => s.add(rec));
    return { id, name: rec.name, mime: rec.mime, size: rec.size };
  }

  async function getAttachment(id) {
    if (useFallback) return memAttachments.get(id) || null;
    return await idbTx('attachments', 'readonly', (s) => s.get(id));
  }

  async function deleteAttachment(id) {
    if (useFallback) {
      memAttachments.delete(id);
      return;
    }
    await idbTx('attachments', 'readwrite', (s) => s.delete(id));
  }

  /* History API */
  async function addHistory({ raw, format, lat, lon }) {
    const entry = {
      raw: String(raw || ''),
      format: String(format || 'DD'),
      lat: Number(lat),
      lon: Number(lon),
      createdAt: Date.now()
    };

    if (useFallback) {
      const arr = lsRead(LS_HISTORY_KEY, []);
      entry.id = Date.now() + Math.floor(Math.random() * 1000);
      arr.unshift(entry);
      lsWrite(LS_HISTORY_KEY, arr.slice(0, MAX_HISTORY));
      return entry;
    }

    await idbTx('history', 'readwrite', (s) => s.add(entry));
    const all = await getHistory(MAX_HISTORY + 20);
    if (all.length > MAX_HISTORY) {
      const toRemove = all.slice(MAX_HISTORY);
      await new Promise((resolve) => {
        const tx = db.transaction('history', 'readwrite');
        const st = tx.objectStore('history');
        toRemove.forEach((r) => st.delete(r.id));
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      });
    }
    return entry;
  }

  async function getHistory(limit = 30) {
    if (useFallback) {
      return lsRead(LS_HISTORY_KEY, []).slice(0, limit);
    }
    const items = await idbTx('history', 'readonly', (s) => s.getAll());
    return items.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0)).slice(0, limit);
  }

  async function clearHistory() {
    if (useFallback) {
      lsWrite(LS_HISTORY_KEY, []);
      return;
    }
    await idbTx('history', 'readwrite', (s) => s.clear());
  }

  function filterByList(points, listFilter) {
    if (!listFilter || listFilter === '__ALL__') return points;
    return points.filter((p) => normalizeLists(p.lists, p.listName).includes(listFilter));
  }

  /* Export / Import */
  async function exportJson(listFilter = '__ALL__') {
    const [allPoints, allLists, history] = await Promise.all([getPoints(), getLists(), getHistory(MAX_HISTORY)]);
    const points = filterByList(allPoints, listFilter);
    const lists = (!listFilter || listFilter === '__ALL__')
      ? allLists
      : allLists.filter((l) => l.name === listFilter);
    return JSON.stringify({
      app: 'mevzi',
      version: 2,
      filter: listFilter,
      exportedAt: new Date().toISOString(),
      lists,
      points,
      history: (!listFilter || listFilter === '__ALL__') ? history : []
    }, null, 2);
  }

  async function importJson(jsonStr) {
    const data = JSON.parse(jsonStr);
    if (!data || !Array.isArray(data.points)) throw new Error('Geçersiz Mevzi yedek dosyası.');
    if (Array.isArray(data.lists)) {
      for (const l of data.lists) {
        if (l && l.name) await createList(l.name).catch(() => {});
      }
    }
    let count = 0;
    for (const p of data.points) {
      if (p.name && isFinite(p.lat) && isFinite(p.lon)) {
        await savePoint({
          name: p.name,
          lat: p.lat,
          lon: p.lon,
          note: p.note || '',
          color: p.color || '#eab308',
          lists: normalizeLists(p.lists, p.listName)
        });
        count++;
      }
    }
    return count;
  }

  async function exportCsv(geo, listFilter = '__ALL__') {
    const points = filterByList(await getPoints(), listFilter);
    const header = 'name,lat,lon,utm,mgrs,lists,color,note,updatedAt';
    const rows = points.map((p) => {
      const fmt = geo ? geo.formatAll(p.lat, p.lon) : null;
      const utm = fmt && fmt.utm ? fmt.utm.formatted : '';
      const mgrs = fmt && fmt.mgrs ? fmt.mgrs.formatted : '';
      const esc = (v) => `"${String(v || '').replace(/"/g, '""')}"`;
      return [
        esc(p.name),
        p.lat.toFixed(6),
        p.lon.toFixed(6),
        esc(utm),
        esc(mgrs),
        esc(normalizeLists(p.lists, p.listName).join('; ')),
        esc(p.color || '#eab308'),
        esc(p.note),
        new Date(p.updatedAt).toISOString()
      ].join(',');
    });
    return [header, ...rows].join('\n');
  }

  function hexToKmlColor(hex) {
    // KML color format is aabbggrr
    const h = String(hex || '#eab308').replace('#', '');
    if (h.length !== 6) return 'ff08b3ea';
    const r = h.slice(0, 2), g = h.slice(2, 4), b = h.slice(4, 6);
    return `ff${b}${g}${r}`.toLowerCase();
  }

  function escXml(s) {
    return String(s || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&apos;');
  }

  /**
   * Standard OGC KML 2.2 export — directly compatible with Google My Maps, Google Earth, ATAK, OsmAnd
   */
  async function exportKml(geo, listFilter = '__ALL__') {
    const points = filterByList(await getPoints(), listFilter);
    const docName = (!listFilter || listFilter === '__ALL__') ? 'mevzi — Tüm Noktalar' : `mevzi — ${listFilter}`;

    const placemarks = points.map((p) => {
      const fmt = geo ? geo.formatAll(p.lat, p.lon) : null;
      const descParts = [];
      if (fmt && fmt.utm) descParts.push(`UTM: ${fmt.utm.formattedExact}`);
      if (fmt && fmt.mgrs) descParts.push(`MGRS: ${fmt.mgrs.formatted}`);
      descParts.push(`DD: ${p.lat.toFixed(6)}, ${p.lon.toFixed(6)}`);
      descParts.push(`Listeler: ${normalizeLists(p.lists, p.listName).join(', ')}`);
      if (p.note) descParts.push(`Not: ${p.note}`);
      const kmlCol = hexToKmlColor(p.color);

      return `    <Placemark>
      <name>${escXml(p.name)}</name>
      <description>${escXml(descParts.join('\n'))}</description>
      <Style>
        <IconStyle>
          <color>${kmlCol}</color>
          <scale>1.1</scale>
        </IconStyle>
      </Style>
      <Point>
        <coordinates>${p.lon.toFixed(6)},${p.lat.toFixed(6)},0</coordinates>
      </Point>
    </Placemark>`;
    }).join('\n');

    return `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2">
  <Document>
    <name>${escXml(docName)}</name>
${placemarks}
  </Document>
</kml>`;
  }

  return {
    DEFAULT_LIST,
    DEFAULT_LOG_COLUMNS,
    normalizeLogColumns,
    init,
    getLists,
    createList,
    deleteList,
    cloneList,
    getLogs,
    saveLog,
    deleteLog,
    cloneLog,
    saveAttachment,
    getAttachment,
    deleteAttachment,
    getPoints,
    savePoint,
    deletePoint,
    addHistory,
    getHistory,
    clearHistory,
    exportJson,
    importJson,
    exportCsv,
    exportKml
  };
});
