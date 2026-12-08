/*
 * grey-reference.js -- colour-anchor a photograph using a neutral card in frame.
 *
 * THE PROBLEM THIS SOLVES, measured on the Step 0 set (Part 10b):
 *   one face, 20 photographs, ITA spanned -20.2 to +44.1 degrees -- 64 degrees,
 *   about 4.8 Chardon band widths, and four of the six bands were assigned to the
 *   same person. That is not noise. Repeating, averaging and the jitter median
 *   cannot touch it, because the camera's auto white balance and auto exposure are
 *   moving the whole measurement. The Lab pipeline assumes a D65 illuminant that
 *   the phone has already silently departed from.
 *
 * THE FIX: put something of KNOWN reflectance in the frame, measure how the camera
 * actually rendered it, and undo exactly that. A von Kries correction -- one gain
 * per channel, applied in LINEAR light, not on gamma-encoded values, because
 * exposure and illuminant scale linear radiance.
 *
 *   gain_c = target_linear_c / measured_linear_c
 *
 * WHAT THIS DOES NOT FIX: shading across the face. A single gain triple removes a
 * global cast and exposure error; it cannot make a side-lit cheek match a lit one.
 * That is what the cheekGap capture gate already measures, and the two are
 * complementary rather than redundant.
 */
(function (global) {
  'use strict';

  // An 18% photographic grey card renders at sRGB ~119 under correct exposure.
  // Matte grey rather than white: white clips in bright light, and a clipped
  // patch carries no information about how far off the exposure was.
  var DEFAULT_TARGET = { r: 119, g: 119, b: 119 };

  var CFG = {
    minSide: 24,          // canvas px; smaller patches are too noisy to trust
    /*
     * maxChroma cannot be tight. The first version demanded the patch look neutral
     * in the image (0.06), which is circular: the whole reason for the card is that
     * the camera rendered it NON-neutral. Measured on simulated casts, a true grey
     * card rendered under a tungsten-ish or cool cast reaches a chroma of ~0.28, so
     * the detector found it in 0/10 frames and the correction never ran. 0.35 admits
     * the casts a phone plausibly produces.
     *
     * The cost is honest: a beige wall now also qualifies. Uniformity alone cannot
     * separate a grey card from a plain wall, which is why pinRegion() exists -- when
     * the user says where the card is, there is nothing to guess.
     */
    maxChroma: 0.35,
    maxRelSd: 0.06,       // within-patch variation: how uniform it must be
    minMean: 35,          // below this the patch is crushed
    maxMean: 235,         // above this it is clipped, and clipping hides the error
    faceMargin: 0.15      // keep this far clear of the face box
  };

  function srgbToLinear(v) {
    v /= 255;
    return v > 0.04045 ? Math.pow((v + 0.055) / 1.055, 2.4) : v / 12.92;
  }
  function linearToSrgb(v) {
    v = v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055;
    return Math.max(0, Math.min(255, Math.round(v * 255)));
  }

  /**
   * Per-channel gains that map a measured patch onto its known value.
   * Computed in linear light; returns gains to be applied in linear light.
   */
  function gainsFor(measured, target) {
    var t = target || DEFAULT_TARGET;
    var g = {
      r: srgbToLinear(t.r) / Math.max(1e-6, srgbToLinear(measured.r)),
      g: srgbToLinear(t.g) / Math.max(1e-6, srgbToLinear(measured.g)),
      b: srgbToLinear(t.b) / Math.max(1e-6, srgbToLinear(measured.b))
    };
    // A gain far from 1 means the patch was mis-measured, not that the camera was
    // wildly wrong. Refuse rather than wreck the reading.
    var mx = Math.max(g.r, g.g, g.b), mn = Math.min(g.r, g.g, g.b);
    g.plausible = mx < 6 && mn > 1 / 6;
    return g;
  }

  /** Apply gains to one 8-bit sRGB triple, via linear light. */
  function correctPixel(r, g, b, gains) {
    return {
      r: linearToSrgb(srgbToLinear(r) * gains.r),
      g: linearToSrgb(srgbToLinear(g) * gains.g),
      b: linearToSrgb(srgbToLinear(b) * gains.b)
    };
  }

  /**
   * Look for a neutral, uniform, correctly-exposed patch OUTSIDE the face.
   * Returns the best candidate or null. Deliberately strict: a wrong patch is
   * far worse than no patch, because it silently corrupts every reading rather
   * than leaving them merely uncorrected.
   */
  function findReference(imageData, width, height, faceBox, opts) {
    var C = {};
    for (var k in CFG) C[k] = (opts && opts[k] !== undefined) ? opts[k] : CFG[k];
    var d = imageData.data;

    var ex0 = -1, ey0 = -1, ex1 = -1, ey1 = -1;
    if (faceBox) {
      var mw = faceBox.width * C.faceMargin, mh = faceBox.height * C.faceMargin;
      ex0 = faceBox.x - mw; ey0 = faceBox.y - mh;
      ex1 = faceBox.x + faceBox.width + mw; ey1 = faceBox.y + faceBox.height + mh;
    }

    var side = Math.max(C.minSide, Math.round(Math.min(width, height) * 0.06));
    var step = Math.max(8, Math.round(side / 2));
    var best = null;

    for (var y = 0; y + side <= height; y += step) {
      for (var x = 0; x + side <= width; x += step) {
        // skip anything overlapping the face (plus margin)
        if (faceBox && x + side > ex0 && x < ex1 && y + side > ey0 && y < ey1) continue;

        var n = 0, sr = 0, sg = 0, sb = 0, s2 = 0;
        for (var yy = y; yy < y + side; yy += 2) {
          for (var xx = x; xx < x + side; xx += 2) {
            var i = (yy * width + xx) * 4;
            var R = d[i], G = d[i + 1], B = d[i + 2];
            sr += R; sg += G; sb += B;
            var lum = (R + G + B) / 3;
            s2 += lum * lum; n++;
          }
        }
        if (!n) continue;
        var mr = sr / n, mg = sg / n, mb = sb / n;
        var mean = (mr + mg + mb) / 3;
        if (mean < C.minMean || mean > C.maxMean) continue;

        var chroma = (Math.max(mr, mg, mb) - Math.min(mr, mg, mb)) / mean;
        if (chroma > C.maxChroma) continue;

        var variance = Math.max(0, s2 / n - mean * mean);
        var relSd = Math.sqrt(variance) / mean;
        if (relSd > C.maxRelSd) continue;

        // prefer the most neutral and most uniform candidate
        var score = chroma / C.maxChroma + relSd / C.maxRelSd;
        if (!best || score < best.score) {
          best = { x: x, y: y, w: side, h: side, score: score,
                   chroma: +chroma.toFixed(4), relSd: +relSd.toFixed(4),
                   rgb: { r: mr, g: mg, b: mb }, mean: +mean.toFixed(1) };
        }
      }
    }
    return best;
  }

  /**
   * Measure a region the user has pinned, with no guessing about where the card is.
   * This is the reliable path: auto-detection cannot tell a grey card from a plain
   * wall, because under an unknown cast neither is neutral and both are uniform.
   * Returns null if the pinned region is clipped, crushed or not uniform -- a bad
   * pin should refuse, not silently corrupt every reading that follows.
   */
  function pinRegion(imageData, width, height, region) {
    var d = imageData.data;
    var x0 = Math.max(0, Math.round(region.x)), y0 = Math.max(0, Math.round(region.y));
    var x1 = Math.min(width, Math.round(region.x + region.w));
    var y1 = Math.min(height, Math.round(region.y + region.h));
    if (x1 - x0 < 8 || y1 - y0 < 8) return null;

    var n = 0, sr = 0, sg = 0, sb = 0, s2 = 0;
    for (var y = y0; y < y1; y++) {
      for (var x = x0; x < x1; x++) {
        var i = (y * width + x) * 4;
        sr += d[i]; sg += d[i + 1]; sb += d[i + 2];
        var lum = (d[i] + d[i + 1] + d[i + 2]) / 3;
        s2 += lum * lum; n++;
      }
    }
    var mr = sr / n, mg = sg / n, mb = sb / n, mean = (mr + mg + mb) / 3;
    var relSd = Math.sqrt(Math.max(0, s2 / n - mean * mean)) / Math.max(1e-6, mean);
    var out = { x: x0, y: y0, w: x1 - x0, h: y1 - y0, rgb: { r: mr, g: mg, b: mb },
                mean: +mean.toFixed(1), relSd: +relSd.toFixed(4), pinned: true };
    if (mean < CFG.minMean) { out.reject = 'too dark to measure'; return out; }
    if (mean > CFG.maxMean) { out.reject = 'clipped -- a blown-out card cannot say how far off the exposure was'; return out; }
    if (relSd > CFG.maxRelSd * 2) { out.reject = 'not uniform -- is the whole region on the card?'; return out; }
    return out;
  }

  var API = {
    DEFAULT_TARGET: DEFAULT_TARGET,
    pinRegion: pinRegion,
    CFG: CFG,
    srgbToLinear: srgbToLinear,
    linearToSrgb: linearToSrgb,
    gainsFor: gainsFor,
    correctPixel: correctPixel,
    findReference: findReference
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
  global.GreyReference = API;
})(typeof globalThis !== 'undefined' ? globalThis : this);
