// ========================================
// Firebase Firestore Storage Helper
// ========================================

class FirebaseStorageManager {
    constructor() {
        this.db = window.firebaseDb;
        this.auth = window.firebaseAuth;
    }

    /**
     * Get current user ID
     */
    getCurrentUserId() {
        const user = this.auth.currentUser;
        if (!user) {
            throw new Error('No user signed in');
        }
        return user.uid;
    }

    /**
     * Check if user is signed in
     */
    isUserSignedIn() {
        return this.auth.currentUser !== null;
    }

    // ========================================
    // Products
    // ========================================

    /**
     * Save product to Firestore
     */
    async saveProduct(product) {
        try {
            // Normalize product ID to number for consistent type safety
            if (product && product.id !== undefined && product.id !== null) {
                product.id = Number(product.id);
            }

            const userId = this.getCurrentUserId();
            const productsRef = this.db.collection('users').doc(userId).collection('products');

            if (product.id) {
                // Update existing product
                await productsRef.doc(product.id.toString()).set(product, { merge: true });
                console.log('Product updated in Firestore:', product.id);
                return product.id;
            } else {
                // Create new product
                const docRef = await productsRef.add(product);
                const newId = parseInt(Date.now()); // Use timestamp as ID
                await docRef.update({ id: newId });
                console.log('Product added to Firestore:', newId);
                return newId;
            }
        } catch (error) {
            console.error('Error saving product to Firestore:', error);
            throw error;
        }
    }

    /**
     * Get all products from Firestore
     */
    async getProducts() {
        // lastGetFailed tells callers an empty list means "could not load", not "no
        // products" — reconcile must not archive local products on a failed load (Part 60).
        this.lastGetFailed = false;
        try {
            const userId = this.getCurrentUserId();
            const snapshot = await this.db.collection('users')
                .doc(userId)
                .collection('products')
                .get();

            const products = [];
            snapshot.forEach(doc => {
                const data = doc.data();
                // Filter out archived products in client
                if (!data.isArchived) {
                    products.push(data);
                }
            });

            console.log('Active products loaded from Firestore:', products.length);
            return products;
        } catch (error) {
            console.error('Error getting products from Firestore:', error);
            this.lastGetFailed = true;
            return [];
        }
    }

    async deleteProduct(productId) {
        try {
            const userId = this.getCurrentUserId();
            
            // Normalize query IDs to search both string and number types
            const numId = Number(productId);
            const strId = String(productId);
            const idsToCheck = [];
            if (!isNaN(numId)) idsToCheck.push(numId);
            idsToCheck.push(strId);

            const snapshot = await this.db.collection('users')
                .doc(userId)
                .collection('products')
                .where('id', 'in', idsToCheck)
                .get();

            if (snapshot.empty) {
                console.warn(`⚠️ FirebaseStorage.deleteProduct: No matching Firestore documents found with id in [${idsToCheck.join(', ')}] for user ${userId}`);
                return;
            }

            const batch = this.db.batch();
            snapshot.forEach(doc => {
                // Perform a hard-delete (remove completely from Firestore)
                batch.delete(doc.ref);
            });

            await batch.commit();
            console.log('Product permanently deleted from Firestore:', productId);
        } catch (error) {
            console.error('Error deleting product from Firestore:', error);
            throw error;
        }
    }

    /**
     * Browser console migration utility to normalize all existing product IDs to numeric type.
     * Run in console: await window.FirebaseStorage.migrateProductIds();
     */
    async migrateProductIds() {
        try {
            const userId = this.getCurrentUserId();
            console.log('🔄 Starting Firestore product ID type normalization for user:', userId);
            
            const snapshot = await this.db.collection('users')
                .doc(userId)
                .collection('products')
                .get();
            
            let count = 0;
            const batch = this.db.batch();
            
            snapshot.forEach(doc => {
                const data = doc.data();
                if (data.id !== undefined && data.id !== null && typeof data.id !== 'number') {
                    const numericId = Number(data.id);
                    if (!isNaN(numericId)) {
                        batch.update(doc.ref, { id: numericId });
                        count++;
                    }
                }
            });
            
            if (count > 0) {
                await batch.commit();
                console.log(`✅ Successfully normalized ${count} product IDs to numbers in Firestore.`);
            } else {
                console.log('ℹ️ All product IDs are already normalized to numbers in Firestore.');
            }
        } catch (error) {
            console.error('❌ Error running product ID migration:', error);
        }
    }

    /**
     * Browser console migration utility to permanently delete all archived products in Firestore.
     * Run in console: await window.FirebaseStorage.deleteArchivedProducts();
     */
    async deleteArchivedProducts() {
        try {
            const userId = this.getCurrentUserId();
            console.log('🔄 Scanning Firestore products to permanently delete archived documents for user:', userId);

            const snapshot = await this.db.collection('users')
                .doc(userId)
                .collection('products')
                .where('isArchived', '==', true)
                .get();

            let count = 0;
            const batch = this.db.batch();

            snapshot.forEach(doc => {
                batch.delete(doc.ref);
                count++;
            });

            if (count > 0) {
                await batch.commit();
                console.log(`✅ Successfully deleted ${count} archived product documents from Firestore.`);
            } else {
                console.log('ℹ️ No archived product documents found in Firestore.');
            }
        } catch (error) {
            console.error('❌ Error running archived products deletion migration:', error);
        }
    }

    // ========================================
    // Routines
    // ========================================

    /**
     * Save routine to Firestore
     */
    async saveRoutine(routineType, steps, routinesDone = 0, completionDates = [], startTime = null, endTime = null) {
        try {
            const userId = this.getCurrentUserId();
            await this.db.collection('users')
                .doc(userId)
                .collection('routines')
                .doc(routineType)
                .set({
                    steps,
                    routinesDone,
                    completionDates,
                    startTime,
                    endTime,
                    updatedAt: firebase.firestore.FieldValue.serverTimestamp()
                });

            console.log(`${routineType} routine saved to Firestore with count: ${routinesDone} and ${completionDates.length} history entries`);
        } catch (error) {
            console.error('Error saving routine to Firestore:', error);
            throw error;
        }
    }

    /**
     * Get routine from Firestore
     */
    async getRoutine(routineType) {
        try {
            const userId = this.getCurrentUserId();
            const doc = await this.db.collection('users')
                .doc(userId)
                .collection('routines')
                .doc(routineType)
                .get();

            if (doc.exists) {
                const data = doc.data();
                return {
                    steps: data.steps || [],
                    routinesDone: data.routinesDone || 0,
                    completionDates: data.completionDates || [],
                    startTime: data.startTime || null,
                    endTime: data.endTime || null
                };
            }
            return { steps: [], routinesDone: 0, completionDates: [] };
        } catch (error) {
            console.error('Error getting routine from Firestore:', error);
            return { steps: [], routinesDone: 0 };
        }
    }

    /**
     * Get all routines from Firestore
     */
    async getRoutines() {
        try {
            const morning = await this.getRoutine('morning');
            const evening = await this.getRoutine('evening');
            return {
                morning: morning.steps,
                evening: evening.steps,
                morningCount: morning.routinesDone,
                eveningCount: evening.routinesDone,
                morningDates: morning.completionDates || [],
                eveningDates: evening.completionDates || [],
                morningStart: morning.startTime,
                morningEnd: morning.endTime,
                eveningStart: evening.startTime,
                eveningEnd: evening.endTime
            };
        } catch (error) {
            console.error('Error getting routines from Firestore:', error);
            return { morning: [], evening: [], morningCount: 0, eveningCount: 0 };
        }
    }

    // ========================================
    // Progress / Photos
    // ========================================

    /**
     * Save progress entry to Firestore
     */
    async saveProgress(entry) {
        try {
            const userId = this.getCurrentUserId();
            const progressRef = this.db.collection('users').doc(userId).collection('progress');

            if (entry.id) {
                await progressRef.doc(entry.id.toString()).set(entry, { merge: true });
                return entry.id;
            } else {
                const docRef = await progressRef.add(entry);
                const newId = Date.now();
                await docRef.update({ id: newId });
                return newId;
            }
        } catch (error) {
            console.error('Error saving progress to Firestore:', error);
            throw error;
        }
    }

    /**
     * Get all progress entries from Firestore
     */
    async getProgress() {
        try {
            const userId = this.getCurrentUserId();
            const snapshot = await this.db.collection('users')
                .doc(userId)
                .collection('progress')
                .orderBy('timestamp', 'desc')
                .get();

            const entries = [];
            snapshot.forEach(doc => {
                entries.push(doc.data());
            });

            return entries;
        } catch (error) {
            console.error('Error getting progress from Firestore:', error);
            return [];
        }
    }

    /**
     * Delete progress entry from Firestore
     */
    async deleteProgress(entryId) {
        try {
            const userId = this.getCurrentUserId();
            const snapshot = await this.db.collection('users')
                .doc(userId)
                .collection('progress')
                .where('id', '==', entryId)
                .get();

            const batch = this.db.batch();
            snapshot.forEach(doc => {
                batch.delete(doc.ref);
            });

            await batch.commit();
            console.log('Progress entry deleted from Firestore:', entryId);
        } catch (error) {
            console.error('Error deleting progress from Firestore:', error);
            throw error;
        }
    }

    // ========================================
    // Reminders
    // ========================================

    /**
     * Save reminder to Firestore
     */
    async saveReminder(reminder) {
        try {
            const userId = this.getCurrentUserId();
            console.log('☁️ Firestore Save Start - User ID:', userId);
            const remindersRef = this.db.collection('users').doc(userId).collection('reminders');

            if (reminder.id) {
                // Update existing
                await remindersRef.doc(reminder.id.toString()).set({
                    ...reminder,
                    updatedAt: firebase.firestore.FieldValue.serverTimestamp()
                }, { merge: true });
                return reminder.id;
            } else {
                // Create new
                const newId = Date.now();
                await remindersRef.doc(newId.toString()).set({
                    ...reminder,
                    id: newId,
                    updatedAt: firebase.firestore.FieldValue.serverTimestamp()
                });
                return newId;
            }
        } catch (error) {
            console.error('Error saving reminder to Firestore:', error);
            throw error;
        }
    }

    /**
     * Get all reminders from Firestore
     */
    async getReminders() {
        try {
            const userId = this.getCurrentUserId();
            const snapshot = await this.db.collection('users')
                .doc(userId)
                .collection('reminders')
                .orderBy('updatedAt', 'desc')
                .get();

            const reminders = [];
            snapshot.forEach(doc => {
                reminders.push(doc.data());
            });

            return reminders;
        } catch (error) {
            console.error('Error getting reminders from Firestore:', error);
            return [];
        }
    }

    /**
     * Delete reminder from Firestore
     */
    async deleteReminder(reminderId) {
        try {
            const userId = this.getCurrentUserId();
            await this.db.collection('users')
                .doc(userId)
                .collection('reminders')
                .doc(reminderId.toString())
                .delete();

            console.log('Reminder deleted from Firestore:', reminderId);
        } catch (error) {
            console.error('Error deleting reminder from Firestore:', error);
            throw error;
        }
    }

    // ========================================
    // User Profile
    // ========================================

    /**
     * Save user profile to Firestore
     */
    async saveUserProfile(profile) {
        try {
            const userId = this.getCurrentUserId();
            // We save the profile both as a sub-object for legacy and at the root for new flat structure
            // This ensures top-level fields like 'name' are updated correctly
            const dataToSave = {
                ...profile,
                profile: profile, // Legacy support
                name: profile.name || '', // Global name field
                updatedAt: firebase.firestore.FieldValue.serverTimestamp()
            };
            
            await this.db.collection('users').doc(userId).set(dataToSave, { merge: true });

            console.log('User profile saved to Firestore (flat structure)');
        } catch (error) {
            console.error('Error saving user profile to Firestore:', error);
            throw error;
        }
    }

    /**
     * Get user profile from Firestore
     */
    async getUserProfile() {
        try {
            const userId = this.getCurrentUserId();
            const doc = await this.db.collection('users').doc(userId).get();

            if (doc.exists) {
                const data = doc.data();
                // Return root data but prioritize the 'profile' sub-object if it exists for backwards compatibility
                // We merge them to ensure all fields are captured
                return {
                    ...data,
                    ...(data.profile || {})
                };
            }
            return null;
        } catch (error) {
            console.error('Error getting user profile from Firestore:', error);
            return null;
        }
    }

    // ========================================
    // Sync Operations
    // ========================================

    /**
     * Sync local data to cloud
     */
    async syncLocalToCloud(userId) {
        try {
            console.log('🔄 Syncing local data to cloud...');

            // 1. Sync products from IndexedDB (source of truth for products)
            if (window.StorageManager) {
                const localProducts = await window.StorageManager.getProducts();
                if (localProducts && localProducts.length > 0) {
                    for (const product of localProducts) {
                        await this.saveProduct(product);
                    }
                    console.log(`✅ Synced ${localProducts.length} products to cloud`);
                }
            }

            // 2. Sync routines from LocalStorage
            const localRoutines = StorageManager.load('routines', { morning: [], evening: [] });
            const localStats = StorageManager.load('routineStats', { morning: 0, evening: 0 });
            const morningHistory = StorageManager.load('morningHistory', []);
            const eveningHistory = StorageManager.load('eveningHistory', []);

            if (localRoutines.morning.length > 0 || morningHistory.length > 0) {
                await this.saveRoutine('morning', localRoutines.morning, localStats.morning, morningHistory);
            }
            if (localRoutines.evening.length > 0 || eveningHistory.length > 0) {
                await this.saveRoutine('evening', localRoutines.evening, localStats.evening, eveningHistory);
            }

            // 3. Sync reminders from LocalStorage
            const localReminders = StorageManager.load('userReminders', []);
            if (localReminders.length > 0) {
                for (const reminder of localReminders) {
                    await this.saveReminder(reminder);
                }
                console.log(`✅ Synced ${localReminders.length} reminders to cloud`);
            }

            // 4. Sync user profile from LocalStorage
            const localProfile = StorageManager.load('userProfile');
            if (localProfile) {
                await this.saveUserProfile(localProfile);
            }

            console.log('✅ Local data synced to cloud');
            // showToast('Data synced to cloud', 'success');
        } catch (error) {
            console.error('Error syncing local to cloud:', error);
            // showToast('Sync error - data saved locally', 'warning');
            throw error;
        }
    }

    // ========================================
    // Daily Routines / Skin Logs / Stats Sync
    // ========================================

    /**
     * Save daily routines completion status to Firestore
     */
    async saveDailyRoutineStatus(dateStr, status) {
        try {
            if (!this.isUserSignedIn()) return;
            const userId = this.getCurrentUserId();
            await this.db.collection('users')
                .doc(userId)
                .collection('dailyRoutines')
                .doc(dateStr)
                .set(status, { merge: true });
            console.log(`Daily routine status saved to Firestore for ${dateStr}:`, status);
        } catch (error) {
            console.error(`Error saving daily routine status for ${dateStr} to Firestore:`, error);
        }
    }

    /**
     * Get all daily routine statuses from Firestore
     */
    async getDailyRoutineStatuses() {
        try {
            if (!this.isUserSignedIn()) return {};
            const userId = this.getCurrentUserId();
            const snapshot = await this.db.collection('users')
                .doc(userId)
                .collection('dailyRoutines')
                .get();
            const statuses = {};
            snapshot.forEach(doc => {
                statuses[doc.id] = doc.data();
            });
            return statuses;
        } catch (error) {
            console.error('Error getting daily routine statuses from Firestore:', error);
            return {};
        }
    }

    /**
     * Save skin logs array to Firestore
     */
    async saveSkinLogs(logs) {
        try {
            if (!this.isUserSignedIn() || !logs || !Array.isArray(logs)) return;
            const userId = this.getCurrentUserId();
            const ref = this.db.collection('users').doc(userId).collection('skinLogs');
            const batch = this.db.batch();
            logs.forEach(log => {
                if (log.date) {
                    batch.set(ref.doc(log.date), log, { merge: true });
                }
            });
            await batch.commit();
            console.log(`Synced ${logs.length} skin logs to Firestore`);
        } catch (error) {
            console.error('Error saving skin logs to Firestore:', error);
        }
    }

    /**
     * Get all skin logs from Firestore
     */
    async getSkinLogs() {
        try {
            if (!this.isUserSignedIn()) return [];
            const userId = this.getCurrentUserId();
            const snapshot = await this.db.collection('users')
                .doc(userId)
                .collection('skinLogs')
                .get();
            const logs = [];
            snapshot.forEach(doc => {
                logs.push(doc.data());
            });
            return logs;
        } catch (error) {
            console.error('Error getting skin logs from Firestore:', error);
            return [];
        }
    }

    /**
     * Save routine stats (morning/evening count) to Firestore
     */
    async saveRoutineStats(stats) {
        try {
            if (!this.isUserSignedIn()) return;
            const userId = this.getCurrentUserId();
            await this.db.collection('users').doc(userId).set({ routineStats: stats }, { merge: true });
            console.log('Routine stats saved to Firestore:', stats);
        } catch (error) {
            console.error('Error saving routine stats to Firestore:', error);
        }
    }

    /**
     * Get routine stats from Firestore
     */
    async getRoutineStats() {
        try {
            if (!this.isUserSignedIn()) return { morning: 0, evening: 0 };
            const userId = this.getCurrentUserId();
            const doc = await this.db.collection('users').doc(userId).get();
            if (doc.exists) {
                return doc.data().routineStats || { morning: 0, evening: 0 };
            }
            return { morning: 0, evening: 0 };
        } catch (error) {
            console.error('Error getting routine stats from Firestore:', error);
            return { morning: 0, evening: 0 };
        }
    }

    /**
     * Save global routine history to Firestore
     */
    async saveRoutineHistory(history) {
        try {
            if (!this.isUserSignedIn()) return;
            const userId = this.getCurrentUserId();
            await this.db.collection('users').doc(userId).set({ routineHistory: history }, { merge: true });
            console.log('Routine history saved to Firestore:', history);
        } catch (error) {
            console.error('Error saving routine history to Firestore:', error);
        }
    }

    /**
     * Get global routine history from Firestore
     */
    async getRoutineHistory() {
        try {
            if (!this.isUserSignedIn()) return [];
            const userId = this.getCurrentUserId();
            const doc = await this.db.collection('users').doc(userId).get();
            if (doc.exists) {
                return doc.data().routineHistory || [];
            }
            return [];
        } catch (error) {
            console.error('Error getting routine history from Firestore:', error);
            return [];
        }
    }

    /**
     * Sync all cloud routines, skin logs, histories, stats to local
     */
    async syncCloudDataToLocal() {
        try {
            if (!this.isUserSignedIn()) return;
            const userId = this.getCurrentUserId();
            console.log('🔄 Starting full Firestore sync of skin health/routine stats...');

            if (window.StorageManager) {
                window.StorageManager.isSyncing = true;
            }

            // Per-call timeout so one slow read never blocks the others
            const withTimeout = (promise, ms, fallback) =>
                Promise.race([
                    promise,
                    new Promise(resolve => setTimeout(() => resolve(fallback), ms))
                ]);

            // Wrap each Firestore read with retry + per-call timeout
            const retryRead = (fn, fallback) =>
                retryWithBackoff(() => withTimeout(fn(), 6000, fallback), { maxRetries: 2, baseDelay: 1000, fallback });

            const [userDoc, cloudDailyStatuses, cloudSkinLogs, cloudProgress] = await Promise.all([
                retryRead(() => this.db.collection('users').doc(userId).get(), null),
                retryRead(() => this.getDailyRoutineStatuses(), {}),
                retryRead(() => this.getSkinLogs(), []),
                retryRead(() => this.db.collection('users').doc(userId).collection('progress').get().then(snapshot => {
                    const entries = [];
                    snapshot.forEach(doc => entries.push({ id: doc.id, ...doc.data() }));
                    return entries;
                }), [])
            ]);

            const userData = (userDoc && userDoc.exists) ? userDoc.data() : {};
            const cloudStats = userData.routineStats || { morning: 0, evening: 0 };
            const cloudHistory = userData.routineHistory || [];

            // Cache user profile from the same user doc to avoid another read later
            if (userDoc && userDoc.exists) {
                const cloudProfile = {
                    ...userData,
                    ...(userData.profile || {})
                };
                localStorage.setItem('userProfile', JSON.stringify(cloudProfile));
            }

            // 1. Non-destructively merge routineStats (take max counts)
            const localStats = StorageManager.load('routineStats', { morning: 0, evening: 0 });
            const mergedStats = {
                morning: Math.max(localStats.morning, cloudStats.morning || 0),
                evening: Math.max(localStats.evening, cloudStats.evening || 0)
            };
            localStorage.setItem('routineStats', JSON.stringify(mergedStats));

            // 2. Non-destructively merge routineHistory (union of date strings)
            const localHistory = StorageManager.load('routineHistory', []);
            const mergedHistory = [...new Set([...localHistory, ...cloudHistory])];
            localStorage.setItem('routineHistory', JSON.stringify(mergedHistory));

            // 3. Non-destructively merge daily statuses (routines_${dateStr})
            for (const [dateStr, cloudStatus] of Object.entries(cloudDailyStatuses)) {
                const key = `routines_${dateStr}`;
                const localStatus = StorageManager.load(key, { morning: false, evening: false });
                const mergedStatus = {
                    morning: localStatus.morning || cloudStatus.morning || false,
                    evening: localStatus.evening || cloudStatus.evening || false
                };
                localStorage.setItem(key, JSON.stringify(mergedStatus));
            }

            // 4. Non-destructively merge skinLogs (union by date)
            const localSkinLogs = StorageManager.load('skinLogs', []);
            const skinLogMap = new Map();
            localSkinLogs.forEach(log => {
                if (log.date) skinLogMap.set(log.date, log);
            });
            cloudSkinLogs.forEach(log => {
                if (log.date) {
                    const existing = skinLogMap.get(log.date);
                    if (existing) {
                        skinLogMap.set(log.date, { ...existing, ...log });
                    } else {
                        skinLogMap.set(log.date, log);
                    }
                }
            });
            const mergedSkinLogs = Array.from(skinLogMap.values());
            localStorage.setItem('skinLogs', JSON.stringify(mergedSkinLogs));

            // 5. Cache progress entries to IndexedDB
            if (window.StorageManager && typeof window.StorageManager.cacheProgressEntriesLocally === 'function') {
                await window.StorageManager.cacheProgressEntriesLocally(cloudProgress);
            }

            console.log('✅ Full Firestore sync of skin health/routine stats complete.');
        } catch (error) {
            console.error('❌ Error during full cloud-to-local sync:', error);
        } finally {
            if (window.StorageManager) {
                window.StorageManager.isSyncing = false;
            }
        }
    }
}

// Initialize and export
if (typeof window !== 'undefined') {
    window.FirebaseStorage = new FirebaseStorageManager();
}
