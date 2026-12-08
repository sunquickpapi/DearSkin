// ========================================
// Routine Manager - Build and manage skincare routines
// ========================================

console.log('🔧 routine-manager.js is loading...');

class RoutineManager {
    constructor() {
        this.currentRoutine = 'morning';
        this.routines = {
            morning: [],
            evening: []
        };
        this.draggedElement = null;

        // Timer state
        this.timerInterval = null;
        this.timerTimeLeft = 0;
        this.timerTotalTime = 0;
        this.isTimerPaused = false;
        this.currentTimerRoutine = null;
        this.currentTimerStepIndex = -1;
        this.isWaitTime = false;

        // Ingredient Intelligence Data
        this.ingredientDB = [];
        this.conflictRules = [];

        // Custom Routine Scheduling
        this.routineTimings = {
            morning: { start: '05:00', end: '12:00' },
            evening: { start: '17:00', end: '23:59' }
        };

        // Layering reference — ordered category list for the floating guide
        this.layeringReference = [
            { id: 'cleanser', name: 'Cleanser' },
            { id: 'exfoliator', name: 'Exfoliator' },
            { id: 'toner', name: 'Toner' },
            { id: 'essence', name: 'Essence' },
            { id: 'treatment', name: 'Treatment' },
            { id: 'serum-water-based', name: 'Serum (water-based)' },
            { id: 'serum-oil-based', name: 'Serum (oil-based)' },
            { id: 'eye-cream', name: 'Eye Cream' },
            { id: 'moisturizer', name: 'Moisturizer' },
            { id: 'oil', name: 'Face Oil' },
            { id: 'spf', name: 'SPF (AM only — always last)' }
        ];

        // init() removed from constructor to prevent race conditions
    }

    /**
     * Initialize routine manager
     */
    async init() {
        try {
            console.log('🏁 Initializing RoutineManager...');
            
            // 1. PRE-LOAD: Load scientific intelligence database FIRST
            try {
                await this.loadIngredientDatabase();
            } catch (err) {
                console.warn('⚠️ Ingredient database load failed:', err);
                this.ingredientDB = this.ingredientDB || [];
            }

            // 2. Load routines from localStorage
            try {
                await this.loadRoutines();
            } catch (err) {
                console.error('❌ Failed to load routines:', err);
                this.routines = { morning: [], evening: [] };
                this.routineTimings = {
                    morning: { start: '05:00', end: '12:00' },
                    evening: { start: '17:00', end: '23:59' }
                };
            }

            // Ensure routines structure is perfectly clean
            if (!this.routines || typeof this.routines !== 'object' || Array.isArray(this.routines)) {
                this.routines = { morning: [], evening: [] };
            }
            if (!this.routines.morning) this.routines.morning = [];
            if (!this.routines.evening) this.routines.evening = [];

            // 3. Setup event listeners
            try { this.setupRoutineTabs(); } catch (e) { console.error('Error setting up tabs:', e); }
            try { this.setupAddProductButtons(); } catch (e) { console.error('Error setting up add buttons:', e); }
            try { this.setupLayeringGuideToggle(); } catch (e) { console.error('Error setting up layering guide:', e); }
            try { this.setupRoutineTimer(); } catch (e) { console.error('Error setting up timer:', e); }

            // 4. Render with local data right away
            try {
                this.renderRoutine('morning');
                this.renderRoutine('evening');
            } catch (err) {
                console.error('❌ Failed to render routines:', err);
            }

            // 5. Migrate legacy statistics
            try {
                this.migrateLegacyRoutineHistory();
            } catch (err) {
                console.error('Error migrating legacy routine history:', err);
            }

            // 6. Initial tab status check
            try {
                this.updateTabStatus();
            } catch (err) {
                console.error('Error updating tab status:', err);
            }

            // 7. Initial availability check and start monitoring
            try {
                this.updateRoutineAvailability();
                setInterval(() => {
                    try {
                        this.updateRoutineAvailability();
                    } catch (e) {
                        console.error('Error in availability interval:', e);
                    }
                }, 60000);
            } catch (err) {
                console.error('Error setting up availability monitoring:', err);
            }

            console.log('✅ RoutineManager successfully initialized!');
        } catch (globalErr) {
            console.error('💥 Critical unhandled crash in RoutineManager init:', globalErr);
        }
    }

    /**
     * Load Ingredient Intelligence Database
     */
    async loadIngredientDatabase() {
        // Fallback essential database in case of fetch failure (e.g., local file system)
        const essentialActives = [
            { id: "retinol", name: "Retinol", keywords: ["retinol", "retinyl", "retinoid"] },
            { id: "vitamin-c", name: "Vitamin C", keywords: ["vitamin c", "ascorbic", "ascorbyl"] },
            { id: "niacinamide", name: "Niacinamide", keywords: ["niacinamide", "vitamin b3"] },
            { id: "aha", name: "AHA", keywords: ["glycolic", "lactic", "mandelic"] },
            { id: "bha", name: "BHA (Salicylic Acid)", keywords: ["salicylic", "bha", "betaine salicylate"] },
            { id: "hyaluronic-acid", name: "Hyaluronic Acid", keywords: ["hyaluronic", "hyaluronate"] },
            { id: "spf", name: "SPF", keywords: ["spf", "sunscreen", "zinc oxide", "titanium dioxide"] }
        ];

        try {
            const response = await fetch('./data/ingredient-database.json?v=2');
            if (response.ok) {
                const data = await response.json();
                this.ingredientDB = data.ingredients || [];
                this.conflictRules = data.conflictRules || [];
                console.log('🧪 Ingredient Database loaded:', this.ingredientDB.length, 'actives found.');
            } else {
                console.warn('⚠️ Ingredient database fetch failed, using essential fallback.');
                this.ingredientDB = essentialActives;
            }
        } catch (error) {
            console.error('Failed to load ingredient database, using essential fallback:', error);
            this.ingredientDB = essentialActives;
        }
    }

    /**
     * Analyze routine for specific active ingredients (Live Lookup)
     */
    analyzeRoutineIngredients(routineType) {
        // Detection by DigitalShelf.detect (Part 58): whole-word keywords, acids counted only
        // as treatments (name or first third of the list), evaluated on labelled real products.
        const steps = this.routines[routineType] || [];
        const db = this.shelfDB();
        const detectedActives = new Map();
        steps.forEach(step => {
            const prod = this.stepProduct(step);
            if (!`${prod.name} ${prod.ingredients}`.trim()) return;
            DigitalShelf.detect(prod, db).forEach(hit => {
                const active = this.ingredientDB.find(a => a.id === hit.id);
                if (!active) return;
                if (!detectedActives.has(active.id)) detectedActives.set(active.id, { ...active, foundIn: [] });
                const entry = detectedActives.get(active.id);
                if (!entry.foundIn.includes(step.name)) entry.foundIn.push(step.name);
            });
        });
        return Array.from(detectedActives.values());
    }

    /** The ingredient database in the shape DigitalShelf expects. */
    shelfDB() {
        return { ingredients: this.ingredientDB || [], conflictRules: this.conflictRules || [] };
    }

    /** A routine step as { id, name, ingredients }, using the latest Digital Shelf record. */
    stepProduct(step) {
        const products = window.productManager ? window.productManager.products : [];
        const latest = products.find(p => p.id === step.productId);
        return { id: step.productId || step.id,
                 name: latest ? latest.name : (step.name || ''),
                 ingredients: (latest && latest.ingredients) ? latest.ingredients : (step.ingredients || '') };
    }

    activeName(id) {
        const a = (this.ingredientDB || []).find(x => x.id === id);
        return a ? a.name : id;
    }

    /**
     * PREVENT LAYERING (Part 58). Before a product joins a routine, check it against the
     * products already there. A conflict stops the add and offers: move it to the other
     * routine (when that is conflict-free), don't add, or add anyway.
     * Returns { action: 'add' | 'cancel', routine }.
     */
    async checkLayering(routineType, product) {
        if (typeof DigitalShelf === 'undefined') return { action: 'add', routine: routineType };
        const db = this.shelfDB();
        const cand = { id: product.id, name: product.name || '', ingredients: product.ingredients || '' };
        const inRoutine = (t) => (this.routines[t] || []).map(st => this.stepProduct(st));
        const hits = DigitalShelf.conflictsOnAdd(cand, inRoutine(routineType), db);
        if (!hits.length) return { action: 'add', routine: routineType };

        const other = routineType === 'morning' ? 'evening' : 'morning';
        const otherFree = DigitalShelf.conflictsOnAdd(cand, inRoutine(other), db).length === 0
            && !(this.routines[other] || []).some(st => st.productId && st.productId === product.id);
        const esc = (t) => String(t).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
        const items = hits.map(h => {
            const partner = h.a.product === cand ? h.b.product : h.a.product;
            return `<div style="margin: 0 0 10px; padding: 10px 12px; border-radius: 14px; background: rgba(159,18,57,0.06);">
                <strong>${esc(this.activeName(h.rule.ingredient1))} + ${esc(this.activeName(h.rule.ingredient2))}</strong>
                <span style="opacity: .8;"> — with ${esc(partner.name)}</span><br>${esc(h.rule.reason)}
                <div style="margin-top: 4px;">💡 ${esc(h.rule.recommendation)}</div></div>`;
        }).join('');
        const choices = [];
        if (otherFree) choices.push({ key: 'move', label: `Add to ${other} routine instead`, primary: true });
        choices.push({ key: 'cancel', label: "Don't add", primary: !otherFree });
        choices.push({ key: 'add', label: 'Add anyway' });
        const key = await showChoice('Layering conflict',
            `<p style="margin: 0 0 12px;">${esc(product.name)} shouldn't be layered with a product already in your ${routineType} routine:</p>${items}`,
            choices);
        if (key === 'move') return { action: 'add', routine: other };
        if (key === 'add') return { action: 'add', routine: routineType };
        return { action: 'cancel', routine: routineType };
    }

    /**
     * Load routines from storage
     */
    async loadRoutines() {
        // 1. Load from localStorage FIRST — this is instant and renders the UI immediately
        this.routines = StorageManager.load('routines', {
            morning: [],
            evening: []
        });

        // SANITIZE: Ensure this.routines is a proper object with morning/evening arrays
        if (!this.routines || typeof this.routines !== 'object' || Array.isArray(this.routines)) {
            console.warn('⚠️ Invalid routines format loaded, resetting to default.');
            this.routines = {
                morning: [],
                evening: []
            };
        }
        if (!Array.isArray(this.routines.morning)) this.routines.morning = [];
        if (!Array.isArray(this.routines.evening)) this.routines.evening = [];

        this.routineTimings = StorageManager.load('routineTimings', {
            morning: { start: '05:00', end: '12:00' },
            evening: { start: '17:00', end: '23:59' }
        });

        // SANITIZE: Ensure this.routineTimings has correct keys and values
        if (!this.routineTimings || typeof this.routineTimings !== 'object' || Array.isArray(this.routineTimings)) {
            this.routineTimings = {
                morning: { start: '05:00', end: '12:00' },
                evening: { start: '17:00', end: '23:59' }
            };
        }
        if (!this.routineTimings.morning || !this.routineTimings.morning.start || !this.routineTimings.morning.end) {
            this.routineTimings.morning = { start: '05:00', end: '12:00' };
        }
        if (!this.routineTimings.evening || !this.routineTimings.evening.start || !this.routineTimings.evening.end) {
            this.routineTimings.evening = { start: '17:00', end: '23:59' };
        }

        // Sync UI with local timings immediately
        try {
            this.syncTimingUI();
        } catch (e) {
            console.error('Error syncing timing UI:', e);
        }

        // Migrate and sort immediately using local data
        try {
            this.migrateRoutines();
        } catch (e) {
            console.error('Error migrating routines:', e);
        }
        
        try { this.sortRoutine('morning'); } catch (e) { console.error('Error sorting morning:', e); }
        try { this.sortRoutine('evening'); } catch (e) { console.error('Error sorting evening:', e); }

        // 2. Sync from cloud in the BACKGROUND — never blocks the render
        const user = window.firebaseAuth?.currentUser;
        if (user && window.FirebaseStorage) {
            // Fire and forget — don't await here
            this._syncFromCloud().catch(err => {
                console.warn('⚠️ Background cloud sync failed (non-blocking):', err);
            });
        }
    }

    /**
     * Background cloud sync — called from onAuthStateChanged when auth is confirmed
     * @public (called by main-app.js)
     */
    async _syncFromCloud() {
        if (!window.FirebaseStorage) {
            console.warn('⚠️ FirebaseStorage not available for routine sync');
            return;
        }
        try {
            if (window.StorageManager) {
                window.StorageManager.isSyncing = true;
            }
            console.log('☁️ Syncing routines from cloud...');
            const cloudData = await window.FirebaseStorage.getRoutines();
            console.log('☁️ Cloud routine data received:', cloudData);

            let changed = false;

            // Always apply cloud data if it has any steps (cloud is source of truth)
            if (cloudData.morning && cloudData.morning.length > 0) {
                this.routines.morning = cloudData.morning;
                changed = true;
            }
            if (cloudData.evening && cloudData.evening.length > 0) {
                this.routines.evening = cloudData.evening;
                changed = true;
            }

            // Sync custom timings
            if (cloudData.morningStart && cloudData.morningEnd) {
                this.routineTimings.morning = { start: cloudData.morningStart, end: cloudData.morningEnd };
            }
            if (cloudData.eveningStart && cloudData.eveningEnd) {
                this.routineTimings.evening = { start: cloudData.eveningStart, end: cloudData.eveningEnd };
            }
            StorageManager.save('routineTimings', this.routineTimings);
            this.syncTimingUI();

            // Sync stats & history
            const stats = StorageManager.load('routineStats', { morning: 0, evening: 0 });
            stats.morning = Math.max(stats.morning, cloudData.morningCount || 0);
            stats.evening = Math.max(stats.evening, cloudData.eveningCount || 0);
            StorageManager.save('routineStats', stats);

            const morningHistory = StorageManager.load('morningHistory', []);
            const mergedMorning = [...new Set([...morningHistory, ...(cloudData.morningDates || [])])];
            StorageManager.save('morningHistory', mergedMorning);

            const eveningHistory = StorageManager.load('eveningHistory', []);
            const mergedEvening = [...new Set([...eveningHistory, ...(cloudData.eveningDates || [])])];
            StorageManager.save('eveningHistory', mergedEvening);

            const routineHistory = StorageManager.load('routineHistory', []);
            const mergedGlobal = [...new Set([...routineHistory, ...mergedMorning, ...mergedEvening])];
            StorageManager.save('routineHistory', mergedGlobal);

            [...mergedMorning, ...mergedEvening].forEach(dateStr => {
                const daily = StorageManager.load(`routines_${dateStr}`, { morning: false, evening: false });
                if (mergedMorning.includes(dateStr)) daily.morning = true;
                if (mergedEvening.includes(dateStr)) daily.evening = true;
                StorageManager.save(`routines_${dateStr}`, daily);
            });

            StorageManager.save('routines', this.routines);

            // Always re-render after cloud sync (cloud is source of truth)
            if (changed) {
                console.log('🔄 Re-rendering routines with cloud data');
                this.migrateRoutines();
                this.sortRoutine('morning');
                this.sortRoutine('evening');
                this.renderRoutine('morning');
                this.renderRoutine('evening');
                this.updateTabStatus();
            }

            console.log('✅ Routine cloud sync complete — morning:', this.routines.morning.length, 'steps, evening:', this.routines.evening.length, 'steps');
        } catch (error) {
            console.error('❌ Error during routine cloud sync:', error);
        } finally {
            if (window.StorageManager) {
                window.StorageManager.isSyncing = false;
            }
        }
    }

    /**
     * Migrate existing routines to update isActive flags
     */
    migrateRoutines() {
        console.log('🔧 Starting routine migration...');
        let needsSave = false;

        ['morning', 'evening'].forEach(routineType => {
            console.log(`Checking ${routineType} routine...`);
            this.routines[routineType].forEach(step => {
                // Recalculate isActive based on robust logic (Category + Ingredients)
                const shouldBeActive = this.isProductActive(step, step.category);

                console.log(`  Step: ${step.name} | Category: ${step.category} | Current isActive: ${step.isActive} | Should be: ${shouldBeActive}`);

                if (step.isActive !== shouldBeActive) {
                    console.log(`  🔄 Migrating ${step.name}: isActive ${step.isActive} → ${shouldBeActive}`);
                    step.isActive = shouldBeActive;
                    needsSave = true;
                }

                // Add waitTime if missing
                if (step.waitTime === undefined) {
                    step.waitTime = this.getWaitTimeForCategory(step.category, shouldBeActive);
                    console.log(`  ⏱️ Added waitTime ${step.waitTime} to ${step.name}`);
                    needsSave = true;
                }
            });
        });

        console.log(`Migration complete. Needs save: ${needsSave}`);
        if (needsSave) {
            console.log('💾 Saving migrated routines...');
            this.saveRoutines();

            // Re-render both routines to update the UI
            console.log('🎨 Re-rendering routines after migration...');
            this.renderRoutine('morning');
            this.renderRoutine('evening');
        }
    }

    /**
     * Save routines to storage
     */
    async saveRoutines() {
        // Save to localStorage first (for immediate access)
        StorageManager.save('routines', this.routines);

        // If user is authenticated, also save to Firestore
        const user = window.firebaseAuth?.currentUser;
        if (user && window.FirebaseStorage) {
            try {
                const stats = StorageManager.load('routineStats', { morning: 0, evening: 0 });
                const morningHistory = StorageManager.load('morningHistory', []);
                const eveningHistory = StorageManager.load('eveningHistory', []);

                // Save both morning and evening routines with their completion counts and history
                await window.FirebaseStorage.saveRoutine(
                    'morning',
                    this.routines.morning,
                    stats.morning,
                    morningHistory,
                    this.routineTimings.morning.start,
                    this.routineTimings.morning.end
                );
                await window.FirebaseStorage.saveRoutine(
                    'evening',
                    this.routines.evening,
                    stats.evening,
                    eveningHistory,
                    this.routineTimings.evening.start,
                    this.routineTimings.evening.end
                );
                console.log('✅ Routines, timings, stats & history synced to Firestore');
            } catch (error) {
                console.error('Error saving routines to Firestore:', error);
                showToast('Routines saved locally, but failed to sync to cloud', 'warning');
            }
        }

        // Save timings to local storage
        StorageManager.save('routineTimings', this.routineTimings);

        // Update dashboard stats if we're on the home screen
        if (window.app) {
            window.app.loadInventoryStats();
        }
    }

    /**
     * Setup routine tab switching
     */
    setupRoutineTabs() {
        const tabs = document.querySelectorAll('.routine-tab');

        tabs.forEach(tab => {
            tab.addEventListener('click', () => {
                const routineType = tab.dataset.routine;
                this.switchRoutine(routineType);
            });
        });
    }

    /**
     * Switch between morning and evening routines
     * @param {string} type - 'morning' or 'evening'
     * @param {boolean} force - Skip timing check (for initialization)
     */
    switchRoutine(type, force = false) {
        // Timing Check
        if (!force && this.currentRoutine !== type) {
            if (!this.isRoutineAvailable(type)) {
                const timings = this.routineTimings[type];
                console.log(`🚫 Switching to ${type} blocked. Window: ${timings.start} - ${timings.end}`);
                const tab = document.querySelector(`.routine-tab[data-routine="${type}"]`);
                const message = `Available at ${timings.start}`;
                if (tab) this.showTabNudge(tab, message);
                return;
            }
        }

        this.currentRoutine = type;

        // Update tab active state
        document.querySelectorAll('.routine-tab').forEach(t => t.classList.remove('active'));
        const activeTab = document.querySelector(`.routine-tab[data-routine="${type}"]`);
        if (activeTab) activeTab.classList.add('active');

        // Update builder active state
        document.querySelectorAll('.routine-builder').forEach(b => b.classList.remove('active'));
        const activeBuilder = document.getElementById(`${type}Routine`);
        if (activeBuilder) activeBuilder.classList.add('active');

        // Update layering guide for the selected routine
        this.updateLayeringGuide();

        AccessibilityManager.announceNavigation(`${type} routine`);
    }

    /**
     * Show a pulse nudge message under the tab subtitle
     */
    showTabNudge(tab, message) {
        // Check if message already exists to avoid duplicates
        if (tab.querySelector('.tab-nudge-message')) return;

        const subtitle = tab.querySelector('.routine-tab-subtitle');
        if (!subtitle) return;

        // Store original text
        const originalText = subtitle.textContent;

        // Temporarily change text and color
        subtitle.textContent = message;
        subtitle.classList.add('status-highlight');
        setTimeout(() => {
            subtitle.textContent = originalText;
            subtitle.classList.remove('status-highlight');
        }, 1500);
    }

    /**
     * Update visual status of tabs based on current time
     */
    updateTabStatus() {
        const morningAvailable = this.isRoutineAvailable('morning');
        const eveningAvailable = this.isRoutineAvailable('evening');

        const morningTab = document.querySelector('.routine-tab[data-routine="morning"]');
        const eveningTab = document.querySelector('.routine-tab[data-routine="evening"]');

        if (morningTab) {
            morningTab.classList.toggle('timing-restricted', !morningAvailable);
        }
        if (eveningTab) {
            eveningTab.classList.toggle('timing-restricted', !eveningAvailable);
        }

        // Update big start buttons on the routine page
        const startMorningBtn = document.getElementById('startMorningRoutine');
        const startEveningBtn = document.getElementById('startEveningRoutine');

        if (startMorningBtn) {
            startMorningBtn.classList.toggle('btn-disabled-timing', !morningAvailable);
            startMorningBtn.onclick = (e) => {
                if (!morningAvailable) {
                    e.preventDefault();
                    if (morningTab) this.showTabNudge(morningTab, `Available at ${this.routineTimings.morning.start}`);
                } else {
                    this.startRoutine('morning');
                }
            };
        }

        if (startEveningBtn) {
            startEveningBtn.classList.toggle('btn-disabled-timing', !eveningAvailable);
            startEveningBtn.onclick = (e) => {
                if (!eveningAvailable) {
                    e.preventDefault();
                    if (eveningTab) this.showTabNudge(eveningTab, `Available at ${this.routineTimings.evening.start}`);
                } else {
                    this.startRoutine('evening');
                }
            };
        }

        // Ensure we are viewing the correct tab initially if possible
        const targetRoutine = morningAvailable ? 'morning' : 'evening';
        if (this.currentRoutine !== targetRoutine) {
            this.switchRoutine(targetRoutine, true); // Use force flag for initial auto-switch
        }

        // --- NEW PREMIUM SESSION VISUALS ---
        // Apply session classes for dynamic sizing animation
        const today = typeof getLocalDateString !== 'undefined' ? getLocalDateString() : new Date().toISOString().split('T')[0];
        const todayRoutines = StorageManager.load(`routines_${today}`, { morning: false, evening: false });

        if (morningTab && eveningTab) {
            // Reset classes first to allow the transition to re-trigger on every page visit
            morningTab.classList.remove('session-active', 'session-inactive');
            eveningTab.classList.remove('session-active', 'session-inactive');

            // Tiny delay to ensure the browser registers the "un-set" state before applying the new one
            // This creates that premium "breathing into place" effect every time the user enters the Routine page
            requestAnimationFrame(() => {
                setTimeout(() => {
                    if (morningAvailable) {
                        morningTab.classList.add('session-active');
                        eveningTab.classList.add('session-inactive');
                    } else if (eveningAvailable) {
                        eveningTab.classList.add('session-active');
                        morningTab.classList.add('session-inactive');
                    }
                }, 150); // Increased to 150ms for a more deliberate, calm start
            });
        }
    }

    /**
     * Check if a routine is available based on current time and user settings
     */
    isRoutineAvailable(type) {
        const timings = this.routineTimings[type];
        if (!timings) return true;

        const now = new Date();
        const currentTime = now.getHours() * 100 + now.getMinutes();

        const [startH, startM] = timings.start.split(':').map(Number);
        const [endH, endM] = timings.end.split(':').map(Number);

        const startTime = startH * 100 + startM;
        const endTime = endH * 100 + endM;

        // Handle windows that cross midnight (e.g., 22:00 to 02:00)
        if (startTime <= endTime) {
            return currentTime >= startTime && currentTime <= endTime;
        } else {
            return currentTime >= startTime || currentTime <= endTime;
        }
    }

    /**
     * Update routine start/end times
     */
    updateRoutineTiming(type, field, value) {
        if (!this.routineTimings[type]) return;

        console.log(`⏰ Updating ${type} routine ${field}: ${value}`);
        this.routineTimings[type][field] = value;

        // Save and refresh UI
        this.saveRoutines();
        this.syncTimingUI(); // Ensure inputs reflect state
        this.updateTabStatus();
        this.updateRoutineAvailability(); // React immediately to schedule change
    }

    /**
     * Force UI inputs to match internal timing state
     */
    syncTimingUI() {
        const morningStart = document.getElementById('morningStart');
        const morningEnd = document.getElementById('morningEnd');
        const eveningStart = document.getElementById('eveningStart');
        const eveningEnd = document.getElementById('eveningEnd');

        if (morningStart) morningStart.value = this.routineTimings.morning.start;
        if (morningEnd) morningEnd.value = this.routineTimings.morning.end;
        if (eveningStart) eveningStart.value = this.routineTimings.evening.start;
        if (eveningEnd) eveningEnd.value = this.routineTimings.evening.end;
    }

    /**
     * Check if routines are within their scheduled time window and update buttons
     */
    updateRoutineAvailability() {
        const now = new Date();
        const currentTotalMinutes = now.getHours() * 60 + now.getMinutes();

        ['morning', 'evening'].forEach(type => {
            const timing = this.routineTimings[type];
            if (!timing) return;

            const [startH, startM] = timing.start.split(':').map(Number);
            const [endH, endM] = timing.end.split(':').map(Number);

            const startTotal = startH * 60 + startM;
            const endTotal = endH * 60 + endM;

            let isAvailable = false;

            if (startTotal <= endTotal) {
                // Normal range (e.g., 08:00 to 20:00)
                isAvailable = currentTotalMinutes >= startTotal && currentTotalMinutes <= endTotal;
            } else {
                // Over-midnight range (e.g., 22:00 to 02:00)
                isAvailable = currentTotalMinutes >= startTotal || currentTotalMinutes <= endTotal;
            }

            // Update Start Button and Toggle
            const startBtnId = type === 'morning' ? 'startMorningRoutineRitual' : 'startEveningRoutineRitual';
            const toggleBtnId = type === 'morning' ? 'morningPlayToggle' : 'eveningPlayToggle';

            const startBtn = document.getElementById(startBtnId);
            const toggleBtn = document.getElementById(toggleBtnId);
            const wrapper = document.getElementById(type === 'morning' ? 'morningPlayWrapper' : 'eveningPlayWrapper');

            if (startBtn) {
                const today = typeof getLocalDateString === 'function' ? getLocalDateString() : new Date().toISOString().split('T')[0];
                const todayStatus = StorageManager.load(`routines_${today}`, { morning: false, evening: false });
                const isCompleted = todayStatus && todayStatus[type] === true;

                console.log(`[Ritual Debug] Checking ${type} completion for ${today}:`, isCompleted);

                if (isCompleted) {
                    // COMPLETED STATE (Priority #1)
                    startBtn.disabled = true;
                    startBtn.textContent = 'Completed';
                    startBtn.innerText = 'Completed'; 
                    startBtn.classList.add('btn-completed');
                    startBtn.classList.remove('btn-locked');
                    console.log(`[Ritual Status] ${type} is COMPLETED`);

                    if (toggleBtn) {
                        toggleBtn.disabled = false; // Still clickable/expandable as requested
                        toggleBtn.classList.remove('btn-locked');
                    }
                    if (wrapper) wrapper.classList.remove('ritual-locked');
                    startBtn.title = `You have completed your ${type} routine for today!`;
                } else if (isAvailable) {
                    // AVAILABLE STATE
                    startBtn.disabled = false;
                    startBtn.textContent = 'Start Routine';
                    startBtn.classList.remove('btn-locked', 'btn-completed');
                    if (toggleBtn) {
                        toggleBtn.disabled = false;
                        toggleBtn.classList.remove('btn-locked');
                    }
                    if (wrapper) wrapper.classList.remove('ritual-locked');
                    startBtn.title = `Start your ${type} ritual`;
                } else {
                    // LOCKED STATE (TIME-BASED)
                    startBtn.disabled = true;
                    startBtn.textContent = 'Start Routine';
                    startBtn.classList.add('btn-locked');
                    startBtn.classList.remove('btn-completed');
                    if (toggleBtn) {
                        toggleBtn.disabled = false; // Always expandable
                        toggleBtn.classList.add('btn-locked-icon'); // Distinct look for locked state
                    }
                    // Do NOT collapse if locked — allow inspection
                    if (wrapper) {
                        wrapper.classList.remove('ritual-locked');
                    }
                    startBtn.title = `Ritual unavailable. Scheduled from ${timing.start} to ${timing.end}`;
                }
            }
        });
    }



    /**
     * Setup add product buttons
     */
    setupAddProductButtons() {
        document.getElementById('addMorningProduct')?.addEventListener('click', () => {
            this.showAddProductModal('morning');
        });

        document.getElementById('addEveningProduct')?.addEventListener('click', () => {
            this.showAddProductModal('evening');
        });
    }

    /**
     * Setup layering guide toggle
     */
    setupLayeringGuideToggle() {
        const layeringGuide = document.querySelector('.layering-guide');
        const toggleHeader = document.getElementById('layeringGuideToggle');

        if (!layeringGuide || !toggleHeader) {
            console.warn('Layering guide elements not found');
            return;
        }

        // Load saved state from localStorage
        const isCollapsed = localStorage.getItem('layeringGuideCollapsed') === 'true';
        if (isCollapsed) {
            layeringGuide.classList.add('collapsed');
        }

        // Add click event listener to the entire header
        toggleHeader.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();

            layeringGuide.classList.toggle('collapsed');

            // Save state to localStorage
            const collapsed = layeringGuide.classList.contains('collapsed');
            localStorage.setItem('layeringGuideCollapsed', collapsed.toString());

            // Announce to screen reader
            const state = collapsed ? 'collapsed' : 'expanded';
            if (typeof AccessibilityManager !== 'undefined') {
                AccessibilityManager.announceNavigation(`Layering guide ${state}`);
            }

            console.log(`Layering guide ${state}`);
        });
    }

    /**
     * Show add product modal with available products from Digital Shelf
     */
    async showAddProductModal(routineType) {
        // Get products from Digital Shelf (Product Manager)
        const products = window.app?.productManager?.products || [];

        if (products.length === 0) {
            showToast('Add products to your Digital Shelf first', 'warning');
            return;
        }

        // Filter out products already in this routine
        const productsInRoutine = this.routines[routineType].map(step => step.productId);
        const availableProducts = products.filter(p => !productsInRoutine.includes(p.id));

        // Filter by routine type (morning/evening) if applicable
        const filteredProducts = availableProducts.filter(p => {
            // Sunscreen only in morning
            if (p.category === 'Sunscreen' && routineType === 'evening') return false;
            // You can add more routine-specific filters here
            return true;
        });

        if (filteredProducts.length === 0) {
            showToast('All your products are already in this routine', 'info');
            return;
        }

        // Show product selection modal
        this.showProductSelectionModal(routineType, filteredProducts);
    }

    /**
     * Show modal with available products to choose from
     */
    showProductSelectionModal(routineType, products) {
        // Create modal HTML
        const modalHTML = `
            <div class="modal-overlay" id="routineProductSelectionModal">
                <div class="modal" role="dialog" aria-labelledby="routineProductSelectionTitle">
                    <div class="modal-header">
                        <h3 class="modal-title" id="routineProductSelectionTitle">Add Product to ${routineType === 'morning' ? 'Morning' : 'Evening'} Routine</h3>
                        <button class="btn btn-icon" id="closeRoutineProductSelection" aria-label="Close">
                            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                                <line x1="18" y1="6" x2="6" y2="18"></line>
                                <line x1="6" y1="6" x2="18" y2="18"></line>
                            </svg>
                        </button>
                    </div>
                    <div class="modal-body">
                        <p style="margin-bottom: var(--space-md); color: var(--color-text-secondary);">
                            Select a product from your Digital Shelf
                        </p>
                        <div class="product-selection-grid">
                            ${products.map(product => `
                                <div class="product-selection-item" data-product-id="${product.id}">
                                    <div class="product-selection-image">
                                        ${product.photo
                ? `<img src="${product.photo}" alt="${product.name}">`
                : `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5">
                                                <path d="M6 2L3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4z"></path>
                                                <line x1="3" y1="6" x2="21" y2="6"></line>
                                            </svg>`
            }
                                    </div>
                                    <div class="product-selection-info">
                                        <div class="product-selection-name">${sanitizeHTML(product.name)}</div>
                                        <div class="product-selection-meta">
                                            ${product.brand ? `<span class="product-selection-brand">${sanitizeHTML(product.brand)}</span>` : ''}
                                            ${product.category ? `<span class="product-selection-category">${sanitizeHTML(this.getCategoryLabel(product.category))}</span>` : ''}
                                        </div>
                                    </div>
                                    <div class="product-selection-action">
                                        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5">
                                            <line x1="12" y1="5" x2="12" y2="19"></line>
                                            <line x1="5" y1="12" x2="19" y2="12"></line>
                                        </svg>
                                    </div>
                                </div>
                            `).join('')}
                        </div>
                    </div>
                </div>
            </div>
        `;

        // Inject modal into DOM
        const existingModal = document.getElementById('routineProductSelectionModal');
        if (existingModal) {
            existingModal.remove();
        }
        document.body.insertAdjacentHTML('beforeend', modalHTML);

        // Add event listeners
        const modal = document.getElementById('routineProductSelectionModal');
        const modalSheet = modal.querySelector('.modal');
        const closeBtn = document.getElementById('closeRoutineProductSelection');

        // Trigger active state on next frame for fluid animation
        requestAnimationFrame(() => {
            modal.classList.add('active');
        });

        // Safe elegant modal removal function with animation delay
        const closeModal = () => {
            modal.classList.remove('active');
            if (modalSheet) modalSheet.style.transform = '';
            setTimeout(() => {
                modal.remove();
            }, 400); // Wait for transition to complete
        };

        closeBtn.addEventListener('click', closeModal);

        modal.addEventListener('click', (e) => {
            if (e.target === modal) {
                closeModal();
            }
        });

        // Native iOS Drag-to-Dismiss Touch Interaction
        let startY = 0;
        let currentY = 0;
        let isDragging = false;

        const onTouchStart = (e) => {
            const target = e.target;
            
            // Check if touch starts on non-scrollable header, drag handle, or subtitle
            const isHeaderTouch = target.classList.contains('modal-header') || 
                                  target.classList.contains('modal-title') || 
                                  target.closest('.modal-header') !== null;
            const isModalBaseTouch = target === modalSheet; // Touch on drag handle pill area
            const isModalBodyPara = target.tagName.toLowerCase() === 'p' && target.closest('.modal-body');

            if ((isHeaderTouch || isModalBaseTouch || isModalBodyPara) && !target.closest('#closeRoutineProductSelection')) {
                isDragging = true;
                startY = e.touches[0].clientY;
                currentY = startY;
                modalSheet.style.transition = 'none';
            }
        };

        const onTouchMove = (e) => {
            if (!isDragging) return;
            
            currentY = e.touches[0].clientY;
            const deltaY = currentY - startY;
            
            if (deltaY > 0) {
                // Dragging down: follow finger
                modalSheet.style.transform = `translateY(${deltaY}px)`;
                
                // Proportionally fade out backdrop blur/opacity
                const maxDrag = window.innerHeight * 0.5;
                const opacityPercent = Math.max(0, 1 - (deltaY / maxDrag));
                modal.style.background = `rgba(0, 0, 0, ${opacityPercent * 0.4})`;
                modal.style.backdropFilter = `blur(${opacityPercent * 10}px)`;
                modal.style.webkitBackdropFilter = `blur(${opacityPercent * 10}px)`;
            } else {
                // Dragging up: apply rubber-band elastic resistance
                const resistanceY = deltaY * 0.15;
                modalSheet.style.transform = `translateY(${resistanceY}px)`;
            }
            
            if (e.cancelable) {
                e.preventDefault();
            }
        };

        const onTouchEnd = () => {
            if (!isDragging) return;
            isDragging = false;
            
            // Restore premium transitions
            modalSheet.style.transition = '';
            modal.style.transition = 'background-color 0.3s ease, backdrop-filter 0.3s ease, -webkit-backdrop-filter 0.3s ease';
            
            const deltaY = currentY - startY;
            
            if (deltaY > 120) {
                // Pulled down past threshold: close the sheet
                closeModal();
            } else {
                // Elastic bounce-back to top active state
                modalSheet.style.transform = '';
                modal.style.background = '';
                modal.style.backdropFilter = '';
                modal.style.webkitBackdropFilter = '';
                
                setTimeout(() => {
                    modal.style.transition = '';
                }, 300);
            }
        };

        modalSheet.addEventListener('touchstart', onTouchStart, { passive: false });
        modalSheet.addEventListener('touchmove', onTouchMove, { passive: false });
        modalSheet.addEventListener('touchend', onTouchEnd);
        modalSheet.addEventListener('touchcancel', onTouchEnd);

        // Add click listeners to product items
        document.querySelectorAll('.product-selection-item').forEach(item => {
            item.addEventListener('click', () => {
                const productId = parseInt(item.dataset.productId);
                const product = products.find(p => p.id === productId);
                if (product) {
                    // Layering check first (Part 58).
                    this.checkLayering(routineType, product).then(d => {
                        if (d.action === 'cancel') return;
                        this.addProductToRoutine(d.routine, product);
                        showToast(`Added ${product.name} to ${d.routine} routine`, 'success');
                        closeModal();
                    });
                }
            });
        });
    }

    /**
     * Add product to routine
     */
    addProductToRoutine(routineType, product) {
        // Check if product is already in this routine
        const isDuplicate = this.routines[routineType].some(step =>
            step.productId && step.productId === product.id
        );

        if (isDuplicate) {
            showToast(`${product.name} is already in your ${routineType} routine`, 'warning');
            return;
        }

        // Map Digital Shelf category to routine category
        const routineCategory = this.mapCategoryToRoutineCategory(product.category);
        const order = this.getCategoryOrder(routineCategory);
        // IMPORTANT: Use routineCategory for isActive check since that's what gets stored in step.category
        // IMPORTANT: Use robust check (Category + Ingredients/Name)
        const isActive = this.isProductActive(product, routineCategory);

        console.log(`➕ Adding product: ${product.name}`);
        console.log(`   Digital Shelf category: ${product.category} → Routine category: ${routineCategory}`);
        console.log(`   isActive: ${isActive}`);

        const step = {
            id: generateId(),
            productId: product.id, // Reference to product in Digital Shelf
            name: product.name,
            brand: product.brand || '',
            category: routineCategory,
            order: order,
            duration: 1,
            waitTime: this.getWaitTimeForCategory(routineCategory, isActive),
            isActive: isActive,
            instructions: this.getInstructionsForCategory(routineCategory),
            photo: product.photo || null
        };

        this.routines[routineType].push(step);
        this.sortRoutine(routineType);
        this.saveRoutines();
        this.renderRoutine(routineType);
    }

    /**
     * Map Digital Shelf category to Routine category
     */
    mapCategoryToRoutineCategory(category) {
        const categoryMap = {
            'Cleanser': 'cleanser',
            'Toner': 'toner',
            'Essence': 'essence',
            'Serum': 'serum-water-based', // Default to water-based
            'Moisturizer': 'moisturizer',
            'Sunscreen': 'spf',
            'Eye Cream': 'eye-cream',
            'Face Oil': 'serum-oil-based',
            'Treatment': 'treatment',
            'Exfoliator': 'exfoliator',  // ✅ Fixed: Exfoliators get their own category
            'Face Mask': 'serum-water-based',
            'Other': 'serum-water-based'
        };

        return categoryMap[category] || 'serum-water-based';
    }

    /**
     * Get order number for category
     */
    getCategoryOrder(category) {
        const orderMap = {
            'cleanser': 1,
            'exfoliator': 2,      // After cleansing
            'toner': 3,
            'essence': 3,
            'treatment': 4,       // After toner/essence
            'serum-water-based': 4,
            'serum-oil-based': 4,
            'eye-cream': 5,
            'moisturizer': 6,
            'oil': 7,
            'spf': 8
        };

        return orderMap[category] || 4;
    }

    /**
     * Check if product category typically contains active ingredients
     */
    isActiveIngredient(category) {
        // Check both Digital Shelf categories and routine categories
        const activeCategories = [
            'Serum',                // Digital Shelf
            'Treatment',            // Digital Shelf
            'Exfoliator',           // Digital Shelf
            'serum-water-based',    // Routine
            'serum-oil-based',      // Routine
            'treatment',            // Routine
            'exfoliator',           // Routine
            'essence',              // Routine
            'toner'                 // Routine
        ];
        return activeCategories.includes(category);
    }

    /**
     * More robust check for active products using category and keywords
     */
    isProductActive(productOrStep, category) {
        // 1. Check category first (always active categories)
        if (this.isActiveIngredient(category || productOrStep.category)) return true;

        // 2. Check name and ingredients for active keywords
        const name = (productOrStep.name || '').toLowerCase();
        const ingredients = (productOrStep.ingredients || '').toLowerCase();
        const combined = `${name} ${ingredients}`;

        // Keywords that define an "active" product even in non-active categories (like Cleansers)
        const activeKeywords = [
            'salicylic', 'bha', 'glycolic', 'lactic', 'aha', 'retinol', 'retinoid', 
            'vitamin c', 'ascorbic', 'niacinamide', 'benzoyl peroxide', 'azelaic',
            'mandelic', 'pha', 'tretinoin', 'adapalene'
        ];

        return activeKeywords.some(keyword => combined.includes(keyword));
    }

    /**
     * Get instructions for product category
     */
    getInstructionsForCategory(category) {
        const instructions = {
            'cleanser': 'Massage gently for 60 seconds, rinse with lukewarm water',
            'exfoliator': 'Apply to damp skin, massage gently, rinse thoroughly',
            'toner': 'Pat gently into skin, don\'t rub',
            'essence': 'Press into skin with palms',
            'treatment': 'Apply thin layer to affected areas, avoid eye area',
            'serum-water-based': 'Apply 2-3 drops, pat until absorbed',
            'serum-oil-based': 'Warm between palms, press into skin',
            'eye-cream': 'Tap gently around orbital bone',
            'moisturizer': 'Apply in upward motions',
            'oil': 'Warm between palms, press into skin',
            'spf': 'Apply liberally, reapply every 2 hours'
        };

        return instructions[category] || 'Apply as directed';
    }

    /**
     * Get wait time for product category (in minutes)
     */
    getWaitTimeForCategory(category, isActive) {
        // Products that typically need wait time
        const waitTimes = {
            // Digital Shelf categories
            'Exfoliator': 5,           // Chemical exfoliants need time to work
            'Treatment': 10,           // Treatments like retinol, acids
            'Serum': isActive ? 3 : 0, // Active serums need absorption time
            'Sunscreen': 15,           // SPF needs time to form protective film

            // Routine categories
            'exfoliator': 5,           // Chemical exfoliants
            'treatment': 10,           // Treatment actives
            'serum-water-based': isActive ? 3 : 0,
            'serum-oil-based': isActive ? 3 : 0,
            'spf': 15,                 // Sunscreen
            'essence': isActive ? 2 : 0,
            'toner': isActive ? 1 : 0
        };

        return waitTimes[category] || 0;
    }

    /**
     * Sort routine by layering order
     */
    sortRoutine(routineType) {
        this.routines[routineType].sort((a, b) => a.order - b.order);
    }

    /**
     * Render routine
     */
    renderRoutine(routineType) {
        console.log(`🎨 Rendering ${routineType} routine...`);
        const container = document.getElementById(`${routineType}Steps`);
        if (!container) {
            console.error(`❌ Container not found: ${routineType}Steps`);
            return;
        }

        const steps = this.routines[routineType];
        console.log(`📋 ${routineType} routine has ${steps.length} steps:`, steps);

        if (steps.length === 0) {
            container.innerHTML = `
        <div class="routine-steps-header">
            <h4 class="routine-column-title">Products</h4>
            <div class="header-actions-mini">
                <button class="btn-ritual guide-trigger-mini" onclick="window.routineManager.toggleFloatingGuide(event)">
                    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5">
                        <path d="M12 7a5 5 0 0 1 5 5c0 2-3 3.5-3 5s-1 2-2 2-2-.5-2-2 3-3 3-5 5-5-5-5z"></path>
                        <path d="M9 18h6"></path>
                        <path d="M10 22h4"></path>
                    </svg>
                </button>
                <button class="btn-ritual add-product-mini" onclick="window.routineManager.showAddProductModal('${routineType}')">
                    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3">
                        <line x1="12" y1="5" x2="12" y2="19"></line>
                        <line x1="5" y1="12" x2="19" y2="12"></line>
                    </svg>
                </button>
                <div class="floating-layering-guide" id="floatingGuide-${routineType}">
                    <div class="floating-guide-header">
                        <h5>Layering Guide</h5>
                        <button class="close-guide" onclick="window.routineManager.toggleFloatingGuide(event)" aria-label="Close Guide">
                            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5">
                                <line x1="18" y1="6" x2="6" y2="18"></line>
                                <line x1="6" y1="6" x2="18" y2="18"></line>
                            </svg>
                        </button>
                    </div>
                    <div class="floating-guide-body">
                         <p>Apply products from thinnest to thickest consistency.</p>
                         <div class="layering-order-dynamic"></div>
                    </div>
                </div>
            </div>
        </div>
        <div class="routine-empty">
          <div class="routine-empty-icon">✨</div>
          <h3>No products yet</h3>
          <p>Add your first product to get started with your ${routineType} routine</p>
        </div>
      `;
            this.updateSummary(routineType);
            return;
        }

        const productsHeader = `
            <div class="routine-steps-header">
                <h4 class="routine-column-title">Products</h4>
                <div class="header-actions-mini">
                    <button class="btn-ritual guide-trigger-mini" onclick="window.routineManager.toggleFloatingGuide(event)">
                        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5">
                            <path d="M12 7a5 5 0 0 1 5 5c0 2-3 3.5-3 5s-1 2-2 2-2-.5-2-2 3-3 3-5 5-5-5-5z"></path>
                            <path d="M9 18h6"></path>
                            <path d="M10 22h4"></path>
                        </svg>
                    </button>
                    <button class="btn-ritual add-product-mini" onclick="window.routineManager.showAddProductModal('${routineType}')">
                        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3">
                            <line x1="12" y1="5" x2="12" y2="19"></line>
                            <line x1="5" y1="12" x2="19" y2="12"></line>
                        </svg>
                    </button>
                    <div class="floating-layering-guide" id="floatingGuide-${routineType}">
                        <div class="floating-guide-header">
                            <h5>Layering Guide</h5>
                            <button class="close-guide" onclick="window.routineManager.toggleFloatingGuide(event)" aria-label="Close Guide">
                                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5">
                                    <line x1="18" y1="6" x2="6" y2="18"></line>
                                    <line x1="6" y1="6" x2="18" y2="18"></line>
                                </svg>
                            </button>
                        </div>
                        <div class="floating-guide-body">
                             <p>Apply products from thinnest to thickest consistency.</p>
                             <div class="layering-order-dynamic"></div>
                        </div>
                    </div>
                </div>
            </div>
        `;
        // Today's weather adjusts the routine (Part 57, EnvAdvice.adjustRoutine): notes on
        // existing steps, and steps added for today only. Nothing here is saved.
        const adj = (window.EnvAdvice && this.weather)
            ? window.EnvAdvice.adjustRoutine(steps, routineType, this.weather) : { notes: {}, added: [] };
        const addedAt = (pos) => adj.added.filter(a => a.position === pos).map(a => this.renderWeatherStep(a)).join('');
        container.innerHTML = productsHeader
            + addedAt('start')
            + steps.map((step, index) => this.renderStep(step, index + 1, routineType, adj.notes[step.id])).join('')
            + addedAt('end');
        console.log(`✅ Rendered ${steps.length} steps for ${routineType}`);

        // Setup drag and drop
        this.setupDragAndDrop(routineType);

        // Update summary
        this.updateSummary(routineType);

        // Update layering guide to show only categories in use
        this.updateLayeringGuide();
    }

    /**
     * Update layering guide to show only categories currently in routine
     */
    updateLayeringGuide() {
        const layeringOrders = document.querySelectorAll('.layering-order-dynamic');
        if (layeringOrders.length === 0) return;

        const routineType = this.currentRoutine;
        const routineSteps = this.routines[routineType] || [];

        // Get unique categories
        const allCategories = new Set();
        routineSteps.forEach(step => allCategories.add(step.category));

        let content = '';
        if (allCategories.size === 0) {
            content = '<p class="text-secondary" style="font-size: 13px; text-align: center;">Add products to see order</p>';
        } else {
            const categoriesByOrder = this.layeringReference.filter(cat => allCategories.has(cat.id));
            content = categoriesByOrder.map((cat, idx) => `
                <div class="layering-item">
                    <span class="layering-number">${idx + 1}</span>
                    <span class="layering-name">${cat.name}</span>
                </div>
            `).join('');
        }

        layeringOrders.forEach(container => {
            container.innerHTML = content;
        });
    }

    toggleFloatingGuide(event) {
        event.stopPropagation();
        const routineType = this.currentRoutine;
        const guide = document.getElementById(`floatingGuide-${routineType}`);
        if (!guide) return;

        const isVisible = guide.classList.contains('active');

        // Close all guides first
        document.querySelectorAll('.floating-layering-guide').forEach(g => g.classList.remove('active'));

        if (!isVisible) {
            guide.classList.add('active');
            this.updateLayeringGuide();

            // Add one-time listener to close on click outside
            const closeOnOutside = (e) => {
                if (!guide.contains(e.target)) {
                    guide.classList.remove('active');
                    document.removeEventListener('click', closeOnOutside);
                }
            };
            setTimeout(() => document.addEventListener('click', closeOnOutside), 10);
        }
    }

    /**
     * Render individual step
     */
    renderStep(step, number, routineType, weatherNotes) {
        const layeringTip = this.getLayeringTip(step.category);
        const weatherHTML = (weatherNotes || []).map(t =>
            `<div class="step-weather-note">🌦️ ${this.escapeText(t)}</div>`).join('');
        const brandInfo = step.brand ? `<span class="step-brand">${step.brand}</span>` : '';
        const waitTimeBadge = (step.waitTime && step.waitTime > 0)
            ? `<div class="step-wait-time">⏱️ Wait ${step.waitTime} min</div>`
            : '';

        // Live lookup for product photo
        const products = window.productManager ? window.productManager.products : [];
        const latestProduct = products.find(p => p.id === step.productId);
        const photoUrl = latestProduct ? latestProduct.photo : (step.photo || null);

        const photoHTML = photoUrl
            ? `<div class="step-product-image"><img src="${photoUrl}" alt="${step.name}"></div>`
            : `<div class="step-product-image">
                <svg class="placeholder-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5">
                    <path d="M6 2L3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4z"></path>
                    <line x1="3" y1="6" x2="21" y2="6"></line>
                </svg>
               </div>`;

        return `
      <div class="routine-step" data-step-id="${step.id}" data-routine="${routineType}">
        <span class="step-drag-handle">⋮⋮</span>
        ${photoHTML}
        <div class="step-content">
          <div class="step-product-name">${step.name} ${brandInfo}</div>
          <div class="step-product-type">${this.getCategoryLabel(step.category)}</div>
          ${step.instructions ? `<div class="step-instructions">${step.instructions}</div>` : ''}
          ${waitTimeBadge}
          ${layeringTip ? `<div class="step-layering-tip">💡 ${layeringTip}</div>` : ''}
          ${weatherHTML}
        </div>
        <div class="step-actions">
          <button class="btn btn-icon delete" onclick="routineManager.removeStep('${routineType}', '${step.id}')" aria-label="Remove step">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <polyline points="3 6 5 6 21 6"></polyline>
              <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path>
            </svg>
          </button>
        </div>
      </div>
    `;
    }

    /**
     * A step added for today's weather only (Part 57). Not a .routine-step, so it never
     * enters drag-to-reorder, the timer's step list, or the saved routine.
     */
    renderWeatherStep(a) {
        return `
      <div class="weather-step" data-weather-step="${a.id}">
        <div class="weather-step-icon">🌦️</div>
        <div class="step-content">
          <div class="weather-step-label">Added for today's weather</div>
          <div class="step-product-name">${this.escapeText(a.name)}</div>
          <div class="step-product-type">${this.getCategoryLabel(a.category)}</div>
          <div class="step-instructions">${this.escapeText(a.instructions)}</div>
        </div>
      </div>
    `;
    }

    escapeText(t) {
        return String(t).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    }

    /** Called with each new weather reading (main-app.js). Re-renders both routines. */
    applyWeather(data) {
        this.weather = data || null;
        if (!this.routines) return;            // routines not loaded yet: render picks it up later
        ['morning', 'evening'].forEach(t => { if (Array.isArray(this.routines[t])) this.renderRoutine(t); });
    }

    /**
     * Get category label
     */
    getCategoryLabel(category) {
        const labels = {
            'cleanser': 'Cleanser',
            'toner': 'Toner',
            'essence': 'Essence',
            'serum-water-based': 'Water-based Serum',
            'serum-oil-based': 'Oil-based Serum',
            'eye-cream': 'Eye Cream',
            'moisturizer': 'Moisturizer',
            'oil': 'Facial Oil',
            'spf': 'Sunscreen'
        };

        return labels[category] || category;
    }

    /**
     * Get layering tip for category
     */
    getLayeringTip(category) {
        const tips = {
            'serum-water-based': 'Apply before oil-based products',
            'serum-oil-based': 'Apply after water-based serums',
            'spf': 'Always apply as the last step in your morning routine',
            'eye-cream': 'Use ring finger for gentle application'
        };

        return tips[category] || null;
    }

    /**
     * Remove step from routine
     */
    removeStep(routineType, stepId) {
        // Capture product name before removing for a better notification
        const step = this.routines[routineType].find(s => s.id === stepId);
        const productName = step ? (step.name || 'Product') : 'Product';

        this.routines[routineType] = this.routines[routineType].filter(s => s.id !== stepId);
        this.saveRoutines();
        this.renderRoutine(routineType);
        showToast(`${productName} removed from routine`, 'success');
    }

    /**
     * Remove all instances of a product from all routines
     * (Called when a product is deleted from the Digital Shelf)
     */
    removeProductFromRoutines(productId) {
        let removedCount = 0;
        ['morning', 'evening'].forEach(type => {
            const initialCount = this.routines[type].length;
            this.routines[type] = this.routines[type].filter(step => String(step.productId) !== String(productId));
            if (this.routines[type].length < initialCount) {
                removedCount++;
                this.renderRoutine(type);
            }
        });

        if (removedCount > 0) {
            this.saveRoutines();
            console.log(`🧹 Cleaned up ${removedCount} routines containing product ${productId}`);
        }
    }

    /**
     * Setup drag and drop using SortableJS
     */
    setupDragAndDrop(routineType) {
        const container = document.getElementById(`${routineType}Steps`);
        if (!container) return;

        if (typeof Sortable === 'undefined') {
            console.warn('⚠️ SortableJS is not loaded globally.');
            return;
        }

        if (!this.sortables) {
            this.sortables = {};
        }

        if (this.sortables[routineType]) {
            this.sortables[routineType].destroy();
        }

        this.sortables[routineType] = new Sortable(container, {
            handle: '.step-drag-handle',
            delay: 300,
            delayOnTouchOnly: true,
            touchStartThreshold: 5,
            animation: 150,
            ghostClass: 'routine-step-dragging',
            chosenClass: 'routine-step-chosen',
            onChoose: (evt) => {
                if (navigator.vibrate) {
                    try {
                        navigator.vibrate(50);
                    } catch (err) {
                        console.warn('Vibration blocked or not supported:', err);
                    }
                }
            },
            onEnd: (evt) => {
                const domSteps = Array.from(container.querySelectorAll('.routine-step'));
                const newOrderIds = domSteps.map(el => el.getAttribute('data-step-id')).filter(Boolean);

                const routine = this.routines[routineType];
                const reorderedRoutine = [];

                newOrderIds.forEach((id, index) => {
                    const step = routine.find(s => s.id === id);
                    if (step) {
                        step.order = index + 1;
                        reorderedRoutine.push(step);
                    }
                });

                this.routines[routineType] = reorderedRoutine;

                this.saveRoutines();
                this.renderRoutine(routineType);

                showToast('Routine order updated', 'success');
            }
        });
    }

    /**
     * Update routine summary
     */
    updateSummary(routineType) {
        const steps = this.routines[routineType] || [];
        const stepCount = steps.length;
        const duration = steps.reduce((sum, step) => sum + (step.duration || 1), 0);
        const waitTime = steps.reduce((sum, step) => sum + (step.waitTime || 0), 0);

        // Synchronized Intelligence: Use the deep parser for the count
        let actives = 0;
        try {
            const activeList = this.analyzeRoutineIngredients(routineType);
            actives = activeList.length;
        } catch (e) {
            console.error('Error analyzing routine ingredients:', e);
        }

        const stepCountEl = document.getElementById(`${routineType}StepCount`);
        if (stepCountEl) stepCountEl.textContent = stepCount;

        const durationEl = document.getElementById(`${routineType}Duration`);
        if (durationEl) durationEl.textContent = `~${duration} min`;

        const waitTimeEl = document.getElementById(`${routineType}WaitTime`);
        if (waitTimeEl) waitTimeEl.textContent = waitTime > 0 ? `${waitTime} min` : '0 min';

        const activesEl = document.getElementById(`${routineType}Actives`);
        if (activesEl) activesEl.textContent = actives;

        // Update next routine countdown
        try {
            this.updateNextRoutineCountdown(routineType);
        } catch (e) {
            console.error('Error updating next routine countdown:', e);
        }
    }

    /**
     * Update next routine countdown
     */
    updateNextRoutineCountdown(routineType) {
        const countdownEl = document.getElementById(`${routineType}NextRoutine`);
        if (!countdownEl) return;

        const now = new Date();

        let nextRoutineTime;
        let nextRoutineName;

        // Get actual user-set timings from routineTimings
        const morningStartTime = this.routineTimings.morning.start.split(':').map(Number);
        const eveningStartTime = this.routineTimings.evening.start.split(':').map(Number);

        const currentMinutes = now.getHours() * 60 + now.getMinutes();
        const morningStartMinutes = morningStartTime[0] * 60 + morningStartTime[1];
        const eveningStartMinutes = eveningStartTime[0] * 60 + eveningStartTime[1];

        if (routineType === 'morning') {
            // After morning:
            // 1. If it's early morning (before today's morning routine starts), the next routine is today's morning
            if (currentMinutes < morningStartMinutes) {
                nextRoutineTime = new Date(now);
                nextRoutineTime.setHours(morningStartTime[0], morningStartTime[1], 0, 0);
                nextRoutineName = 'Morning Routine';
            }
            // 2. If it's already past the evening start time, set to tomorrow morning
            else if (currentMinutes >= eveningStartMinutes) {
                nextRoutineTime = new Date(now);
                nextRoutineTime.setDate(nextRoutineTime.getDate() + 1);
                nextRoutineTime.setHours(morningStartTime[0], morningStartTime[1], 0, 0);
                nextRoutineName = 'Morning Routine';
            }
            // 3. Otherwise, the next routine is today's evening routine
            else {
                nextRoutineTime = new Date(now);
                nextRoutineTime.setHours(eveningStartTime[0], eveningStartTime[1], 0, 0);
                nextRoutineName = 'Evening Routine';
            }
        } else {
            // After evening:
            // 1. If it's early morning (before today's morning routine starts), the next morning routine is today's morning
            if (currentMinutes < morningStartMinutes) {
                nextRoutineTime = new Date(now);
                nextRoutineTime.setHours(morningStartTime[0], morningStartTime[1], 0, 0);
                nextRoutineName = 'Morning Routine';
            }
            // 2. Otherwise, the next morning routine is tomorrow morning
            else {
                nextRoutineTime = new Date(now);
                nextRoutineTime.setDate(nextRoutineTime.getDate() + 1);
                nextRoutineTime.setHours(morningStartTime[0], morningStartTime[1], 0, 0);
                nextRoutineName = 'Morning Routine';
            }
        }

        const hoursUntil = Math.floor((nextRoutineTime - now) / (1000 * 60 * 60));
        const minutesUntil = Math.floor(((nextRoutineTime - now) % (1000 * 60 * 60)) / (1000 * 60));

        const countdownValue = countdownEl.querySelector('.countdown-value');
        if (countdownValue) {
            if (hoursUntil > 0) {
                countdownValue.textContent = `Next in ${hoursUntil}h ${minutesUntil}m`;
            } else {
                countdownValue.textContent = `Next in ${minutesUntil}m`;
            }
        }

        const countdownLabel = countdownEl.querySelector('.countdown-label');
        if (countdownLabel) {
            countdownLabel.textContent = nextRoutineName;
        }
    }

    /**
     * Toggle Advanced Active Ingredients Breakdown with Pagination
     */
    toggleActiveIngredientsBreakdown(routineType) {
        const routineContainer = document.getElementById(`${routineType}Routine`);
        const summaryContainer = routineContainer ? routineContainer.querySelector('.routine-summary') : null;
        const breakdown = document.getElementById(`${routineType}ActiveBreakdown`);
        const content = document.getElementById(`${routineType}ActiveContent`);
        const headerTitle = document.getElementById(`${routineType}SummaryTitle`);
        const headerActions = document.getElementById(`${routineType}SummaryActions`);

        if (!summaryContainer || !breakdown || !content) return;

        // Toggle info mode class for CSS transitions
        const isActivating = breakdown.classList.contains('collapsed');

        if (isActivating) {
            summaryContainer.classList.add('info-mode-active');
            breakdown.classList.remove('collapsed');

            // Update Header
            if (headerTitle) headerTitle.textContent = 'Active Ingredients';
            if (headerActions) {
                headerActions.innerHTML = `
                    <button class="close-intel-btn" onclick="routineManager.toggleActiveIngredientsBreakdown('${routineType}')" title="Close Breakdown">
                        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
                            <line x1="18" y1="6" x2="6" y2="18"></line>
                            <line x1="6" y1="6" x2="18" y2="18"></line>
                        </svg>
                    </button>
                `;
            }

            // Analyze ingredients
            const actives = this.analyzeRoutineIngredients(routineType);
            const conflicts = this.detectConflicts(actives, routineType);

            if (actives.length === 0) {
                content.innerHTML = `
                    <div class="no-actives-message" style="text-align: center; padding: 40px 20px;">
                        <div style="font-size: 3rem; margin-bottom: 15px;">🔍</div>
                        <h4 style="margin-bottom: 8px;">No High-Intensity Actives</h4>
                        <p style="color: var(--color-text-secondary); font-size: 0.9rem;">Your routine is perfectly gentle!</p>
                    </div>
                `;
                return;
            }

            // Generate Pagination & Controls
            let controlsHtml = `
                <div class="summary-info-controls">
                    <div class="summary-pagination">
                        ${actives.map((_, i) => `
                            <button class="pag-btn ${i === 0 ? 'active' : ''}" 
                                    onclick="routineManager.switchActiveIngredientCard('${routineType}', ${i})">
                                ${i + 1}
                            </button>
                        `).join('')}
                    </div>
                    ${conflicts.length > 0 ? `
                        <button class="btn-conflict-info" onclick="routineManager.switchActiveIngredientCard('${routineType}', 'conflicts')">
                            ⚠️ ${conflicts.length} CONFLICTS
                        </button>
                    ` : ''}
                </div>
            `;

            // Generate Cards
            let cardsHtml = '<div class="advanced-ingredient-list">';

            // 1. Conflict Card (hidden by default)
            if (conflicts.length > 0) {
                cardsHtml += `
                    <div class="intel-card conflict-view" id="${routineType}-card-conflicts">
                        <div class="summary-conflict-alert" style="margin: 0; border-radius: 20px;">
                            <div class="conflict-alert-title">Potential Ingredient Conflicts</div>
                            <div class="conflict-alert-items">
                                ${conflicts.map(c => `
                                    <div class="conflict-item">
                                        <strong>${c.ingredient1} + ${c.ingredient2}:</strong> ${c.reason}
                                        ${c.products ? `<div class="conflict-products">${this.escapeText(c.products[0])} + ${this.escapeText(c.products[1])}</div>` : ''}
                                        <div class="conflict-recommendation">💡 ${c.recommendation}</div>
                                    </div>
                                `).join('')}
                            </div>
                        </div>
                    </div>
                `;
            }

            // 2. Individual Ingredient Cards
            actives.forEach((active, index) => {
                const isHighIntensity = active.category === 'active' || active.category === 'exfoliant';
                const benefitChips = (active.benefits || [])
                    .map(b => `<span class="intel-chip chip-benefit">${b}</span>`)
                    .join('');
                const riskChips = (active.concerns || [])
                    .map(r => `<span class="intel-chip chip-risk">${r}</span>`)
                    .join('');

                cardsHtml += `
                    <div class="intel-card ${index === 0 ? 'active' : ''}" id="${routineType}-card-${index}">
                        <div class="intel-card-header">
                            <h4 class="intel-ingredient-title">
                                ${active.name}
                                ${isHighIntensity ? '<span class="priority-dot"></span>' : ''}
                            </h4>
                            <div class="intel-usage-badge">${active.usage || 'AM/PM'}</div>
                        </div>
                        
                        <div class="intel-found-section">
                            <span class="found-label">Detected in:</span> 
                            <span class="found-products">${active.foundIn.join(' & ')}</span>
                        </div>

                        <div class="intel-chip-row">
                            ${benefitChips}
                            ${riskChips}
                        </div>

                        <div class="intel-details-grid">
                            <div class="intel-detail-item">
                                <label>The Scientific Goal</label>
                                <p>${active.benefits ? active.benefits[0] : 'Skin improvement'}. Target frequency: ${active.frequency || 'Daily'}.</p>
                            </div>
                            <div class="intel-detail-item">
                                <label>Pro Usage Tip</label>
                                <p>${active.usage ? `Best in ${active.usage}. ` : ''}Avoid using if experiencing severe sensitivity.</p>
                            </div>
                        </div>
                    </div>
                `;
            });

            cardsHtml += '</div>';
            content.innerHTML = controlsHtml + cardsHtml;

        } else {
            summaryContainer.classList.remove('info-mode-active');
            breakdown.classList.add('collapsed');

            // Restore Header
            if (headerTitle) headerTitle.textContent = 'Routine Summary';
            if (headerActions) headerActions.innerHTML = '';
        }
    }

    /**
     * Switch shown ingredient card in pagination
     */
    switchActiveIngredientCard(routineType, targetIndex) {
        const content = document.getElementById(`${routineType}ActiveContent`);
        if (!content) return;

        // Update Buttons
        const btns = content.querySelectorAll('.pag-btn');
        const conflictBtn = content.querySelector('.btn-conflict-info');

        btns.forEach((btn, i) => {
            if (i === targetIndex) btn.classList.add('active');
            else btn.classList.remove('active');
        });

        if (conflictBtn) {
            if (targetIndex === 'conflicts') conflictBtn.classList.add('active');
            else conflictBtn.classList.remove('active');
        }

        // Update Cards
        const cards = content.querySelectorAll('.intel-card');
        cards.forEach(card => {
            card.classList.remove('active');
            if (card.id === `${routineType}-card-${targetIndex}`) {
                card.classList.add('active');
            }
        });
    }


    /**
     * Detect conflicts between active ingredients
     */
    detectConflicts(detectedActives, routineType) {
        // Conflicts need two DIFFERENT products in the routine (Part 58); actives formulated
        // together in one product are not layering. Rules and sources: data/ingredient-database.json.
        const steps = routineType ? (this.routines[routineType] || []) : [];
        return DigitalShelf.findConflicts(steps.map(st => this.stepProduct(st)), this.shelfDB()).map(h => ({
            ...h.rule,
            ingredient1: this.activeName(h.rule.ingredient1),
            ingredient2: this.activeName(h.rule.ingredient2),
            products: [h.a.product.name, h.b.product.name]
        }));
    }

    /**
     * Close active ingredients modal (legacy - kept for compatibility)
     */
    closeActiveIngredientsModal() {
        // This method is no longer used but kept for backward compatibility
        console.log('closeActiveIngredientsModal called - this is now handled by toggleActiveIngredientsBreakdown');
    }

    /**
     * Get ingredient name from category
     */
    getIngredientNameFromCategory(category) {
        const names = {
            'cleanser': 'Cleansing Agents',
            'exfoliator': 'Chemical Exfoliants',  // Routine category
            'toner': 'Toner Actives',
            'essence': 'Essence Complex',
            'treatment': 'Treatment Actives',     // Routine category
            'serum-water-based': 'Water-Based Serum Actives',
            'serum-oil-based': 'Oil-Based Serum Actives',
            'eye-cream': 'Eye Treatment Actives',
            'moisturizer': 'Moisturizing Actives',
            'oil': 'Facial Oil Blend',
            'spf': 'UV Protection Filters',
            'Serum': 'Active Serum Complex',      // Digital Shelf category
            'Treatment': 'Treatment Actives',     // Digital Shelf category
            'Exfoliator': 'Chemical Exfoliants',  // Digital Shelf category
            'Sunscreen': 'UV Filters'
        };
        return names[category] || category;
    }

    /**
     * Get estimated concentration for category
     */
    getEstimatedConcentration(category) {
        const concentrations = {
            'cleanser': 2,
            'toner': 3,
            'essence': 4,
            'serum-water-based': 5,
            'serum-oil-based': 5,
            'eye-cream': 3,
            'moisturizer': 2,
            'oil': 4,
            'spf': 15,
            'Serum': 5,
            'Treatment': 10,
            'Exfoliator': 8,
            'Sunscreen': 15
        };
        return concentrations[category] || 3;
    }

    /**
     * Check if concentration is too high
     */
    isConcentrationTooHigh(category, concentration) {
        const limits = {
            'cleanser': 5,
            'toner': 8,
            'essence': 10,
            'serum-water-based': 10,
            'serum-oil-based': 10,
            'eye-cream': 8,
            'moisturizer': 6,
            'oil': 10,
            'spf': 20,
            'Serum': 10,
            'Treatment': 15,
            'Exfoliator': 10,
            'Sunscreen': 20
        };
        return concentration > (limits[category] || 15);
    }

    /**
     * Get concentration warning
     */
    getConcentrationWarning(category) {
        const warnings = {
            'cleanser': 'Using multiple cleansers may strip your skin. One gentle cleanser is usually sufficient.',
            'toner': 'Layering multiple toners can be excessive. Choose one that addresses your main concern.',
            'essence': 'Multiple essences may be redundant. Focus on one high-quality essence.',
            'serum-water-based': 'Too many water-based serums can overwhelm your skin. Stick to 1-2 key serums.',
            'serum-oil-based': 'Layering multiple oils can feel heavy. One nourishing oil is typically enough.',
            'eye-cream': 'The eye area is delicate. One targeted eye cream is sufficient.',
            'moisturizer': 'Multiple moisturizers can clog pores. Choose one appropriate for your skin type.',
            'oil': 'Too many facial oils can be comedogenic. One well-formulated oil is best.',
            'spf': 'Layering multiple sunscreens may cause pilling. One broad-spectrum SPF 30+ is sufficient.',
            'Serum': 'Consider using only one active serum per routine to avoid irritation.',
            'Treatment': 'High concentrations of treatment actives can cause sensitivity. Consider alternating products.',
            'Exfoliator': 'Over-exfoliation can damage your skin barrier. Use exfoliants 2-3 times per week maximum.',
            'Sunscreen': 'While SPF is important, layering multiple sunscreens may cause pilling. One broad-spectrum SPF 30+ is sufficient.'
        };
        return warnings[category] || 'Consider reducing the number of products with this ingredient to avoid potential irritation.';
    }

    /**
     * Setup routine timer listeners
     */
    setupRoutineTimer() {
        const startMorning = document.getElementById('startMorningRoutine');
        const startEvening = document.getElementById('startEveningRoutine');
        const dashStartMorning = document.getElementById('startMorningBtn');
        const dashStartEvening = document.getElementById('startEveningBtn');
        const btnPause = document.getElementById('btnTimerPause');
        const btnStop = document.getElementById('btnTimerStop');
        const btnClose = document.getElementById('btnTimerClose');

        if (startMorning) {
            startMorning.onclick = () => this.startRoutine('morning');
        }
        if (startEvening) {
            startEvening.onclick = () => this.startRoutine('evening');
        }
        if (dashStartMorning) {
            dashStartMorning.onclick = () => this.startRoutine('morning');
        }
        if (dashStartEvening) {
            dashStartEvening.onclick = () => this.startRoutine('evening');
        }
        if (btnPause) {
            btnPause.onclick = () => this.togglePause();
        }
        if (btnStop) {
            btnStop.onclick = () => this.stopRoutine();
        }
        if (btnClose) {
            btnClose.onclick = () => this.stopRoutine();
        }
    }

    /**
     * Start the guided routine
     */
    startRoutine(routineType) {
        const steps = this.routines[routineType];
        if (!steps || steps.length === 0) {
            if (typeof showToast === 'function') {
                showToast('Add products to your routine before starting!', 'warning');
            } else {
                alert('Please add some products to your routine first!');
            }
            return;
        }

        this.currentTimerRoutine = routineType;
        this.currentTimerStepIndex = -1;
        this.isTimerPaused = false;
        this.isWaitTime = false;

        // Reset UI
        const overlay = document.getElementById('routineTimerOverlay');
        const preparation = document.getElementById('timerPreparation');
        const active = document.getElementById('timerActive');
        const complete = document.getElementById('timerComplete');

        overlay.classList.add('active');
        preparation.classList.remove('hidden');
        active.classList.add('hidden');
        complete.classList.add('hidden');

        // Start preparation countdown
        this.startPreparationCountdown();
    }

    /**
     * Start the 5-second preparation countdown
     */
    startPreparationCountdown() {
        let count = 5;
        const total = 5;
        const display = document.getElementById('preparationCountdown');
        const progress = document.getElementById('preparationCircleProgress');
        
        display.textContent = count;
        
        // Reset progress circle initially to 100% full
        if (progress) {
            const circumference = 2 * Math.PI * 90;
            progress.style.strokeDasharray = circumference;
            
            // Temporarily disable transitions to reset instantly
            progress.style.transition = 'none';
            progress.style.strokeDashoffset = 0; // full circle
            
            // Trigger reflow to apply the full circle immediately
            void progress.offsetWidth;
            
            // Wait a tiny timeout to guarantee WebKit applies the 0-offset state before animating
            setTimeout(() => {
                // Restore transition (synchronized with stylesheet transition)
                progress.style.transition = 'stroke-dashoffset 1s linear';
                
                // Set initial target offset for count 5 (80% remaining, i.e., 4/5)
                // This starts the transition immediately over the first second
                const initialTargetOffset = circumference - ((count - 1) / total) * circumference;
                progress.style.strokeDashoffset = initialTargetOffset;
            }, 20);
        }

        // Apply numberPop animation initially
        display.style.animation = 'none';
        void display.offsetWidth; // trigger reflow
        display.style.animation = 'numberPop 0.35s cubic-bezier(0.16, 1, 0.3, 1) both';

        if (this.timerInterval) clearInterval(this.timerInterval);

        this.timerInterval = setInterval(() => {
            if (this.isTimerPaused) return;

            count--;
            
            // Apply scale pop on count change for responsive feel
            display.style.animation = 'none';
            void display.offsetWidth; // trigger reflow
            display.style.animation = 'numberPop 0.35s cubic-bezier(0.16, 1, 0.3, 1) both';
            
            display.textContent = count > 0 ? count : 0;

            if (progress) {
                const circumference = 2 * Math.PI * 90;
                // Calculate based on (count - 1) to end 1 second late
                const remaining = count > 0 ? count - 1 : 0;
                const offset = circumference - (remaining / total) * circumference;
                progress.style.strokeDashoffset = offset;
            }

            if (count <= 0) {
                clearInterval(this.timerInterval);
                this.startNextStep();
            }
        }, 1000);
    }

    /**
     * Move to the next step in the routine
     */
    startNextStep() {
        this.currentTimerStepIndex++;
        const steps = this.routines[this.currentTimerRoutine];

        if (this.currentTimerStepIndex >= steps.length) {
            this.showCompletion();
            return;
        }

        const step = steps[this.currentTimerStepIndex];
        this.isWaitTime = false;

        // Update UI
        document.getElementById('timerPreparation').classList.add('hidden');
        document.getElementById('timerActive').classList.remove('hidden');
        document.getElementById('timerWaitNotice').classList.add('hidden');

        document.getElementById('timerStepNumber').textContent = `Step ${this.currentTimerStepIndex + 1}/${steps.length}`;
        document.getElementById('timerStepName').textContent = step.name;
        document.getElementById('timerStepInstructions').textContent = this.getInstructionsForCategory(step.category);

        // Set duration (default 60s for application, or use wait time if applicable)
        this.timerTotalTime = 60; // 60 seconds for application
        this.timerTimeLeft = this.timerTotalTime;

        // Highlight in background routine list
        this.highlightStep(this.currentTimerStepIndex);

        this.startTimer();
    }

    /**
     * Highlight the current step in the routine list
     */
    highlightStep(index) {
        const container = document.getElementById(`${this.currentTimerRoutine}Steps`);
        if (!container) return;

        const steps = container.querySelectorAll('.routine-step');
        steps.forEach((s, i) => {
            if (i === index) {
                s.classList.add('timer-active-step');
                s.scrollIntoView({ behavior: 'smooth', block: 'center' });
            } else {
                s.classList.remove('timer-active-step');
            }
        });
    }

    /**
     * Start the actual countdown timer
     */
    startTimer() {
        if (this.timerInterval) clearInterval(this.timerInterval);

        this.updateTimerUI();

        this.timerInterval = setInterval(() => {
            if (this.isTimerPaused) return;

            this.timerTimeLeft--;
            this.updateTimerUI();

            if (this.timerTimeLeft <= 0) {
                clearInterval(this.timerInterval);

                // If we just finished application, check if there's a wait time
                if (!this.isWaitTime) {
                    const step = this.routines[this.currentTimerRoutine][this.currentTimerStepIndex];
                    const waitTime = this.getWaitTimeForCategory(step.category, step.isActive);

                    if (waitTime > 0) {
                        this.startWaitTimer(waitTime);
                    } else {
                        this.startNextStep();
                    }
                } else {
                    this.startNextStep();
                }
            }
        }, 1000);
    }

    /**
     * Start the wait time timer
     */
    startWaitTimer(minutes) {
        this.isWaitTime = true;
        this.timerTotalTime = minutes * 60;
        this.timerTimeLeft = this.timerTotalTime;

        document.getElementById('timerWaitNotice').classList.remove('hidden');
        document.getElementById('timerWaitTime').textContent = `${minutes} min`;
        document.getElementById('timerStepInstructions').textContent = 'Waiting for absorption...';

        this.startTimer();
    }

    /**
     * Update the timer UI (circle and text)
     */
    updateTimerUI() {
        const minutes = Math.floor(this.timerTimeLeft / 60);
        const seconds = this.timerTimeLeft % 60;
        document.getElementById('timerTime').textContent = `${minutes}:${seconds.toString().padStart(2, '0')}`;

        // Update circle progress
        const progress = document.getElementById('timerCircleProgress');
        if (progress) {
            const circumference = 2 * Math.PI * 90;
            const offset = circumference - (this.timerTimeLeft / this.timerTotalTime) * circumference;
            progress.style.strokeDashoffset = offset;
        }
    }

    /**
     * Toggle pause/resume
     */
    togglePause() {
        this.isTimerPaused = !this.isTimerPaused;
        const btn = document.getElementById('btnTimerPause');

        if (this.isTimerPaused) {
            btn.innerHTML = `
                <svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor">
                    <polygon points="5 3 19 12 5 21 5 3"></polygon>
                </svg>
                Resume
            `;
            btn.classList.add('resuming');
        } else {
            btn.innerHTML = `
                <svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor">
                    <rect x="6" y="4" width="4" height="16"></rect>
                    <rect x="14" y="4" width="4" height="16"></rect>
                </svg>
                Pause
            `;
            btn.classList.remove('resuming');
        }
    }

    /**
     * Stop the routine completely
     */
    stopRoutine() {
        if (this.timerInterval) clearInterval(this.timerInterval);
        this.timerInterval = null;
        this.isTimerPaused = false;

        document.getElementById('routineTimerOverlay').classList.remove('active');

        // Reset progress circles to 100% full instantly to avoid transition glitches next time
        const prepProgress = document.getElementById('preparationCircleProgress');
        if (prepProgress) {
            prepProgress.style.transition = 'none';
            prepProgress.style.strokeDashoffset = 0;
        }
        const activeProgress = document.getElementById('timerCircleProgress');
        if (activeProgress) {
            activeProgress.style.transition = 'none';
            activeProgress.style.strokeDashoffset = 0;
        }

        // Remove highlighs
        if (this.currentTimerRoutine) {
            const container = document.getElementById(`${this.currentTimerRoutine}Steps`);
            if (container) {
                container.querySelectorAll('.routine-step').forEach(s => s.classList.remove('timer-active-step'));
            }
        }
    }

    /**
     * Show completion state
     */
    showCompletion() {
        if (this.timerInterval) clearInterval(this.timerInterval);

        document.getElementById('timerActive').classList.add('hidden');
        document.getElementById('timerComplete').classList.remove('hidden');

        // Reset progress circles to 100% full instantly to avoid transition glitches next time
        const prepProgress = document.getElementById('preparationCircleProgress');
        if (prepProgress) {
            prepProgress.style.transition = 'none';
            prepProgress.style.strokeDashoffset = 0;
        }
        const activeProgress = document.getElementById('timerCircleProgress');
        if (activeProgress) {
            activeProgress.style.transition = 'none';
            activeProgress.style.strokeDashoffset = 0;
        }

        // Log completion
        this.logRoutineCompletion(this.currentTimerRoutine);

        // Remove highlighting
        const container = document.getElementById(`${this.currentTimerRoutine}Steps`);
        if (container) {
            container.querySelectorAll('.routine-step').forEach(s => s.classList.remove('timer-active-step'));
        }
    }

    /**
     * Log routine completion to stats and history
     */
    logRoutineCompletion(type) {
        // 1. Update Morning/Evening counts
        const stats = StorageManager.load('routineStats', { morning: 0, evening: 0 });
        if (type === 'morning') stats.morning++;
        else if (type === 'evening') stats.evening++;
        StorageManager.save('routineStats', stats);

        // 2. Update daily routine status (for dashboard trend)
        const today = getLocalDateString();
        const dailyRoutines = StorageManager.load(`routines_${today}`, { morning: false, evening: false });
        dailyRoutines[type] = true;
        StorageManager.save(`routines_${today}`, dailyRoutines);

        // 3. Update routineHistory for streaks (if not already logged today)
        const history = StorageManager.load('routineHistory', []);
        if (!history.includes(today)) {
            history.push(today);
            StorageManager.save('routineHistory', history);
        }

        // 3b. Update type-specific history for cloud sync
        const typeHistory = StorageManager.load(`${type}History`, []);
        if (!typeHistory.includes(today)) {
            typeHistory.push(today);
            StorageManager.save(`${type}History`, typeHistory);
        }

        // 4. Update dashboard if available
        if (window.app) {
            if (typeof window.app.loadRoutineStatus === 'function') window.app.loadRoutineStatus();
            if (typeof window.app.loadHealthScore === 'function') window.app.loadHealthScore();
            if (typeof window.app.loadStreakData === 'function') window.app.loadStreakData();
        }

        // 5. Sync to cloud
        this.saveRoutines();

        // 6. Update ritual buttons on current page
        this.updateRoutineAvailability();

        console.log(`✅ ${type} routine logged. Stats:`, stats);
    }

    /**
     * Migrate legacy routineHistory data to routineStats
     * This ensures old completions are tallied in the new morning/evening breakdown
     */
    migrateLegacyRoutineHistory() {
        const stats = StorageManager.load('routineStats', null);
        const history = StorageManager.load('routineHistory', []);

        // Only migrate if stats are missing but history exists
        if (!stats && history.length > 0) {
            console.log('🔄 Migrating legacy routine history to stats...');

            // We'll split the history 50/50 as a reasonable estimate
            // since we don't know which were morning vs evening
            const morningCount = Math.ceil(history.length / 2);
            const eveningCount = Math.floor(history.length / 2);

            const newStats = {
                morning: morningCount,
                evening: eveningCount
            };

            StorageManager.save('routineStats', newStats);
            console.log(`✅ Migrated ${history.length} old routines: ${morningCount} Morning, ${eveningCount} Evening`);
        } else if (!stats) {
            // First time user or empty history
            StorageManager.save('routineStats', { morning: 0, evening: 0 });
        }
    }
}

// Export for use in other scripts
if (typeof window !== 'undefined') {
    window.RoutineManager = RoutineManager;
}
