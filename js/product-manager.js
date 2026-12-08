// ========================================
// Product Manager - Product CRUD Operations
// ========================================

class ProductManager {
    constructor() {
        this.currentProduct = null;
        this.products = [];
        this.selectedPhoto = null;
        this.listenersInitialized = false; // Track if global listeners are set
        this.selectedProductForRoutine = null; // Track product for routine assignment
        this.searchTimeout = null; // Debounce timer for magic search
        this.magicMatchData = null; // Store fetched product data
    }

    /**
     * Initialize product manager
     */
    async init() {
        // Load from local storage first (instant), then sync cloud in background
        await this.loadProductsLocal();
        this.setupEventListeners();
        this.contributionMode = false;

        // Sync from cloud in background — don't block init
        this._syncProductsFromCloud().catch(err => {
            console.warn('⚠️ Background product sync failed (non-blocking):', err);
        });
    }

    /**
     * Load products from local IndexedDB only (instant, no network)
     */
    async loadProductsLocal() {
        try {
            this.products = await StorageManager.getProducts();
            console.log(`📦 Loaded ${this.products.length} products from local storage`);

            // Recalculate PAO status on every load
            this.recalculatePao(this.products);

            return this.products;
        } catch (error) {
            console.error('Error loading local products:', error);
            this.products = [];
            return [];
        }
    }

    /**
     * Sync products from Firestore in background
     * @private
     */
    /**
     * Upload products saved on this phone that have not reached the cloud yet (Part 60).
     * Each upload is time-limited; the flag is cleared only after the cloud confirms.
     */
    async uploadPendingProducts(list) {
        const user = window.firebaseAuth ? window.firebaseAuth.currentUser : null;
        if (!user || !window.FirebaseStorage) return;
        let pending = list;
        if (!pending) {
            try { pending = (await StorageManager.getAllProductsRaw()).filter(p => p.pendingCloudSync && !p.isArchived); }
            catch (e) { return; }
        }
        for (const product of pending) {
            try {
                const copy = { ...product };
                delete copy.pendingCloudSync;
                await Promise.race([
                    window.FirebaseStorage.saveProduct(copy),
                    new Promise((_, rej) => setTimeout(() => rej(new Error('cloud upload timeout')), 15000))
                ]);
                product.pendingCloudSync = false;
                await StorageManager.saveProduct(product);
                const live = (this.products || []).find(p => String(p.id) === String(product.id));
                if (live) live.pendingCloudSync = false;
                console.log('☁️ Uploaded pending product:', product.name);
            } catch (e) {
                console.warn('☁️ Product still pending cloud upload:', product.name, e && e.message);
            }
        }
    }

    async _syncProductsFromCloud() {
        const user = window.firebaseAuth ? window.firebaseAuth.currentUser : null;
        if (!user || !window.FirebaseStorage) return;

        try {
            // Push anything saved here first, so the cloud list includes it (Part 60).
            await this.uploadPendingProducts();
            console.log('📥 Background: syncing products from Firestore for', user.email);
            const cloudProducts = await window.FirebaseStorage.getProducts();
            console.log(`✅ Background: got ${cloudProducts.length} products from Firestore`);

            this.products = cloudProducts;

            // Recalculate PAO status and fire alerts
            this.recalculatePao(this.products);
            this.checkPaoAlerts(this.products);

            // Cache to IndexedDB for offline use in bulk
            if (cloudProducts && cloudProducts.length > 0) {
                await StorageManager.saveProductsBulk(cloudProducts);
            }

            // Reconcile local IndexedDB products with active cloud products
            await this.reconcileLocalProducts(cloudProducts);

            // Re-render if the products tab is currently active
            const productsPanel = document.getElementById('products-panel');
            if (productsPanel && productsPanel.classList.contains('active')) {
                this.renderProductGrid();
            }

            // Refresh routine manager's product references
            if (window.routineManager) {
                window.routineManager.renderRoutine('morning');
                window.routineManager.renderRoutine('evening');
            }

            // Update dashboard stats
            if (window.app) window.app.loadInventoryStats();
        } catch (error) {
            console.error('❌ Background product sync error:', error);
        }
    }

    /**
     * Reconcile local IndexedDB products with active cloud products
     * Marks local active products as archived if they are not in the active cloud set.
     */
    async reconcileLocalProducts(cloudProducts) {
        try {
            if (!cloudProducts) return;
            // A failed cloud load returns []: reconciling against it would archive every
            // local product (Part 60).
            if (window.FirebaseStorage && window.FirebaseStorage.lastGetFailed) {
                console.warn('📦 Reconcile skipped: cloud product list did not load.');
                return;
            }
            const localProducts = await StorageManager.getAllProductsRaw();
            const activeCloudIds = new Set(cloudProducts.map(p => Number(p.id)));
            const productsToUpdate = [];

            for (const localProduct of localProducts) {
                const localId = Number(localProduct.id);
                // If a local product is NOT in the active cloud set, and it is NOT already archived locally
                // Never archive a product still waiting for its first cloud upload (Part 60).
                if (!activeCloudIds.has(localId) && !localProduct.isArchived && !localProduct.pendingCloudSync) {
                    console.log(`📦 Reconciling local product: archiving stale local product "${localProduct.name}" (ID: ${localId})`);
                    localProduct.isArchived = true;
                    localProduct.archivedAt = new Date().toISOString();
                    productsToUpdate.push(localProduct);
                }
            }

            if (productsToUpdate.length > 0) {
                await StorageManager.saveProductsBulk(productsToUpdate);
            }
        } catch (error) {
            console.error('Error during local product reconciliation:', error);
        }
    }

    /**
     * Load all products from storage (kept for backward compatibility)
     */
    async loadProducts() {
        try {
            const user = window.firebaseAuth ? window.firebaseAuth.currentUser : null;

            if (user && window.FirebaseStorage) {
                console.log('📥 Loading products from Firestore for user:', user.email);
                this.products = await window.FirebaseStorage.getProducts();
                console.log(`✅ Loaded ${this.products.length} products from Firestore`);

                for (const product of this.products) {
                    await StorageManager.saveProduct(product);
                }

                // Reconcile local IndexedDB products with active cloud products
                await this.reconcileLocalProducts(this.products);
            } else {
                console.log('📥 Loading products from IndexedDB (offline mode)');
                this.products = await StorageManager.getProducts();
                console.log(`✅ Loaded ${this.products.length} products from IndexedDB`);
            }

            // Recalculate PAO status and fire alerts
            this.recalculatePao(this.products);
            this.checkPaoAlerts(this.products);

            return this.products;
        } catch (error) {
            console.error('Error loading products:', error);
            showToast('Failed to load products', 'error');
            return [];
        }
    }

    /**
     * Setup event listeners (only once for modal elements)
     */
    setupEventListeners() {
        // Only set up global listeners once
        if (this.listenersInitialized) {
            return;
        }

        // Modal close buttons
        const closeModalBtn = document.getElementById('closeProductModal');
        const cancelModalBtn = document.getElementById('cancelProductModal');

        if (closeModalBtn) {
            closeModalBtn.addEventListener('click', () => this.closeProductModal());
        }
        if (cancelModalBtn) {
            cancelModalBtn.addEventListener('click', () => this.closeProductModal());
        }

        // Save product button
        const saveProductBtn = document.getElementById('saveProductBtn');
        if (saveProductBtn) {
            saveProductBtn.addEventListener('click', () => this.saveProduct());
        }

        // Photo upload
        const photoInput = document.getElementById('productPhoto');
        if (photoInput) {
            photoInput.addEventListener('change', (e) => this.handlePhotoUpload(e));
        }

        // Ingredient helpers (Part 62)
        const scanBtn = document.getElementById('scanIngredientsBtn');
        const scanInput = document.getElementById('ingredientScanInput');
        if (scanBtn && scanInput) {
            scanBtn.addEventListener('click', () => {
                if (!(window.IngredientScan && IngredientScan.available())) {
                    showToast('Scanning works in the DearSkin iPhone app. You can still paste the list in.', 'info', 4000);
                    return;
                }
                scanInput.value = '';
                scanInput.click();
            });
            scanInput.addEventListener('change', (e) => {
                const f = e.target.files && e.target.files[0];
                if (f) this.scanIngredients(f);
            });
        }
        const lookupBtn = document.getElementById('lookupIngredientsBtn');
        if (lookupBtn) lookupBtn.addEventListener('click', () => this.lookupIngredients());

        // Photo upload area click
        const photoUploadArea = document.getElementById('photoUploadArea');
        if (photoUploadArea) {
            photoUploadArea.addEventListener('click', () => {
                document.getElementById('productPhoto').click();
            });
        }

        // Drag and drop
        if (photoUploadArea) {
            photoUploadArea.addEventListener('dragover', (e) => {
                e.preventDefault();
                photoUploadArea.classList.add('dragover');
            });

            photoUploadArea.addEventListener('dragleave', () => {
                photoUploadArea.classList.remove('dragover');
            });

            photoUploadArea.addEventListener('drop', (e) => {
                e.preventDefault();
                photoUploadArea.classList.remove('dragover');
                const file = e.dataTransfer.files[0];
                if (file && file.type.startsWith('image/')) {
                    this.processImageFile(file);
                }
            });
        }

        // Close modal on overlay click
        const modal = document.getElementById('productModal');
        if (modal) {
            modal.addEventListener('click', (e) => {
                if (e.target === modal) {
                    this.closeProductModal();
                }
            });

            // Native iOS Drag-to-Dismiss Touch Interaction for Add Product modal sheet
            const modalSheet = modal.querySelector('.product-modal');
            if (modalSheet) {
                let startY = 0;
                let currentY = 0;
                let isDragging = false;

                const onTouchStart = (e) => {
                    const target = e.target;
                    
                    // Allow drag start from non-scrollable header, drag handle, or label elements
                    const isHeaderTouch = target.classList.contains('modal-header') || 
                                          target.classList.contains('modal-title') || 
                                          target.closest('.modal-header') !== null;
                    const isModalBaseTouch = target === modalSheet; // Touch on drag handle pill area
                    const isFormLabelTouch = target.classList.contains('form-label') && target.closest('.modal-body');

                    if ((isHeaderTouch || isModalBaseTouch || isFormLabelTouch) && !target.closest('#closeProductModal') && !target.closest('.form-input') && !target.closest('.form-select')) {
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
                    
                    // Restore transitions
                    modalSheet.style.transition = 'transform 0.4s cubic-bezier(0.16, 1, 0.3, 1)';
                    modal.style.transition = 'background-color 0.3s ease, backdrop-filter 0.3s ease, -webkit-backdrop-filter 0.3s ease';
                    
                    const deltaY = currentY - startY;
                    
                    if (deltaY > 120) {
                        // Pulled down past threshold: close the sheet
                        this.closeProductModal();
                        
                        // Reset styling after transition ends
                        setTimeout(() => {
                            modalSheet.style.transform = '';
                            modal.style.background = '';
                            modal.style.backdropFilter = '';
                            modal.style.webkitBackdropFilter = '';
                            modalSheet.style.transition = '';
                            modal.style.transition = '';
                        }, 400);
                    } else {
                        // Elastic bounce-back to active state
                        modalSheet.style.transform = '';
                        modal.style.background = '';
                        modal.style.backdropFilter = '';
                        modal.style.webkitBackdropFilter = '';
                        
                        setTimeout(() => {
                            modalSheet.style.transition = '';
                            modal.style.transition = '';
                        }, 400);
                    }
                };

                modalSheet.addEventListener('touchstart', onTouchStart, { passive: false });
                modalSheet.addEventListener('touchmove', onTouchMove, { passive: false });
                modalSheet.addEventListener('touchend', onTouchEnd);
                modalSheet.addEventListener('touchcancel', onTouchEnd);
            }
        }

        // Add to Routine Modal
        const closeAddToRoutineBtn = document.getElementById('closeAddToRoutineModal');
        if (closeAddToRoutineBtn) {
            closeAddToRoutineBtn.addEventListener('click', () => this.closeAddToRoutineModal());
        }

        const addToRoutineModal = document.getElementById('addToRoutineModal');
        if (addToRoutineModal) {
            addToRoutineModal.addEventListener('click', (e) => {
                if (e.target === addToRoutineModal) {
                    this.closeAddToRoutineModal();
                }
            });
        }

        // Routine selection buttons
        document.querySelectorAll('.routine-option').forEach(btn => {
            btn.addEventListener('click', (e) => {
                const routineType = btn.dataset.routine;
                this.addProductToRoutine(routineType);
            });
        });

        // Remove photo button in modal
        const removePhotoBtn = document.getElementById('removePhotoBtn');
        if (removePhotoBtn) {
            removePhotoBtn.addEventListener('click', (e) => {
                e.preventDefault();
                e.stopPropagation();
                this.removePhoto();
            });
        }

        // Magic Search Listeners
        const nameInput = document.getElementById('productName');
        const brandInput = document.getElementById('productBrand');

        if (nameInput) {
            nameInput.addEventListener('input', () => this.handleSearchInput());
            nameInput.addEventListener('focus', () => {
                if (nameInput.value.trim().length >= 3) this.handleSearchInput();
            });
        }

        if (brandInput) {
            brandInput.addEventListener('input', () => this.handleSearchInput());
        }

        // Close suggestions on click outside
        document.addEventListener('click', (e) => {
            const suggestions = document.getElementById('searchSuggestions');
            if (suggestions && !suggestions.contains(e.target) && e.target.id !== 'productName' && e.target.id !== 'productBrand') {
                suggestions.style.display = 'none';
            }
        });

        // Setup change listeners for auto-expiry and PAO message
        const categoryInput = document.getElementById('productCategory');
        const paoDurationInput = document.getElementById('productPaoDuration');
        const dateOpenedInput = document.getElementById('productDateOpened');

        if (categoryInput) {
            categoryInput.addEventListener('change', () => {
                const categoryDefaults = {
                    'cleanser': 12, 'toner': 12, 'serum': 6, 'treatment': 6,
                    'exfoliator': 12, 'moisturizer': 12, 'spf': 12, 'sunscreen': 12, 'essence': 12, 'eye cream': 6, 'face mask': 12, 'face oil': 12
                };
                const catLower = (categoryInput.value || '').toLowerCase().trim();
                if (paoDurationInput) {
                    paoDurationInput.value = categoryDefaults[catLower] || 12;
                }
                this.updatePaoHelperAndExpiry();
            });
        }
        if (dateOpenedInput) {
            dateOpenedInput.addEventListener('input', () => this.updatePaoHelperAndExpiry());
            dateOpenedInput.addEventListener('change', () => this.updatePaoHelperAndExpiry());
        }

        this.listenersInitialized = true;
    }

    /**
     * Open modal for adding new product
     */
    openAddProductModal() {
        this.currentProduct = null;
        this.selectedPhoto = null;
        this.contributionMode = false;   // was never reset: the next product inherited it (Part 59)
        this.cancelSearch();

        const modal = document.getElementById('productModal');
        const modalTitle = document.getElementById('productModalTitle');
        const form = document.getElementById('productForm');

        if (modalTitle) modalTitle.textContent = 'Add Product';
        if (form) form.reset();

        // Clear photo preview
        const photoPreview = document.getElementById('photoPreview');
        const photoUploadArea = document.getElementById('photoUploadArea');
        if (photoPreview) photoPreview.style.display = 'none';
        if (photoUploadArea) photoUploadArea.style.display = 'flex';

        if (modal) {
            modal.classList.add('active');
            const modalSheet = modal.querySelector('.product-modal');
            if (modalSheet) {
                modalSheet.style.transform = '';
                modalSheet.style.transition = '';
            }
            modal.style.background = '';
            modal.style.backdropFilter = '';
            modal.style.webkitBackdropFilter = '';
        }

        // Hide suggestions
        const suggestionsView = document.getElementById('searchSuggestions');
        if (suggestionsView) suggestionsView.style.display = 'none';

        // Pre-fill Date Opened and PAO Duration defaults
        const dateOpenedInput = document.getElementById('productDateOpened');
        if (dateOpenedInput) {
            dateOpenedInput.value = getLocalDateString();
        }
        const paoDurationInput = document.getElementById('productPaoDuration');
        if (paoDurationInput) {
            paoDurationInput.value = 12; // default fallback
        }

        this.updatePaoHelperAndExpiry();

        // Announce to screen readers
        AccessibilityManager.announceNavigation('Add Product');
    }

    /**
     * Open modal for editing existing product
     */
    async openEditProductModal(productId) {
        // Ensure ID comparison works for both string and number
        const product = this.products.find(p => String(p.id) === String(productId));
        if (!product) {
            showToast('Product not found', 'error');
            return;
        }

        this.currentProduct = product;
        this.selectedPhoto = product.photo || null;

        const modal = document.getElementById('productModal');
        const modalTitle = document.getElementById('productModalTitle');

        if (modalTitle) modalTitle.textContent = 'Edit Product';

        // Populate form
        document.getElementById('productName').value = product.name || '';
        document.getElementById('productBrand').value = product.brand || '';
        document.getElementById('productCategory').value = product.category || '';
        document.getElementById('productPurchaseDate').value = product.purchaseDate || '';
        document.getElementById('productExpiryDate').value = product.expiryDate || '';
        document.getElementById('productIngredients').value = product.ingredients || '';
        document.getElementById('productNotes').value = product.notes || '';
        document.getElementById('productPaoDuration').value = product.pao_months || '';
        document.getElementById('productDateOpened').value = product.date_opened || '';

        // Show photo preview if exists
        if (product.photo) {
            const photoPreview = document.getElementById('photoPreview');
            const photoPreviewImg = document.getElementById('photoPreviewImg');
            const photoUploadArea = document.getElementById('photoUploadArea');

            if (photoPreviewImg) photoPreviewImg.src = product.photo;
            if (photoPreview) photoPreview.style.display = 'block';
            if (photoUploadArea) photoUploadArea.style.display = 'none';
        }

        if (modal) {
            modal.classList.add('active');
            const modalSheet = modal.querySelector('.product-modal');
            if (modalSheet) {
                modalSheet.style.transform = '';
                modalSheet.style.transition = '';
            }
            modal.style.background = '';
            modal.style.backdropFilter = '';
            modal.style.webkitBackdropFilter = '';
        }

        this.updatePaoHelperAndExpiry();
    }

    /**
     * Close product modal
     */
    closeProductModal() {
        const modal = document.getElementById('productModal');
        if (modal) {
            modal.classList.remove('active');
            
            // Clean up any drag inline styles
            const modalSheet = modal.querySelector('.product-modal');
            if (modalSheet) {
                modalSheet.style.transform = '';
                modalSheet.style.transition = '';
            }
            modal.style.background = '';
            modal.style.backdropFilter = '';
            modal.style.webkitBackdropFilter = '';
            modal.style.transition = '';
        }

        this.currentProduct = null;
        this.selectedPhoto = null;
        this.contributionMode = false;
        this.cancelSearch();

        const form = document.getElementById('productForm');
        if (form) form.reset();

        // Hide suggestions
        const suggestionsView = document.getElementById('searchSuggestions');
        if (suggestionsView) suggestionsView.style.display = 'none';

        // Clear PAO fields manually
        const dateOpenedInput = document.getElementById('productDateOpened');
        const paoDurationInput = document.getElementById('productPaoDuration');
        if (dateOpenedInput) dateOpenedInput.value = '';
        if (paoDurationInput) paoDurationInput.value = '';

        const paoFieldsSection = document.getElementById('paoFieldsSection');
        if (paoFieldsSection) {
            paoFieldsSection.style.display = 'none';
        }
        const containerEl = document.getElementById('paoEstimationContainer');
        if (containerEl) {
            containerEl.style.display = 'none';
        }
        const messageEl = document.getElementById('paoEstimationMessage');
        if (messageEl) {
            messageEl.textContent = '';
        }
    }

    /**
     * Update PAO message and calculate/auto-fill expiry date dynamically
     */
    updatePaoHelperAndExpiry() {
        const categoryInput = document.getElementById('productCategory');
        const paoInput = document.getElementById('productPaoDuration');
        const dateOpenedInput = document.getElementById('productDateOpened');
        const expiryInput = document.getElementById('productExpiryDate');
        const messageEl = document.getElementById('paoEstimationMessage');
        const containerEl = document.getElementById('paoEstimationContainer');
        const paoFieldsSection = document.getElementById('paoFieldsSection');

        if (!categoryInput || !paoInput || !dateOpenedInput || !expiryInput || !messageEl || !paoFieldsSection) return;

        const categoryVal = categoryInput.value;
        const dateOpenedVal = dateOpenedInput.value;

        // Auto-update PAO duration based on category since the input is hidden/removed
        const categoryDefaults = {
            'cleanser': 12, 'toner': 12, 'serum': 6, 'treatment': 6,
            'exfoliator': 12, 'moisturizer': 12, 'spf': 12, 'sunscreen': 12, 'essence': 12, 'eye cream': 6, 'face mask': 12, 'face oil': 12
        };

        if (categoryVal) {
            const catLower = categoryVal.toLowerCase().trim();
            if (!paoInput.value) {
                paoInput.value = categoryDefaults[catLower] || 12;
            }
            paoFieldsSection.style.display = 'flex';
        } else {
            paoFieldsSection.style.display = 'none';
        }

        const durationVal = paoInput.value.trim();

        // 1. Update PAO message
        if (categoryVal && durationVal) {
            const categoryLabel = categoryVal.toLowerCase();
            messageEl.textContent = `Period After Opening (PAO) for ${categoryLabel} is estimated for ${durationVal} months`;
            if (containerEl) containerEl.style.display = 'flex';
        } else {
            messageEl.textContent = '';
            if (containerEl) containerEl.style.display = 'none';
        }

        // 2. Calculate and update Expiry Date
        if (dateOpenedVal && durationVal) {
            const paoMonths = parseInt(durationVal, 10);
            if (!isNaN(paoMonths) && paoMonths > 0) {
                const dateOpenedObj = new Date(dateOpenedVal);
                if (!isNaN(dateOpenedObj.getTime())) {
                    // No month overflow: 31 Aug + 6 months is 28/29 Feb (Part 58).
                    expiryInput.value = DigitalShelf.ymd(DigitalShelf.addMonths(dateOpenedVal, paoMonths));
                }
            } else {
                expiryInput.value = '';
            }
        } else {
            expiryInput.value = '';
        }
    }

    /**
     * Handle photo file upload
     */
    handlePhotoUpload(event) {
        const file = event.target.files[0];
        if (file && file.type.startsWith('image/')) {
            this.processImageFile(file);
        } else {
            showToast('Please select a valid image file', 'warning');
        }
    }

    /**
     * Process and compress image file
     */
    processImageFile(file) {
        const reader = new FileReader();

        reader.onload = (e) => {
            const img = new Image();
            img.onload = () => {
                const compressed = this.compressImage(img);
                this.selectedPhoto = compressed;
                this.showPhotoPreview(compressed);
                document.getElementById('photoUploadArea')?.classList.remove('field-error');
            };
            img.src = e.target.result;
        };

        reader.readAsDataURL(file);
    }

    /**
     * Compress image to reduce storage size
     */
    compressImage(img) {
        const canvas = document.createElement('canvas');
        const ctx = canvas.getContext('2d');

        // Set max dimensions
        const maxWidth = 800;
        const maxHeight = 800;

        let width = img.width;
        let height = img.height;

        // Calculate new dimensions
        if (width > height) {
            if (width > maxWidth) {
                height *= maxWidth / width;
                width = maxWidth;
            }
        } else {
            if (height > maxHeight) {
                width *= maxHeight / height;
                height = maxHeight;
            }
        }

        canvas.width = width;
        canvas.height = height;

        // Draw and compress
        ctx.drawImage(img, 0, 0, width, height);

        // Return base64 string with compression
        return canvas.toDataURL('image/jpeg', 0.8);
    }

    /**
     * Show photo preview
     */
    showPhotoPreview(photoData) {
        const photoPreview = document.getElementById('photoPreview');
        const photoPreviewImg = document.getElementById('photoPreviewImg');
        const photoUploadArea = document.getElementById('photoUploadArea');

        if (photoPreviewImg) photoPreviewImg.src = photoData;
        if (photoPreview) photoPreview.style.display = 'block';
        if (photoUploadArea) photoUploadArea.style.display = 'none';
    }

    /**
     * Remove photo
     */
    removePhoto() {
        this.selectedPhoto = null;

        const photoPreview = document.getElementById('photoPreview');
        const photoUploadArea = document.getElementById('photoUploadArea');
        const photoInput = document.getElementById('productPhoto');

        if (photoPreview) photoPreview.style.display = 'none';
        if (photoUploadArea) photoUploadArea.style.display = 'flex';
        if (photoInput) photoInput.value = '';
    }

    /**
     * Validate product form
     */
    validateForm() {
        // Part 61: every failed check also marks the field and scrolls to it, so the reason is
        // visible in the form itself, not only in a toast.
        this.clearFieldErrors();
        const fail = (msg, fieldId, type) => {
            showToast(msg, type || 'warning', 4000);
            this.markFieldError(fieldId);
            return false;
        };
        const name = document.getElementById('productName').value.trim();
        const brand = document.getElementById('productBrand').value.trim();
        const category = document.getElementById('productCategory').value;
        const ingredients = document.getElementById('productIngredients').value.trim();
        const paoDurationVal = document.getElementById('productPaoDuration').value.trim();
        const dateOpenedVal = document.getElementById('productDateOpened').value.trim();

        if (!name) {
            return fail('Product name is required', 'productName');
        }

        // PAO Validations (only if category is selected/acknowledged)
        if (category) {
            if (!paoDurationVal) {
                return fail('Please enter the PAO duration from your product packaging.', 'productPaoDuration');
            }

            const paoMonths = parseInt(paoDurationVal, 10);
            if (isNaN(paoMonths) || paoMonths < 1 || paoMonths > 60 || !Number.isInteger(paoMonths)) {
                return fail('PAO Duration must be a positive whole number between 1 and 60 months.', 'productPaoDuration');
            }

            if (!dateOpenedVal) {
                return fail('Please select the Date Opened.', 'productDateOpened');
            }

            const dateOpenedObj = new Date(dateOpenedVal);
            const todayObj = new Date();
            dateOpenedObj.setHours(0, 0, 0, 0);
            todayObj.setHours(0, 0, 0, 0);

            if (dateOpenedObj > todayObj) {
                return fail('Date Opened cannot be in the future.', 'productDateOpened');
            }
        }

        // Enforce mandatory fields for Community Contribution
        if (this.contributionMode) {
            if (!brand || !category || !ingredients) {
                const missing = !brand ? 'productBrand' : !category ? 'productCategory' : 'productIngredients';
                return fail('Add manually needs a Brand, Category and Ingredients.', missing, 'error');
            }
            if (!this.selectedPhoto) {
                return fail('Add manually needs a product photo — tap the photo box to add one.', 'photoUploadArea', 'error');
            }
        }

        return true;
    }

    /** Highlight one form field and bring it into view (Part 61). */
    markFieldError(id) {
        const el = document.getElementById(id);
        if (!el) return;
        el.classList.add('field-error');
        try { el.scrollIntoView({ behavior: 'smooth', block: 'center' }); } catch (e) {}
        if (el.focus && /INPUT|SELECT|TEXTAREA/.test(el.tagName)) { try { el.focus({ preventScroll: true }); } catch (e) {} }
        const clear = () => { el.classList.remove('field-error'); el.removeEventListener('input', clear); el.removeEventListener('change', clear); };
        el.addEventListener('input', clear); el.addEventListener('change', clear);
    }

    clearFieldErrors() {
        document.querySelectorAll('#productModal .field-error').forEach(el => el.classList.remove('field-error'));
    }

    /**
     * Save product (create or update)
     */
    async saveProduct() {
        // One save at a time: a slow save used to invite a second tap and a duplicate (Part 59).
        if (this._saving) return;
        if (!this.validateForm()) {
            return;
        }
        // Part 64: ingredients not allowed in cosmetics (mercury, hydroquinone, tretinoin...).
        if (!(await this.confirmBannedIngredients({
            name: document.getElementById('productName')?.value || '',
            ingredients: document.getElementById('productIngredients')?.value || ''
        }, 'Save anyway'))) return;
        this._saving = true;
        const saveBtn = document.getElementById('saveProductBtn');
        if (saveBtn) saveBtn.disabled = true;
        try {
            await this._saveProductInner();
        } catch (e) {
            console.error('Save failed:', e);
            showToast('Could not save: ' + ((e && e.message) || 'unknown error'), 'error', 5000);
        } finally {
            this._saving = false;
            if (saveBtn) saveBtn.disabled = false;
        }
    }

    async _saveProductInner() {

        const category = document.getElementById('productCategory').value;
        const hasCategory = !!category;

        let paoDuration = null;
        let dateOpened = "";
        let expiryDateStr = "";
        let daysRemaining = null;
        let paoStatus = null;

        if (hasCategory) {
            const paoDurationVal = document.getElementById('productPaoDuration').value.trim();
            const dateOpenedVal = document.getElementById('productDateOpened').value.trim();

            if (paoDurationVal && dateOpenedVal) {
                paoDuration = parseInt(paoDurationVal, 10);
                dateOpened = dateOpenedVal;

                // Expiry calculations (DigitalShelf.paoStatus: local dates, no month overflow)
                const pao = DigitalShelf.paoStatus(dateOpened, paoDuration, new Date());
                expiryDateStr = pao.expiry; // YYYY-MM-DD
                daysRemaining = pao.daysRemaining;

                paoStatus = pao.status;
            }
        }

        const productData = {
            name: document.getElementById('productName').value.trim(),
            brand: document.getElementById('productBrand').value.trim(),
            category: category,
            ingredients: document.getElementById('productIngredients').value.trim() || (this.magicMatchData ? this.magicMatchData.ingredients : ''),
            purchaseDate: document.getElementById('productPurchaseDate').value,
            expiryDate: document.getElementById('productExpiryDate').value || expiryDateStr || null, // Fallback to PAO expiry if general is empty
            notes: document.getElementById('productNotes').value.trim(),
            photo: this.selectedPhoto,
            routines: this.currentProduct?.routines || { morning: false, evening: false },
            createdAt: this.currentProduct?.createdAt || new Date().toISOString(),
            dateAdded: this.currentProduct?.dateAdded || this.currentProduct?.createdAt || new Date().toISOString(),

            // PAO Fields
            pao_months: paoDuration,
            date_opened: dateOpened || null,
            pao_expiry_date: expiryDateStr || null,
            days_remaining: daysRemaining,
            pao_status: paoStatus,
            last_alerted_date: this.currentProduct?.last_alerted_date || null
        };

        // If editing, preserve the ID
        if (this.currentProduct) {
            productData.id = this.currentProduct.id;
        }

        const user = window.firebaseAuth ? window.firebaseAuth.currentUser : null;
        const wantsCloud = !!(user && window.FirebaseStorage);
        if (wantsCloud) productData.pendingCloudSync = true;   // cleared when the cloud confirms
        const wasEditing = !!this.currentProduct;
        const wasContribution = !!this.contributionMode;

        try {
            // 1. Save on the phone. This is the record; nothing below may block it (Part 60).
            // 10 s limit so a stuck phone database shows a message instead of a frozen button (Part 61)
            const savedId = await Promise.race([
                StorageManager.saveProduct(productData),
                new Promise((_, rej) => setTimeout(() => rej(new Error('Saving on the phone took too long. Please try again.')), 10000))
            ]);
            productData.id = savedId;
            console.log('✅ Product saved locally:', savedId);
        } catch (error) {
            console.error('Error saving product:', error);
            showToast('Could not save the product: ' + ((error && error.message) || 'please try again'), 'error', 5000);
            return;
        }

        // 2. Done from the user's point of view: close the form and refresh from the phone.
        //    The old flow re-downloaded every product from the cloud and wrote them back one by
        //    one before closing, which froze on a slow connection, and could then archive the
        //    new product because the cloud did not have it yet.
        showToast(wasEditing ? `${productData.name} updated successfully` : `${productData.name} added to shelf`, 'success');
        this.closeProductModal();
        this.magicMatchData = null;
        try {
            await this.loadProductsLocal();
            this.renderProductGrid();
            if (window.app) window.app.loadInventoryStats();
            if (window.DiscoveryService) window.DiscoveryService.refreshInventoryCache();
        } catch (e) {
            console.warn('Refresh after save failed:', e);
        }

        // 3. In the background: community database (Add manually) and cloud upload.
        if (wasContribution) {
            Promise.race([
                this.persistToCommunityDB(productData),
                new Promise(res => setTimeout(res, 8000))
            ]).catch(e => console.warn('Community DB save failed:', e));
        }
        if (wantsCloud) this.uploadPendingProducts([productData]);
    }

    /**
     * Delete product with confirmation
     */
    async deleteProduct(productId) {
        // Ensure ID comparison works for both string and number
        const product = this.products.find(p => String(p.id) === String(productId));
        if (!product) {
            console.error('Product not found for deletion:', productId);
            return;
        }

        const inMorning = window.routineManager?.routines?.morning?.some(step => String(step.productId) === String(productId)) || false;
        const inEvening = window.routineManager?.routines?.evening?.some(step => String(step.productId) === String(productId)) || false;

        let message = `Are you sure you want to delete "${product.name}"?`;
        let deletedFromRoutine = false;
        if (inMorning || inEvening) {
            let routinesText = "";
            if (inMorning && inEvening) {
                routinesText = "Morning & Evening";
            } else if (inMorning) {
                routinesText = "Morning";
            } else {
                routinesText = "Evening";
            }
            message += `<br><br>⚠️ This product is currently added to your ${routinesText} routine. Do you still want to delete it?`;
            deletedFromRoutine = true;
        }

        const confirmed = await showConfirm('Remove from Shelf?', message);
        if (!confirmed) return;

        try {
            // Delete from IndexedDB - Use original type from product.id
            await StorageManager.deleteProduct(product.id);

            // If user is authenticated, also delete from Firestore
            const user = window.firebaseAuth ? window.firebaseAuth.currentUser : null;
            if (user && window.FirebaseStorage) {
                try {
                    await window.FirebaseStorage.deleteProduct(product.id);
                    console.log('✅ Product deleted from Firestore');
                } catch (firestoreError) {
                    console.error('Error deleting from Firestore:', firestoreError);
                    showToast('Deleted locally, but failed to sync to cloud', 'warning');
                }
            }

            // --- AUTOMATIC ROUTINE CLEANUP ---
            if (window.routineManager) {
                window.routineManager.removeProductFromRoutines(product.id);
            }
            // --------------------------------------

            if (deletedFromRoutine) {
                showToast(`${product.name} removed from shelf and routine.`, 'success');
            } else {
                showToast(`${product.name} removed from shelf`, 'success');
            }

            // Update discovery cache (History)
            if (window.DiscoveryService) {
                window.DiscoveryService.refreshInventoryCache();
            }

            await this.loadProducts();
            this.renderProductGrid();

            // Update dashboard stats
            if (window.app) {
                window.app.loadInventoryStats();
            }
        } catch (error) {
            console.error('Error deleting product:', error);
            showToast('Failed to delete product', 'error');
        }
    }

    /**
     * Render product grid
     */
    renderProductGrid() {
        const container = document.getElementById('productsContent');
        if (!container) return;

        if (this.products.length === 0) {
            container.innerHTML = this.renderEmptyState();
            // Attach listener to the "Add First Product" button
            const addBtn = document.getElementById('addProductBtn');
            if (addBtn) {
                addBtn.addEventListener('click', () => this.openAddProductModal());
            }
            return;
        }

        const gridHTML = `
            <div class="products-header routine-steps-header">
                <div class="routine-info-text">
                    <h3 class="routine-column-title">Digital Shelf</h3>
                    <p>${this.products.length} product${this.products.length !== 1 ? 's' : ''} in your collection</p>
                </div>
                <div class="header-actions-mini">
                    <button class="guide-trigger-mini" onclick="window.app.showInventoryRoutineBreakdown()" title="Ingredient Breakdown">
                        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round">
                            <circle cx="12" cy="12" r="10"></circle>
                            <path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"></path>
                            <line x1="12" y1="17" x2="12.01" y2="17"></line>
                        </svg>
                    </button>
                    <button class="add-product-mini" id="addProductBtn" title="Add Product">
                        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round">
                            <line x1="12" y1="5" x2="12" y2="19"></line>
                            <line x1="5" y1="12" x2="19" y2="12"></line>
                        </svg>
                    </button>
                </div>
            </div>
            <div class="product-grid">
                ${this.products.map(product => this.renderProductCard(product)).join('')}
            </div>
        `;

        container.innerHTML = gridHTML;

        // Attach listener to the "Add Product" button in header
        const addBtn = document.getElementById('addProductBtn');
        if (addBtn) {
            addBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                this.openAddProductModal();
            });
        }

        // Attach event listeners to product cards
        this.attachProductCardListeners();
    }

    /**
     * Render individual product card
     */
    renderProductCard(product) {
        // --- PAO-aware status calculation ---
        const hasPao = product.pao_months && product.date_opened;
        let paoStatus = product.pao_status || null;
        let paoDaysRemaining = product.days_remaining;
        let paoProgressPercent = 0;

        if (hasPao) {
            const totalDays = product.pao_months * 30.44; // avg days per month
            paoProgressPercent = Math.max(0, Math.min(100, (paoDaysRemaining / totalDays) * 100));
        }

        // Fallback to legacy expiryDate for old products without PAO data
        const expiryDate = product.expiryDate ? new Date(product.expiryDate) : null;
        const legacyDaysLeft = expiryDate ? daysBetween(new Date(), expiryDate) : null;
        const isExpiringSoon = !hasPao && legacyDaysLeft !== null && legacyDaysLeft <= 30 && legacyDaysLeft > 0;
        const isExpired = !hasPao && legacyDaysLeft !== null && legacyDaysLeft <= 0;

        // Clean brand name for display
        const brandDisplay = product.brand ? sanitizeHTML(product.brand) : "GENERAL";
        const categoryDisplay = product.category ? sanitizeHTML(product.category) : "SKINCARE";

        // --- Build PAO badge HTML ---
        let paoBadgeHTML = '';
        if (hasPao && paoStatus) {
            if (paoStatus === 'expired') {
                paoBadgeHTML = `<span class="pao-badge pao-expired">🔴 Expired</span>`;
            } else if (paoStatus === 'expiring_soon') {
                paoBadgeHTML = `<span class="pao-badge pao-expiring">🟡 ${paoDaysRemaining}d left</span>`;
            } else {
                paoBadgeHTML = `<span class="pao-badge pao-safe">🟢 ${paoDaysRemaining}d left</span>`;
            }
        }

        // --- Build legacy status badge (for products without PAO) ---
        let legacyBadgeHTML = '';
        if (!hasPao) {
            if (isExpired) {
                legacyBadgeHTML = '<span class="premium-badge badge-light status-expired">EXPIRED</span>';
            } else if (isExpiringSoon) {
                legacyBadgeHTML = `<span class="premium-badge badge-light status-warning">${legacyDaysLeft}D LEFT</span>`;
            } else {
                legacyBadgeHTML = '<span class="premium-badge badge-light status-fresh">FRESH</span>';
            }
        }

        // --- Build PAO progress bar HTML ---
        let paoProgressHTML = '';
        if (hasPao) {
            const fillClass = paoStatus === 'expired' ? 'pao-fill-expired'
                            : paoStatus === 'expiring_soon' ? 'pao-fill-expiring'
                            : 'pao-fill-safe';
            paoProgressHTML = `
                <div class="pao-progress-container">
                    <div class="pao-progress-bar">
                        <div class="pao-progress-fill ${fillClass}" style="width: ${paoProgressPercent}%"></div>
                    </div>
                </div>
            `;
        }

        // --- Ingredient not allowed in cosmetics (Part 64) ---
        let bannedBannerHTML = '';
        const bannedHits = (window.DigitalShelf && DigitalShelf.checkBanned) ? DigitalShelf.checkBanned(product) : [];
        if (bannedHits.length) {
            bannedBannerHTML = `
                <div class="banned-banner">⛔ Contains ${sanitizeHTML(bannedHits.map(h => h.name).join(', '))}, not allowed in cosmetics in Malaysia. Stop using it and see a doctor or pharmacist if your skin reacts.</div>`;
        }

        // --- Build expired warning banner ---
        let expiredBannerHTML = '';
        if (hasPao && paoStatus === 'expired') {
            expiredBannerHTML = `
                <div class="pao-expired-banner" id="pao-banner-${product.id}">
                    <button class="pao-banner-dismiss" onclick="event.stopPropagation(); this.parentElement.style.display='none';" title="Dismiss">✕</button>
                    ⚠️ This product has exceeded its Period After Opening. Using expired cosmetics can cause bacterial contamination linked to acne, folliculitis, and skin infections. Replace as soon as possible.
                </div>
            `;
        }

        return `
                    <div class="product-card" data-product-id="${product.id}">
                <div class="product-photo">
                    <div class="premium-badge-group">
                        ${legacyBadgeHTML}
                    </div>
                    ${paoBadgeHTML}
                    ${bannedHits.length ? '<span class="banned-badge">⛔ Not allowed</span>' : ''}
                    
                    <div class="photo-cutout-top"></div>
                    
                    ${product.photo
                ? `<img src="${product.photo}" alt="${product.name}">`
                : `<div class="product-photo-placeholder">
                            <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.2">
                                <path d="M6 2L3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4z"></path>
                                <line x1="3" y1="6" x2="21" y2="6"></line>
                            </svg>
                           </div>`
            }
                </div>

                <div class="product-stats-row">
                    <button class="action-square-btn" data-action="edit" data-product-id="${product.id}" title="Edit Product">
                        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5">
                            <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"></path>
                            <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"></path>
                        </svg>
                    </button>
                    <button class="action-square-btn delete-btn" data-action="delete" data-product-id="${product.id}" title="Delete Product">
                        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5">
                            <polyline points="3 6 5 6 21 6"></polyline>
                            <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path>
                        </svg>
                    </button>
                    
                    <div style="flex: 1;"></div> <!-- Spacer -->

                    <div class="product-actions-premium">
                        <button class="action-square-btn" data-action="view-ingredients" data-product-id="${product.id}" title="Ingredients">
                            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5">
                                <path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"></path>
                                <path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"></path>
                            </svg>
                        </button>
                        <button class="action-square-btn primary" data-action="add-routine" data-product-id="${product.id}" title="Add to Routine">
                            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">
                                <line x1="7" y1="17" x2="17" y2="7"></line>
                                <polyline points="7 7 17 7 17 17"></polyline>
                            </svg>
                        </button>
                    </div>
                </div>

                <div class="product-info">
                    <span class="product-brand">${brandDisplay} • ${categoryDisplay}</span>
                    <div class="product-name-row">
                        <h3 class="product-name">${sanitizeHTML(product.name)}</h3>
                    </div>
                </div>

                ${bannedBannerHTML}
                ${expiredBannerHTML}
            </div>
        `;
    }

    /**
     * Render empty state
     */
    renderEmptyState() {
        return `
            <div class="empty-state">
                <div class="empty-state-icon">
                    <svg width="120" height="120" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1">
                        <path d="M6 2L3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4z"></path>
                        <line x1="3" y1="6" x2="21" y2="6"></line>
                        <path d="M16 10a4 4 0 0 1-8 0"></path>
                    </svg>
                </div>
                <h3>Your Digital Shelf</h3>
                <p>Add your skincare products to track ingredients, expiration dates, and build your routines</p>
                <button class="btn btn-primary" id="addProductBtn">
                    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                        <line x1="12" y1="5" x2="12" y2="19"></line>
                        <line x1="5" y1="12" x2="19" y2="12"></line>
                    </svg>
                    Add Your First Product
                </button>
            </div>
        `;
    }

    /**
     * Attach event listeners to product cards
     */
    attachProductCardListeners() {
        const addToRoutineButtons = document.querySelectorAll('[data-action="add-routine"]');
        const viewIngredientsButtons = document.querySelectorAll('[data-action="view-ingredients"]');
        
        addToRoutineButtons.forEach(btn => {
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                const productId = btn.dataset.productId;
                this.showAddToRoutineModal(productId);
            });
        });

        viewIngredientsButtons.forEach(btn => {
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                const productId = btn.dataset.productId;
                this.showIngredientsModal(productId);
            });
        });

        // Edit and Delete Listeners
        const editButtons = document.querySelectorAll('[data-action="edit"]');
        const deleteButtons = document.querySelectorAll('[data-action="delete"]');

        editButtons.forEach(btn => {
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                const productId = btn.dataset.productId;
                this.openEditProductModal(productId);
            });
        });

        deleteButtons.forEach(btn => {
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                const productId = btn.dataset.productId;
                this.deleteProduct(productId);
            });
        });

        // More Actions Menu Toggle
        const moreTriggers = document.querySelectorAll('.more-actions-trigger');
        moreTriggers.forEach(trigger => {
            trigger.addEventListener('click', (e) => {
                e.stopPropagation();
                const productId = trigger.dataset.productId;
                const menu = document.getElementById(`menu-${productId}`);
                
                // Close other menus first
                document.querySelectorAll('.more-menu-content.active').forEach(m => {
                    if (m.id !== `menu-${productId}`) m.classList.remove('active');
                });
                
                if (menu) menu.classList.toggle('active');
            });
        });

        // Close menus on click outside
        document.addEventListener('click', () => {
            document.querySelectorAll('.more-menu-content.active').forEach(m => {
                m.classList.remove('active');
            });
        });

    }

    /**
     * Show add to routine modal
     */
    showAddToRoutineModal(productId) {
        // Ensure ID comparison works for both string and number
        const product = this.products.find(p => String(p.id) === String(productId));
        if (!product) {
            showToast('Product not found', 'error');
            return;
        }

        this.selectedProductForRoutine = product;

        const modal = document.getElementById('addToRoutineModal');
        const productNameEl = document.getElementById('routineProductName');

        if (productNameEl) {
            productNameEl.textContent = `Add "${product.name}" to which routine?`;
        }

        if (modal) {
            modal.classList.add('active');
        }

        AccessibilityManager.announceNavigation('Add to Routine');
    }

    /**
     * Add product to selected routine
     */
    async addProductToRoutine(routineType) {
        if (!this.selectedProductForRoutine) {
            showToast('No product selected', 'error');
            return;
        }

        const product = this.selectedProductForRoutine;

        // Part 64: think twice before putting a product with a banned ingredient in a routine.
        if (!(await this.confirmBannedIngredients(product, 'Add anyway'))) { this.closeAddToRoutineModal(); return; }

        // Layering check first (Part 58): a conflict can redirect or cancel the add.
        if (window.routineManager && typeof window.routineManager.checkLayering === 'function') {
            const d = await window.routineManager.checkLayering(routineType, product);
            if (d.action === 'cancel') { this.closeAddToRoutineModal(); return; }
            routineType = d.routine;
        }

        // Check if product is already in this routine
        if (product.routines && product.routines[routineType]) {
            showToast(`${product.name} is already in your ${routineType} routine`, 'warning');
            this.closeAddToRoutineModal();
            return;
        }

        try {
            // Update product's routine status
            product.routines = product.routines || { morning: false, evening: false };
            product.routines[routineType] = true;

            // Save updated product
            await StorageManager.saveProduct(product);

            // Update local products array
            const index = this.products.findIndex(p => p.id === product.id);
            if (index !== -1) {
                this.products[index] = product;
            }

            // Add to routine manager if it exists
            if (window.routineManager) {
                window.routineManager.addProductToRoutine(routineType, product);
            }

            showToast(`${product.name} added to ${routineType} routine`, 'success');
            this.closeAddToRoutineModal();

            // Refresh product grid to update UI
            this.renderProductGrid();
        } catch (error) {
            console.error('Error adding product to routine:', error);
            showToast('Failed to add product to routine', 'error');
        }
    }

    /**
     * Close add to routine modal
     */
    closeAddToRoutineModal() {
        const modal = document.getElementById('addToRoutineModal');
        if (modal) {
            modal.classList.remove('active');
        }

        this.selectedProductForRoutine = null;
    }

    /**
     * Handle input for Magic Search
     */
    handleSearchInput() {
        /*
         * Part 59 (stability). The old version started a new cloud search chain on every
         * pause in typing without cancelling the previous one, let a slower, older search
         * overwrite newer results, and offered "Add manually" while still searching.
         * Now: one search at a time (the previous is aborted), results apply only if they
         * belong to the latest query and the form is still open, the cloud search has an
         * overall time limit, and "Add manually" appears ONLY when the finished search
         * found nothing.
         */
        const nameInput = document.getElementById('productName');
        const brandInput = document.getElementById('productBrand');
        const suggestions = document.getElementById('searchSuggestions');
        if (!nameInput || !brandInput || !suggestions || !window.DiscoveryService) return;

        const name = nameInput.value.trim();
        const brand = brandInput.value.trim();
        const combined = `${brand} ${name}`.trim();

        if (this.searchTimeout) clearTimeout(this.searchTimeout);
        if (this.searchAbort) { try { this.searchAbort.abort(); } catch (e) {} this.searchAbort = null; }
        const seq = this.searchSeq = (this.searchSeq || 0) + 1;

        if (combined.length < 2) {
            suggestions.style.display = 'none';
            return;
        }

        // 1. Instant local results (Digital Shelf, community, local list, cache).
        let instant = [];
        try { instant = window.DiscoveryService.searchInstant(name, brand) || []; }
        catch (e) { console.warn('[search] local search failed', e); instant = []; }
        if (instant.length) this.renderSuggestions(instant, { final: false });
        else this.renderSearching();

        // 2. Online search after a short pause in typing; time-limited and cancellable.
        this.searchTimeout = setTimeout(async () => {
            const controller = (typeof AbortController !== 'undefined') ? new AbortController() : null;
            this.searchAbort = controller;
            let cloud = [], offline = false;
            try {
                cloud = await window.DiscoveryService.searchCloud(name, brand, controller && controller.signal) || [];
            } catch (e) {
                offline = true;
                console.warn('[search] online search failed', e && e.message);
            }
            // Stale? (a newer query started, or the form was closed)
            const modal = document.getElementById('productModal');
            if (seq !== this.searchSeq || !modal || !modal.classList.contains('active')) return;
            this.searchAbort = null;
            let merged = instant;
            try { merged = window.DiscoveryService.mergeAndDeduplicate([...instant, ...cloud]); } catch (e) {}
            this.renderSuggestions(merged, { final: true, offline: offline || !!(window.DiscoveryService.lastCloudFailed) });
        }, 600);
    }

    /** Stop any pending or running product search. */
    cancelSearch() {
        if (this.searchTimeout) clearTimeout(this.searchTimeout);
        this.searchTimeout = null;
        if (this.searchAbort) { try { this.searchAbort.abort(); } catch (e) {} }
        this.searchAbort = null;
        this.searchSeq = (this.searchSeq || 0) + 1;
    }

    /** Searching state: a spinner only. "Add manually" is not offered until the search ends. */
    renderSearching() {
        const suggestions = document.getElementById('searchSuggestions');
        if (!suggestions) return;
        suggestions.innerHTML = `
            <div class="search-loading">
                <span class="spinner-small"></span>
                Searching the product database...
            </div>`;
        suggestions.style.display = 'block';
    }

    /**
     * Search products using Hybrid Discovery Engine
     */
    async searchProducts(name, brand) {
        if (!window.DiscoveryService) return [];
        return await window.DiscoveryService.search(name, brand);
    }

    /**
     * Render search suggestions
     */
    renderSuggestions(products, opts) {
        const suggestions = document.getElementById('searchSuggestions');
        if (!suggestions) return;
        opts = opts || { final: true };
        products = (products || []).slice(0, 12);

        if (!products.length) {
            if (!opts.final) { this.renderSearching(); return; }
            // The search finished and found nothing: only now offer "Add manually".
            suggestions.innerHTML = `
                <div class="search-loading" style="padding: 20px;">
                    <div style="font-weight: 600; color: #666; margin-bottom: 8px;">Product not found.</div>
                    ${opts.offline ? '<div style="font-size: 0.75rem; color: #999; margin-bottom: 10px;">The online database could not be reached.</div>' : ''}
                    <button type="button" class="btn btn-sm btn-primary" data-action="add-manually">+ Add manually</button>
                    <button type="button" class="btn btn-sm btn-secondary btn-lookup" data-action="lookup-inkee">🔎 Look it up</button>
                    <p style="font-size: 0.75rem; margin-top: 10px; color: #999;">Help improve the Malaysian community database!</p>
                </div>`;
            suggestions.style.display = 'block';
            this.suggestionResults = [];
            this.bindSuggestionClicks();
            return;
        }

        const src = (p) => String(p.source || 'Open Data');
        const cloudSynced = products.some(p => src(p).includes('Open Beauty Facts') || src(p).includes('Synced'));
        const hasOfflineMatches = products.some(p => src(p) === 'Magic Cloud Match');
        const headerHtml = (!cloudSynced && hasOfflineMatches) ? `
                <div style="padding: 10px; background: rgba(0,0,0,0.05); font-size: 0.75rem; border-bottom: 1px solid var(--color-border); color: var(--color-text-secondary); display: flex; align-items: center; gap: 8px;">
                    <span>📡</span><span>Cloud server unreachable. Showing <strong>Offline Intelligence</strong> results.</span>
                </div>` : '';

        // Products are kept in memory and referenced by index. They used to be written,
        // photo included, into each item's onclick attribute — a base64 photo in the
        // page text for every result on every keystroke, which could stall the web view.
        this.suggestionResults = products;
        const html = products.map((product, idx) => {
            const name = product.product_name || 'Unknown Product';
            const brand = product.brands || 'Unknown Brand';
            const img = product.image_url || product.image_small_url || '';
            const isLocalPhoto = img && img.startsWith('data:');
            const thumb = (img && !isLocalPhoto)
                ? `https://images.weserv.nl/?url=${encodeURIComponent(img)}&w=80&h=80&fit=cover`
                : img;
            const source = src(product);
            return `
                <div class="suggestion-item" data-idx="${idx}">
                    <div class="suggestion-img-wrapper">
                        ${thumb ? `<img src="${thumb}" class="suggestion-img" alt="" loading="lazy" onerror="this.style.display='none';">` : ''}
                    </div>
                    <div class="suggestion-info">
                        <div class="suggestion-name">${sanitizeHTML(name)}</div>
                        <div class="suggestion-brand">
                            ${sanitizeHTML(brand)} |
                            <span style="color:var(--color-primary); font-size: 0.7rem; font-weight: bold;">
                                ${sanitizeHTML(source)}
                                ${(source.includes('🇲🇾') || source.includes('Synced')) ? ' <span title="Locally Available">☁️</span>' : ''}
                                ${source.includes('🇲🇾') ? ` <span class="badge-local">LOCAL 🇲🇾</span>` : ''}
                            </span>
                        </div>
                    </div>
                </div>`;
        }).join('');

        suggestions.innerHTML = headerHtml + html;
        suggestions.style.display = 'block';
        this.bindSuggestionClicks();
    }

    /** One delegated click handler for the suggestion list (bound once). */
    bindSuggestionClicks() {
        const suggestions = document.getElementById('searchSuggestions');
        if (!suggestions || suggestions.dataset.bound) return;
        suggestions.dataset.bound = '1';
        suggestions.addEventListener('click', (e) => {
            if (e.target.closest('[data-action="add-manually"]')) { e.preventDefault(); this.startContribution(); return; }
            if (e.target.closest('[data-action="lookup-inkee"]')) { e.preventDefault(); this.startContribution(); this.lookupIngredients(); return; }
            const item = e.target.closest('.suggestion-item');
            if (!item) return;
            const p = (this.suggestionResults || [])[Number(item.dataset.idx)];
            if (p) this.applyMagicMatch(this.sanitizeProductForAttr(p));
        });
    }

    /**
     * Sanitize product object for HTML attribute stringification
     */
    sanitizeProductForAttr(product) {
        // Only keep fields we need to avoid large JSON strings and circular refs
        return {
            product_name: product.product_name,
            brands: product.brands,
            categories: product.categories,
            image_url: product.image_url,
            image_front_url: product.image_front_url,
            image_small_url: product.image_small_url,
            ingredients_text: product.ingredients_text,
            ingredients_text_en: product.ingredients_text_en,
            source: product.source,
            period_after_opening: product.period_after_opening || product.pao || null
        };
    }

    /**
     * Apply Magic Match selection to the form
     */
    applyMagicMatch(product) {
        const nameInput = document.getElementById('productName');
        const brandInput = document.getElementById('productBrand');
        const categoryInput = document.getElementById('productCategory');
        const ingredientsInput = document.getElementById('productIngredients');
        const suggestions = document.getElementById('searchSuggestions');

        if (nameInput) nameInput.value = product.product_name || '';
        if (brandInput) brandInput.value = product.brands || '';

        // Auto-select category if possible
        if (categoryInput && product.categories) {
            const cats = product.categories.toLowerCase();
            const categoryOptions = Array.from(categoryInput.options).map(opt => ({
                value: opt.value,
                label: opt.text.toLowerCase()
            }));

            for (const cat of categoryOptions) {
                if (cat.value && (cats.includes(cat.value.toLowerCase()) || cats.includes(cat.label))) {
                    categoryInput.value = cat.value;
                    break;
                }
            }
        }

        // Handle image with intelligent proxy bypass
        const rawPhoto = product.image_url || product.image_front_url || product.image_small_url;
        if (rawPhoto) {
            const isLocalPhoto = rawPhoto.startsWith('data:');
            // We use the proxy ONLY for external web URLs to ensure they load on localhost
            this.selectedPhoto = isLocalPhoto 
                ? rawPhoto 
                : `https://images.weserv.nl/?url=${encodeURIComponent(rawPhoto)}&w=400&fit=cover`;
                
            this.showPhotoPreview(this.selectedPhoto);
        }

        // Populate ingredients field
        const ingredients = product.ingredients_text || product.ingredients_text_en || '';
        if (ingredientsInput) {
            ingredientsInput.value = ingredients;
        }

        // Store active ingredient data if available
        if (ingredients) {
            this.magicMatchData = {
                ingredients: ingredients
            };
        }

        // --- PAO Auto-Fill (Magic Match Phase 2 Extension) ---
        const paoDurationInput = document.getElementById('productPaoDuration');
        if (paoDurationInput) {
            // Category-to-default-PAO mapping
            const categoryDefaults = {
                'cleanser': 12, 'toner': 12, 'serum': 6, 'treatment': 6,
                'exfoliator': 12, 'moisturizer': 12, 'spf': 12, 'sunscreen': 12
            };

            // Priority 1: Explicit PAO from cloud database record
            let paoValue = null;
            const cloudPao = product.period_after_opening || product.pao;
            if (cloudPao) {
                const parsed = parseInt(String(cloudPao).replace(/[^0-9]/g, ''), 10);
                if (!isNaN(parsed) && parsed >= 1 && parsed <= 60) {
                    paoValue = parsed;
                }
            }

            // Priority 2: Fallback to category default
            if (!paoValue) {
                const selectedCategory = (document.getElementById('productCategory')?.value || '').toLowerCase().trim();
                if (selectedCategory && categoryDefaults[selectedCategory]) {
                    paoValue = categoryDefaults[selectedCategory];
                } else if (product.categories) {
                    // Try matching from the cloud categories string
                    const cats = product.categories.toLowerCase();
                    for (const [key, val] of Object.entries(categoryDefaults)) {
                        if (cats.includes(key)) {
                            paoValue = val;
                            break;
                        }
                    }
                }
            }

            // Final fallback: 12M (most common)
            if (!paoValue) paoValue = 12;

            paoDurationInput.value = paoValue;
            console.log(`🫙 Magic Match PAO: Auto-filled ${paoValue}M`);
        }

        // Hide suggestions
        if (suggestions) suggestions.style.display = 'none';

        this.updatePaoHelperAndExpiry();
    }

    /**
     * Show Modal with ingredients breakdown
     */
    showIngredientsModal(productId) {
        // Ensure ID comparison works for both string and number
        const product = this.products.find(p => String(p.id) === String(productId));
        if (!product) return;

        const ingredients = product.ingredients ? product.ingredients.split(',').map(i => i.trim()).filter(i => i !== '') : [];

        // Same card style as the Score Breakdown modal (.score-info-modal in main-dashboard.css).
        const count = ingredients.length;
        const meta = [sanitizeHTML(product.brand || ''), count ? count + (count === 1 ? ' ingredient' : ' ingredients') : '']
            .filter(Boolean).join(' · ');
        const modalHTML = `
            <div class="modal-overlay active" id="ingredientsModalOverlay">
                <div class="score-info-modal ingredients-sheet" role="dialog" aria-modal="true" aria-labelledby="ingredientsModalTitle">
                    <div class="modal-header-simple">
                        <h3 id="ingredientsModalTitle">Ingredients Breakdown</h3>
                        <button class="modal-close-btn" id="closeIngredientsModal" aria-label="Close">&times;</button>
                    </div>
                    <div class="ingredients-product">
                        <h4>${sanitizeHTML(product.name)}</h4>
                        ${meta ? `<p>${meta}</p>` : ''}
                    </div>

                    ${count > 0 ? `
                        <div class="ingredients-grid">
                            ${ingredients.map(ing => `<span class="ingredient-tag">${sanitizeHTML(ing)}</span>`).join('')}
                        </div>
                    ` : `
                        <div class="no-ingredients">
                            <p>No ingredients listed for this product.</p>
                            <button class="btn btn-sm btn-secondary" onclick="document.getElementById('ingredientsModalOverlay').remove(); productManager.openEditProductModal(${product.id})">Add Ingredients</button>
                        </div>
                    `}

                    <button class="btn btn-primary modal-action-btn" id="doneIngredientsModal">Got it</button>
                </div>
            </div>
        `;

        document.body.insertAdjacentHTML('beforeend', modalHTML);

        const overlay = document.getElementById('ingredientsModalOverlay');
        const closeBtn = document.getElementById('closeIngredientsModal');

        const close = () => overlay.remove();
        closeBtn.onclick = close;
        const doneBtn = document.getElementById('doneIngredientsModal');
        if (doneBtn) doneBtn.onclick = close;
        overlay.onclick = (e) => { if (e.target === overlay) close(); };
    }

    /**
     * Start Community Contribution Mode
     */
    /**
     * Part 64. If the product lists an ingredient that is not allowed in cosmetics, explain
     * it and ask before going on. Resolves true to continue, false to stop.
     */
    async confirmBannedIngredients(product, goLabel) {
        if (!(window.DigitalShelf && DigitalShelf.checkBanned)) return true;
        const hits = DigitalShelf.checkBanned(product);
        if (!hits.length) return true;
        return showConfirm('⛔ Not allowed in cosmetics', sanitizeHTML(DigitalShelf.bannedMessage(hits)), goLabel || 'Continue', 'Go back');
    }

    /**
     * Read the ingredient list from a photo of the pack (Part 62). On-device text
     * recognition; the result is put in the box for the user to check, never saved blind.
     */
    async scanIngredients(file) {
        if (this._scanning) return;
        const btn = document.getElementById('scanIngredientsBtn');
        const box = document.getElementById('productIngredients');
        this._scanning = true;
        if (btn) { btn.disabled = true; btn.textContent = '⏳ Reading…'; }
        try {
            const res = await IngredientScan.scanFile(file);
            // Part 63: only a real ingredient list goes in the box. The front of a pack
            // ("Moisture Rich Hydrating Toner") is turned away instead of pasted.
            if (!res.text || !res.accepted) {
                showToast(res.text
                    ? 'No ingredient list found in this photo. Photograph the back of the pack where it says "Ingredients".'
                    : 'No text found. Take a sharp, close photo of the ingredient list, flat and in good light.',
                    'warning', 6000);
                return;
            }
            if (box && box.value.trim() && box.value.trim() !== res.text) {
                const ok = await showConfirm('Replace ingredients?',
                    'The box already has an ingredient list. Replace it with the one read from the photo?',
                    'Replace', 'Keep mine');
                if (!ok) return;
            }
            if (box) {
                box.value = res.text;
                box.dispatchEvent(new Event('input', { bubbles: true }));
                box.classList.remove('scan-filled'); void box.offsetWidth; box.classList.add('scan-filled');
                box.scrollIntoView({ behavior: 'smooth', block: 'center' });
            }
            const banned = (window.DigitalShelf && DigitalShelf.checkBanned) ? DigitalShelf.checkBanned({ ingredients: res.text }) : [];
            const unknown = res.unknown || [];
            if (banned.length) {
                showToast('⛔ ' + DigitalShelf.bannedMessage(banned), 'error', 9000);
            } else if (!unknown.length) {
                showToast('Ingredients read from the photo. Check them against the pack before saving.', 'success', 5000);
            } else {
                const list = unknown.slice(0, 3).map(u => '"' + (u.length > 30 ? u.slice(0, 30) + '…' : u) + '"').join(', ');
                showToast('Ingredients read. Please check ' + (unknown.length === 1 ? 'this part' : 'these parts') + ': ' + list
                    + (unknown.length > 3 ? ' and ' + (unknown.length - 3) + ' more' : '') + '.', 'warning', 7000);
            }
        } catch (e) {
            console.error('Ingredient scan failed:', e);
            showToast((e && e.message) || 'Could not read the photo. Please try again.', 'error', 5000);
        } finally {
            this._scanning = false;
            if (btn) { btn.disabled = false; btn.textContent = '📷 Scan from pack'; }
        }
    }

    /** Open INKEEDecoder's search for this product in the browser (Part 62). */
    lookupIngredients() {
        const name = (document.getElementById('productName')?.value || '').trim();
        const brand = (document.getElementById('productBrand')?.value || '').trim();
        if (!name) {
            showToast('Type the product name first, then tap Find.', 'warning', 3500);
            this.markFieldError && this.markFieldError('productName');
            return;
        }
        if (!window.IngredientScan) return;
        IngredientScan.openLookup(name, brand);
        showToast('Opening INKEEDecoder. Copy the ingredient list there, then paste it into Ingredients.', 'info', 5000);
    }

    startContribution() {
        this.contributionMode = true;
        
        // Scroll to manual fields and highlight them
        const brandInput = document.getElementById('productBrand');
        const categoryInput = document.getElementById('productCategory');
        
        if (brandInput) brandInput.focus();
        
        // A toast, not alert(): alert() blocks the whole web view until dismissed, and
        // window.notifications never existed, so every tap used to hit the alert (Part 59).
        showToast('Add manually: fill in Brand, Category and a photo. For Ingredients, tap Scan from pack or paste the list. Then Save.', 'info', 5000);
        
        // Hide suggestions
        const suggestions = document.getElementById('searchSuggestions');
        if (suggestions) suggestions.style.display = 'none';
        
        console.log('👥 Magic Context: Switched to Community Contribution mode.');
    }

    /**
     * Persist to Community Database (IndexedDB)
     */
    async persistToCommunityDB(product) {
        try {
            // Format for CloudCache compatibility
            const entry = {
                product_name: product.name || '',
                brands: product.brand || '',
                categories: product.category || '',
                ingredients_text: product.ingredients || '',
                // From the saved product: the form (and selectedPhoto) is already closed and
                // cleared by the time this runs in the background (Part 60).
                image_url: product.photo || this.selectedPhoto || '',
                source: 'Community Contribution 👥'
            };

            if (window.StorageManager) {
                await window.StorageManager.saveCommunityProduct(entry);
                
                // Update in-memory Discovery cache immediately so it's searchable without refresh
                if (window.DiscoveryService && window.DiscoveryService.communityDatabase) {
                    window.DiscoveryService.communityDatabase.push(entry);
                }
                
                console.log('✨ Magic Memory: Product successfully added to Community Database.');
                showToast('Successfully added to Community Database! 🇲🇾', 'success');
            }
        } catch (e) {
            console.error('Failed to persist to community DB:', e);
        }
    }

    /**
     * Recalculate PAO status for all products dynamically
     * Called on every product load to keep days_remaining and pao_status current
     */
    recalculatePao(products) {
        if (!products || products.length === 0) return;

        const today = new Date();
        today.setHours(0, 0, 0, 0);
        const oneDayMs = 24 * 60 * 60 * 1000;

        for (const product of products) {
            if (!product.pao_months || !product.date_opened) continue;
            // DigitalShelf.paoStatus: local calendar dates, no month overflow (Part 58).
            const pao = DigitalShelf.paoStatus(product.date_opened, product.pao_months, today);
            if (!pao) continue;
            product.days_remaining = pao.daysRemaining;
            product.pao_status = pao.status;
            product.pao_expiry_date = pao.expiry;
        }

        console.log(`🫙 PAO: Recalculated status for ${products.filter(p => p.pao_months && p.date_opened).length} products`);
    }

    /**
     * Check PAO thresholds and fire toast alerts (once per day per product)
     */
    checkPaoAlerts(products) {
        if (!products || products.length === 0) return;

        const todayStr = getLocalDateString();

        for (const product of products) {
            if (!product.pao_months || !product.date_opened) continue;

            const days = product.days_remaining;
            const status = product.pao_status;
            const name = product.name || 'Product';

            // Skip if already alerted today
            if (product.last_alerted_date === todayStr) continue;

            let alertMsg = null;

            if (status === 'expired') {
                alertMsg = `🔴 ${name} has passed its PAO. Stop using to avoid microbial contamination.`;
            } else if (days <= 7) {
                alertMsg = `🔴 ${name} expires in ${days} days. Consider replacing.`;
            } else if (days <= 14) {
                alertMsg = `⚠️ ${name} is expiring soon — ${days} days left.`;
            } else if (days <= 30) {
                alertMsg = `⚠️ ${name} expires in ${days} days.`;
            }

            if (alertMsg) {
                // Fire toast
                if (typeof showToast === 'function') {
                    const type = (status === 'expired' || days <= 7) ? 'error' : 'warning';
                    showToast(alertMsg, type);
                }

                // Mark as alerted today — persist so we don't re-fire on refresh
                product.last_alerted_date = todayStr;

                // Save updated alert date to storage (fire-and-forget)
                StorageManager.saveProduct(product).catch(err => {
                    console.warn('Failed to persist last_alerted_date:', err);
                });
            }
        }
    }
}

// Initialize product manager when DOM is ready
if (typeof window !== 'undefined') {
    window.ProductManager = ProductManager;
}
