/*
 * pore-detect.js -- count pore-scale features, at a resolution where pores exist.
 *
 * WHY THIS REPLACES THE OLD PORE SCORE
 *   The previous measure was  poreScore = 100 - 1.5 * mean(Sobel magnitude) over a
 *   rectangle of the 600px analysis canvas. Measured (RUNBOOK Part 35):
 *     - at 600px the face is ~320px wide, so a pore spans well under one pixel. There was
 *       no pore in the image to measure.
 *     - averaging makes one long edge worth hundreds of small ones: on synthetic frames,
 *       400 pores moved the score 5.2 points while 14 hair-like strokes moved it 21.4.
 *       Per feature, 118x more sensitive to a hair than to a pore.
 *     - a slightly defocused 100-pore frame scored 94.8, BETTER than a pore-free frame at
 *       92.0. Focus dominated content.
 *     - `coarseness` in calculateTamuraFeatures is literally averageMagnitude, so the pore
 *       and texture cards were two presentations of one number (r = +0.785 on real frames).
 *
 * WHAT THIS DOES INSTEAD
 *   native resolution   the original image, not the downscaled canvas
 *   band-pass           difference of Gaussians (sigma 1.0 and 4.0) keeps ~2-6px features;
 *                       rejects shading and large edges at one end, sensor noise at the other
 *   skin only           YCrCb n HSV mask, eroded, so hair, brows and nostrils cannot count
 *   local maxima        a pore is a point where the band-pass peaks over its 5x5
 *                       neighbourhood and clears a depth threshold
 *   focus reported      caller gets a sharpness figure; a soft frame must be visible rather
 *                       than silently scoring well
 *
 * WHY LOCAL MAXIMA AND NOT THRESHOLD-AND-BLOB  (changed 3 Oct 2026, Part 36)
 *   The first rebuild thresholded the band-pass and kept connected components of area
 *   2-60 px. Recall against stamped ground truth showed what that cost: a DEEP pore
 *   spreads a blob WIDER than 60 px at a low threshold, so the area filter threw away the
 *   clearest pores. Recall of a 24-grey-level pore was 18% at minDepth 1.6 and 53% at 8.0
 *   -- backwards, and never above 53%. Worse, the separate minimum-separation pass dropped
 *   a true pore that happened to sit near a stronger one.
 *   Local maxima have no such coupling. Depth and position fall out directly, the
 *   threshold no longer interacts with a size filter, and the non-maximum suppression IS
 *   the separation rule. Same window, same frames: recall of that pore went 32% -> 97%,
 *   and the density moved from 95/cm2 (above the 30-80 /cm2 the literature reports for
 *   cheek pore counts) to 58/cm2, inside it.
 *
 * WHAT IT STILL CANNOT DO
 *   HALF THE DETECTIONS DO NOT REPRODUCE. In two photographs of the same cheek, aligned
 *   and compared point by point, ~50% of the detections reappear within 0.3mm -- against a
 *   displaced-null chance of 17%, so the detector is certainly locked to real fixed skin
 *   structure, but half of what it reports in any one frame is specific to that frame.
 *   Re-encoding the SAME pixels reproduces 96-100%, so this is the re-photographing, not
 *   the algorithm.
 *   THE STRUCTURE IS NOT PROVEN TO BE PORES. Position agreement across frames proves the
 *   features are fixed on the skin. It does not prove they are pores rather than follicles,
 *   fine lines or other punctate texture. No human count exists to settle it: at 9.9 px/mm
 *   a human CANNOT see individual cheek pores in the raw crop on screen, so the human
 *   reference this metric was supposed to get is not obtainable from these photographs.
 *   BLUR STILL FLATTERS. Defocus removes pores, so a soft photo reports fewer and reads as
 *   better skin -- the same direction of error as the metric this replaces. Measured on a
 *   real cheek window: at 65% of the sharp frame's variance-of-Laplacian the count falls
 *   4/cm2, at 28% it falls 10/cm2. That is why `sharpness` is returned and why the capture
 *   gate, not this file, is where a soft frame must be refused.
 */
(function (global) {
  'use strict';

  var P = {
    maxR: 6,           // px: how far the radial profile is walked when sizing a pore
    sigmaLo: 1.0,      // band-pass inner scale, px
    sigmaHi: 4.0,      // band-pass outer scale, px
    minDepth: 5.0,     // band-pass units a maximum must reach. Chosen on the sweep in
                       // Part 36: it is the lowest threshold whose density lands inside
                       // the published 30-80 /cm2 range while recall of a clear pore is
                       // still 97%. Lower admits more frame-specific detections (27%
                       // reproduce at 1.6); higher trades away real pores for little gain
                       // (6.5 reproduces 49% but recovers only 56% of a mid-contrast pore).
    nms: 5,            // px neighbourhood for non-maximum suppression (~2px radius)
    erode: 7           // skin mask erosion, px, to stay clear of skin boundaries
  };

  /** Separable Gaussian blur on a Float32Array. */
  function blur(src, w, h, sigma) {
    var r = Math.max(1, Math.ceil(sigma * 3)), k = new Float32Array(2 * r + 1), s = 0, i, j;
    for (i = -r; i <= r; i++) { k[i + r] = Math.exp(-(i * i) / (2 * sigma * sigma)); s += k[i + r]; }
    for (i = 0; i < k.length; i++) k[i] /= s;
    var tmp = new Float32Array(w * h), out = new Float32Array(w * h), x, y, a, idx;
    for (y = 0; y < h; y++) for (x = 0; x < w; x++) {
      a = 0;
      for (j = -r; j <= r; j++) { idx = Math.min(w - 1, Math.max(0, x + j)); a += src[y * w + idx] * k[j + r]; }
      tmp[y * w + x] = a;
    }
    for (y = 0; y < h; y++) for (x = 0; x < w; x++) {
      a = 0;
      for (j = -r; j <= r; j++) { idx = Math.min(h - 1, Math.max(0, y + j)); a += tmp[idx * w + x] * k[j + r]; }
      out[y * w + x] = a;
    }
    return out;
  }

  /** Variance of the Laplacian: the standard focus figure. Low means soft. */
  function sharpness(gray, w, h) {
    var n = 0, s = 0, s2 = 0, x, y, v;
    for (y = 1; y < h - 1; y++) for (x = 1; x < w - 1; x++) {
      v = -4 * gray[y * w + x] + gray[(y - 1) * w + x] + gray[(y + 1) * w + x]
          + gray[y * w + x - 1] + gray[y * w + x + 1];
      s += v; s2 += v * v; n++;
    }
    return n ? (s2 / n - (s / n) * (s / n)) : 0;
  }

  /**
   * Half-peak radius of one pore, sub-pixel, from the band-pass profile around it.
   *
   * WHY SIZE EXISTS AT ALL. Francois et al. (2009), 150 participants and an 11-expert
   * panel, correlated both quantities against the expert pore grade: SIZE r = +0.76,
   * DENSITY r = +0.03 -- and -0.49 at a finer threshold, "showing that the experts do not
   * use pores of this size range in their evaluation". Density is not what a person is
   * looking at when they judge pores. Size is. The app reported only density until now.
   *
   * The returned half-width is NOT the pore's diameter: it is the pore convolved with the
   * band-pass, so it saturates. Measured against stamped pores of known width (Part 39),
   * it tracks true size at r = +0.986 and stops responding below about 250um -- which is,
   * by coincidence, exactly the threshold Francois settled on.
   */
  function halfWidth(dark, w, h, px, py, peak, maxR) {
    var half = peak / 2, prevR = 0, prevV = peak, r, k, a, x, y, x0, y0, fx, fy, v, n;
    for (r = 1; r <= maxR; r++) {
      v = 0; n = 0;
      for (k = 0; k < 16; k++) {
        a = k * Math.PI / 8;
        x = px + r * Math.cos(a); y = py + r * Math.sin(a);
        if (x < 0 || y < 0 || x >= w - 1 || y >= h - 1) continue;
        x0 = x | 0; y0 = y | 0; fx = x - x0; fy = y - y0;
        v += dark[y0 * w + x0] * (1 - fx) * (1 - fy) + dark[y0 * w + x0 + 1] * fx * (1 - fy)
           + dark[(y0 + 1) * w + x0] * (1 - fx) * fy + dark[(y0 + 1) * w + x0 + 1] * fx * fy;
        n++;
      }
      if (n < 8) return NaN;            // too close to the edge for a ring to mean anything
      v /= n;
      if (v <= half) {
        return prevV === v ? r : prevR + (prevV - half) / (prevV - v) * (r - prevR);
      }
      prevR = r; prevV = v;
    }
    return NaN;                          // never fell to half: not a compact feature
  }

  function median(a) {
    if (!a.length) return NaN;
    var b = a.slice().sort(function (x, y) { return x - y; }), m = b.length >> 1;
    return b.length % 2 ? b[m] : (b[m - 1] + b[m]) / 2;
  }

  /**
   * @param {{data:Uint8ClampedArray}} imageData  a NATIVE-resolution crop of flat skin
   * @param {number} w @param {number} h
   * @param {function} skinMaskFn  (r,g,b) -> boolean, injected so this file owns no colour rules
   * @param {object} [opts]
   * @returns {{count:number, density:number, skinPx:number, sharpness:number, points:Array}}
   *          points are {x, y, depth}, depth in band-pass units
   */
  function detectPores(imageData, w, h, skinMaskFn, opts) {
    var o = opts || {}, Q = {}; for (var kk in P) Q[kk] = (o[kk] !== undefined) ? o[kk] : P[kk];
    var d = imageData.data, n = w * h, i, x, y, dx, dy, xx, yy;

    var gray = new Float32Array(n), mask = new Uint8Array(n);
    for (i = 0; i < n; i++) {
      var r = d[i * 4], g = d[i * 4 + 1], b = d[i * 4 + 2];
      gray[i] = 0.299 * r + 0.587 * g + 0.114 * b;
      mask[i] = skinMaskFn(r, g, b) ? 1 : 0;
    }
    // erode the mask so detections cannot sit on the boundary between skin and not-skin
    var er = new Uint8Array(n), e = Q.erode >> 1;
    for (y = 0; y < h; y++) for (x = 0; x < w; x++) {
      var ok = 1;
      for (dy = -e; dy <= e && ok; dy++) for (dx = -e; dx <= e; dx++) {
        yy = y + dy; xx = x + dx;
        if (yy < 0 || yy >= h || xx < 0 || xx >= w || !mask[yy * w + xx]) { ok = 0; break; }
      }
      er[y * w + x] = ok;
    }

    var lo = blur(gray, w, h, Q.sigmaLo), hi = blur(gray, w, h, Q.sigmaHi);
    // dark: positive where the image is darker than its local surround, which is where a
    // pore is. Working on the darkness directly keeps the comparisons below the right way up.
    var dark = new Float32Array(n);
    for (i = 0; i < n; i++) dark[i] = hi[i] - lo[i];

    // Non-maximum suppression over an nms x nms neighbourhood. The border ring is excluded
    // because the neighbourhood is not defined there and a half-window maximum is not one.
    var m = Q.nms >> 1, keep = [];
    for (y = m; y < h - m; y++) {
      for (x = m; x < w - m; x++) {
        i = y * w + x;
        if (!er[i]) continue;
        var v = dark[i];
        if (!(v > Q.minDepth)) continue;
        var isMax = true;
        for (dy = -m; dy <= m && isMax; dy++) {
          for (dx = -m; dx <= m; dx++) {
            if (!dx && !dy) continue;
            if (dark[(y + dy) * w + (x + dx)] > v) { isMax = false; break; }
          }
        }
        if (isMax) keep.push({ x: x, y: y, depth: v });
      }
    }

    // size each kept pore; a pore whose profile never falls to half within maxR is
    // counted but not sized, so the size statistic is never propped up by a blob
    var widths = [];
    for (i = 0; i < keep.length; i++) {
      var hw = halfWidth(dark, w, h, keep[i].x, keep[i].y, keep[i].depth, Q.maxR);
      keep[i].halfWidthPx = hw;
      if (hw === hw) widths.push(hw);     // NaN-safe
    }

    var skinPx = 0; for (i = 0; i < n; i++) if (mask[i]) skinPx++;
    return {
      count: keep.length,
      sized: widths.length,
      skinPx: skinPx,
      density: skinPx ? +(keep.length / (skinPx / 10000)).toFixed(2) : 0,
      halfWidthPx: +median(widths).toFixed(3),
      sharpness: +sharpness(gray, w, h).toFixed(1),
      points: keep
    };
  }

  var API = { detectPores: detectPores, DEFAULTS: P, sharpness: sharpness,
              halfWidth: halfWidth, median: median };
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
  global.PoreDetect = API;
})(typeof globalThis !== 'undefined' ? globalThis : this);
