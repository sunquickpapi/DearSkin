// Part 65: the humid-day routine reminder (prediction-engine.js) follows the sourced weather rules.
const path = require('path');
global.EnvAdvice = require(path.join(__dirname, '..', 'js', 'env-advice.js'));
const P = require(path.join(__dirname, '..', 'js', 'prediction-engine.js'));
const p = new P();
let fail = 0; const ck = (n, c) => { console.log('  ', c ? 'ok  ' : 'FAIL', n); if (!c) fail++; };

const today = new Date(2026, 10, 3, 10, 0);            // 3 Nov 2026, local time
const day = (n) => { const d = new Date(today); d.setDate(d.getDate() - n); return P.dateKey(d); };
const hist = (k) => Array.from({ length: k }, (_, i) => day(i)); // routine done on the last k days
const run = (h, k) => p.analyzeFlareUpRisk({ humidity: h }, hist(k), today);
const type = (r) => (r ? r.type : null);

console.log('threshold:');
ck('humidity cut-off is the sourced rule\'s (EnvAdvice.T.HUMID = 80), not 70', p.highHumidityThreshold === EnvAdvice.T.HUMID && p.highHumidityThreshold === 80);

console.log('humid-day reminder:');
ck('UAT day 1 (77%, routine not done) -> no humid reminder', type(run(77, 0)) !== 'humid-routine');
ck('79% and 0 of 5 days -> no humid reminder', type(run(79, 0)) !== 'humid-routine');
ck('80% and 0 of 5 days -> humid reminder', type(run(80, 0)) === 'humid-routine');
ck('85% and 3 of 5 days -> humid reminder', type(run(85, 3)) === 'humid-routine');
ck('85% and 4 of 5 days -> nothing', run(85, 4) === null);
ck('85% and 5 of 5 days -> nothing', run(85, 5) === null);

console.log('low-consistency reminder:');
ck('dry day, 1 of 5 days -> routine reminder', type(run(50, 1)) === 'maintenance');
ck('dry day, 2 of 5 days -> nothing', run(50, 2) === null);
ck('no humidity reading, 4 of 5 days -> nothing', p.analyzeFlareUpRisk({}, hist(4), today) === null);
ck('no humidity reading, 0 of 5 days -> routine reminder only', type(p.analyzeFlareUpRisk({}, [], today)) === 'maintenance');

console.log('window:');
ck('a day 6 days ago is not counted', type(p.analyzeFlareUpRisk({ humidity: 85 }, [day(5), day(6), day(7), day(8)], today)) === 'humid-routine');
ck('dates are local YYYY-MM-DD', P.dateKey(new Date(2026, 0, 5)) === '2026-01-05');

console.log('guards:');
ck('no weather object -> nothing', p.analyzeFlareUpRisk(null, [], today) === null);
ck('history not a list -> nothing', p.analyzeFlareUpRisk({ humidity: 90 }, null, today) === null);

console.log('wording and basis:');
const msgs = [run(85, 0), run(50, 0)].map(r => r.title + ' ' + r.description).join(' ');
ck('no prediction claim ("Predictive", "breakout risk")', !/predictive|breakout risk/i.test(msgs));
ck('no withdrawn measurement named ("texture")', !/texture/i.test(msgs));
ck('humid reminder states the humidity and the days done', /85%/.test(run(85, 3).description) && /3 of the last 5 days/.test(run(85, 3).description));
ck('humid reminder cites the humidity sources and de Lucas 2015', ['Yang et al., 2020', 'Rubenstein & Malerich, 2014', 'de Lucas et al., 2015'].every(s => run(85, 0).sources.includes(s)));
ck('routine reminder cites de Lucas 2015', run(50, 0).sources.includes('de Lucas et al., 2015'));

console.log(fail ? `\n${fail} FAILED` : '\nall passed'); process.exit(fail ? 1 : 0);
