// Part 58 — Digital Shelf evaluation (Objective 3). Prints the tables used in Chapter 4.
const S = require('../js/digital-shelf.js');
const db2 = require('../data/ingredient-database.json');
const db1 = require('./fixtures/ingredient-database.v1.json');
const oldDetect = require('./fixtures/old_detector.js');
const score = require('./fixtures/score.js');
const dev = require('./fixtures/shelf_dev.json'), held = require('./fixtures/shelf_heldout.json');
let fail = 0; const ck = (n, c) => { console.log('  ', c ? 'ok  ' : 'FAIL', n); if (!c) fail++; };
const cls = (id) => id === 'retinol' ? 'retinoid' : id;
const newIds = (p) => S.detect(p, db2).map(d => cls(d.id));
const pct = (x) => (100 * x).toFixed(1) + '%';

// ---------- 1. Active detection ----------
console.log('\n1. ACTIVE DETECTION (6 classes x product; truth labelled from product name/claims)');
const R = {};
for (const [name, set] of [['development (19)', dev], ['held-out (10)', held]]) {
  const o = score(set, p => oldDetect(p, db1)), n = score(set, newIds);
  R[name] = { o, n };
  console.log(`   ${name.padEnd(17)} old: P ${pct(o.precision)} R ${pct(o.recall)} F1 ${o.f1.toFixed(3)} (FP ${o.fp}, FN ${o.fn})`
            + ` | new: P ${pct(n.precision)} R ${pct(n.recall)} F1 ${n.f1.toFixed(3)} (FP ${n.fp}, FN ${n.fn})`);
}
ck('held-out: new precision is higher than old', R['held-out (10)'].n.precision > R['held-out (10)'].o.precision);
ck('held-out: new recall is not lower than old', R['held-out (10)'].n.recall >= R['held-out (10)'].o.recall);
ck('held-out remaining error is the documented one (trace ascorbic acid in Neutrogena)',
   R['held-out (10)'].n.errors.join() === 'FP vitamin-c — Neutrogena Rapid Wrinkle Repair Retinol Regenerating Cream');

// ---------- 2. Conflict scenarios ----------
console.log('\n2. CONFLICT SCENARIOS (routines of real products; expected = evidence-based rule set v2)');
const all = {}; [...dev.products, ...held.products].forEach(p => { all[`${p.brand} ${p.name}`] = p; });
const P = (k) => { const hit = Object.keys(all).find(x => x.includes(k)); if (!hit) throw new Error('no product ' + k); return all[hit]; };
const key = (a, b) => [cls(a), cls(b)].sort().join('+');
const SC = [
  ['Differin + Pixi Glow Tonic', ['Differin', 'Glow Tonic'], ['aha+retinoid']],
  ['TO Retinol + CeraVe BPO wash', ['Retinol 0.5%', 'Acne Foaming Cream Wash'], ['benzoyl-peroxide+retinoid']],
  ['TO Granactive + TO Salicylic 2%', ['Granactive', 'Salicylic Acid 2%'], ['bha+retinoid']],
  ['Pixi Glow Tonic + TO Salicylic 2%', ['Glow Tonic', 'Salicylic Acid 2%'], ['aha+bha']],
  ['CeraVe BPO wash + TO Lactic 10%', ['Acne Foaming Cream Wash', 'Lactic Acid 10%'], ['aha+benzoyl-peroxide']],
  ['Effaclar Duo + COSRX BHA liquid', ['Effaclar Duo', 'BHA Blackhead'], ['benzoyl-peroxide+bha']],
  ['COSRX SA cleanser alone', ['Salicylic Acid Daily Gentle'], []],
  ['CeraVe SA Lotion alone (AHA+BHA in ONE product)', ['SA Lotion'], []],
  ['Effaclar Duo alone (BPO+BHA in ONE product)', ['Effaclar Duo'], []],
  ['CeraVe Vitamin C + TO Niacinamide', ['Vitamin C Serum', 'Niacinamide 10%'], []],
  ['CeraVe Retinol serum + CeraVe Vitamin C', ['Resurfacing Retinol', 'Vitamin C Serum'], []],
  ['Hydrating cleanser + PM lotion + AM SPF', ['Hydrating Facial Cleanser', 'PM Facial', 'AM Facial'], []],
  ['TO Retinol + CeraVe Night Cream', ['Retinol 0.5%', 'Night Cream'], []],
  ['Differin + Pixi + TO Salicylic 2%', ['Differin', 'Glow Tonic', 'Salicylic Acid 2%'], ['aha+retinoid', 'bha+retinoid', 'aha+bha']],
];
// Old behaviour: actives of the whole routine pooled (no product separation), old rule set.
const oldConflicts = (prods) => { const ids = new Set(); prods.forEach(p => oldDetect(p, db1).forEach(i => ids.add(i === 'retinoid' ? 'retinol' : i)));
  return db1.conflictRules.filter(r => ids.has(r.ingredient1) && ids.has(r.ingredient2)).map(r => key(r.ingredient1, r.ingredient2)); };
const newConflicts = (prods) => S.findConflicts(prods, db2).map(c => key(c.rule.ingredient1, c.rule.ingredient2));
const same = (a, b) => a.length === b.length && a.slice().sort().join() === b.slice().sort().join();
let oldOK = 0, newOK = 0;
SC.forEach(([label, ks, exp]) => {
  const prods = ks.map(P), o = oldConflicts(prods), n = newConflicts(prods);
  const ok = same(n, exp.map(e => e.split('+').sort().join('+'))), okOld = same(o, exp.map(e => e.split('+').sort().join('+')));
  if (ok) newOK++; if (okOld) oldOK++;
  console.log(`   ${ok ? 'ok  ' : 'FAIL'} ${label.padEnd(48)} expected [${exp.join(', ') || 'none'}]  new [${n.join(', ') || 'none'}]  old [${o.join(', ') || 'none'}]`);
  if (!ok) fail++;
});
console.log(`   scenarios correct: new ${newOK}/${SC.length}, old ${oldOK}/${SC.length}`);

// ---------- 3. Prevention ----------
console.log('\n3. PREVENTION (check before adding a product to a routine)');
const evening = [P('Differin')], morning = [P('Hydrating Facial Cleanser'), P('AM Facial')];
ck('adding Pixi (AHA) to an evening with Differin is caught', S.conflictsOnAdd(P('Glow Tonic'), evening, db2).length === 1);
ck('...and the morning routine is conflict-free, so "move" is offered', S.conflictsOnAdd(P('Glow Tonic'), morning, db2).length === 0);
ck('adding a gentle moisturiser to that evening is not stopped', S.conflictsOnAdd(P('Moisturizing Cream'), evening, db2).length === 0);
ck('an existing conflict is not re-reported when adding an unrelated product',
   S.conflictsOnAdd(P('Moisturizing Cream'), [P('Differin'), P('Glow Tonic')], db2).length === 0);
ck('adding the 2nd and 3rd exfoliant reports only the new conflicts',
   S.conflictsOnAdd(P('Salicylic Acid 2%'), [P('Differin'), P('Glow Tonic')], db2).length === 2);

// ---------- 4. PAO expiry ----------
console.log('\n4. PAO EXPIRY DATES (expected = calendar month arithmetic, end-of-month clamped)');
const oldExpiry = (opened, m) => { const d = new Date(opened); d.setMonth(d.getMonth() + m);   // the old code
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const PAO = [['2026-01-15', 6, '2026-07-15'], ['2026-12-15', 12, '2027-12-15'], ['2026-08-31', 6, '2027-02-28'],
             ['2027-08-31', 6, '2028-02-29'], ['2026-01-31', 1, '2026-02-28'], ['2026-03-31', 1, '2026-04-30'],
             ['2026-05-31', 3, '2026-08-31'], ['2026-10-31', 24, '2028-10-31']];
let paoOld = 0, paoNew = 0;
PAO.forEach(([o, m, exp]) => { const n = S.ymd(S.addMonths(o, m)), ol = oldExpiry(o, m);
  if (n === exp) paoNew++; if (ol === exp) paoOld++;
  console.log(`   ${n === exp ? 'ok  ' : 'FAIL'} opened ${o} + ${String(m).padStart(2)} months -> expected ${exp}  new ${n}  old ${ol}${ol === exp ? '' : '  (old wrong)'}`);
  if (n !== exp) fail++; });
console.log(`   expiry dates correct: new ${paoNew}/${PAO.length}, old ${paoOld}/${PAO.length}`);
const st = (today) => S.paoStatus('2026-01-15', 6, today);
ck('on the expiry date -> expired', st('2026-07-15').status === 'expired');
ck('1 day before -> expiring soon, 1 day left', st('2026-07-14').status === 'expiring_soon' && st('2026-07-14').daysRemaining === 1);
ck('30 days before -> expiring soon', st('2026-06-15').status === 'expiring_soon');
ck('31 days before -> safe', st('2026-06-14').status === 'safe');
ck('date strings read as local calendar dates', S.ymd(S.toLocalDate('2026-03-01')) === '2026-03-01');

console.log(fail ? `\n${fail} FAILED` : '\nall passed'); process.exit(fail ? 1 : 0);
