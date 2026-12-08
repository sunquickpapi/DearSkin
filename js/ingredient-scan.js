/**
 * IngredientScan v1.1 (Part 62; dictionary check Part 63)
 *
 * Two ways to get a product's ingredient list without typing it:
 *  1. scanFile(file): read the list off a photo of the pack, on the phone, with Apple's
 *     Vision text recognition (native plugin IngredientScanPlugin.swift). No network.
 *  2. lookupUrl(name, brand): open INKEEDecoder (formerly INCIDecoder) search in the
 *     browser so the user can copy the list. INKEEDecoder has no public API or data
 *     licence, so the app links to it rather than copying its database.
 *
 * extractIngredients(text) is pure and tested in test/ingredient_scan.test.js.
 */
(function (global) {
    'use strict';

    const LOOKUP_BASE = 'https://inkeedecoder.com/search?query=';

    // Words that start the ingredient list on packs (English, French/EU, Malay, Indonesian).
    const HEADER = /\b(?:ingredients?|ingr[eé]dients?|inci|composition|bahan(?:-bahan)?|ramuan|komposisi)\b\s*(?:\([^)]{0,30}\))?\s*[:：.\-–—]?\s*/i;

    // Text that follows the list on packs. The list is cut at the first of these.
    const STOP = new RegExp('\\b(?:' + [
        'directions?', 'how to use', 'cara (?:guna|penggunaan|pakai)', 'usage', 'apply',
        'cautions?', 'warnings?', 'precautions?', 'amaran', 'for external use',
        'keep out of', 'avoid contact', 'store (?:in|at|below)', 'storage',
        'made in', 'manufactured', 'distributed', 'imported', 'marketed by',
        'net (?:wt|weight|vol|content)', 'nett?\\b', 'exp(?:iry)?\\b', 'best before', 'batch', 'lot no',
        'purpose', 'other information', 'questions\\?', 'www\\.', 'https?:'
    ].join('|') + ')', 'i');

    const SUBHEADER = /\b(?:in)?active ingredients?\s*[:：]?/gi;

    function tidy(list) {
        return list
            .replace(/(\d),\s?(\d)/g, '$1\u00a7$2')          // keep "1,2-Hexanediol" whole
            .replace(SUBHEADER, ', ')
            .replace(/\s*[•·●▪|]\s*/g, ', ')          // bullets read as separators
            .replace(/\s*[;]\s*/g, ', ')
            .replace(/\s+,/g, ',')
            .replace(/,(?=\S)/g, ', ')
            .replace(/(,\s*){2,}/g, ', ')
            .replace(/^[\s,:.\-–—]+|[\s,]+$/g, '')
            .replace(/\.$/, '')
            .replace(/\s{2,}/g, ' ')
            .replace(/\u00a7/g, ',')
            .trim();
    }

    // ---------- Ingredient-name dictionary (Part 63) ----------
    // data/inci-names.txt: the EU CosIng inventory plus every ingredient of every product
    // already in the app (tools/build_inci_names.py). Used to split lists whose commas the
    // camera missed, to fix one- or two-letter misreads, and to reject text that is not
    // an ingredient list (the front of a pack).

    const nameKey = (s) => String(s).toUpperCase().replace(/[^A-Z0-9]/g, '');
    const stripParens = (s) => String(s).replace(/\([^)]*\)/g, ' ').replace(/\(\s*[^\s)]*/g, ' ');

    function buildDictionary(text) {
        const keys = new Set(), vocab = new Map();
        for (const line of String(text).split('\n')) {
            const n = line.trim();
            if (!n) continue;
            keys.add(nameKey(n));
            keys.add(nameKey(stripParens(n)));
            for (const w of n.toUpperCase().match(/[A-Z]{3,}/g) || []) vocab.set(w, (vocab.get(w) || 0) + 1);
        }
        keys.delete('');
        const byLen = new Map();
        for (const w of vocab.keys()) {
            if (!byLen.has(w.length)) byLen.set(w.length, []);
            byLen.get(w.length).push(w);
        }
        return { keys, vocab, byLen, size: keys.size, fixes: new Map() };
    }

    let dictPromise = null;
    function loadDictionary() {
        if (!dictPromise) {
            dictPromise = fetch('data/inci-names.txt?v=1')
                .then(r => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.text(); })
                .then(buildDictionary)
                .catch(e => { dictPromise = null; throw e; });
        }
        return dictPromise;
    }

    // Edit distance with an early exit once every cell in a row exceeds max.
    function editDistance(a, b, max) {
        if (Math.abs(a.length - b.length) > max) return max + 1;
        let prev = new Array(b.length + 1);
        for (let j = 0; j <= b.length; j++) prev[j] = j;
        for (let i = 1; i <= a.length; i++) {
            const cur = [i];
            let rowMin = i;
            for (let j = 1; j <= b.length; j++) {
                const v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
                cur.push(v);
                if (v < rowMin) rowMin = v;
            }
            if (rowMin > max) return max + 1;
            prev = cur;
        }
        return prev[b.length];
    }

    /** The dictionary word nearest a misread word, or null if it is fine or too far off. */
    function correctWord(word, dict) {
        const W = word.toUpperCase();
        if (W.length < 4 || dict.vocab.has(W)) return null;
        if (dict.fixes.has(W)) return dict.fixes.get(W);
        const max = W.length >= 9 ? 2 : 1;
        let best = null, bestD = max + 1, bestN = 0;
        for (let L = W.length - max; L <= W.length + max; L++) {
            for (const c of dict.byLen.get(L) || []) {
                const d = editDistance(W, c, max);
                const n = dict.vocab.get(c);
                if (d < bestD || (d === bestD && d <= max && n > bestN)) { best = c; bestD = d; bestN = n; }
            }
        }
        const out = bestD <= max ? best : null;
        dict.fixes.set(W, out);
        return out;
    }

    function matchCase(fixed, like) {
        if (like === like.toLowerCase()) return fixed.toLowerCase();
        if (like === like.toUpperCase()) return fixed;
        return fixed.charAt(0) + fixed.slice(1).toLowerCase();
    }

    /**
     * How well a run of words matches a known name: 2 exact, 1 after dropping a common
     * name in brackets ("Prunus Persica (Peach) Fruit Extract"), 0 not a name. A run may
     * not start with a bracket, or "Aqua (Water) Niacinamide" could split after "Aqua".
     */
    function nameMatch(seg, dict) {
        if (/^[()]/.test(seg)) return 0;
        if (dict.keys.has(nameKey(seg))) return 2;
        if (/\(/.test(seg) && dict.keys.has(nameKey(stripParens(seg)))) return 1;
        if (seg.includes('/')) {                                    // "Zea Mays Oil / Corn Oil"
            const parts = seg.split('/').map(p => p.trim()).filter(Boolean);
            if (parts.length > 1 && parts.every(p => dict.keys.has(nameKey(p)) || dict.keys.has(nameKey(stripParens(p))))) return 1;
        }
        return 0;
    }
    const isName = (seg, dict) => nameMatch(seg, dict) > 0;

    // "(PEACH FRUIT EXTRACT" -> "(PEACH) FRUIT EXTRACT"; "1.2-Hexanediol" -> "1,2-Hexanediol"
    function fixText(seg) {
        let t = seg.replace(/(\d)\.(\d)-(?=[A-Za-z])/g, '$1,$2-');
        const open = (t.match(/\(/g) || []).length, close = (t.match(/\)/g) || []).length;
        if (open > close) t = t.replace(/\(([^\s()]+)(?![^(]*\))/, '($1)');
        return t;
    }

    const isQty = (t) => /^\(?[<≤]?\d+(?:[.,]\d+)?\s*%\)?\.?$/.test(t) || /^\(?\d+(?:[.,]\d+)?\)?$/.test(t);

    /**
     * Split an ingredient list into ingredients using the dictionary, whether or not the
     * commas were read. Within each comma-separated chunk, the words are divided so that
     * as many as possible form known ingredient names, longest names first.
     * @returns {{items: Array<{text: string, known: boolean}>, text: string, known: number, unknown: string[], corrected: number}}
     */
    function segment(list, dict) {
        const items = [];
        let corrected = 0;
        const guarded = String(list).replace(/(\d),\s?(\d)/g, '$1\u00a7$2');
        const chunks = guarded.split(/\s*[,;•·●▪|]\s*|\.\s+/).map(c => c.replace(/\u00a7/g, ',').trim().replace(/\.$/, '')).filter(Boolean);
        for (const chunk of chunks) {
            const toks = chunk.split(/\s+/).filter(Boolean).map(t => t.replace(/[A-Za-z]{4,}/g, (w) => {
                const c = correctWord(w, dict);
                if (c && c !== w.toUpperCase()) { corrected++; return matchCase(c, w); }
                return w;
            }));
            const n = toks.length;
            const best = new Array(n + 1).fill(-Infinity), back = new Array(n + 1);
            best[0] = 0;
            for (let i = 0; i < n; i++) {
                if (best[i] === -Infinity) continue;
                const relax = (j, score, kind) => { if (score > best[j]) { best[j] = score; back[j] = { i, kind }; } };
                if (isQty(toks[i])) relax(i + 1, best[i], 'qty');
                for (let j = i + 1; j <= Math.min(n, i + 10); j++) {
                    const q = nameMatch(toks.slice(i, j).join(' '), dict);
                    if (q) relax(j, best[i] + (j - i) * (j - i) + (q === 2 ? 1 : 0.5), 'name');
                }
                relax(i + 1, best[i] - 2, 'unknown');
            }
            const segs = [];
            for (let j = n; j > 0; j = back[j].i) segs.unshift({ text: toks.slice(back[j].i, j).join(' '), kind: back[j].kind });
            for (const sg of segs) {
                const last = items[items.length - 1];
                if (sg.kind === 'qty' && last && last.chunk === chunk) { last.text += ' ' + sg.text; continue; }
                if (sg.kind !== 'name' && last && !last.known && last.chunk === chunk) { last.text += ' ' + sg.text; continue; }
                items.push({ text: sg.text, known: sg.kind === 'name', chunk });
            }
        }
        const out = items.map(it => ({ text: fixText(it.text), known: it.known }));
        return {
            items: out,
            text: out.map(i => i.text).join(', '),
            known: out.filter(i => i.known).length,
            unknown: out.filter(i => !i.known).map(i => i.text),
            corrected
        };
    }

    /**
     * Pull the ingredient list out of the raw text read from a photo.
     *
     * A pack can carry more than one "ingredients" heading ("Key ingredients: ..." in the
     * marketing text, then the full list). Every heading is tried; each candidate runs to
     * the next heading or to the first stop word, and the one with the most commas wins.
     * US drug-facts labels list "Active ingredients" (e.g. zinc oxide) separately from
     * "Inactive ingredients"; when the inactive list wins, the active one is put in front.
     *
     * @returns {{text: string, foundHeader: boolean, confident: boolean}}
     */
    function extractIngredients(raw, dict) {
        if (!raw || !String(raw).trim()) return { text: '', foundHeader: false, confident: false, accepted: false, unknown: [] };
        let t = String(raw).replace(/\r/g, '');
        // Words split across lines: "PEG-\n100" keeps its hyphen, "PHENOXY-\nETHANOL" joins.
        t = t.replace(/-\n(?=\d)/g, '-').replace(/([A-Za-z])-\n([A-Za-z])/g, '$1$2');
        const flat = t.replace(/\s*\n\s*/g, ' ').replace(/\s+/g, ' ').trim();

        const heads = [];
        const re = new RegExp(HEADER.source, 'gi');
        let m;
        while ((m = re.exec(flat)) !== null) {
            const before = flat.slice(Math.max(0, m.index - 9), m.index).toLowerCase();
            heads.push({ start: m.index, end: m.index + m[0].length,
                         inactive: /inactive\s*$/.test(before),
                         active: /(^|[^n])active\s*$/.test(before) });
            if (m[0].length === 0) re.lastIndex++;
        }

        const segmentAt = (from, to) => {
            let body = flat.slice(from, to);
            const stop = STOP.exec(body);
            if (stop && stop.index > 10) body = body.slice(0, stop.index);
            return tidy(body);
        };
        const commas = (s) => (s.match(/,/g) || []).length;

        // With the dictionary, a candidate is scored by how many known ingredients it holds;
        // without it (tests, or the list failed to load), by its commas.
        const worth = (t) => dict ? segment(t, dict).known : commas(t);
        const finish = (text, foundHeader) => {
            if (!dict) return { text, foundHeader, confident: foundHeader && commas(text) >= 2, accepted: foundHeader && commas(text) >= 2, unknown: [] };
            const sg = segment(text, dict);
            const total = sg.items.length || 1, ratio = sg.known / total;
            // Without an "Ingredients" heading the text must look strongly like a list,
            // so the front of a pack ("Moisture Rich Hydrating Toner") is turned away.
            const accepted = foundHeader ? (sg.known >= 1 && ratio >= 0.5) : (sg.known >= 4 && ratio >= 0.7);
            return { text: sg.text, foundHeader, confident: accepted && sg.unknown.length === 0, accepted,
                     unknown: sg.unknown, known: sg.known, corrected: sg.corrected };
        };

        if (!heads.length) return finish(segmentAt(0, flat.length), false);
        const cands = heads.map((h, i) => Object.assign({ text: segmentAt(h.end, i + 1 < heads.length ? heads[i + 1].start : flat.length) }, h));
        let best = cands[0];
        for (const c of cands) if (worth(c.text) > worth(best.text)) best = c;
        let text = best.text;
        if (best.inactive) {
            const act = cands.find(c => c.active && c.text);
            if (act) text = tidy(act.text + ', ' + text);
        }
        return finish(text, true);
    }

    function lookupUrl(name, brand) {
        const q = [brand, name].map(s => String(s || '').trim()).filter(Boolean).join(' ');
        return LOOKUP_BASE + encodeURIComponent(q);
    }

    function openLookup(name, brand) {
        // In the iOS app a _blank link opens in Safari, outside the app.
        global.open(lookupUrl(name, brand), '_blank', 'noopener');
    }

    function plugin() {
        const cap = global.Capacitor;
        if (!cap || !cap.isNativePlatform || !cap.isNativePlatform()) return null;
        if (cap.isPluginAvailable && !cap.isPluginAvailable('IngredientScan')) return null;
        if (!plugin._p) plugin._p = cap.registerPlugin ? cap.registerPlugin('IngredientScan') : (cap.Plugins || {}).IngredientScan;
        return plugin._p || null;
    }

    function available() { return !!plugin(); }

    /** Load an image file and return a JPEG data URL no larger than maxEdge pixels. */
    function fileToJpeg(file, maxEdge) {
        return new Promise((resolve, reject) => {
            const url = URL.createObjectURL(file);
            const img = new Image();
            const done = () => URL.revokeObjectURL(url);
            img.onload = () => {
                try {
                    const scale = Math.min(1, maxEdge / Math.max(img.naturalWidth, img.naturalHeight));
                    const c = document.createElement('canvas');
                    c.width = Math.round(img.naturalWidth * scale);
                    c.height = Math.round(img.naturalHeight * scale);
                    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
                    done();
                    resolve(c.toDataURL('image/jpeg', 0.9));
                } catch (e) { done(); reject(e); }
            };
            img.onerror = () => { done(); reject(new Error('The photo could not be opened.')); };
            img.src = url;
        });
    }

    function withTimeout(p, ms, msg) {
        return Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(msg)), ms))]);
    }

    /**
     * Read the ingredient list from a photo file.
     * @returns {Promise<{raw: string, text: string, foundHeader: boolean, confident: boolean}>}
     */
    async function scanFile(file) {
        const p = plugin();
        if (!p) throw new Error('Scanning works in the DearSkin iPhone app.');
        const image = await withTimeout(fileToJpeg(file, 2400), 15000, 'The photo took too long to open.');
        const res = await withTimeout(p.recognizeText({ image }), 30000, 'Reading the photo took too long. Please try again.');
        const raw = (res && res.text) || '';
        let dict = null;
        try { dict = await withTimeout(loadDictionary(), 10000, 'dictionary'); } catch (e) { console.warn('Ingredient names not loaded:', e); }
        return Object.assign({ raw, checked: !!dict }, extractIngredients(raw, dict));
    }

    const api = { extractIngredients, segment, buildDictionary, loadDictionary, correctWord, lookupUrl, openLookup, available, scanFile, LOOKUP_BASE };
    global.IngredientScan = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
