/*
 * spot-detect.js -- blob criterion for the DearSkin spot count.
 *
 * Replaces detectBlobs(), whose criterion was: sample a sparse grid, compare each
 * pixel with ONE pixel to its right, flag when |dR|+|dG|+|dB| > 50. That is a
 * horizontal edge detector. Eyebrows, nostrils, hairlines and shadow boundaries
 * all produce large horizontal differences; a round spot often does not, because
 * the probe can land inside it. Measured 27 Sep against 224 human marks on 20
 * photographs: 1.9% of its detections were near a human mark, and 25.2% were not
 * on skin at all (56.5% of the 'dark' ones).
 *
 * What a spot actually is, and what this measures instead:
 *   a small, roughly round REGION that is darker or redder than the skin
 *   immediately around it, sitting on skin.
 *
 * Each clause of that sentence is one stage below:
 *   region            -> connected components, not isolated samples
 *   small, round      -> area and shape limits, face-relative
 *   darker / redder   -> residual against a LOCAL background, so overall
 *                        lighting cancels instead of setting the threshold
 *   on skin           -> the YCrCb n HSV mask the ITA path already uses
 *
 * Isotropic by construction, so it has no preferred direction.
 */
(function (global) {
  'use strict';

  var DEFAULTS = {
    bgRadius:    9,     // local background window, face-relative px
    tDark:       4.0,   // L* below local background to count as dark
    tRed:        3.5,   // a* above local background to count as red
    minArea:     6,     // face-relative px^2
    maxArea:    420,
    minFill:     0.34,  // area / bounding-box area: rejects thin edges
    maxAspect:   3.0,   // bounding-box elongation
    minSkinFrac: 0.70   // fraction of the component's pixels that must be skin
  };

  function integral(src, w, h) {
    // (w+1)x(h+1) summed-area table, Float64 to stay exact for our magnitudes
    var I = new Float64Array((w + 1) * (h + 1));
    for (var y = 0; y < h; y++) {
      var rowSum = 0;
      for (var x = 0; x < w; x++) {
        rowSum += src[y * w + x];
        I[(y + 1) * (w + 1) + (x + 1)] = I[y * (w + 1) + (x + 1)] + rowSum;
      }
    }
    return I;
  }

  function boxMean(I, w, h, x, y, r) {
    var x0 = Math.max(0, x - r), y0 = Math.max(0, y - r);
    var x1 = Math.min(w - 1, x + r), y1 = Math.min(h - 1, y + r);
    var W = w + 1;
    var s = I[(y1 + 1) * W + (x1 + 1)] - I[y0 * W + (x1 + 1)]
          - I[(y1 + 1) * W + x0] + I[y0 * W + x0];
    return s / ((x1 - x0 + 1) * (y1 - y0 + 1));
  }

  /**
   * @param {ImageData} imageData  full canvas
   * @param {number} width,height  canvas size
   * @param {{startX,endX,startY,endY}} roi
   * @param {number} s             face-relative scale (ProgressManager.roiScale)
   * @param {function} skinMask    (rgbUint8, w, h) -> Uint8Array, 1 = skin
   * @param {function} rgbToLab    (r,g,b) -> {L,a,b}
   */
  function detectSpots(imageData, width, height, roi, s, skinMask, rgbToLab, opts) {
    var o = opts || {};
    var P = {};
    for (var k in DEFAULTS) P[k] = (o[k] !== undefined) ? o[k] : DEFAULTS[k];

    var x0 = roi ? roi.startX : Math.floor(width * 0.2);
    var x1 = roi ? roi.endX   : Math.floor(width * 0.8);
    var y0 = roi ? roi.startY : Math.floor(height * 0.2);
    var y1 = roi ? roi.endY   : Math.floor(height * 0.8);
    x0 = Math.max(0, x0); y0 = Math.max(0, y0);
    x1 = Math.min(width, x1); y1 = Math.min(height, y1);
    var w = x1 - x0, h = y1 - y0;
    if (w < 8 || h < 8) return [];

    // --- 1. crop, Lab, skin mask -------------------------------------------
    var n = w * h;
    var rgb = new Uint8Array(n * 3);
    var L = new Float32Array(n), A = new Float32Array(n);
    var d = imageData.data;
    for (var yy = 0; yy < h; yy++) {
      for (var xx = 0; xx < w; xx++) {
        var si = ((yy + y0) * width + (xx + x0)) * 4, di = yy * w + xx;
        var R = d[si], G = d[si + 1], B = d[si + 2];
        rgb[di * 3] = R; rgb[di * 3 + 1] = G; rgb[di * 3 + 2] = B;
        var lab = rgbToLab(R, G, B);
        L[di] = lab.L; A[di] = lab.a;
      }
    }
    var skin = skinMask(rgb, w, h);

    // --- 2. residual against a LOCAL background ----------------------------
    // Global lighting, and any slow shading gradient across the face, cancels.
    var r = Math.max(3, Math.round(P.bgRadius * s));
    var IL = integral(L, w, h), IA = integral(A, w, h);
    var flag = new Uint8Array(n);
    for (var y = 0; y < h; y++) {
      for (var x = 0; x < w; x++) {
        var i = y * w + x;
        if (!skin[i]) continue;
        var darker = boxMean(IL, w, h, x, y, r) - L[i];
        var redder = A[i] - boxMean(IA, w, h, x, y, r);
        if (darker > P.tDark || redder > P.tRed) flag[i] = 1;
      }
    }

    // --- 3. connected components (8-connected, iterative flood fill) -------
    var minArea = Math.max(3, P.minArea * s * s);
    var maxArea = P.maxArea * s * s;
    var labels = new Int32Array(n).fill(-1);
    var stack = new Int32Array(n);
    var out = [];

    for (var seed = 0; seed < n; seed++) {
      if (!flag[seed] || labels[seed] !== -1) continue;
      var sp = 0; stack[sp++] = seed; labels[seed] = seed;
      var area = 0, sumX = 0, sumY = 0, skinN = 0, sumD = 0;
      var bx0 = 1e9, by0 = 1e9, bx1 = -1, by1 = -1;
      while (sp > 0) {
        var p = stack[--sp];
        var px = p % w, py = (p / w) | 0;
        area++; sumX += px; sumY += py;
        if (skin[p]) skinN++;
        sumD += boxMean(IL, w, h, px, py, r) - L[p];
        if (px < bx0) bx0 = px; if (px > bx1) bx1 = px;
        if (py < by0) by0 = py; if (py > by1) by1 = py;
        for (var dy = -1; dy <= 1; dy++) {
          for (var dx = -1; dx <= 1; dx++) {
            if (!dx && !dy) continue;
            var nx = px + dx, ny = py + dy;
            if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
            var q = ny * w + nx;
            if (flag[q] && labels[q] === -1) { labels[q] = seed; stack[sp++] = q; }
          }
        }
      }

      // --- 4. shape and size: this is what rejects eyebrows and shadows ----
      if (area < minArea || area > maxArea) continue;
      var bw = bx1 - bx0 + 1, bh = by1 - by0 + 1;
      var fill = area / (bw * bh);
      var aspect = Math.max(bw / bh, bh / bw);
      if (fill < P.minFill) continue;          // long thin edge
      if (aspect > P.maxAspect) continue;      // streak, not a spot
      if (skinN / area < P.minSkinFrac) continue;

      var cx = sumX / area, cy = sumY / area;
      var meanDark = sumD / area;
      var lab = rgbToLab(rgb[(((cy | 0) * w + (cx | 0)) * 3)],
                         rgb[(((cy | 0) * w + (cx | 0)) * 3) + 1],
                         rgb[(((cy | 0) * w + (cx | 0)) * 3) + 2]);
      var type = 'unknown';
      if (A[(cy | 0) * w + (cx | 0)] - boxMean(IA, w, h, cx | 0, cy | 0, r) > P.tRed) type = 'red';
      else if (meanDark > P.tDark) type = 'dark';

      out.push({ x: cx + x0, y: cy + y0, area: area, fill: fill,
                 aspect: aspect, contrast: meanDark, type: type, lab: lab });
    }
    return out;
  }

  var API = { detectSpots: detectSpots, DEFAULTS: DEFAULTS };
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
  global.SpotDetect = API;
})(typeof globalThis !== 'undefined' ? globalThis : this);
