/**
 * Mevzi — %100 Offline High-Zoom Tactical Vector Map (Canvas)
 * Features:
 * - High zoom range (0.8x up to 150,000x — world view down to ~200m local grid)
 * - Cursor-centered wheel zoom + double-click zoom + drag pan
 * - Adaptive multi-level grid: Geographic degrees at macro zoom, real Metric UTM (10km / 1km / 500m / 100m / 50m) at close zoom
 * - Dynamic metric Scale Bar
 * - Colored teardrop pins with click selection + prominent GPS "Konumum" marker + manual set-location mode
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.MevziMap = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const MIN_ZOOM = 0.8;
  const MAX_ZOOM = 150000;

  class OfflineMap {
    constructor(canvas, options = {}) {
      this.canvas = canvas;
      this.ctx = canvas.getContext('2d');
      this.onPick = options.onPick || null;
      this.onPinClick = options.onPinClick || null;
      this.onSetLocationPick = options.onSetLocationPick || null;
      this.onMeasureChange = options.onMeasureChange || null;
      this.countries = [];

      // Default view: Turkey & surrounding region
      this.centerLon = 35.0;
      this.centerLat = 39.0;
      this.zoom = 5.5;
      this.gridMode = 'auto'; // 'auto' | 'deg' | 'utm' | 'off'
      this.pickLocationMode = false;
      this.measureMode = false;
      this.measurePath = []; // [{ lat, lon, label }]
      this.hoverLatLon = null;
      this.draggingMeasureIdx = -1;

      this.activePoint = null;
      this.myLocation = null; // { lat, lon, accuracyM, manual }
      this.savedPoints = [];
      this.measureLine = null;
      this.cepOverlay = null; // { center: {lat, lon, label}, mpi: {lat, lon}, cep50M, r95M }

      this.isDragging = false;
      this.dragMoved = false;
      this.lastX = 0;
      this.lastY = 0;

      this._bindEvents();
      this._resize();
      this._loadWorldData();
    }

    async _loadWorldData() {
      try {
        const res = await fetch('./assets/map/world-110m.json');
        if (res.ok) {
          this.countries = await res.json();
          this.render();
        }
      } catch (_) {
        this.render();
      }
    }

    _bindEvents() {
      window.addEventListener('resize', () => this._resize());

      this.canvas.addEventListener('pointerdown', (e) => {
        if (e.button === 2) return; // right-click handled by contextmenu
        const rect = this.canvas.getBoundingClientRect();
        const x = e.clientX - rect.left;
        const y = e.clientY - rect.top;

        // Check if grabbing an existing measure vertex to drag it
        if (this.measurePath.length) {
          for (let i = 0; i < this.measurePath.length; i++) {
            const p = this.latLonToScreen(this.measurePath[i].lat, this.measurePath[i].lon);
            if (Math.hypot(x - p.x, y - p.y) <= 13) {
              this.draggingMeasureIdx = i;
              this.dragMoved = false;
              this.canvas.setPointerCapture(e.pointerId);
              return;
            }
          }
        }

        this.isDragging = true;
        this.dragMoved = false;
        this.lastX = e.clientX;
        this.lastY = e.clientY;
        this.canvas.setPointerCapture(e.pointerId);
      });

      this.canvas.addEventListener('pointermove', (e) => {
        const rect = this.canvas.getBoundingClientRect();
        const x = e.clientX - rect.left;
        const y = e.clientY - rect.top;

        if (this.draggingMeasureIdx >= 0) {
          this.dragMoved = true;
          const snapped = this._snapToPoint(x, y);
          const ll = snapped || this.screenToLatLon(x, y);
          this.measurePath[this.draggingMeasureIdx] = {
            lat: ll.lat,
            lon: ll.lon,
            label: snapped ? snapped.label : ''
          };
          this._notifyMeasureChange();
          this.render();
          return;
        }

        if (this.isDragging) {
          const dx = e.clientX - this.lastX;
          const dy = e.clientY - this.lastY;
          if (Math.abs(dx) > 3 || Math.abs(dy) > 3) this.dragMoved = true;
          this.lastX = e.clientX;
          this.lastY = e.clientY;

          const scale = this._pxPerDeg();
          const cosF = this._cosFactor();
          this.centerLon = this._clampLon(this.centerLon - dx / (scale * cosF));
          this.centerLat = Math.max(-83, Math.min(83, this.centerLat + dy / scale));
          this.render();
          return;
        }

        if (this.measureMode && this.measurePath.length > 0) {
          const snapped = this._snapToPoint(x, y);
          this.hoverLatLon = snapped || this.screenToLatLon(x, y);
          this.render();
        }
      });

      this.canvas.addEventListener('pointerleave', () => {
        if (this.hoverLatLon) {
          this.hoverLatLon = null;
          this.render();
        }
      });

      this.canvas.addEventListener('pointerup', (e) => {
        if (this.draggingMeasureIdx >= 0) {
          this.draggingMeasureIdx = -1;
          return;
        }
        if (!this.isDragging) return;
        this.isDragging = false;
        if (!this.dragMoved) {
          const rect = this.canvas.getBoundingClientRect();
          const x = e.clientX - rect.left;
          const y = e.clientY - rect.top;

          if (this.pickLocationMode && this.onSetLocationPick) {
            const { lat, lon } = this.screenToLatLon(x, y);
            this.pickLocationMode = false;
            this.onSetLocationPick(lat, lon);
            return;
          }

          if (this.measureMode) {
            const snapped = this._snapToPoint(x, y);
            const ll = snapped || this.screenToLatLon(x, y);
            if (Math.abs(ll.lat) <= 85 && Math.abs(ll.lon) <= 180) {
              this.measurePath.push({
                lat: ll.lat,
                lon: ll.lon,
                label: snapped ? snapped.label : ''
              });
              this._notifyMeasureChange();
              this.render();
            }
            return;
          }

          // Check pin click first
          if (this.onPinClick && this.savedPoints.length) {
            let closest = null;
            let minD = 16;
            for (const sp of this.savedPoints) {
              const p = this.latLonToScreen(sp.lat, sp.lon);
              const dist = Math.hypot(x - p.x, y - (p.y - 7));
              if (dist < minD) {
                minD = dist;
                closest = sp;
              }
            }
            if (closest) {
              this.onPinClick(closest);
              return;
            }
          }

          if (this.onPick) {
            const { lat, lon } = this.screenToLatLon(x, y);
            if (Math.abs(lat) <= 85 && Math.abs(lon) <= 180) {
              this.onPick(lat, lon);
            }
          }
        }
      });

      this.canvas.addEventListener('contextmenu', (e) => {
        if (this.measureMode && this.measurePath.length > 0) {
          e.preventDefault();
          this.undoMeasurePoint();
        }
      });

      this.canvas.addEventListener('dblclick', (e) => {
        if (this.measureMode) return; // avoid accidental zoom while placing measure points
        const rect = this.canvas.getBoundingClientRect();
        this._zoomAtScreenPoint(e.clientX - rect.left, e.clientY - rect.top, 2.2);
      });

      this.canvas.addEventListener('wheel', (e) => {
        e.preventDefault();
        const rect = this.canvas.getBoundingClientRect();
        const factor = e.deltaY < 0 ? 1.38 : 1 / 1.38;
        this._zoomAtScreenPoint(e.clientX - rect.left, e.clientY - rect.top, factor);
      }, { passive: false });
    }

    _zoomAtScreenPoint(sx, sy, factor) {
      const before = this.screenToLatLon(sx, sy);
      this.zoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, this.zoom * factor));
      const after = this.screenToLatLon(sx, sy);
      this.centerLat = Math.max(-83, Math.min(83, this.centerLat + (before.lat - after.lat)));
      this.centerLon = this._clampLon(this.centerLon + (before.lon - after.lon));
      this.render();
    }

    _resize() {
      const rect = this.canvas.parentElement.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = Math.max(240, Math.floor(rect.width));
      const h = Math.max(240, Math.floor(rect.height || 340));
      this.width = w;
      this.height = h;
      this.canvas.width = w * dpr;
      this.canvas.height = h * dpr;
      this.canvas.style.width = `${w}px`;
      this.canvas.style.height = `${h}px`;
      this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      this.render();
    }

    _clampLon(lon) {
      return Math.max(-180, Math.min(180, lon));
    }

    _pxPerDeg() {
      return (this.width / 360) * this.zoom;
    }

    _cosFactor() {
      return Math.max(0.25, Math.cos((this.centerLat * Math.PI) / 180));
    }

    _metersPerPixel() {
      return 111320 / this._pxPerDeg();
    }

    latLonToScreen(lat, lon) {
      const scale = this._pxPerDeg();
      const cosF = this._cosFactor();
      const x = this.width / 2 + (lon - this.centerLon) * scale * cosF;
      const y = this.height / 2 - (lat - this.centerLat) * scale;
      return { x, y };
    }

    screenToLatLon(x, y) {
      const scale = this._pxPerDeg();
      const cosF = this._cosFactor();
      const lon = this.centerLon + (x - this.width / 2) / (scale * cosF);
      const lat = this.centerLat - (y - this.height / 2) / scale;
      return {
        lat: Math.max(-85, Math.min(85, lat)),
        lon: ((lon + 180) % 360 + 360) % 360 - 180
      };
    }

    focusOn(lat, lon, zoom) {
      this.centerLat = Math.max(-83, Math.min(83, lat));
      this.centerLon = this._clampLon(lon);
      if (zoom) this.zoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, zoom));
      this.render();
    }

    zoomBy(factor) {
      this.zoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, this.zoom * factor));
      this.render();
    }

    setGridMode(mode) {
      this.gridMode = mode;
      this.render();
    }

    setPickLocationMode(enabled) {
      this.pickLocationMode = !!enabled;
      if (enabled) this.measureMode = false;
      this.render();
    }

    setMeasureMode(enabled) {
      this.measureMode = !!enabled;
      if (enabled) {
        this.pickLocationMode = false;
        this.measureLine = null;
      } else {
        this.hoverLatLon = null;
      }
      this._notifyMeasureChange();
      this.render();
    }

    undoMeasurePoint() {
      if (this.measurePath.length > 0) {
        this.measurePath.pop();
        if (this.measurePath.length === 0) this.hoverLatLon = null;
        this._notifyMeasureChange();
        this.render();
      }
    }

    clearMeasurePath() {
      this.measurePath = [];
      this.hoverLatLon = null;
      this._notifyMeasureChange();
      this.render();
    }

    _snapToPoint(sx, sy) {
      const snapRadius = 15;
      let best = null;
      let minD = snapRadius;
      for (const sp of this.savedPoints) {
        const p = this.latLonToScreen(sp.lat, sp.lon);
        const d = Math.hypot(sx - p.x, sy - p.y);
        if (d < minD) {
          minD = d;
          best = { lat: sp.lat, lon: sp.lon, label: sp.name };
        }
      }
      if (this.myLocation) {
        const gp = this.latLonToScreen(this.myLocation.lat, this.myLocation.lon);
        const d = Math.hypot(sx - gp.x, sy - gp.y);
        if (d < minD) {
          minD = d;
          best = { lat: this.myLocation.lat, lon: this.myLocation.lon, label: 'Konumum' };
        }
      }
      return best;
    }

    getMeasureStats() {
      const Geo = window.MevziGeo;
      const pts = this.measurePath;
      const segments = [];
      let totalDistanceM = 0;
      let totalEastM = 0;
      let totalNorthM = 0;

      if (Geo && pts.length >= 2) {
        for (let i = 1; i < pts.length; i++) {
          const res = Geo.distanceAndBearing(pts[i - 1].lat, pts[i - 1].lon, pts[i].lat, pts[i].lon);
          segments.push(res);
          totalDistanceM += res.distanceM;
          totalEastM += res.eastM;
          totalNorthM += res.northM;
        }
      }

      let direct = null;
      if (Geo && pts.length >= 2) {
        direct = Geo.distanceAndBearing(pts[0].lat, pts[0].lon, pts[pts.length - 1].lat, pts[pts.length - 1].lon);
      }

      // Approximate polygon area (m²) via local tangent-plane shoelace for 3+ points
      let areaM2 = 0;
      if (pts.length >= 3) {
        const lat0 = pts.reduce((s, p) => s + p.lat, 0) / pts.length;
        const lon0 = pts.reduce((s, p) => s + p.lon, 0) / pts.length;
        const cos0 = Math.cos((lat0 * Math.PI) / 180);
        const mPerDegLat = 111132.92;
        const mPerDegLon = 111319.49 * cos0;
        const xy = pts.map((p) => [(p.lon - lon0) * mPerDegLon, (p.lat - lat0) * mPerDegLat]);
        let sum = 0;
        for (let i = 0; i < xy.length; i++) {
          const j = (i + 1) % xy.length;
          sum += xy[i][0] * xy[j][1] - xy[j][0] * xy[i][1];
        }
        areaM2 = Math.abs(sum) / 2;
      }

      return {
        mode: this.measureMode,
        points: pts,
        segments,
        totalDistanceM,
        totalEastM,
        totalNorthM,
        direct,
        areaM2
      };
    }

    _notifyMeasureChange() {
      if (this.onMeasureChange) {
        this.onMeasureChange(this.getMeasureStats());
      }
    }

    resetWorld() {
      this.centerLat = 30;
      this.centerLon = 25;
      this.zoom = 1.15;
      this.render();
    }

    fitPoints() {
      const pts = [...this.savedPoints];
      if (this.myLocation) pts.push(this.myLocation);
      if (!pts.length && this.activePoint) pts.push(this.activePoint);
      if (!pts.length) return false;
      if (pts.length === 1) {
        this.focusOn(pts[0].lat, pts[0].lon, 40);
        return true;
      }
      let minLat = 90, maxLat = -90, minLon = 180, maxLon = -180;
      for (const p of pts) {
        if (p.lat < minLat) minLat = p.lat;
        if (p.lat > maxLat) maxLat = p.lat;
        if (p.lon < minLon) minLon = p.lon;
        if (p.lon > maxLon) maxLon = p.lon;
      }
      const cLat = (minLat + maxLat) / 2;
      const cLon = (minLon + maxLon) / 2;
      const cosF = Math.max(0.25, Math.cos((cLat * Math.PI) / 180));
      const dLat = Math.max(0.002, (maxLat - minLat) * 1.45);
      const dLon = Math.max(0.003, (maxLon - minLon) * 1.45) * cosF;
      const zLat = (this.height / dLat) * (360 / this.width);
      const zLon = 360 / dLon;
      this.centerLat = Math.max(-83, Math.min(83, cLat));
      this.centerLon = this._clampLon(cLon);
      this.zoom = Math.max(1.0, Math.min(MAX_ZOOM, Math.min(zLat, zLon)));
      this.render();
      return true;
    }

    setActivePoint(lat, lon, label) {
      this.activePoint = { lat, lon, label: label || '' };
      this.render();
    }

    setMyLocation(lat, lon, accuracyM, manual = false) {
      if (lat === null || lon === null) {
        this.myLocation = null;
      } else {
        this.myLocation = { lat, lon, accuracyM: accuracyM || null, manual };
      }
      this.render();
    }

    setCepOverlay(overlay) {
      this.cepOverlay = overlay || null;
      this.render();
    }

    fitRadius(lat, lon, radiusM) {
      const rDeg = Math.max(0.0008, (radiusM * 2.8) / 111320);
      const zLat = (this.height / (rDeg * 2)) * (360 / this.width);
      const zLon = 360 / (rDeg * 2 * this._cosFactor());
      this.focusOn(lat, lon, Math.max(1.2, Math.min(MAX_ZOOM, Math.min(zLat, zLon))));
    }

    setSavedPoints(points) {
      this.savedPoints = points || [];
      this.render();
    }

    setMeasureLine(line) {
      this.measureLine = line;
      this.render();
    }

    _pickNiceStep(rawStep, steps) {
      for (const s of steps) {
        if (s >= rawStep) return s;
      }
      return steps[steps.length - 1];
    }

    _drawDegreeGrid(ctx, w, h) {
      const pxDeg = this._pxPerDeg();
      const targetPx = 78;
      const degSteps = [0.0005, 0.001, 0.002, 0.005, 0.01, 0.02, 0.05, 0.1, 0.25, 0.5, 1, 2, 5, 6, 10, 15, 30];
      const latStep = this._pickNiceStep(targetPx / pxDeg, degSteps);
      const lonStep = this._pickNiceStep(targetPx / (pxDeg * this._cosFactor()), degSteps);

      const tl = this.screenToLatLon(0, 0);
      const br = this.screenToLatLon(w, h);
      const minLat = Math.max(-84, Math.floor(br.lat / latStep) * latStep);
      const maxLat = Math.min(84, Math.ceil(tl.lat / latStep) * latStep);
      const minLon = Math.max(-180, Math.floor(tl.lon / lonStep) * lonStep);
      const maxLon = Math.min(180, Math.ceil(br.lon / lonStep) * lonStep);

      const decimals = latStep < 0.01 ? 4 : latStep < 0.1 ? 3 : latStep < 1 ? 2 : 0;

      ctx.save();
      ctx.font = '10px ui-monospace, SFMono-Regular, Menlo, monospace';

      // Sub-grid lines
      ctx.strokeStyle = 'rgba(120, 170, 205, 0.18)';
      ctx.lineWidth = 1;
      for (let lon = minLon; lon <= maxLon + lonStep * 0.5; lon += lonStep) {
        if (lon < -180 || lon > 180) continue;
        const p = this.latLonToScreen(this.centerLat, lon);
        if (p.x < -5 || p.x > w + 5) continue;
        ctx.beginPath();
        ctx.moveTo(p.x, 0);
        ctx.lineTo(p.x, h);
        ctx.stroke();

        ctx.fillStyle = 'rgba(165, 205, 230, 0.72)';
        const lbl = `${lon.toFixed(decimals)}°`;
        if (p.x > 24 && p.x < w - 34) ctx.fillText(lbl, p.x + 3, 13);
      }

      for (let lat = minLat; lat <= maxLat + latStep * 0.5; lat += latStep) {
        if (lat < -84 || lat > 84) continue;
        const p = this.latLonToScreen(lat, this.centerLon);
        if (p.y < -5 || p.y > h + 5) continue;
        ctx.beginPath();
        ctx.moveTo(0, p.y);
        ctx.lineTo(w, p.y);
        ctx.stroke();

        ctx.fillStyle = 'rgba(165, 205, 230, 0.72)';
        const lbl = `${lat.toFixed(decimals)}°`;
        if (p.y > 22 && p.y < h - 22) ctx.fillText(lbl, 5, p.y - 3);
      }

      // Highlight major 6° UTM zone boundaries when visible
      if (this.zoom >= 1.5 && this.zoom < 120) {
        ctx.strokeStyle = 'rgba(56, 189, 248, 0.25)';
        ctx.lineWidth = 1.2;
        for (let lon = -180; lon <= 180; lon += 6) {
          const p = this.latLonToScreen(this.centerLat, lon);
          if (p.x < 0 || p.x > w) continue;
          ctx.beginPath();
          ctx.moveTo(p.x, 0);
          ctx.lineTo(p.x, h);
          ctx.stroke();
        }
      }
      ctx.restore();
    }

    _drawUtmMetricGrid(ctx, w, h) {
      const Geo = window.MevziGeo;
      if (!Geo || Math.abs(this.centerLat) > 80) {
        this._drawDegreeGrid(ctx, w, h);
        return;
      }

      let centerUtm;
      try {
        centerUtm = Geo.latLonToUtm(this.centerLat, this.centerLon);
      } catch (_) {
        this._drawDegreeGrid(ctx, w, h);
        return;
      }

      const zone = centerUtm.zone;
      const hemi = centerUtm.hemisphere === 'S' ? 'SOUTH' : 'NORTH';
      const mpp = this._metersPerPixel();
      const targetMeters = mpp * 85;
      const metricSteps = [10, 25, 50, 100, 250, 500, 1000, 2000, 5000, 10000, 25000, 50000, 100000];
      const step = this._pickNiceStep(targetMeters, metricSteps);

      const halfW = (w / 2) * mpp * 1.25;
      const halfH = (h / 2) * mpp * 1.25;

      const minE = Math.max(100000, Math.floor((centerUtm.easting - halfW) / step) * step);
      const maxE = Math.min(900000, Math.ceil((centerUtm.easting + halfW) / step) * step);
      const minN = Math.max(0, Math.floor((centerUtm.northing - halfH) / step) * step);
      const maxN = Math.min(10000000, Math.ceil((centerUtm.northing + halfH) / step) * step);

      ctx.save();
      ctx.font = '10px ui-monospace, SFMono-Regular, Menlo, monospace';

      // Vertical Easting lines
      for (let e = minE; e <= maxE; e += step) {
        try {
          const pBot = Geo.utmToLatLon(zone, e, minN, hemi);
          const pTop = Geo.utmToLatLon(zone, e, maxN, hemi);
          const s1 = this.latLonToScreen(pBot.lat, pBot.lon);
          const s2 = this.latLonToScreen(pTop.lat, pTop.lon);
          const isMajor = (e % (step * 5) === 0);
          ctx.strokeStyle = isMajor ? 'rgba(56, 189, 248, 0.34)' : 'rgba(120, 175, 210, 0.18)';
          ctx.lineWidth = isMajor ? 1.25 : 0.9;
          ctx.beginPath();
          ctx.moveTo(s1.x, s1.y);
          ctx.lineTo(s2.x, s2.y);
          ctx.stroke();

          // Label at top edge
          const midLat = this.screenToLatLon(0, 14).lat;
          const topPt = Geo.utmToLatLon(zone, e, centerUtm.northing + (midLat - this.centerLat) * 111000, hemi);
          const sp = this.latLonToScreen(topPt.lat, topPt.lon);
          if (sp.x > 36 && sp.x < w - 46) {
            ctx.fillStyle = 'rgba(147, 210, 245, 0.85)';
            const lbl = step >= 1000 ? `${Math.round(e / 1000)}kE` : `${Math.round(e)}E`;
            ctx.fillText(lbl, sp.x + 3, 13);
          }
        } catch (_) {}
      }

      // Horizontal Northing lines
      for (let n = minN; n <= maxN; n += step) {
        try {
          const pLeft = Geo.utmToLatLon(zone, minE, n, hemi);
          const pRight = Geo.utmToLatLon(zone, maxE, n, hemi);
          const s1 = this.latLonToScreen(pLeft.lat, pLeft.lon);
          const s2 = this.latLonToScreen(pRight.lat, pRight.lon);
          const isMajor = (n % (step * 5) === 0);
          ctx.strokeStyle = isMajor ? 'rgba(56, 189, 248, 0.34)' : 'rgba(120, 175, 210, 0.18)';
          ctx.lineWidth = isMajor ? 1.25 : 0.9;
          ctx.beginPath();
          ctx.moveTo(s1.x, s1.y);
          ctx.lineTo(s2.x, s2.y);
          ctx.stroke();

          const pt = Geo.utmToLatLon(zone, centerUtm.easting, n, hemi);
          const sp = this.latLonToScreen(pt.lat, pt.lon);
          if (sp.y > 24 && sp.y < h - 26) {
            ctx.fillStyle = 'rgba(147, 210, 245, 0.85)';
            const lbl = step >= 1000 ? `${Math.round(n / 1000)}kN` : `${Math.round(n)}N`;
            ctx.fillText(lbl, 5, sp.y - 3);
          }
        } catch (_) {}
      }

      // Small grid interval badge top-right
      const stepLabel = step >= 1000 ? `UTM Z${zone}${centerUtm.band} · Grid: ${step / 1000} km` : `UTM Z${zone}${centerUtm.band} · Grid: ${step} m`;
      const tw = ctx.measureText(stepLabel).width + 10;
      ctx.fillStyle = 'rgba(11, 18, 25, 0.78)';
      ctx.fillRect(w - tw - 8, 6, tw, 17);
      ctx.fillStyle = '#7dd3fc';
      ctx.fillText(stepLabel, w - tw - 3, 18);

      ctx.restore();
    }

    _drawScaleBar(ctx, w, h) {
      const mpp = this._metersPerPixel();
      const targetM = mpp * 100;
      const niceSteps = [5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000, 50000, 100000, 200000, 500000, 1000000, 2000000];
      let barM = niceSteps[0];
      for (const s of niceSteps) {
        if (s <= targetM * 1.35) barM = s;
      }
      const barPx = Math.max(28, Math.min(160, barM / mpp));
      const label = barM >= 1000 ? `${barM / 1000} km` : `${barM} m`;

      const x = w - barPx - 12;
      const y = h - 12;
      ctx.save();
      ctx.fillStyle = 'rgba(11, 18, 25, 0.78)';
      ctx.fillRect(x - 6, y - 18, barPx + 12, 23);
      ctx.strokeStyle = '#e2e8f0';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(x, y - 5);
      ctx.lineTo(x, y);
      ctx.lineTo(x + barPx, y);
      ctx.lineTo(x + barPx, y - 5);
      ctx.stroke();

      ctx.font = 'bold 10px ui-monospace, monospace';
      ctx.fillStyle = '#e2e8f0';
      ctx.fillText(label, x + (barPx - ctx.measureText(label).width) / 2, y - 6);
      ctx.restore();
    }

    render() {
      const ctx = this.ctx;
      const w = this.width;
      const h = this.height;
      if (!w || !h) return;

      // Background (sea)
      ctx.fillStyle = '#0e1720';
      ctx.fillRect(0, 0, w, h);

      // 1) Countries polygons (drawn underneath tactical grid so grid lines stay readable at all zoom levels)
      if (this.countries.length) {
        ctx.save();
        for (const c of this.countries) {
          const isTr = c.c === 'TR';
          ctx.fillStyle = isTr ? '#1b2f3b' : '#15222c';
          ctx.strokeStyle = isTr ? '#4d8aa8' : '#2a4052';
          ctx.lineWidth = isTr ? 1.4 : 0.85;

          ctx.beginPath();
          for (const ring of c.r) {
            let started = false;
            for (let i = 0; i < ring.length; i++) {
              const pt = this.latLonToScreen(ring[i][1], ring[i][0]);
              if (!started) {
                ctx.moveTo(pt.x, pt.y);
                started = true;
              } else {
                ctx.lineTo(pt.x, pt.y);
              }
            }
            ctx.closePath();
          }
          ctx.fill();
          ctx.stroke();
        }
        ctx.restore();
      }

      // 2) Adaptive Grid (Metric UTM when zoomed in or forced, Degree grid at wide zoom)
      if (this.gridMode !== 'off') {
        const useUtmGrid = this.gridMode === 'utm' || (this.gridMode === 'auto' && this.zoom >= 16);
        if (useUtmGrid) {
          this._drawUtmMetricGrid(ctx, w, h);
        } else {
          this._drawDegreeGrid(ctx, w, h);
        }
      }

      // 3) Saved pins
      for (const sp of this.savedPoints) {
        const p = this.latLonToScreen(sp.lat, sp.lon);
        if (p.x < -30 || p.x > w + 30 || p.y < -30 || p.y > h + 30) continue;
        const pinColor = sp.color || '#eab308';
        ctx.save();

        ctx.fillStyle = 'rgba(0, 0, 0, 0.45)';
        ctx.beginPath();
        ctx.ellipse(p.x, p.y + 1, 5, 2.2, 0, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = pinColor;
        ctx.strokeStyle = '#070d12';
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.moveTo(p.x, p.y);
        ctx.bezierCurveTo(p.x - 8, p.y - 8, p.x - 8, p.y - 18, p.x, p.y - 18);
        ctx.bezierCurveTo(p.x + 8, p.y - 18, p.x + 8, p.y - 8, p.x, p.y);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();

        ctx.fillStyle = '#0b1219';
        ctx.beginPath();
        ctx.arc(p.x, p.y - 12, 2.4, 0, Math.PI * 2);
        ctx.fill();

        ctx.font = 'bold 11px system-ui, sans-serif';
        const tw = ctx.measureText(sp.name).width;
        const lx = p.x + 9;
        const ly = p.y - 17;
        ctx.fillStyle = 'rgba(11, 18, 25, 0.88)';
        ctx.strokeStyle = pinColor;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.roundRect(lx, ly, tw + 10, 17, 4);
        ctx.fill();
        ctx.stroke();

        ctx.fillStyle = '#f1f5f9';
        ctx.fillText(sp.name, lx + 5, ly + 12);
        ctx.restore();
      }

      // 4) Measure line + East (ΔE) & North (ΔN) orthogonal helper lines
      if (this.measureLine) {
        const p1 = this.latLonToScreen(this.measureLine.from.lat, this.measureLine.from.lon);
        const p2 = this.latLonToScreen(this.measureLine.to.lat, this.measureLine.to.lon);
        const corner = this.latLonToScreen(this.measureLine.from.lat, this.measureLine.to.lon);
        ctx.save();

        ctx.strokeStyle = 'rgba(250, 204, 21, 0.48)';
        ctx.lineWidth = 1.3;
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.moveTo(p1.x, p1.y);
        ctx.lineTo(corner.x, corner.y);
        ctx.lineTo(p2.x, p2.y);
        ctx.stroke();

        ctx.strokeStyle = '#38bdf8';
        ctx.lineWidth = 2.2;
        ctx.setLineDash([6, 4]);
        ctx.beginPath();
        ctx.moveTo(p1.x, p1.y);
        ctx.lineTo(p2.x, p2.y);
        ctx.stroke();
        ctx.setLineDash([]);

        ctx.fillStyle = '#38bdf8';
        ctx.beginPath();
        ctx.arc(p1.x, p1.y, 4, 0, Math.PI * 2);
        ctx.arc(p2.x, p2.y, 4, 0, Math.PI * 2);
        ctx.fill();

        const mx = (p1.x + p2.x) / 2;
        const my = (p1.y + p2.y) / 2;
        const txt = this.measureLine.distText || '';
        if (txt) {
          ctx.font = 'bold 11px ui-monospace, monospace';
          const tw = ctx.measureText(txt).width + 10;
          ctx.fillStyle = 'rgba(14, 23, 32, 0.92)';
          ctx.fillRect(mx - tw / 2, my - 20, tw, 19);
          ctx.strokeStyle = '#38bdf8';
          ctx.lineWidth = 1;
          ctx.strokeRect(mx - tw / 2, my - 20, tw, 19);
          ctx.fillStyle = '#e0f2fe';
          ctx.fillText(txt, mx - tw / 2 + 5, my - 6);
        }
        ctx.restore();
      }

      // 4b) Current Location (prominent blue GPS beacon + accuracy circle when zoomed in)
      if (this.myLocation) {
        const gp = this.latLonToScreen(this.myLocation.lat, this.myLocation.lon);
        ctx.save();

        // Accuracy radius in meters (clamped for visual clarity)
        if (this.myLocation.accuracyM && this.myLocation.accuracyM > 1) {
          const accPx = Math.min(120, Math.max(15, this.myLocation.accuracyM / this._metersPerPixel()));
          ctx.fillStyle = 'rgba(56, 189, 248, 0.16)';
          ctx.strokeStyle = 'rgba(56, 189, 248, 0.55)';
          ctx.lineWidth = 1.2;
          ctx.beginPath();
          ctx.arc(gp.x, gp.y, accPx, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
        } else {
          ctx.fillStyle = 'rgba(56, 189, 248, 0.24)';
          ctx.strokeStyle = '#38bdf8';
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.arc(gp.x, gp.y, 16, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
        }

        ctx.fillStyle = '#0ea5e9';
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 2.4;
        ctx.beginPath();
        ctx.arc(gp.x, gp.y, 6.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();

        const locLabel = this.myLocation.manual
          ? 'Konumum (Manuel)'
          : (this.myLocation.accuracyM ? `Konumum (±${Math.round(this.myLocation.accuracyM)}m)` : 'Konumum');
        ctx.font = 'bold 11px system-ui, sans-serif';
        const tw = ctx.measureText(locLabel).width;
        ctx.fillStyle = 'rgba(7, 25, 40, 0.92)';
        ctx.strokeStyle = '#38bdf8';
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.roundRect(gp.x + 12, gp.y - 10, tw + 12, 19, 4);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = '#e0f2fe';
        ctx.fillText(locLabel, gp.x + 18, gp.y + 3);
        ctx.restore();
      }

      // 4c) Multi-point Google Maps style Measure Distance path
      if (this.measurePath.length > 0) {
        const Geo = window.MevziGeo;
        const pts = this.measurePath;
        ctx.save();

        // Polygon fill preview if 3+ points
        if (pts.length >= 3) {
          ctx.fillStyle = 'rgba(250, 204, 21, 0.08)';
          ctx.beginPath();
          pts.forEach((pt, idx) => {
            const s = this.latLonToScreen(pt.lat, pt.lon);
            if (idx === 0) ctx.moveTo(s.x, s.y);
            else ctx.lineTo(s.x, s.y);
          });
          ctx.closePath();
          ctx.fill();
        }

        // Solid white-outlined yellow polyline segments
        if (pts.length >= 2) {
          ctx.strokeStyle = 'rgba(7, 13, 18, 0.85)';
          ctx.lineWidth = 5;
          ctx.beginPath();
          pts.forEach((pt, idx) => {
            const s = this.latLonToScreen(pt.lat, pt.lon);
            if (idx === 0) ctx.moveTo(s.x, s.y);
            else ctx.lineTo(s.x, s.y);
          });
          ctx.stroke();

          ctx.strokeStyle = '#facc15';
          ctx.lineWidth = 2.6;
          ctx.beginPath();
          pts.forEach((pt, idx) => {
            const s = this.latLonToScreen(pt.lat, pt.lon);
            if (idx === 0) ctx.moveTo(s.x, s.y);
            else ctx.lineTo(s.x, s.y);
          });
          ctx.stroke();

          // Segment midpoint distance + bearing pills
          ctx.font = 'bold 10.5px ui-monospace, monospace';
          for (let i = 1; i < pts.length; i++) {
            const s1 = this.latLonToScreen(pts[i - 1].lat, pts[i - 1].lon);
            const s2 = this.latLonToScreen(pts[i].lat, pts[i].lon);
            if (Math.hypot(s2.x - s1.x, s2.y - s1.y) < 38) continue;
            const res = Geo ? Geo.distanceAndBearing(pts[i - 1].lat, pts[i - 1].lon, pts[i].lat, pts[i].lon) : null;
            if (!res) continue;
            const segTxt = res.distanceM >= 1000
              ? `${res.distanceKm.toFixed(2)} km · ${res.bearingDeg.toFixed(0)}°`
              : `${Math.round(res.distanceM)} m · ${res.bearingDeg.toFixed(0)}°`;
            const mx = (s1.x + s2.x) / 2;
            const my = (s1.y + s2.y) / 2;
            const tw = ctx.measureText(segTxt).width + 10;
            ctx.fillStyle = 'rgba(11, 18, 25, 0.9)';
            ctx.strokeStyle = '#facc15';
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.roundRect(mx - tw / 2, my - 9, tw, 17, 4);
            ctx.fill();
            ctx.stroke();
            ctx.fillStyle = '#fef9c3';
            ctx.fillText(segTxt, mx - tw / 2 + 5, my + 3);
          }
        }

        // Live rubber-band preview line to cursor while measureMode is active
        if (this.measureMode && this.hoverLatLon) {
          const last = pts[pts.length - 1];
          const s1 = this.latLonToScreen(last.lat, last.lon);
          const s2 = this.latLonToScreen(this.hoverLatLon.lat, this.hoverLatLon.lon);
          ctx.strokeStyle = 'rgba(250, 204, 21, 0.72)';
          ctx.lineWidth = 1.8;
          ctx.setLineDash([5, 5]);
          ctx.beginPath();
          ctx.moveTo(s1.x, s1.y);
          ctx.lineTo(s2.x, s2.y);
          ctx.stroke();
          ctx.setLineDash([]);

          if (Geo && Math.hypot(s2.x - s1.x, s2.y - s1.y) > 24) {
            const res = Geo.distanceAndBearing(last.lat, last.lon, this.hoverLatLon.lat, this.hoverLatLon.lon);
            const liveTxt = res.distanceM >= 1000
              ? `+${res.distanceKm.toFixed(2)} km · ${res.bearingDeg.toFixed(1)}°`
              : `+${Math.round(res.distanceM)} m · ${res.bearingDeg.toFixed(1)}°`;
            ctx.font = 'bold 10.5px ui-monospace, monospace';
            const tw = ctx.measureText(liveTxt).width + 10;
            ctx.fillStyle = 'rgba(11, 18, 25, 0.88)';
            ctx.fillRect(s2.x + 10, s2.y - 22, tw, 17);
            ctx.fillStyle = '#fde047';
            ctx.fillText(liveTxt, s2.x + 15, s2.y - 10);
          }
        }

        // Numbered draggable vertex circles
        ctx.font = 'bold 10px ui-monospace, monospace';
        pts.forEach((pt, idx) => {
          const s = this.latLonToScreen(pt.lat, pt.lon);
          ctx.fillStyle = '#0b1219';
          ctx.strokeStyle = '#facc15';
          ctx.lineWidth = 2.4;
          ctx.beginPath();
          ctx.arc(s.x, s.y, 8, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();

          const num = String(idx + 1);
          const nw = ctx.measureText(num).width;
          ctx.fillStyle = '#fef9c3';
          ctx.fillText(num, s.x - nw / 2, s.y + 3.5);
        });

        ctx.restore();
      }

      // 4d) CEP50 & R95 ballistic dispersion circles + MPI marker
      if (this.cepOverlay && this.cepOverlay.center) {
        const cep = this.cepOverlay;
        const cp = this.latLonToScreen(cep.center.lat, cep.center.lon);
        const mpp = this._metersPerPixel();
        ctx.save();

        // R95 outer dashed ring
        if (cep.r95M > 0) {
          const r95Px = cep.r95M / mpp;
          if (r95Px >= 4 && r95Px < 4000) {
            ctx.strokeStyle = 'rgba(249, 115, 22, 0.5)';
            ctx.lineWidth = 1.3;
            ctx.setLineDash([5, 5]);
            ctx.beginPath();
            ctx.arc(cp.x, cp.y, r95Px, 0, Math.PI * 2);
            ctx.stroke();
            ctx.setLineDash([]);
          }
        }

        // CEP50 main filled circle
        if (cep.cep50M > 0) {
          const cepPx = Math.max(4, cep.cep50M / mpp);
          if (cepPx < 4000) {
            ctx.fillStyle = 'rgba(249, 115, 22, 0.14)';
            ctx.strokeStyle = '#f97316';
            ctx.lineWidth = 2.2;
            ctx.beginPath();
            ctx.arc(cp.x, cp.y, cepPx, 0, Math.PI * 2);
            ctx.fill();
            ctx.stroke();

            const radLbl = cep.cep50M >= 1000
              ? `CEP50: ${(cep.cep50M / 1000).toFixed(3)} km`
              : `CEP50: ${cep.cep50M.toFixed(1)} m`;
            ctx.font = 'bold 11px ui-monospace, monospace';
            const tw = ctx.measureText(radLbl).width + 10;
            ctx.fillStyle = 'rgba(11, 18, 25, 0.9)';
            ctx.strokeStyle = '#f97316';
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.roundRect(cp.x - tw / 2, cp.y - cepPx - 21, tw, 18, 4);
            ctx.fill();
            ctx.stroke();
            ctx.fillStyle = '#fed7aa';
            ctx.fillText(radLbl, cp.x - tw / 2 + 5, cp.y - cepPx - 8);
          }
        }

        // MPI crosshair
        if (cep.mpi) {
          const mp = this.latLonToScreen(cep.mpi.lat, cep.mpi.lon);
          ctx.strokeStyle = '#fb923c';
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.moveTo(mp.x - 7, mp.y - 7);
          ctx.lineTo(mp.x + 7, mp.y + 7);
          ctx.moveTo(mp.x + 7, mp.y - 7);
          ctx.lineTo(mp.x - 7, mp.y + 7);
          ctx.stroke();

          ctx.font = 'bold 10.5px ui-monospace, monospace';
          ctx.fillStyle = '#fdba74';
          ctx.fillText('MPI', mp.x + 9, mp.y + 4);
        }

        ctx.restore();
      }

      // 5) Active point crosshair
      if (this.activePoint) {
        const p = this.latLonToScreen(this.activePoint.lat, this.activePoint.lon);
        ctx.save();
        ctx.strokeStyle = '#22c55e';
        ctx.lineWidth = 1.8;
        ctx.beginPath();
        ctx.arc(p.x, p.y, 8, 0, Math.PI * 2);
        ctx.stroke();

        ctx.beginPath();
        ctx.moveTo(p.x - 13, p.y);
        ctx.lineTo(p.x - 4, p.y);
        ctx.moveTo(p.x + 4, p.y);
        ctx.lineTo(p.x + 13, p.y);
        ctx.moveTo(p.x, p.y - 13);
        ctx.lineTo(p.x, p.y - 4);
        ctx.moveTo(p.x, p.y + 4);
        ctx.lineTo(p.x, p.y + 13);
        ctx.stroke();

        ctx.fillStyle = '#22c55e';
        ctx.beginPath();
        ctx.arc(p.x, p.y, 2.5, 0, Math.PI * 2);
        ctx.fill();

        const hasSamePin = this.savedPoints.some(
          (sp) => Math.abs(sp.lat - this.activePoint.lat) < 1e-5 && Math.abs(sp.lon - this.activePoint.lon) < 1e-5
        ) || (this.myLocation && Math.abs(this.myLocation.lat - this.activePoint.lat) < 1e-5 && Math.abs(this.myLocation.lon - this.activePoint.lon) < 1e-5);

        if (this.activePoint.label && !hasSamePin) {
          ctx.font = 'bold 11px ui-monospace, monospace';
          ctx.fillStyle = '#bbf7d0';
          ctx.fillText(this.activePoint.label, p.x + 12, p.y - 8);
        }
        ctx.restore();
      }

      // 6) Pick-Location or Measure-Mode top banner
      if (this.pickLocationMode) {
        ctx.save();
        const msg = 'Haritada bulunduğunuz yere tıklayın (Konumum olarak işaretlenecek)';
        ctx.font = 'bold 11.5px system-ui, sans-serif';
        const tw = ctx.measureText(msg).width + 20;
        ctx.fillStyle = 'rgba(14, 165, 233, 0.92)';
        ctx.fillRect((w - tw) / 2, 28, tw, 24);
        ctx.fillStyle = '#061522';
        ctx.fillText(msg, (w - tw) / 2 + 10, 44);
        ctx.restore();
      } else if (this.measureMode) {
        ctx.save();
        const msg = this.measurePath.length === 0
          ? 'Ölçüm Modu: Nokta eklemek için haritaya veya pinlere tıklayın'
          : 'Ölçüm Modu: Tıkla: nokta ekle · Sürükle: noktayı taşı · Sağ tık: geri al';
        ctx.font = 'bold 11px system-ui, sans-serif';
        const tw = ctx.measureText(msg).width + 18;
        ctx.fillStyle = 'rgba(250, 204, 21, 0.92)';
        ctx.fillRect((w - tw) / 2, 26, tw, 22);
        ctx.fillStyle = '#1a1400';
        ctx.fillText(msg, (w - tw) / 2 + 9, 41);
        ctx.restore();
      }

      // 7) Scale Bar & Footer
      this._drawScaleBar(ctx, w, h);

      ctx.save();
      ctx.font = '10px ui-monospace, monospace';
      ctx.fillStyle = 'rgba(180, 205, 220, 0.8)';
      ctx.fillText(`Merkez: ${this.centerLat.toFixed(4)}°, ${this.centerLon.toFixed(4)}°  |  Pin: ${this.savedPoints.length}`, 8, h - 8);
      ctx.restore();
    }
  }

  return { OfflineMap };
});
