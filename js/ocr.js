/**
 * Mevzi — %100 Offline Multi-Pass Adaptive Image OCR Engine (Local Tesseract.js WASM)
 * Pass 1: Moire-suppressed grayscale + PSM 11 (Sparse text — ideal for controller/map UI photos)
 * Pass 2: Local Adaptive Threshold (Integral Image) + PSM 6 (isolates dark text on light cards/paper)
 * Pass 3: Inverted Local Adaptive Threshold + PSM 11 (isolates bright text on dark screens)
 * Stops immediately as soon as a valid coordinate is found!
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.MevziOCR = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  let workerPromise = null;

  function assetUrl(relPath) {
    return new URL(relPath, window.location.href).href;
  }

  async function getWorker(onProgress) {
    if (typeof window.Tesseract === 'undefined') {
      throw new Error('Tesseract.js lokal kütüphanesi yüklenemedi.');
    }
    if (!workerPromise) {
      const workerPath = assetUrl('./assets/tesseract/worker.min.js');
      const corePath = assetUrl('./assets/tesseract/tesseract-core-lstm.wasm.js');
      const langPath = assetUrl('./assets/tesseract');

      workerPromise = window.Tesseract.createWorker('eng', 1, {
        workerPath,
        corePath,
        langPath,
        workerBlobURL: false,
        cacheMethod: 'none',
        logger: (m) => {
          if (onProgress && m && typeof m.progress === 'number') {
            onProgress(Math.round(m.progress * 100), m.status || 'işleniyor');
          }
        }
      }).then(async (worker) => {
        try {
          await worker.setParameters({ user_defined_dpi: '300' });
        } catch (_) {}
        return worker;
      }).catch((err) => {
        workerPromise = null;
        throw err;
      });
    }
    return workerPromise;
  }

  function loadImageElement(imageSource) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      let objectUrl = null;
      img.onload = () => {
        if (objectUrl) URL.revokeObjectURL(objectUrl);
        resolve(img);
      };
      img.onerror = () => {
        if (objectUrl) URL.revokeObjectURL(objectUrl);
        reject(new Error('Görsel okunamadı.'));
      };
      if (imageSource instanceof Blob) {
        objectUrl = URL.createObjectURL(imageSource);
        img.src = objectUrl;
      } else if (typeof imageSource === 'string') {
        img.src = imageSource;
      } else {
        reject(new Error('Desteklenmeyen görsel formatı.'));
      }
    });
  }

  /**
   * Extract base grayscale buffer with clean scaling + 24px margin padding
   */
  function buildGrayscaleBuffer(img, maxDim = 1400) {
    const w = img.naturalWidth || img.width;
    const h = img.naturalHeight || img.height;
    let scale = 1;
    if (Math.max(w, h) < 420) {
      scale = 2;
    } else if (Math.max(w, h) > maxDim) {
      scale = maxDim / Math.max(w, h);
    }

    const pad = 24;
    const drawW = Math.round(w * scale);
    const drawH = Math.round(h * scale);
    const cw = drawW + pad * 2;
    const ch = drawH + pad * 2;

    const canvas = document.createElement('canvas');
    canvas.width = cw;
    canvas.height = ch;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, cw, ch);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, pad, pad, drawW, drawH);

    const imgData = ctx.getImageData(0, 0, cw, ch);
    const d = imgData.data;
    const gray = new Uint8Array(cw * ch);
    for (let i = 0, p = 0; i < d.length; i += 4, p++) {
      gray[p] = Math.round(0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]);
    }
    return { cw, ch, gray, canvas, ctx };
  }

  /**
   * Fast 3x3 Gaussian blur to suppress LCD/camera moire stripes while preserving bold digits
   */
  function gaussian3x3(gray, w, h) {
    const out = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) {
      const ym = y > 0 ? y - 1 : 0;
      const yp = y < h - 1 ? y + 1 : h - 1;
      for (let x = 0; x < w; x++) {
        const xm = x > 0 ? x - 1 : 0;
        const xp = x < w - 1 ? x + 1 : w - 1;
        const sum =
          gray[ym * w + xm] + 2 * gray[ym * w + x] + gray[ym * w + xp] +
          2 * gray[y * w + xm] + 4 * gray[y * w + x] + 2 * gray[y * w + xp] +
          gray[yp * w + xm] + 2 * gray[yp * w + x] + gray[yp * w + xp];
        out[y * w + x] = sum >> 4;
      }
    }
    return out;
  }

  /**
   * O(W*H) Integral-Image Local Adaptive Threshold
   * Removes uneven lighting, satellite map background & moire bands completely.
   * invert=false -> isolates DARK text on LIGHT background
   * invert=true  -> isolates BRIGHT text on DARK background
   */
  function localAdaptiveThreshold(gray, w, h, radius = 14, delta = 18, invert = false) {
    const integral = new Float64Array((w + 1) * (h + 1));
    const stride = w + 1;
    for (let y = 0; y < h; y++) {
      let rowSum = 0;
      const rowOff = y * w;
      const iRow = (y + 1) * stride;
      const iPrev = y * stride;
      for (let x = 0; x < w; x++) {
        rowSum += gray[rowOff + x];
        integral[iRow + x + 1] = integral[iPrev + x + 1] + rowSum;
      }
    }

    const out = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) {
      const y1 = Math.max(0, y - radius);
      const y2 = Math.min(h - 1, y + radius);
      const iY1 = y1 * stride;
      const iY2 = (y2 + 1) * stride;
      const rowOff = y * w;
      for (let x = 0; x < w; x++) {
        const x1 = Math.max(0, x - radius);
        const x2 = Math.min(w - 1, x + radius);
        const area = (x2 - x1 + 1) * (y2 - y1 + 1);
        const sum = integral[iY2 + x2 + 1] - integral[iY1 + x2 + 1] - integral[iY2 + x1] + integral[iY1 + x1];
        const mean = sum / area;
        const val = gray[rowOff + x];
        if (!invert) {
          out[rowOff + x] = (val < mean - delta) ? 0 : 255;
        } else {
          out[rowOff + x] = (val > mean + delta) ? 0 : 255;
        }
      }
    }
    return out;
  }

  function contrastStretch(gray) {
    let minG = 255, maxG = 0;
    for (let i = 0; i < gray.length; i++) {
      if (gray[i] < minG) minG = gray[i];
      if (gray[i] > maxG) maxG = gray[i];
    }
    const span = Math.max(1, maxG - minG);
    const out = new Uint8Array(gray.length);
    for (let i = 0; i < gray.length; i++) {
      out[i] = Math.round(((gray[i] - minG) / span) * 255);
    }
    return out;
  }

  function writeGrayToCanvas(gray, cw, ch) {
    const canvas = document.createElement('canvas');
    canvas.width = cw;
    canvas.height = ch;
    const ctx = canvas.getContext('2d');
    const imgData = ctx.createImageData(cw, ch);
    const d = imgData.data;
    for (let i = 0, p = 0; p < gray.length; p++, i += 4) {
      const v = gray[p];
      d[i] = d[i + 1] = d[i + 2] = v;
      d[i + 3] = 255;
    }
    ctx.putImageData(imgData, 0, 0);
    return canvas;
  }

  async function runSinglePass(worker, canvas, psm) {
    try {
      await worker.setParameters({ tessedit_pageseg_mode: String(psm) });
    } catch (_) {}
    const res = await worker.recognize(canvas);
    const text = (res && res.data && res.data.text) ? res.data.text.trim() : '';
    const confidence = (res && res.data && typeof res.data.confidence === 'number') ? res.data.confidence : 0;
    return { text, confidence, previewDataUrl: canvas.toDataURL('image/png') };
  }

  /**
   * Smart Multi-Pass Offline OCR:
   * Automatically escalates through 3 specialized passes if no valid coordinate is extracted yet.
   */
  async function recognize(imageSource, options = {}, onProgress) {
    const parseOpts = options.parseOpts || {};
    const Geo = window.MevziGeo;
    const hasCoord = (txt) => Geo && Geo.extractAllCoordinates(txt, parseOpts).length > 0;

    if (onProgress) onProgress(5, 'Görsel hazırlanıyor...');
    const img = await loadImageElement(imageSource);
    const base = buildGrayscaleBuffer(img, 1400);
    const smooth = gaussian3x3(base.gray, base.cw, base.ch);

    if (onProgress) onProgress(15, 'Offline OCR motoru hazırlanıyor...');
    const worker = await getWorker(null);

    // Pass 1: Moire-suppressed contrast-stretched grayscale + PSM 11 (Sparse text — best for UI/controller photos)
    if (onProgress) onProgress(30, 'Tarama 1/3 (Dağınık metin)...');
    const pass1Canvas = writeGrayToCanvas(contrastStretch(smooth), base.cw, base.ch);
    const r1 = await runSinglePass(worker, pass1Canvas, 11);
    if (hasCoord(r1.text)) {
      if (onProgress) onProgress(100, 'Koordinat bulundu');
      return { ...r1, passUsed: 1 };
    }

    // Pass 2: Local Adaptive Threshold (eliminates map background, shadows & moire completely) + PSM 6
    if (onProgress) onProgress(60, 'Tarama 2/3 (Adaptif moiré filtresi)...');
    const adaptLight = localAdaptiveThreshold(smooth, base.cw, base.ch, 15, 18, false);
    const pass2Canvas = writeGrayToCanvas(adaptLight, base.cw, base.ch);
    const r2 = await runSinglePass(worker, pass2Canvas, 6);
    if (hasCoord(r2.text)) {
      if (onProgress) onProgress(100, 'Koordinat bulundu');
      return { ...r2, passUsed: 2 };
    }

    // Pass 3: Inverted Local Adaptive Threshold (bright text on dark screens / night mode) + PSM 11
    if (onProgress) onProgress(85, 'Tarama 3/3 (Koyu ekran modu)...');
    const adaptDark = localAdaptiveThreshold(smooth, base.cw, base.ch, 15, 18, true);
    const pass3Canvas = writeGrayToCanvas(adaptDark, base.cw, base.ch);
    const r3 = await runSinglePass(worker, pass3Canvas, 11);
    if (hasCoord(r3.text)) {
      if (onProgress) onProgress(100, 'Koordinat bulundu');
      return { ...r3, passUsed: 3 };
    }

    // Fallback: return highest-confidence text across passes so user can still edit manually
    if (onProgress) onProgress(100, 'Tamamlandı');
    const best = [r1, r2, r3].sort((a, b) => (b.confidence || 0) - (a.confidence || 0))[0];
    return { ...best, passUsed: 0 };
  }

  return {
    recognize
  };
});
