// Plain-language cards (Part 50): value + real unit, one SUPPORTED level, short sentence.
const fs = require('fs');
const src = fs.readFileSync('js/main-progress.js', 'utf8');
const i = src.indexOf('    static GATE_K'), j = src.indexOf('    static DETECT_SIZES');
if (i < 0 || j < 0 || j < i) { console.log('LIFT FAILED'); process.exit(1); }
eval('class ProgressManager {\n' + src.slice(i, j) + '\n}\nglobal.ProgressManager = ProgressManager;');
const P = ProgressManager, S = P.simpleCard.bind(P);
let fail = 0; const ck = (n, c) => { console.log('  ', c ? 'ok  ' : 'FAIL', n); if (!c) fail++; };

const base = (o = {}) => Object.assign({
  skinType: { value: 'Intermediate', fst: 'III', cheekGap: 5, issues: [], distanceIssues: [] },
  redness:  { score: 81 },
  acne:     { count: 19, summary: '18 darkly pigmented, 1 reddened' },
  pores:    { score: 42, perCm2: 42, pxPerMM: 10 }
}, o);
const now = base();
const all = ['skinType', 'redness', 'acne', 'pores'].map(k => S(k, now, null));

console.log('the face of each card:');
for (const [k, c] of ['skinType', 'redness', 'acne', 'pores'].map((k, n) => [k, all[n]]))
  console.log(`   ${k.padEnd(9)} ${c.value} ${c.unit}  [${c.level}]  ${c.sentence}`);
console.log('\nassertions:');
ck('no card shows a % sign (none of these is a percentage)',
   all.every(c => !/%/.test(c.value + c.unit + c.sentence + (c.level || ''))));
ck('pores reads 42 per cm², not 42%', all[3].value === '42' && all[3].unit === 'per cm²');
ck('redness reads as a score out of 100', all[1].value === '81' && all[1].unit === '/ 100');
ck('no card uses an invented severity word',
   all.every(c => !/^(low|mild|moderate|high|severe|significant|minimal)$/i.test(c.level || '')));

// skin type
ck('skin type level is its band', all[0].value === 'Intermediate' && all[0].level === 'Type III');
ck('side lighting gives a short action, not a paragraph', (() => {
  const c = S('skinType', base({ skinType: { value: 'Intermediate', fst: 'III', issues: ['lit from one side'] } }), null);
  return /face a window/.test(c.alert) && c.alert.length < 70; })());
ck('an unreadable colour card says what to do', (() => {
  const c = S('skinType', base({ skinType: { value: 'Light', fst: 'II', issues: [],
    referenceNote: 'Colour reference not usable: not uniform -- is the whole region on the card?.' } }), null);
  return /keep the whole box on the card/.test(c.alert); })());
ck('a capture problem outranks the card note', (() => {
  const c = S('skinType', base({ skinType: { value: 'Light', fst: 'II', issues: ['too dark'],
    referenceNote: 'Colour reference not usable: x' } }), null);
  return /Too dark/.test(c.alert); })());
ck('a colour-checked photo says so', S('skinType', base({ skinType: { value: 'Light', fst: 'II', referenceUsed: true } }), null).ok
   === '✓ Colour-checked with your card');

// redness and acne: level = change since last photo, gated
ck('first photo: "First reading"', all[1].level === 'First reading' && all[2].level === 'First reading');
ck('redness within its gate: "About the same"', S('redness', now, base({ redness: { score: 80.5 } })).level === 'About the same');
ck('redness well above its gate in steady light: "Less red"', S('redness', now, base({ redness: { score: 70 } })).level === 'Less red');
ck('the same move under a big lighting change is NOT claimed', S('redness', now,
   base({ redness: { score: 76 }, skinType: { value: 'Intermediate', fst: 'III', cheekGap: 25 } })).level === 'About the same');
ck('acne 30 -> 19: "Fewer spots" (beyond the ±11 spot gate)', S('acne', now, base({ acne: { count: 31 } })).level === 'Fewer spots');
ck('acne 21 -> 19: "About the same"', S('acne', now, base({ acne: { count: 21 } })).level === 'About the same');
ck('acne sentence is plain: "18 dark, 1 red."', /^18 dark, 1 red\./.test(all[2].sentence));
ck('one spot is "spot"', S('acne', base({ acne: { count: 1, summary: '1 reddened' } }), null).unit === 'spot');
ck('a previous reading that was not measured gives "First reading"',
   S('redness', now, base({ redness: { score: 60, unmeasured: true } })).level === 'First reading');

// pores: level = published range
ck('42 /cm² is in the typical range', all[3].level === 'Typical range' && all[3].tone === 'neutral');
ck('5 /cm² is below typical', S('pores', base({ pores: { perCm2: 5 } }), null).level === 'Below typical');
ck('95 /cm² is above typical, and flagged', (() => { const c = S('pores', base({ pores: { perCm2: 95 } }), null);
   return c.level === 'Above typical' && c.tone === 'warn'; })());
ck('the range is the published one (Flament 2015: 10-80)', P.PORE_TYPICAL.min === 10 && P.PORE_TYPICAL.max === 80);

// unmeasured
ck('an unmeasured card shows a dash and says to tap for why', (() => {
  const c = S('pores', base({ pores: { unmeasured: true, description: 'Too far from the camera' } }), null);
  return c.value === '—' && c.level === 'Not measured' && /tap/.test(c.sentence); })());
ck('every short sentence is short (≤ 110 characters)', all.every(c => c.sentence.length <= 110));

console.log(fail ? `\n${fail} FAILURE(S)` : '\nall assertions pass');
process.exit(fail ? 1 : 0);
