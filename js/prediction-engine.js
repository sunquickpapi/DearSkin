/**
 * Prediction Engine
 * Correlates environmental data, routine habits, and ingredient lead times
 * to provide advanced skin insights and forecasts.
 */

class PredictionEngine {
    constructor() {
        // Part 65: aligned with the sourced weather rules (js/env-advice.js).
        // Humidity uses the same 80% cut-off as the sourced 'humid' rule (EnvAdvice.T.HUMID);
        // the earlier 70% had no source. The 5-day window and the 70% consistency cut-off are
        // design choices of this project, not published thresholds.
        this.consistencyThreshold = 0.7;   // done on fewer than 4 of the last 5 days -> remind
        this.lowConsistencyThreshold = 0.4; // done on fewer than 2 of the last 5 days -> remind even on a dry day
        this.windowDays = 5;
        // Basis (kept out of the interface, like the weather rules):
        //  - humid weather and acne: Yang et al. (2020); Rubenstein & Malerich (2014)
        //  - regular use and acne improvement: de Lucas et al. (2015), BMC Dermatology 15:17,
        //    https://doi.org/10.1186/s12895-015-0036-8 (association in treated acne, 3 months)
        this.sources = ['Yang et al., 2020', 'Rubenstein & Malerich, 2014', 'de Lucas et al., 2015'];
    }

    get highHumidityThreshold() {
        const E = (typeof EnvAdvice !== 'undefined') ? EnvAdvice
            : (typeof window !== 'undefined' && window.EnvAdvice) ? window.EnvAdvice : null;
        return (E && E.T && typeof E.T.HUMID === 'number') ? E.T.HUMID : 80;
    }

    static dateKey(date) {
        if (typeof getLocalDateString === 'function') return getLocalDateString(date);
        const d = new Date(date);
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    }

    /**
     * Routine reminder from humidity and routine consistency.
     * @param {Object} envData - Current environmental data (humidity, uv, etc.)
     * @param {Array} history - Array of 'YYYY-MM-DD' strings on which the routine was completed
     * @param {Date} [today] - for tests; defaults to now
     * @returns {Object|null} - reminder object, or null when nothing to say
     */
    analyzeFlareUpRisk(envData, history, today = new Date()) {
        if (!envData || !Array.isArray(history)) return null;

        let done = 0;
        for (let i = 0; i < this.windowDays; i++) {
            const d = new Date(today);
            d.setDate(d.getDate() - i);
            if (history.includes(PredictionEngine.dateKey(d))) done++;
        }
        const consistency = done / this.windowDays;
        const h = envData.humidity;
        const humid = typeof h === 'number' && Number.isFinite(h) && h >= this.highHumidityThreshold;

        if (humid && consistency < this.consistencyThreshold) {
            return {
                type: 'humid-routine',
                risk: 'Reminder',
                title: 'Humid Day: Keep Up Your Routine',
                description: `It is humid today (${h}%) and your routine was done on ${done} of the last ${this.windowDays} days. `
                    + 'Sweat and oil build up more easily in humid weather, and skincare works best when it is used regularly. '
                    + 'Keep up your evening cleanse today.',
                icon: '💧',
                sources: this.sources
            };
        }

        if (consistency < this.lowConsistencyThreshold) {
            return {
                type: 'maintenance',
                risk: 'Reminder',
                title: 'Routine Reminder',
                description: `Your routine was done on ${done} of the last ${this.windowDays} days. `
                    + 'Skincare works best when it is used regularly.',
                icon: '📉',
                sources: ['de Lucas et al., 2015']
            };
        }

        return null;
    }

    /**
     * Forecast when results will be seen based on active ingredients and start dates
     * @param {Array} activeIngredients - Array of ingredient objects from routine
     * @param {Array} products - Master product list with dateAdded metadata
     * @returns {Array} - Array of forecast objects
     */
    forecastEfficacy(activeIngredients, products) {
        if (!activeIngredients || activeIngredients.length === 0) return [];

        const forecasts = [];
        const today = new Date();

        activeIngredients.forEach(ingredient => {
            if (ingredient.leadTimeToResult) {
                // Find the product that contains this ingredient to get start date
                // We use 'dateAdded' as a proxy for "started using"
                const product = products.find(p => {
                    const ingredientsList = (p.ingredients || '').toLowerCase();
                    return ingredientsList.includes(ingredient.name.toLowerCase()) || 
                           (ingredient.keywords && ingredient.keywords.some(k => ingredientsList.includes(k.toLowerCase())));
                });

                if (product && (product.dateAdded || product.createdAt)) {
                    const startedDate = new Date(product.dateAdded || product.createdAt);
                    const daysSinceStart = Math.max(0.5, Math.floor((today - startedDate) / (1000 * 60 * 60 * 24))); // Floor at 0.5 to show *some* progress on day 1
                    const remainingDays = Math.max(0, ingredient.leadTimeToResult - daysSinceStart);

                    if (remainingDays >= 0) {
                        const progressPercent = Math.min(99, Math.round((daysSinceStart / ingredient.leadTimeToResult) * 100));
                        forecasts.push({
                            ingredient: ingredient.name,
                            totalDays: ingredient.leadTimeToResult,
                            remainingDays: Math.ceil(remainingDays),
                            progress: Math.max(1, progressPercent), // Ensure at least 1% for visual visibility
                            title: 'Efficacy Forecast',
                            description: `You are ${Math.max(1, progressPercent)}% through the typical lead time for ${ingredient.name}. Stay consistent for full results!`,
                            icon: '⏳'
                        });
                    }
                }
            }
        });

        return forecasts;
    }
}

// Global instance (browser) / export (tests)
if (typeof window !== 'undefined') window.predictionEngine = new PredictionEngine();
if (typeof module !== 'undefined' && module.exports) module.exports = PredictionEngine;
