const fs = require('fs');
const src = fs.readFileSync('js/main-progress.js', 'utf8');
const a = src.indexOf('    static COMPOSITE = {');
const b = src.indexOf('    static METRIC_EVIDENCE = {');
eval('class ProgressManager {\n' + src.slice(a, b) + '\n}\nglobal.ProgressManager = ProgressManager;');
let fail = 0;
const ck = (n, c) => { console.log('  ', c ? 'ok  ' : 'FAIL', n); if (!c) fail++; };

const W = ProgressManager.COMPOSITE.weights;
ck('weights sum to 1.00', Math.abs(Object.values(W).reduce((x,y)=>x+y,0) - 1) < 1e-9);
ck('skin tone is not a component', !('skinType' in W));
ck('darkSpots is gone (removed 3 Oct, RUNBOOK Part 34)', !('darkSpots' in W));
ck('texture is gone (removed 8 Oct, RUNBOOK Part 49)', !('texture' in W));
ck('three components remain', Object.keys(W).length === 3);
ck('their RATIOS are unchanged by the renormalisation',
   Math.abs(W.acne / W.redness - 0.3125 / 0.25) < 1e-12 && Math.abs(W.pores / W.redness - 0.1875 / 0.25) < 1e-12);
// 3 -> 4 on 8 Oct 2026: texture removed (Part 49).
ck('scoreVersion marks the break', ProgressManager.COMPOSITE.scoreVersion === 4);
ck('the sd is the scaled 1.68, not the four-term 1.26', ProgressManager.COMPOSITE.sd === 1.68);
ck('composites across method versions are refused', (() => {
  const C = ProgressManager.compositeComparable;
  return typeof C === 'function'
      && C({scoreVersion:4}, {scoreVersion:4}) === true
      && C({scoreVersion:4}, {scoreVersion:3}) === false   // texture-era composite
      && C({scoreVersion:4}, {}) === false          // an entry with no version is v2
      && C({}, {}) === true
      && C(null, {scoreVersion:4}) === false;
})());
// Gate is 2*sqrt(2) x sd, NOT 2 x sd: the UI differences two readings and the difference
// of two independent readings has SD = s*sqrt(2). See the note above GATES.
ck('gate is 2*sqrt(2) x sd', Math.abs(ProgressManager.COMPOSITE.gate - +(2*Math.SQRT2*ProgressManager.COMPOSITE.sd).toFixed(2)) < 1e-9);
ck('gate is NOT the old 2 x sd', Math.abs(ProgressManager.COMPOSITE.gate - 2*ProgressManager.COMPOSITE.sd) > 0.5);
ck('all-50 blend returns 50', ProgressManager.compositeScore({redness:50,acne:50,darkSpots:50,pores:50,texture:50}) === 50);
// The pre-3-Oct formula no longer applies: darkSpots was removed and the remaining four
// renormalised. What must hold is that the weights still sum to 1 and an all-equal input
// returns that value, which the assertions above and below cover.
ck('renormalised weights reproduce a hand calculation', (() => {
  const p = {redness:80.5, acne:48.7, pores:40.8};
  const want = Math.round((p.redness*0.25 + p.acne*0.3125 + p.pores*0.1875) / 0.75);
  return ProgressManager.compositeScore(p) === want;
})());
ck('a texture key in old data is ignored, not blended (removed 8 Oct)',
   ProgressManager.compositeScore({redness:50, acne:50, pores:50, texture:5}) === 50);
ck('a darkSpots key in old data is ignored, not blended', (() => {
  const a = ProgressManager.compositeScore({redness:50, acne:50, pores:50, texture:50});
  const b = ProgressManager.compositeScore({redness:50, acne:50, pores:50, texture:50, darkSpots:99});
  return a === b && a === 50;
})());
ck('missing component contributes nothing, does not NaN', Number.isFinite(ProgressManager.compositeScore({redness:50})));
ck('null/undefined input returns 0', ProgressManager.compositeScore(null) === 0 && ProgressManager.compositeScore(undefined) === 0);
// compositeScore now RENORMALISES over what was measured, so a blend whose only valid
// component is acne returns acne's value rather than acne's weighted contribution.
// Previously this returned 31 (100 * 0.3125) -- which read as a poor face when the real
// situation was that only one thing had been measured.
ck('NaN component ignored, remainder renormalised',
   ProgressManager.compositeScore({redness:NaN, acne:100}) === 100);
ck('two of four measured still renormalises',
   ProgressManager.compositeScore({redness:40, acne:80}) ===
     Math.round((40*0.25 + 80*0.3125)/(0.25+0.3125)));

const gate = ProgressManager.COMPOSITE.gate;
const pill = d => Math.abs(d) < gate ? 'no measurable change' : (d > 0 ? 'up' : 'down');
console.log('\n  pill gate at', gate, 'points:');
for (const d of [0, 1, 2.51, 2.52, -2.52, 5, -5]) console.log(`     delta ${String(d).padStart(6)} -> ${pill(d)}`);
ck('1-point move is suppressed', pill(1) === 'no measurable change');
ck('exactly at the gate is NOT suppressed', pill(gate) === 'up');
ck('just under the gate is suppressed', pill(gate - 0.01) === 'no measurable change');
ck('sign respected above the gate', pill(5) === 'up' && pill(-5) === 'down');
console.log(fail ? `\n${fail} FAILURE(S)` : '\nall assertions pass');
process.exit(fail ? 1 : 0);

