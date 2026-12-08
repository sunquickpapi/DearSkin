// Part 64: ingredients not allowed in cosmetics (ASEAN Cosmetic Directive Annex II / NPRA).
const fs = require('fs'), path = require('path');
const D = require(path.join(__dirname, '..', 'js', 'digital-shelf.js'));
let pass = 0, fail = 0;
const eq = (got, want, msg) => { const g = JSON.stringify(got), w = JSON.stringify(want); if (g === w) pass++; else { fail++; console.log('FAIL', msg, '\n   got: ', g, '\n   want:', w); } };
const ids = (ing, name) => D.checkBanned({ name: name || '', ingredients: ing }).map(h => h.id);

eq(ids('Aqua, Glycerin, Mercury, Parfum'), ['mercury'], 'mercury');
eq(ids('Aqua, Ammoniated Mercury'), ['mercury'], 'ammoniated mercury');
eq(ids('Aqua, Hydroquinone, Glycerin'), ['hydroquinone'], 'hydroquinone');
eq(ids('Aqua, Alpha-Arbutin, Niacinamide'), [], 'alpha-arbutin is allowed');
eq(ids('Aqua, Hydroquinone Beta-D-Glucopyranoside'), [], 'arbutin by its chemical name is allowed');
eq(ids('Aqua, Tretinoin'), ['tretinoin'], 'tretinoin');
eq(ids('Aqua, Retinol, Retinal, Hydroxypinacolone Retinoate, Retinyl Palmitate'), [], 'cosmetic retinoids are allowed');
eq(ids('Aqua, Clobetasol Propionate'), ['steroid'], 'steroid');
eq(ids('Aqua, Glycerin', 'Betamethasone cream'), ['steroid'], 'banned ingredient named in the product name');
eq(ids('Aqua, Lead Acetate, CI 45170:1'), ['lead', 'rhodamine-b'], 'lead and Rhodamine B');
eq(ids('Aqua, Glycerin', 'Lead-free lipstick'), [], '"lead" alone is not flagged');
eq(ids(''), [], 'empty list');
const msg = D.bannedMessage(D.checkBanned({ ingredients: 'Aqua, Hydroquinone, Tretinoin' }));
eq(/Hydroquinone and Tretinoin/.test(msg) && /prescription medicine/.test(msg) && /see a doctor or pharmacist/.test(msg), true, 'message names both, says prescription, says what to do');

// No product already in the app may be flagged.
const L = [];
const js = fs.readFileSync(path.join(__dirname, '..', 'js', 'cloud-cache.js'), 'utf8');
for (const m of js.matchAll(/product_name:\s*"([^"]*)"[\s\S]*?ingredients_text:\s*"((?:[^"\\]|\\.)*)"/g)) L.push({ name: m[1], ingredients: m[2] });
for (const p of JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'products-master.json')))) L.push({ name: p.name, ingredients: p.ingredients });
for (const f of ['shelf_dev', 'shelf_heldout']) for (const p of JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', f + '.json'))).products) L.push(p);
eq(L.filter(p => D.checkBanned(p).length).map(p => p.name), [], `none of the ${L.length} existing products is flagged`);

console.log(`banned: ${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
