const fs=require('fs'); const src=fs.readFileSync('js/main-progress.js','utf8');
const grab=(a,b)=>{const i=src.indexOf(a),j=src.indexOf(b,i); if(i<0||j<0) throw new Error('lift failed: '+a); return src.slice(i,j);};
// lift in FILE order: GATE_K/GATES -> COMPOSITE(+helpers) -> REPEATABILITY
eval('class ProgressManager {\n'
  + grab('    static GATE_K','    static COMPOSITE = {')
  + grab('    static COMPOSITE = {','    static METRIC_EVIDENCE')
  + grab('    static REPEATABILITY = {','    static DETECT_SIZES')
  + '\n}\nglobal.ProgressManager=ProgressManager;');
let fail=0; const ck=(n,c)=>{console.log('  ',c?'ok  ':'FAIL',n); if(!c)fail++;};
const P=ProgressManager, G=P.gateDelta.bind(P), K=P.GATE_K;

console.log('GATE_K =', K.toFixed(4), '(2*sqrt(2))\n');
console.log('metric         SD    gate');
for (const k of Object.keys(P.GATES))
  console.log('  ', k.padEnd(13), P.GATES[k].sd().toFixed(2).padStart(5), (K*P.GATES[k].sd()).toFixed(2).padStart(7), P.GATES[k].unit);

console.log('\nassertions:');
ck('GATE_K is 2*sqrt(2), not 2', Math.abs(K - 2*Math.SQRT2) < 1e-12 && Math.abs(K-2) > 0.8);
ck('every gate = GATE_K x its own SD', Object.entries(P.GATES).every(([k,g]) =>
   Math.abs(G(k,0,K*g.sd()).gate - K*g.sd()) < 1e-9));
ck('COMPOSITE.gate matches GATE_K x COMPOSITE.sd',
   Math.abs(P.COMPOSITE.gate - +(K*P.COMPOSITE.sd).toFixed(2)) < 1e-9);
ck('spots gate 11.12 (was 7.86)', Math.abs(K*P.GATES.spots.sd() - 11.12) < 0.01);
ck('darkClusters is no longer a gated metric (card removed 3 Oct)', !P.GATES.darkClusters);
ck('an ungated metric refuses rather than inventing a gate', G('darkClusters',40,60).ok === false);
// 3.56 -> 4.75 on 8 Oct 2026: texture left the blend and acne, the noisiest term, gained
// weight (Part 49). sd 1.26 -> 1.68, scaled from the measured value, not re-measured.
ck('composite gate 4.75 (was 3.56, and 2.52 before that)', Math.abs(P.COMPOSITE.gate - 4.75) < 0.01);

ck('2-spot move suppressed', !G('spots',21,23).significant);
ck('9-spot move NOW suppressed (was reported at 2SD)', !G('spots',21,30).significant);
ck('12-spot move reported', G('spots',21,33).significant);
ck('fewer spots = better', G('spots',21,5).direction === 'better');
ck('more spots = worse', G('spots',21,37).direction === 'worse');
ck('higher composite = better', G('composite',58,64).direction === 'better');
ck('3-point composite move suppressed', !G('composite',58,61).significant);
ck('ITA has no good direction', G('ita',41.8,46.0).direction === 'changed');
ck('poor-light ITA gate wider than even-light', K*P.GATES.itaPoorLight.sd() > K*P.GATES.ita.sd());
ck('4.2 deg: reported in good light, suppressed in poor',
   G('ita',41.8,46.0).significant && !G('itaPoorLight',41.8,46.0).significant);
ck('UNKNOWN metric refuses rather than inventing a gate',
   (()=>{const r=G('nope',1,99); return r.ok===false && r.gate===null;})());
ck('non-numeric refuses', G('spots','x',5).ok===false);
ck('NaN refuses', G('spots',NaN,5).ok===false);
ck('identical readings -> no change', !G('spots',21,21).significant && !G('composite',58,58).significant);
ck('exactly at the gate counts as change', G('spots',0,K*P.GATES.spots.sd()).significant);
ck('suppressed text names the gate', /within/.test(G('spots',21,23).text));

// the plan's verification step: a known-zero pair must never claim change
// --- the pore gate absorbs a CHANGE in lighting (Part 37) --------------------
// Side light casts a micro-shadow in every pit, which is what a band-pass detector finds:
// density rises +0.723 /cm2 per L* unit of cheek gap, r = +0.944. A bias equal in both
// photographs cancels in the difference; a bias that CHANGED between them does not.
console.log('\npore gate vs lighting change:');
{
  const base = P.GATE_K * P.REPEATABILITY.pores;
  const same = G('pores', 50, 56, {cheekGapBefore: 25, cheekGapAfter: 25});
  const moved = G('pores', 50, 56, {cheekGapBefore:  5, cheekGapAfter: 25});
  const none = G('pores', 50, 56);
  ck('no ctx -> the plain gate, unchanged', Math.abs(none.gate - base) < 1e-9);
  ck('lighting identical -> no widening', Math.abs(same.gate - base) < 1e-9 && same.lightWiden === 0);
  ck('lighting changed -> gate widens by |dgap| x slope',
     Math.abs(moved.gate - (base + 20 * P.PORE_LIGHT.perCheekGapUnit)) < 1e-9);
  ck('a 6-point move IS a change under steady light', same.significant);
  ck('the same move is NOT claimed when the light moved 20 points', !moved.significant);
  ck('the suppressed text says WHY it was widened', /change in lighting/.test(moved.text));
  // Was "widening is pores-only", using redness as the control. Part 41 made that
  // deliberately false — redness widens for lighting too. The invariant that still holds
  // is which metrics respond to a cheek-gap change at all.
  // Part 46 adds texture: v2 measures raking-light shadows in the skin's relief, the same
  // physics as pores, at 0.400 points per L* unit of cheek gap.
  ck('cheek-gap widening reaches pores, poreSize and redness — and nothing else',
     ['spots','composite'].every(k =>
        Math.abs(G(k, 50, 56, {cheekGapBefore:5, cheekGapAfter:25}).gate
                 - P.GATE_K * P.GATES[k].sd()) < 1e-9)
     && ['pores','poreSize','redness'].every(k =>
        G(k, 50, 56, {cheekGapBefore:5, cheekGapAfter:25}).gate > P.GATE_K * P.GATES[k].sd()));
  ck('a non-finite cheek gap is ignored rather than NaN-ing the gate',
     Math.abs(G('pores', 50, 56, {cheekGapBefore: null, cheekGapAfter: 25}).gate - base) < 1e-9);
  ck('a big enough move survives the widened gate',
     G('pores', 50, 90, {cheekGapBefore: 5, cheekGapAfter: 25}).significant);
  ck('the slope is the measured one', P.PORE_LIGHT.perCheekGapUnit === 0.723);
}

// --- redness and lighting (Part 41) ------------------------------------------
// The erythema index was piecewise in a* and the branches did not meet: 62.5 at a*=15,
// 83.3 at a*=15.01 — 20.8 points, 18 gate widths, across a hundredth of a unit. Latent on
// the validation subject (a* 5.0–11.0) but live for anyone more erythematous. It also
// rises 0.337 points per L* unit of one-sided lighting, r = 0.976.
console.log('\nredness lighting gate:');
{
  const base = P.GATE_K * P.REPEATABILITY.redness;
  const idx = a => Math.min(95, Math.max(10, 100 - (a / 40) * 100));
  ck('the slope is the measured one', P.REDNESS_LIGHT.perCheekGapUnit === 0.337);
  ck('the index is continuous across the old a*=15 break',
     Math.abs(idx(15) - idx(15.0001)) < 0.01);
  ck('and monotone — more a* is never less red', (() => {
     for (let a = 0; a < 40; a += 0.25) if (idx(a + 0.25) > idx(a)) return false;
     return true; })());
  ck('history is preserved: identical to the old form for every a* the app has produced',
     (() => { const old = a => Math.min(95, Math.max(10,
                100 - ((a > 15 ? (a - 10) / 30 : a / 40) * 100)));
       for (let a = 0; a <= 15; a += 0.01) if (Math.abs(old(a) - idx(a)) > 1e-9) return false;
       return true; })());
  ck('no ctx -> plain gate', Math.abs(G('redness', 70, 73).gate - base) < 1e-9);
  const moved = G('redness', 70, 73, {cheekGapBefore: 5, cheekGapAfter: 25});
  ck('a 20-point lighting change widens by the measured slope',
     Math.abs(moved.gate - (base + 20 * P.REDNESS_LIGHT.perCheekGapUnit)) < 1e-6);
  ck('and that suppresses a 3-point move', !moved.significant);
  ck('the text names the lighting change', /change in lighting/.test(moved.text));
  ck('a null cheek gap is ignored rather than read as zero',
     Math.abs(G('redness', 70, 73, {cheekGapBefore: null, cheekGapAfter: 25}).gate - base) < 1e-9);
  ck('redness is not widened by framing',
     Math.abs(G('redness', 70, 73, {faceFracBefore: 0.45, faceFracAfter: 0.35}).gate - base) < 1e-9);
  ck('a real redness move still survives', G('redness', 70, 80, {cheekGapBefore: 5, cheekGapAfter: 7}).significant);
}

// --- texture removed (Part 49); the method-version guard stays, generic ----------
console.log('\ntexture removed / version guard:');
{
  ck('texture is no longer a gated metric', !P.GATES.texture);
  ck('so a texture comparison is refused, not invented', G('texture', 50, 60).ok === false);
  ck('the texture constants are gone', P.TEXTURE_LIGHT === undefined && P.TEXTURE_PATCH === undefined
     && P.TEXTURE_RESOLUTION === undefined && P.TEXTURE_FRAMING === undefined);
  ck('readings from different methods are refused', (() => {
     const r = G('redness', 70, 80, {versionBefore: 1, versionAfter: 2});
     return r.ok === false && /different method/.test(r.text); })());
  ck('same method is compared normally', G('redness', 70, 80, {versionBefore: 2, versionAfter: 2}).ok === true);
  ck('no version info leaves every metric untouched', G('redness', 70, 80).ok === true && G('pores', 50, 56).ok === true);
}

// --- pore SIZE, and the distance term (Part 39) ------------------------------
// Francois et al.: expert grading tracks pore SIZE (r=0.76), not density (r=0.03). Size is
// also the more lighting-robust of the two (r=-0.535 against density's +0.944) and the
// more repeatable (2.25% of its mean against 4.51%). Both readings move with camera
// distance, because the band-pass works in pixels: density +10.69 /cm2 per px/mm, size
// -36.77 um per px/mm.
console.log('\npore size gate:');
{
  const base = P.GATE_K * P.REPEATABILITY.poreSize;
  ck('size has its own measured SD', P.REPEATABILITY.poreSize === 23.2);
  ck('bigger pores read as worse', P.GATES.poreSize.higherIsBetter === false);
  ck('size is reported in micrometres', /m/.test(P.GATES.poreSize.unit));
  ck('no ctx -> plain gate', Math.abs(G('poreSize', 300, 340).gate - base) < 1e-9);
  const moved = G('poreSize', 300, 340, {pxPerMMBefore: 9.7, pxPerMMAfter: 8.7});
  ck('a 1 px/mm distance change widens the size gate by the measured slope',
     Math.abs(moved.gate - (base + Math.abs(P.PORE_RESOLUTION.sizePerPxPerMM))) < 1e-6);
  ck('and that is enough to stop a 40um claim', !moved.significant);
  ck('the text names the distance change', /camera distance/.test(moved.text));
  const both = G('poreSize', 300, 340, {pxPerMMBefore: 9.7, pxPerMMAfter: 8.7,
                                        cheekGapBefore: 5, cheekGapAfter: 25});
  ck('lighting and distance both widen, and both are named',
     both.gate > moved.gate && /lighting and camera distance/.test(both.text));
  ck('density widens by its OWN distance slope, not the size one',
     Math.abs(G('pores', 50, 56, {pxPerMMBefore: 9.7, pxPerMMAfter: 8.7}).gate
              - (P.GATE_K * P.REPEATABILITY.pores + P.PORE_RESOLUTION.densityPerPxPerMM)) < 1e-6);
  ck('a non-pore metric ignores pore px/mm entirely',
     Math.abs(G('redness', 50, 56, {pxPerMMBefore: 9.7, pxPerMMAfter: 6.3}).gate
              - P.GATE_K * P.REPEATABILITY.redness) < 1e-9);
  ck('a big enough size move survives both widenings',
     G('poreSize', 300, 520, {pxPerMMBefore: 9.7, pxPerMMAfter: 8.7,
                              cheekGapBefore: 5, cheekGapAfter: 25}).significant);
}

console.log('\nknown-zero check (same photo, two saves -> identical analysis):');
let leaked=0;
for (const m of Object.keys(P.GATES)) {
  const r=G(m,50,50);
  if (r.significant) { leaked++; console.log('    LEAK', m); }
}
ck('no metric claims change on an identical pair', leaked===0);
console.log(fail?`\n${fail} FAILURE(S)`:'\nall assertions pass');
process.exit(fail?1:0);
