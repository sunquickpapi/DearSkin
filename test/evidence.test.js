// Unit-test evidenceDisplay without a DOM, by lifting the class body's statics.
const fs = require('fs');
const src = fs.readFileSync('js/main-progress.js', 'utf8');
const start = src.indexOf('    static METRIC_EVIDENCE = {');
const end   = src.indexOf('    static DETECT_SIZES');   // include REPEATABILITY: the strings are checked against it
if (start < 0 || end < 0 || end < start) { console.log('LIFT FAILED'); process.exit(1); }
const body = src.slice(start, end);
eval('class ProgressManager {\n' + body + '\n}\nglobal.ProgressManager = ProgressManager;');

const cases = [
  ['skinType',  { fst: 'II', severity: 'x', value: 'Light' }],
  ['acne',      { severity: 'moderate', count: 12 }],
  ['redness',   { severity: 'minimal', score: 80 }],
  ['pores',     { severity: 'moderate', score: 41 }],
];
let fail = 0;
console.log('key'.padEnd(11), 'badge'.padEnd(13), 'measVar'.padEnd(8), 'severity');
console.log('-'.repeat(78));
for (const [k, d] of cases) {
  const r = ProgressManager.evidenceDisplay(k, d, false);
  console.log(k.padEnd(11), String(r.badge).padEnd(13), String(r.measuredVariation).padEnd(8), r.severity);
}
console.log('\nassertions:');
function ck(name, cond) { console.log('  ', cond ? 'ok  ' : 'FAIL', name); if (!cond) fail++; }

const E = ProgressManager.METRIC_EVIDENCE;
ck('every card has an evidence row', ['skinType','acne','redness','pores'].every(k => E[k]));
ck('darkSpots has no row (card removed 3 Oct)', !E.darkSpots);
ck('texture has no row (card removed 8 Oct, Part 49)', !E.texture);
// With texture gone, every remaining card has an outside reference, so none badges.
ck('no remaining card carries the experimental badge', Object.keys(E).every(k =>
   ProgressManager.evidenceDisplay(k, {severity:'minimal'}, false).badge === null));
ck('badge iff there is no OUTSIDE reference', Object.entries(E).every(([k,v]) => !!v.experimental === (v.externalReference === false)));
ck('every row states whether an outside reference exists', Object.values(E).every(v => typeof v.externalReference === 'boolean'));
// --- Part 44: a badge may only come off with its reference NAMED ----------------------
// Replaces "pores: validity WITHOUT an outside reference still badges", which Part 44 made
// deliberately false. The invariant that replaces it is stricter, not looser: clearing a
// badge now requires the row to say WHAT the outside reference is, so a badge can never
// be removed by flipping a boolean alone.
ck('every un-badged row names its outside reference', Object.entries(E).every(([k,v]) =>
  v.externalReference !== true
  || (typeof v.referenceBasis === 'string' && v.referenceBasis.length > 20
      && /\(\d{4}\)|\d{4}\b|human-marked/.test(v.referenceBasis))));
ck('every badged row has NO reference basis', Object.values(E).every(v =>
  v.externalReference !== false || v.referenceBasis === null));
ck('redness: badge off, resting on the CIE a* standard', (() => {
  const v = E.redness, r = ProgressManager.evidenceDisplay('redness', {severity:'minimal'}, false);
  return v.externalReference === true && /a\*/.test(v.referenceBasis) && r.badge === null;
})());
ck('redness still claims no severity bands', E.redness.severityCalibrated === false
   && /no severity bands/.test(E.redness.validity));
ck('pores: badge off, resting on the published chart', (() => {
  const v = E.pores, r = ProgressManager.evidenceDisplay('pores', {severity:'moderate'}, false);
  return v.externalReference === true && /François/.test(v.referenceBasis) && r.badge === null;
})());
ck('pores row does not claim width is chart-validated',
   /WIDTH is not\s+'?\s*\+?\s*'?chart-validated|width is not chart-validated/i.test(E.pores.validity.replace(/\s+/g,' ')));
ck('pores row admits the chart alone does not show specificity',
   /chart alone does not show/.test(E.pores.validity));
ck('skinType keeps its band, no badge', (() => { const r = ProgressManager.evidenceDisplay('skinType', {fst:'II'}, false); return r.severity === 'Type II' && r.badge === null; })());
ck('acne: no badge (has validity) but severity suppressed', (() => { const r = ProgressManager.evidenceDisplay('acne', {severity:'moderate'}, false); return r.badge === null && /repeats to/.test(r.severity); })());
ck('redness severity replaced by measured variation', /repeats to .*0\.42/.test(ProgressManager.evidenceDisplay('redness', {severity:'minimal'}, false).severity));
ck('no card still prints significant/moderate/minimal', cases.every(([k,d]) => k === 'skinType' || !/^(significant|moderate|minimal)$/.test(ProgressManager.evidenceDisplay(k,d,false).severity)));
ck('unmeasured short-circuits everything', (() => { const r = ProgressManager.evidenceDisplay('redness', {severity:'minimal'}, true); return r.severity === 'not measured' && r.badge === null; })());
ck('unknown key does not throw', (() => { try { const r = ProgressManager.evidenceDisplay('nope', {severity:'x'}, false); return r.severity === 'x' && r.badge === null; } catch (e) { return false; } })());
ck('null data does not throw', (() => { try { ProgressManager.evidenceDisplay('redness', null, false); return true; } catch (e) { return false; } })());
// --- what an unmeasured card is allowed to say -------------------------------
// Regression: both renderers printed "No face was detected in this photo" over the top of
// whatever reason the card had recorded. A user whose face WAS detected, whose spots were
// counted and whose skin tone was read was told no face was detected. See unmeasuredReason.
const R = ProgressManager.unmeasuredReason;
ck('no evidence row still claims Tamura as something the app reports',
   Object.values(E).every(v => !v.validity || !/reports Tamura|Tamura coarseness/.test(v.validity)));

ck('a card keeps its OWN reason when it has one',
   R({unmeasured:true, description:'your eyes could not be located'}, true)
     === 'your eyes could not be located');
ck('a card with no reason falls back to the global sentence',
   /No face was detected/.test(R({}, true)));
ck('the global sentence is NOT shown over a specific reason',
   !/No face was detected/.test(R({description:'Too far from the camera to resolve pores'}, true)));
ck('a measured card still shows its description', R({description:'11 spots'}, false) === '11 spots');
ck('a measured card with no description does not claim no face', R({}, false) === '');
ck('null data does not throw here either', R(null, true).length > 0);

// A card may not advertise a tighter repeat variation than the gate actually enforces.
// The pores card read "±0.7% of count" while the gate ran on 1.16 /cm² (~2.3%), so a user
// shown a 1% move would have thought it meant something the app would then suppress.
const SD = ProgressManager.REPEATABILITY;
const pinned = { skinType: ['ita','itaPoorLight'], acne: ['spots'],
                 redness: ['redness'], pores: ['pores'] };
for (const [k, keys] of Object.entries(pinned)) {
  const str = ProgressManager.METRIC_EVIDENCE[k].repeatability;
  ck(`${k} quotes the SD its gate uses`, keys.every(kk => str.includes(String(SD[kk]))));
}

ck('measuredVariation false for skinType', ProgressManager.evidenceDisplay('skinType', {fst:'II'}, false).measuredVariation === false);
console.log(fail ? `\n${fail} FAILURE(S)` : '\nall assertions pass');
process.exit(fail ? 1 : 0);
