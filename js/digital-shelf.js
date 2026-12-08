/*
 * DigitalShelf — active-ingredient detection, layering-conflict checks, PAO expiry
 * (Part 58, 10 Oct 2026) and ingredients not allowed in cosmetics (Part 64, 11 Oct 2026). Pure functions, shared by RoutineManager and ProductManager and
 * tested against a labelled set of real products (test/fixtures/shelf_*.json).
 *
 * What changed from the first version, each found by the evaluation:
 *  - Keywords match whole words only (the old check matched ids like "aha" inside any word).
 *  - Citric acid is no longer an AHA keyword: it is nearly always a pH adjuster. Other AHA
 *    keywords count only when the acid is in the product name or in the first third of the
 *    ingredient list (ingredients above 1% are listed in descending order), so an acid used
 *    as a pH adjuster near the end no longer reads as an exfoliating treatment.
 *  - Retinoid keywords now include adapalene, tretinoin and retinal; AHA includes ammonium lactate.
 *  - A conflict needs two DIFFERENT products in the same routine. Two actives formulated
 *    together in one product are not "layering".
 *  - Expiry adds months without overflowing (31 Aug + 6 months = 28/29 Feb, not 3 Mar) and
 *    reads dates as local calendar dates.
 */
(function (root) {
    'use strict';

    const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const wordRe = (kw) => new RegExp('(^|[^a-z0-9])' + esc(kw.toLowerCase()) + '([^a-z0-9]|$)');

    /** Split an INCI list into ingredient names, in order. */
    function splitInci(text) {
        return String(text || '').split(/[,\n;]+/).map(s => s.trim()).filter(Boolean);
    }

    /**
     * Which database actives does this product contain?
     * product: { name, ingredients }, db: { ingredients: [...] }
     * Returns [{ id, where }] — where = 'name' or 'ingredient k of n'.
     */
    function detect(product, db) {
        const name = String((product && product.name) || '').toLowerCase();
        const list = splitInci(product && product.ingredients).map(s => s.toLowerCase());
        const n = list.length;
        const out = [];
        ((db && db.ingredients) || []).forEach(active => {
            const kws = (active.keywords || []).filter(Boolean);
            const limit = typeof active.positionLimit === 'number' ? active.positionLimit : 1;
            let where = null;
            if (kws.some(k => wordRe(k).test(name))) where = 'name';
            else {
                for (let i = 0; i < n && !where; i++) {
                    if (kws.some(k => wordRe(k).test(list[i]))) {
                        if ((i + 1) / n <= limit + 1e-9) where = `ingredient ${i + 1} of ${n}`;
                    }
                }
            }
            if (where) out.push({ id: active.id, where });
        });
        return out;
    }

    /**
     * Conflicts in one routine. products: [{ id, name, ingredients }].
     * A rule fires only when its two actives come from two different products.
     * Returns [{ rule, a: {product, active}, b: {product, active} }], one per rule.
     */
    function findConflicts(products, db) {
        const found = (products || []).map(p => ({ p, ids: detect(p, db).map(d => d.id) }));
        const out = [];
        ((db && db.conflictRules) || []).forEach(rule => {
            let hit = null;
            for (let i = 0; i < found.length && !hit; i++) {
                for (let j = 0; j < found.length && !hit; j++) {
                    if (i === j) continue;
                    if (found[i].ids.includes(rule.ingredient1) && found[j].ids.includes(rule.ingredient2))
                        hit = { rule, a: { product: found[i].p, active: rule.ingredient1 },
                                      b: { product: found[j].p, active: rule.ingredient2 } };
                }
            }
            if (hit) out.push(hit);
        });
        return out;
    }

    /** Conflicts that ADDING `candidate` to a routine of `existing` products would create. */
    function conflictsOnAdd(candidate, existing, db) {
        const before = new Set(findConflicts(existing, db).map(c => ruleKey(c.rule)));
        return findConflicts((existing || []).concat([candidate]), db)
            .filter(c => !before.has(ruleKey(c.rule)) && (c.a.product === candidate || c.b.product === candidate));
    }
    const ruleKey = (r) => [r.ingredient1, r.ingredient2].sort().join('+');

    // ---------- PAO (period after opening) ----------

    /** 'YYYY-MM-DD' (or Date) -> local calendar Date at midnight. */
    function toLocalDate(v) {
        if (v instanceof Date) return new Date(v.getFullYear(), v.getMonth(), v.getDate());
        const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(v || ''));
        if (!m) return null;
        return new Date(+m[1], +m[2] - 1, +m[3]);
    }

    /** Add whole months without overflow: 31 Aug + 6 -> 28/29 Feb. */
    function addMonths(date, months) {
        const d = toLocalDate(date);
        if (!d || !isFinite(months)) return null;
        const y = d.getFullYear(), m = d.getMonth() + months;
        const target = new Date(y, m, 1);
        const last = new Date(target.getFullYear(), target.getMonth() + 1, 0).getDate();
        return new Date(target.getFullYear(), target.getMonth(), Math.min(d.getDate(), last));
    }

    const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

    /**
     * PAO status. Same thresholds as before: expired on or after the expiry date,
     * 'expiring_soon' within 30 days, otherwise 'safe'.
     */
    function paoStatus(dateOpened, months, today) {
        const expiry = addMonths(dateOpened, months);
        const t = toLocalDate(today || new Date());
        if (!expiry || !t) return null;
        const days = Math.round((expiry - t) / 86400000);   // calendar days (DST-safe via round)
        return { expiry: ymd(expiry), daysRemaining: days,
                 status: days <= 0 ? 'expired' : days <= 30 ? 'expiring_soon' : 'safe' };
    }

    // ---------- Not allowed in cosmetics (Part 64) ----------
    // ASEAN Cosmetic Directive Annex II (substances that must not be in cosmetics), which
    // Malaysia's NPRA applies, and the Ministry of Health's notices cancelling products
    // found with them. Sources are kept in REFERENCES_BANNED_INGREDIENTS.md, not in the app.
    //   kind 'banned'       : not allowed in any cosmetic
    //   kind 'prescription' : a medicine; only legal when prescribed, never in a cosmetic
    const BANNED = [
        { id: 'mercury', name: 'Mercury', kind: 'banned',
          keywords: ['mercury', 'mercuric', 'mercurous', 'ammoniated mercury', 'calomel', 'hydrargyrum', 'hydrargyri'],
          risk: 'It can damage the kidneys and nervous system, harm an unborn baby, and cause rashes.' },
        { id: 'hydroquinone', name: 'Hydroquinone', kind: 'prescription',
          keywords: ['hydroquinone', 'hydroquinon', 'hidrokuinon'],
          exclude: ['glucoside', 'glucopyranoside', 'arbutin'],          // arbutin is a different, allowed ingredient
          risk: 'It can cause redness, uneven skin colour and sensitive skin, and lowers the skin\u2019s protection from UV.' },
        { id: 'tretinoin', name: 'Tretinoin (retinoic acid)', kind: 'prescription',
          keywords: ['tretinoin', 'retinoic acid', 'all-trans retinoic acid', 'vitamin a acid'],
          risk: 'Used without a doctor it can cause redness, soreness, peeling and sensitive skin.' },
        { id: 'steroid', name: 'Steroid (corticosteroid)', kind: 'prescription',
          keywords: ['clobetasol', 'betamethasone', 'dexamethasone', 'hydrocortisone', 'mometasone', 'fluocinolone',
                     'fluocinonide', 'triamcinolone', 'prednisolone', 'beclomethasone', 'halobetasol', 'desonide', 'corticosteroid'],
          risk: 'Steroids are medicines and are not allowed in cosmetics.' },
        { id: 'lead', name: 'Lead compound', kind: 'banned',
          keywords: ['lead acetate', 'lead oxide', 'lead carbonate', 'plumbum'],
          risk: 'Lead and its compounds are not allowed in cosmetics.' },
        { id: 'rhodamine-b', name: 'Rhodamine B (CI 45170)', kind: 'banned',
          keywords: ['rhodamine b', 'rhodamine', 'ci 45170'],
          risk: 'This dye is not allowed in cosmetics.' }
    ];

    /**
     * Ingredients in a product that are not allowed in cosmetics.
     * product: { name, ingredients } -> [{ id, name, kind, risk, found }]
     */
    function checkBanned(product, list) {
        const items = splitInci(product && product.ingredients).map(s => s.toLowerCase());
        const name = String((product && product.name) || '').toLowerCase();
        const out = [];
        (list || BANNED).forEach(b => {
            const hit = (text) => b.keywords.some(k => wordRe(k).test(text))
                && !(b.exclude || []).some(x => text.includes(x));
            const found = items.find(hit) || (hit(name) ? name : null);
            if (found) out.push({ id: b.id, name: b.name, kind: b.kind, risk: b.risk, found });
        });
        return out;
    }

    /** One plain sentence for the user, or '' if nothing was found. */
    function bannedMessage(hits) {
        if (!hits || !hits.length) return '';
        const names = hits.map(h => h.name);
        const list = names.length === 1 ? names[0] : names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1];
        const rx = hits.some(h => h.kind === 'prescription');
        return `This product lists ${list}, which is not allowed in cosmetics in Malaysia`
            + (rx ? ' (it is a prescription medicine)' : '') + '. ' + hits[0].risk
            + ' If your skin reacts, stop using it and see a doctor or pharmacist.';
    }

    const DigitalShelf = { splitInci, detect, findConflicts, conflictsOnAdd, toLocalDate, addMonths, paoStatus, ymd,
                           checkBanned, bannedMessage, BANNED };
    if (typeof module !== 'undefined' && module.exports) module.exports = DigitalShelf;
    else root.DigitalShelf = DigitalShelf;
})(typeof window !== 'undefined' ? window : globalThis);
