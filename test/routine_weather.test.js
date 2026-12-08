// Part 57: the routine itself responds to the weather (Objective 2).
const E = require('../js/env-advice.js');
let fail = 0; const ck = (n, c) => { console.log('  ', c ? 'ok  ' : 'FAIL', n); if (!c) fail++; };
const S = (id, category) => ({ id, name: id, category });
const morning = [S('cl', 'cleanser'), S('ser', 'serum-water-based'), S('oil', 'oil'), S('moi', 'moisturizer'), S('spf', 'spf')];
const evening = [S('cl', 'cleanser'), S('ex', 'exfoliator'), S('moi', 'moisturizer')];
const mild = { uv: 1, humidity: 60, temp: 27, aqi: 15 };

console.log('nothing changes on a mild day:');
let r = E.adjustRoutine(morning, 'morning', mild);
ck('no notes, no added steps', Object.keys(r.notes).length === 0 && r.added.length === 0);
ck('no weather data -> no changes', E.adjustRoutine(morning, 'morning', null).added.length === 0);
ck('empty routine -> nothing added', E.adjustRoutine([], 'morning', { uv: 10 }).added.length === 0);

console.log('sun:');
r = E.adjustRoutine(morning, 'morning', { uv: 6 });
ck('UV 6 -> sunscreen step gets "reapply every 2 hours"', /reapply every 2 hours/.test((r.notes.spf || [])[0]));
r = E.adjustRoutine(morning.filter(s => s.category !== 'spf'), 'morning', { uv: 9 });
ck('no sunscreen in routine + UV 9 -> sunscreen step added at the end', r.added.length === 1 && r.added[0].category === 'spf' && r.added[0].position === 'end');
ck('...and it says avoid the midday sun', /midday/.test(r.added[0].instructions));
ck('UV never touches the evening routine', E.adjustRoutine(evening, 'evening', { uv: 11 }).added.length === 0);
ck('UV 2 -> no sun changes', E.adjustRoutine(morning, 'morning', { uv: 2 }).notes.spf === undefined);

console.log('heat and humidity:');
r = E.adjustRoutine(morning, 'morning', { humidity: 85, temp: 33 });
ck('facial oil flagged to skip or lighten', /lighter product/.test((r.notes.oil || [])[0]));
ck('moisturiser told light, non-comedogenic', /non-comedogenic/.test((r.notes.moi || [])[0]));
ck('cleanser told to wash after sweating', /after sweating/.test((r.notes.cl || [])[0]));
ck('water-based serum untouched', r.notes.ser === undefined);
ck('applies in the evening too', /lighter/.test(E.adjustRoutine([S('o', 'serum-oil-based')], 'evening', { humidity: 90 }).notes.o[0]));

console.log('air:');
r = E.adjustRoutine(evening, 'evening', { aqi: 70 });
ck('poor air -> evening cleanser told to cleanse gently', /cleanse gently/.test(r.notes.cl[0]));
ck('poor air -> exfoliator: skip if a scrub', /scrub/.test(r.notes.ex[0]));
r = E.adjustRoutine([S('moi', 'moisturizer')], 'evening', { aqi: 70 });
ck('no cleanser + poor air -> gentle cleanser added FIRST', r.added[0].category === 'cleanser' && r.added[0].position === 'start');
ck('moderate air (AQI 50) -> no change', E.adjustRoutine(evening, 'evening', { aqi: 50 }).added.length === 0
   && E.adjustRoutine(evening, 'evening', { aqi: 50 }).notes.cl === undefined);

console.log('dry air:');
ck('dry -> moisturiser told richer', /richer/.test(E.adjustRoutine(evening, 'evening', { humidity: 30 }).notes.moi[0]));
r = E.adjustRoutine([S('cl', 'cleanser')], 'morning', { humidity: 30 });
ck('dry + no moisturiser -> moisturiser added', r.added.length === 1 && r.added[0].category === 'moisturizer');

console.log('the routine itself is never modified:');
const before = JSON.stringify(morning);
E.adjustRoutine(morning, 'morning', { uv: 11, humidity: 90, temp: 35, aqi: 120 });
ck('input steps unchanged', JSON.stringify(morning) === before);
console.log(fail ? `\n${fail} FAILED` : '\nall passed'); process.exit(fail ? 1 : 0);
