/* roiFromLandmarks: geometry, guards, and the stability claim. */
const fs=require('fs');
const src=fs.readFileSync('js/main-progress.js','utf8');
const grab=(a,b)=>{const i=src.indexOf(a),j=src.indexOf(b); if(i<0||j<0)throw new Error('lift '+a); return src.slice(i,j);};
eval('class ProgressManager {\n'+grab('    static ROI_FROM_LANDMARKS = {','    static SPOT_PARAMS = ')+'\n}\nglobal.ProgressManager=ProgressManager;');
let fail=0; const ck=(n,c)=>{console.log('  ',c?'ok  ':'FAIL',n); if(!c)fail++;};

const eye=(cx,cy,iod)=>({
  getLeftEye : ()=>[{x:cx-iod/2,y:cy}],
  getRightEye: ()=>[{x:cx+iod/2,y:cy}]
});
const R=(lm,s=1,w=600,h=800)=>ProgressManager.roiFromLandmarks(lm,s,w,h);

// the calibration frames: eye centre (308.7,351.8), IOD 158.78 -> ROI 322.7x298.6 @ (297.5,451.8)
const r=R(eye(308.7,351.8,158.78));
ck('reproduces the calibrated width',  Math.abs((r.endX-r.startX)-322.7) < 2);
ck('reproduces the calibrated height', Math.abs((r.endY-r.startY)-298.6) < 2);
ck('reproduces the calibrated centre', Math.abs((r.startX+r.endX)/2-297.5)<2 && Math.abs((r.startY+r.endY)/2-451.8)<2);

// stability: the three real baseline IODs vs the three real box widths
const iods=[158.97,158.53,158.83], boxw=[439.3,419.6,415.1].map(v=>v*0.76);
const sd=v=>{const m=v.reduce((a,b)=>a+b)/v.length;return Math.sqrt(v.reduce((a,b)=>a+(b-m)**2,0)/(v.length-1));};
const lmw=iods.map(i=>{const q=R(eye(300,350,i)); return q.endX-q.startX;});
ck('landmark ROI width is >10x steadier than box ROI width', sd(boxw)/sd(lmw) > 10);
console.log(`     box sd ${sd(boxw).toFixed(2)}  landmark sd ${sd(lmw).toFixed(2)}  ratio ${(sd(boxw)/sd(lmw)).toFixed(1)}x`);

// scales with distance, as it must
const near=R(eye(300,350,180)), far=R(eye(300,350,120));
ck('region scales with inter-ocular distance', (near.endX-near.startX) > (far.endX-far.startX));
ck('ratio tracks IOD ratio', Math.abs(((near.endX-near.startX)/(far.endX-far.startX)) - 180/120) < 0.05);

// guards
ck('null landmarks -> null', R(null)===null);
ck('wrong shape -> null', R({})===null);
ck('empty eye arrays -> null', R({getLeftEye:()=>[],getRightEye:()=>[]})===null);
ck('tiny face -> null (IOD under 8% of frame)', R(eye(300,350,20))===null);
ck('NaN coords -> null', R(eye(NaN,350,160))===null);
ck('clamped to the canvas', (()=>{const q=R(eye(20,20,160)); return q===null || (q.startX>=0&&q.startY>=0);})());
ck('scale factor applied', (()=>{const a=R(eye(300,350,160),1), b=R(eye(600,700,320),0.5);
   return Math.abs((a.endX-a.startX)-(b.endX-b.startX))<2;})());
console.log(fail?`\n${fail} FAILURE(S)`:'\nall assertions pass');
process.exit(fail?1:0);
