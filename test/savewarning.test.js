// Part 52: the "Save anyway?" text is short, plain, and still says what is wrong.
const fs = require('fs');
const src = fs.readFileSync('js/main-progress.js', 'utf8');
const i = src.indexOf('    static saveWarningText(st) {');
let d = 0, j = src.indexOf('{', i);
for (let k = j; k < src.length; k++) { if (src[k] === '{') d++; else if (src[k] === '}') { d--; if (d === 0) { j = k + 1; break; } } }
eval('class P {\n' + src.slice(i, j) + '\n}\nglobal.P = P;');
let fail = 0; const ck = (n, c) => { console.log('  ', c ? 'ok  ' : 'FAIL', n); if (!c) fail++; };
const cases = {
  'your screenshot': { issues: ['lit from one side', 'out of focus'], distanceIssues: [], itaSD: 3.45 },
  'too dark only':   { issues: ['too dark'], distanceIssues: [] },
  'distance only':   { issues: ['much closer to the camera than your other photos'], distanceIssues: ['much closer to the camera than your other photos'] },
  'light + distance':{ issues: ['overexposed', 'further from the camera than usual'], distanceIssues: ['further from the camera than usual'] },
  'nothing known':   { issues: [], distanceIssues: [] }
};
for (const [n, st] of Object.entries(cases)) console.log(`   ${n.padEnd(17)} ${P.saveWarningText(st)}`);
const all = Object.values(cases).map(st => P.saveWarningText(st));
ck('no degrees, ± or ITA jargon', all.every(t => !/[°±]|ITA|repeat to/.test(t)));
ck('single-problem messages are short (<= 120 chars)', [all[1], all[2]].every(t => t.length <= 120));
ck('even the worst case stays short (<= 180 chars)', all.every(t => t.length <= 180));
ck('screenshot case names both problems',
   /lit from one side and a little blurry/.test(all[0]));
ck('screenshot case gives both fixes', /facing a window and holding still/.test(all[0]));
ck('too bright is not told to face a window', !/window/.test(all[3]) && /away from direct light/.test(all[3]));
ck('too dark is told to find brighter light', /brighter light/.test(all[1]));
ck('distance case says closer, suggests usual distance', /taken closer than usual/.test(all[2]) && /usual distance/.test(all[2]));
ck('"overexposed" becomes "too bright"', /too bright/.test(all[3]) && !/overexposed/.test(all[3]));
console.log(fail ? `\n${fail} FAILED` : '\nall passed'); process.exit(fail ? 1 : 0);
