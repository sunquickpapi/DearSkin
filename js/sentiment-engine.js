/**
 * Sentiment Engine
 * Lightweight keyword-based NLP for skin diary analysis
 */

class SentimentEngine {
    constructor() {
        this.negativeKeywords = {
            'stinging': 2,
            'redness': 1.5,
            'itchy': 1.5,
            'broke out': 2,
            'breakout': 2,
            'pustule': 1.5,
            'painful': 2,
            'regression': 1.5,
            'worse': 2,
            'dry': 1.5,
            'flaky': 1.5,
            'tight': 1.5,
            'irritation': 2,
            'burning': 2.5,
            'unhappy': 1.5,
            'sad': 1,
            'oily': 0.5,
            'greasy': 0.5
        };

        this.positiveKeywords = {
            'glowing': 2,
            'smooth': 1.5,
            'happy': 1.5,
            'clear': 2,
            'improving': 2,
            'better': 1.5,
            'soft': 1,
            'bright': 1.5,
            'healed': 2,
            'confident': 2,
            'plump': 1,
            'moisturized': 1,
            'hydrated': 1
        };
    }

    /**
     * Analyze text and return a sentiment score between -5 and 5
     * @param {string} text 
     * @returns {Object} { score, label, icon }
     */
    analyze(text) {
        if (!text || text.trim() === '') {
            return { score: 0, label: 'Neutral', icon: '😐' };
        }

        const words = text.toLowerCase().split(/\W+/);
        let score = 0;
        let matchCount = 0;

        // Check negative keywords
        Object.keys(this.negativeKeywords).forEach(key => {
            if (text.toLowerCase().includes(key)) {
                score -= this.negativeKeywords[key];
                matchCount++;
            }
        });

        // Check positive keywords
        Object.keys(this.positiveKeywords).forEach(key => {
            if (text.toLowerCase().includes(key)) {
                score += this.positiveKeywords[key];
                matchCount++;
            }
        });

        // Normalize score to -5 to 5 range
        const normalizedScore = Math.max(-5, Math.min(5, score));

        let label = 'Neutral';
        let icon = '😐';

        if (normalizedScore >= 3) {
            label = 'Very Positive';
            icon = '🌟';
        } else if (normalizedScore >= 0.5) {
            label = 'Positive';
            icon = '😊';
        } else if (normalizedScore <= -3) {
            label = 'Very Negative';
            icon = '🛑';
        } else if (normalizedScore <= -0.5) {
            label = 'Negative';
            icon = '😟';
        }

        return {
            score: normalizedScore,
            label: label,
            icon: icon,
            matchCount: matchCount
        };
    }

    /**
     * Scan notes for product associations
     * @param {string} text 
     * @param {Array} products 
     * @returns {Array} List of products mentioned in a negative context
     */
    detectProductSentiments(text, products) {
        if (!text || !products || products.length === 0) return [];
        
        const textLower = text.toLowerCase();
        const suspiciousProducts = [];

        products.forEach(product => {
            const name = (product.name || '').toLowerCase();
            const brand = (product.brand || '').toLowerCase();
            const category = (product.category || '').toLowerCase();
            
            // Check if product or its category is mentioned
            if (textLower.includes(name) || 
                (brand && textLower.includes(brand) && name.length > 3) ||
                (category && textLower.includes(category) && category.length > 3)) {
                
                // Analyze local sentiment around the product mention
                const sentiment = this.analyze(text);
                if (sentiment.score <= -0.5) {
                    suspiciousProducts.push({
                        ...product,
                        issue: sentiment.label,
                        context: text
                    });
                }
            }
        });

        return suspiciousProducts;
    }
}

// Global instance
window.sentimentEngine = new SentimentEngine();
