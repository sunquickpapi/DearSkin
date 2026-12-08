/* pore-detect + the geometry and composite changes that came with it. */
const fs=require('fs'), path=require('path');
const PD=require('../js/pore-detect.js');
const src=fs.readFileSync('js/main-progress.js','utf8');
const grab=(a,b)=>{const i=src.indexOf(a),j=src.indexOf(b,i);
  if(i<0||j<0) throw new Error('lift '+a); return src.slice(i,j);};
// lift in FILE order: GATE_K/GATES -> COMPOSITE(+helpers) -> REPEATABILITY -> PORE_PATCH
eval('class ProgressManager {\n'
  + grab('    static GATE_K','    static COMPOSITE = {')
  + grab('    static COMPOSITE = {','    static METRIC_EVIDENCE')
  + grab('    static REPEATABILITY = {','    static DETECT_SIZES')
  + grab('    static PORE_PATCH = {','    static SPOT_PARAMS = ')
  + '\n}\nglobal.ProgressManager=ProgressManager;');
const P=ProgressManager;
let fail=0; const ck=(n,c)=>{console.log('  ',c?'ok  ':'FAIL',n); if(!c)fail++;};

const eye=(cx,cy,iod)=>({getLeftEye:()=>[{x:cx-iod/2,y:cy}],getRightEye:()=>[{x:cx+iod/2,y:cy}]});

console.log('geometry:');
const g=P.cheekPatchesFromLandmarks(eye(1202,1354,614),2316,3088);
ck('two cheek patches', g && g.patches.length===2);
ck('patch is 36mm square at a 62mm IOD', Math.abs(g.patches[0].size/g.pxPerMM - 36) < 1.5);
ck('px/mm ~9.9 at IOD 614', Math.abs(g.pxPerMM-9.9)<0.1);
ck('patches are mirrored about the eye midpoint', (()=>{
   const [a,b]=g.patches; return Math.abs((a.x+a.size/2 + b.x+b.size/2)/2 - 1202) < 2;})());
const far=P.cheekPatchesFromLandmarks(eye(1202,1354,701),2316,3088);
ck('same PHYSICAL area at a different distance',
   Math.abs(far.patches[0].size/far.pxPerMM - g.patches[0].size/g.pxPerMM) < 1.0);
ck('patch grows in pixels when closer', far.patches[0].size > g.patches[0].size);

console.log('\nguards:');
ck('no landmarks -> null', P.cheekPatchesFromLandmarks(null,2316,3088)===null);
ck('malformed -> null', P.cheekPatchesFromLandmarks({},2316,3088)===null);
ck('too far away -> tooSmall, not a number',
   (()=>{const r=P.cheekPatchesFromLandmarks(eye(300,300,200),1000,1000); return r && r.tooSmall===true;})());
ck('patch off the frame edge is dropped',
   (()=>{const r=P.cheekPatchesFromLandmarks(eye(60,1354,614),2316,3088);
         return r===null || r.patches.length<2;})());

console.log('\nskin test:');
ck('a skin tone passes', P.isSkinPixel(205,175,150));
ck('hair does not', !P.isSkinPixel(25,22,20));
ck('a blue wall does not', !P.isSkinPixel(190,200,215));

console.log('\ncomposite:');
ck('pores direction flipped: more per cm2 is worse',
   P.GATES.pores.higherIsBetter === false);
ck('pores gate unit is per cm2', /cm/.test(P.GATES.pores.unit));
ck('an unmeasured component renormalises rather than depressing', (()=>{
   const all=P.compositeScore({redness:60,acne:60,pores:60,texture:60});
   const some=P.compositeScore({redness:60,acne:60,texture:60});
   return all===60 && some===60;})());
ck('coverage reports how much was measured', (()=>{
   const c=P.compositeCoverage({redness:60,acne:60,texture:60});
   return Math.abs(c - (1-P.COMPOSITE.weights.pores)) < 1e-9;})());
ck('nothing measured -> 0, not NaN', P.compositeScore({})===0);

console.log('\ndetector on synthetic skin:');
function patch(n,seed){
  const S=180, d=new Uint8ClampedArray(S*S*4);
  let st=seed>>>0; const rnd=()=>((st=(st*1664525+1013904223)>>>0)/4294967296);
  for(let i=0;i<S*S;i++){const j=i*4; const n_=(rnd()-0.5)*3;
    d[j]=205+n_; d[j+1]=175+n_; d[j+2]=150+n_; d[j+3]=255;}
  for(let k=0;k<n;k++){
    const x=3+Math.floor(rnd()*(S-6)), y=3+Math.floor(rnd()*(S-6));
    for(let dy=-1;dy<=1;dy++)for(let dx=-1;dx<=1;dx++){
      const j=((y+dy)*S+(x+dx))*4; d[j]*=0.80; d[j+1]*=0.80; d[j+2]*=0.82;}}
  return {data:d,S};
}
const r0=PD.detectPores(patch(0,1),180,180,P.isSkinPixel);
const r1=PD.detectPores(patch(120,2),180,180,P.isSkinPixel);
const r2=PD.detectPores(patch(300,3),180,180,P.isSkinPixel);
console.log(`     0 -> ${r0.count}, 120 -> ${r1.count}, 300 -> ${r2.count}`);
ck('responds monotonically to pore density', r0.count < r1.count && r1.count < r2.count);
ck('clean skin gives few false pores', r0.count < 20);
ck('reports a sharpness figure', typeof r1.sharpness==='number' && r1.sharpness>0);
ck('deterministic', PD.detectPores(patch(120,2),180,180,P.isSkinPixel).count === r1.count);
ck('each detection carries its depth', r1.points.length>0
   && r1.points.every(q=>typeof q.depth==='number' && q.depth > PD.DEFAULTS.minDepth));

// Regression for the fault that retired the connected-component detector (Part 36).
// It thresholded the band-pass and kept blobs of area 2-60px, so a DEEP pore spread a
// blob wider than the cap and was discarded: recall of a clear pore was 18% at the low
// threshold and never above 53%. The symptom visible from here is that counting MORE
// contrast must never find FEWER pores.
function contrastPatch(n, mul, seed){
  const S=180, d=new Uint8ClampedArray(S*S*4);
  let st=seed>>>0; const rnd=()=>((st=(st*1664525+1013904223)>>>0)/4294967296);
  for(let i=0;i<S*S;i++){const j=i*4; const q=(rnd()-0.5)*3;
    d[j]=205+q; d[j+1]=175+q; d[j+2]=150+q; d[j+3]=255;}
  const xs=[], ys=[];
  for(let k=0;k<n;k++){ xs.push(6+Math.floor(rnd()*(S-12))); ys.push(6+Math.floor(rnd()*(S-12))); }
  for(let k=0;k<n;k++){
    for(let dy=-2;dy<=2;dy++)for(let dx=-2;dx<=2;dx++){
      const w=Math.exp(-(dx*dx+dy*dy)/2.0), f=1-mul*w;
      const j=((ys[k]+dy)*S+(xs[k]+dx))*4;
      d[j]*=f; d[j+1]*=f; d[j+2]*=f;}}
  return {data:d};
}
const shallow=PD.detectPores(contrastPatch(80,0.08,9),180,180,P.isSkinPixel).count;
const deep   =PD.detectPores(contrastPatch(80,0.30,9),180,180,P.isSkinPixel).count;
const deeper =PD.detectPores(contrastPatch(80,0.55,9),180,180,P.isSkinPixel).count;
console.log(`     same 80 pores at 8% / 30% / 55% contrast -> ${shallow} / ${deep} / ${deeper}`);
ck('a deeper pore is never LOST (the area-cap fault)', deep >= shallow && deeper >= deep - 2);
ck('deep pores are nearly all found', deeper >= 72);
ck('threshold is the one the sweep chose', PD.DEFAULTS.minDepth === 5.0);
ck('a mostly-not-skin patch is dropped, not averaged in',
   typeof P.PORE_PATCH.minSkinFrac === 'number' && P.PORE_PATCH.minSkinFrac > 0);

// --- pore SIZE (Part 39) -----------------------------------------------------
// Expert grading tracks size, not density (Francois et al. 2009, r=0.76 vs 0.03), so the
// size estimate has to actually respond to size. Calibration against stamped pores gives
// r=+0.986 with a floor near 250um; these assert the properties that floor implies.
const sizeOf = (n, mul, seed) =>
  PD.detectPores(contrastPatch(n, mul, seed), 180, 180, P.isSkinPixel);
{
  const wide = PD.detectPores(widthPatch(60, 3.0, 21), 180, 180, P.isSkinPixel);
  const narrow = PD.detectPores(widthPatch(60, 1.2, 21), 180, 180, P.isSkinPixel);
  console.log(`     stamped sigma 1.2 vs 3.0 px -> half-width `
    + `${narrow.halfWidthPx.toFixed(2)} vs ${wide.halfWidthPx.toFixed(2)} px`);
  ck('a wider pore measures wider', wide.halfWidthPx > narrow.halfWidthPx);
  ck('every sized pore carries its own width',
     wide.points.filter(q => q.halfWidthPx === q.halfWidthPx).length === wide.sized);
  ck('sized never exceeds count', wide.sized <= wide.count);
  ck('the median is finite on a real-looking patch', isFinite(narrow.halfWidthPx));
  ck('a blank patch yields no size rather than a fake one',
     (() => { const r = sizeOf(0, 0.3, 4); return r.count === 0 && !isFinite(r.halfWidthPx); })());
  ck('halfWidth refuses a profile that never falls to half',
     !isFinite(PD.halfWidth(new Float32Array(400).fill(9), 20, 20, 10, 10, 9, 6)));
  ck('median of an even-length list averages the middle two',
     PD.median([1, 2, 3, 4]) === 2.5);
}

function widthPatch(n, sigma, seed) {
  const S = 180, d = new Uint8ClampedArray(S * S * 4);
  let st = seed >>> 0; const rnd = () => ((st = (st * 1664525 + 1013904223) >>> 0) / 4294967296);
  for (let i = 0; i < S * S; i++) { const j = i * 4, q = (rnd() - 0.5) * 3;
    d[j] = 205 + q; d[j + 1] = 175 + q; d[j + 2] = 150 + q; d[j + 3] = 255; }
  const R = Math.ceil(sigma * 3);
  for (let k = 0; k < n; k++) {
    const x = R + 2 + Math.floor(rnd() * (S - 2 * R - 4));
    const y = R + 2 + Math.floor(rnd() * (S - 2 * R - 4));
    for (let dy = -R; dy <= R; dy++) for (let dx = -R; dx <= R; dx++) {
      const f = 1 - 0.30 * Math.exp(-(dx * dx + dy * dy) / (2 * sigma * sigma));
      const j = ((y + dy) * S + (x + dx)) * 4;
      d[j] *= f; d[j + 1] *= f; d[j + 2] *= f;
    }
  }
  return { data: d };
}
console.log(fail?`\n${fail} FAILURE(S) so far`:'\ndetector assertions pass');

// --- capture gate: focus ---
(() => {
  const src2 = fs.readFileSync('js/main-progress.js','utf8');
  // Brace-matched extraction. String end-markers kept slipping as the file changed and a
  // bad slice produces a SyntaxError that looks like a code fault rather than a test fault.
  function member(name) {
    const i = src2.indexOf(name);
    if (i < 0) throw new Error('not found: ' + name);
    let j = src2.indexOf('{', i), depth = 0, k = j;
    for (; k < src2.length; k++) {
      if (src2[k] === '{') depth++;
      else if (src2[k] === '}') { depth--; if (!depth) break; }
    }
    return src2.slice(i, k + 1) + (name.includes('=') ? ';' : '');
  }
  eval('class PM2 {\n'
    + member('static CAPTURE = {')
    + '\n' + member('static REPEATABILITY = {')
    + '\n' + member('static SHARPNESS = {')
    + '\n' + member('static gradeDistance(')
    + '\n' + member('static gradeCapture(')
    + '\n}\nglobal.PM2 = PM2;');
  global.ProgressManager = PM2;          // gradeCapture reads ProgressManager.SHARPNESS
  let f2 = 0; const ck2 = (n,c) => { console.log('  ', c?'ok  ':'FAIL', n); if(!c) f2++; };
  console.log('\ncapture gate, focus:');
  const good = PM2.gradeCapture(63, 2.0, 0.45, 0.45, 500, 500);
  const soft = PM2.gradeCapture(63, 2.0, 0.45, 0.45, 60, 500);
  const rel  = PM2.gradeCapture(63, 2.0, 0.45, 0.45, 180, 600);
  const none = PM2.gradeCapture(63, 2.0, 0.45, 0.45);
  ck2('a sharp frame is not flagged', !good.issues.some(i=>/focus|soft/.test(i)));
  ck2('a clearly soft frame is flagged and severe',
      soft.issues.some(i=>/out of focus/.test(i)) && soft.quality === 'poor');
  ck2('softer than the personal median is flagged, not severe',
      rel.issues.some(i=>/softer than/.test(i)) && rel.quality !== 'poor');
  ck2('omitting sharpness leaves the old grade untouched',
      JSON.stringify(none.issues) === JSON.stringify(good.issues));
  ck2('sharpness is carried out of the grade', good.sharpness === 500 && none.sharpness === null);
  fail += f2;
  console.log(f2 ? `\n${f2} FAILURE(S) in the focus gate` : '\nfocus gate assertions pass');
})();

console.log(fail ? `\n${fail} FAILURE(S) TOTAL` : '\nALL ASSERTIONS PASS');
process.exit(fail ? 1 : 0);
