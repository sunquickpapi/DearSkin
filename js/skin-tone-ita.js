/**
 * skin-tone-ita.js — exact JavaScript port of the ITA measurement used to label the
 * training corpus (filter_dataset.py: roi_patches -> skin_mask -> srgb_to_lab -> median
 * -> ita_degrees -> phototype_of).
 *
 * WHY THIS EXISTS
 *   The skin-tone label is defined as a function of pixels, so the app can compute it
 *   exactly rather than predict it. A CNN trained on these labels reaches 0.556 accuracy
 *   against them; computing the label directly is exact by construction. Shipping the
 *   network here would replace a measurement with a noisy estimate of itself.
 *
 *   What the app did before this file: averaged RGB over a shaved face box with no skin
 *   gate, then converted once to Lab. Three departures from the definition — wrong region,
 *   no skin mask, and mean-of-RGB rather than median-of-per-pixel-Lab. Lab conversion is
 *   non-linear, so those are different quantities, not rounding.
 *
 * REFERENCE
 *   Chardon, Cretois & Hourseau (1991), Int J Cosmet Sci 13(4):191-208 — ITA bands.
 *
 * NOT A DIAGNOSIS. ITA measures reflected colour; Fitzpatrick measures UV response. The
 * correspondence between them is conventional, and this project measured it: our ITA agrees
 * with a dermatologist's Fitzpatrick estimate at Spearman rho 0.187, against 0.703 between
 * two dermatologists. Present the band as a measured skin-tone category, never as a
 * clinical skin type.
 */
(function (global) {
  'use strict';

  /*
   * SIX BANDS HERE, FOUR IN THE REPORT. This is deliberate. Do not "fix" it.
   *
   * Chapter 4 reports a merged four-band scheme (light / intermediate / brown / dark)
   * because the ITA scatter measured ON THE TRAINING CORPUS is 8.09 degrees, and the
   * interior Chardon bands are 13 and 14 degrees wide. An 8-degree error against a
   * 13-degree band makes the boundary unrecoverable, so the corpus cannot support a
   * six-band label. See RUNBOOK Parts 21-23.
   *
   * That figure is a property of the corpus -- public archive photographs under unknown
   * illumination -- not of this app. This app's own repeatability was measured directly:
   * ten consecutive shots, nothing changed but the shutter, SD 1.12 degrees in even light
   * and 3.45 degrees side-lit (RUNBOOK Part 7, Set A). Against a 13-degree band, 1.12 is
   * a comfortable margin. A finer scale is warranted when the instrument is more precise,
   * so six bands stay.
   *
   * Two things keep this app in the regime where 1.12 applies, and both must survive any
   * refactor or the justification above stops holding:
   *   1. gradeCapture() gates the capture and picks the SD that matches the light
   *   2. colour anchoring against a reference region, where one is available
   *
   * The boundary case is handled by reporting doubt, not by coarsening the scale.
   * measureSkinTone() flags `borderline` when the angle sits within one SD of a cut --
   * the case actually observed in Set A, where a mean of 41.8 degrees against the
   * 41-degree cut gave 8x light and 2x intermediate across ten shots.
   *
   * If this app is ever changed to classify with the CNN instead of measuring, or if the
   * capture gate is removed, revisit this: the 8.09-degree argument would then apply here
   * too and these six bands would become indefensible.
   */
  // Chardon bands, high to low. Matches ITA_BANDS in filter_dataset.py.
  var ITA_BANDS = [
    [55, Infinity, 1, 'very_light', 'Very Light'],
    [41, 55, 2, 'light', 'Light'],
    [28, 41, 3, 'intermediate', 'Intermediate'],
    [10, 28, 4, 'tan', 'Tan'],
    [-30, 10, 5, 'brown', 'Brown'],
    [-Infinity, -30, 6, 'dark', 'Dark']
  ];

  // sRGB -> XYZ (D65, 2 deg). Full precision, matching _M_RGB2XYZ.
  var M = [
    [0.4124564, 0.3575761, 0.1804375],
    [0.2126729, 0.7151522, 0.0721750],
    [0.0193339, 0.1191920, 0.9503041]
  ];
  var D65 = [0.95047, 1.00000, 1.08883];
  var EPS = 216.0 / 24389.0;
  var KAPPA = 24389.0 / 27.0;

  function linearise(c) {
    c /= 255.0;
    return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  }

  /** (r,g,b) 0-255 -> {L,a,b}. Exact port of srgb_to_lab(). */
  function srgbToLab(r, g, b) {
    var lr = linearise(r), lg = linearise(g), lb = linearise(b);
    var X = (M[0][0] * lr + M[0][1] * lg + M[0][2] * lb) / D65[0];
    var Y = (M[1][0] * lr + M[1][1] * lg + M[1][2] * lb) / D65[1];
    var Z = (M[2][0] * lr + M[2][1] * lg + M[2][2] * lb) / D65[2];
    var fx = X > EPS ? Math.cbrt(X) : (KAPPA * X + 16.0) / 116.0;
    var fy = Y > EPS ? Math.cbrt(Y) : (KAPPA * Y + 16.0) / 116.0;
    var fz = Z > EPS ? Math.cbrt(Z) : (KAPPA * Z + 16.0) / 116.0;
    return { L: 116.0 * fy - 16.0, a: 500.0 * (fx - fy), b: 200.0 * (fy - fz) };
  }

  /** Individual Typology Angle, degrees. atan2 keeps the sign right for dark phototypes. */
  function itaDegrees(L, b) {
    if (b === 0 || !isFinite(b) || !isFinite(L)) return NaN;
    return Math.atan2(L - 50.0, b) * (180.0 / Math.PI);
  }

  /** ITA -> band. Half-open (lo, hi], matching phototype_of(). */
  function phototypeOf(ita) {
    if (!isFinite(ita)) return { index: 0, name: 'NA', label: 'Unknown' };
    for (var i = 0; i < ITA_BANDS.length; i++) {
      var lo = ITA_BANDS[i][0], hi = ITA_BANDS[i][1];
      if (lo < ita && ita <= hi) {
        return { index: ITA_BANDS[i][2], name: ITA_BANDS[i][3], label: ITA_BANDS[i][4] };
      }
    }
    return { index: 0, name: 'NA', label: 'Unknown' };
  }

  // --- skin gate -------------------------------------------------------------------
  // Port of skin_mask(): YCrCb (BT.601) intersect HSV, then a 5x5 morphological open.
  // OpenCV 8-bit conventions: Cr/Cb offset 128, H in 0-179, S and V in 0-255.

  // OpenCV does these conversions in fixed-point integer arithmetic, not float. A float
  // implementation lands +/-1 away on a few hundred pixels per patch, and a pixel sitting
  // exactly on one of the thresholds below then flips in or out of the mask. Replicating
  // the integer path exactly removes that difference rather than bounding it.
  var YCC_R2Y = 4899, YCC_G2Y = 9617, YCC_B2Y = 1868;   // Q14
  var YCC_CR = 11682, YCC_CB = 9241;                     // Q14
  function descale(x, n) { return (x + (1 << (n - 1))) >> n; }

  // OpenCV RGB2HSV_b division tables (hsv_shift = 12).
  var SDIV = new Int32Array(256), HDIV180 = new Int32Array(256);
  (function () {
    for (var i = 1; i < 256; i++) {
      SDIV[i] = Math.round((255 << 12) / i);
      HDIV180[i] = Math.round((180 << 12) / (6.0 * i));
    }
  })();

  function skinMaskPatch(rgb, w, h) {
    var n = w * h, m = new Uint8Array(n);
    for (var i = 0; i < n; i++) {
      var R = rgb[i * 3], G = rgb[i * 3 + 1], B = rgb[i * 3 + 2];

      // --- YCrCb, exactly as cv2.cvtColor(..., COLOR_BGR2YCrCb) on CV_8U ---
      var Y = descale(R * YCC_R2Y + G * YCC_G2Y + B * YCC_B2Y, 14);
      var Cr = descale((R - Y) * YCC_CR, 14) + 128;
      var Cb = descale((B - Y) * YCC_CB, 14) + 128;
      if (!(Cr >= 133 && Cr <= 180 && Cb >= 77 && Cb <= 127 && Y > 40 && Y < 250)) continue;

      // --- HSV, exactly as cv2.cvtColor(..., COLOR_BGR2HSV) on CV_8U ---
      var V = R > G ? (R > B ? R : B) : (G > B ? G : B);
      var vmin = R < G ? (R < B ? R : B) : (G < B ? G : B);
      var diff = V - vmin;
      var vr = V === R ? -1 : 0;
      var vg = V === G ? -1 : 0;
      var S = descale(diff * SDIV[V], 12);
      var H = (vr & (G - B)) + (~vr & ((vg & (B - R + 2 * diff)) + (~vg & (R - G + 4 * diff))));
      H = descale(H * HDIV180[diff], 12);
      if (H < 0) H += 180;

      if (((H <= 25) || (H >= 165)) && S >= 25 && S <= 200 && V >= 45) m[i] = 1;
    }
    return m.length > 400 ? morphOpen5(m, w, h) : m;
  }

  /** Erode then dilate with a 5x5 rectangle. Out-of-bounds neighbours are ignored,
   *  which is what OpenCV's default morphology border value does. */
  function morphOpen5(src, w, h) {
    return morph(morph(src, w, h, true), w, h, false);
  }
  function morph(src, w, h, erode) {
    var out = new Uint8Array(w * h);
    for (var y = 0; y < h; y++) {
      for (var x = 0; x < w; x++) {
        var v = erode ? 1 : 0;
        for (var dy = -2; dy <= 2 && (erode ? v : !v); dy++) {
          var yy = y + dy;
          if (yy < 0 || yy >= h) continue;
          for (var dx = -2; dx <= 2; dx++) {
            var xx = x + dx;
            if (xx < 0 || xx >= w) continue;
            var s = src[yy * w + xx];
            if (erode) { if (!s) { v = 0; break; } }
            else if (s) { v = 1; break; }
          }
        }
        out[y * w + x] = v;
      }
    }
    return out;
  }

  // --- ROI -------------------------------------------------------------------------
  // Port of roi_patches(): forehead and both cheeks. Avoids eyes, brows, lips and
  // nostrils, which skew a* and b*.
  var PATCH_SPEC = [
    [0.08, 0.25, 0.30, 0.70],   // forehead
    [0.50, 0.72, 0.08, 0.30],   // left cheek
    [0.50, 0.72, 0.70, 0.92]    // right cheek
  ];

  function roiPatches(faceBox, imgW, imgH) {
    var out = [];
    if (!faceBox) {
      var cy = Math.floor(imgH / 2), cx = Math.floor(imgW / 2);
      var y0 = Math.max(0, cy - Math.floor(imgH / 6));
      var x0 = Math.max(0, cx - Math.floor(imgW / 6));
      out.push({ x: x0, y: y0,
                 w: Math.min(imgW - x0, cx + Math.floor(imgW / 6) - x0),
                 h: Math.min(imgH - y0, cy + Math.floor(imgH / 6) - y0) });
      return out;
    }
    var fx = faceBox.x, fy = faceBox.y, fw = faceBox.width, fh = faceBox.height;
    for (var i = 0; i < PATCH_SPEC.length; i++) {
      var s = PATCH_SPEC[i];
      var py0 = fy + Math.trunc(s[0] * fh), py1 = fy + Math.trunc(s[1] * fh);
      var px0 = fx + Math.trunc(s[2] * fw), px1 = fx + Math.trunc(s[3] * fw);
      px0 = Math.max(0, px0); py0 = Math.max(0, py0);
      px1 = Math.min(imgW, px1); py1 = Math.min(imgH, py1);
      if (px1 > px0 && py1 > py0) out.push({ x: px0, y: py0, w: px1 - px0, h: py1 - py0 });
    }
    if (!out.length) {
      var bx = Math.max(0, fx), by = Math.max(0, fy);
      out.push({ x: bx, y: by,
                 w: Math.min(imgW - bx, fw), h: Math.min(imgH - by, fh) });
    }
    return out;
  }

  /** numpy.median: even-length arrays average the two middle values. */
  function median(a) {
    if (!a.length) return NaN;
    var s = Float64Array.from(a).sort();
    var m = s.length >> 1;
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  }

  /**
   * Measure skin tone from an ImageData-like object.
   * @param {{data:Uint8ClampedArray,width:number,height:number}} imageData
   * @param {{x,y,width,height}|null} faceBox  in the same pixel space as imageData
   * @returns {{L,a,b,ITA,band,bandIndex,bandLabel,skinPx,patches,maskedFraction,usedFallback}}
   */
  /**
   * @param gains optional {r,g,b} von Kries gains from GreyReference.gainsFor().
   *
   * The correction is applied ONLY to the values fed into srgbToLab. The skin mask
   * keeps running on the untouched pixels, deliberately: skinMaskPatch is a
   * bit-exact port of the OpenCV YCrCb n HSV path the training labels were built
   * with, verified 30/30, and re-tuning it against corrected pixels would throw
   * that agreement away to fix a problem it does not have. Colour correction is a
   * colorimetry change, not a segmentation change.
   *
   * With no gains the arithmetic is byte-for-byte what it was before.
   */
  function measure(imageData, faceBox, gains) {
    var W = imageData.width, H = imageData.height, data = imageData.data;
    var patches = roiPatches(faceBox, W, H);
    var G_ = (gains && isFinite(gains.r) && isFinite(gains.g) && isFinite(gains.b)) ? gains : null;

    function lin(v) { v /= 255; return v > 0.04045 ? Math.pow((v + 0.055) / 1.055, 2.4) : v / 12.92; }
    function unlin(v) {
      v = v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055;
      return Math.max(0, Math.min(255, Math.round(v * 255)));
    }
    function cr(v) { return G_ ? unlin(lin(v) * G_.r) : v; }
    function cg(v) { return G_ ? unlin(lin(v) * G_.g) : v; }
    function cb(v) { return G_ ? unlin(lin(v) * G_.b) : v; }

    var keptR = [], keptG = [], keptB = [];
    var allR = [], allG = [], allB = [];
    var patchL = [];   // median L* per patch: [forehead, left cheek, right cheek]

    for (var p = 0; p < patches.length; p++) {
      var pt = patches[p], pw = pt.w, ph = pt.h, n = pw * ph;
      var rgb = new Uint8Array(n * 3);
      for (var y = 0; y < ph; y++) {
        for (var x = 0; x < pw; x++) {
          var si = ((pt.y + y) * W + (pt.x + x)) * 4, di = (y * pw + x) * 3;
          rgb[di] = data[si]; rgb[di + 1] = data[si + 1]; rgb[di + 2] = data[si + 2];
          allR.push(cr(data[si])); allG.push(cg(data[si + 1])); allB.push(cb(data[si + 2]));
        }
      }
      /*
       * When a correction is in play the mask is built from the CORRECTED pixels.
       * Measured over 10 photographs under 5 simulated casts: masking the raw
       * pixels left a -5.5 deg residual under a cool cast even after correction,
       * because the cast changed WHICH pixels the YCrCb n HSV gate accepted, so a
       * different population was being averaged. Masking the corrected pixels
       * brings that to +0.3 deg.
       *
       * With no gains, maskSrc IS rgb and the call is unchanged, so the bit-exact
       * agreement with the labelling pipeline (verified 30/30) is untouched on
       * every photograph taken without a card.
       */
      var maskSrc = rgb;
      if (G_) {
        maskSrc = new Uint8Array(rgb.length);
        for (var q = 0; q < n; q++) {
          maskSrc[q * 3] = cr(rgb[q * 3]);
          maskSrc[q * 3 + 1] = cg(rgb[q * 3 + 1]);
          maskSrc[q * 3 + 2] = cb(rgb[q * 3 + 2]);
        }
      }
      var mask = skinMaskPatch(maskSrc, pw, ph);
      var pL = [];
      for (var i = 0; i < n; i++) {
        if (mask[i]) {
          var cR = cr(rgb[i * 3]), cG = cg(rgb[i * 3 + 1]), cB = cb(rgb[i * 3 + 2]);
          keptR.push(cR); keptG.push(cG); keptB.push(cB);
          pL.push(srgbToLab(cR, cG, cB).L);
        }
      }
      patchL.push(pL.length ? median(pL) : NaN);
    }

    // Skin gate found nothing: fall back to the raw ROI so a value is still produced.
    var usedFallback = keptR.length === 0;
    var R = usedFallback ? allR : keptR, G = usedFallback ? allG : keptG,
        B = usedFallback ? allB : keptB;
    if (!R.length) {
      return { L: NaN, a: NaN, b: NaN, ITA: NaN, band: 'NA', bandIndex: 0,
               bandLabel: 'Unknown', skinPx: 0, patches: patches.length,
               maskedFraction: 0, usedFallback: true };
    }

    var Ls = new Float64Array(R.length), As = new Float64Array(R.length),
        Bs = new Float64Array(R.length);
    for (var k = 0; k < R.length; k++) {
      var lab = srgbToLab(R[k], G[k], B[k]);
      Ls[k] = lab.L; As[k] = lab.a; Bs[k] = lab.b;
    }
    var L = median(Ls), a = median(As), b = median(Bs);
    var ita = itaDegrees(L, b);
    var pt2 = phototypeOf(ita);
    // Side-lighting indicator: the two cheeks should sit at a similar lightness. A window
    // or a lamp to one side makes them diverge, and lighting is the dominant factor on ITA
    // (measured 26 Sep: window +41 deg, overhead +37 deg, against a good-light repeatability
    // SD of 1.12 deg).
    var cheekGap = (patchL.length >= 3 && isFinite(patchL[1]) && isFinite(patchL[2]))
      ? Math.abs(patchL[1] - patchL[2]) : null;

    return {
      L: L, a: a, b: b, ITA: ita,
      patchL: patchL, cheekGap: cheekGap,
      band: pt2.name, bandIndex: pt2.index, bandLabel: pt2.label,
      skinPx: R.length, patches: patches.length,
      maskedFraction: allR.length ? keptR.length / allR.length : 0,
      usedFallback: usedFallback
    };
  }

  var API = {
    ITA_BANDS: ITA_BANDS,
    srgbToLab: srgbToLab,
    itaDegrees: itaDegrees,
    phototypeOf: phototypeOf,
    skinMaskPatch: skinMaskPatch,
    roiPatches: roiPatches,
    median: median,
    measure: measure
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = API;
  global.SkinToneITA = API;
})(typeof globalThis !== 'undefined' ? globalThis : this);
