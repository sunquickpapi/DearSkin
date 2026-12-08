// Part 56: weather advice — every rule fires where it should and names a real source.
const E = require('../js/env-advice.js');
let fail = 0; const ck = (n, c) => { console.log('  ', c ? 'ok  ' : 'FAIL', n); if (!c) fail++; };
const ids = (d) => E.evaluate(d).map(a => a.id);

console.log('sources:');
ck('every rule cites at least one source', E.RULES.every(r => r.sources.length > 0));
ck('every cited source exists, with a full citation and a URL',
   E.RULES.every(r => r.sources.every(s => E.SOURCES[s] && E.SOURCES[s].full.length > 40 && /^https:\/\//.test(E.SOURCES[s].url))));
ck('every rule explains its basis', E.RULES.every(r => typeof r.basis === 'string' && r.basis.length > 20));
const allText = [ {uv:12,humidity:90,temp:35,aqi:120}, {uv:4,humidity:30,temp:25,aqi:65} ]
  .flatMap(d => E.evaluate(d).map(a => a.text)).join(' ');
ck('no unsourced claims left ("SPF 50+", "double cleansing")', !/SPF 50|double cleans/i.test(allText));

console.log('UV (WHO categories):');
ck('UV 2 -> no UV advice', !ids({ uv: 2 }).some(i => i.startsWith('uv')));
ck('UV 3 -> moderate', E.uvCategory(3).label === 'Moderate UV' && ids({ uv: 3 })[0] === 'uv-moderate-high');
ck('UV 6 -> high, same WHO advice band', E.uvCategory(6).label === 'High UV' && ids({ uv: 6 })[0] === 'uv-moderate-high');
ck('UV 8 -> very high, avoid midday', E.uvCategory(8).label === 'Very High UV' && ids({ uv: 8 })[0] === 'uv-very-high');
ck('UV 11 -> extreme', E.uvCategory(11).label === 'Extreme UV');
ck('UV advice says SPF 30+ and every 2 hours', /SPF 30\+/.test(E.evaluate({ uv: 9 })[0].text) && /2 hours/.test(E.evaluate({ uv: 9 })[0].text));

console.log('heat and humidity (the gaps):');
ck('85% and 33 °C -> hot-and-humid', ids({ humidity: 85, temp: 33 }).includes('hot-humid'));
ck('85% at 29 °C -> very humid (not hot)', ids({ humidity: 85, temp: 29 }).join() === 'humid');
ck('33 °C at 60% -> hot (not humid)', ids({ humidity: 60, temp: 33 }).join() === 'hot');
ck('temperature now affects advice', ids({ temp: 34, humidity: 60 }).length === 1);
ck('a typical Malaysian afternoon (UV 10, 84%, 33 °C, AQI 35) gets UV + hot-humid advice',
   ids({ uv: 10, humidity: 84, temp: 33, aqi: 35 }).join() === 'uv-very-high,hot-humid');

console.log('air and dryness:');
ck('AQI 59 (moderate) -> nothing', !ids({ aqi: 59 }).includes('air-poor'));
ck('AQI 60 (EEA poor) -> cleanse tonight', ids({ aqi: 60 }).includes('air-poor') && E.aqiBand(60) === 'poor');
ck('humidity 39% -> dry air', ids({ humidity: 39 }).includes('dry'));
ck('missing data -> no crash, mild message', E.evaluate({ uv: null, humidity: null, temp: null, aqi: null }).length === 0
   && E.forSlot({}, 'morning').id === 'calm');

console.log('routine slots:');
const day = { uv: 9, humidity: 85, temp: 33, aqi: 70 };
ck('morning leads with sun protection', E.forSlot(day, 'morning').id === 'uv-very-high');
ck('evening leads with pollutant cleansing', E.forSlot(day, 'evening').id === 'air-poor');
ck('UV advice never shown in the evening', E.forSlot({ uv: 9 }, 'evening').id === 'calm');
console.log(fail ? `\n${fail} FAILED` : '\nall passed'); process.exit(fail ? 1 : 0);
