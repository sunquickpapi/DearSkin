// Part 61: warnings/errors must show every time, above the Add Product form.
const fs = require('fs'); const path = require('path'); const assert = require('assert');
const root = path.join(__dirname, '..');
const src = fs.readFileSync(path.join(root, 'js/utils.js'), 'utf8');
const start = src.indexOf('function showToast(');
let i = src.indexOf('{', start), depth = 0;
for (; i < src.length; i++) { if (src[i] === '{') depth++; else if (src[i] === '}' && --depth === 0) break; }
const fnSrc = src.slice(start, i + 1);
const minis = [], stored = [];
global.window = { app: {
  showMiniNotification: (n, d) => minis.push([n, d]),
  addNotification: (t, ti, m) => stored.push(m)
} };
const showToast = new Function(fnSrc + '; return showToast;')();
let pass = 0, fail = 0; const ok = (c, m) => { if (c) pass++; else { fail++; console.log('FAIL', m); } };
showToast('Add a photo', 'error', 4000);
showToast('Add a photo', 'error', 4000);
ok(minis.length === 2, 'same error shown twice (no duplicate filter)');
ok(stored.length === 0, 'errors not stored in notification list');
showToast('Name required', 'warning');
ok(minis.length === 3 && minis[2][1] >= 3500, 'warning shown with at least 3.5 s');
showToast('Saved', 'success');
ok(stored.length === 1 && minis.length === 3, 'success still goes to notification centre');
const css = fs.readFileSync(path.join(root, 'app-styles.css'), 'utf8');
const z = +(/\.mini-noti-container\s*\{[^}]*z-index:\s*(\d+)/.exec(css)[1]);
const pcss = fs.readFileSync(path.join(root, 'product-styles.css'), 'utf8') + fs.readFileSync(path.join(root, 'styles.css'), 'utf8');
const modalZ = [...pcss.matchAll(/#productModal[^{]*\{[^}]*z-index:\s*(\d+)/g)].map(m => +m[1]);
ok(modalZ.length > 0 && z > Math.max(...modalZ), `mini-noti z ${z} above product modal ${modalZ}`);
const app = fs.readFileSync(path.join(root, 'main-app.js'), 'utf8');
ok(/showMiniNotification\(noti, duration = 3000\)/.test(app) && /text\.textContent/.test(app), 'mini-noti takes duration and uses textContent');
console.log(`toast_route: ${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
