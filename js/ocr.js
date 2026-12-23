/**
 * Mevzi — %100 Offline Image OCR Engine (Local Tesseract.js WASM + Canvas Preprocessing)
 * Zero external network calls at runtime.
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
          await worker.setParameters({
            tessedit_pageseg_mode: '6',
            user_defined_dpi: '300'
          });
        } catch (_) {}
        return worker;
      }).catch((err) => {
        workerPromise = null;
        throw err;
      });
    }
    return workerPromise;
  }

  /**
   * Preprocess image on Canvas to boost coordinate OCR accuracy
   */
  function preprocessImage(imageSource, options = {}) {
    const { threshold = false, invert = false, scaleUp = true } = options;

    return new Promise((resolve, reject) => {
      const img = new Image();
      let objectUrl = null;

      img.onload = () => {
        try {
          if (objectUrl) URL.revokeObjectURL(objectUrl);
          let w = img.naturalWidth || img.width;
          let h = img.naturalHeight || img.height;

          // Only upscale very small crops (integer 2x to keep glyph edges crisp); cap huge camera photos
          let scale = 1;
          if (scaleUp && Math.max(w, h) < 420) {
            scale = 2;
          } else if (Math.max(w, h) > 1800) {
            scale = 1800 / Math.max(w, h);
          }

          const pad = 24;
          const cw = Math.round(w * scale) + pad * 2;
          const ch = Math.round(h * scale) + pad * 2;

          const canvas = document.createElement('canvas');
          canvas.width = cw;
          canvas.height = ch;
          const ctx = canvas.getContext('2d', { willReadFrequently: true });
          ctx.fillStyle = invert ? '#000000' : '#ffffff';
          ctx.fillRect(0, 0, cw, ch);
          ctx.imageSmoothingEnabled = true;
          ctx.imageSmoothingQuality = 'high';
          ctx.drawImage(img, pad, pad, Math.round(w * scale), Math.round(h * scale));

          const imgData = ctx.getImageData(0, 0, cw, ch);
          const d = imgData.data;
          const hist = new Uint32Array(256);

          // 1) Grayscale + contrast histogram
          let minG = 255, maxG = 0;
          for (let i = 0; i < d.length; i += 4) {
            let g = Math.round(0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]);
            if (invert) g = 255 - g;
            d[i] = d[i + 1] = d[i + 2] = g;
            if (g < minG) minG = g;
            if (g > maxG) maxG = g;
          }

          const span = Math.max(1, maxG - minG);
          for (let i = 0; i < d.length; i += 4) {
            const stretched = Math.round(((d[i] - minG) / span) * 255);
            d[i] = d[i + 1] = d[i + 2] = stretched;
            hist[stretched]++;
          }

          // 2) Optional Otsu binarization
          if (threshold) {
            const total = cw * ch;
            let sum = 0;
            for (let t = 0; t < 256; t++) sum += t * hist[t];
            let sumB = 0, wB = 0, maxVar = 0, otsu = 128;
            for (let t = 0; t < 256; t++) {
              wB += hist[t];
              if (wB === 0) continue;
              const wF = total - wB;
              if (wF === 0) break;
              sumB += t * hist[t];
              const mB = sumB / wB;
              const mF = (sum - sumB) / wF;
              const between = wB * wF * (mB - mF) * (mB - mF);
              if (between > maxVar) {
                maxVar = between;
                otsu = t;
              }
            }
            for (let i = 0; i < d.length; i += 4) {
              const v = d[i] > otsu ? 255 : 0;
              d[i] = d[i + 1] = d[i + 2] = v;
            }
          }

          ctx.putImageData(imgData, 0, 0);
          resolve(canvas);
        } catch (err) {
          reject(err);
        }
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
   * Recognize text from image File/Blob/DataURL completely offline
   */
  async function recognize(imageSource, options = {}, onProgress) {
    if (onProgress) onProgress(5, 'Görsel hazırlanıyor...');
    const canvas = await preprocessImage(imageSource, options);

    if (onProgress) onProgress(15, 'Offline OCR motoru başlatılıyor...');
    const worker = await getWorker(onProgress);

    if (onProgress) onProgress(40, 'Metin taranıyor...');
    const res = await worker.recognize(canvas);

    if (onProgress) onProgress(100, 'Tamamlandı');
    const text = (res && res.data && res.data.text) ? res.data.text.trim() : '';
    const confidence = (res && res.data && typeof res.data.confidence === 'number') ? res.data.confidence : 0;

    return {
      text,
      confidence,
      previewDataUrl: canvas.toDataURL('image/png')
    };
  }

  return {
    recognize,
    preprocessImage
  };
});
