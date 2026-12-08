// Part 62: reading an ingredient list from the text Vision returns for a pack photo.
const path = require('path');
const S = require(path.join(__dirname, '..', 'js', 'ingredient-scan.js'));
let pass = 0, fail = 0;
const eq = (got, want, msg) => { if (got === want) pass++; else { fail++; console.log('FAIL', msg, '\n   got: ', JSON.stringify(got), '\n   want:', JSON.stringify(want)); } };

let r = S.extractIngredients('Gentle Cleanser 236 ml\nINGREDIENTS: AQUA/WATER, GLYCERIN, NIACINAMIDE,\nSODIUM HYALURONATE, PHENOXY-\nETHANOL.\nDirections: apply to wet skin.');
eq(r.text, 'AQUA/WATER, GLYCERIN, NIACINAMIDE, SODIUM HYALURONATE, PHENOXYETHANOL', 'basic list, line breaks, hyphen join, stop at Directions');
eq(r.confident, true, 'basic list is confident');

r = S.extractIngredients('Key ingredients: Niacinamide, Zinc PCA.\nIngredients: Aqua, Niacinamide, Pentylene Glycol, Zinc PCA, Dimethyl Isosorbide, Tamarindus Indica Seed Gum.\nMade in Canada');
eq(r.text, 'Aqua, Niacinamide, Pentylene Glycol, Zinc PCA, Dimethyl Isosorbide, Tamarindus Indica Seed Gum', 'marketing "Key ingredients" skipped for the full list');

r = S.extractIngredients('Drug Facts\nActive ingredients\nZinc Oxide 9%\nPurpose\nSunscreen\nInactive ingredients: water, caprylic/capric triglyceride, glycerin, dimethicone\nOther information protect from heat');
eq(r.text, 'Zinc Oxide 9%, water, caprylic/capric triglyceride, glycerin, dimethicone', 'drug facts: active ingredient kept in front of inactive list');

r = S.extractIngredients('Bahan-bahan: Air, Gliserin, Niasinamida, Pantenol\nCara guna: sapu pada muka');
eq(r.text, 'Air, Gliserin, Niasinamida, Pantenol', 'Malay heading and stop word');

r = S.extractIngredients('Ingredients: Aqua • Glycerin • Niacinamide • Panthenol');
eq(r.text, 'Aqua, Glycerin, Niacinamide, Panthenol', 'bullets become commas');

r = S.extractIngredients('Ingredients: Aqua, PEG-\n100 Stearate, Cetearyl Alcohol');
eq(r.text, 'Aqua, PEG-100 Stearate, Cetearyl Alcohol', 'PEG-100 keeps its hyphen across a line break');

r = S.extractIngredients('Aqua, Glycerin, Niacinamide, Panthenol');
eq(r.foundHeader, false, 'no heading reported');
eq(r.confident, false, 'no heading is never confident');
eq(r.text, 'Aqua, Glycerin, Niacinamide, Panthenol', 'no heading: text kept for the user to check');

eq(S.extractIngredients('').text, '', 'empty input');
eq(S.extractIngredients('   \n ').confident, false, 'blank input');

eq(S.lookupUrl('Moisturising Cream', 'CeraVe'), 'https://inkeedecoder.com/search?query=CeraVe%20Moisturising%20Cream', 'lookup URL with brand');
eq(S.lookupUrl('Toleriane', ''), 'https://inkeedecoder.com/search?query=Toleriane', 'lookup URL without brand');
eq(S.available(), false, 'scanner unavailable outside the iPhone app');

// The scanned text feeds straight into the Digital Shelf: actives must still be found.
const DS = require(path.join(__dirname, '..', 'js', 'digital-shelf.js'));
const db = require(path.join(__dirname, '..', 'data', 'ingredient-database.json'));
const scanned = S.extractIngredients('Night Serum\nINGREDIENTS: AQUA, SQUALANE, RETINOL, SALICYLIC\nACID, TOCOPHEROL, PHENOXYETHANOL\nWarnings: use sunscreen').text;
const ids = DS.detect({ ingredients: scanned }, db).map(d => d.id).sort().join(',');
eq(/retinol/.test(ids) && /bha|salicylic/.test(ids), true, 'Digital Shelf finds retinol and BHA in scanned text (' + ids + ')');

// ---------- Part 63: the ingredient-name dictionary ----------
const fs = require('fs');
const root = path.join(__dirname, '..');
const D = S.buildDictionary(fs.readFileSync(path.join(root, 'data', 'inci-names.txt'), 'utf8'));
eq(D.size > 25000, true, 'dictionary loaded (' + D.size + ' names)');

// The user's real scans (10 Oct 2026).
r = S.extractIngredients('INGREDIENTS: WATER, GLYCERIN, CAPRYLIC/CAPRIC GLYCERIDES POLYGLYCERYL-10 ESTERS BETAINE, PRUNUS PERSICA (PEACHI FRUIT EXTRACT SQUALANE MADECASSOSIDE RETINOL, HYDROXTACETOPHENONE 1.2-HEXANEDIOL CETEARYL OLIVATE', D);
eq(r.text, 'WATER, GLYCERIN, CAPRYLIC/CAPRIC GLYCERIDES POLYGLYCERYL-10 ESTERS, BETAINE, PRUNUS PERSICA (PEACH) FRUIT EXTRACT, SQUALANE, MADECASSOSIDE, RETINOL, HYDROXYACETOPHENONE, 1,2-HEXANEDIOL, CETEARYL OLIVATE', 'real scan: missing commas restored, PEACHI/HYDROXTACETOPHENONE/1.2- fixed');
eq(r.accepted && r.unknown.length === 0, true, 'real scan accepted with nothing to check');
r = S.extractIngredients('azarınp® MOISTURE RICH HYDRATING\nTONER AGLAXYL™H, HYALI HRSTHENOL,\nSY Moistunsing pro Socthing Radiant\nHealthy Dewy Skin', D);
eq(r.accepted, false, 'front of the bottle is rejected');
r = S.extractIngredients('Ingredients: Aqua, Glycerin, Niacinamide, Zorbleflex Complex', D);
eq(r.accepted && r.unknown.join() === 'Zorbleflex Complex', true, 'unknown word kept and flagged for checking');
r = S.extractIngredients('Ingredients: White Petrolatum USP (100%)', D);
eq(r.accepted, true, 'single-ingredient product accepted');

// Every product already in the app, with every comma removed (worst case), and again with
// a one-letter misread in every fifth long word.
const key = (x) => String(x).toUpperCase().replace(/[^A-Z0-9]/g, '');
const split = (t) => String(t).replace(/(\d),(\d)/g, '$1§$2').split(/\s*[,;]\s*/).map(x => x.replace(/§/g, ',').trim().replace(/\.$/, '')).filter(Boolean);
const lists = [];
const cache = fs.readFileSync(path.join(root, 'js', 'cloud-cache.js'), 'utf8');
for (const m of cache.matchAll(/ingredients_text:\s*"((?:[^"\\]|\\.)*)"/g)) lists.push(m[1]);
for (const p of JSON.parse(fs.readFileSync(path.join(root, 'data', 'products-master.json')))) lists.push(p.ingredients);
for (const f of ['shelf_dev', 'shelf_heldout']) for (const p of JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', f + '.json'))).products) lists.push(p.ingredients);
let seed = 7; const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
let tot = 0, hitA = 0, hitB = 0, rejected = 0;
for (const ing of lists.filter(Boolean)) {
  const truth = split(ing).map(key);
  const noCommas = ing.replace(/(\d),(\d)/g, '$1§$2').replace(/,/g, ' ').replace(/§/g, ',');
  let wi = 0;
  const noisy = noCommas.replace(/[A-Za-z]{6,}/g, w => { if ((wi++) % 5) return w; const i = 1 + Math.floor(rnd() * (w.length - 2)); const c = String.fromCharCode(65 + Math.floor(rnd() * 26)); return w.slice(0, i) + (w[i] === w[i].toLowerCase() ? c.toLowerCase() : c) + w.slice(i + 1); });
  if (!S.extractIngredients('Ingredients: ' + noCommas, D).accepted) rejected++;
  const a = new Set(S.segment(noCommas, D).items.map(i => key(i.text)));
  const b = new Set(S.segment(noisy, D).items.map(i => key(i.text)));
  for (const t of truth) { tot++; if (a.has(t)) hitA++; if (b.has(t)) hitB++; }
}
console.log(`   existing products: ${lists.filter(Boolean).length} lists, ${tot} ingredients; no commas ${(100 * hitA / tot).toFixed(1)}%; no commas + misreads ${(100 * hitB / tot).toFixed(1)}%; rejected ${rejected}`);
eq(hitA / tot >= 0.98, true, 'existing products, commas removed: at least 98% of ingredients recovered');
eq(hitB / tot >= 0.97, true, 'existing products, commas removed and misreads: at least 97% recovered');
eq(rejected, 0, 'no existing product is rejected');

console.log(`ingredient_scan: ${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
