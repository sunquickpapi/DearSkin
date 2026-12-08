// ========================================
// Storage Manager - Data Persistence Layer
// ========================================

const StorageManager = {

    /**
     * Initialize IndexedDB for storing photos and large data
     */
    async initDB() {
        return new Promise((resolve, reject) => {
            const request = indexedDB.open('DearSkinDB', 2);

            request.onerror = () => reject(request.error);
            request.onsuccess = () => resolve(request.result);

            request.onupgradeneeded = (event) => {
                const db = event.target.result;

                // Create object stores
                if (!db.objectStoreNames.contains('photos')) {
                    const photoStore = db.createObjectStore('photos', { keyPath: 'id', autoIncrement: true });
                    photoStore.createIndex('date', 'date', { unique: false });
                    photoStore.createIndex('type', 'type', { unique: false });
                }

                if (!db.objectStoreNames.contains('products')) {
                    const productStore = db.createObjectStore('products', { keyPath: 'id', autoIncrement: true });
                    productStore.createIndex('name', 'name', { unique: false });
                    productStore.createIndex('category', 'category', { unique: false });
                }

                // Community Products Store (Tier for user-added products with images)
                if (!db.objectStoreNames.contains('communityProducts')) {
                    const communityStore = db.createObjectStore('communityProducts', { keyPath: 'id', autoIncrement: true });
                    communityStore.createIndex('product_name', 'product_name', { unique: false });
                    communityStore.createIndex('brands', 'brands', { unique: false });
                }
            };
        });
    },

    // Flag to prevent sync loops during pull-and-merge
    isSyncing: false,

    /**
     * Save data to localStorage
     */
    save(key, data) {
        try {
            const serialized = JSON.stringify(data);
            localStorage.setItem(key, serialized);

            // Sync specific keys to Firestore immediately if user is signed in and not currently syncing
            if (!this.isSyncing && window.FirebaseStorage && window.FirebaseStorage.isUserSignedIn()) {
                if (key === 'skinLogs') {
                    window.FirebaseStorage.saveSkinLogs(data).catch(console.error);
                } else if (key === 'routineStats') {
                    window.FirebaseStorage.saveRoutineStats(data).catch(console.error);
                } else if (key === 'routineHistory') {
                    window.FirebaseStorage.saveRoutineHistory(data).catch(console.error);
                } else if (key.startsWith('routines_')) {
                    const dateStr = key.replace('routines_', '');
                    window.FirebaseStorage.saveDailyRoutineStatus(dateStr, data).catch(console.error);
                }
            }

            return true;
        } catch (error) {
            console.error('Error saving to localStorage:', error);
            return false;
        }
    },

    /**
     * Load data from localStorage
     */
    load(key, defaultValue = null) {
        try {
            const serialized = localStorage.getItem(key);
            if (serialized === null) {
                return defaultValue;
            }
            return JSON.parse(serialized);
        } catch (error) {
            console.error('Error loading from localStorage:', error);
            return defaultValue;
        }
    },

    /**
     * Remove data from localStorage
     */
    remove(key) {
        try {
            localStorage.removeItem(key);
            return true;
        } catch (error) {
            console.error('Error removing from localStorage:', error);
            return false;
        }
    },

    /**
     * Clear all localStorage data
     */
    clear() {
        try {
            localStorage.clear();
            return true;
        } catch (error) {
            console.error('Error clearing localStorage:', error);
            return false;
        }
    },

    /**
     * Save photo to IndexedDB
     */
    async savePhoto(photoData) {
        try {
            const db = await this.initDB();
            const transaction = db.transaction(['photos'], 'readwrite');
            const store = transaction.objectStore('photos');

            const photo = {
                data: photoData.data,
                date: photoData.date || new Date().toISOString(),
                type: photoData.type || 'progress',
                notes: photoData.notes || '',
                symptoms: photoData.symptoms || []
            };

            return new Promise((resolve, reject) => {
                const request = store.add(photo);
                request.onsuccess = () => resolve(request.result);
                request.onerror = () => reject(request.error);
            });
        } catch (error) {
            console.error('Error saving photo:', error);
            throw error;
        }
    },

    /**
     * Get all photos from IndexedDB
     */
    async getPhotos(type = null) {
        try {
            const db = await this.initDB();
            const transaction = db.transaction(['photos'], 'readonly');
            const store = transaction.objectStore('photos');

            return new Promise((resolve, reject) => {
                const request = type
                    ? store.index('type').getAll(type)
                    : store.getAll();

                request.onsuccess = () => resolve(request.result);
                request.onerror = () => reject(request.error);
            });
        } catch (error) {
            console.error('Error getting photos:', error);
            return [];
        }
    },

    /**
     * Delete photo from IndexedDB
     */
    async deletePhoto(id) {
        try {
            const db = await this.initDB();
            const transaction = db.transaction(['photos'], 'readwrite');
            const store = transaction.objectStore('photos');

            return new Promise((resolve, reject) => {
                const request = store.delete(id);
                request.onsuccess = () => resolve(true);
                request.onerror = () => reject(request.error);
            });
        } catch (error) {
            console.error('Error deleting photo:', error);
            return false;
        }
    },

    /**
     * Save product to IndexedDB
     */
    async saveProduct(productData) {
        try {
            // Normalize product ID to number for consistent type safety
            if (productData && productData.id !== undefined && productData.id !== null) {
                productData.id = Number(productData.id);
            }

            const db = await this.initDB();
            const transaction = db.transaction(['products'], 'readwrite');
            const store = transaction.objectStore('products');
            // Each initDB() opens a new connection; close it when done so they don't pile up (Part 61)
            transaction.oncomplete = transaction.onabort = () => { try { db.close(); } catch (_) {} };

            return new Promise((resolve, reject) => {
                transaction.onerror = () => reject(transaction.error);
                const request = productData.id
                    ? store.put(productData)
                    : store.add(productData);

                request.onsuccess = () => resolve(request.result);
                request.onerror = () => reject(request.error);
            });
        } catch (error) {
            console.error('Error saving product:', error);
            throw error;
        }
    },

    /**
     * Save multiple products to IndexedDB in a single transaction
     */
    async saveProductsBulk(products) {
        if (!products || products.length === 0) return;
        try {
            // Normalize product IDs to number for consistent type safety
            products.forEach(p => {
                if (p && p.id !== undefined && p.id !== null) {
                    p.id = Number(p.id);
                }
            });

            const db = await this.initDB();
            const transaction = db.transaction(['products'], 'readwrite');
            const store = transaction.objectStore('products');

            const promises = products.map(productData => {
                return new Promise((resolve, reject) => {
                    const request = productData.id
                        ? store.put(productData)
                        : store.add(productData);

                    request.onsuccess = () => resolve(request.result);
                    request.onerror = () => reject(request.error);
                });
            });

            await Promise.all(promises);
        } catch (error) {
            console.error('Error saving products in bulk:', error);
            throw error;
        }
    },


    async getProducts() {
        try {
            const db = await this.initDB();
            const transaction = db.transaction(['products'], 'readonly');
            const store = transaction.objectStore('products');

            return new Promise((resolve, reject) => {
                const request = store.getAll();
                request.onsuccess = () => {
                    const allProducts = request.result || [];
                    // Only return products that are NOT archived
                    resolve(allProducts.filter(p => !p.isArchived));
                };
                request.onerror = () => reject(request.error);
            });
        } catch (error) {
            console.error('Error getting products:', error);
            return [];
        }
    },

    /**
     * Get ALL products including archived (Internal use)
     */
    async getAllProductsRaw() {
        try {
            const db = await this.initDB();
            const transaction = db.transaction(['products'], 'readonly');
            const store = transaction.objectStore('products');

            return new Promise((resolve, reject) => {
                const request = store.getAll();
                request.onsuccess = () => resolve(request.result || []);
                request.onerror = () => reject(request.error);
            });
        } catch (error) {
            return [];
        }
    },
    
    /**
     * Save community product to IndexedDB (User-added with images)
     */
    async saveCommunityProduct(product) {
        try {
            const db = await this.initDB();
            const transaction = db.transaction(['communityProducts'], 'readwrite');
            const store = transaction.objectStore('communityProducts');
            
            return new Promise((resolve, reject) => {
                const request = store.add(product);
                request.onsuccess = () => resolve(request.result);
                request.onerror = () => reject(request.error);
            });
        } catch (error) {
            console.error('Error saving community product:', error);
            throw error;
        }
    },

    /**
     * Get all community products from IndexedDB
     */
    async getAllCommunityProducts() {
        try {
            const db = await this.initDB();
            const transaction = db.transaction(['communityProducts'], 'readonly');
            const store = transaction.objectStore('communityProducts');
            
            return new Promise((resolve, reject) => {
                const request = store.getAll();
                request.onsuccess = () => resolve(request.result);
                request.onerror = () => reject(request.error);
            });
        } catch (error) {
            console.error('Error getting community products:', error);
            return [];
        }
    },

    async deleteProduct(id) {
        try {
            const allProducts = await this.getAllProductsRaw();
            const product = allProducts.find(p => String(p.id) === String(id));
            
            if (product) {
                console.log('📦 Archiving product instead of deleting:', product.name);
                product.isArchived = true;
                product.archivedAt = new Date().toISOString();
                return await this.saveProduct(product);
            }
            return false;
        } catch (error) {
            console.error('Error archiving product:', error);
            return false;
        }
    },

    /**
     * Export all data as JSON
     */
    async exportData() {
        try {
            const photos = await this.getPhotos();
            const products = await this.getProducts();

            const data = {
                version: '1.0',
                exportDate: new Date().toISOString(),
                userProfile: this.load('userProfile'),
                routines: this.load('routines'),
                settings: this.load('settings'),
                skinLogs: this.load('skinLogs'),
                photos: photos,
                products: products
            };

            return data;
        } catch (error) {
            console.error('Error exporting data:', error);
            throw error;
        }
    },

    /**
     * Import data from JSON
     */
    async importData(data) {
        try {
            // Validate data structure
            if (!data.version) {
                throw new Error('Invalid data format');
            }

            // Import localStorage data
            if (data.userProfile) this.save('userProfile', data.userProfile);
            if (data.routines) this.save('routines', data.routines);
            if (data.settings) this.save('settings', data.settings);
            if (data.skinLogs) this.save('skinLogs', data.skinLogs);

            // Import photos
            if (data.photos && data.photos.length > 0) {
                for (const photo of data.photos) {
                    await this.savePhoto(photo);
                }
            }

            // Import products
            if (data.products && data.products.length > 0) {
                for (const product of data.products) {
                    await this.saveProduct(product);
                }
            }

            return true;
        } catch (error) {
            console.error('Error importing data:', error);
            throw error;
        }
    },

    /**
     * Clear all local data (IndexedDB and localStorage)
     * Used when switching users
     */
    async clearAllData() {
        try {
            // 1. Clear localStorage
            localStorage.clear();
            console.log('✅ localStorage cleared');

            // 2. Clear Primary IndexedDB (DearSkinDB)
            const db = await this.initDB();

            // Clear products
            const productTransaction = db.transaction(['products'], 'readwrite');
            const productStore = productTransaction.objectStore('products');
            await new Promise((resolve, reject) => {
                const request = productStore.clear();
                request.onsuccess = () => resolve();
                request.onerror = () => reject(request.error);
            });
            console.log('✅ Products cleared from IndexedDB');

            // Clear photos
            const photoTransaction = db.transaction(['photos'], 'readwrite');
            const photoStore = photoTransaction.objectStore('photos');
            await new Promise((resolve, reject) => {
                const request = photoStore.clear();
                request.onsuccess = () => resolve();
                request.onerror = () => reject(request.error);
            });
            console.log('✅ Photos cleared from IndexedDB');
            db.close();

            // 3. Clear Progress Journey Database (DearSkinProgressDB) without deleting it
            // This is critical to prevent photo leakage between users and avoids deleteDatabase blocks
            let progressDb = null;
            try {
                progressDb = await new Promise((resolve, reject) => {
                    const request = indexedDB.open('DearSkinProgressDB', 1);
                    request.onerror = () => reject(request.error);
                    request.onsuccess = () => resolve(request.result);
                    request.onupgradeneeded = (event) => {
                        const db = event.target.result;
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

                if (progressDb.objectStoreNames.contains('progressEntries')) {
                    const progressTransaction = progressDb.transaction(['progressEntries'], 'readwrite');
                    const progressStore = progressTransaction.objectStore('progressEntries');
                    await new Promise((resolve, reject) => {
                        const request = progressStore.clear();
                        request.onsuccess = () => resolve();
                        request.onerror = () => reject(request.error);
                    });
                    console.log('✅ Progress entries cleared from IndexedDB');
                }
            } catch (err) {
                console.warn('⚠️ Could not clear Progress Journey Database:', err);
            } finally {
                if (progressDb) {
                    progressDb.close();
                }
            }

            return true;
        } catch (error) {
            console.error('Error clearing data:', error);
            return false;
        }
    },

    /**
     * Get storage usage estimate
     */
    async getStorageEstimate() {
        if ('storage' in navigator && 'estimate' in navigator.storage) {
            const estimate = await navigator.storage.estimate();
            return {
                usage: estimate.usage,
                quota: estimate.quota,
                percentUsed: (estimate.usage / estimate.quota) * 100
            };
        }
        return null;
    },

    // ========================================
    // Progress Entries - Firebase Integration
    // ========================================

    /**
     * Upload progress image to Firebase Storage
     */
    async uploadProgressImage(imageData, userId) {
        try {
            if (!userId) {
                throw new Error('User ID required for uploading');
            }

            // Check Firebase availability
            if (!firebase || !firebase.storage || !window.firebaseAuth || !window.firebaseAuth.currentUser) {
                console.warn('Firebase not available, storing locally only');
                return null;
            }

            // Convert base64 to blob (High-Performance Turbo Conversion)
            await new Promise(r => requestAnimationFrame(r)); // Yield for UI
            const blob = ImageUtils.base64ToBlob(imageData);
            await new Promise(r => requestAnimationFrame(r)); // Yield again

            // Create unique filename
            const timestamp = Date.now();
            const filename = `progress/${userId}/${timestamp}.jpg`;

            // Upload to Firebase Storage
            const storageRef = firebase.storage().ref();
            const imageRef = storageRef.child(filename);
            const snapshot = await imageRef.put(blob);
            const downloadURL = await snapshot.ref.getDownloadURL();

            console.log('✅ Image uploaded to Firebase Storage:', downloadURL);
            return downloadURL;
        } catch (error) {
            console.error('Error uploading progress image:', error);
            return null;
        }
    },

    /**
     * Get all progress entries from Firestore (with local IndexedDB fallback and caching)
     */
    async getProgressEntries(forceRefresh = false) {
        try {
            const user = window.firebaseAuth?.currentUser;

            // Cache-first: Load from local IndexedDB first to avoid duplicate network queries
            if (!forceRefresh) {
                const localEntries = await this.getLocalProgressEntries();
                if (localEntries && localEntries.length > 0) {
                    console.log('✅ Loaded progress entries from local cache');
                    return localEntries;
                }
            }

            if (!user || !window.firebaseDb) {
                console.warn('Firebase or user not available, using local data');
                return await this.getLocalProgressEntries();
            }

            const db = window.firebaseDb;
            const progressRef = db.collection('users')
                .doc(user.uid)
                .collection('progress')
                .orderBy('timestamp', 'desc');

            const snapshot = await progressRef.get();
            const entries = [];

            snapshot.forEach(doc => {
                entries.push({
                    id: doc.id,
                    ...doc.data()
                });
            });

            // Cache cloud entries to local IndexedDB in background
            this.cacheProgressEntriesLocally(entries).catch(console.error);

            return entries;
        } catch (error) {
            console.error('Error getting progress entries from Firestore, falling back to local:', error);
            return await this.getLocalProgressEntries();
        }
    },

    /**
     * Cache progress entries locally to IndexedDB progressEntries store
     */
    async cacheProgressEntriesLocally(entries) {
        if (!entries || entries.length === 0) return;
        let db = null;
        try {
            db = await new Promise((resolve, reject) => {
                const request = indexedDB.open('DearSkinProgressDB', 1);
                request.onerror = () => reject(request.error);
                request.onsuccess = () => resolve(request.result);
                request.onupgradeneeded = (event) => {
                    const db = event.target.result;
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

            // 1. Fetch current local entries in a readonly transaction
            const localEntries = await new Promise((resolve, reject) => {
                const tx = db.transaction(['progressEntries'], 'readonly');
                const store = tx.objectStore('progressEntries');
                const request = store.getAll();
                request.onsuccess = () => resolve(request.result || []);
                request.onerror = () => reject(request.error);
            });

            // 2. Open a readwrite transaction and execute all writes
            const writeTx = db.transaction(['progressEntries'], 'readwrite');
            const writeStore = writeTx.objectStore('progressEntries');
            const promises = [];

            for (const entry of entries) {
                const existing = localEntries.find(e => e.timestamp === entry.timestamp);
                if (existing) {
                    // Update firestoreId if not set
                    if (!existing.firestoreId) {
                        existing.firestoreId = entry.id;
                        promises.push(new Promise((resolve, reject) => {
                            const req = writeStore.put(existing);
                            req.onsuccess = () => resolve();
                            req.onerror = () => reject(req.error);
                        }));
                    }
                } else {
                    // Save new cloud-only entry locally
                    const entryToCache = { ...entry };
                    const firestoreId = entry.id;
                    delete entryToCache.id;
                    entryToCache.firestoreId = firestoreId;

                    promises.push(new Promise((resolve, reject) => {
                        const req = writeStore.add(entryToCache);
                        req.onsuccess = () => resolve();
                        req.onerror = () => reject(req.error);
                    }));
                }
            }

            if (promises.length > 0) {
                await Promise.all(promises);
            }
        } catch (error) {
            console.error('Error caching progress entries locally:', error);
        } finally {
            if (db) {
                db.close();
            }
        }
    },

    /**
     * Get progress entries from local IndexedDB
     */
    async getLocalProgressEntries() {
        let db = null;
        try {
            db = await new Promise((resolve, reject) => {
                const request = indexedDB.open('DearSkinProgressDB', 1);
                request.onerror = () => reject(request.error);
                request.onsuccess = () => resolve(request.result);
                request.onupgradeneeded = (event) => {
                    const db = event.target.result;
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

            const transaction = db.transaction(['progressEntries'], 'readonly');
            const store = transaction.objectStore('progressEntries');
            const result = await new Promise((resolve, reject) => {
                const request = store.getAll();
                request.onsuccess = () => {
                    const result = request.result || [];
                    result.sort((a, b) => b.timestamp - a.timestamp);
                    resolve(result);
                };
                request.onerror = () => reject(request.error);
            });
            return result;
        } catch (error) {
            console.error('Error getting local progress entries:', error);
            return [];
        } finally {
            if (db) {
                db.close();
            }
        }
    },

    /**
     * Add progress entry to Firestore with Cloud Storage integration
     */
    async addProgressEntry(entry, imageData) {
        try {
            const user = window.firebaseAuth?.currentUser;

            if (!user || !window.firebaseDb) {
                console.warn('Firebase not available, entry not synced to cloud');
                return null;
            }

            console.log('📤 Preparing progress storage (Cloud Storage + Firestore)...');

            // 1. Upload image to Cloud Storage first
            let imageUrl = imageData; // Fallback to base64
            try {
                const cloudUrl = await this.uploadProgressImage(imageData, user.uid);
                if (cloudUrl) {
                    imageUrl = cloudUrl;
                    console.log('✨ Image successfully moved to Cloud Storage');
                } else {
                    console.warn('⚠️ Cloud Storage upload failed, checking size for Firestore fallback...');
                    // Check base64 size (approximate)
                    const sizeInBytes = (imageData.length * 3) / 4;
                    if (sizeInBytes > 1000000) { // >1MB
                        throw new Error('Image too large for Firestore fallback. Cloud Storage upload is required.');
                    }
                }
            } catch (storageError) {
                console.error('Cloud Storage Error:', storageError);
                // Continue with base64 only if small enough
                const sizeInBytes = (imageData.length * 3) / 4;
                if (sizeInBytes > 1000000) throw storageError;
            }

            // 2. Prepare entry data for Firestore
            const entryData = {
                timestamp: entry.timestamp || Date.now(),
                date: entry.date || new Date().toISOString().split('T')[0],
                imageUrl: imageUrl, 
                analysis: entry.analysis || {},
                notes: entry.notes || "",
                sentiment: entry.sentiment || null,
                storagePath: imageUrl.includes('firebaseapp.com') || imageUrl.includes('googleapis.com') ? 'cloud' : 'local'
            };

            // 3. Save to Firestore
            const db = window.firebaseDb;
            const docRef = await db.collection('users')
                .doc(user.uid)
                .collection('progress')
                .add(entryData);

            console.log('✅ Progress entry finalized in Firestore:', docRef.id);

            return {
                id: docRef.id,
                ...entryData
            };
        } catch (error) {
            console.error('Error in addProgressEntry workflow:', error);
            throw error; // Rethrow so ProgressManager can handle UI feedback
        }
    },

    /**
     * Delete progress entry from Firestore
     */
    async deleteProgressEntry(entryId) {
        try {
            const user = window.firebaseAuth?.currentUser;

            if (!user || !window.firebaseDb) {
                console.warn('Firebase not available, deletion not synced');
                return false;
            }

            const db = window.firebaseDb;
            await db.collection('users')
                .doc(user.uid)
                .collection('progress')
                .doc(entryId)
                .delete();

            console.log('✅ Entry deleted from Firestore:', entryId);

            return true;
        } catch (error) {
            console.error('Error deleting progress entry:', error);
            return false;
        }
    },


    /**
     * Export all data as JSON
     */
    async exportData() {
        try {
            const photos = await this.getPhotos();
            const products = await this.getProducts();

            const data = {
                version: '1.0',
                exportDate: new Date().toISOString(),
                userProfile: this.load('userProfile'),
                routines: this.load('routines'),
                settings: this.load('settings'),
                skinLogs: this.load('skinLogs'),
                photos: photos,
                products: products
            };

            return data;
        } catch (error) {
            console.error('Error exporting data:', error);
            throw error;
        }
    },

    /**
     * Import data from JSON
     */
    async importData(data) {
        try {
            // Validate data structure
            if (!data.version) {
                throw new Error('Invalid data format');
            }

            // Import localStorage data
            if (data.userProfile) this.save('userProfile', data.userProfile);
            if (data.routines) this.save('routines', data.routines);
            if (data.settings) this.save('settings', data.settings);
            if (data.skinLogs) this.save('skinLogs', data.skinLogs);

            // Import photos
            if (data.photos && data.photos.length > 0) {
                for (const photo of data.photos) {
                    await this.savePhoto(photo);
                }
            }

            // Import products
            if (data.products && data.products.length > 0) {
                for (const product of data.products) {
                    await this.saveProduct(product);
                }
            }

            return true;
        } catch (error) {
            console.error('Error importing data:', error);
            throw error;
        }
    },

};

// Initialize database on load
StorageManager.initDB().catch(console.error);

// Export to window for global access
if (typeof window !== 'undefined') {
    window.StorageManager = StorageManager;
}

