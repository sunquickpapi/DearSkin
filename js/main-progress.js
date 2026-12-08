/**
 * Progress Manager
 * Handles skin progress tracking with photo uploads, face detection, and analysis
 */

class ProgressManager {
    constructor() {
        this.dbName = 'DearSkinProgressDB';
        this.dbVersion = 1;
        this.db = null;
        this.modelsLoaded = false;
        this.currentPhoto = null;

        // Comparison state
        this.compareMode = false;
        this.selectedEntries = []; // Array of entry IDs
        this.viewMode = StorageManager.load('progressViewMode', 'grid');

        this.init();
    }

    /**
     * Initialize the progress manager
     */
    async init() {
        await this.initDB();
        await this.loadFaceDetectionModels();
        this.watchDetector();
        this.setupEventListeners();
        this.renderProgressContent();
    }

    /**
     * Initialize IndexedDB for storing progress photos
     */
    async initDB() {
        return new Promise((resolve, reject) => {
            const request = indexedDB.open(this.dbName, this.dbVersion);

            request.onerror = () => reject(request.error);
            request.onsuccess = () => {
                this.db = request.result;
                resolve(this.db);
            };

            request.onupgradeneeded = (event) => {
                const db = event.target.result;

                // Create object store for progress entries
                if (!db.objectStoreNames.contains('progressEntries')) {
                    const store = db.createObjectStore('progressEntries', {
                        keyPath: 'id',
                        autoIncrement: true
                    });
                    store.createIndex('timestamp', 'timestamp', { unique: false });
                    store.createIndex('date', 'date', { unique: false });
                }
            };
        });
    }

    /**
     * Load face-api.js models for face detection
     */
    async loadFaceDetectionModels() {
        /*
         * Bundled first (Part 51c). Library and weights used to come from jsdelivr on
         * every launch, with no time limit: on a weak connection the camera's
         * "Loading face guide..." waited forever. They now ship with the app
         * (js/vendor/face-api-1.7.15.js, assets/face-models/ - the same 1.7.15 the CDN
         * served, so detection is unchanged); the CDN is only a fallback.
         * One shared promise, so the camera and init() never load twice in parallel.
         */
        if (this.modelsLoaded) return true;
        if (this._modelsPromise) return this._modelsPromise;
        const SOURCES = ['assets/face-models/',
                         'https://cdn.jsdelivr.net/npm/@vladmandic/face-api@1.7.15/model/'];
        const withTimeout = (p, ms) => Promise.race([p,
            new Promise((_, rej) => setTimeout(() => rej(new Error('timeout ' + ms + 'ms')), ms))]);
        this._modelsPromise = (async () => {
            if (typeof faceapi === 'undefined') {
                console.error('face-api library not loaded');
                return false;
            }
            for (const url of SOURCES) {
                try {
                    await withTimeout(Promise.all([
                        faceapi.nets.tinyFaceDetector.loadFromUri(url),
                        faceapi.nets.faceLandmark68Net.loadFromUri(url)]),
                        url.startsWith('http') ? 15000 : 8000);
                    this.modelsLoaded = true;
                    console.log('Face detection models loaded from ' + url);
                    return true;
                } catch (error) {
                    console.warn('Face models not loaded from ' + url + ':', error && error.message);
                }
            }
            this.modelsLoaded = false;
            return false;
        })();
        const ok = await this._modelsPromise;
        if (!ok) this._modelsPromise = null;   // allow a later retry
        return ok;
    }

    /*
     * GPU CONTEXT LOSS (Part 54). face-api runs on WebGL. When the app goes to the
     * background iOS can take the WebGL context away; afterwards every detection simply
     * never answers - no error, no result. Reproduced in Chromium with
     * WEBGL_lose_context: detection timed out, and rebuilding the backend + reloading
     * the weights brought it back. That is why the camera sat on "Loading face guide..."
     * (and "Analyzing photo..." could hang) on the next visit. So every detection goes
     * through detectGuarded(): check the context first, time-limit the call, rebuild
     * and retry once on a timeout.
     */
    detectorLost() {
        try {
            const b = faceapi.tf.backend();
            const gl = b && b.gpgpu && b.gpgpu.gl;
            return !!(gl && gl.isContextLost && gl.isContextLost());
        } catch (e) { return false; }
    }

    async resetFaceDetector(reason) {
        if (this._resetPromise) return this._resetPromise;
        this._resetPromise = (async () => {
            console.warn('[face] rebuilding detector: ' + reason);
            const tf = faceapi.tf;
            try {
                const name = tf.getBackend();
                const factory = tf.findBackendFactory(name);
                tf.removeBackend(name);                       // drops the dead context
                if (factory) tf.registerBackend(name, factory);
                if (!(factory && await tf.setBackend(name))) await tf.setBackend('cpu');
                await tf.ready();
            } catch (e) {
                console.warn('[face] backend rebuild failed, falling back to cpu', e);
                try { await tf.setBackend('cpu'); await tf.ready(); } catch (_) { /* nothing left */ }
            }
            // The weights lived in the old backend: load them again (bundled, fast).
            this.modelsLoaded = false; this._modelsPromise = null; this._detectWarm = false;
            const ok = await this.loadFaceDetectionModels();
            console.log('[face] detector rebuilt on ' + tf.getBackend() + (ok ? '' : ' - models FAILED'));
            return ok;
        })();
        try { return await this._resetPromise; } finally { this._resetPromise = null; }
    }

    /**
     * mode: 'all' (detectAllFaces + landmarks), 'single' (+ landmarks), 'box' (no landmarks).
     * Throws an Error with code 'DETECTOR' only when the detector cannot be brought back.
     */
    async detectGuarded(input, size, mode) {
        for (let attempt = 0; attempt < 2; attempt++) {
            if (this._resetPromise) await this._resetPromise;
            if (this.detectorLost()) await this.resetFaceDetector('GPU context lost');
            if (!this.modelsLoaded && !(await this.loadFaceDetectionModels())) break;
            const o = new faceapi.TinyFaceDetectorOptions({ inputSize: size });
            const task = mode === 'single' ? faceapi.detectSingleFace(input, o).withFaceLandmarks()
                       : mode === 'box' ? faceapi.detectSingleFace(input, o)
                       : faceapi.detectAllFaces(input, o).withFaceLandmarks();
            // The first detection after a (re)build compiles GPU shaders and is slow.
            const ms = this._detectWarm ? 5000 : 15000;
            let timer;
            const r = await Promise.race([
                Promise.resolve(task).then(v => ({ v })),
                new Promise(res => { timer = setTimeout(() => res({ timeout: true }), ms); })]);
            clearTimeout(timer);
            if (!r.timeout) { this._detectWarm = true; return r.v; }
            await this.resetFaceDetector('detection gave no answer in ' + ms + ' ms');
        }
        const e = new Error('face detector unavailable'); e.code = 'DETECTOR'; throw e;
    }

    /** Rebuild proactively when the app comes back with a dead context. */
    watchDetector() {
        if (this._watchingDetector) return;
        this._watchingDetector = true;
        document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'visible' && this.modelsLoaded && this.detectorLost())
                this.resetFaceDetector('GPU context lost while the app was in the background');
        });
    }

    /**
     * Setup event listeners
     */
    setupEventListeners() {
        // Will be set up when content is rendered
    }

    /**
     * Render the progress content
     */
    renderProgressContent() {
        const container = document.getElementById('progressContent');
        const headerActions = document.getElementById('progressHeaderActions');
        if (!container || !headerActions) return;

        // Render buttons to the header actions container
        headerActions.innerHTML = `
            <div class="header-actions-right" style="display: flex; align-items: center; gap: var(--space-md);">
                <!-- Compare Button -->
                <button class="expandable-fab btn-compare-progress" id="btnToggleCompare">
                    <div class="fab-icon">
                        <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5">
                            <rect x="3" y="3" width="18" height="18" rx="2" ry="2"></rect>
                            <line x1="12" y1="3" x2="12" y2="21"></line>
                        </svg>
                    </div>
                    <span class="fab-label">Compare Journey</span>
                </button>

                <!-- Camera FAB -->
                <button class="expandable-fab btn-log-progress" id="btnLogProgress">
                    <div class="fab-icon">
                        <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5">
                            <path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"></path>
                            <circle cx="12" cy="13" r="4"></circle>
                        </svg>
                    </div>
                    <span class="fab-label">Log Your Skin Progress</span>
                </button>

                <!-- Info Button -->
                <button class="btn-icon btn-info-progress" id="btnInfoProgress" title="Photo Instructions" style="width: 56px; height: 56px; border-radius: 50%; display: flex; align-items: center; justify-content: center; background: #3e2522; border: none; color: white; cursor: pointer; transition: all 0.3s ease; box-shadow: 0 8px 24px rgba(62, 37, 34, 0.2);">
                    <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
                        <circle cx="12" cy="12" r="10"></circle>
                        <line x1="12" y1="16" x2="12" y2="12"></line>
                        <line x1="12" y1="8" x2="12.01" y2="8"></line>
                    </svg>
                </button>
            </div>
        `;

        container.innerHTML = `
            <!-- Log Progress Modal Overlay -->
            <div id="logProgressModal" class="modal-overlay log-progress-modal">
                <div class="modal-content log-progress-card">
                    <div class="modal-header">
                        <h3 class="modal-title">Skin Progress Results</h3>
                        <button class="close-modal" id="closeLogProgressModal" aria-label="Close">
                            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5">
                                <line x1="18" y1="6" x2="6" y2="18"></line>
                                <line x1="6" y1="6" x2="18" y2="18"></line>
                            </svg>
                        </button>
                    </div>
                    <div class="modal-body">
                        <div class="analysis-main-layout">
                            <!-- Top: Photo & Status -->
                            <div class="analysis-photo-section">
                                <div class="photo-preview-container" id="progressPhotoPreview">
                                    <div class="photo-frame">
                                        <div class="photo-preview-wrapper" style="position: relative; display: inline-block; line-height: 0; max-width: 100%; border-radius: 16px; overflow: hidden; box-shadow: var(--shadow-md); margin: 0 auto;">
                                            <img id="progressPhotoPreviewImg" src="" alt="Progress photo preview" style="max-width: 100%; height: auto; display: block; border-radius: 16px; margin: 0 auto;">
                                            <canvas id="faceDetectionCanvas" style="position: absolute; top: 0; left: 0; width: 100%; height: 100%; pointer-events: none;"></canvas>
                                        </div>
                                        <div class="detection-status" id="detectionStatus">
                                            <div class="spinner"></div>
                                            <span>Analyzing photo...</span>
                                        </div>
                                        <!-- Colour anchor. Without one, ITA measures the room's
                                             lighting as much as the skin: across 20 photographs of
                                             one face it spanned 64 degrees, nearly five Chardon
                                             band widths. -->
                                        <div class="colour-ref-bar">
                                            <button type="button" class="btn-colour-ref" id="btnSetColourRef">
                                                <svg width="15" height="15" viewBox="0 0 24 24" fill="none"
                                                     stroke="currentColor" stroke-width="2" stroke-linejoin="round">
                                                    <rect x="3" y="3" width="18" height="18" rx="2"></rect>
                                                    <path d="M3 13h18"></path>
                                                </svg>
                                                <span id="colourRefLabel">Set colour reference</span>
                                            </button>
                                            <button type="button" class="btn-colour-ref ghost" id="btnClearColourRef">Clear</button>
                                        </div>
                                    </div>
                                </div>
                            </div>

                            <!-- Bottom: Analysis Results & Diary Journal -->
                            <div class="analysis-results-section">
                                <div class="analysis-results" id="analysisResults" style="display: none;">
                                    <h4 style="margin-top: 10px;">Analysis Results</h4>
                                    <div class="analysis-grid" id="analysisGrid"></div>

                                    <!-- Diary Journal Section -->
                                    <div class="progress-journal-section mt-4">
                                        <label for="progressNotes" class="form-label">Daily Journal (Optional)</label>
                                        <textarea id="progressNotes" class="form-input" rows="3" placeholder="How does your skin feel today? (e.g., 'Skin feels smooth and hydrated' or 'Stinging after cleanser')"></textarea>
                                        <p class="text-secondary text-xs mt-1">Include product names to track satisfaction.</p>
                                    </div>
                                </div>
                            </div>
                        </div>
                    </div>
                    <div class="modal-footer">
                        <button class="btn btn-secondary" id="removeProgressPhoto">
                            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                                <polyline points="3 6 5 6 21 6"></polyline>
                                <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path>
                            </svg>
                            Cancel
                        </button>
                        <button class="btn btn-primary" id="saveProgressPhoto" disabled style="min-width: 160px;">
                            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                                <polyline points="20 6 9 17 4 12"></polyline>
                            </svg>
                            Save Progress
                        </button>
                    </div>
                </div>
                <input type="file" id="progressPhotoInput" accept="image/*" style="display: none;">
            </div>
            


            <!-- Progress Timeline -->
            <div class="progress-timeline-section">
                <div class="timeline-header routine-steps-header">
                    <div class="routine-info-text">
                        <h3 class="routine-column-title">Your Progress<br class="mobile-break"> Journey</h3>
                        <p id="timelineFilterStatus">Showing all entries</p>
                    </div>
                    <div class="header-actions-mini timeline-controls">
                        <div class="filter-group">
                            <div class="custom-dropdown" id="timeFilterDropdown">
                                <div class="dropdown-trigger" id="timeFilterTrigger">
                                    <span id="currentTimeFilter">All Time</span>
                                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
                                        <polyline points="6 9 12 15 18 9"></polyline>
                                    </svg>
                                </div>
                                <div class="dropdown-menu" id="timeFilterMenu" style="display: none;">
                                    <div class="dropdown-item active" data-value="all">
                                        <span>All Time</span>
                                    </div>
                                    <div class="dropdown-item" data-value="week">
                                        <span>This Week</span>
                                    </div>
                                    <div class="dropdown-item" data-value="month">
                                        <span>This Month</span>
                                    </div>
                                </div>
                            </div>
                        </div>
                        <div class="view-mode-selector" id="viewModeSelector">
                            <button class="add-product-mini view-toggle-main" id="timelineViewBtn" title="Change View Layout" style="width: 38px; height: 38px;">
                                <div class="current-view-icon">
                                    ${this.viewMode === 'grid' ? `
                                        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                                            <rect x="3" y="3" width="7" height="7"></rect>
                                            <rect x="14" y="3" width="7" height="7"></rect>
                                            <rect x="14" y="14" width="7" height="7"></rect>
                                            <rect x="3" y="14" width="7" height="7"></rect>
                                        </svg>
                                    ` : this.viewMode === 'gallery' ? `
                                        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                                            <rect x="3" y="3" width="18" height="18" rx="2" ry="2"></rect>
                                            <circle cx="8.5" cy="8.5" r="1.5"></circle>
                                            <polyline points="21 15 16 10 5 21"></polyline>
                                        </svg>
                                    ` : `
                                        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                                            <line x1="8" y1="6" x2="21" y2="6"></line>
                                            <line x1="8" y1="12" x2="21" y2="12"></line>
                                            <line x1="8" y1="18" x2="21" y2="18"></line>
                                            <line x1="3" y1="6" x2="3.01" y2="6"></line>
                                            <line x1="3" y1="12" x2="3.01" y2="12"></line>
                                            <line x1="3" y1="18" x2="3.01" y2="18"></line>
                                        </svg>
                                    `}
                                </div>
                            </button>
                            <div class="view-options-menu" id="viewOptionsMenu">
                                 <button class="view-option-btn ${this.viewMode === 'grid' ? 'active' : ''}" data-view="grid" title="Grid View">
                                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                                        <rect x="3" y="3" width="7" height="7"></rect>
                                        <rect x="14" y="3" width="7" height="7"></rect>
                                        <rect x="14" y="14" width="7" height="7"></rect>
                                        <rect x="3" y="14" width="7" height="7"></rect>
                                    </svg>
                                </button>
                                <button class="view-option-btn ${this.viewMode === 'gallery' ? 'active' : ''}" data-view="gallery" title="Gallery View">
                                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                                        <rect x="3" y="3" width="18" height="18" rx="2" ry="2"></rect>
                                        <circle cx="8.5" cy="8.5" r="1.5"></circle>
                                        <polyline points="21 15 16 10 5 21"></polyline>
                                    </svg>
                                </button>
                                <button class="view-option-btn ${this.viewMode === 'list' ? 'active' : ''}" data-view="list" title="List View">
                                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                                        <line x1="8" y1="6" x2="21" y2="6"></line>
                                        <line x1="8" y1="12" x2="21" y2="12"></line>
                                        <line x1="8" y1="18" x2="21" y2="18"></line>
                                        <line x1="3" y1="6" x2="3.01" y2="6"></line>
                                        <line x1="3" y1="12" x2="3.01" y2="12"></line>
                                        <line x1="3" y1="18" x2="3.01" y2="18"></line>
                                    </svg>
                                </button>
                            </div>
                        </div>
                    </div>
                </div>
                <div class="progress-timeline" id="progressTimeline">
                    <div class="empty-state">
                        <div class="empty-state-icon">📊</div>
                        <h4>No progress photos yet</h4>
                        <p>Upload your first photo to start tracking your skin journey</p>
                    </div>
                </div>

                </div>
            </div>

            <!-- Floating Comparison Action - Moved outside masked section -->
            <div class="comparison-floating-action" id="compareActionContainer" style="display: none;">
                <button class="btn btn-primary btn-lg shadow-lg" id="btnExecuteCompare">
                    Compare Selected (2)
                </button>
                <button class="btn btn-ghost" id="btnCancelCompare">Cancel</button>
            </div>

            <!-- Comparison Modal -->
            <div id="comparisonModal" class="modal-overlay comparison-modal">
                <div class="modal-content comparison-modal-content">
                    <div class="modal-header">
                        <h3>Progress Comparison</h3>
                        <button class="close-modal" id="closeComparisonModal" aria-label="Close Comparison">
                            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                                <line x1="18" y1="6" x2="6" y2="18"></line>
                                <line x1="6" y1="6" x2="18" y2="18"></line>
                            </svg>
                        </button>
                    </div>
                    <div class="modal-body">
                        <!-- Slider Comparison -->
                        <div class="comparison-slider-container">
                            <div class="comparison-timeframe-badge" id="comparisonTimeframe" style="position: absolute; top: 20px; left: 20px; z-index: 20; margin-bottom: 0;">0 days of progress</div>
                            
                            <div class="comparison-slider-wrapper" id="comparisonSliderWrapper">
                                <div class="comparison-image before">
                                    <img id="comparisonImgBefore" src="" alt="Before">
                                    <div class="image-label">Before</div>
                                </div>
                                <div class="comparison-image after" id="comparisonAfterWrapper">
                                    <img id="comparisonImgAfter" src="" alt="After">
                                    <div class="image-label right">After</div>
                                </div>
                                <div class="comparison-handle" id="comparisonHandle">
                                    <div class="handle-circles">
                                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                                            <polyline points="15 18 9 12 15 6"></polyline>
                                            <polyline points="21 18 15 12 21 6"></polyline>
                                        </svg>
                                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                                            <polyline points="9 18 15 12 9 6"></polyline>
                                            <polyline points="3 18 9 12 3 6"></polyline>
                                        </svg>
                                    </div>
                                </div>
                            </div>
                        </div>

                        <!-- Stats Comparison -->
                        <div class="comparison-stats-section">
                            <div class="stats-header">
                                <h4>Metrics Breakdown</h4>
                            </div>
                            <div class="comparison-stats-grid" id="comparisonStatsGrid">
                                <!-- Dynamically populated -->
                            </div>
                        </div>
                    </div>
                    <div class="modal-footer">
                        <button class="btn btn-primary" id="closeComparisonFooter">Got it</button>
                    </div>
                </div>
            </div>

            <!-- Photo Instructions Card (overlay wrapper injected by JS onto body) -->
            <div id="photoInstructionsCard" class="instructions-card">
                <div class="instructions-content">
                    <div class="instructions-header">
                        <div class="inst-title-row">
                            <span class="inst-icon">📸</span>
                            <h4>Perfect Progress Photo</h4>
                        </div>
                        <button class="modal-close-btn" id="closeInstructions" aria-label="Close Instructions">&times;</button>
                    </div>
                    
                    <div class="animation-container">
                        <div class="face-guide-animation">
                            <img src="assets/images/face-guide-female.jpg" class="face-guide-img face-female" alt="Face Guide Female">
                            <img src="assets/images/face-guide-male.jpg" class="face-guide-img face-male" alt="Face Guide Male">
                            <div class="face-guide-oval"></div>
                            <div class="face-guide-eyes">
                                <span></span><span></span>
                            </div>
                            <div class="face-guide-scanning"></div>
                        </div>
                        <div class="animation-label">Center your face in the frame</div>
                    </div>
                    
                    <ul class="instructions-list">
                        <li><span class="list-bullet">☀️</span> <strong>Lighting:</strong> Use natural, indirect daylight</li>
                        <li><span class="list-bullet">😐</span> <strong>Expression:</strong> Keep a neutral facial expression</li>
                        <li><span class="list-bullet">📏</span> <strong>Angle:</strong> Hold camera at eye level</li>
                        <li><span class="list-bullet">🫧</span> <strong>Surface:</strong> Clean your skin before the photo</li>
                    </ul>
                    
                    <button class="btn btn-primary" id="gotItInstructions">Got it</button>
                </div>
            </div>
        `;

        // The modal is authored inside #progress-panel, which is a .tab-panel carrying
        // `animation: fadeIn`. While that animation runs the panel's opacity is below 1,
        // which makes it a stacking context -- and the modal's z-index of 30000 is then
        // scoped INSIDE it, so .app-nav (z-index 1000, but at body level) paints over the
        // modal and its backdrop. Measured in a real render of index.html: at t=0 the
        // element on top at the nav's centre is #home-tab, not the modal; by t=1500ms it
        // is the modal.
        //
        // No stylesheet can fix that from inside the panel -- a descendant cannot escape
        // an ancestor's stacking context -- so the overlay is moved to <body>, where its
        // z-index is compared against the nav's on equal terms. Moving a node carries its
        // listeners with it, so nothing about its behaviour changes.
        /*
         * renderProgressContent() runs on EVERY visit to the Progress tab, and it
         * replaces container.innerHTML -- which builds a fresh modal while the copy
         * portalled to <body> on the previous visit is still there. Two elements then
         * share the id, getElementById returns the one earliest in document order (the
         * stale orphan), and setupProgressEventListeners binds its handlers to a node
         * nobody can see. That is why "Set colour reference" did nothing: the button on
         * screen was the newest copy, and the listener was on the oldest.
         *
         * Reproduced: three visits left three #logProgressModal and three
         * #btnSetColourRef in the document, and a click on the visible one fired
         * nothing.
         *
         * So: take the fresh nodes from the container by position, drop every other
         * copy, and only then portal.
         */
        const portal = (id) => {
            const fresh = container.querySelector('#' + id) || document.getElementById(id);
            if (!fresh) return null;
            document.querySelectorAll('#' + id).forEach(el => { if (el !== fresh) el.remove(); });
            if (fresh.parentElement !== document.body) document.body.appendChild(fresh);
            return fresh;
        };
        portal('logProgressModal');
        portal('progressPhotoInput');   // the input belongs with the modal that uses it
        // Comparison popup: it was left inside the progress section, so the section's
        // stacking context trapped it — it drew under the page header and bottom nav,
        // with no full-screen backdrop. Portal it to <body> like every other popup.
        portal('comparisonModal');

        this.setupProgressEventListeners();
        this.loadProgressTimeline();
    }

    /**
     * Setup event listeners for progress section
     */
    setupProgressEventListeners() {
        const logBtn = document.getElementById('btnLogProgress');
        const fileInput = document.getElementById('progressPhotoInput');
        const removeBtn = document.getElementById('removeProgressPhoto');
        const saveBtn = document.getElementById('saveProgressPhoto');
        const timeFilter = document.getElementById('progressTimeFilter');
        const infoBtn = document.getElementById('btnInfoProgress');
        const instructionsCard = document.getElementById('photoInstructionsCard');
        const closeInst = document.getElementById('closeInstructions');
        const gotItBtn = document.getElementById('gotItInstructions');

        // Build a single overlay wrapper on body (same pattern as Score Breakdown modal).
        // The overlay IS the dark backdrop + centering container; the card lives inside it.
        let instructionsOverlay = document.getElementById('photoInstructionsOverlay');
        if (!instructionsOverlay) {
            instructionsOverlay = document.createElement('div');
            instructionsOverlay.id = 'photoInstructionsOverlay';
            document.body.appendChild(instructionsOverlay);
        }
        // Clear any stale cards from previous renders before adding the fresh one
        instructionsOverlay.innerHTML = '';
        if (instructionsCard) {
            instructionsOverlay.appendChild(instructionsCard);
        }
        // Remove stale standalone backdrop if present
        const staleBackdrop = document.getElementById('instructionsBackdrop');
        if (staleBackdrop) staleBackdrop.remove();

        const showInstructions = () => {
            instructionsOverlay.classList.add('active');
        };

        const hideInstructions = () => {
            instructionsOverlay.classList.remove('active');
        };

        // Toggle Instructions
        infoBtn?.addEventListener('click', (e) => {
            e.stopPropagation();
            if (instructionsOverlay.classList.contains('active')) {
                hideInstructions();
            } else {
                showInstructions();
            }
        });

        // Tap outside card (on overlay backdrop) closes
        instructionsOverlay.addEventListener('click', (e) => {
            if (e.target === instructionsOverlay) hideInstructions();
        });

        closeInst?.addEventListener('click', hideInstructions);

        gotItBtn?.addEventListener('click', () => {
            hideInstructions();
        });

        // Close Log Progress Modal
        const closeLogModal = document.getElementById('closeLogProgressModal');
        closeLogModal?.addEventListener('click', () => {
            const modal = document.getElementById('logProgressModal');
            if (modal) modal.classList.remove('active');
        });

        // Expandable FAB Logic - Log Button
        logBtn?.addEventListener('click', (e) => {
            if (!logBtn.classList.contains('expanded')) {
                e.stopPropagation();
                logBtn.classList.add('expanded');
                compareBtn?.classList.remove('expanded'); // Collapse other FAB
            } else {
                fileInput?.click();
            }
        });

        // Expandable FAB Logic - Compare Button
        const compareBtn = document.getElementById('btnToggleCompare');
        compareBtn?.addEventListener('click', (e) => {
            if (!compareBtn.classList.contains('expanded')) {
                e.stopPropagation();
                compareBtn.classList.add('expanded');
                logBtn?.classList.remove('expanded'); // Collapse other FAB
            } else {
                this.toggleCompareMode();
            }
        });

        // Click outside to collapse both
        document.addEventListener('click', (e) => {
            if (logBtn && !logBtn.contains(e.target)) {
                logBtn.classList.remove('expanded');
            }
            if (compareBtn && !compareBtn.contains(e.target)) {
                compareBtn.classList.remove('expanded');
            }
        });

        // Info button: opens the card's full explanation in place (Part 50). Was a toast,
        // which vanished before a paragraph could be read.
        document.getElementById('analysisGrid')?.addEventListener('click', (e) => {
            const btn = e.target.closest('.card-info-btn');
            if (!btn) return;
            const card = btn.closest('.analysis-card');
            const open = card.classList.toggle('expanded');
            btn.setAttribute('aria-expanded', open ? 'true' : 'false');
        });

        // File input change
        fileInput?.addEventListener('change', (e) => {
            if (e.target.files.length > 0) {
                this.handlePhotoUpload(e.target.files[0]);
            }
        });

        // Custom Dropdown Logic
        const dropdownTrigger = document.getElementById('timeFilterTrigger');
        const dropdownMenu = document.getElementById('timeFilterMenu');
        const currentLabel = document.getElementById('currentTimeFilter');
        const dropdownItems = dropdownMenu?.querySelectorAll('.dropdown-item');

        dropdownTrigger?.addEventListener('click', (e) => {
            e.stopPropagation();
            const isVisible = dropdownMenu.style.display === 'block';
            dropdownMenu.style.display = isVisible ? 'none' : 'block';
            dropdownTrigger.classList.toggle('active', !isVisible);
        });

        dropdownItems?.forEach(item => {
            item.addEventListener('click', () => {
                const value = item.dataset.value;
                const text = item.querySelector('span').textContent;
                
                // Update active state
                dropdownItems.forEach(i => i.classList.remove('active'));
                item.classList.add('active');
                
                // Update trigger
                if (currentLabel) currentLabel.textContent = text;
                dropdownMenu.style.display = 'none';
                dropdownTrigger.classList.remove('active');
                
                // Execute filter
                if (this.compareMode) this.toggleCompareMode();
                this.loadProgressTimeline(value);
            });
        });

        // Click outside to close dropdown
        document.addEventListener('click', (e) => {
            if (dropdownMenu && !dropdownTrigger.contains(e.target)) {
                dropdownMenu.style.display = 'none';
                dropdownTrigger.classList.remove('active');
            }
        });


        // Cancel Compare
        document.getElementById('btnCancelCompare')?.addEventListener('click', () => {
            this.toggleCompareMode();
        });

        // Execute Compare
        document.getElementById('btnExecuteCompare')?.addEventListener('click', () => {
            this.executeComparison();
        });

        // Modal Close listeners
        document.getElementById('closeComparisonModal')?.addEventListener('click', () => this.hideComparisonModal());
        document.getElementById('closeComparisonFooter')?.addEventListener('click', () => this.hideComparisonModal());

        // Toggle View Mode Selector (Vertical Expansion)
        const viewSelector = document.getElementById('viewModeSelector');
        const viewBtn = document.getElementById('timelineViewBtn');
        const viewOptions = document.getElementById('viewOptionsMenu');
        
        viewBtn?.addEventListener('click', (e) => {
            e.stopPropagation();
            viewSelector?.classList.toggle('expanded');
        });

        // Handle View Mode Selection
        viewOptions?.querySelectorAll('.view-option-btn').forEach(btn => {
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                const newView = btn.dataset.view;
                this.viewMode = newView;
                StorageManager.save('progressViewMode', this.viewMode);
                
                // Update Timeline Layout
                const timeline = document.getElementById('progressTimeline');
                if (timeline) {
                    timeline.className = `progress-timeline ${this.viewMode}-view`;
                }
                
                // Update Active State on Buttons
                viewOptions.querySelectorAll('.view-option-btn').forEach(b => b.classList.remove('active'));
                btn.classList.add('active');                const mainIconContainer = viewBtn.querySelector('.current-view-icon');
                if (mainIconContainer) {
                    mainIconContainer.innerHTML = btn.innerHTML;
                }
                
                // Collapse Menu
                viewSelector?.classList.remove('expanded');
                
                AccessibilityManager.announceNavigation(`Switched to ${this.viewMode} view`);
            });
        });

        // Gallery Expand Toggle
        document.getElementById('progressTimeline')?.addEventListener('click', (e) => {
            const expandBtn = e.target.closest('.btn-expand-gallery');
            if (expandBtn) {
                e.stopPropagation();
                const entry = expandBtn.closest('.timeline-entry');
                entry?.classList.toggle('gallery-expanded');
            }
        });

        // Click outside to collapse view selector
        document.addEventListener('click', () => {
            viewSelector?.classList.remove('expanded');
        });

        // Remove photo
        removeBtn?.addEventListener('click', () => this.removeCurrentPhoto());

        // Save photo
        saveBtn?.addEventListener('click', () => this.saveProgressEntry());

        /*
         * Tap the preview to say where the colour card is. A tap rather than a drag:
         * the card only has to be pinned once for a fixed shooting spot, and a fixed
         * 12%-of-width box around the tap is easier to hit than a drawn rectangle.
         * Stored as fractions of the frame so it survives any resolution change.
         */
        const previewImg = document.getElementById('progressPhotoPreviewImg');
        const setRefBtn = document.getElementById('btnSetColourRef');
        const clearRefBtn = document.getElementById('btnClearColourRef');

        const paintRefBar = () => {
            const has = !!ProgressManager.getColourRef();
            const label = document.getElementById('colourRefLabel');
            if (label) label.textContent = this._pinningRef ? 'Tap the card in the photo'
                                        : has ? 'Colour reference set' : 'Set colour reference';
            setRefBtn?.classList.toggle('armed', !!this._pinningRef);
            setRefBtn?.classList.toggle('active', has && !this._pinningRef);
            if (clearRefBtn) clearRefBtn.style.display = has ? '' : 'none';
            if (previewImg) previewImg.style.cursor = this._pinningRef ? 'crosshair' : '';
        };
        this._paintRefBar = paintRefBar;
        paintRefBar();

        setRefBtn?.addEventListener('click', () => {
            this._pinningRef = !this._pinningRef;
            paintRefBar();
            if (this._pinningRef) {
                this.showToast('Tap the grey card in the photo to pin it.', 'info');
            }
        });

        clearRefBtn?.addEventListener('click', () => {
            ProgressManager.setColourRef(null);
            this._pinningRef = false;
            paintRefBar();
            this.showToast('Colour reference cleared.', 'info');
            if (this.currentPhoto) this.processPhoto(this.currentPhoto.imageData);
        });

        previewImg?.addEventListener('click', (ev) => {
            if (!this._pinningRef) return;
            const r = previewImg.getBoundingClientRect();
            const fx = (ev.clientX - r.left) / r.width, fy = (ev.clientY - r.top) / r.height;
            if (fx < 0 || fy < 0 || fx > 1 || fy > 1) return;
            const side = 0.12;
            const rect = { x: Math.max(0, Math.min(1 - side, fx - side / 2)),
                           y: Math.max(0, Math.min(1 - side, fy - side / 2)),
                           w: side, h: side };
            ProgressManager.setColourRef(rect);
            this._pinningRef = false;
            if (this._paintRefBar) this._paintRefBar();
            this.showToast('Colour reference set. Re-analysing.', 'success');
            if (this.currentPhoto) this.processPhoto(this.currentPhoto.imageData);
        });
    }

    /**
     * Expand the FAB first, then trigger the photo upload dialog
     * to ensure proper iOS action sheet anchoring.
     */
    openLogProgressFlow() {
        const logBtn = document.getElementById('btnLogProgress');
        const fileInput = document.getElementById('progressPhotoInput');
        
        if (!logBtn) {
            // Fallback to direct upload if the FAB button is not found
            fileInput?.click();
            return;
        }

        if (!logBtn.classList.contains('expanded')) {
            // Collapse other FAB if open
            const compareBtn = document.getElementById('btnToggleCompare');
            compareBtn?.classList.remove('expanded');
            
            // Expand the log button
            logBtn.classList.add('expanded');
            
            // Wait for the expand animation to finish, then click the input
            setTimeout(() => {
                const updatedFileInput = document.getElementById('progressPhotoInput');
                updatedFileInput?.click();
            }, 300);
        } else {
            fileInput?.click();
        }
    }

    /**
     * Programmatically trigger the photo upload dialog
     */
    triggerUpload() {
        this.openLogProgressFlow();
    }

    /**
     * Handle photo upload
     */
    async handlePhotoUpload(file) {
        // Validate file
        if (!file.type.startsWith('image/')) {
            this.showToast('Please upload an image file', 'error');
            return;
        }

        if (file.size > 10 * 1024 * 1024) {
            this.showToast('File size must be less than 10MB', 'error');
            return;
        }

        // Read file
        const reader = new FileReader();
        reader.onload = async (e) => {
            const imageData = e.target.result;
            await this.processPhoto(imageData);
        };
        reader.readAsDataURL(file);
    }

    /**
     * Process uploaded photo
     */
    async processPhoto(imageData) {
        const previewContainer = document.getElementById('progressPhotoPreview');
        const logBtn = document.getElementById('btnLogProgress');
        const previewImg = document.getElementById('progressPhotoPreviewImg');
        const detectionStatus = document.getElementById('detectionStatus');

        // Show modal
        const modal = document.getElementById('logProgressModal');
        if (modal) {
            modal.style.display = 'flex'; // Force flex display
            modal.classList.add('active');
        }
        
        if (logBtn) logBtn.style.display = 'none';
        previewContainer.style.display = 'block';
        detectionStatus.innerHTML = '<div class="spinner"></div><span>Analyzing photo...</span>';
        detectionStatus.className = 'detection-status analyzing';
        this.setSaveLocked(true);

        // Wait for the image to load (Part 51d). Handlers are attached BEFORE src is set,
        // an error resolves instead of hanging, and a time limit backs both up: the old
        // wait had only onload, so a photo that failed to decode left "Analyzing photo..."
        // up forever.
        const loaded = await new Promise(resolve => {
            let done = false;
            const fin = (ok) => { if (!done) { done = true; resolve(ok); } };
            previewImg.onload = () => fin(true);
            previewImg.onerror = () => fin(false);
            setTimeout(() => fin(previewImg.complete && previewImg.naturalWidth > 0), 20000);
            previewImg.src = imageData;
            if (previewImg.complete && previewImg.naturalWidth > 0) fin(true);
        });
        if (!loaded) {
            console.warn('[photo] preview failed to load', (imageData || '').length, 'chars');
            detectionStatus.innerHTML = '<span>Couldn\u2019t open this photo \u2014 please take it again.</span>';
            detectionStatus.className = 'detection-status error';
            this.setSaveLocked(true);
            this.currentPhoto = null;
            return;
        }

        // Detect face
        const faceDetection = await this.detectFace(previewImg);

        if (faceDetection) {
            detectionStatus.innerHTML = `
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                    <polyline points="20 6 9 17 4 12"></polyline>
                </svg>
                <span>Face detected! Ready to save</span>
            `;
            detectionStatus.className = 'detection-status success';
            // Full release, not just .disabled: a previously failed save may have left
            // inline opacity/pointer-events on the element.
            this.setSaveLocked(false);

            // Perform skin analysis using the dynamic face bounding box
            // Landmarks go with the box. They were already being computed (the detection
            // call asks for .withFaceLandmarks()) and used only to draw the overlay; the
            // analysis region is far steadier when sized from them. See ROI_FROM_LANDMARKS.
            const analysis = await this.analyzeSkin(previewImg, faceDetection.detection.box,
                                                    faceDetection.landmarks || null);
            this.displayAnalysis(analysis);

            // Store current photo data
            this.currentPhoto = {
                imageData,
                faceDetected: true,
                analysis
            };
        } else {
            detectionStatus.innerHTML = `
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                    <circle cx="12" cy="12" r="10"></circle>
                    <line x1="15" y1="9" x2="9" y2="15"></line>
                    <line x1="9" y1="9" x2="15" y2="15"></line>
                </svg>
                <span>${this._lastDetectError === 'DETECTOR'
                    ? 'The face check isn\u2019t ready \u2014 please try again in a moment.'
                    : 'No face detected. Please upload a clear face photo'}</span>
            `;
            detectionStatus.className = 'detection-status error';
            this.setSaveLocked(true);
            this.currentPhoto = null;
        }
    }

    /**
     * Remove the currently uploaded photo and reset the UI state
     */
    removeCurrentPhoto() {
        const previewContainer = document.getElementById('progressPhotoPreview');
        const logBtn = document.getElementById('btnLogProgress');
        const previewImg = document.getElementById('progressPhotoPreviewImg');
        const fileInput = document.getElementById('progressPhotoInput');
        const detectionStatus = document.getElementById('detectionStatus');
        const analysisResults = document.getElementById('analysisResults');

        // 1. Reset Internal State
        this.currentPhoto = null;
        if (fileInput) fileInput.value = ''; // CRITICAL: Allow selecting same file again

        // 2. Reset UI Visibility
        const uploadContainer = document.querySelector('.upload-compact-container');
        if (uploadContainer) uploadContainer.style.display = 'none';
        
        if (previewContainer) previewContainer.style.display = 'none';
        if (logBtn) logBtn.style.display = 'inline-flex';
        if (previewImg) previewImg.src = '';
        if (analysisResults) analysisResults.style.display = 'none';

        // 3. Clear Face Detection Canvas
        const canvas = document.getElementById('faceDetectionCanvas');
        if (canvas) {
            canvas.getContext('2d').clearRect(0, 0, canvas.width, canvas.height);
        }

        // 4. RESET BUTTON STATE (CRITICAL FIX)
        this.setSaveLocked(true);   // stays locked until a face is found again

        // 5. Reset Status
        if (detectionStatus) {
            detectionStatus.innerHTML = '';
            detectionStatus.className = 'detection-status';
        }

        console.log('🧹 Progress UI reset complete. Ready for next entry.');
    }

    /**
     * Detect face in image using face-api.js
     */
    async detectFace(imgElement) {
        if (!this.modelsLoaded) {
            console.warn('Face detection models not loaded');
            return false;
        }

        try {
            // Try each size in turn and stop at the first that finds anything. Passing
            // inputSize 416 explicitly is identical to the old no-argument call, so a
            // frame that already detected is untouched: same size, same box, same ROI.
            let detections = [];
            let usedInputSize = null;
            for (const size of this.constructor.DETECT_SIZES) {
                detections = await this.detectGuarded(imgElement, size, 'all');
                if (detections.length) { usedInputSize = size; break; }
            }
            if (usedInputSize !== null && usedInputSize !== this.constructor.DETECT_SIZES[0]) {
                console.log(`[face] no detection at ${this.constructor.DETECT_SIZES[0]}px; `
                          + `found one at ${usedInputSize}px`);
            }
            // Read by analyzeSkin() on the very next line of the capture flow, so the
            // size recorded with the entry is the one that produced its box.
            this._lastDetectInputSize = usedInputSize;

            // Draw detections on canvas using natural image dimensions for 100% perfect, non-stretched alignment
            const canvas = document.getElementById('faceDetectionCanvas');
            const displaySize = {
                width: imgElement.naturalWidth || imgElement.width || 300,
                height: imgElement.naturalHeight || imgElement.height || 150
            };

            faceapi.matchDimensions(canvas, displaySize);
            const resizedDetections = faceapi.resizeResults(detections, displaySize);

            const ctx = canvas.getContext('2d');
            ctx.clearRect(0, 0, canvas.width, canvas.height);

            resizedDetections.forEach(det => {
                const box = det.detection.box;
                const landmarks = det.landmarks;

                // 1. Draw Apple Camera-style Autofocus Corner Brackets for Face Box
                ctx.strokeStyle = '#007AFF'; // Premium Apple Blue
                ctx.lineWidth = Math.max(2, Math.round(canvas.width / 350)); // Scale line width with image resolution
                ctx.lineCap = 'round';
                ctx.lineJoin = 'round';
                
                const x = box.x;
                const y = box.y;
                const w = box.width;
                const h = box.height;
                const L = Math.min(w, h) * 0.15; // Length of the autofocus brackets

                // Top-Left Bracket
                ctx.beginPath();
                ctx.moveTo(x + L, y);
                ctx.lineTo(x, y);
                ctx.lineTo(x, y + L);
                ctx.stroke();

                // Top-Right Bracket
                ctx.beginPath();
                ctx.moveTo(x + w - L, y);
                ctx.lineTo(x + w, y);
                ctx.lineTo(x + w, y + L);
                ctx.stroke();

                // Bottom-Left Bracket
                ctx.beginPath();
                ctx.moveTo(x + L, y + h);
                ctx.lineTo(x, y + h);
                ctx.lineTo(x, y + h - L);
                ctx.stroke();

                // Bottom-Right Bracket
                ctx.beginPath();
                ctx.moveTo(x + w - L, y + h);
                ctx.lineTo(x + w, y + h);
                ctx.lineTo(x + w, y + h - L);
                ctx.stroke();

                // 2. Draw a Premium "FACE DETECTED" capsule tag above the autofocus box
                const fontSize = Math.max(10, Math.round(canvas.width / 45));
                ctx.font = `600 ${fontSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif`;
                const tagText = "FACE DETECTED";
                const textWidth = ctx.measureText(tagText).width;
                const paddingH = fontSize * 0.8;
                const paddingV = fontSize * 0.45;
                const tagW = textWidth + paddingH * 2;
                const tagH = fontSize + paddingV * 2;
                const tagX = x + (w - tagW) / 2; // Center capsule horizontally above box
                const tagY = y - tagH - (fontSize * 0.4);

                // Check canvas bounds to safely draw the capsule tag
                if (tagY > 0) {
                    ctx.fillStyle = 'rgba(0, 122, 255, 0.9)'; // Sleek vibrant iOS blue
                    ctx.beginPath();
                    if (ctx.roundRect) {
                        ctx.roundRect(tagX, tagY, tagW, tagH, tagH / 2);
                    } else {
                        // Custom fallback for older engines
                        ctx.moveTo(tagX + tagH / 2, tagY);
                        ctx.arcTo(tagX + tagW, tagY, tagX + tagW, tagY + tagH, tagH / 2);
                        ctx.arcTo(tagX + tagW, tagY + tagH, tagX, tagY + tagH, tagH / 2);
                        ctx.arcTo(tagX, tagY + tagH, tagX, tagY, tagH / 2);
                        ctx.arcTo(tagX, tagY, tagX + tagW, tagY, tagH / 2);
                    }
                    ctx.fill();

                    // Modern tracking-spaced white text
                    ctx.fillStyle = '#FFFFFF';
                    ctx.textAlign = 'center';
                    ctx.textBaseline = 'middle';
                    ctx.fillText(tagText, tagX + tagW / 2, tagY + tagH / 2 + (fontSize * 0.05));
                }

                // 3. Draw face landmarks in a premium, high-tech glowing tech outline
                ctx.shadowColor = 'rgba(0, 240, 255, 0.4)';
                ctx.shadowBlur = Math.max(2, Math.round(canvas.width / 250));

                const drawFeatureLine = (points, close = false) => {
                    if (!points || points.length === 0) return;
                    ctx.beginPath();
                    ctx.moveTo(points[0].x, points[0].y);
                    for (let i = 1; i < points.length; i++) {
                        ctx.lineTo(points[i].x, points[i].y);
                    }
                    if (close) {
                        ctx.closePath();
                    }
                    ctx.strokeStyle = 'rgba(0, 240, 255, 0.6)'; // Beautiful glow-cyan outline
                    ctx.lineWidth = Math.max(1.5, Math.round(canvas.width / 550));
                    ctx.stroke();
                };

                // Retrieve key feature coordinates
                const jaw = landmarks.getJawOutline();
                const leftBrow = landmarks.getLeftEyeBrow();
                const rightBrow = landmarks.getRightEyeBrow();
                const nose = landmarks.getNose();
                const leftEye = landmarks.getLeftEye();
                const rightEye = landmarks.getRightEye();
                const mouth = landmarks.getMouth();

                // Draw connecting paths
                drawFeatureLine(jaw, false);
                drawFeatureLine(leftBrow, false);
                drawFeatureLine(rightBrow, false);
                drawFeatureLine(nose, false);
                drawFeatureLine(leftEye, true);
                drawFeatureLine(rightEye, true);
                drawFeatureLine(mouth, true);

                // Draw elegant, high-contrast shining white points at landmark coordinates
                ctx.fillStyle = '#FFFFFF';
                ctx.shadowColor = 'rgba(0, 240, 255, 0.8)';
                ctx.shadowBlur = Math.max(4, Math.round(canvas.width / 180));
                
                const dotRadius = Math.max(1.5, Math.round(canvas.width / 380));
                const allPoints = landmarks.positions;
                
                allPoints.forEach(pt => {
                    ctx.beginPath();
                    ctx.arc(pt.x, pt.y, dotRadius, 0, 2 * Math.PI);
                    ctx.fill();
                });

                // Cleanly reset shadow states
                ctx.shadowBlur = 0;
            });

            this._lastDetectError = null;
            return detections.length > 0 ? detections[0] : null;
        } catch (error) {
            console.error('Face detection error:', error);
            this._lastDetectError = error && error.code === 'DETECTOR' ? 'DETECTOR' : 'OTHER';
            return null;
        }
    }

    /**
     * Sampling scale for a given ROI, relative to a reference face width.
     *
     * REFERENCE_FACE_W is the ROI width, on the 600px analysis canvas, of the photos the
     * repeatability study was run on (Set A, 26 Sep). A face half that size gets a step
     * half as large, so the number of samples per unit of face stays constant.
     */
    /**
     * Repeatability of this pipeline: 10 photographs taken in one sitting, same spot,
     * same light, nothing changed, run through analyzeSkin(). These are the standard
     * deviations of the *measurement*, with no skin change at all. A difference smaller
     * than 2x these numbers is not evidence of anything.
     *
     * Measured 26 Sep 2026; spots and score re-measured 27 Sep after the spot detector
     * was replaced. Spot SD rose from 2.16 to 3.93 and that is the correct direction:
     * the detector now counts spots rather than facial edges, and real spots near the
     * contrast threshold flicker between frames in a way that eyebrows never did.
     */
    /*
     * METRIC_EVIDENCE -- what is actually known about each card, in one place.
     *
     * The six cards are not equals and the UI must stop presenting them as though they
     * were. Two distinct questions, kept separate here because they have different answers
     * for different metrics:
     *
     *   repeatability -- does the same skin give the same number twice?  (measured, Part 7)
     *   validity      -- does the number correspond to anything outside this app?
     *
     * Repeatability without validity is precisely the trap the old spot detector sat in:
     * SD 2.16 and precision 1.9%, i.e. precise and wrong. A metric can be perfectly
     * reproducible and measure nothing.
     *
     * `experimental: true`  -> no validity evidence at all. The card says so.
     * `severityCalibrated: false` -> the significant/moderate/minimal cut was invented
     *    from one person's data and carries no information. The card prints the measured
     *    repeat variation instead of a severity word, because that is a fact and the
     *    severity word is not.
     *
     * Do not add a card without adding a row here. If a metric later earns validity
     * evidence, change it here and the UI follows -- the display reads this table rather
     * than hard-coding its own opinion.
     */
    /*
     * COMPOSITE -- the single blended number the dashboard shows.
     *
     * WHAT IT IS NOT. It is not a grade, not a percentage of anything, and not comparable
     * between people. The weights below were chosen by hand and have never been checked
     * against any outside judgement of skin condition. Four of the five components carry
     * no validity evidence at all (see METRIC_EVIDENCE) and together they hold 75% of the
     * weight; the fifth, acne, rests on a validated detector but reaches the blend through
     * an invented monotone curve, 100/(1 + spots/22), whose shape is also a design choice.
     *
     * So: arbitrary weights over mostly unvalidated components, through an arbitrary
     * transform. The only defensible reading is as a WITHIN-PERSON TREND -- the same
     * arbitrary function applied to the same face on two dates, where the arbitrariness
     * is constant and cancels. Across people it means nothing.
     *
     * Skin tone is deliberately absent. A phototype is not better or worse, and folding
     * one into a quality score would be indefensible on its face.
     *
     * `sd` is the measured repeat variation (Part 7, n=10). `gate` is 2 x sd: a difference
     * smaller than this is not evidence of change, and nothing in the UI may describe a
     * movement below it as improvement or decline.
     *
     * This object is the ONLY definition of the weights. main-app.js reads them from here;
     * it previously carried its own copy, which could drift from this one silently.
     */
    /*
     * GATES -- the one place that decides whether a difference is evidence of change.
     *
     * Every gate is K x the measured repeat standard deviation from REPEATABILITY, so the
     * two cannot drift: re-measure repeatability and the gates follow. A difference below
     * the gate is not a small change, it is NO change that the instrument can see, and the
     * UI must say so rather than print a number the user will read as progress.
     *
     * WHY K IS 2*sqrt(2) AND NOT 2. REPEATABILITY holds the SD of a SINGLE reading, but
     * every comparison here differences TWO of them, and the difference of two independent
     * readings has SD = s*sqrt(2). A gate of 2s is therefore only 1.41 SDs of the
     * difference distribution and admits 15.7% of known-zero comparisons, not 5%:
     *
     *     P(|diff| >= k*s) = 2*(1 - Phi(k/sqrt(2)))
     *     k = 2.00 -> 15.7%      k = 2.83 -> 4.5%      k = 3.92 -> 0.6%
     *
     * Measured, not merely argued: across Set A (n=10, nothing changed but the shutter)
     * the observed range exceeded a 2s gate for EVERY metric -- spots 15.0 against 7.86,
     * ITA 3.8 against 2.24, pores 4.5 against 2.64, and the rest likewise.
     *
     * READ THAT CORRECTLY, THOUGH. A range is the worst of C(10,2)=45 comparisons, and the
     * expected range of 10 normal samples is about 3.08 SD, so a worst-pair test exceeds
     * any gate below ~3.1 SD most of the time BY CONSTRUCTION. It is evidence that 2s is
     * too narrow; it is not a test this gate must pass. At 2*sqrt(2) the range still
     * exceeds the gate for every metric, and that is expected: 45 pairs at 4.5% each means
     * about two leaks per set. What the gate controls is the rate for ONE comparison,
     * which is what the UI actually performs, and that is 4.5%.
     *
     * 2*sqrt(2) is the statistically correct reading of what '2 SD' was reaching for.
     *
     * Raising K makes the app quieter, not more accurate. It trades sensitivity to small
     * real changes for not crying progress at noise, which is the right trade for a tool
     * someone checks weekly.
     *
     * `higherIsBetter` is about direction only and never about whether to speak at all.
     * Counts (spots, clusters) improve downwards; scores improve upwards.
     *
     * `unit` is what the difference is expressed in. Note that `composite` is in POINTS,
     * not percent: it is a weighted blend on an arbitrary 0-100 scale and a percentage
     * CHANGE of it ("+2%") compounds one arbitrary quantity on top of another.
     *
     * ITA carries two gates because its repeatability depends on the light the photograph
     * was taken in. Use the one matching the capture, not the optimistic one.
     */
    static GATE_K = 2 * Math.SQRT2;   // 2.828; see above. Not 2.

    static GATES = {
        spots:        { sd: () => ProgressManager.REPEATABILITY.spots,        higherIsBetter: false, unit: 'spots' },
        ita:          { sd: () => ProgressManager.REPEATABILITY.ita,          higherIsBetter: null,  unit: "°" },
        itaPoorLight: { sd: () => ProgressManager.REPEATABILITY.itaPoorLight, higherIsBetter: null,  unit: "°" },
        redness:      { sd: () => ProgressManager.REPEATABILITY.redness,      higherIsBetter: true,  unit: 'points' },
        /*
         * Pores changed units and DIRECTION on 3 Oct 2026. It is now a density per cm2
         * where MORE is worse, not a 0-100 score where more is better. Leaving
         * higherIsBetter true would have labelled every real improvement a regression --
         * the sort of sign error that reads as a working feature.
         */
        pores:        { sd: () => ProgressManager.REPEATABILITY.pores,        higherIsBetter: false, unit: 'per cm\u00B2' },
        poreSize:     { sd: () => ProgressManager.REPEATABILITY.poreSize,     higherIsBetter: false, unit: '\u00B5m' },
        // texture removed 8 Oct 2026 (Part 49): no published reference confirmed it.
        composite:    { sd: () => ProgressManager.COMPOSITE.sd,               higherIsBetter: true,  unit: 'points' }
    };

    /**
     * Should the UI claim a change between two readings of the same metric?
     *
     * Returns { ok, significant, gate, diff, direction, text }.
     *   ok=false        -> the inputs cannot be differenced at all; say nothing.
     *   significant=false -> below the gate; `text` is the honest statement.
     *   direction       -> 'better' | 'worse' | 'changed' (for metrics with no good end).
     *
     * There is deliberately NO default gate. A metric absent from GATES returns ok=false
     * and warns, because an invented fallback is how an ungated metric slips through
     * looking gated -- which is exactly what happened to darkSpots, silently carrying a
     * made-up SD of 1.0 against its real 1.58.
     */
    /*
     * PORE_LIGHT -- what one-sided light does to the pore count, measured.
     *
     * Side light rakes across skin and casts a micro-shadow in every pit, which is
     * precisely what a band-pass detector is built to find. So a face lit from one side
     * genuinely HAS more detectable pore-shadows than the same face lit flatly. The
     * detector is not malfunctioning; it is answering a question that includes the lamp.
     *
     * Measured on the grey-card pilot (Part 37): one subject, four lighting conditions,
     * three frames each, both cheek patches placed from each frame's own landmarks.
     * Density against the capture gate's own cheek gap |L*(left) - L*(right)|:
     *
     *     slope +0.723 /cm2 per L* unit,  r = +0.944,  R^2 = 0.89,  n = 12
     *
     *     L3 cool indoor   gap  5-8   ->  19-23 /cm2
     *     L2 warm indoor   gap  9-10  ->  17-23
     *     L1 daylight      gap 24-26  ->  28-34
     *     L4 mixed         gap 25-26  ->  33-35
     *
     * Checked out of set against the positive-control session -- a different day and
     * 9.7 px/mm against the pilot's 6.9 -- where a gap of 31 predicts 37.1 and the three
     * frames measured 39.2, 41.1 and 43.4. The direction and rough size carry across.
     *
     * HOW IT IS USED, AND WHY NOT AS A REFUSAL. One gate width is 4.5 L* units of cheek
     * gap, and real captures run far above that: the positive-control frames sit at 31.
     * Refusing everything above 4.5 would reject almost every photograph the app actually
     * receives. But the metric's job is within-person CHANGE, and a bias that is equal in
     * both photographs cancels in the difference. What does not cancel is a CHANGE in the
     * lighting between them, so that is what the gate is widened by.
     *
     * Not a correction. Fitting 12 frames of one subject and then subtracting the fit
     * would be a model pretending to be a measurement; widening the gate only ever makes
     * the app claim less.
     */
    /*
     * REDNESS_LIGHT -- what one-sided light does to the erythema index, measured.
     *
     * Pilot set only: one session, one distance, four lighting conditions, twelve frames,
     * patches placed from each frame's own landmarks. The positive-control frames are a
     * different day AND a different distance, so pooling them would confound lighting with
     * resolution -- the error Part 37 made and had to withdraw figures for.
     *
     *     slope +0.337 points per L* unit of cheek gap,  r = +0.976,  n = 12
     *     range 72.5 - 80.0 across the four conditions = 7.5 points = 6.3 gate widths
     *
     * One gate width is 3.53 L* units of cheek gap. Used the same way as the pore and
     * texture terms: only a CHANGE in lighting between two photographs widens the gate,
     * because a bias equal in both cancels when they are differenced.
     */
    static REDNESS_LIGHT = { perCheekGapUnit: 0.337, r: 0.976, n: 12 };

    static PORE_LIGHT = {
        perCheekGapUnit: 0.723,   // /cm2 per L* unit of |cheek gap|
        r: 0.944, n: 12,
        // Size is far less exposed to the lamp than density is, which is a second reason
        // to prefer it and is independent of the expert-grade argument. Same 12 frames:
        //   density  r = +0.944, range 67% of its mean
        //   size     r = -0.535, range 13% of its mean
        sizePerCheekGapUnit: -1.03   // um per L* unit
    };

    /*
     * PORE_RESOLUTION -- what camera distance does, measured.
     *
     * The band-pass works in PIXELS, so the same physical pore is a different number of
     * pixels when the phone is nearer, and both readings move. Measured (Part 39) by
     * downscaling one real cheek patch, which destroys fine detail the way distance does
     * -- the argument CAPTURE's own distance sweep already uses:
     *
     *     density  +10.69 /cm2 per px/mm   r = +0.990
     *     size     -36.77 um   per px/mm   r = -0.995
     *
     * This is not a nuisance term, it is the explanation for an offset that looked like a
     * contradiction: the pilot session reads 459-519 um at 6.3-7.4 px/mm and the
     * positive-control session 336-350 um at 9.7, on the same face. The curve predicts
     * 434-474 um for the pilot. The sessions were never in disagreement; they were at
     * different distances.
     *
     * Used the same way as PORE_LIGHT: a difference that is equal in both photographs
     * cancels, so only a CHANGE in distance between them widens the gate. One subject,
     * one patch, so it is provisional -- but the mechanism is optics rather than biology,
     * which is why a measured slope is worth having at all here.
     */
    /*
     * TEXTURE was removed on 8 Oct 2026 (Part 49), as Dark Spots was on 3 Oct. v1 ran the
     * wrong way against the Allergan Skin Roughness Scale's graded images (Part 45); v2,
     * edge energy at a fixed physical scale, was not confirmed on the independent Cheek
     * Smoothness Scale (Part 47); no third texture-only scale with graded photographs
     * exists to try (Part 48). Its measurement record stays in the RUNBOOK and in
     * collected/texture_validation/; nothing here computes, gates or displays it.
     */
    static PORE_RESOLUTION = {
        densityPerPxPerMM: 10.69,
        sizePerPxPerMM: -36.77,
        n: 5, provisional: true
    };

    static gateDelta(metric, before, after, ctx) {
        const g = ProgressManager.GATES[metric];
        if (!g) {
            console.warn('[gate] no measured repeatability for "' + metric
                + '"; refusing to claim a change');
            return { ok: false, significant: false, gate: null, diff: null,
                     direction: null, text: 'Not comparable' };
        }
        const a = Number(before), b = Number(after);
        if (!isFinite(a) || !isFinite(b)) {
            return { ok: false, significant: false, gate: null, diff: null,
                     direction: null, text: 'Not comparable' };
        }
        /*
         * Two readings made by DIFFERENT METHODS are not differenced. Texture v1 and v2 are
         * on different scales entirely (Part 46), and a change across that boundary would
         * be the method changing, not the skin. A missing version is version 1.
         */
        if (ctx && (ctx.versionBefore !== undefined || ctx.versionAfter !== undefined)) {
            const v0 = (typeof ctx.versionBefore === 'number') ? ctx.versionBefore : 1;
            const v1 = (typeof ctx.versionAfter === 'number') ? ctx.versionAfter : 1;
            if (v0 !== v1) {
                return { ok: false, significant: false, gate: null, diff: null,
                         direction: null,
                         text: 'Not comparable \u2014 measured by a different method' };
            }
        }
        let gate = ProgressManager.GATE_K * g.sd();
        // Lighting that CHANGED between the two photographs does not cancel in the
        // difference, so the gate absorbs it. See PORE_LIGHT.
        let lightWiden = 0, distWiden = 0;
        if (metric === 'redness' && ctx) {
            const g0 = (typeof ctx.cheekGapBefore === 'number' && isFinite(ctx.cheekGapBefore))
                ? ctx.cheekGapBefore : NaN;
            const g1 = (typeof ctx.cheekGapAfter === 'number' && isFinite(ctx.cheekGapAfter))
                ? ctx.cheekGapAfter : NaN;
            if (isFinite(g0) && isFinite(g1)) {
                lightWiden = Math.abs(g1 - g0) * ProgressManager.REDNESS_LIGHT.perCheekGapUnit;
                gate += lightWiden;
            }
        }
        if ((metric === 'pores' || metric === 'poreSize') && ctx) {
            // Number(null) is 0 and isFinite(0) is true, so a missing figure would be read
            // as "perfectly flat light" or "same distance" and widen the gate by the OTHER
            // photo's whole value. The coercion trap gradeDistance() documents. Both ends
            // must be actual numbers.
            const num = (v) => (typeof v === 'number' && isFinite(v)) ? v : NaN;
            const L = ProgressManager.PORE_LIGHT, R = ProgressManager.PORE_RESOLUTION;
            const g0 = num(ctx.cheekGapBefore), g1 = num(ctx.cheekGapAfter);
            if (isFinite(g0) && isFinite(g1)) {
                lightWiden = Math.abs(g1 - g0) * Math.abs(
                    metric === 'pores' ? L.perCheekGapUnit : L.sizePerCheekGapUnit);
                gate += lightWiden;
            }
            const p0 = num(ctx.pxPerMMBefore), p1 = num(ctx.pxPerMMAfter);
            if (isFinite(p0) && isFinite(p1)) {
                distWiden = Math.abs(p1 - p0) * Math.abs(
                    metric === 'pores' ? R.densityPerPxPerMM : R.sizePerPxPerMM);
                gate += distWiden;
            }
        }
        const diff = b - a;
        const significant = Math.abs(diff) >= gate;
        const dp = gate < 1 ? 1 : (Number.isInteger(gate) ? 0 : 1);
        if (!significant) {
            return { ok: true, significant: false, gate: gate, diff: diff, direction: null,
                     lightWiden: lightWiden, distWiden: distWiden,
                     text: 'No measurable change (within ±' + gate.toFixed(dp)
                           + (g.unit === "°" ? g.unit : ' ' + g.unit)
                           + ((lightWiden > 0 || distWiden > 0)
                              ? ', widened for a change in '
                                + [lightWiden > 0 ? 'lighting' : null,
                                   distWiden > 0 ? 'camera distance' : null]
                                  .filter(Boolean).join(' and ')
                              : '') + ')' };
        }
        const direction = g.higherIsBetter === null ? 'changed'
            : ((diff > 0) === g.higherIsBetter ? 'better' : 'worse');
        const mag = Math.abs(diff);
        return {
            ok: true, significant: true, gate: gate, diff: diff, direction: direction,
            lightWiden: lightWiden, distWiden: distWiden,
            text: (diff > 0 ? '+' : '\u2212') + (Number.isInteger(mag) ? mag : mag.toFixed(1))
                  + (g.unit === "°" ? g.unit : ' ' + g.unit)
        };
    }

    static COMPOSITE = {
        /*
         * darkSpots removed 3 Oct 2026. Its detector measured the fraction of the face
         * below an absolute lightness threshold, not a count of spots (Part 34), and its
         * score was near-constant in consequence: 51.0-53.8 across twelve photographs,
         * 2.7 points of range out of 100. It held 20% of this blend and carried almost no
         * information through it -- it simply pulled every composite toward 51.
         *
         * The remaining four are renormalised to sum to 1.00 so the index keeps its 0-100
         * scale. Scores computed after this change are NOT comparable with scores computed
         * before it; `scoreVersion` below marks the boundary.
         */
        /*
         * texture removed 8 Oct 2026 (Part 49); the remaining three renormalised from
         * 0.25 / 0.3125 / 0.1875 by dividing by their sum, 0.75, so their RATIOS are
         * unchanged. scoreVersion 4 marks the boundary.
         *
         * sd is NOT the measured 1.26 any more: that was measured on the four-term blend.
         * Dropping a quiet term (texture, SD 0.42) and up-weighting the noisy one (acne,
         * ~4.7 score points per repeat) widens the blend. Propagating the per-component
         * repeat SDs through both weightings gives 1.47 -> 1.96, a ratio of 1.33; the
         * measured 1.26 x 1.33 = 1.68. PROVISIONAL -- scaled, not re-measured. The wider
         * figure is used because a gate set too wide only suppresses a claim.
         */
        weights: { redness: 0.25 / 0.75, acne: 0.3125 / 0.75, pores: 0.1875 / 0.75 },
        scoreVersion: 4,
        sd: 1.68,
        // 2*sqrt(2)*sd, matching GATE_K -- see the note above GATES for why not 2*sd.
        gate: +(2 * Math.SQRT2 * 1.68).toFixed(2),
        experimental: true,
        label: 'Composite Index',
        // Was "five measurements, four of which have no validity evidence" -- stale twice
        // over: Dark Spots left the blend on 3 Oct, and Part 44 gave redness and pores a
        // named reference. What has not changed is the WEIGHTS, which no source defines.
        note: 'A hand-weighted blend of three measurements \u2014 redness, acne and pores '
            + '\u2014 each resting on a published or measured reference. The weights '
            + 'themselves are a presentation choice, so this is useful only for comparing '
            + 'your own readings over time, not as a grade and not between people.'
    };

    /**
     * The blend, from COMPOSITE.weights.
     *
     * Renormalises over the components actually present. Previously a missing component
     * contributed zero, which silently DEPRESSED the index rather than omitting the term:
     * a photo whose pores could not be measured would have scored as though its pores were
     * terrible. Weighing only what was measured is the honest reading, and the caller can
     * see how much was measured from the second return field.
     */
    /** Can two stored analyses' composites be differenced? Missing version = 2. */
    static compositeComparable(a, b) {
        const v = (x) => (x && typeof x.scoreVersion === 'number') ? x.scoreVersion : 2;
        return !!a && !!b && v(a) === v(b);
    }

    static compositeScore(parts) {
        const w = ProgressManager.COMPOSITE.weights;
        let total = 0, used = 0;
        for (const k in w) {
            const v = parts && parts[k];
            if (typeof v === 'number' && isFinite(v)) { total += v * w[k]; used += w[k]; }
        }
        return used > 0 ? Math.round(total / used) : 0;
    }

    /** Fraction of the blend's weight that was actually measured, 0..1. */
    static compositeCoverage(parts) {
        const w = ProgressManager.COMPOSITE.weights;
        let used = 0, all = 0;
        for (const k in w) {
            all += w[k];
            const v = parts && parts[k];
            if (typeof v === 'number' && isFinite(v)) used += w[k];
        }
        return all > 0 ? used / all : 0;
    }

    /*
     * What each card is entitled to claim.
     *
     * `experimental` drives the badge, and it means ONE thing: there is no OUTSIDE
     * reference for this number. Until 3 Oct that was the same as `validity === null`,
     * and a test asserted the two were interchangeable. Pores broke the equivalence:
     * it now carries real validity evidence -- the detections land in the same places in
     * a second photograph, the density sits in the published range, recall against a
     * stamped ground truth is 97% -- and none of it comes from outside the system. That
     * is worth recording and it is NOT worth a clean badge, so `externalReference` is
     * stated on every row and the badge follows it rather than following emptiness.
     */
    static METRIC_EVIDENCE = {
        skinType: {
            repeatability: "±1.12° in even light, ±3.45° side-lit",
            validity: 'Chardon et al. (1991) band definition; colour correction validated to '
                    + 'under 1° residual from errors up to 54°',
            referenceBasis: 'Chardon et al. (1991) ITA phototype band definition',
            externalReference: true,      // Chardon et al.'s published band definition
            experimental: false,
            severityCalibrated: true      // the band IS the reading, not a severity cut
        },
        acne: {
            repeatability: "±3.93 spots",
            validity: 'detector scored against 224 human-marked spots: precision 14.2%, '
                    + 'recall 41.4%, reaching 63% of the human self-agreement ceiling',
            referenceBasis: '224 human-marked spots; detector precision and recall measured against them',
            externalReference: true,      // 224 human-marked spots
            experimental: false,
            severityCalibrated: false     // '> 15 significant' was never calibrated
        },
        redness: {
            repeatability: "±0.42",
            /*
             * Badge removed 8 Oct 2026 (Part 44) on the same footing as skinType: a
             * published standard defines the quantity and the implementation is verified
             * to compute it. skinType rests on Chardon's band definition; redness rests on
             * CIE L*a*b* a*, the standard colorimetric erythema parameter. Neither involves
             * an independent observer, and neither claims more than the standard defines.
             *
             * STILL NOT CLAIMED: the 0-100 mapping (a presentation choice) and any severity
             * band (severityCalibrated stays false). A reading taken without the grey
             * reference card is relative to that room's lighting, and the card says so.
             */
            referenceBasis: 'CIE L*a*b* a*, the standard colorimetric erythema parameter '
                          + '(Fullerton et al. 1996, European standardization guidelines)',
            validity: 'reads a*, the red–green axis of CIE L*a*b*, which is the standard '
                    + 'colorimetric measure of erythema (Fullerton et al. 1996, European '
                    + 'standardization guidelines). The Lab conversion is the verified code '
                    + 'that feeds Skin Type: a* matches the reference implementation to '
                    + '1.1e-13 across 30 images. With the grey reference card in frame the '
                    + 'photo is colour-anchored before a* is read. Against the published '
                    + 'log-ratio erythema index on the same pixels the two agree at Spearman '
                    + 'ρ = −0.91 (n=15), and this a*-based index is 3.4x the more '
                    + 'stable of the two across lighting. A discontinuity at a* = 15 was '
                    + 'removed (Part 41). Not claimed: the 0–100 mapping is a '
                    + 'presentation choice, there are no severity bands, and a reading taken '
                    + 'without the reference card is relative to that room’s lighting.',
            externalReference: true,      // the CIE a* standard, implementation verified
            experimental: false,
            severityCalibrated: false
        },
        pores: {
            // Rebuilt 3 Oct 2026 (Part 35). The figure below is PROVISIONAL: it is the
            // spread over the three baseline frames of the positive-control set, not a
            // Set A style ten-repeat measurement, and it is quoted in counts rather than
            // in the old score's units. Re-measure before any gate relies on it.
            // QUOTE THE NUMBER THE GATE USES, NOT A BETTER ONE. This read "±0.7% of
            // count" -- the spread over three frames at a FIXED patch -- while the gate
            // runs on REPEATABILITY.pores = 1.16 /cm², about ±2.3% at a typical reading.
            // A user told ±0.7% would reasonably expect a 1% move to mean something, and
            // the gate would silently suppress it. The card now states the gate's basis.
            repeatability: "±1.16 per cm² (provisional, extrapolated)",
            /*
             * Badge removed 8 Oct 2026 (Part 44). The reference is the published 6-grade
             * cheek pore chart of François et al. (2009, Fig. 1): the instrument their
             * 11-expert panel graded 150 participants against, reused by Flament et al.
             * (2015) with 12 experts. Run UNCHANGED on the chart's six reference images,
             * this detector's density orders them as the chart grades them: Spearman
             * rho = +0.943, exact p = 0.017, and 0.941-1.000 across all nine robustness
             * settings (collected/pore_validation/_work/chart_agreement.py).
             *
             * THE PRE-REGISTERED PRIMARY FAILED. It was pore WIDTH, rho = -0.886, the wrong
             * way: the chart's pores are 1-2 px, below the width measure's own ~2.5 px
             * floor, so the chart cannot test width. Width is a supporting figure and the
             * row says it is not chart-validated. A plain sharpness statistic also orders
             * the chart, so pore SPECIFICITY rests on the stamped-recall and recurrence
             * evidence, not on the chart, and the row says that too.
             */
            referenceBasis: 'the 6-grade cheek pore chart of François et al. (2009), '
                          + 'graded by an 11-expert panel: density orders its grades at '
                          + 'Spearman ρ = +0.94 (n=6, exact p=0.017)',
            validity: 'run unchanged on the six reference images of the published, '
                    + 'expert-validated pore chart (François et al. 2009, used by 11 experts '
                    + 'on 150 participants and again by 12 experts in Flament et al. 2015), '
                    + 'the pore density orders the grades as the chart does: Spearman '
                    + 'ρ = +0.94, exact p = 0.017, holding across every parameter '
                    + 'setting tried. The density also falls inside the published range '
                    + '(51–58/cm² here; ~60/cm² in François, 10–80/cm² '
                    + 'in Flament). That the features are pores rather than other fine '
                    + 'texture rests on 97% recall of a stamped 0.25mm pore and on 50% of '
                    + 'detections reappearing within 0.3mm in a second photo (17% by '
                    + 'chance) — a plain sharpness statistic orders the chart equally '
                    + 'well, so the chart alone does not show it. Pore WIDTH is not '
                    + 'chart-validated: the chart’s pores fall below the width '
                    + 'measure’s ~250µm floor, so width is a supporting figure '
                    + 'only. Not claimed: severity bands. Measured only at 6 px/mm or finer.',
            externalReference: true,      // François et al. (2009) reference chart
            experimental: false,
            severityCalibrated: false
        },
        // texture: row removed with the card on 8 Oct 2026 (Part 49).
    };

    /**
     * What an unmeasured card should say.
     *
     * THIS EXISTS BECAUSE THE APP WAS LYING. `unmeasured` is set in two unrelated places:
     * globally, when no face box was found at all, and by the pores card on its own when
     * a face WAS found but its own preconditions failed -- no eye landmarks, too far away
     * to resolve a pore, or no cheek patch that was mostly skin. Both renderers printed
     * the same hardcoded sentence, "No face was detected in this photo", over the top of
     * whichever reason the card had worked out. A user whose face was detected, whose
     * spots were counted and whose skin tone was read was told no face was detected.
     *
     * The card's own description wins whenever it has one. The global sentence is the
     * fallback, and it is only reached when nothing more specific was recorded.
     */
    static unmeasuredReason(data, unmeasured) {
        if (!unmeasured) return (data && data.description) || '';
        if (data && data.description) return data.description;
        return 'No face was detected in this photo, so this was not measured.';
    }

    /**
     * How a card should present itself, given what is known about it. Pure function of
     * its arguments so it can be tested without a DOM; the two render paths both call it
     * rather than each forming their own view of the evidence.
     */
    static evidenceDisplay(key, data, unmeasured) {
        const ev = ProgressManager.METRIC_EVIDENCE[key] || {};
        if (unmeasured) {
            return { severity: 'not measured', badge: null, note: null };
        }
        let severity;
        if (key === 'skinType') {
            severity = 'Type ' + (data && data.fst);
        } else if (ev.severityCalibrated === false && ev.repeatability) {
            // Replace an invented judgement with a measured fact.
            severity = 'repeats to ' + ev.repeatability;
        } else {
            severity = data && data.severity;
        }
        return {
            severity: severity,
            // true when the chip holds a measured repeat variation rather than a severity
            // word -- the stylesheet drops text-transform:capitalize for exactly these.
            measuredVariation: key !== 'skinType' && ev.severityCalibrated === false
                               && !!ev.repeatability,
            badge: ev.experimental ? 'experimental' : null,
            note: ev.experimental
                ? 'Repeatable but unvalidated: this number has not been checked against '
                  + 'any outside reference, so it shows change over time, not a level.'
                : null
        };
    }

    /*
     * PLAIN-LANGUAGE CARDS (Part 50). What a user needs at a glance: the value with its
     * real unit, ONE level, one or two short sentences, at most one short action. The
     * repeat variation, method, caveats and reference move behind the card's info button.
     *
     * The LEVEL shown is only what the evidence supports:
     *   skinType      -> its Chardon band (the band IS the reading)
     *   pores         -> position against the published cheek range (Flament et al. 2015)
     *   redness, acne -> change since the previous photo, through gateDelta. Neither has a
     *                    calibrated cut-off, so a "Low / Moderate / High" here would be an
     *                    invented judgement -- the thing METRIC_EVIDENCE exists to prevent.
     */
    static PORE_TYPICAL = { min: 10, max: 80 };     // per cm2, cheek; Flament et al. 2015

    static CAPTURE_TIPS = {
        'lit from one side': 'Lit from one side — face a window or use overhead light.',
        'too dark':          'Too dark — retake in brighter, even light.',
        'overexposed':       'Too bright — avoid direct light on your face.',
        'out of focus':      'A little blurry — hold still and retake.'
    };

    static simpleCard(key, analysis, prevAnalysis) {
        const data = analysis ? analysis[key] : null;
        const out = { value: '—', unit: '', level: null, tone: 'neutral',
                      sentence: '', alert: null, ok: null };
        if (!data || data.unmeasured) {
            out.level = 'Not measured'; out.tone = 'muted';
            out.sentence = 'Couldn’t measure this time — tap ⓘ to see why.';
            return out;
        }
        const num = (v) => (typeof v === 'number' && isFinite(v)) ? v : null;
        const prev = prevAnalysis ? prevAnalysis[key] : null;
        const prevOk = !!(prev && !prev.unmeasured);
        const ctx = {
            cheekGapBefore: prevAnalysis && prevAnalysis.skinType ? num(prevAnalysis.skinType.cheekGap) : null,
            cheekGapAfter:  analysis.skinType ? num(analysis.skinType.cheekGap) : null,
            pxPerMMBefore:  prevAnalysis && prevAnalysis.pores ? num(prevAnalysis.pores.pxPerMM) : null,
            pxPerMMAfter:   analysis.pores ? num(analysis.pores.pxPerMM) : null
        };
        const trend = (metric, a, b, better, worse) => {
            if (!prevOk) return { level: 'First reading', tone: 'neutral',
                                  said: 'Your starting point for future comparisons.' };
            const g = ProgressManager.gateDelta(metric, a, b, ctx);
            if (!g.ok) return { level: 'Not comparable', tone: 'muted',
                                said: 'Can’t be compared with your last photo.' };
            if (!g.significant) return { level: 'About the same', tone: 'neutral',
                                         said: 'No real change since your last photo.' };
            return g.direction === 'better'
                ? { level: better, tone: 'good', said: 'A real change since your last photo.' }
                : { level: worse,  tone: 'warn', said: 'A real change since your last photo.' };
        };
        if (key === 'skinType') {
            out.value = data.value || '—';
            out.level = data.fst ? 'Type ' + data.fst : null;
            out.sentence = data.borderline
                ? 'On the edge of the next band — retake in even light to confirm.'
                : 'Your skin tone category.';
            const tip = (data.issues || []).map(i => ProgressManager.CAPTURE_TIPS[i]).find(Boolean)
                || ((data.distanceIssues || []).length
                    ? 'Different distance from usual — hold the phone as you normally do.' : null);
            if (data.referenceUsed) out.ok = '✓ Colour-checked with your card';
            else if (/^Colour reference not usable/.test(data.referenceNote || ''))
                out.alert = 'Colour card not read — keep the whole box on the card.';
            if (tip) out.alert = tip;                     // a capture problem outranks the card
            return out;
        }
        if (key === 'redness') {
            const t = trend('redness', prev && prev.score, data.score, 'Less red', 'Redder');
            out.value = String(Math.round(data.score)); out.unit = '/ 100';
            out.level = t.level; out.tone = t.tone;
            out.sentence = 'Higher score means less redness. ' + t.said;
            return out;
        }
        if (key === 'acne') {
            const n = data.count || 0;
            const t = trend('spots', prev && prev.count, n, 'Fewer spots', 'More spots');
            out.value = String(n); out.unit = n === 1 ? 'spot' : 'spots';
            out.level = t.level; out.tone = t.tone;
            const kinds = (data.summary && data.summary !== 'none found')
                ? data.summary.replace(/darkly pigmented/g, 'dark').replace(/reddened/g, 'red') + '. '
                : (n ? '' : 'No spots found. ');
            out.sentence = kinds + t.said;
            return out;
        }
        if (key === 'pores') {
            const d = num(data.perCm2) !== null ? data.perCm2 : num(data.score);
            const R = ProgressManager.PORE_TYPICAL;
            out.value = d === null ? '—' : String(Math.round(d)); out.unit = 'per cm²';
            if (d !== null) {
                out.level = d < R.min ? 'Below typical' : d > R.max ? 'Above typical' : 'Typical range';
                out.tone  = d > R.max ? 'warn' : 'neutral';
            }
            const t = prevOk ? trend('pores', num(prev.perCm2) !== null ? prev.perCm2 : prev.score, d,
                                     'Fewer', 'More') : null;
            out.sentence = `Typical cheeks: ${R.min}–${R.max} per cm².`
                + (t ? ' ' + t.said : '');
            return out;
        }
        return out;
    }

    static REPEATABILITY = {
        n: 10,
        spots: 3.93,       // 3.85 -> 3.03 face-relative -> 2.16 with the 3-placement median,
                           // then 3.93 when the detector was replaced on 27 Sep. It went UP,
                           // and that is the honest number: the old 2.16 was bought by counting
                           // eyebrows and nostrils, which repeat perfectly between shots because
                           // they do not move. 2x this gate is +/-7.9 spots on a mean of ~21, so
                           // only a large change is detectable. See Part 7.
        // darkClusters: 1.58 -- retained as a measurement record only. The metric it
        // described was removed on 3 Oct 2026 (Part 34); nothing reads this value now.
        darkClusters: 1.58,
        ita: 1.12,         // degrees, in EVEN light (Set A: skin L* 63, cheek gap < 2.5)
        itaPoorLight: 3.45,// same pipeline, side-lit evening session (L* 46, cheek gap ~31)
        redness: 0.42,
        // PROVISIONAL, EXTRAPOLATED, and in NEW units: pores per cm2.
        // Measured directly: SD 0.39 /cm2 over the three baseline frames of the
        // positive-control set (58.6, 57.9, 58.6) with the local-maxima detector at
        // threshold 5.0 -- but at a FIXED window, which excludes patch-placement jitter,
        // and placement jitter is the dominant term: for spots it was 3.70 of the 3.93
        // (Part 33). Scaling 0.39 by that same fixed->handheld factor of 2.98 gives the
        // 1.16 below. It is an extrapolation, not a measurement, and it is deliberately
        // the wider of the two so the gate cannot manufacture a 'change'. The Set A style
        // ten-repeat through the landmark patch replaces it.
        // (The earlier 2.24 belonged to the connected-component detector replaced in
        //  Part 36 and to a density that read 95/cm2; neither figure is comparable.)
        pores: 1.16,
        // Pore SIZE, micrometres, same construction as the density figure above and the
        // same caveat: 7.8 um measured over the three baseline frames at a FIXED patch,
        // scaled by the 2.98 fixed->handheld factor from Part 33. An extrapolation, not a
        // measurement. Size is the more repeatable of the two in relative terms -- 2.25%
        // of its mean against density's 4.51% -- which is the third independent reason to
        // prefer it, after the expert-grade correlation and the lighting robustness.
        poreSize: 23.2,
        // texture: 0.33 (v2) / 0.42 (v1) -- a measurement record only. The card was removed
        // on 8 Oct 2026 (Part 49); nothing reads this value now.
        score: 1.26        // aggregate; was 0.00 while both terms were pinned, then 0.67,
                           // now 1.26 because the acne term it averages is noisier
    };

    /**
     * Capture-quality thresholds, from the bracketed A-B-A session of 26 Sep 2026.
     * Ten shots in even light (skin L* 63, cheek gap < 2.5) repeated ITA to +/-1.12 deg.
     * Five baseline shots in a side-lit evening spot (L* 46, cheek gap ~31) repeated to
     * only +/-3.45 deg. Changing the lighting moved ITA by +41 deg (window) and +37 deg
     * (overhead) -- 37x and 33x the good-light SD. Lighting is the dominant factor by a
     * wide margin; distance barely touches ITA (-1.0 deg closer, -7.9 deg further) though
     * it moves the pore score by 13 SDs, so distance is gated on the pore side, not here.
     * minL/maxL: median skin L* of the three patches. cheekGap: |L*(left) - L*(right)|,
     * which is what side lighting actually does to a face.
     */
    static CAPTURE = {
        minL: 45, maxL: 80, cheekGapWarn: 6, cheekGapBad: 15,

        /*
         * Distance, as faceFrac = face-box width / frame width.
         *
         * Measured 27 Sep 2026 by a synthetic distance sweep: two source
         * photographs (B_COND_closer, faceFrac 0.69, and A_A04, 0.63), nine
         * downscale-only steps each, run through this file's own analyzeSkin().
         * Downscale-only because shrinking a photograph destroys real detail the
         * way distance does, while upscaling would invent detail a genuinely
         * closer shot would have captured.
         *
         *   pore score vs faceFrac:  slope +76.9 +/- 8.8 points per unit,
         *                            r = +0.909 pooled; arms agree (76.0, 70.2)
         *
         * The sign is not intuitive. A smaller face compresses every intensity
         * transition into fewer pixels on the 600px analysis canvas, so the Sobel
         * average RISES and poreVisibility = 100 - avgMag*1.5 FALLS. Standing
         * further away makes the app report worse pores. The spot count moves too:
         * the bracketed `further` frame counted +25.5 spots against a repeatability
         * SD of 3.93, which is 6.5 SDs -- a larger effect than the pore one.
         *
         * THE BAND HAS TO BE WIDE, and that is a measured limit, not laziness. A
         * window tight enough to hold the pore score inside 2x its repeatability SD
         * is +/-0.044 faceFrac, while the face detector's own 2xSD jitter on ten
         * photographs of an unmoving face is +/-0.041. A strict band would fire on
         * a still subject about as often as on a real error. So these thresholds
         * catch gross distance error and nothing finer, and passing them does NOT
         * make pore, texture or spot figures comparable between sessions.
         *
         * faceFracFloor is absolute and is argued from the algorithm, not from a
         * population: by faceFrac 0.30 the pore term is approaching its clamp of 10
         * (the sweep measured 10.0 at 0.284 and 14.5 at 0.287), so below that the
         * number has stopped carrying information at all.
         *
         * WARN and BAD are offsets from the USER'S OWN median framing, never from a
         * fixed figure. Set A's mean of 0.60 is one person's arm length with one
         * phone; hardcoding it would be a calibration invented from n = 1, the same
         * objection that stopped dark-spot severity thresholds being invented.
         * At WARN the slope predicts 6.2 pore points of drift (~3.6 SD); at BAD,
         * 11.5 points (~6.8 SD).
         */
        faceFracFloor: 0.30,
        faceFracWarn: 0.08,
        faceFracBad: 0.15,
        faceFracMinHistory: 3,
        porePointsPerFaceFrac: 76.9
    };

    /**
     * Face-detection cascade, measured 27 Sep 2026 over the 20 Step 0 photographs.
     *
     * TinyFaceDetector's default inputSize of 416 found no face in 3 of 20 well-framed
     * selfies. That is not a cosmetic failure: with no box the analysis ROI falls back
     * to a fixed central-20-80% rectangle and the ITA patches fall back to a single
     * central third, so every number on the card is computed somewhere other than the
     * face -- and two of those three frames were the largest outliers in the whole set
     * (pore -5.7 SD, texture -5.8 SD).
     *
     * Detection rate by inputSize, 20 photographs, default scoreThreshold:
     *
     *     128 -> 20/20     224 -> 20/20     320 -> 20/20     416 -> 17/20
     *     512 -> 18/20     608 -> 16/20
     *
     * 416 is kept FIRST and unchanged. Every entry already in the user's timeline was
     * measured with it, and the box size sets the ROI for every metric, so switching
     * the primary detector would shift all of them at once -- a step change that would
     * read as skin improvement and would not be. 224 is tried only when 416 finds
     * nothing, where the alternative is not a different box but no box at all.
     *
     * The two scales are NOT interchangeable. Over the 17 frames both detectors found,
     * faceFrac(224)/faceFrac(416) = 1.032 +/- 0.087, range 0.925-1.296 -- a spread four
     * times the detector's own jitter, and worst on the distant frame (1.296). So a box
     * from the retry is good enough to place the ROI, but its faceFrac is recorded with
     * the size that produced it and kept out of the personal framing reference.
     *
     * Worth revisiting: 224 also had the LOWEST jitter of any size tested (Set A
     * faceFrac SD 0.0156 against 416's 0.0207, a 25% reduction), which would tighten
     * the distance gate. Adopting it as primary needs every stored entry recomputed.
     */
    static DETECT_SIZES = [416, 224];

    /** Shown in place of the usual capture note when there is no face box at all. */
    static NO_FACE_NOTE =
        'No face was detected in this photo, so nothing on this card was measured from '
      + 'your skin. Without a face box the analysis falls back to a fixed rectangle in '
      + 'the middle of the frame, which will include hair, background and whatever else '
      + 'is there. Measured over the 20 test photographs, frames in this state produced '
      + 'the largest outliers in the whole set. Retake the photo with your face fully in '
      + 'frame and well lit.';

    /**
     * Spot-detector thresholds, frozen on a 6-photo development set on 27 Sep
     * 2026 and then evaluated once on 14 held-out photographs. Do not retune
     * against the held-out set; it is spent.
     */
    /*
     * ROI_FROM_LANDMARKS -- anchor the analysis region on the eyes, not the face box.
     *
     * THE PROBLEM. Every per-photo number this app reports is measured inside an ROI cut
     * from TinyFaceDetector's bounding box, and that box is not steady. Measured on the
     * three baseline frames of the positive control (same face, tripod, seconds apart,
     * 600px canvas):
     *
     *     box width            439.3, 419.6, 415.1     sd 12.86   CV 3.03%
     *     inter-ocular dist    159.0, 158.5, 158.8     sd  0.23   CV 0.14%
     *
     * The distance between the eyes is 21x steadier than the width of the box drawn
     * around them. The box also fails outright on occasion: on one frame of that set it
     * came back at x = -16.6 with width 598 against 415-440 elsewhere, while the eye
     * landmarks on the same frame were entirely sensible.
     *
     * WHY IT MATTERS. Part 32 measured the spot count's repeat SD at 1.32 with a stabilised
     * region against the 3.93 the app records through the box path. If those variances add,
     * roughly sqrt(3.93^2 - 1.32^2) = 3.70 of the 3.93 is the box moving rather than the
     * skin changing -- and the 2*sqrt(2)*SD gate is built on that SD, so box jitter is what
     * sets how large a change the app is able to report at all. 35 deliberate marks moved
     * the count +9.0 against a gate of 11.12 and were therefore reported as nothing.
     *
     * THE FIX. face-api is already asked for landmarks (`withFaceLandmarks()` at the
     * detection call) and they were being used only to draw the overlay. Size the region by
     * inter-ocular distance and place it relative to the eye midpoint.
     *
     * The multipliers below were calibrated so the region's MEAN geometry matches what the
     * box path produced on the same frames -- 322.7 x 298.6 centred at (297.5, 451.8).
     * That is deliberate: it keeps new readings on the same scale as a user's existing
     * history, so the change removes jitter without also shifting everyone's numbers.
     */
    static ROI_FROM_LANDMARKS = {
        widthPerIOD:   2.0327,
        heightPerIOD:  1.8808,
        centreDxPerIOD: -0.0711,
        centreDyPerIOD:  0.6298
    };

    /**
     * Analysis region from the 68-point landmarks. Returns null when the landmarks are
     * absent or implausible, so the caller falls back to the box rather than guessing.
     * @param {object} landmarks  face-api FaceLandmarks68
     * @param {number} scale      canvas px per source px
     * @param {number} cw         canvas width
     * @param {number} ch         canvas height
     */
    static roiFromLandmarks(landmarks, scale, cw, ch) {
        if (!landmarks || typeof landmarks.getLeftEye !== 'function') return null;
        const mean = (pts) => {
            if (!pts || !pts.length) return null;
            let x = 0, y = 0;
            for (const p of pts) { x += p.x; y += p.y; }
            return { x: x / pts.length, y: y / pts.length };
        };
        const le = mean(landmarks.getLeftEye()), re = mean(landmarks.getRightEye());
        if (!le || !re) return null;
        const iod = Math.hypot(re.x - le.x, re.y - le.y) * scale;
        // An inter-ocular distance below about a tenth of the frame means the face is tiny
        // or the landmarks collapsed; either way the region would be nonsense.
        if (!isFinite(iod) || iod < cw * 0.08) return null;
        const K = ProgressManager.ROI_FROM_LANDMARKS;
        const cx = (le.x + re.x) / 2 * scale + K.centreDxPerIOD * iod;
        const cy = (le.y + re.y) / 2 * scale + K.centreDyPerIOD * iod;
        const w = K.widthPerIOD * iod, h = K.heightPerIOD * iod;
        const roi = {
            startX: Math.max(0, Math.floor(cx - w / 2)),
            endX:   Math.min(cw, Math.ceil(cx + w / 2)),
            startY: Math.max(0, Math.floor(cy - h / 2)),
            endY:   Math.min(ch, Math.ceil(cy + h / 2))
        };
        if (roi.endX - roi.startX < 32 || roi.endY - roi.startY < 32) return null;
        return roi;
    }

    /*
     * PORE_PATCH -- where the pore count is taken, in inter-ocular units.
     *
     * Sized and placed relative to IOD rather than the frame or the face box, which buys
     * three things at once:
     *   - the patch covers the same PHYSICAL area of skin at any camera distance. IOD is
     *     about 62mm in adults, so 0.587 x IOD is a 36mm square whether the subject is
     *     near or far, and a pore count over it is comparable between sessions.
     *   - it gives a px-per-mm figure for free, so the measurement can state what it can
     *     and cannot resolve: 9.9 px/mm on the validation frames, where a 0.3mm pore is
     *     3.0 px and a 0.05mm pore is still well under one.
     *   - IOD is the steadiest landmark quantity available (CV 0.14%, Part 33), so the
     *     patch does not wander the way a box-derived region does.
     *
     * Both cheeks are measured and the counts summed. Flat, consistently lit, and free of
     * the brows, nostrils and lip edges that dominated the old whole-rectangle average.
     *
     * Offsets calibrated against a hand-chosen cheek patch on the validation set and then
     * checked visually at two camera distances (Part 35).
     */
    /*
     * SHARPNESS -- the capture gate's missing dimension.
     *
     * The gate grades lighting and distance and says nothing about focus, yet focus is the
     * single largest influence on every fine-detail measurement here. Measured on synthetic
     * frames (Part 35): a slightly defocused 100-pore patch scored BETTER on the old pore
     * metric than a pore-free one, and the rebuilt count still correlates +0.88 with
     * sharpness. A soft photograph does not look obviously wrong and currently passes the
     * gate silently, which is the worst combination.
     *
     * `floor` is PROVISIONAL. It sits well below the validation set, whose frames ran
     * 284-542 (variance of the Laplacian over a cheek patch) and were all usable. No
     * deliberately blurred capture has been graded yet, so this is a sanity bound and not
     * a measured threshold; it is set low on purpose, to catch only frames that are
     * clearly soft rather than to second-guess usable ones.
     *
     * `personalFrac` is the better test once there is history: a frame far below the
     * user's own median is suspect regardless of the absolute number, which varies with
     * phone, lighting and skin. Same reasoning as the personal face-fraction reference.
     *
     * 0.65 IS NOW MEASURED, where 0.45 was a guess. Gaussian defocus applied to a real
     * cheek window (Part 36), count at threshold 5.0 against sharpness as a fraction of
     * the sharp frame:
     *      100%  58.6 /cm2      65%  54.5 (-4.1)      28%  49.0 (-9.5)      6%  38.1 (-20.4)
     * The change gate is 1.16 /cm2, so by 65% the defocus bias is already 3.5x the gate
     * and by 28% it is 8x. Sharpness is flat from 100% down to about 70% and then falls
     * off a cliff, so 0.65 sits just past the knee: it passes every frame on the usable
     * side of it and refuses the ones where the bias has taken over.
     */
    static SHARPNESS = {
        floor: 120,            // provisional; validation frames ran 284-542
        personalFrac: 0.65,    // measured: at 0.65 the defocus bias is 3.5x the change gate
        minHistory: 3
    };

    static PORE_PATCH = {
        dxPerIOD: 0.523,     // from the eye midpoint toward the cheek, mirrored for the other side
        dyPerIOD: 0.704,
        sizePerIOD: 0.587,   // 36mm square at a 62mm IOD
        IOD_MM: 62.0,
        minPxPerMM: 6.0,     // below this a pore is not resolvable; report nothing
        // A patch can land on a specular highlight and be rejected almost entirely by the
        // skin mask. On the validation frames the LEFT patch was blown out in all three
        // (mean L* 81, skin mask 3-6% of the patch) while the right was clean (L* 49,
        // 100%). Per-area normalisation already keeps such a patch from dragging the
        // density down, but 400 surviving pixels give a very noisy one, so a patch that
        // is mostly not skin is dropped rather than averaged in. `patchesUsed` reports
        // how many survived, and nothing is returned when none do.
        minSkinFrac: 0.4
    };

    /**
     * Two cheek patches in NATIVE image coordinates, or null when the landmarks are
     * missing or the face is too small in frame for a pore to be resolvable.
     */
    static cheekPatchesFromLandmarks(landmarks, nativeW, nativeH, minPxPerMM) {
        if (!landmarks || typeof landmarks.getLeftEye !== 'function') return null;
        const mean = (pts) => {
            if (!pts || !pts.length) return null;
            let x = 0, y = 0; for (const p of pts) { x += p.x; y += p.y; }
            return { x: x / pts.length, y: y / pts.length };
        };
        const le = mean(landmarks.getLeftEye()), re = mean(landmarks.getRightEye());
        if (!le || !re) return null;
        const iod = Math.hypot(re.x - le.x, re.y - le.y);
        if (!isFinite(iod) || iod <= 0) return null;
        const K = ProgressManager.PORE_PATCH;
        const pxPerMM = iod / K.IOD_MM;
        // A pore cannot be counted that is not resolved. Say so rather than return a number.
        // Texture passes its own floor (it measures at 3 px/mm; pores need 6).
        const floor = (typeof minPxPerMM === 'number' && isFinite(minPxPerMM))
            ? minPxPerMM : K.minPxPerMM;
        if (pxPerMM < floor) return { tooSmall: true, pxPerMM: pxPerMM, patches: [] };
        const ex = (le.x + re.x) / 2, ey = (le.y + re.y) / 2;
        const size = Math.round(K.sizePerIOD * iod);
        const cy = Math.round(ey + K.dyPerIOD * iod);
        const out = [];
        for (const sign of [1, -1]) {
            const cx = Math.round(ex + sign * K.dxPerIOD * iod);
            const x = Math.round(cx - size / 2), y = Math.round(cy - size / 2);
            if (x < 0 || y < 0 || x + size > nativeW || y + size > nativeH) continue;
            out.push({ x: x, y: y, size: size });
        }
        return out.length ? { tooSmall: false, pxPerMM: pxPerMM, iod: iod, patches: out } : null;
    }

    /** Per-pixel skin test, the same YCrCb n HSV rule used elsewhere. */
    static isSkinPixel(r, g, b) {
        const Y = 0.299 * r + 0.587 * g + 0.114 * b;
        const Cr = (r - Y) * 0.713 + 128, Cb = (b - Y) * 0.564 + 128;
        const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
        const sat = mx ? (mx - mn) / mx * 255 : 0;
        let hdeg = 0; const d = mx - mn;
        if (d) {
            if (mx === r) hdeg = 60 * (((g - b) / d) % 6);
            else if (mx === g) hdeg = 60 * ((b - r) / d + 2);
            else hdeg = 60 * ((r - g) / d + 4);
        }
        if (hdeg < 0) hdeg += 360;
        const hh = hdeg / 2;
        return (Cr >= 133 && Cr <= 180 && Cb >= 77 && Cb <= 127)
            && ((hh <= 25 || hh >= 160) && sat >= 25 && sat <= 220);
    }

    /**
     * Count pores on both cheeks at NATIVE resolution.
     * @returns null when it cannot be done, otherwise
     *   { count, perCm2, pxPerMM, sharpness, patches }
     */
    static measurePores(imgElement, landmarks) {
        if (typeof PoreDetect === 'undefined') {
            console.warn('[pores] pore-detect.js not loaded');
            return null;
        }
        const nw = imgElement.naturalWidth || imgElement.width;
        const nh = imgElement.naturalHeight || imgElement.height;
        const geo = ProgressManager.cheekPatchesFromLandmarks(landmarks, nw, nh);
        if (!geo || geo.tooSmall || !geo.patches.length) {
            return geo && geo.tooSmall
                ? { unresolvable: true, pxPerMM: +geo.pxPerMM.toFixed(2) } : null;
        }
        const K2 = ProgressManager.PORE_PATCH;
        let total = 0, skinPx = 0, used = 0;
        const sharp = [], widths = [];
        const cv = document.createElement('canvas');
        const cx2 = cv.getContext('2d', { willReadFrequently: true });
        for (const pt of geo.patches) {
            cv.width = pt.size; cv.height = pt.size;
            cx2.drawImage(imgElement, pt.x, pt.y, pt.size, pt.size, 0, 0, pt.size, pt.size);
            const idata = cx2.getImageData(0, 0, pt.size, pt.size);
            const r = PoreDetect.detectPores(idata, pt.size, pt.size,
                                             ProgressManager.isSkinPixel);
            // A patch that is mostly not skin -- a blown highlight, a hand, hair -- is
            // dropped whole rather than averaged in. See PORE_PATCH.minSkinFrac.
            if (r.skinPx / (pt.size * pt.size) < K2.minSkinFrac) continue;
            total += r.count; skinPx += r.skinPx; sharp.push(r.sharpness); used++;
            if (r.halfWidthPx === r.halfWidthPx) widths.push(r.halfWidthPx);   // NaN-safe
        }
        if (!used) return { unresolvable: true, pxPerMM: +geo.pxPerMM.toFixed(2),
                            reason: 'no cheek patch was mostly skin' };
        const mm2 = skinPx / (geo.pxPerMM * geo.pxPerMM);
        return {
            unresolvable: false,
            count: total,
            perCm2: mm2 > 0 ? +(total / (mm2 / 100)).toFixed(1) : 0,
            pxPerMM: +geo.pxPerMM.toFixed(2),
            sharpness: +(sharp.reduce((a, b) => a + b, 0) / sharp.length).toFixed(1),
            // Median half-width doubled is the full width, and /pxPerMM puts it in mm.
            // Reported in micrometres because that is the unit the pore literature uses
            // and the unit the 250um resolution floor is quoted in.
            sizeUm: widths.length
                ? +(2 * (widths.reduce((a, b) => a + b, 0) / widths.length)
                      / geo.pxPerMM * 1000).toFixed(0)
                : null,
            patches: geo.patches.length,
            patchesUsed: used
        };
    }

    static SPOT_PARAMS = { bgRadius: 6, tDark: 3, tRed: 9, minArea: 9, minFill: 0.45 };

    /**
     * Grade one capture from the two quantities the ITA port already returns.
     * Single source of truth: measureSkinTone() uses it on a fresh photo and
     * backfillCaptureQuality() uses it on stored photos, so a grade means the
     * same thing wherever it appears.
     * @param {number} meanL    median L* of the skin patches
     * @param {number} cheekGap |L*(left cheek) - L*(right cheek)|, or null/NaN if unavailable
     */
    /**
     * The distance half of the grade, kept separate so it can be reasoned about and
     * tested on its own, and so a caller that has no face box simply gets
     * `assessed: false` instead of a fabricated verdict.
     *
     * @param {number} faceFrac     face-box width / frame width, NaN if no face found
     * @param {number} refFaceFrac  the user's own median framing, NaN if not yet known
     */
    static gradeDistance(faceFrac, refFaceFrac) {
        const CAP = this.CAPTURE;
        // isFinite(null) is TRUE in JavaScript, so a null reference would be
        // coerced to 0 and every photo would read as 'much closer than usual'.
        // Both inputs are checked for being actual numbers.
        const f = (typeof faceFrac === 'number' && isFinite(faceFrac)) ? faceFrac : NaN;
        if (!isFinite(f)) {
            return { issues: [], severe: false, drift: null, assessed: false };
        }
        // The absolute floor needs no history, so it works from the first photograph.
        if (f < CAP.faceFracFloor) {
            return { issues: ['too far from the camera'], severe: true,
                     drift: null, assessed: true };
        }
        const ref = (typeof refFaceFrac === 'number' && isFinite(refFaceFrac))
            ? refFaceFrac : NaN;
        if (!isFinite(ref)) {
            return { issues: [], severe: false, drift: null, assessed: false };
        }
        const d = f - ref;
        const drift = +(d * CAP.porePointsPerFaceFrac).toFixed(1);
        const word = d < 0 ? 'further from' : 'closer to';
        // 0.45 - 0.60 is -0.14999999999999997 in doubles, so a bare >= let a frame
        // sitting exactly on faceFracBad fall through to the milder verdict. The
        // tolerance is far below the detector's own 0.021 jitter, so it changes
        // nothing except the behaviour of an exact boundary value.
        const EPS = 1e-9;
        const mag = Math.abs(d) + EPS;
        if (mag >= CAP.faceFracBad) {
            return { issues: ['much ' + word + ' the camera than your other photos'],
                     severe: true, drift: drift, assessed: true };
        }
        if (mag >= CAP.faceFracWarn) {
            return { issues: [word + ' the camera than usual'],
                     severe: false, drift: drift, assessed: true };
        }
        return { issues: [], severe: false, drift: drift, assessed: true };
    }

    static gradeCapture(meanL, cheekGap, faceFrac, refFaceFrac, sharpness, refSharpness) {
        const CAP = this.CAPTURE;
        const L = isFinite(meanL) ? meanL : NaN;
        const gap = (cheekGap === null || cheekGap === undefined || !isFinite(cheekGap))
            ? NaN : cheekGap;
        // Both extra arguments are optional. Called with two, as every call site was
        // before 27 Sep and as the stored-entry tests still do, distance is simply
        // not assessed and the verdict is exactly what it used to be.
        const dist = this.gradeDistance(faceFrac, refFaceFrac);
        const ff = (typeof faceFrac === 'number' && isFinite(faceFrac))
            ? +faceFrac.toFixed(4) : null;
        const rf = (typeof refFaceFrac === 'number' && isFinite(refFaceFrac))
            ? +refFaceFrac.toFixed(4) : null;

        const lightIssues = [];
        if (isFinite(L) && L < CAP.minL) lightIssues.push('too dark');
        if (isFinite(L) && L > CAP.maxL) lightIssues.push('overexposed');
        if (isFinite(gap) && gap >= CAP.cheekGapBad) lightIssues.push('lit from one side');
        else if (isFinite(gap) && gap >= CAP.cheekGapWarn) lightIssues.push('uneven light');

        const severeLight = lightIssues.some(s => s === 'lit from one side'
                                              || s === 'too dark' || s === 'overexposed');
        const lightQuality = lightIssues.length === 0 ? 'good' : (severeLight ? 'poor' : 'fair');

        // Without a cheek gap we cannot test the dominant factor, so we must not
        // certify the capture as good. Say 'ungraded' rather than imply a clean bill.
        if (!isFinite(L) || !isFinite(gap)) {
            return { quality: 'ungraded',
                     issues: ['lighting not measured'].concat(dist.issues),
                     itaSD: this.REPEATABILITY.itaPoorLight,
                     lightQuality: 'ungraded',
                     faceFrac: ff, refFaceFrac: rf,
                     distanceIssues: dist.issues, distanceAssessed: dist.assessed,
                     poreDrift: dist.drift };
        }

        /*
         * Focus. Optional and additive: callers that cannot supply a sharpness figure get
         * exactly the grade they got before, so no stored entry changes meaning.
         */
        const sharpIssues = [];
        let sharpSevere = false;
        if (typeof sharpness === 'number' && isFinite(sharpness)) {
            const S = ProgressManager.SHARPNESS;
            if (sharpness < S.floor) {
                sharpIssues.push('out of focus');
                sharpSevere = true;
            } else if (typeof refSharpness === 'number' && isFinite(refSharpness)
                       && refSharpness > 0 && sharpness < refSharpness * S.personalFrac) {
                sharpIssues.push('softer than your usual photos');
            }
        }

        const issues = lightIssues.concat(dist.issues).concat(sharpIssues);
        const severe = severeLight || dist.severe || sharpSevere;
        const quality = issues.length === 0 ? 'good' : (severe ? 'poor' : 'fair');
        return {
            quality: quality,
            issues: issues,
            /*
             * The ITA standard deviation is a property of the LIGHT, so it is keyed to
             * the lighting verdict alone and not to the combined one. Measured: moving
             * closer shifted ITA by -5.7 deg and moving further by +0.9 deg, against
             * +49.4 deg for moving to a window. Widening the shade error bar because
             * the user stood too far away would overstate the doubt about the one
             * metric distance does not damage.
             */
            itaSD: lightQuality === 'good' ? this.REPEATABILITY.ita
                                           : this.REPEATABILITY.itaPoorLight,
            lightQuality: lightQuality,
            sharpness: (typeof sharpness === 'number' && isFinite(sharpness)) ? sharpness : null,
            sharpnessIssues: sharpIssues,
            faceFrac: ff,
            refFaceFrac: rf,
            distanceIssues: dist.issues,
            distanceAssessed: dist.assessed,
            poreDrift: dist.drift
        };
    }

    /**
     * Body text for the 'Save anyway?' confirmation.
     *
     * A static taking only the stored skinType block, so the wording can be tested
     * without a DOM, a photo or a live ProgressManager -- the previous version was
     * inline in _runSave and therefore only reachable by driving the whole save flow.
     */
    static saveWarningText(st) {
        /*
         * Plain words (Part 52). The previous text quoted repeatability in degrees
         * ("will repeat to only +/-3.45 deg instead of +/-1.12 deg") - accurate, but users could
         * not act on it. Now: what is wrong, what it means, one fix. The numbers still
         * live behind the card's info button.
         */
        const distIssues = st.distanceIssues || [];
        const lightIssues = (st.issues || []).filter(s => distIssues.indexOf(s) === -1);
        const PLAIN = {
            'lit from one side': 'lit from one side',
            'uneven light': 'unevenly lit',
            'too dark': 'too dark',
            'overexposed': 'too bright',
            'out of focus': 'a little blurry'
        };
        const FIX = {
            'lit from one side': 'facing a window',
            'uneven light': 'facing a window',
            'too dark': 'in brighter light',
            'overexposed': 'away from direct light',
            'out of focus': 'holding still'
        };
        const and = (a) => a.length === 1 ? a[0] : a.slice(0, -1).join(', ') + ' and ' + a[a.length - 1];
        const looks = lightIssues.map(s => PLAIN[s] || s);
        const closer = distIssues.some(s => /closer/.test(s));
        const further = !closer && distIssues.some(s => /further/.test(s));
        const sentences = [];
        if (looks.length) sentences.push(`This photo is ${and(looks)}.`);
        if (closer || further)
            sentences.push(`${looks.length ? 'It was' : 'This photo was'} taken ${closer ? 'closer' : 'further away'} than usual.`);
        if (!sentences.length) return 'This photo couldn\u2019t be checked. It may not match your other photos.';
        const fixes = [...new Set(lightIssues.map(s => FIX[s]).filter(Boolean))];
        if (closer || further) fixes.push('at your usual distance');
        sentences.push('It may not match your other photos.');
        if (fixes.length) sentences.push(`Tip: retake it ${and(fixes)}.`);
        return sentences.join(' ');
    }

    /**
     * One wording for the warning, so the card and the timeline list never disagree.
     *
     * Lighting and distance are described separately because they damage different
     * numbers: light moves the shade reading, distance moves the pore, texture and
     * spot figures. Collapsing them into one sentence would attach each caveat to
     * the wrong metric.
     */
    static captureNoteText(g) {
        if (!g || g.quality === 'good') return null;
        const distIssues = g.distanceIssues || [];
        const lightIssues = (g.issues || []).filter(s => distIssues.indexOf(s) === -1);

        let light = null;
        if (g.quality === 'ungraded') {
            light = 'Lighting was not measured for this photo, so the shade reading here'
                  + ' carries an unknown error. Treat it as indicative only.';
        } else if (lightIssues.length) {
            const lq = g.lightQuality || g.quality;
            light = `Capture ${lq}: ${lightIssues.join(', ')}.`
                  + ` Shade readings in this light repeat only to \u00B1${g.itaSD}\u00B0,`
                  + ` about 3x the spread in even light. Face a window or use flat overhead`
                  + ` light for a comparable reading.`;
        }

        let dist = null;
        if (distIssues.length) {
            const drift = (g.poreDrift === null || g.poreDrift === undefined
                           || !isFinite(g.poreDrift))
                ? null
                : `${g.poreDrift > 0 ? '+' : ''}${g.poreDrift}`;
            dist = `Framing: ${distIssues.join(', ')}.`
                 + (drift
                     ? ` Distance alone moves the pore score by about ${drift} points here,`
                     : ` At this distance the pore score has reached the bottom of its range,`)
                 + ` and it moves the spot count as well. Pore and spot figures are`
                 + ` comparable only between photos framed at a similar distance; the shade`
                 + ` reading is barely affected.`;
        }

        if (!light && !dist) return null;
        return [light, dist].filter(Boolean).join(' ');
    }

    /**
     * The user's own median face fraction over their previous captures.
     *
     * Deliberately personal rather than a fixed constant. Set A's mean of 0.60 is one
     * person's arm length with one phone; framing depends on the device, the lens and
     * how the user holds it, so a hardcoded figure would be a calibration invented
     * from n = 1 -- the same objection that stopped dark-spot severity thresholds
     * being invented from one face.
     *
     * Built from frames whose LIGHT was acceptable, judged on lightQuality rather than
     * the combined quality: excluding frames that were themselves flagged for distance
     * would let the reference chase its own tail. Returns NaN (not null, which
     * isFinite() would accept as 0) until CAPTURE.faceFracMinHistory frames exist, and
     * the gate then falls back to the absolute floor alone.
     *
     * The first few captures necessarily define the reference, so a user whose early
     * photographs were all badly framed establishes a badly framed norm. That is
     * inherent to self-calibration and is the price of not inventing a constant.
     */
    personalFaceFracRef() {
        const CAP = this.constructor.CAPTURE;
        const CAP_SIZE = this.constructor.DETECT_SIZES[0];
        const list = Array.isArray(this.entries) ? this.entries : [];
        const vals = [];
        for (const e of list) {
            const st = e && e.analysis && e.analysis.skinType;
            if (!st) continue;
            const f = st.faceFrac;
            if (typeof f !== 'number' || !isFinite(f) || f <= 0) continue;
            /*
             * Only frames measured at the PRIMARY detector size. faceFrac from the
             * retry size is on a different scale -- measured ratio 1.032 +/- 0.087
             * over 17 frames, which is four times the detector's own jitter -- so
             * pooling the two would widen the reference with a systematic offset
             * rather than with real variation. Entries saved before the cascade
             * existed carry no field and were all measured at the primary size.
             */
            const sz = st.detectInputSize;
            if (sz !== null && sz !== undefined && sz !== CAP_SIZE) continue;

            /*
             * Lighting is NOT filtered on, and the first version of this method was
             * wrong to do so. It kept only 'good' and 'fair' frames on the reasoning
             * that "a badly lit frame's face box is the least reliable" -- an
             * assumption I never measured. Measured now:
             *
             *     Set A, even light, n=9   faceFrac 0.5994 +/- 0.0207
             *     Set B baselines, side-lit, n=4   faceFrac 0.5559 +/- 0.0146
             *
             * The side-lit frames' boxes were if anything MORE consistent. The filter
             * bought nothing and cost a great deal: an 'ungraded' capture could never
             * contribute, so a user whose captures often grade that way would never
             * accumulate a reference and the distance gate would stay silent forever.
             * A box is a box; the median is robust to the occasional odd one.
             */
            vals.push(f);
        }
        if (vals.length < CAP.faceFracMinHistory) return NaN;
        vals.sort((a, b) => a - b);
        const m = vals.length >> 1;
        return vals.length % 2 ? vals[m] : (vals[m - 1] + vals[m]) / 2;
    }

    /**
     * Median sharpness of this user's own usable captures. Returns NaN until there are
     * enough, so the absolute floor governs on a new account. Same shape and reasoning as
     * personalFaceFracRef(): what counts as sharp depends on the phone, the light and the
     * skin, so a personal baseline beats a universal number once one exists.
     */
    personalSharpnessRef() {
        try {
            const entries = (this.entries || []).filter(e =>
                e && e.analysis && e.analysis.skinType
                && typeof e.analysis.skinType.sharpness === 'number'
                && isFinite(e.analysis.skinType.sharpness)
                && e.analysis.skinType.sharpness > 0);
            if (entries.length < ProgressManager.SHARPNESS.minHistory) return NaN;
            const v = entries.map(e => e.analysis.skinType.sharpness).sort((a, b) => a - b);
            const m = v.length >> 1;
            return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
        } catch (e) { return NaN; }
    }

    /** Three ROI placements: nudged in, unchanged, nudged out (2% of width each way). */
    static jitterROI(roi) {
        if (!roi) return [null, null, null];
        const w = roi.endX - roi.startX, h = roi.endY - roi.startY;
        const dx = Math.max(1, Math.round(w * 0.02)), dy = Math.max(1, Math.round(h * 0.02));
        return [
            { startX: roi.startX + dx, endX: roi.endX - dx,
              startY: roi.startY + dy, endY: roi.endY - dy },
            roi,
            { startX: Math.max(0, roi.startX - dx), endX: roi.endX + dx,
              startY: Math.max(0, roi.startY - dy), endY: roi.endY + dy }
        ];
    }

    static roiScale(roi, width) {
        const REFERENCE_FACE_W = 290;
        const w = roi ? (roi.endX - roi.startX) : Math.floor(width * 0.6);
        if (!(w > 0)) return 1;
        return Math.min(3, Math.max(0.3, w / REFERENCE_FACE_W));
    }

    /**
     * Convert RGB to Lab color space
     */
    rgbToLab(r, g, b) {
        // Normalize RGB values
        r /= 255; g /= 255; b /= 255;

        // Convert to XYZ
        r = (r > 0.04045 ? Math.pow((r + 0.055) / 1.055, 2.4) : r / 12.92) * 100;
        g = (g > 0.04045 ? Math.pow((g + 0.055) / 1.055, 2.4) : g / 12.92) * 100;
        b = (b > 0.04045 ? Math.pow((b + 0.055) / 1.055, 2.4) : b / 12.92) * 100;

        // Observer. = 2°, Illuminant = D65
        const x = r * 0.4124 + g * 0.3576 + b * 0.1805;
        const y = r * 0.2126 + g * 0.7152 + b * 0.0722;
        const z = r * 0.0193 + g * 0.1192 + b * 0.9505;

        // Convert XYZ to Lab
        const xn = 95.047; const yn = 100.000; const zn = 108.883;

        let fx = x / xn; let fy = y / yn; let fz = z / zn;

        fx = (fx > 0.008856 ? Math.pow(fx, 1/3) : (7.787 * fx) + (16/116));
        fy = (fy > 0.008856 ? Math.pow(fy, 1/3) : (7.787 * fy) + (16/116));
        fz = (fz > 0.008856 ? Math.pow(fz, 1/3) : (7.787 * fz) + (16/116));

        const L = (116 * fy) - 16;
        const a = 500 * (fx - fy);
        const bb = 200 * (fy - fz);

        return { L, a, b: bb };
    }

    /**
     * Calculate ITA (Individual Typology Angle) for skin tone classification
     */
    calculateITA(L, b) {
        // ITA = arctan((L* - 50) / b*) * (180 / PI)
        return Math.atan2((L - 50), b) * (180 / Math.PI);
    }

    /**
     * Map ITA to Fitzpatrick Skin Type (FST)
     */
    getFitzpatrickType(ita) {
        if (ita > 55) return { type: 'I', label: 'Very Light' };
        if (ita > 41) return { type: 'II', label: 'Light' };
        if (ita > 28) return { type: 'III', label: 'Intermediate' };
        if (ita > 10) return { type: 'IV', label: 'Tan' };
        if (ita > -30) return { type: 'V', label: 'Brown' };
        return { type: 'VI', label: 'Dark' };
    }

    /**
     * Detect 'blobs' (spots/lesions) in the image using basic computer vision
     * This mimics the clinical analysis used in dermatology datasets
     */
    /**
     * Spot detection. Delegates to spot-detect.js; detectBlobs() below is kept
     * only as a fallback for the case where that file did not load.
     *
     * The old criterion compared each sampled pixel with ONE pixel to its right
     * and flagged |dR|+|dG|+|dB| > 50, which is a horizontal edge detector.
     * Measured 27 Sep against 224 human marks on 20 photographs: 1.9% of its
     * detections were within 20px of a human mark and 25.2% were not on skin at
     * all. The replacement scores 14.2% precision and 41.4% recall on held-out
     * photographs -- 63% of the ceiling set by the human rater's agreement with
     * their own second reading (65.5%), against the old detector's 9%.
     *
     * It costs repeatability: Set A SD 2.16 -> 4.70. That is not a defect of the
     * new detector. The old SD was bought by counting things that do not move
     * between shots -- eyebrows and nostrils repeat perfectly. Counting real
     * spots is noisy because marginal ones cross the threshold in one frame and
     * not the next. No operating point on the measured frontier achieves both.
     */
    detectSpotsCompat(imageData, width, height, roi = null) {
        if (typeof SpotDetect === 'undefined') {
            console.warn('[spots] spot-detect.js not loaded; falling back to the old edge criterion');
            return this.detectBlobs(imageData, width, height, roi);
        }
        const s = this.constructor.roiScale(roi, width);
        return SpotDetect.detectSpots(
            imageData, width, height, roi, s,
            SkinToneITA.skinMaskPatch,
            (r, g, b) => this.rgbToLab(r, g, b),
            this.constructor.SPOT_PARAMS
        );
    }

    /** Pre-2026-09-27 criterion. Fallback only -- see detectSpotsCompat(). */
    detectBlobs(imageData, width, height, roi = null) {
        const data = imageData.data;
        const blobs = [];
        const threshold = 50; // Increased threshold for higher confidence in spot detection

        // Sampling geometry is expressed in FACE-RELATIVE units, not canvas pixels.
        // With fixed pixel steps the count scaled with how large the face happened to be in
        // frame: measured corr(face width px, spot count) = +0.839 across 20 photos, and a
        // photo taken further away scored BEST because fewer samples landed on skin.
        // Scaling step, probe offset and cluster radius to the ROI makes the sampling density
        // per unit of face constant, which is what the count is supposed to mean.
        const s = this.constructor.roiScale(roi, width);
        const step = Math.max(4, Math.round(10 * s));
        
        // Focus strictly inside the dynamically detected face ROI or central area fallback
        const startX = roi ? roi.startX : Math.floor(width * 0.2);
        const endX = roi ? roi.endX : Math.floor(width * 0.8);
        const startY = roi ? roi.startY : Math.floor(height * 0.2);
        const endY = roi ? roi.endY : Math.floor(height * 0.8);

        for (let y = startY; y < endY; y += step) {
            for (let x = startX; x < endX; x += step) {
                const i = (y * width + x) * 4;
                const r = data[i], g = data[i + 1], b = data[i + 2];
                
                // Compare with local neighbors to detect high-contrast 'blobs'
                const offset = Math.max(2, Math.round(5 * s));
                const ni = ((y) * width + (x + offset)) * 4;
                const nr = data[ni], ng = data[ni + 1], nb = data[ni + 2];
                
                const diff = Math.abs(r - nr) + Math.abs(g - ng) + Math.abs(b - nb);
                
                if (diff > threshold) {
                    const lab = this.rgbToLab(r, g, b);
                    let type = 'unknown';
                    // Colour buckets, not diagnoses. These are three thresholds on a* / L* /
                    // b*; they describe how a spot looks, and nothing more.
                    if (lab.a > 18) type = 'red';
                    else if (lab.L < 35) type = 'dark';
                    else if (lab.a > 12 && lab.b > 20) type = 'ruddy';
                    
                    blobs.push({ x, y, type, color: { r, g, b }, lab });
                }
            }
        }

        // Clustering: Merge nearby detections
        const clusteredBlobs = [];
        const clusterRadius = Math.max(12, 30 * s);

        blobs.forEach(blob => {
            let found = false;
            for (const cluster of clusteredBlobs) {
                const dist = Math.sqrt(Math.pow(blob.x - cluster.x, 2) + Math.pow(blob.y - cluster.y, 2));
                if (dist < clusterRadius) {
                    cluster.count++;
                    found = true;
                    break;
                }
            }
            if (!found) {
                clusteredBlobs.push({ ...blob, count: 1 });
            }
        });

        // ONLY count clusters with at least 2 hits (filters out noise/hair pixels)
        return clusteredBlobs.filter(c => c.count >= 2);
    }

    /**
     * Summarise the detected spots by appearance.
     *
     * This replaced classifyLesion(), which returned HAM10000 diagnosis names
     * ("Melanocytic Nevi (Common Moles)", "Vascular Lesion detected") from nothing more
     * than a count of colour-thresholded blobs — more than two dark clusters was enough
     * for the app to tell a user they had melanocytic nevi. There is no model behind
     * these numbers and no validation of them, so they describe appearance only.
     *
     * If the HAM10000 ResNet50 is ever wired in, note that it is trained on dermoscopy
     * (contact lens, polarised light, 10-20x) and has never been evaluated on phone
     * photographs. Its 0.923 sensitivity is a statement about dermoscopy alone.
     */
    describeSpots(blobs) {
        if (!blobs.length) return 'none found';

        const counts = { red: 0, dark: 0, ruddy: 0, unknown: 0 };
        blobs.forEach(b => counts[b.type]++);

        const parts = [];
        if (counts.dark)    parts.push(counts.dark + ' darkly pigmented');
        if (counts.red)     parts.push(counts.red + ' reddened');
        if (counts.ruddy)   parts.push(counts.ruddy + ' warm-toned');
        if (counts.unknown) parts.push(counts.unknown + ' other');
        return parts.join(', ');
    }

    /**
     * Detect hyperpigmented clusters and measure how sharp each one's edge is.
     * NOTE: 'deep' below means low local contrast, i.e. a soft-edged cluster. It is an
     * edge-sharpness label from a 2-D photograph, not a depth measurement -- this pipeline
     * has no depth information and was never validated against OCT or any other imaging.
     * Surface pigment has high contrast, Deep-seated pigment has lower contrast/blurry edges
     */
    /**
     * Apply Sobel Filter for edge detection (used for pores/texture)
     */
    applySobelFilter(imageData, width, height, roi = null) {
        const data = imageData.data;
        const grayscale = new Float32Array(width * height);
        const angles = new Float32Array(width * height);
        for (let i = 0; i < data.length; i += 4) {
            grayscale[i / 4] = (data[i] * 0.299 + data[i + 1] * 0.587 + data[i + 2] * 0.114);
        }

        const Gx = [-1, 0, 1, -2, 0, 2, -1, 0, 1];
        const Gy = [-1, -2, -1, 0, 0, 0, 1, 2, 1];
        const magnitude = new Float32Array(width * height);
        let totalMagnitude = 0;

        // Focus strictly inside the face ROI or central area fallback
        const startX = roi ? roi.startX : Math.floor(width * 0.2);
        const endX = roi ? roi.endX : Math.floor(width * 0.8);
        const startY = roi ? Math.floor(roi.startY + (roi.endY - roi.startY) * 0.1) : Math.floor(height * 0.3);
        const endY = roi ? Math.floor(roi.endY - (roi.endY - roi.startY) * 0.1) : Math.floor(height * 0.7);

        for (let y = 1; y < height - 1; y++) {
            for (let x = 1; x < width - 1; x++) {
                let pixelGx = 0;
                let pixelGy = 0;

                for (let ky = -1; ky <= 1; ky++) {
                    for (let kx = -1; kx <= 1; kx++) {
                        const pixel = grayscale[(y + ky) * width + (x + kx)];
                        const kIndex = (ky + 1) * 3 + (kx + 1);
                        pixelGx += pixel * Gx[kIndex];
                        pixelGy += pixel * Gy[kIndex];
                    }
                }

                const mag = Math.sqrt(pixelGx * pixelGx + pixelGy * pixelGy);
                magnitude[y * width + x] = mag;
                // Real gradient orientation, folded to [0, PI) since an edge and its
                // 180-degree rotation are the same edge.
                let ang = Math.atan2(pixelGy, pixelGx);
                if (ang < 0) ang += Math.PI;
                angles[y * width + x] = ang;
                
                // Only count edges in the logical face region
                if (x > startX && x < endX && y > startY && y < endY) {
                    totalMagnitude += mag;
                }
            }
        }

        const area = (endX - startX) * (endY - startY);
        const avgMagnitude = area > 0 ? totalMagnitude / area : 0;

        return { magnitude, angles, averageMagnitude: avgMagnitude };
    }

    /**
     * Two surface statistics over the face region.
     *
     * THIS WAS CALLED calculateTamuraFeatures AND REPORTED "TAMURA COARSENESS" AND
     * "TAMURA DIRECTIONALITY". Neither was Tamura's. Measured on 15 frames (Part 40):
     *
     *   - `coarseness` was EXACTLY mean Sobel magnitude -- identical to two decimals in
     *     every frame, because it was Math.min(1, avgMag/100) * 100. Tamura's Fcrs is the
     *     mean best neighbourhood SIZE from a multi-scale analysis; this is edge energy,
     *     a different quantity with a different unit. It is also the scalar that
     *     discredited the old pore score.
     *   - `directionality` was the share of edges in the single largest of 16 orientation
     *     bins, times 500, capped at 100. Tamura's Fdir is a second moment about every
     *     peak of the direction histogram. This one floors at 31 for isotropic texture and
     *     saturates at 100 once a fifth of the edges share a bin.
     *   - `contrast` was computed over the WHOLE FRAME, background and clothing included,
     *     sat on its 95 cap in 11 of 15 frames, and was never used in the score. Removed.
     *
     * Tamura's features were then implemented properly, at native resolution on the cheek
     * patches, and did not improve matters: Fcon correlates +0.962 with the cheek-gap
     * lighting measure and +0.921 with pore density, and Fdir is near-constant on cheek
     * skin (0.959-0.969) because flat cheek skin genuinely has no dominant orientation --
     * confirmed against synthetic stripes, where the same code returns 0.96 isotropic,
     * 0.73 for clear stripes and 0.00 for strong ones. A faithful implementation would be
     * correctly named and more confounded. So the computation is unchanged and the NAMES
     * are corrected, which is the part that was false.
     */
    calculateSurfaceFeatures(imageData, sobelResults, width, height, roi = null) {
        // 1. Orientation concentration
        // Uses Sobel gradients to find dominant orientations (wrinkles/lines) strictly inside the face ROI
        const magnitude = sobelResults.magnitude;
        const histograms = new Float32Array(16); // 16 orientation bins
        let edgeCount = 0;

        const startX = roi ? roi.startX : Math.floor(width * 0.2);
        const endX = roi ? roi.endX : Math.floor(width * 0.8);
        const startY = roi ? roi.startY : Math.floor(height * 0.2);
        const endY = roi ? roi.endY : Math.floor(height * 0.8);

        for (let y = startY; y < endY; y++) {
            for (let x = startX; x < endX; x++) {
                const idx = y * width + x;
                if (magnitude[idx] > 30) {
                    // Was `const angle = x % 16` — that bins by pixel COLUMN, not by
                    // direction, so for any uniform scan the histogram is flat and
                    // "directionality" came out near 1/16 * 500 = 31 for every photo.
                    // Measured 26 Sep: texture CV 0.6% across ten repeats, stable because
                    // the term was effectively a constant. Bin by real gradient angle.
                    const ang = sobelResults.angles ? sobelResults.angles[idx] : 0;
                    const bin = Math.min(15, Math.floor((ang / Math.PI) * 16));
                    histograms[bin]++;
                    edgeCount++;
                }
            }
        }
        
        // Share of edges falling in the single most common orientation bin. Floors near
        // 100/16 = 6.25 (x500 -> 31) when orientation is uniform; saturates at 100.
        let maxBin = 0;
        histograms.forEach(h => { if (h > maxBin) maxBin = h; });
        const concentration = edgeCount > 0 ? maxBin / edgeCount : 0;

        // Mean Sobel magnitude over the face region. Called "coarseness" until Part 40.
        const edgeEnergy = Math.min(1, sobelResults.averageMagnitude / 100);

        return {
            // Old key names kept ALONGSIDE the honest ones so that entries saved before
            // Part 40 still render. Nothing new should read them.
            orientationConcentration: Math.min(100, concentration * 500),
            edgeEnergy: Math.min(100, edgeEnergy * 100),
            directionality: Math.min(100, concentration * 500),
            coarseness: Math.min(100, edgeEnergy * 100)
        };
    }

    /**
     * Analyze Pores and Texture using Sobel magnitude and Tamura features
     */
    analyzePoreMetrics(sobelResults, imageData, width, height, roi = null) {
        // NOT scale-corrected, deliberately. I assumed the pore and texture terms carried
        // the residual distance dependence and multiplied the Sobel magnitude by the face
        // scale. Measured on the same 20 photographs: it made things far worse.
        //     corr(face width, pore score)     -0.004  ->  -0.833
        //     corr(face width, texture score)  +0.008  ->  +0.452
        // These terms were already distance-invariant; the correction introduced the very
        // dependence it was meant to remove. Reverted. The residual +0.65 spot correlation
        // comes from somewhere else and is still unexplained.
        const avgMag = sobelResults.averageMagnitude;
        const surface = this.calculateSurfaceFeatures(imageData, sobelResults, width, height, roi);
        
        /*
         * The pore term that used to live here was removed on 3 Oct 2026. It was
         *     100 - 1.5 * mean(Sobel magnitude)
         * over a rectangle of the 600px canvas, where a pore is under a pixel wide, and it
         * responded 118x more strongly per feature to a hair than to a pore. Pores are now
         * counted at native resolution; see PoreDetect and measurePores().
         *
         * This function is kept for TEXTURE only. Note that `coarseness` below IS
         * averageMagnitude, so texture remains a restatement of the same scalar -- an
         * honesty problem recorded in Part 35 and not yet acted on.
         */
        
        /*
         * The FORMULA is deliberately unchanged, only the names. Every texture figure
         * already stored was produced by this arithmetic, and altering it would silently
         * make old and new entries incomparable in a metric whose only claim is change
         * over time. What was wrong was the label, and the label is what is fixed.
         */
        const textureScore = Math.min(95, Math.max(10,
            100 - (surface.edgeEnergy * 0.4 + surface.orientationConcentration * 0.4)));

        return {
            textureScore: textureScore,
            surface: surface,
            tamura: surface,          // legacy alias; pre-Part-40 code paths read this
            density: avgMag > 25 ? 'High' : avgMag > 15 ? 'Moderate' : 'Low'
        };
    }

    /**
     * Measure skin tone exactly as the training corpus was labelled.
     * Falls back to the previous whole-ROI mean if skin-tone-ita.js is absent.
     */
    measureSkinTone(imgElement, faceBox, sharpness = null) {
        const FST = { very_light: 'I', light: 'II', intermediate: 'III',
                      tan: 'IV', brown: 'V', dark: 'VI', NA: '?' };
        const w0 = imgElement.naturalWidth || imgElement.width || 600;
        const h0 = imgElement.naturalHeight || imgElement.height || 800;

        if (typeof SkinToneITA === 'undefined') {
            console.warn('[skin-tone] skin-tone-ita.js not loaded; using legacy mean-RGB path');
            return this.legacySkinTone(imgElement, faceBox, w0, h0, FST);
        }

        // iOS Safari refuses canvases beyond ~16.7 Mpx. Scale only if we must, and say so.
        const MAX_PX = 16000000;
        let w = w0, h = h0, scaled = false;
        if (w0 * h0 > MAX_PX) {
            const f = Math.sqrt(MAX_PX / (w0 * h0));
            w = Math.floor(w0 * f); h = Math.floor(h0 * f); scaled = true;
        }
        const cv = document.createElement('canvas');
        cv.width = w; cv.height = h;
        const cx = cv.getContext('2d', { willReadFrequently: true });
        cx.drawImage(imgElement, 0, 0, w, h);
        const img = cx.getImageData(0, 0, w, h);

        // roiPatches() takes the raw detector box and picks forehead and cheeks itself,
        // so the 12/10/15% shave applied to the blob/texture ROI must NOT be applied here.
        let box = null;
        if (faceBox) {
            const sx = w / w0, sy = h / h0;
            box = { x: Math.max(0, Math.floor(faceBox.x * sx)),
                    y: Math.max(0, Math.floor(faceBox.y * sy)),
                    width: Math.floor(faceBox.width * sx),
                    height: Math.floor(faceBox.height * sy) };
        }

        /*
         * Colour anchor. Without one, ITA measures the camera's white balance as
         * much as the skin: across the 20 Step 0 photographs of one face it spanned
         * 64 degrees, about 4.8 Chardon band widths, and assigned four of the six
         * bands to the same person.
         *
         * AUTO-DETECTION IS DELIBERATELY NOT USED. GreyReference.findReference()
         * exists and is exercised by the tests, but measured over 10 photographs
         * under 5 simulated casts it picked the wall instead of the card and made a
         * -14 deg error into -83 deg. Correcting to the wrong reference is far worse
         * than not correcting. Only a region the user has pinned is trusted.
         */
        const ref = this.resolveColourReference(img, w, h);
        const r = SkinToneITA.measure(img, box, ref && ref.gains);

        // Chardon cuts are hard edges on a continuous quantity, and the measurement has a
        // standard deviation of 1.12 degrees (10 repeats, 26 Sep). Two of those ten repeats
        // fell in a different band from the other eight purely because the mean sat 0.8
        // degrees from the 41-degree boundary. Report the doubt instead of hiding it.
        // Grade the capture FIRST: the width of the doubt depends on the light the photo
        // was taken in, so the borderline test has to use the SD that matches the capture.
        // Distance, taken from the SAME box the analysis ROI is built on, so the
        // number the gate judges is the number that actually drives the pore, texture
        // and spot figures. box is in canvas coordinates and w is the canvas width, so
        // the ratio survives the iOS 16.7 Mpx downscale above unchanged.
        const faceFrac = (box && w > 0 && isFinite(box.width)) ? (box.width / w) : NaN;
        const refFaceFrac = this.personalFaceFracRef();
        const g = this.constructor.gradeCapture(r.L, r.cheekGap, faceFrac, refFaceFrac,
                                               sharpness, this.personalSharpnessRef());
        const sd = g.itaSD;

        const CUTS = [55, 41, 28, 10, -30];
        let nearest = Infinity;
        for (const c of CUTS) nearest = Math.min(nearest, Math.abs(r.ITA - c));
        const borderline = isFinite(r.ITA) && nearest < sd;

        return Object.assign({}, r, {
            reference: ref ? { used: !!ref.gains, reject: ref.reject || null,
                               gains: ref.gains || null, mean: ref.mean } : null,
            quality: g.quality,
            issues: g.issues,
            sharpness: g.sharpness,
            sharpnessIssues: g.sharpnessIssues || [],
            itaSD: sd,
            borderline: borderline,
            distanceToBand: isFinite(nearest) ? +nearest.toFixed(2) : null,
            faceFrac: g.faceFrac,
            refFaceFrac: g.refFaceFrac,
            lightQuality: g.lightQuality,
            distanceIssues: g.distanceIssues,
            distanceAssessed: g.distanceAssessed,
            poreDrift: g.poreDrift,
            fstNumeral: FST[r.band] || '?',
            measuredAt: { width: w, height: h, downscaled: scaled },
            method: 'ita-median-skinmask'
        });
    }

    /** Where the user says the colour card is, in fractions of the frame. */
    static COLOUR_REF_KEY = 'dearskin.colourRef.v1';

    static getColourRef() {
        try {
            const v = JSON.parse(localStorage.getItem(this.COLOUR_REF_KEY) || 'null');
            return (v && isFinite(v.x) && isFinite(v.y) && isFinite(v.w) && isFinite(v.h)) ? v : null;
        } catch (e) { return null; }
    }

    static setColourRef(rect) {
        try {
            if (rect) localStorage.setItem(this.COLOUR_REF_KEY, JSON.stringify(rect));
            else localStorage.removeItem(this.COLOUR_REF_KEY);
        } catch (e) { console.warn('could not store the colour reference', e); }
    }

    /**
     * Turn the pinned region into von Kries gains, or explain why not.
     * Returns null when no reference has been set at all, so an untouched install
     * behaves exactly as before.
     */
    resolveColourReference(imageData, width, height) {
        if (typeof GreyReference === 'undefined') return null;
        const rect = this.constructor.getColourRef();
        if (!rect) return null;

        const region = { x: rect.x * width, y: rect.y * height,
                         w: rect.w * width, h: rect.h * height };
        const patch = GreyReference.pinRegion(imageData, width, height, region);
        if (!patch) return { reject: 'the pinned area is off the frame' };
        if (patch.reject) return { reject: patch.reject, mean: patch.mean };

        const gains = GreyReference.gainsFor(patch.rgb);
        if (!gains.plausible) {
            return { reject: 'the card reads too far from neutral to trust', mean: patch.mean };
        }
        return { gains: gains, mean: patch.mean };
    }

    /** Pre-2026-09 behaviour, kept only as a fallback path. */
    legacySkinTone(imgElement, faceBox, w0, h0, FST) {
        const cv = document.createElement('canvas');
        cv.width = 600; cv.height = Math.round(h0 * (600 / w0));
        const cx = cv.getContext('2d');
        cx.drawImage(imgElement, 0, 0, cv.width, cv.height);
        const d = cx.getImageData(0, 0, cv.width, cv.height).data;
        let tR = 0, tG = 0, tB = 0, n = 0;
        for (let i = 0; i < d.length; i += 32) { tR += d[i]; tG += d[i + 1]; tB += d[i + 2]; n++; }
        const lab = this.rgbToLab(tR / n, tG / n, tB / n);
        const ita = this.calculateITA(lab.L, lab.b);
        const f = this.getFitzpatrickType(ita);
        return { L: lab.L, a: lab.a, b: lab.b, ITA: ita, band: f.label.toLowerCase(),
                 bandLabel: f.label, fstNumeral: f.type, skinPx: n,
                 method: 'legacy-mean-rgb', usedFallback: true };
    }

    /**
     * Analyze skin using Lab color space and research-backed metrics
     */
    async analyzeSkin(imgElement, faceBox = null, landmarks = null) {
        // Processing animation time
        await new Promise(resolve => setTimeout(resolve, 1000));

        // Standardize the analysis dimensions to a target width of 600px, preserving the aspect ratio.
        // This guarantees that the exact same photo will ALWAYS yield the exact same deterministic results,
        // completely unaffected by responsive CSS sizing, device screen width, browser zoom, or device orientations.
        const originalWidth = imgElement.naturalWidth || imgElement.width || 600;
        const originalHeight = imgElement.naturalHeight || imgElement.height || 800;
        
        const targetWidth = 600;
        const scaleFactor = targetWidth / originalWidth;
        const targetHeight = Math.round(originalHeight * scaleFactor);

        const canvas = document.createElement('canvas');
        const ctx = canvas.getContext('2d');
        canvas.width = targetWidth;
        canvas.height = targetHeight;
        
        // Draw the image scaled to our standard deterministic resolution
        ctx.drawImage(imgElement, 0, 0, targetWidth, targetHeight);

        const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);

        // Dynamic ROI (Region of Interest) based on face-api coordinates or fallback proportions
        let startX = Math.floor(targetWidth * 0.2);
        let endX = Math.floor(targetWidth * 0.8);
        let startY = Math.floor(targetHeight * 0.2);
        let endY = Math.floor(targetHeight * 0.8);

        if (faceBox) {
            // Scale original faceBox coordinates to our standardized 600px canvas size
            const scaleX = targetWidth / originalWidth;
            const scaleY = targetHeight / originalHeight;

            startX = Math.max(0, Math.floor(faceBox.x * scaleX));
            endX = Math.min(targetWidth, Math.ceil((faceBox.x + faceBox.width) * scaleX));
            startY = Math.max(0, Math.floor(faceBox.y * scaleY));
            endY = Math.min(targetHeight, Math.ceil((faceBox.y + faceBox.height) * scaleY));

            // Shave off a light margin (12% horizontal, 10-15% vertical) to isolate pure skin and avoid hair, ears, or background contamination
            const boxW = endX - startX;
            const boxH = endY - startY;
            startX = Math.floor(startX + boxW * 0.12);
            endX = Math.ceil(endX - boxW * 0.12);
            startY = Math.floor(startY + boxH * 0.1);
            endY = Math.ceil(endY - boxH * 0.15); // Shave slightly more at bottom to clear neck/chin edges
        }

        let roi = { startX, endX, startY, endY };
        let roiSource = faceBox ? 'box' : 'fallback';

        /*
         * Prefer the landmark-anchored region. The box path above stays as the fallback
         * for photos where landmarks are unavailable (older capture paths, a detection
         * that returned a box but no landmarks), so nothing loses its measurement.
         */
        const lmRoi = ProgressManager.roiFromLandmarks(landmarks, scaleFactor,
                                                       targetWidth, targetHeight);
        if (lmRoi) { roi = lmRoi; roiSource = 'landmarks'; }

        // Everything below is measured inside `roi`, and `roi` is only the face when a
        // box was found. Carried to the end of this method so the results can be marked.
        const faceFound = !!(faceBox && isFinite(faceBox.width) && faceBox.width > 0
                                     && isFinite(faceBox.height) && faceBox.height > 0);
        
        // Internal replication. The face box itself moves between photographs — across the
        // ten Set A repeats the detector placed x from 413 to 531 and the width from 1430 to
        // 1526 on an unmoving face. Counting at three slightly different ROI placements and
        // taking the median removes the app's dependence on exactly where the box landed.
        const jitterRuns = this.constructor.jitterROI(roi).map(rj => {
            const blobs = this.detectSpotsCompat(imageData, canvas.width, canvas.height, rj);
            return { n: blobs.length, blobs, roi: rj };
        });
        const medianRun = jitterRuns.slice().sort((a, b) => a.n - b.n)[1];
        const detectedBlobs = medianRun.blobs;
        const spotCount = medianRun.n;
        const spotSummary = this.describeSpots(detectedBlobs);
        // Hyperbolic, not linear-clamped. The old formula was
        //     max(10, min(95, 100 - spots*5))
        // which pinned at its floor of 10 from 18 spots upward, so for anyone with moderate
        // acne this term was a constant and carried none of its 25% of the aggregate.
        // Measured 26 Sep: 41 spots and 50 clusters both pinned, aggregate SD exactly 0.00.
        // score = 100 / (1 + n/C) is monotonic, never saturates, and halves at n = C.
        // Divisor tracks the count's scale. The old detector averaged 38.7 spots on
        // Set A and the curve used /40, putting a typical face near 50. The new
        // detector averages 21.5 on the same photographs because it no longer counts
        // eyebrows, so the divisor moves with it (40 x 21.5/38.7 ~ 22) and a typical
        // face stays near 50. Without this the score would jump ~15 points for
        // everyone on upgrade, which would look like improvement and would not be.
        const acneScore = Math.max(5, Math.min(99, 100 / (1 + spotCount / 22)));

        /*
         * The dark-cluster block was removed on 3 Oct 2026. detectMelaninClusters() flagged
         * every sampled pixel with L* < 55 -- an absolute threshold, no local background,
         * no skin mask -- so its detections sat on a 22px sampling lattice over whatever
         * part of the face happened to be in shadow. 44% of the analysed region qualified.
         * It did not move when 35 cosmetic marks were applied (45.3 -> 47.0, inside its own
         * gate of 4.47), and the overlay showed its detections avoiding the actual marks.
         * It was measuring face lightness and reporting it as a count. See RUNBOOK Part 34.
         *
         * Rebuilding it on spot-detect.js was considered and rejected: that detector
         * classified 123 of 123 detections on the validation set as `dark` and none as
         * `red` (tDark 3 against tRed 9), so a 'dark spots' card derived from it would have
         * duplicated the acne count exactly. Retuning tRed to manufacture a split would be
         * inventing a threshold to justify keeping a card.
         */

        /*
         * Pores are counted at NATIVE resolution on two cheek patches, NOT from the Sobel
         * average below. The old poreScore was 100 - 1.5 * mean(Sobel) over a rectangle of
         * this 600px canvas, where a pore is under a pixel; see Part 35 and pore-detect.js.
         * The Sobel/Tamura block is retained because the TEXTURE card still reads from it.
         */
        const poreMeasure = ProgressManager.measurePores(imgElement, landmarks);

        // Sobel + Tamura Feature Extraction (Texture; pores no longer)
        // The whole-face Sobel pass is no longer run: the texture card was its last reader
        // and was removed on 8 Oct 2026 (Part 49). The methods remain, uncalled.

        // Skin tone: measured by the same procedure that labelled the training corpus
        // (js/skin-tone-ita.js — forehead + cheek patches, YCrCb/HSV skin gate, median
        // per-pixel CIE Lab, ITA, Chardon bands). Verified bit-exact against the Python
        // reference on 30 images spanning all six bands: worst |dITA| 1.8e-13 degrees.
        //
        // Deliberately measured on the ORIGINAL pixels, not the 600px canvas used for the
        // other metrics: resampling shifts ITA by a mean of 0.44 and up to 2.9 degrees,
        // against a narrowest band width of 13 degrees. The other metrics keep the 600px
        // canvas because they are relative scores with no external definition to match.
        /*
         * The pore pass has already measured sharpness on a cheek patch at native
         * resolution, which is a better focus figure than anything the 600px canvas could
         * give. Hand it to the tone measurement so gradeCapture can grade focus too.
         */
        const tone = this.measureSkinTone(imgElement, faceBox,
            (poreMeasure && !poreMeasure.unresolvable) ? poreMeasure.sharpness : null);
        const lab = { L: tone.L, a: tone.a, b: tone.b };
        const ita = tone.ITA;
        const fst = { type: tone.fstNumeral, label: tone.bandLabel };

        /*
         * Erythema, from a* -- the haemoglobin-sensitive axis, taken from the NATIVE
         * resolution colour-corrected tone measurement, not the 600px canvas.
         *
         * THE PIECEWISE FORM IS GONE, AND IT WAS A BUG (Part 41). It read:
         *      a* > 15  ->  (a* - 10) / 30
         *      a* <= 15 ->   a* / 40
         * Those branches do not meet. At a* = 15 the score is 62.5; at a* = 15.01 it is
         * 83.3 -- a 20.8-point jump, 18 change-gate widths, across one hundredth of a
         * unit. Latent on this subject (a* runs 5.0-11.0 across all 15 validation frames,
         * nearest approach 4.0) but it fires for anyone more erythematous: rosacea,
         * inflammation, flushing -- precisely the people the card exists for. Two
         * photographs of such a face could differ by 20 points with no change in the skin.
         *
         * Replaced by the lower branch extended over the whole range. That branch, not the
         * upper one, is what every reading this project has ever produced used, so stored
         * history stays comparable: over a* in [0, 15] the old and new forms differ by
         * 0.0000 points. Only values above 15 change, and none has ever occurred here.
         *
         * The mapping itself is a PRESENTATION CHOICE, like the pore blend's 100/(1+d/C):
         * monotone, clamped, and not derived from any external scale. It is an index, not
         * a grade, and METRIC_EVIDENCE says so.
         */
        const rednessIndex = lab.a / 40;
        const rednessScore = Math.min(95, Math.max(10, 100 - (rednessIndex * 100)));

        // The blended index. Weights live in COMPOSITE, which also records what the
        // number is and is not; see the comment there before changing anything here.
        const aggregateScore = ProgressManager.compositeScore({
            redness: rednessScore,
            acne: acneScore,
            /*
             * The blend needs a 0-100 figure where higher is better; the measurement is a
             * density where higher is worse. 100/(1 + d/C) is monotonic and never pins,
             * the same form the spot count uses. C = 100 per cm2 is a PRESENTATION CHOICE
             * set near the observed density so a typical face lands mid-scale; it is not
             * derived from any reference and is recorded as such in METRIC_EVIDENCE.
             * A photo whose pores could not be measured passes null and is omitted from
             * the blend rather than scored as zero.
             */
            pores: (poreMeasure && !poreMeasure.unresolvable)
                     ? Math.max(5, Math.min(99, 100 / (1 + poreMeasure.perCm2 / 100)))
                     : null,
        });

        const result = {
            score: aggregateScore,
            // Which composite method produced `score`; scores across versions are not
            // differenced (COMPOSITE.scoreVersion).
            scoreVersion: ProgressManager.COMPOSITE.scoreVersion,
            // Which construction produced the analysis region. Recorded because a reading
            // taken through the box path carries roughly 3x the repeat noise of one taken
            // through the landmark path (Part 32/33), so a comparison that mixes the two
            // is not comparing like with like.
            roiSource: roiSource,
            skinType: {
                score: 100,
                value: fst.label,
                fst: fst.type,
                ita: Math.round(ita * 10) / 10,
                band: tone.band,
                skinPx: tone.skinPx,
                method: tone.method,
                borderline: !!tone.borderline,
                quality: tone.quality || 'good',
                issues: tone.issues || [],
                // Stored because the pore gate widens by how much the lighting CHANGED
                // between two photographs, and that cannot be recovered later. Only the
                // backfill path recorded it before.
                cheekGap: (tone.cheekGap === null || tone.cheekGap === undefined
                           || !isFinite(tone.cheekGap)) ? null : +tone.cheekGap.toFixed(1),
                // Stored with the entry because the next capture's distance verdict is
                // judged against the median of these.
                lightQuality: tone.lightQuality || tone.quality || 'good',
                detectInputSize: (typeof this._lastDetectInputSize === 'number')
                    ? this._lastDetectInputSize : null,
                faceFrac: (tone.faceFrac === undefined) ? null : tone.faceFrac,
                refFaceFrac: (tone.refFaceFrac === undefined) ? null : tone.refFaceFrac,
                distanceIssues: tone.distanceIssues || [],
                distanceAssessed: !!tone.distanceAssessed,
                poreDrift: (tone.poreDrift === undefined) ? null : tone.poreDrift,
                itaSD: tone.itaSD || ProgressManager.REPEATABILITY.ita,
                captureNote: ProgressManager.captureNoteText(tone),
                // Colour anchoring is the difference between a shade reading and a
                // reading of the room's lighting, so the card says which one this is.
                referenceNote: (() => {
                    const rf = tone.reference;
                    if (!rf) return 'No colour reference set. This shade is relative to '
                        + 'the lighting, so it is not comparable with entries shot elsewhere.';
                    if (rf.reject) return `Colour reference not usable: ${rf.reject}.`;
                    return 'Colour-anchored to your reference card.';
                })(),
                referenceUsed: !!(tone.reference && tone.reference.used),
                // The +/-SD used to be repeated here as well as in captureNote, which said
                // the same number twice on the same card.
                description: tone.borderline
                    ? `ITA ${Math.round(ita * 10) / 10}\u00B0 \u2014 on the ${fst.label} boundary`
                      + `, \u00B1${tone.distanceToBand}\u00B0 from the next band`
                      + (tone.quality === 'good'
                          ? ` (repeat measurement varies by \u00B1${tone.itaSD}\u00B0)` : '')
                    : `ITA ${Math.round(ita * 10) / 10}\u00B0 \u2192 ${fst.label}`
                      + ` (measured on ${tone.skinPx || 0} skin pixels)`
            },
            redness: {
                score: rednessScore,
                severity: rednessScore < 40 ? 'significant' : rednessScore < 70 ? 'moderate' : 'minimal',
                /*
                 * Was: 'Noticeable redness detected. Skin appears reactive.' That asserts a
                 * dermatological state from an erythema index with no external reference
                 * behind it. The index is reproducible (SD 0.42); what it corresponds to on
                 * a real face is unknown. Describe the measurement, not a condition.
                 */
                /*
                 * Part 44: the reading now names the standard it rests on (CIE a*) and
                 * whether THIS photo was colour-anchored, because a reading without the
                 * reference card is relative to the room's light and the user should know
                 * which kind they are looking at. It still describes a measurement, never
                 * a condition.
                 */
                description: `Erythema index ${Math.round(rednessScore)} of 100, from a* `
                    + `${(Math.round(lab.a * 10) / 10).toFixed(1)}, the standard colorimetric `
                    + `measure of redness (repeat photographs of unchanged skin vary by `
                    + `\u00B10.42). Higher is less red.`
                    + ((tone.reference && tone.reference.used)
                        ? ` Colour-anchored to your reference card.`
                        : (tone.reference && tone.reference.reject)
                        ? ` Your colour card could not be read in this photo, so this reading `
                          + `is relative to the room's lighting.`
                        : ` No reference card in this photo, so this reading is relative `
                          + `to the room's lighting.`)
                    + ` A measurement, not a diagnosis.`
            },
            acne: {
                score: acneScore,
                count: spotCount,
                severity: spotCount > 15 ? 'significant' : spotCount > 5 ? 'moderate' : 'minimal',
                summary: spotSummary,
                description: `${spotCount} spots detected \u2014 ${spotSummary}.`
                    + ` Counted by colour; not a medical assessment.`
            },
            pores: (() => {
                /*
                 * Reported as a density per cm2, because the patch is sized in inter-ocular
                 * units and therefore covers the same physical skin area at any distance.
                 * A raw count would still be a measure of how close the camera was.
                 */
                if (!poreMeasure) {
                    // Reached when the face was found but its eyes were not, so there is
                    // no inter-ocular distance to place or scale the cheek patches from.
                    // Distinct from "no face at all", which flags every card at once.
                    return { score: null, unmeasured: true,
                             description: 'Pores were not measured: your eyes could not be '
                                        + 'located in this photo, and the cheek patches are '
                                        + 'positioned and scaled from the distance between '
                                        + 'them. Face the camera straight on, with both '
                                        + 'eyes open and unobstructed, and retake.' };
                }
                if (poreMeasure.unresolvable) {
                    // Two different unresolvable cases, and they need different advice.
                    return { score: null, unmeasured: true,
                             description: poreMeasure.reason
                               ? `Pores were not measured: ${poreMeasure.reason}. Both `
                                 + `cheek patches were rejected as mostly not skin, which `
                                 + `usually means a blown-out highlight from a lamp or `
                                 + `window to one side. Use flat, even light and retake.`
                               : `Too far from the camera to resolve pores `
                                 + `(${poreMeasure.pxPerMM} px/mm; at least 6 is needed). `
                                 + `Move closer and retake.` };
                }
                return {
                    score: poreMeasure.perCm2,
                    count: poreMeasure.count,
                    perCm2: poreMeasure.perCm2,
                    sizeUm: poreMeasure.sizeUm,
                    pxPerMM: poreMeasure.pxPerMM,
                    sharpness: poreMeasure.sharpness,
                    description: `${poreMeasure.count} pore-scale features counted across `
                        + `two cheek patches, ${poreMeasure.perCm2} per cm\u00B2, at `
                        + `${poreMeasure.pxPerMM} px/mm. Counted on skin only at full `
                        + `resolution; a 0.3 mm pore is about `
                        + `${(0.3 * poreMeasure.pxPerMM).toFixed(1)} px here, a 0.05 mm one `
                        + `is not resolvable. Sensitive to focus \u2014 see the capture note.`
                        + ` Density checked against a published, expert-graded pore chart.`
                        + (poreMeasure.sizeUm
                            ? ` Median pore width ${poreMeasure.sizeUm} \u00B5m; below about `
                              + `250 \u00B5m the measurement stops responding, so that is a `
                              + `floor rather than a reading.`
                            : '')
                };
            })(),
        };

        /*
         * Every number above is derived from the face box. Without one, the ROI here
         * falls back to a fixed central-20-80% rectangle and roiPatches() in
         * skin-tone-ita.js falls back to a single central third of the frame, so the
         * readings describe whatever happens to sit in the middle of the picture.
         *
         * Measured 27 Sep over the 20 Step 0 photographs: the three frames with no box
         * produced the largest outliers in the set -- pore 3.6 and 5.7 SD below their
         * own groups, texture 5.8 SD below -- and every one of them was displayed as an
         * ordinary result. The values are kept on the object so nothing downstream has
         * to cope with a null, but they are flagged, and the renderers show a dash
         * instead of a number while the comparison view refuses to difference them.
         */
        if (!faceFound) {
            for (const k of ['skinType', 'redness', 'acne', 'pores']) {
                if (result[k]) result[k].unmeasured = true;
            }
            result.scoreUnmeasured = true;
            if (result.skinType) result.skinType.captureNote = ProgressManager.NO_FACE_NOTE;
        }
        return result;
    }

    /**
     * Get severity level
     */
    getSeverity(random) {
        if (random < 0.33) return 'minimal';
        if (random < 0.66) return 'moderate';
        return 'significant';
    }

    /**
     * Display analysis results
     */
    displayAnalysis(analysis) {
        const resultsContainer = document.getElementById('analysisResults');
        const grid = document.getElementById('analysisGrid');

        const concerns = [
            { key: 'skinType', label: 'Skin Type', icon: '🧬' },
            { key: 'redness', label: 'Redness', icon: '🌡️' },
            { key: 'acne', label: 'Acne & Lesions', icon: '🔴' },
            { key: 'pores', label: 'Pores', icon: '⚪' }
            // texture removed 8 Oct 2026 (Part 49). Old entries keep the field; this list
            // not naming it is what keeps it off the screen, as with darkSpots.
        ];

        // The previous saved photo, for the "since last photo" levels. The photo on screen
        // is not saved yet, so the newest stored entry is the one before it.
        const prevAnalysis = (Array.isArray(this.entries) && this.entries.length)
            ? this.entries.reduce((a, b) => ((b.timestamp || 0) > (a.timestamp || 0) ? b : a)).analysis
            : null;
        const esc = (t) => String(t == null ? '' : t)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

        grid.innerHTML = concerns.map(concern => {
            const data = analysis[concern.key] || {};
            const unmeasured = !!data.unmeasured;
            const c = ProgressManager.simpleCard(concern.key, analysis, prevAnalysis);
            const ev = ProgressManager.METRIC_EVIDENCE[concern.key] || {};
            const ed = ProgressManager.evidenceDisplay(concern.key, data, unmeasured);

            return `
                <div class="analysis-card simple-card ${concern.key === 'skinType' ? 'skin-type-card' : ''} ${concern.key === 'acne' ? 'count-card' : ''}">
                    <button type="button" class="card-info-btn" aria-expanded="false"
                            aria-label="More about ${concern.label}">
                        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
                            <circle cx="12" cy="12" r="10"></circle>
                            <line x1="12" y1="16" x2="12" y2="11"></line>
                            <line x1="12" y1="7.5" x2="12.01" y2="7.5"></line>
                        </svg>
                    </button>
                    <div class="analysis-icon">${concern.icon}</div>
                    <div class="analysis-info">
                        <div class="analysis-label">${concern.label}${ed.badge
                            ? ` <span class="analysis-badge">${ed.badge}</span>` : ''}</div>
                        <div class="analysis-value-row">
                            <span class="analysis-value">${esc(c.value)}</span>
                            ${c.unit ? `<span class="analysis-unit">${esc(c.unit)}</span>` : ''}
                        </div>
                        ${c.level ? `<span class="level-chip ${c.tone}">${esc(c.level)}</span>` : ''}
                        <div class="analysis-sentence">${esc(c.sentence)}</div>
                        ${c.alert ? `<div class="analysis-alert">⚠️ ${esc(c.alert)}</div>` : ''}
                        ${c.ok ? `<div class="analysis-ok">${esc(c.ok)}</div>` : ''}
                        <div class="analysis-details">
                            ${ev.repeatability ? `<p><strong>Repeat photos vary by:</strong> ${ev.repeatability}</p>` : ''}
                            <p>${ProgressManager.unmeasuredReason(data, unmeasured)}</p>
                            ${ed.note ? `<p>${ed.note}</p>` : ''}
                            ${data.captureNote ? `<p>⚠️ ${data.captureNote}</p>` : ''}
                            ${data.referenceNote ? `<p>${data.referenceUsed ? '✓' : 'ℹ️'} ${data.referenceNote}</p>` : ''}
                            ${ev.referenceBasis ? `<p class="details-source"><strong>Checked against:</strong> ${ev.referenceBasis}</p>` : ''}
                        </div>
                    </div>
                </div>
            `;
        }).join('');

        resultsContainer.style.display = 'block';
    }

    /**
     * Remove current photo
     */
    removeCurrentPhoto() {
        const previewContainer = document.getElementById('progressPhotoPreview');
        const logBtn = document.getElementById('btnLogProgress');
        const resultsContainer = document.getElementById('analysisResults');
        const modal = document.getElementById('logProgressModal');
        const fileInput = document.getElementById('progressPhotoInput');

        if (modal) modal.classList.remove('active');
        previewContainer.style.display = 'none';
        if (logBtn) logBtn.style.display = 'inline-flex';
        resultsContainer.style.display = 'none';
        fileInput.value = '';
        this.currentPhoto = null;
    }

    /**
     * Save progress entry to database (both IndexedDB and Firestore)
     */
    /** Lock or release the save button. One owner, so it can never be left dead. */
    setSaveLocked(locked) {
        const b = document.getElementById('saveProgressPhoto');
        if (!b) return;
        b.disabled = locked;
        b.style.pointerEvents = locked ? 'none' : '';
        b.style.opacity = locked ? '0.5' : '';
    }

    /**
     * Re-entrancy guard. A second tap on Save Progress used to start a second run:
     * the confirmation dialog was awaited BEFORE the button was locked (so that
     * declining left the button live), which also left it live for the length of the
     * dialog. Two taps opened two dialogs; answering the top one saved the entry and
     * left the other on screen, and answering that one saved a DUPLICATE.
     *
     * The button is now locked for the whole run, dialog included, and released
     * explicitly when the user declines.
     */
    async saveProgressEntry() {
        if (!this.currentPhoto) return;
        if (this._saving) return;          // a run is already in flight
        this._saving = true;
        this.setSaveLocked(true);
        try {
            await this._runSave();
        } finally {
            this._saving = false;
        }
    }

    async _runSave() {
        // A 'poor' capture is one the gate found a severe fault in: lit from one side,
        // too dark, blown out, or shot from a distance far enough from the user's own
        // framing to move the pore and spot figures. Ask before it joins the timeline,
        // where it will be compared against better captures. 'fair' and 'good' save
        // silently -- the note on the card is warning enough for those.
        const st = this.currentPhoto.analysis && this.currentPhoto.analysis.skinType;
        if (st && st.quality === 'poor' && typeof showConfirm === 'function') {
            const ok = await showConfirm('Save anyway?', ProgressManager.saveWarningText(st),
                                         'Save anyway', 'Go back');
            if (!ok) {
                this.setSaveLocked(false);   // declined: hand the button back
                return;
            }
        }

        // Every path out of here must go through setSaveLocked(false) or dispose of
        // the photo entirely.
        const detectionStatus = document.getElementById('detectionStatus');
        
        if (detectionStatus) {
            detectionStatus.innerHTML = '<div class="spinner"></div><span>☁️ Syncing to Cloud...</span>';
            detectionStatus.className = 'detection-status analyzing';
        }

        const notesEl = document.getElementById('progressNotes');
        const notes = notesEl ? notesEl.value.trim() : '';
        let sentiment = { score: 0, label: 'Neutral', icon: '😐' };

        if (notes && window.sentimentEngine) {
            sentiment = window.sentimentEngine.analyze(notes);
        }

        let entry = null;

        try {
            // Stage 0: Yield immediately to ensure 'Syncing...' message is painted
            await new Promise(r => requestAnimationFrame(r));

            /*
             * Stage 1: compress ONCE, then use that one image everywhere.
             *
             * This used to run AFTER the entry object was built, and it assigned the
             * result only to this.currentPhoto.imageData -- the copy sent to the cloud.
             * entry.imageUrl therefore kept the untouched camera frame, so IndexedDB
             * stored the full-resolution base64 and the cloud got the small one. Exactly
             * backwards, and about 50x heavier: a 2316x3088 iPhone frame is several MB of
             * base64 per entry, and renderEntryCard() then decodes every one of them at
             * full size into a 180px thumbnail. That is what made the whole Progress
             * screen feel slow, not just the save.
             *
             * 1024px is enough for everything the stored copy is used for: the thumbnail,
             * the comparison view, and backfillCaptureQuality()'s re-measurement (median
             * L* and cheek gap are per-pixel medians over large patches and barely move
             * under downscaling -- see Part 5e).
             */
            let imageForEntry = this.currentPhoto.imageData;
            if (window.ImageUtils) {
                const before = imageForEntry.length;
                imageForEntry = await ImageUtils.compressImage(this.currentPhoto.imageData, 1024, 0.75);
                this.currentPhoto.imageData = imageForEntry;
                console.log(`🖼️ image ${(before/1048576).toFixed(2)}MB -> `
                          + `${(imageForEntry.length/1048576).toFixed(2)}MB base64`);
                await new Promise(r => requestAnimationFrame(r)); // Yield after compression
            }

            entry = {
                timestamp: Date.now(),
                date: new Date().toISOString().split('T')[0],
                analysis: JSON.parse(JSON.stringify(this.currentPhoto.analysis)), // Deep copy
                imageUrl: imageForEntry,
                notes: notes,
                sentiment: sentiment
            };

            // Stage 2: Save to IndexedDB (Offline first)
            const localId = await this.addProgressEntry(entry);
            entry.id = localId;
            await new Promise(r => requestAnimationFrame(r)); // Yield after local save

            /*
             * Stage 3: Cloud sync -- best effort, and it must NEVER hold the UI.
             *
             * By this point the entry is already in IndexedDB, so the save has
             * succeeded whatever the network does. Firebase calls carry no
             * client-side timeout: Firestore queues writes while offline and its
             * promise simply never settles, so `await` here froze the modal on
             * the "Syncing to Cloud..." spinner indefinitely, with no way out.
             *
             * The sync is started, allowed up to CLOUD_TIMEOUT_MS, and then the
             * UI moves on. The promise is not cancelled -- if it completes later
             * it still writes the firestoreId back.
             */
            const CLOUD_TIMEOUT_MS = 12000;
            const imageForCloud = entry.imageUrl;   // the same compressed image, already in hand
            let cloudDone = false;
            const cloudSync = Promise.resolve()
                .then(() => StorageManager.addProgressEntry(entry, imageForCloud))
                .then((firestoreEntry) => {
                    cloudDone = true;
                    if (!firestoreEntry) return;
                    console.log('✅ Progress synced to Firebase:', firestoreEntry.id);
                    try {
                        const tx = this.db.transaction(['progressEntries'], 'readwrite');
                        tx.objectStore('progressEntries').put({ ...entry, firestoreId: firestoreEntry.id });
                    } catch (e) {
                        console.warn('Could not record the Firestore id locally:', e);
                    }
                })
                .catch((firebaseError) => {
                    cloudDone = true;
                    console.warn('Could not sync to Firebase:', firebaseError);
                });

            await Promise.race([
                cloudSync,
                new Promise(r => setTimeout(r, CLOUD_TIMEOUT_MS))
            ]);
            if (!cloudDone) {
                console.warn(`Cloud sync still running after ${CLOUD_TIMEOUT_MS}ms; continuing. `
                           + 'The entry is saved locally and will sync in the background.');
            }

            // Final Stage: UI Refresh (Optimistic Prepending)
            await new Promise(r => requestAnimationFrame(r)); // Yield before UI update
            const dateStr = formatDate(entry.timestamp, 'long');
            this.showToast(cloudDone
                ? `Progress for ${dateStr} saved successfully! 🎉`
                : `Progress for ${dateStr} saved. Still syncing to the cloud in the background.`,
                'success');
            
            const timeline = document.getElementById('progressTimeline');
            if (timeline) {
                const emptyState = timeline.querySelector('.empty-state');
                if (emptyState) emptyState.remove();

                const cardHtml = this.renderEntryCard(entry);
                const tempDiv = document.createElement('div');
                tempDiv.innerHTML = cardHtml;
                const newCard = tempDiv.firstElementChild;
                newCard.classList.add('new-entry-animation');
                
                timeline.insertBefore(newCard, timeline.firstChild);
                this.setupTimelineEventListeners();
            }

            // Close modal
            const modal = document.getElementById('logProgressModal');
            if (modal) modal.classList.remove('active');

            this.removeCurrentPhoto();
        } catch (error) {
            // Release the lock FIRST. Without it the button stayed disabled at 50% opacity
            // with pointer-events none, so one failed save killed it until the photo was
            // removed and re-added. It is first rather than last because anything after it
            // that throws would leave the button dead again -- which is exactly what a test
            // stub for showToast did.
            this.setSaveLocked(false);
            console.error('Error saving progress:', error);
            const ds = document.getElementById('detectionStatus');
            if (ds) {
                ds.innerHTML = '<span>Could not save. Check your connection and try again.</span>';
                ds.className = 'detection-status error';
            }
            try { this.showToast('Failed to save progress', 'error'); } catch (e) {}
        }
    }

    /**
     * Add progress entry to IndexedDB
     */
    /**
     * Face box only -- no canvas drawing, no UI side effects. detectFace() paints the
     * blue brackets onto #faceDetectionCanvas, which is wrong for a background pass
     * over stored photos.
     */
    async detectFaceBoxQuiet(imgElement) {
        if (!this.modelsLoaded || typeof faceapi === 'undefined') return null;
        try {
            for (const size of this.constructor.DETECT_SIZES) {
                const det = await this.detectGuarded(imgElement, size, 'box');
                if (det) { this._lastDetectInputSize = size; return det.box; }
            }
            this._lastDetectInputSize = null;
            return null;
        } catch (e) {
            console.warn('[backfill] face detection failed:', e);
            return null;
        }
    }

    /**
     * Add `faceFrac` to stored entries that predate the distance gate.
     *
     * Separate from backfillCaptureQuality() on purpose. That method only visits
     * entries whose grade is missing or 'ungraded', because a real grade is not worth
     * recomputing -- but EVERY pre-27-Sep entry lacks faceFrac, including the properly
     * graded ones, and without them the personal framing reference can never reach its
     * three-entry minimum from history alone.
     *
     * Writes `faceFrac` and `detectInputSize` and NOTHING else. The grade, the note,
     * the shade reading and every metric are left exactly as first recorded: this adds
     * a measurement that was not taken at the time, it does not revise one that was.
     */
    async backfillFaceFrac(entries) {
        if (!entries || !entries.length) return 0;
        for (let i = 0; i < 40 && !this.modelsLoaded; i++) {
            await new Promise(r => setTimeout(r, 250));      // up to 10s, then give up
        }
        if (!this.modelsLoaded) return 0;

        let changed = 0;
        for (const entry of entries) {
            const st = entry && entry.analysis && entry.analysis.skinType;
            if (!st) continue;
            if (typeof st.faceFrac === 'number' && isFinite(st.faceFrac)) continue;
            try {
                const src = entry.imageUrl || entry.imageData;
                if (!src) continue;
                const im = await this.loadImage(src);
                const box = await this.detectFaceBoxQuiet(im);
                const w = im.naturalWidth || im.width;
                if (!box || !(w > 0) || !isFinite(box.width)) {
                    // No box, so no framing measurement. Leave the field absent rather
                    // than writing null, so a later pass can try again.
                    continue;
                }
                st.faceFrac = +(box.width / w).toFixed(4);
                if (typeof this._lastDetectInputSize === 'number') {
                    st.detectInputSize = this._lastDetectInputSize;
                }
                await this.persistEntryAnalysis(entry);
                changed++;
            } catch (e) {
                console.warn('[backfill] could not measure framing for entry', entry.id, e);
            }
            await new Promise(r => requestAnimationFrame(r));   // keep the UI responsive
        }
        if (changed) {
            console.log(`[backfill] added framing to ${changed} stored entr`
                      + `${changed === 1 ? 'y' : 'ies'}`);
        }
        return changed;
    }

    /** Load a data URL / object URL into an <img> that has finished decoding. */
    loadImage(src) {
        return new Promise((resolve, reject) => {
            const im = new Image();
            im.onload = () => resolve(im);
            im.onerror = () => reject(new Error('image failed to load'));
            im.src = src;
        });
    }

    /**
     * Entries saved before 26 Sep 2026 carry no capture grade, so a shade reading taken
     * in bad light is indistinguishable from one taken in good light. The stored photo is
     * still there, so the grade can be recovered: re-detect the face, re-run the ITA
     * measurement, and grade from median L* and the cheek gap.
     *
     * Only the *quality* fields are written. ITA, the band and every other metric are left
     * exactly as first recorded -- this annotates history, it does not rewrite it. An entry
     * whose photo or face cannot be recovered is marked 'ungraded' rather than left blank,
     * so an unverified reading never passes for a verified one.
     *
     * Note: for a cloud-only entry the stored image may be the 1024px compressed copy.
     * Median L* and the cheek gap are per-pixel medians over large patches and barely move
     * under downscaling, so the grade holds; the pixel count does not, and is not used here.
     */
    async backfillCaptureQuality(entries) {
        if (typeof SkinToneITA === 'undefined' || !entries || !entries.length) return 0;

        // Without the face models every entry grades 'ungraded', which is technically honest
        // but useless. The models load asynchronously at startup, so give them a moment.
        for (let i = 0; i < 40 && !this.modelsLoaded; i++) {
            await new Promise(r => setTimeout(r, 250));      // up to 10s, then proceed anyway
        }
        let changed = 0;
        for (const entry of entries) {
            const st = entry && entry.analysis && entry.analysis.skinType;
            // 'ungraded' means a previous pass could not measure the lighting (usually the
            // face models were not up yet). That is worth retrying; a real grade is not.
            if (!st || (st.quality && st.quality !== 'ungraded')) continue;

            let g = null;
            try {
                const src = entry.imageUrl || entry.imageData;
                if (!src) throw new Error('no stored image');
                const im = await this.loadImage(src);
                const box = await this.detectFaceBoxQuiet(im);

                const cv = document.createElement('canvas');
                cv.width = im.naturalWidth || im.width;
                cv.height = im.naturalHeight || im.height;
                const cx = cv.getContext('2d', { willReadFrequently: true });
                cx.drawImage(im, 0, 0, cv.width, cv.height);
                const r = SkinToneITA.measure(cx.getImageData(0, 0, cv.width, cv.height), box);
                /*
                 * Stored entries are graded against the absolute floor only, with no
                 * personal reference. A reference built from a history that is itself
                 * half-graded would move as the backfill progressed, so the same
                 * photograph could get a different verdict depending on where in the
                 * queue it happened to sit. The floor needs no history and cannot drift.
                 */
                const bff = (box && cv.width > 0 && isFinite(box.width))
                    ? (box.width / cv.width) : NaN;
                g = this.constructor.gradeCapture(r.L, r.cheekGap, bff, NaN);
                g.meanL = isFinite(r.L) ? +r.L.toFixed(1) : null;
                g.cheekGap = (r.cheekGap === null || r.cheekGap === undefined) ? null
                             : +r.cheekGap.toFixed(1);
            } catch (e) {
                console.warn('[backfill] could not grade entry', entry.id, e);
                g = { quality: 'ungraded', issues: ['lighting not measured'],
                      itaSD: this.constructor.REPEATABILITY.itaPoorLight,
                      lightQuality: 'ungraded', faceFrac: null, refFaceFrac: null,
                      distanceIssues: [], distanceAssessed: false, poreDrift: null };
            }

            st.quality = g.quality;
            st.issues = g.issues;
            st.itaSD = g.itaSD;
            st.captureNote = this.constructor.captureNoteText(g);
            st.qualityBackfilled = true;                  // grade added later, not at capture
            if (g.meanL !== undefined) st.meanL = g.meanL;
            if (g.cheekGap !== undefined) st.cheekGap = g.cheekGap;
            if (g.faceFrac !== undefined) st.faceFrac = g.faceFrac;
            if (g.lightQuality !== undefined) st.lightQuality = g.lightQuality;
            if (typeof this._lastDetectInputSize === 'number') {
                st.detectInputSize = this._lastDetectInputSize;
            }
            st.distanceIssues = g.distanceIssues || [];
            st.distanceAssessed = !!g.distanceAssessed;
            st.poreDrift = (g.poreDrift === undefined) ? null : g.poreDrift;

            await this.persistEntryAnalysis(entry);
            changed++;
            await new Promise(r => requestAnimationFrame(r));   // keep the UI responsive
        }
        if (changed) console.log(`[backfill] graded ${changed} stored entr${changed === 1 ? 'y' : 'ies'}`);
        return changed;
    }

    /**
     * Shrink oversized images already in IndexedDB.
     *
     * Entries saved before 27 Sep stored the untouched camera frame -- several MB of
     * base64 each -- because compression ran after the entry was built and only
     * updated the copy bound for the cloud. Those entries are still heavy, and the
     * timeline decodes every one of them at full resolution to draw a thumbnail.
     * This re-encodes them in place at the same 1024px the save path now uses.
     *
     * Only the image is touched; analysis, notes, sentiment and timestamps are left
     * exactly as recorded. An entry that cannot be re-encoded is skipped, not damaged.
     */
    async compactStoredImages(entries) {
        if (!window.ImageUtils || !entries || !entries.length) return 0;
        const LIMIT = 400 * 1024;          // base64 chars; ~300KB of actual image
        let done = 0, savedBytes = 0;
        for (const entry of entries) {
            const src = entry.imageUrl || entry.imageData;
            if (!src || src.length <= LIMIT) continue;
            try {
                const small = await ImageUtils.compressImage(src, 1024, 0.75);
                if (!small || small.length >= src.length) continue;   // no gain, leave it
                savedBytes += src.length - small.length;
                entry.imageUrl = small;
                if (entry.imageData) entry.imageData = small;
                await this.persistEntryImage(entry, small);
                done++;
            } catch (e) {
                console.warn('[compact] could not shrink entry', entry.id, e);
            }
            await new Promise(r => requestAnimationFrame(r));   // keep the UI responsive
        }
        if (done) {
            console.log(`[compact] shrank ${done} stored image(s), `
                      + `freeing ${(savedBytes / 1048576).toFixed(1)}MB of base64`);
        }
        return done;
    }

    /** Write a shrunken image back to IndexedDB, leaving every other field alone. */
    async persistEntryImage(entry, image) {
        const key = entry.localId != null ? entry.localId : entry.id;
        if (!this.db || typeof key !== 'number') return;
        try {
            await new Promise((resolve, reject) => {
                const tx = this.db.transaction(['progressEntries'], 'readwrite');
                const store = tx.objectStore('progressEntries');
                const get = store.get(key);
                get.onsuccess = () => {
                    const rec = get.result;
                    if (!rec) return resolve();
                    rec.imageUrl = image;
                    if (rec.imageData) rec.imageData = image;
                    const put = store.put(rec);
                    put.onsuccess = () => resolve();
                    put.onerror = () => reject(put.error);
                };
                get.onerror = () => reject(get.error);
            });
        } catch (e) {
            console.warn('[compact] could not persist shrunken image for', key, e);
        }
    }

    /** Write an entry's (mutated) analysis back to IndexedDB. Best-effort. */
    async persistEntryAnalysis(entry) {
        const key = entry.localId != null ? entry.localId : entry.id;
        if (!this.db || typeof key !== 'number') return;      // cloud-only entry: nothing local to update
        try {
            await new Promise((resolve, reject) => {
                const tx = this.db.transaction(['progressEntries'], 'readwrite');
                const store = tx.objectStore('progressEntries');
                const get = store.get(key);
                get.onsuccess = () => {
                    const rec = get.result;
                    if (!rec) return resolve();
                    rec.analysis = entry.analysis;
                    const put = store.put(rec);
                    put.onsuccess = () => resolve();
                    put.onerror = () => reject(put.error);
                };
                get.onerror = () => reject(get.error);
            });
        } catch (e) {
            console.warn('[backfill] could not persist grade for entry', key, e);
        }
    }

    async addProgressEntry(entry) {
        return new Promise((resolve, reject) => {
            const transaction = this.db.transaction(['progressEntries'], 'readwrite');
            const store = transaction.objectStore('progressEntries');
            const request = store.add(entry);

            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error);
        });
    }

    /**
     * Get all progress entries (from Firestore with IndexedDB fallback)
     */
    async getAllProgressEntries() {
        let allEntries = [];
        
        try {
            // 1. Fetch from Firestore
            const firestoreEntries = await StorageManager.getProgressEntries();
            if (firestoreEntries && firestoreEntries.length > 0) {
                allEntries = firestoreEntries;
            }
        } catch (error) {
            console.warn('Could not fetch from Firestore, using local data:', error);
        }

        // 2. Fetch from IndexedDB
        const localEntries = await new Promise((resolve, reject) => {
            const transaction = this.db.transaction(['progressEntries'], 'readonly');
            const store = transaction.objectStore('progressEntries');
            const request = store.getAll();
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error);
        });

        // 3. Merge & Deduplicate
        const entryMap = new Map();
        
        // Process local entries first
        localEntries.forEach(entry => {
            entryMap.set(entry.timestamp, { 
                ...entry, 
                id: entry.id,         // Primary ID for UI
                localId: entry.id,    // Explicit backup for IndexedDB
                firestoreId: entry.firestoreId || null 
            });
        });

        // Merge Firestore entries
        allEntries.forEach(entry => {
            const existing = entryMap.get(entry.timestamp);
            if (existing) {
                // Keep local numeric ID as primary 'id' for IndexedDB operations
                entryMap.set(entry.timestamp, { 
                    ...existing, 
                    ...entry, 
                    firestoreId: entry.id, 
                    id: existing.localId 
                });
            } else {
                // It's a cloud-only entry, use its string ID as primary 'id'
                entryMap.set(entry.timestamp, { 
                    ...entry, 
                    firestoreId: entry.id,
                    id: entry.id 
                });
            }
        });

        // 4. HARD CLEANUP: Filter out entries without valid analysis or images
        const finalEntries = Array.from(entryMap.values()).filter(e => {
            const hasAnalysis = e.analysis && Object.keys(e.analysis).length > 2;
            const hasImage = e.imageUrl && e.imageUrl.length > 100;
            return hasAnalysis && hasImage;
        });

        this.entries = finalEntries; // Store for lookup
        console.log(`📊 Validated ${finalEntries.length} entries (Local IDs preserved)`);

        // Grade any pre-gate entries in the background, then redraw once so the notes appear.
        if (!this._backfillRan) {
            this._backfillRan = true;
            const stale = finalEntries.filter(e => e.analysis && e.analysis.skinType
                && (!e.analysis.skinType.quality || e.analysis.skinType.quality === 'ungraded'));
            // Every entry saved before the distance gate, whatever its grade.
            const noFrac = finalEntries.filter(e => e.analysis && e.analysis.skinType
                && !(typeof e.analysis.skinType.faceFrac === 'number'
                     && isFinite(e.analysis.skinType.faceFrac)));
            const heavy = finalEntries.some(e => (e.imageUrl || '').length > 400 * 1024);
            if (stale.length || noFrac.length || heavy) {
                setTimeout(async () => {
                    try {
                        const n = await this.backfillCaptureQuality(stale);
                        const f = await this.backfillFaceFrac(noFrac);
                        const c = await this.compactStoredImages(finalEntries);
                        if (n || f || c) await this.loadProgressTimeline(this._currentFilter || 'all');
                    } catch (e) { console.warn('[backfill] pass failed:', e); }
                }, 0);
            }
        }
        return finalEntries;
    }

    /**
     * Load and display progress timeline
     */
    async loadProgressTimeline(filter = 'all', initialLimit = 100) {
        this._currentFilter = filter;   // so the backfill pass can redraw the same view
        const timeline = document.getElementById('progressTimeline');
        const filterStatus = document.getElementById('timelineFilterStatus');
        
        if (!timeline) return;

        // Stabilizer: If engine isn't ready, wait and retry once
        if (!window.sentimentEngine) {
            console.warn('Sentiment Engine not ready, will retry rendering in 500ms...');
            setTimeout(() => this.loadProgressTimeline(filter, initialLimit), 500);
            return;
        }

        try {
            let entries = await this.getAllProgressEntries();

            if (entries.length === 0) {
                timeline.innerHTML = `
                    <div class="empty-state">
                        <div class="empty-state-icon">📊</div>
                        <h4>No progress photos yet</h4>
                        <p>Upload your first photo to start tracking your skin journey</p>
                    </div>
                `;
                if (filterStatus) filterStatus.textContent = 'No entries to show';
                return;
            }

            // Apply filter
            const now = new Date();
            if (filter === 'week') {
                const oneWeekAgo = now.getTime() - (7 * 24 * 60 * 60 * 1000);
                entries = entries.filter(e => e.timestamp >= oneWeekAgo);
                if (filterStatus) filterStatus.textContent = `Showing entries from this week (${entries.length})`;
            } else if (filter === 'month') {
                const oneMonthAgo = now.getTime() - (30 * 24 * 60 * 60 * 1000);
                entries = entries.filter(e => e.timestamp >= oneMonthAgo);
                if (filterStatus) filterStatus.textContent = `Showing entries from this month (${entries.length})`;
            } else {
                if (filterStatus) filterStatus.textContent = `Showing all entries (${entries.length})`;
            }

            if (entries.length === 0) {
                timeline.innerHTML = `
                    <div class="empty-state">
                        <div class="empty-state-icon">🔍</div>
                        <h4>No entries found</h4>
                        <p>No progress photos match the selected filter</p>
                    </div>
                `;
                return;
            }

            // Sort by timestamp (newest first)
            entries.sort((a, b) => b.timestamp - a.timestamp);

            // PAGINATION: Only show the most recent 10 entries initially
            const initialLimit = filter === 'all' ? 10 : entries.length;
            const displayEntries = entries.slice(0, initialLimit);

            timeline.className = `progress-timeline ${this.viewMode}-view`;
            timeline.innerHTML = displayEntries.map((entry, index) => {
                return this.renderEntryCard(entry);
            }).join('');

            // Add "Load More" button if there are more entries
            if (entries.length > initialLimit) {
                const loadMoreBtn = document.createElement('button');
                loadMoreBtn.className = 'btn btn-outline btn-load-more';
                loadMoreBtn.id = 'loadMoreProgress';
                loadMoreBtn.style.margin = '20px auto';
                loadMoreBtn.style.display = 'block';
                loadMoreBtn.textContent = `Load ${entries.length - initialLimit} More Entries`;
                loadMoreBtn.onclick = () => this.loadProgressTimeline('all', 100); // Load everything on click for now
                timeline.appendChild(loadMoreBtn);
            }

            // Add event delegation for delete buttons
            this.setupTimelineEventListeners();

        } catch (error) {
            console.error('Error loading timeline:', error);
            timeline.innerHTML = `
                <div class="empty-state">
                    <div class="empty-state-icon">⚠️</div>
                    <h4>Error loading progress</h4>
                    <p>Please try refreshing the page</p>
                </div>
            `;
        }
    }

    /**
     * Isolated card renderer for a single progress entry
     */
    renderEntryCard(entry) {
        const date = new Date(entry.timestamp);
        const formattedDate = date.toLocaleDateString('en-US', {
            month: 'short',
            day: 'numeric',
            year: 'numeric'
        });
        const formattedTime = date.toLocaleTimeString('en-US', {
            hour: 'numeric',
            minute: '2-digit'
        });

        const isSelected = this.selectedEntries.includes(entry.id?.toString());
        const selectionClass = this.compareMode ? 'selection-active' : '';
        const activeClass = isSelected ? 'selected' : '';

        // The capture note is a property of the whole entry, not of the skin-type row, so it
        // is rendered as a sibling of the photo and the details card and wraps onto its own
        // full-width line beneath both. 'has-capture-note' lets the CSS release the fixed
        // list-view card height without needing :has().
        const st = entry.analysis && entry.analysis.skinType;
        const captureNote = (st && st.captureNote) ? st.captureNote : null;
        const captureUngraded = !!(st && st.quality === 'ungraded');
        const captureClass = captureNote ? ' has-capture-note' : '';

        // Fallback for entries that don't have sentiment calculated yet (e.g., from before the update)
        let displaySentiment = entry.sentiment;
        if (!displaySentiment && entry.notes && window.sentimentEngine) {
            displaySentiment = window.sentimentEngine.analyze(entry.notes);
        }

        return `
            <div class="timeline-entry ${selectionClass} ${activeClass}${captureClass}" data-entry-id="${entry.id}">
                <div class="selection-overlay">
                    <div class="selection-indicator"></div>
                </div>
                <div class="timeline-header">
                    <div class="timeline-date">${formattedDate} • ${formattedTime}</div>
                    <button class="btn-delete" data-entry-id="${entry.id}" title="Delete entry" aria-label="Delete entry" ${this.compareMode ? 'disabled' : ''}>
                        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                            <polyline points="3 6 5 6 21 6"></polyline>
                            <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path>
                        </svg>
                    </button>
                </div>
                <div class="gallery-main-wrapper">
                    <div class="timeline-photo">
                        <img src="${entry.imageUrl || entry.imageData || ''}" alt="Progress photo from ${formattedDate}" loading="lazy">
                        ${displaySentiment ? `<div class="sentiment-badge" title="Mood: ${displaySentiment.label}">${displaySentiment.icon}</div>` : ''}
                        <button class="btn-expand-gallery" title="View Details">
                            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                                <polyline points="15 3 21 3 21 9"></polyline>
                                <polyline points="9 21 3 21 3 15"></polyline>
                                <line x1="21" y1="3" x2="14" y2="10"></line>
                                <line x1="3" y1="21" x2="10" y2="14"></line>
                            </svg>
                        </button>
                    </div>
                    <div class="notes-under-photo">
                        ${entry.notes ? `<div class="timeline-notes">"${entry.notes}"</div>` : ''}
                    </div>
                </div>
                <div class="timeline-summary">
                    <div class="notes-in-summary">
                        ${entry.notes ? `<div class="timeline-notes">"${entry.notes}"</div>` : ''}
                    </div>
                    ${this.getEntrySummary(entry.analysis,
                        (this.previousEntryBefore(entry) || {}).analysis || null)}
                </div>
                ${captureNote ? `
                <button class="btn-capture-note${captureUngraded ? ' ungraded' : ''}" type="button"
                        aria-expanded="false" aria-label="Capture quality note" title="Capture quality">
                    ${captureUngraded
                        ? `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><circle cx="12" cy="12" r="9"></circle><line x1="12" y1="11" x2="12" y2="16"></line><line x1="12" y1="7.6" x2="12.01" y2="7.6"></line></svg>`
                        : `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M10.3 3.9 1.9 18a2 2 0 0 0 1.7 3h16.8a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"></path><line x1="12" y1="9" x2="12" y2="13.5"></line><line x1="12" y1="17" x2="12.01" y2="17"></line></svg>`}
                </button>
                <div class="summary-capture-note${captureUngraded ? ' ungraded' : ''}" role="note">
                    <span class="capture-note-icon">${captureUngraded ? '\u2139\uFE0F' : '\u26A0\uFE0F'}</span>
                    <div class="capture-note-body">
                        <div class="capture-note-title">Capture quality</div>
                        <div class="capture-note-text">${captureNote}</div>
                    </div>
                </div>` : ''}
            </div>
        `;
    }

    /**
     * Setup event listeners for timeline (using event delegation)
     */
    setupTimelineEventListeners() {
        const timeline = document.getElementById('progressTimeline');
        if (!timeline) return;

        // Remove old listener if exists
        if (this.handleTimelineClick) {
            timeline.removeEventListener('click', this.handleTimelineClick);
        }

        // Add event listener using event delegation
        this.handleTimelineClick = (e) => {
            const entry = e.target.closest('.timeline-entry');
            const deleteBtn = e.target.closest('.btn-delete');
            const noteBtn = e.target.closest('.btn-capture-note');

            // Capture-quality popup (card/grid view). Handled before anything else so it
            // never doubles as a compare-selection tap.
            if (noteBtn && entry) {
                e.stopPropagation();
                if (document.getElementById('captureNoteOverlay')) this.closeCaptureNote();
                else this.openCaptureNote(entry, noteBtn);
                return;
            }

            if (this.compareMode && entry && !deleteBtn) {
                const entryId = entry.dataset.entryId;
                this.handleEntrySelection(entryId);
                return;
            }

            if (deleteBtn) {
                const entryId = deleteBtn.dataset.entryId;
                if (entryId) {
                    this.deleteProgressEntry(entryId);
                }
            }
        };

        timeline.addEventListener('click', this.handleTimelineClick);

        if (!this._captureDismissBound) {
            this._captureDismissBound = true;
            document.addEventListener('keydown', (ev) => {
                if (ev.key === 'Escape') this.closeCaptureNote();
            });
        }
    }

    /**
     * Open the capture-quality popup for one entry (card/grid view).
     *
     * The popup is built as a direct child of <body> rather than inside the card.
     * A position:fixed element is laid out against its nearest ancestor that has a
     * transform, filter, backdrop-filter, perspective, contain or will-change --
     * not against the viewport -- and the progress screen sits inside such an
     * ancestor, which is why an in-card backdrop dimmed only the timeline strip and
     * left the header and the nav bar undimmed. Rendering at body level removes the
     * whole class of problem instead of chasing whichever ancestor it happens to be.
     */
    openCaptureNote(entry, noteBtn) {
        this.closeCaptureNote();

        const src = entry.querySelector('.summary-capture-note');
        if (!src) return;
        const ungraded = src.classList.contains('ungraded');
        const text = src.querySelector('.capture-note-text')?.textContent?.trim() || '';
        if (!text) return;

        const overlay = document.createElement('div');
        overlay.id = 'captureNoteOverlay';
        overlay.className = 'capture-note-overlay' + (ungraded ? ' ungraded' : '');
        overlay.innerHTML = `
            <div class="capture-note-backdrop"></div>
            <div class="capture-note-popup" role="dialog" aria-modal="true"
                 aria-label="Capture quality">
                <div class="capture-note-title">Capture quality</div>
                <div class="capture-note-text"></div>
                <button type="button" class="capture-note-close">Got it</button>
            </div>`;
        // textContent, not innerHTML: the note is generated copy, but it is not worth
        // routing any string through innerHTML when it does not need markup.
        overlay.querySelector('.capture-note-text').textContent = text;
        document.body.appendChild(overlay);

        overlay.addEventListener('click', (ev) => {
            if (!ev.target.closest('.capture-note-popup') || ev.target.closest('.capture-note-close')) {
                this.closeCaptureNote();
            }
        });

        noteBtn.setAttribute('aria-expanded', 'true');
        entry.classList.add('capture-open');
        this._captureOpenBtn = noteBtn;
        requestAnimationFrame(() => overlay.classList.add('visible'));
    }

    /** Tear the popup down and restore the trigger button's state. */
    closeCaptureNote() {
        const overlay = document.getElementById('captureNoteOverlay');
        if (overlay) overlay.remove();
        document.querySelectorAll('.timeline-entry.capture-open').forEach(el => {
            el.classList.remove('capture-open');
        });
        document.querySelectorAll('.btn-capture-note[aria-expanded="true"]').forEach(b => {
            b.setAttribute('aria-expanded', 'false');
        });
        this._captureOpenBtn = null;
    }

    /**
     * Delete a progress entry (Local & Cloud)
     */
    async deleteProgressEntry(id) {
        // 1. Fetch the entry first to get the date for a better notification
        const db = await this.initDB();
        const isNumeric = !isNaN(id) && !isNaN(parseFloat(id));
        let entryToDelete = null;

        if (isNumeric) {
            const numericId = parseInt(id);
            const transaction = db.transaction(['progressEntries'], 'readonly');
            const store = transaction.objectStore('progressEntries');
            entryToDelete = await new Promise((resolve) => {
                const request = store.get(numericId);
                request.onsuccess = () => resolve(request.result);
                request.onerror = () => resolve(null);
            });
        }

        // Format the date for the premium notification (e.g., Monday, May 15, 2026)
        const dateStr = entryToDelete ? formatDate(entryToDelete.timestamp, 'long') : 'Progress photo';

        const confirmed = await showConfirm('Delete Progress?', `Are you sure you want to delete the progress entry from ${dateStr}? This action cannot be undone.`);
        if (!confirmed) return;

        try {
            console.log('🗑️ Deleting entry ID:', id);
            
            // 2. Determine Firestore ID
            let firestoreId = entryToDelete?.firestoreId;
            let numericId = isNumeric ? parseInt(id) : null;

            if (!isNumeric && !firestoreId) {
                firestoreId = id; // The ID itself is likely the firestoreId
            }

            // 3. Delete from Cloud (Firestore)
            if (firestoreId && window.StorageManager) {
                console.log('☁️ Removing from Firestore:', firestoreId);
                await StorageManager.deleteProgressEntry(firestoreId);
            }

            // 4. Delete from Local (IndexedDB)
            if (isNumeric) {
                const deleteTransaction = db.transaction(['progressEntries'], 'readwrite');
                const deleteStore = deleteTransaction.objectStore('progressEntries');
                await new Promise((resolve, reject) => {
                    const request = deleteStore.delete(numericId);
                    request.onsuccess = () => resolve();
                    request.onerror = () => reject(request.error);
                });
                console.log('✅ Entry deleted from local DB');
            }

            console.log('✅ Entry deletion workflow complete');
            this.showToast(`Progress entry from ${dateStr} deleted`, 'success');
            
            // 4. Refresh UI
            await this.loadProgressTimeline();
        } catch (error) {
            console.error('Error deleting entry:', error);
            this.showToast('Failed to delete entry', 'error');
        }
    }

    /**
     * Toggle comparison mode
     */
    toggleCompareMode() {
        this.compareMode = !this.compareMode;
        this.selectedEntries = [];

        const btn = document.getElementById('btnToggleCompare');
        const label = btn?.querySelector('.fab-label');
        const actionContainer = document.getElementById('compareActionContainer');

        if (this.compareMode) {
            btn?.classList.add('active-compare');
            if (label) label.textContent = 'Cancel Compare';
        } else {
            btn?.classList.remove('active-compare');
            if (label) label.textContent = 'Compare Journey';
            if (actionContainer) actionContainer.style.display = 'none';
        }

        this.loadProgressTimeline(document.getElementById('progressTimeFilter')?.value || 'all');
    }

    /**
     * Handle entry selection for comparison
     */
    handleEntrySelection(entryId) {
        const index = this.selectedEntries.indexOf(entryId);

        if (index > -1) {
            this.selectedEntries.splice(index, 1);
        } else {
            if (this.selectedEntries.length >= 2) {
                // Remove the first selected item if we already have two
                this.selectedEntries.shift();
            }
            this.selectedEntries.push(entryId);
        }

        // Update UI
        const entries = document.querySelectorAll('.timeline-entry');
        entries.forEach(item => {
            if (this.selectedEntries.includes(item.dataset.entryId)) {
                item.classList.add('selected');
            } else {
                item.classList.remove('selected');
            }
        });

        // Show/hide floating action
        const actionContainer = document.getElementById('compareActionContainer');
        const executeBtn = document.getElementById('btnExecuteCompare');

        if (this.selectedEntries.length === 2) {
            actionContainer.style.display = 'flex';
            executeBtn.textContent = 'Compare Selected (2)';
        } else {
            actionContainer.style.display = 'none';
        }
    }

    /**
     * Execute comparison between selected entries
     */
    async executeComparison() {
        if (this.selectedEntries.length !== 2) return;

        try {
            const allEntries = await this.getAllProgressEntries();
            const entry1 = allEntries.find(e => e.id.toString() === this.selectedEntries[0]);
            const entry2 = allEntries.find(e => e.id.toString() === this.selectedEntries[1]);

            if (entry1 && entry2) {
                // Sort by timestamp so entry1 is "Before" and entry2 is "After"
                const [before, after] = [entry1, entry2].sort((a, b) => a.timestamp - b.timestamp);
                this.showComparisonModal(before, after);
            }
        } catch (error) {
            console.error('Error executing comparison:', error);
            this.showToast('Could not load entries for comparison', 'error');
        }
    }

    /**
     * Show comparison modal with data
     */
    showComparisonModal(before, after) {
        const modal = document.getElementById('comparisonModal');
        const container = document.querySelector('.comparison-slider-container');
        const beforeImg = document.getElementById('comparisonImgBefore');
        const afterImg = document.getElementById('comparisonImgAfter');
        const timeframe = document.getElementById('comparisonTimeframe');
        const statsGrid = document.getElementById('comparisonStatsGrid');

        // Hide compare action container immediately when modal opens
        const actionContainer = document.getElementById('compareActionContainer');
        if (actionContainer) {
            actionContainer.style.display = 'none';
        }

        // Reset container sizing to defaults
        if (container) {
            container.style.maxWidth = '600px';
            container.style.aspectRatio = 'auto';
        }

        // Set images
        beforeImg.src = before.imageUrl || before.imageData || '';
        afterImg.src = after.imageUrl || after.imageData || '';

        // Dynamic aspect ratio adjustment to "hug" the image perfectly
        beforeImg.onload = () => {
            if (beforeImg.naturalHeight > 0 && container) {
                const ratio = beforeImg.naturalWidth / beforeImg.naturalHeight;
                // If it's a portrait image (ratio < 1), we constrain width to keep it neat
                if (ratio < 1) {
                    const maxHeight = window.innerHeight * 0.75;
                    container.style.maxWidth = `${maxHeight * ratio}px`;
                } else {
                    container.style.maxWidth = '800px'; // Wider for landscape
                }
            }
        };

        // Calculate timeframe
        const diffTime = Math.abs(after.timestamp - before.timestamp);
        const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24));
        timeframe.textContent = `${diffDays} days of progress`;

        // Calculate and render stats
        statsGrid.innerHTML = this.calculateComparisonStats(before.analysis, after.analysis);

        // Show modal
        modal.classList.add('active');
        document.body.style.overflow = 'hidden';

        // Setup slider interaction
        this.setupComparisonSlider();
    }

    /**
     * Calculate stats differences
     */
    calculateComparisonStats(before, after) {
        const concerns = [
            { key: 'skinType', label: 'Skin Type', icon: '🧬' },
            { key: 'redness', label: 'Redness', icon: '🌡️' },
            { key: 'acne', label: 'Acne', icon: '🔴' },
            { key: 'pores', label: 'Pores', icon: '⚪' },
            // texture removed 8 Oct 2026 (Part 49); old entries are not compared on it.
        ];

        return concerns.map(concern => {
            const dataBefore = before[concern.key];
            const dataAfter = after[concern.key];

            /*
             * If either side was measured without a face box, there is nothing to
             * difference: one of the two numbers describes a rectangle in the middle of
             * a photograph. Differencing them would report the ROI moving as skin
             * changing, and the 2xSD gate below cannot catch it because the SDs were
             * measured on frames where the box was found.
             */
            if ((dataBefore && dataBefore.unmeasured) || (dataAfter && dataAfter.unmeasured)) {
                return `
                    <div class="comparison-stat-card trend-neutral">
                        <div class="stat-icon">${concern.icon}</div>
                        <div class="stat-name">${concern.label}</div>
                        <div class="stat-values">
                            <span class="value-before">&mdash;</span>
                            <span class="value-arrow">→</span>
                            <span class="value-after">&mdash;</span>
                        </div>
                        <div class="stat-trend">
                            Not comparable &mdash; no face detected in one of these photos
                        </div>
                    </div>
                `;
            }

            // Special handling for Skin Type comparison
            if (concern.key === 'skinType') {
                /*
                 * Differencing the band LABEL is the wrong test. Set A recorded the same
                 * face minutes apart reading 8x light and 2x intermediate, because its mean
                 * ITA sat 0.8 deg above the 41 deg cut against an SD of 1.12. Comparing
                 * labels calls that a type shift. Gate the ANGLE instead, with the SD that
                 * matches the light -- if either capture was poorly lit the wider gate
                 * governs, because a pair is only as good as its worse half.
                 */
                const poorLit = (dataBefore.lightQuality && dataBefore.lightQuality !== 'good')
                             || (dataAfter.lightQuality && dataAfter.lightQuality !== 'good');
                const gi = ProgressManager.gateDelta(poorLit ? 'itaPoorLight' : 'ita',
                                                     dataBefore.ita, dataAfter.ita);
                const labelMoved = dataBefore.fst !== dataAfter.fst;
                let toneTrend;
                if (!gi.ok) {
                    toneTrend = labelMoved ? 'Band differs; angle not comparable'
                                           : 'Consistent type';
                } else if (!gi.significant) {
                    toneTrend = labelMoved
                        ? 'Band differs but the angle did not \u2014 ' + gi.text.toLowerCase()
                        : 'Consistent type (' + gi.text.toLowerCase() + ')';
                } else {
                    toneTrend = 'Tone measurement moved ' + gi.text
                              + (labelMoved ? '' : ', band unchanged');
                }
                const hasChanged = labelMoved;
                return `
                    <div class="comparison-stat-card ${hasChanged ? 'trend-neutral' : 'trend-positive'}">
                        <div class="stat-icon">${concern.icon}</div>
                        <div class="stat-name">${concern.label}</div>
                        <div class="stat-values">
                            <span class="value-before">${dataBefore.fst}</span>
                            <span class="value-arrow">→</span>
                            <span class="value-after">${dataAfter.fst}</span>
                        </div>
                        <div class="stat-trend">${toneTrend}</div>
                    </div>
                `;
            }

            // Special handling for Acne count comparison
            if (concern.key === 'acne') {
                const countBefore = dataBefore.count || 0;
                const countAfter = dataAfter.count || 0;
                // Gate via the shared helper so every surface uses one rule.
                const g = ProgressManager.gateDelta('spots', countBefore, countAfter);
                const significant = g.significant;
                const isImprovement = g.direction === 'better';
                const trendClass = !significant ? 'trend-neutral'
                    : (isImprovement ? 'trend-positive' : 'trend-negative');
                const diffText = !significant ? g.text
                    : `${Math.abs(countAfter - countBefore)} spots `
                      + (isImprovement ? 'cleared' : 'new');

                return `
                    <div class="comparison-stat-card ${trendClass}">
                        <div class="stat-icon">${concern.icon}</div>
                        <div class="stat-name">${concern.label}</div>
                        <div class="stat-values">
                            <span class="value-before">${countBefore}</span>
                            <span class="value-arrow">→</span>
                            <span class="value-after">${countAfter}</span>
                        </div>
                        <div class="stat-trend">
                            ${!significant ? '' : (isImprovement ? '✨ ' : '⚠️ ')}${diffText}
                        </div>
                    </div>
                `;
            }

            const scoreBefore = dataBefore.score;
            const scoreAfter = dataAfter.score;
            /*
             * No fallback SD. gateDelta() refuses a metric it holds no measurement for and
             * warns, rather than inventing one -- the fallback that used to live here is
             * exactly what let darkSpots look gated while it was not.
             */
            const gs = ProgressManager.gateDelta(concern.key, scoreBefore, scoreAfter, {
                cheekGapBefore: before && before.skinType ? before.skinType.cheekGap : null,
                cheekGapAfter:  after  && after.skinType  ? after.skinType.cheekGap  : null,
                pxPerMMBefore:  before && before.pores ? before.pores.pxPerMM : null,
                pxPerMMAfter:   after  && after.pores  ? after.pores.pxPerMM  : null,
                faceFracBefore: before && before.skinType ? before.skinType.faceFrac : null,
                faceFracAfter:  after  && after.skinType  ? after.skinType.faceFrac  : null
            });
            const significant = gs.significant;
            const isImprovement = gs.direction === 'better';
            const trendClass = !significant ? 'trend-neutral'
                : (isImprovement ? 'trend-positive' : 'trend-negative');
            const diffText = !gs.ok ? 'Not comparable'
                : !significant ? gs.text
                : `${Math.abs(Math.round(scoreAfter - scoreBefore))} points `
                  + (isImprovement ? 'better' : 'worse');

            return `
                <div class="comparison-stat-card ${trendClass}">
                    <div class="stat-icon">${concern.icon}</div>
                    <div class="stat-name">${concern.label}</div>
                    <div class="stat-values">
                        <span class="value-before">${Math.round(scoreBefore)}</span>
                        <span class="value-arrow">→</span>
                        <span class="value-after">${Math.round(scoreAfter)}</span>
                    </div>
                    <div class="stat-trend">
                        ${!significant ? '' : (isImprovement ? '✨ ' : '⚠️ ')}${diffText}
                    </div>
                </div>
            `;
        }).join('');
    }

    /**
     * Setup the interactive comparison slider
     */
    setupComparisonSlider() {
        const wrapper = document.getElementById('comparisonSliderWrapper');
        const afterImg = document.getElementById('comparisonAfterWrapper');
        const handle = document.getElementById('comparisonHandle');

        if (!wrapper || !afterImg || !handle) return;

        let isDragging = false;

        const moveSlider = (e) => {
            if (!isDragging) return;

            const rect = wrapper.getBoundingClientRect();
            let x = (e.pageX || e.touches[0].pageX) - rect.left;

            // Constrain
            if (x < 0) x = 0;
            if (x > rect.width) x = rect.width;

            const percentage = (x / rect.width) * 100;

            afterImg.style.clipPath = `inset(0 0 0 ${percentage}%)`;
            handle.style.left = `${percentage}%`;
        };

        const startDragging = () => { isDragging = true; };
        const stopDragging = () => { isDragging = false; };

        // Mouse Events
        handle.addEventListener('mousedown', startDragging);
        window.addEventListener('mouseup', stopDragging);
        window.addEventListener('mousemove', moveSlider);

        // Touch Events
        handle.addEventListener('touchstart', startDragging);
        window.addEventListener('touchend', stopDragging);
        window.addEventListener('touchmove', moveSlider);

        // Initialize to 50%
        afterImg.style.clipPath = `inset(0 0 0 50%)`;
        handle.style.left = `50%`;
    }

    /**
     * Hide comparison modal
     */
    hideComparisonModal() {
        const modal = document.getElementById('comparisonModal');
        modal.classList.remove('active');
        document.body.style.overflow = '';

        // Return to normal mode
        if (this.compareMode) this.toggleCompareMode();
    }

    /**
     * Get summary of entry analysis
     */
    getEntrySummary(analysis, prevAnalysis) {
        if (!analysis) return '';

        const concernLabels = {
            skinType: { label: 'Skin Type', icon: '🧬' },
            redness: { label: 'Redness', icon: '🌡️' },
            acne: { label: 'Acne & Lesions', icon: '🔴' },
            pores: { label: 'Pores', icon: '⚪' },
            // texture removed 8 Oct 2026 (Part 49); old entries' field is filtered out here.
        };
        const order = ['skinType', 'redness', 'acne', 'pores'];
        const esc = (t) => String(t == null ? '' : t)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

        // Same plain face as the results cards (Part 50): value with its unit and one level.
        // Fixed order rather than "worst first": with no severity grades there is no worst.
        return `
            <div class="analysis-summary">
                ${order.filter(k => analysis[k]).map(key => {
            const concern = concernLabels[key];
            const c = ProgressManager.simpleCard(key, analysis, prevAnalysis);
            return `
                        <div class="summary-concern">
                            <div class="summary-concern-header">
                                <span class="summary-icon">${concern.icon}</span>
                                <span class="summary-label">${concern.label}</span>
                            </div>
                            <div class="summary-metrics">
                                <span class="summary-score">${esc(c.value)}${c.unit
                                    ? ` <span class="summary-unit">${esc(c.unit)}</span>` : ''}</span>
                                ${c.level ? `<span class="level-chip ${c.tone}">${esc(c.level)}</span>` : ''}
                            </div>
                        </div>
                    `;
        }).join('')}
            </div>
        `;
    }

    /** The saved entry immediately before `entry`, by timestamp; null if it is the first. */
    previousEntryBefore(entry) {
        const t = entry && entry.timestamp;
        if (!t || !Array.isArray(this.entries)) return null;
        let best = null;
        for (const e of this.entries) {
            if ((e.timestamp || 0) < t && (!best || e.timestamp > best.timestamp)) best = e;
        }
        return best;
    }


    /**
     * Show toast notification
     */
    showToast(message, type = 'info') {
        const titleMap = {
            success: 'Success',
            error: 'System Alert',
            warning: 'Attention',
            info: 'Note'
        };

        if (window.app && typeof window.app.addNotification === 'function') {
            window.app.addNotification(type, titleMap[type] || 'Progress Tracker', message);
        } else if (typeof window.showToast === 'function') {
            window.showToast(message, type);
        } else {
            console.log(`[${type}] ${message}`);
        }
    }
}

// Initialize progress manager when DOM is ready
if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => {
        window.progressManager = new ProgressManager();
    });
} else {
    window.progressManager = new ProgressManager();
}
