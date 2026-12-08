/*
 * EnvAdvice — weather-aware skincare advice with a published source for every rule
 * (Part 56, 10 Oct 2026). One place for the rules, used by the dashboard card, the
 * morning/evening routine banners and Daily Insights, so they can never disagree.
 *
 * Inputs (Open-Meteo, already fetched by main-app.js): uv = daily max UV index,
 * humidity = relative humidity %, temp = air temperature °C, aqi = European AQI.
 *
 * Each rule says WHEN it applies (morning / evening routine), WHAT to do, and WHY
 * (sources). Where a cut-off is the app's own choice rather than a published value, the
 * rule's `basis` says so.
 */
(function (root) {
    'use strict';

    const SOURCES = {
        WHO_UV: {
            short: 'WHO UV Index guide',
            full: 'World Health Organization (2002). Global Solar UV Index: A Practical Guide. '
                + 'Geneva: WHO. Categories 3–5 moderate, 6–7 high, 8–10 very high, 11+ extreme; '
                + 'UV 3–7: seek shade at midday, shirt, sunscreen, hat; UV 8+: avoid being outside '
                + 'during midday hours.',
            url: 'https://www.who.int/news-room/q-a-detail/radiation-the-ultraviolet-(uv)-index'
        },
        AAD_SUN: {
            short: 'American Academy of Dermatology',
            full: 'American Academy of Dermatology. How to apply sunscreen: SPF 30 or higher, '
                + 'broad-spectrum; reapply every two hours and immediately after swimming or sweating.',
            url: 'https://www.aad.org/public/everyday-care/sun-protection/shade-clothing-sunscreen/how-to-apply-sunscreen'
        },
        AAD_ACNE: {
            short: 'American Academy of Dermatology',
            full: 'American Academy of Dermatology. Acne: tips for managing — gently wash the face '
                + 'up to twice daily and after sweating; use non-comedogenic ("won\'t clog pores") sunscreen.',
            url: 'https://www.aad.org/public/diseases/acne/skin-care/tips'
        },
        YANG2020: {
            short: 'Yang et al., 2020',
            full: 'Yang J, Yang H, Xu A, He L (2020). A review of advancement on influencing factors '
                + 'of acne: an emphasis on environment characteristics. Frontiers in Public Health, 8, 450. '
                + 'Acne more frequent in hot or humid regions; worse in summer (~32 °C); sebum excretion '
                + 'rises about 10% per 1 °C.',
            url: 'https://doi.org/10.3389/fpubh.2020.00450'
        },
        RUBENSTEIN2014: {
            short: 'Rubenstein & Malerich, 2014',
            full: 'Rubenstein RM, Malerich SA (2014). Malassezia (Pityrosporum) folliculitis. '
                + 'Journal of Clinical and Aesthetic Dermatology, 7(3), 37–41. More common in hot, '
                + 'humid climates with sweating; occlusive products may promote flares.',
            url: 'https://jcadonline.com/malassezia-pityrosporum-folliculitis/'
        },
        ENGEBRETSEN2016: {
            short: 'Engebretsen et al., 2016',
            full: 'Engebretsen KA, Johansen JD, Kezic S, Linneberg A, Thyssen JP (2016). The effect '
                + 'of environmental humidity and temperature on skin barrier function and dermatitis. '
                + 'JEADV, 30(2), 223–249. Low humidity decreases skin barrier function.',
            url: 'https://pubmed.ncbi.nlm.nih.gov/26449379/'
        },
        EEA_AQI: {
            short: 'European Environment Agency AQI',
            full: 'European Environment Agency. European Air Quality Index — bands 0–20 good, '
                + '20–40 fair, 40–60 moderate, 60–80 poor, 80–100 very poor, >100 extremely poor '
                + '(as served by Open-Meteo, european_aqi).',
            url: 'https://airindex.eea.europa.eu/'
        },
        KRUTMANN2017: {
            short: 'Krutmann et al., 2017',
            full: 'Krutmann J, Moyal D, Liu W, et al. (2017). Pollution and acne: is there a link? '
                + 'Clinical, Cosmetic and Investigational Dermatology, 10, 199–204. Gentle cleansers to '
                + 'remove pollutants from the skin surface, no scrubs; non-comedogenic sun protection.',
            url: 'https://doi.org/10.2147/CCID.S131323'
        },
        PURI2017: {
            short: 'Puri et al., 2017',
            full: 'Puri P, Nandar SK, Kathuria S, Ramesh V (2017). Effects of air pollution on the '
                + 'skin: a review. Indian J Dermatol Venereol Leprol, 83(4), 415–423. Sunscreen and '
                + 'photoprotection; limit time near pollution sources.',
            url: 'https://ijdvl.com/effects-of-air-pollution-on-the-skin-a-review/'
        }
    };

    const has = (v) => v !== null && v !== undefined && isFinite(v);

    /** WHO / ICNIRP UV index category. */
    function uvCategory(uv) {
        if (!has(uv)) return null;
        if (uv >= 11) return { label: 'Extreme UV', level: 'extreme' };
        if (uv >= 8) return { label: 'Very High UV', level: 'very-high' };
        if (uv >= 6) return { label: 'High UV', level: 'high' };
        if (uv >= 3) return { label: 'Moderate UV', level: 'moderate' };
        return { label: 'Low UV', level: 'low' };
    }

    /** European AQI band (EEA). */
    function aqiBand(aqi) {
        if (!has(aqi)) return null;
        if (aqi > 100) return 'extremely poor';
        if (aqi >= 80) return 'very poor';
        if (aqi >= 60) return 'poor';
        if (aqi >= 40) return 'moderate';
        if (aqi >= 20) return 'fair';
        return 'good';
    }

    const T = {
        HUMID: 80,      // % RH. Not a clinical cut-off: the level Malaysia often exceeds (thesis §1.2)
        HOT: 32,        // °C. Summer temperature at which acne worsened in the study Yang et al. 2020 cite
        DRY: 40,        // % RH. App's choice; the direction (low humidity weakens the barrier) is Engebretsen 2016
        AQI_POOR: 60    // EEA 'poor' band starts here
    };

    const RULES = [
        {
            id: 'uv-very-high', priority: 1, slots: ['morning'], tone: 'warning', icon: '☀️',
            when: (d) => has(d.uv) && d.uv >= 8,
            title: (d) => uvCategory(d.uv).label,
            text: (d) => `${uvCategory(d.uv).label} (${d.uv}). Avoid the midday sun and seek shade. `
                       + 'Use sunscreen SPF 30+ and reapply every 2 hours and after sweating.',
            sources: ['WHO_UV', 'AAD_SUN'],
            basis: 'UV ≥ 8 is WHO "very high"; WHO advises avoiding midday sun. SPF 30+ and 2-hour reapplication: AAD.'
        },
        {
            id: 'uv-moderate-high', priority: 2, slots: ['morning'], tone: 'neutral', icon: '🧴',
            when: (d) => has(d.uv) && d.uv >= 3 && d.uv < 8,
            title: (d) => uvCategory(d.uv).label,
            text: (d) => `${uvCategory(d.uv).label} (${d.uv}). Seek shade at midday and use sunscreen `
                       + 'SPF 30+, reapplying every 2 hours.',
            sources: ['WHO_UV', 'AAD_SUN'],
            basis: 'UV 3–7 is WHO moderate/high with the same protection advice. Replaces the old '
                 + '"SPF 50+" message, for which no source was found; AAD recommends SPF 30 or higher.'
        },
        {
            id: 'hot-humid', priority: 3, slots: ['morning', 'evening'], tone: 'warning', icon: '💦',
            when: (d) => has(d.humidity) && has(d.temp) && d.humidity >= T.HUMID && d.temp >= T.HOT,
            title: () => 'Hot and humid',
            text: (d) => `Hot and humid (${d.temp}°C, ${d.humidity}%). Wash your face gently after `
                       + 'sweating, and use light, non-comedogenic products instead of heavy creams.',
            sources: ['YANG2020', 'RUBENSTEIN2014', 'AAD_ACNE'],
            basis: 'Heat raises sebum and acne is more frequent in hot or humid regions (Yang 2020); '
                 + 'hot humid sweating and occlusive products promote Malassezia folliculitis '
                 + '(Rubenstein 2014); wash after sweating, non-comedogenic (AAD). Cut-offs 80% and 32 °C: see T.'
        },
        {
            id: 'humid', priority: 4, slots: ['morning', 'evening'], tone: 'neutral', icon: '💧',
            when: (d) => has(d.humidity) && d.humidity >= T.HUMID && !(has(d.temp) && d.temp >= T.HOT),
            title: () => 'Very humid',
            text: (d) => `Very humid (${d.humidity}%). Sweat and oil build up more easily: wash gently `
                       + 'after sweating and keep products light and non-comedogenic.',
            sources: ['RUBENSTEIN2014', 'AAD_ACNE', 'YANG2020'],
            basis: 'Humid climates and sweating favour Malassezia folliculitis and acne (Rubenstein 2014; '
                 + 'Yang 2020); AAD cleansing and non-comedogenic advice. 80% is the level the thesis cites '
                 + 'for Malaysia, not a clinical threshold.'
        },
        {
            id: 'hot', priority: 5, slots: ['morning', 'evening'], tone: 'neutral', icon: '🌡️',
            when: (d) => has(d.temp) && d.temp >= T.HOT && !(has(d.humidity) && d.humidity >= T.HUMID),
            title: () => 'Hot day',
            text: (d) => `Hot today (${d.temp}°C). Skin makes more oil in the heat: cleanse gently `
                       + 'after sweating and keep your routine light.',
            sources: ['YANG2020', 'AAD_ACNE'],
            basis: 'Sebum excretion rises about 10% per 1 °C and acne worsened in summer at ~32 °C '
                 + '(as reviewed by Yang 2020); AAD: wash after sweating.'
        },
        {
            id: 'air-poor', priority: 6, eveningPriority: 0, slots: ['evening', 'morning'], tone: 'warning', icon: '🌫️',
            when: (d) => has(d.aqi) && d.aqi >= T.AQI_POOR,
            title: () => 'Poor air quality',
            text: (d) => `Air quality is ${aqiBand(d.aqi)} (AQI ${d.aqi}). Cleanse gently tonight to `
                       + 'remove pollutants (no scrubs), and keep wearing sunscreen by day.',
            sources: ['EEA_AQI', 'KRUTMANN2017', 'PURI2017'],
            basis: 'EEA band "poor" starts at 60 (the old cut-off, 50, was not a band edge). Gentle '
                 + 'cleansing without scrubs (Krutmann 2017 — authors employed by La Roche-Posay, '
                 + 'evidence noted as limited); sunscreen (Puri 2017). "Double cleansing" dropped: no source.'
        },
        {
            id: 'dry', priority: 7, slots: ['evening', 'morning'], tone: 'neutral', icon: '🧊',
            when: (d) => has(d.humidity) && d.humidity < T.DRY,
            title: () => 'Dry air',
            text: (d) => `Dry air (${d.humidity}%). Use a richer moisturiser to support your skin barrier.`,
            sources: ['ENGEBRETSEN2016'],
            basis: 'Low humidity decreases skin barrier function (Engebretsen 2016). The 40% cut-off is '
                 + 'the app\'s choice, not a value from the paper.'
        }
    ];

    const CALM = {
        id: 'calm', priority: 99, slots: ['morning', 'evening'], tone: 'success', icon: '✨',
        title: 'Mild conditions', text: 'Conditions are mild today. Keep your usual routine.',
        sources: []
    };

    /** All advice that applies, most important first. */
    function evaluate(d) {
        d = d || {};
        const out = RULES.filter(r => { try { return r.when(d); } catch (e) { return false; } })
            .sort((a, b) => a.priority - b.priority)
            .map(r => ({ id: r.id, priority: r.priority, eveningPriority: r.eveningPriority, slots: r.slots, tone: r.tone, icon: r.icon,
                         title: r.title(d), text: r.text(d), sources: r.sources.slice(), basis: r.basis }));
        return out;
    }

    /** The single most important advice for a routine slot ('morning' | 'evening'). */
    function forSlot(d, slot) {
        // Evening puts pollutant cleansing first: that is an evening step.
        const rank = (a) => (slot === 'evening' && a.eveningPriority !== undefined) ? a.eveningPriority : a.priority;
        const list = evaluate(d).filter(a => a.slots.indexOf(slot) !== -1).sort((a, b) => rank(a) - rank(b));
        return list.length ? list[0] : Object.assign({}, CALM);
    }

    /** "WHO UV Index guide; American Academy of Dermatology" (duplicates removed). */
    function sourceLine(ids) {
        const names = [];
        (ids || []).forEach(id => {
            const s = SOURCES[id]; if (s && names.indexOf(s.short) === -1) names.push(s.short);
        });
        return names.join('; ');
    }

    /*
     * ROUTINE ADJUSTMENT (Part 57). Turns today's weather into changes to the user's own
     * routine steps, so the routine itself responds to the environment (Objective 2):
     *   - notes on existing steps (e.g. "reapply every 2 hours" on the sunscreen step);
     *   - steps added for today only when the routine lacks one the weather calls for.
     * Nothing is saved: the routine is recomputed from the stored steps every render, so
     * tomorrow's weather starts clean. Same rules and sources as evaluate().
     *
     * steps: [{ id, name, category }] with the routine's categories (cleanser, exfoliator,
     *        toner, essence, treatment, serum-water-based, serum-oil-based, eye-cream,
     *        moisturizer, oil, spf). slot: 'morning' | 'evening'.
     * Returns { notes: { stepId: [text] }, added: [{ id, name, category, instructions, position }] }
     */
    function adjustRoutine(steps, slot, d) {
        d = d || {};
        steps = Array.isArray(steps) ? steps : [];
        const notes = {}, added = [];
        const note = (step, text) => { (notes[step.id] = notes[step.id] || []).push(text); };
        const of = (cat) => steps.filter(st => st.category === cat);
        const any = (cats) => steps.filter(st => cats.indexOf(st.category) !== -1);
        if (!steps.length) return { notes, added };

        const uvc = has(d.uv) ? uvCategory(d.uv) : null;
        const humid = has(d.humidity) && d.humidity >= T.HUMID;
        const hot = has(d.temp) && d.temp >= T.HOT;
        const dry = has(d.humidity) && d.humidity < T.DRY;
        const poorAir = has(d.aqi) && d.aqi >= T.AQI_POOR;

        // 1. Sun (morning only). WHO UV categories; AAD SPF 30+, reapply every 2 hours.
        if (slot === 'morning' && uvc && d.uv >= 3) {
            const midday = d.uv >= 8 ? ' Avoid the midday sun.' : '';
            const spf = of('spf');
            if (spf.length) {
                spf.forEach(st => note(st, `${uvc.label} (${d.uv}) today: reapply every 2 hours and after sweating.${midday}`));
            } else {
                added.push({ id: 'wx-spf', name: 'Sunscreen SPF 30+', category: 'spf', position: 'end',
                             instructions: `${uvc.label} (${d.uv}) today. Apply as your last step and reapply every 2 hours.${midday}` });
            }
        }

        // 2. Heat and humidity (both routines). Occlusive products can promote breakouts in
        //    hot, humid conditions (Rubenstein & Malerich 2014); non-comedogenic, wash after
        //    sweating (AAD); more sebum in heat (Yang 2020).
        if (humid || hot) {
            const why = humid && hot ? 'Hot and humid today' : humid ? 'Very humid today' : 'Hot today';
            any(['oil', 'serum-oil-based']).forEach(st =>
                note(st, `${why}: consider skipping this or using a lighter product. Heavy, oily layers can trigger breakouts.`));
            of('moisturizer').forEach(st =>
                note(st, `${why}: a light, non-comedogenic moisturiser is enough.`));
            of('cleanser').forEach(st =>
                note(st, `${why}: also wash gently after sweating.`));
        }

        // 3. Poor air (evening). Gentle cleansing to remove pollutants, no scrubs (Krutmann 2017).
        if (slot === 'evening' && poorAir) {
            const band = aqiBand(d.aqi);
            const cleansers = of('cleanser');
            if (cleansers.length) {
                cleansers.forEach(st => note(st, `Air quality is ${band} (AQI ${d.aqi}): cleanse gently tonight to remove pollutants.`));
            } else {
                added.push({ id: 'wx-cleanse', name: 'Gentle cleanser', category: 'cleanser', position: 'start',
                             instructions: `Air quality is ${band} (AQI ${d.aqi}). Cleanse gently first to remove pollutants. No scrubs.` });
            }
            of('exfoliator').forEach(st => note(st, 'Poor air today: if this is a scrub, skip it tonight.'));
        }

        // 4. Dry air (both). Low humidity lowers barrier function (Engebretsen 2016).
        if (dry) {
            const moist = of('moisturizer');
            if (moist.length) {
                moist.forEach(st => note(st, `Dry air (${d.humidity}%): use a richer moisturiser today.`));
            } else {
                added.push({ id: 'wx-moisturiser', name: 'Moisturiser', category: 'moisturizer', position: 'end',
                             instructions: `Dry air (${d.humidity}%) today. Add a moisturiser to support your skin barrier.` });
            }
        }
        return { notes, added };
    }

    const EnvAdvice = { SOURCES, RULES, CALM, T, uvCategory, aqiBand, evaluate, forSlot, sourceLine, adjustRoutine };
    if (typeof module !== 'undefined' && module.exports) module.exports = EnvAdvice;
    else root.EnvAdvice = EnvAdvice;
})(typeof window !== 'undefined' ? window : globalThis);
