/**
 * Discovery Service - Hybrid Product Discovery Engine
 * Handles multi-tier search (Local -> API -> Parsing)
 */
const DiscoveryService = {
    localDatabase: [],
    communityDatabase: [], // Added: In-memory cache for user contributions
    isInitialized: false,

    /**
     * Initialize the discovery service
     */
    async init() {
        if (this.isInitialized) return;
        try {
            const response = await fetch('data/products-master.json');
            if (response.ok) {
                this.localDatabase = await response.json();
                console.log('📚 Discovery Service: Local knowledge base loaded');
            }
            
            // Preload Community Database from IndexedDB
            if (window.StorageManager) {
                this.communityDatabase = await window.StorageManager.getAllCommunityProducts();
                console.log(`👥 Discovery Service: ${this.communityDatabase.length} community products preloaded`);
                
                // Preload ALL personal products (Active + Archived)
                this.inventoryDatabase = await window.StorageManager.getAllProductsRaw();
                console.log(`📦 Discovery Service: ${this.inventoryDatabase.length} personal products (including history) preloaded`);
            }
        } catch (error) {
            console.error('Discovery Service: Failed to load local KB', error);
        }
        this.isInitialized = true;
    },

    /**
     * Refresh the personal inventory cache (Called after save/delete)
     */
    async refreshInventoryCache() {
        if (window.StorageManager) {
            this.inventoryDatabase = await window.StorageManager.getAllProductsRaw();
            console.log(`🔄 Discovery Service: Inventory cache refreshed (${this.inventoryDatabase.length} items)`);
        }
    },

    /**
     * TIER 1: Instant Search (Local DB + Community Memory + Static Cache)
     */
    searchInstant(name, brand) {
        // Ensure initialization is complete
        if (!this.isInitialized) return [];

        const fullQuery = `${brand} ${name}`.trim().toLowerCase();
        if (!fullQuery || fullQuery.length < 2) return [];

        const inventoryMatches = this.searchInventory(name, brand);
        const communityMatches = this.searchCommunity(name, brand);
        const localMatches = this.searchLocal(name, brand);
        
        // Tier 2: Extended Cloud Cache
        const cacheMatches = (window.CloudCache || []).filter(p => {
            const pName = String((p && p.product_name) || '').toLowerCase();
            const pBrand = String((p && p.brands) || '').toLowerCase();
            const combined = `${pBrand} ${pName}`;
            return fullQuery.split(' ').every(word => combined.includes(word));
        });

        return this.mergeAndDeduplicate([...inventoryMatches, ...communityMatches, ...localMatches, ...cacheMatches]);
    },

    /**
     * TIER 2: Deep Cloud Search (Background Sync)
     */
    async searchCloud(name, brand, signal) {
        // Part 59: cancellable (signal) and time-limited as a whole (12 s), so a search can
        // never hang the form. lastCloudFailed tells the UI the online database was unreachable.
        if (!this.isInitialized) await this.init();
        this.lastCloudFailed = false;
        const limit = new Promise(res => setTimeout(() => res('timeout'), 12000));
        const r = await Promise.race([this.searchAPI(name, brand, signal).catch(() => 'error'), limit]);
        if (r === 'timeout' || r === 'error') { this.lastCloudFailed = true; return []; }
        return this.mergeAndDeduplicate(r);
    },

    /**
     * Merge and Deduplicate Results helper
     */
    mergeAndDeduplicate(allResults) {
        const uniqueItems = new Map();
        allResults.forEach(item => {
            if (!item) return;
            item.source = String(item.source || 'Open Data');
            const key = `${item.brands || ''}-${item.product_name || ''}`.toLowerCase().replace(/[^a-z0-9]/g, '');
            
            if (!uniqueItems.has(key)) {
                uniqueItems.set(key, item);
            } else {
                const existing = uniqueItems.get(key);
                
                // --- SOURCE MERGING & PRIORITY LOGIC ---
                // If it exists in multiple tiers, combine the tags to prove it's in the database
                if (item.source.includes('Community') && existing.source.includes('Digital Shelf')) {
                    existing.source = `Digital Shelf | Community Database 👥`;
                    existing.isCommunity = true; // Mark as permanent
                    existing.image_url = item.image_url || existing.image_url;
                } else if (item.source.includes('Digital Shelf') && existing.source.includes('Community')) {
                    existing.source = `Digital Shelf | Community Database 👥`;
                    existing.isCommunity = true;
                }
                
                // If it's a community contribution, ensure it's marked as permanent even if only found in that tier
                if (item.source.includes('Community')) {
                    existing.isCommunity = true;
                }
                
                // Handle Cloud Sync cases
                if (item.source === 'Open Beauty Facts' && !existing.source.includes('Synced')) {
                    existing.source = `${existing.source} | Synced`;
                    existing.apiSynced = true;
                }
                
                // Preference for ingredients
                if (!existing.ingredients_text && item.ingredients_text) {
                    existing.ingredients_text = item.ingredients_text;
                }
            }
        });
        return Array.from(uniqueItems.values());
    },

    /**
     * Hybrid Search Wrapper (Instant results first, then Cloud)
     */
    async search(name, brand) {
        const instant = this.searchInstant(name, brand);
        const cloudPromise = this.searchCloud(name, brand);
        const cloud = await cloudPromise;
        return this.mergeAndDeduplicate([...instant, ...cloud]);
    },

    /**
     * Search Community Products (Added by users locally)
     */
    searchCommunity(name, brand) {
        if (!this.communityDatabase || this.communityDatabase.length === 0) return [];
        
        const fullQuery = `${brand} ${name}`.trim().toLowerCase();
        if (!fullQuery) return [];

        return this.communityDatabase.filter(p => {
            const pName = (p.product_name || '').toLowerCase();
            const pBrand = (p.brands || '').toLowerCase();
            const combined = `${pBrand} ${pName}`;
            return fullQuery.split(' ').every(word => combined.includes(word));
        }).map(p => ({
            ...p,
            source: 'Community Contribution 👥',
            image_url: p.image_url || p.photo || '' // Ensure image is passed through
        }));
    },

    searchInventory(name, brand) {
        // Use the preloaded inventory database (includes archived/deleted products)
        if (!this.inventoryDatabase || this.inventoryDatabase.length === 0) return [];

        const searchStr = `${brand} ${name}`.trim().toLowerCase();
        if (!searchStr) return [];

        const keywords = searchStr.split(' ').filter(k => k.length > 1);

        return this.inventoryDatabase.filter(p => {
            const prodName = (p.name || '').toLowerCase();
            const prodBrand = (p.brand || '').toLowerCase();
            const combined = `${prodBrand} ${prodName}`;
            return keywords.every(kw => combined.includes(kw));
        }).map(p => ({
            product_name: p.name,
            brands: p.brand,
            categories: p.category,
            ingredients_text: p.ingredients,
            image_url: p.photo,
            source: p.isArchived ? 'Product History 🕰️' : 'Digital Shelf 🏠'
        }));
    },

    /**
     * Search in local JSON database (Fuzzy / Cross-field)
     */
    searchLocal(name, brand) {
        const searchStr = `${brand} ${name}`.trim().toLowerCase();
        if (!searchStr) return [];

        // Split into keywords for more flexible matching
        const keywords = searchStr.split(' ').filter(k => k.length > 1);

        return (this.localDatabase || []).filter(p => {
            const prodName = String((p && p.name) || '').toLowerCase();
            const prodBrand = String((p && p.brand) || '').toLowerCase();
            const combined = `${prodBrand} ${prodName}`;

            // Check if all keywords are present in the combined name+brand string
            return keywords.every(kw => combined.includes(kw));
        }).map(p => ({
            product_name: p.name,
            brands: p.brand,
            categories: p.category,
            ingredients_text: p.ingredients,
            image_url: p.photo,
            source: 'Local Knowledge Base'
        }));
    },

    /**
     * Search Open Beauty Facts API - Ultimate Reliability Engine
     * Cascades through multiple servers and multiple proxies
     */
    async searchAPI(name, brand, signal) {
        const searchTerm = `${brand} ${name}`.trim().toLowerCase();
        if (!searchTerm) return [];

        console.log(`🌐 Magic Match: Handshaking with cloud for "${searchTerm}"...`);

        // Tier 1: Modern V2 Engine (Primary)
        let products = await this.tryV2Search(searchTerm, signal);
        
        // Tier 2: Legacy V0 Engine (Broad Matches for Dove/Vaseline)
        if (products.length === 0 && !(signal && signal.aborted)) {
            products = await this.tryV0Search(searchTerm, signal);
        }

        // Tier 3: Query Fallback (Search by Brand only if deep search fails)
        if (products.length === 0 && brand && brand.length > 2 && !(signal && signal.aborted)) {
            console.log(`🔍 Magic Match: Query fallback to brand "${brand}"`);
            products = await this.tryV0Search(brand.toLowerCase(), signal);
        }

        return products
            .filter(p => {
                // Strict Relevance Filter: The search terms must appear in name OR brand
                // This prevents "Colgate" from appearing for "Vaseline"
                const nameMatch = (p.product_name || '').toLowerCase().includes(searchTerm);
                const brandMatch = (p.brands || '').toLowerCase().includes(searchTerm);
                // Also check individual keywords for better coverage
                const keywords = searchTerm.split(' ').filter(k => k.length > 2);
                const keywordMatch = keywords.some(k => 
                    (p.product_name || '').toLowerCase().includes(k) || 
                    (p.brands || '').toLowerCase().includes(k)
                );
                return nameMatch || brandMatch || keywordMatch;
            })
            .map(p => {
                let ingredients = p.ingredients_text || p.ingredients_text_en || '';
                
                // Fallback: Parser for description (Common in OBF)
                if (!ingredients && p.description) {
                    ingredients = this.parseIngredientsFromText(p.description);
                }

                let finalName = p.product_name || p.generic_name || 'Skincare Product';
                let finalBrand = p.brands || p.brand_owner || brand || 'Cloud Discovery';

                return {
                    product_name: finalName,
                    brands: finalBrand,
                    categories: p.categories || '',
                    ingredients_text: ingredients,
                    image_url: p.image_url || p.image_front_url || p.image_small_url || '',
                    source: 'Open Beauty Facts'
                };
            });
    },

    /**
     * Modern V2 API Search (With Parallel Proxy Racing)
     */
    async tryV2Search(searchTerm, signal) {
        const baseUrl = 'https://world.openbeautyfacts.org/api/v2/search';
        const params = new URLSearchParams({
            'fields': 'product_name,brands,ingredients_text,image_url,image_front_url,image_small_url,description,countries_tags_en',
            'page_size': '15',
            'search_terms': searchTerm,
            'countries_tags_en': 'malaysia' // Priority to Malaysian listings
        });
        const targetUrl = `${baseUrl}?${params.toString()}`;

        // FIRE ALL PROXIES AT ONCE - Winner takes all!
        const proxies = [
            { prefix: 'https://corsproxy.io/?url=', label: 'V2_Primary' },
            { prefix: 'https://api.codetabs.com/v1/proxy?quest=', label: 'V2_Secondary' }
        ];

        return this.raceProxies(targetUrl, proxies, signal);
    },

    /**
     * Legacy V0 Search (With Malaysia Focus)
     */
    async tryV0Search(searchTerm, signal) {
        // Tag search for Malaysia
        const targetUrl = `https://world.openbeautyfacts.org/cgi/search.pl?search_terms=${encodeURIComponent(searchTerm)}&search_simple=1&action=process&json=1&tagtype_0=countries&tag_contains_0=contains&tag_0=malaysia`;
        
        const proxies = [
            { prefix: 'https://corsproxy.io/?url=', label: 'V0_Primary' },
            { prefix: 'https://api.codetabs.com/v1/proxy?quest=', label: 'V0_Secondary' }
        ];

        let products = await this.raceProxies(targetUrl, proxies, signal);

        // AllOrigins Fallback (Special Handling due to JSON wrapper)
        if (products.length === 0 && !(signal && signal.aborted)) {
            try {
                const proxyUrl = `https://api.allorigins.win/get?url=${encodeURIComponent(targetUrl)}`;
                // Had no time limit at all (Part 59).
                const ctl = new AbortController();
                const t = setTimeout(() => ctl.abort(), 8000);
                if (signal) signal.addEventListener('abort', () => ctl.abort(), { once: true });
                const response = await fetch(proxyUrl, { signal: ctl.signal });
                clearTimeout(t);
                if (response.ok) {
                    const wrapper = await response.json();
                    const data = JSON.parse(wrapper.contents);
                    if (data && data.products) return data.products;
                }
            } catch (e) {}
        }

        return products;
    },

    /**
     * Helper: Race multiple proxies and return the fastest success
     */
    async raceProxies(targetUrl, proxies, signal) {
        const fetchPromises = proxies.map(p => this.fetchWithProxy(targetUrl, p.prefix, p.label, signal));
        
        try {
            // Use Promise.allSettled to wait for all attempts or use a custom timeout race
            const results = await Promise.allSettled(fetchPromises);
            
            // Find the first successful result that has products
            for (const res of results) {
                if (res.status === 'fulfilled' && res.value && res.value.products) {
                    return res.value.products;
                }
            }
        } catch (e) {
            console.error('❌ Proxy Race Error:', e);
        }
        return [];
    },

    /**
     * Helper: Fetch and Parse with Proxy (10s Timeout)
     */
    async fetchWithProxy(targetUrl, proxyPrefix, label, signal) {
        try {
            const controller = new AbortController();
            const timeoutId = setTimeout(() => controller.abort(), 8000);
            // A newer search cancels this one (Part 59).
            if (signal) {
                if (signal.aborted) controller.abort();
                else signal.addEventListener('abort', () => controller.abort(), { once: true });
            }
            
            const response = await fetch(`${proxyPrefix}${encodeURIComponent(targetUrl)}`, { 
                signal: controller.signal 
            });
            clearTimeout(timeoutId);

            if (response.ok) {
                const data = await response.json();
                console.log(`✅ Magic Match: Cloud Sync Successful via ${label}`);
                return data;
            }
        } catch (e) {
            console.warn(`⚠️ Cloud ${label} Proxy Failure: ${e.message}`);
        }
        return null;
    },

    /**
     * Intelligent Regex Parser for extracting ingredients from raw text
     */
    parseIngredientsFromText(text) {
        if (!text) return '';

        // Common patterns for ingredient lists in descriptions
        const patterns = [
            /(?:ingredients|inci|composition):\s*([^.]+)/i,
            /active ingredients:\s*([^.]+)/i,
            /(?:list|contains):\s*([^.]+)/i
        ];

        for (const pattern of patterns) {
            const match = text.match(pattern);
            if (match && match[1]) {
                const rawList = match[1].trim();
                // Clean common HTML or extra text
                return rawList.replace(/<[^>]*>/g, '').trim();
            }
        }

        return '';
    }
};

// Initialize Discovery Service
if (typeof window !== 'undefined') {
    window.DiscoveryService = DiscoveryService;
    DiscoveryService.init();
}
