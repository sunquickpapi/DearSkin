// ========================================
console.log('🚀 DearSkin App script starting...');

class DearSkinApp {
    constructor() {
        this.currentTab = 'home';
        this.currentTrendType = 'health';
        this.reminders = [];
        this.notifications = [];
        this.userProfile = null;
        this.init();
    }

    /**
     * Initialize the application
     */
    async init() {
        this._syncHasRun = false; // Guard flag to prevent duplicate sync loops on load

        // 1. IMMEDIATE: Set up navigation & sidebar FIRST before any async work
        this.setupNavigation();
        this.setupSidebarToggle();
        this.setupNotificationCenter();
        this.setupInsightsFloatyMode();
        this.setupHeaderControls();
        this.setupQuickActions();
        this.setupSettingsModal();
        this.setupInventoryBreakdownModal();
        this.setupDragAndDrop();
        this.startTimeUpdates();
        this.startClock();

        window.app = this;

        // 2. Check onboarding (fast — checks localStorage first, then Firebase)
        const hasCompletedOnboarding = await this.checkOnboardingStatus();
        if (!hasCompletedOnboarding) {
            window.location.href = 'onboarding.html';
            return;
        }

        // 3. Load user profile from localStorage (instant)
        this.userProfile = StorageManager.load('userProfile');

        // 4. Create managers and assign to window BEFORE init
        this.productManager = new ProductManager();
        this.routineManager = new RoutineManager();
        window.productManager = this.productManager;
        window.routineManager = this.routineManager;

        // 5. Init both managers from LOCAL storage only — instant, no network
        await Promise.all([
            this.productManager.init(),
            this.routineManager.init()
        ]);

        // 6. Load home screen from local data (instant)
        this.switchTab('home');

        // 7. Request notification permission
        this.requestNotificationPermission();

        // 8. Listen for Auth state — THIS is when Firebase is truly ready
        if (window.firebaseAuth) {
            window.firebaseAuth.onAuthStateChanged(async (user) => {
                if (!user || this._syncHasRun) return;
                this._syncHasRun = true;

                console.log('🔐 Auth confirmed for:', user.email);

                // Verification: If the local data belongs to a DIFFERENT user, clear it now
                    const lastUserId = localStorage.getItem('lastUserId');
                    if (lastUserId && lastUserId !== user.uid) {
                        console.warn('⚠️ User mismatch detected! Clearing old local data...');
                        await StorageManager.clearAllData();
                    }
                    localStorage.setItem('lastUserId', user.uid);
                    localStorage.setItem('currentUserId', user.uid); // Sync for other modules

                    // Fire sync in background — never blocks the UI
                    this._runBackgroundSync();
            });
        }
    }

    /**
     * Run background synchronization with generous Firestore timeout
     */
    async _runBackgroundSync() {
        this.showSyncIndicator();
        let syncSuccess = true;

        try {
            const SYNC_TIMEOUT = 8000; // 8s safety net — individual Firestore calls have their own 6s timeouts

            const withTimeout = (promise, ms) =>
                Promise.race([
                    promise,
                    new Promise((_, reject) =>
                        setTimeout(() => reject(new Error('Sync timeout')), ms)
                    )
                ]);

            // Run main downloads concurrently with a hard timeout
            await withTimeout(Promise.all([
                window.FirebaseStorage && typeof window.FirebaseStorage.syncCloudDataToLocal === 'function'
                    ? window.FirebaseStorage.syncCloudDataToLocal()
                    : Promise.resolve(),
                this.refreshUserData()
            ]), SYNC_TIMEOUT);

            console.log('✅ Background sync completed.');
        } catch (error) {
            console.warn('⚠️ Background sync warning:', error.message || error);
            syncSuccess = false;
        } finally {
            this.hideSyncIndicator(syncSuccess);
            
            // Render dashboard home screen once sync is complete/settled
            await this.loadHomeScreen();

            // Re-render product/routine grid after sync to ensure updated views
            if (this.productManager && typeof this.productManager.renderProductGrid === 'function') {
                this.productManager.renderProductGrid();
            }
            if (this.routineManager) {
                this.routineManager.renderRoutine('morning');
                this.routineManager.renderRoutine('evening');
            }
        }
    }

    /**
     * Show premium floating glassmorphic syncing indicator
     */
    showSyncIndicator() {
        let indicator = document.getElementById('bg-sync-indicator');
        if (!indicator) {
            indicator = document.createElement('div');
            indicator.id = 'bg-sync-indicator';
            indicator.style.cssText = `
                position: fixed;
                bottom: 90px;
                right: 20px;
                background: rgba(250, 248, 245, 0.9);
                backdrop-filter: blur(12px);
                -webkit-backdrop-filter: blur(12px);
                border: 1px solid rgba(62, 37, 34, 0.15);
                padding: 10px 18px;
                border-radius: 40px;
                box-shadow: 0 8px 32px rgba(62, 37, 34, 0.08);
                display: flex;
                align-items: center;
                gap: 10px;
                z-index: 9999;
                font-family: 'Outfit', 'Inter', -apple-system, sans-serif;
                font-size: 13px;
                font-weight: 600;
                color: #3E2522;
                transition: opacity 0.4s cubic-bezier(0.4, 0, 0.2, 1), transform 0.4s cubic-bezier(0.4, 0, 0.2, 1);
                opacity: 0;
                transform: translateY(15px);
            `;
            document.body.appendChild(indicator);
        }

        indicator.innerHTML = `
            <svg class="spin" style="animation: sync-spin 1.5s linear infinite;" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#8C6E63" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
                <path d="M21.5 2v6h-6M21.34 15.57a10 10 0 1 1-.57-8.38l5.67-5.67"/>
            </svg>
            <span style="letter-spacing: 0.3px;">Syncing skin health data...</span>
        `;

        if (!document.getElementById('sync-spin-style')) {
            const style = document.createElement('style');
            style.id = 'sync-spin-style';
            style.textContent = `
                @keyframes sync-spin {
                    0% { transform: rotate(0deg); }
                    100% { transform: rotate(360deg); }
                }
            `;
            document.head.appendChild(style);
        }

        // Trigger reflow
        indicator.offsetHeight;
        indicator.style.opacity = '1';
        indicator.style.transform = 'translateY(0)';
    }

    /**
     * Hide premium floating glassmorphic syncing indicator
     */
    hideSyncIndicator(success = true) {
        const indicator = document.getElementById('bg-sync-indicator');
        if (!indicator) return;

        if (success) {
            indicator.innerHTML = `
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#2E7D32" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">
                    <polyline points="20 6 9 17 4 12"></polyline>
                </svg>
                <span style="color: #2E7D32; letter-spacing: 0.3px;">Synced successfully</span>
            `;
        } else {
            indicator.innerHTML = `
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#8C6E63" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">
                    <circle cx="12" cy="12" r="10"></circle>
                    <line x1="12" y1="8" x2="12" y2="12"></line>
                    <line x1="12" y1="16" x2="12.01" y2="16"></line>
                </svg>
                <span style="color: #8C6E63; letter-spacing: 0.3px;">Using cached data</span>
            `;
        }

        setTimeout(() => {
            indicator.style.opacity = '0';
            indicator.style.transform = 'translateY(15px)';
        }, 2000);
    }

    /**
     * Setup notification center
     */
    setupNotificationCenter() {
        const notifToggle = document.getElementById('webNotifToggle');
        const notiPanel = document.getElementById('notiPanel');

        if (!notifToggle || !notiPanel) return;

        const closeIcon = `
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
                <line x1="18" y1="6" x2="6" y2="18"></line>
                <line x1="6" y1="6" x2="18" y2="18"></line>
            </svg>
        `;

        notifToggle.addEventListener('click', (e) => {
            e.stopPropagation();
            const isActive = notiPanel.classList.toggle('active');
            notifToggle.classList.toggle('active', isActive);

            // Toggle Icon with a small fade animation
            notifToggle.style.opacity = '0';
            setTimeout(() => {
                notifToggle.innerHTML = isActive ? closeIcon : this.getBellIcon();
                notifToggle.style.opacity = '1';
            }, 150);
        });

        // Clear All functionality
        const clearBtn = document.querySelector('.btn-clear');
        if (clearBtn) {
            clearBtn.addEventListener('click', () => {
                this.notifications = [];
                this.renderNotifications();
                this.updateNotificationBadge();
                // Optionally close panel if empty
                if (this.notifications.length === 0) {
                    notiPanel.classList.remove('active');
                    notifToggle.classList.remove('active');
                    notifToggle.innerHTML = this.getBellIcon();
                }
            });
        }

        // Mark All as Read functionality
        const markBtn = document.querySelector('.btn-mark');
        if (markBtn) {
            markBtn.addEventListener('click', () => {
                this.notifications.forEach(n => n.isNew = false);
                this.renderNotifications();
                this.updateNotificationBadge();
            });
        }

        // Individual notification actions
        notiList.addEventListener('click', (e) => {
            const readBtn = e.target.closest('.noti-action-btn.read');
            const clearBtn = e.target.closest('.noti-action-btn.clear');
            const notiItem = e.target.closest('.noti-item');

            if (!notiItem) return;
            const id = parseFloat(notiItem.dataset.id);

            if (readBtn) {
                const noti = this.notifications.find(n => n.id === id);
                if (noti) {
                    noti.isNew = false;
                    this.renderNotifications();
                    this.updateNotificationBadge();
                }
            } else if (clearBtn) {
                this.notifications = this.notifications.filter(n => n.id !== id);
                this.renderNotifications();
                this.updateNotificationBadge();

                if (this.notifications.length === 0) {
                    notiPanel.classList.remove('active');
                    notifToggle.classList.remove('active');
                    notifToggle.innerHTML = this.getBellIcon();
                }
            }
        });

        // Initialize badge
        this.updateNotificationBadge();
    }

    /**
     * Get bell icon (with or without badge)
     */
    getBellIcon() {
        const newCount = this.notifications ? this.notifications.filter(n => n.isNew).length : 0;
        const badge = newCount > 0 ? `<span class="badge-dot">${newCount}</span>` : '';

        return `
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"></path>
                <path d="M13.73 21a2 2 0 0 1-3.46 0"></path>
            </svg>
            ${badge}
        `;
    }

    /**
     * Update notification badge count (Support both Web and Mobile)
     */
    updateNotificationBadge() {
        const webNotifToggle = document.getElementById('webNotifToggle');
        const mobileNotifBadge = document.querySelector('#notifToggle .notif-badge');
        const mobileNotifCount = document.getElementById('notifCountBadge');
        
        const newCount = this.notifications ? this.notifications.filter(n => n.isNew).length : 0;

        // Update Web
        if (webNotifToggle && !webNotifToggle.classList.contains('active')) {
            webNotifToggle.innerHTML = this.getBellIcon();
        }

        // Update Mobile
        if (mobileNotifBadge) {
            if (newCount > 0) {
                mobileNotifBadge.style.display = 'flex';
                mobileNotifBadge.textContent = newCount;
            } else {
                mobileNotifBadge.style.display = 'none';
            }
        }

        if (mobileNotifCount) {
            mobileNotifCount.textContent = `${newCount} New`;
        }
    }

    /**
     * Add a dynamic notification
     */
    addNotification(type, title, message) {
        // Prevent duplicates (same title and message)
        const isDuplicate = this.notifications.some(n => n.title === title && n.message === message);
        if (isDuplicate) return;

        const noti = {
            id: Date.now() + Math.random(),
            type, // 'alert', 'info', 'success'
            title,
            message,
            timestamp: Date.now(),
            isNew: true
        };

        // Add to the beginning of the list
        this.notifications.unshift(noti);

        // Keep only last 10
        if (this.notifications.length > 10) {
            this.notifications.pop();
        }

        this.renderNotifications();
        this.updateNotificationBadge();
        this.showMiniNotification(noti);
    }

    /**
     * Show a temporary mini notification
     */
    showMiniNotification(noti, duration = 3000) {
        const container = document.getElementById('miniNotiContainer');
        if (!container) return;

        const mini = document.createElement('div');
        mini.className = 'mini-noti';

        const icons = { alert: '🔔', success: '✅', warning: '⚠️', error: '⛔' };
        const icon = icons[noti.type] || 'ℹ️';

        // Built with textContent so a product name in a message can never inject markup (Part 61)
        const iconEl = document.createElement('div');
        iconEl.className = `mini-noti-icon ${noti.type}`;
        iconEl.textContent = icon;
        const text = document.createElement('p');
        text.textContent = noti.title ? `${noti.title}: ${noti.message}` : noti.message;
        mini.appendChild(iconEl);
        mini.appendChild(text);

        container.appendChild(mini);

        // Slide in
        setTimeout(() => mini.classList.add('active'), 10);

        // Slide out and remove
        setTimeout(() => {
            mini.classList.remove('active');
            setTimeout(() => mini.remove(), 600); // Wait for transition
        }, duration);
    }

    /**
     * Render notifications to the panel (Support both Web and Mobile)
     */
    renderNotifications() {
        const notiList = document.getElementById('notifList') || document.getElementById('notiList');
        const notiCount = document.getElementById('notifCountBadge') || document.querySelector('.noti-count');
 
        if (!notiList) return;
 
        if (this.notifications.length === 0) {
            notiList.innerHTML = `
                <div class="notif-empty" style="padding: 40px 20px; text-align: center; color: rgba(0,0,0,0.4); font-style: italic;">
                    No new notifications
                </div>
            `;
            if (notiCount) notiCount.style.display = 'none';
            return;
        }
        
        if (notiCount) notiCount.style.display = 'flex';
 
        const icons = {
            alert: '🔔',
            info: 'ℹ️',
            success: '✅'
        };
 
        notiList.innerHTML = this.notifications.map(n => `
            <div class="notif-item ${n.isNew ? 'unread' : ''}" data-id="${n.id}">
                <div class="notif-icon-circle ${n.type}">${icons[n.type] || icons.info}</div>
                <div class="notif-content">
                    <p><strong>${n.title}:</strong> ${n.message}</p>
                    <span class="notif-time">${this.timeAgo(n.timestamp)}</span>
                </div>
                <div class="notif-actions">
                    ${n.isNew ? `
                        <button class="notif-action-btn read" title="Mark as Read">
                            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">
                                <polyline points="20 6 9 17 4 12"></polyline>
                            </svg>
                        </button>
                    ` : ''}
                    <button class="notif-action-btn clear" title="Clear Notification">
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
                            <line x1="18" y1="6" x2="6" y2="18"></line>
                            <line x1="6" y1="6" x2="18" y2="18"></line>
                        </svg>
                    </button>
                </div>
            </div>
        `).join('');

        if (notiCount) {
            const count = this.notifications.filter(n => n.isNew).length;
            notiCount.textContent = `${count} New`;
            notiCount.style.display = count > 0 ? 'block' : 'none';
        }
    }

    /**
     * Calculate relative time
     */
    timeAgo(timestamp) {
        const now = Date.now();
        const seconds = Math.floor((now - timestamp) / 1000);

        if (seconds < 60) return 'Just now';

        const minutes = Math.floor(seconds / 60);
        if (minutes < 60) return `${minutes} min${minutes > 1 ? 's' : ''} ago`;

        const hours = Math.floor(minutes / 60);
        if (hours < 24) return `${hours} hour${hours > 1 ? 's' : ''} ago`;

        const days = Math.floor(hours / 24);
        return `${days} day${days > 1 ? 's' : ''} ago`;
    }

    /**
     * Periodically refresh notification times
     */
    startTimeUpdates() {
        setInterval(() => {
            if (this.notifications.length > 0) {
                this.renderNotifications();
            }
        }, 30000); // Update every 30 seconds
    }

    /**
     * Setup tab navigation
     */
    setupNavigation() {
        const tabs = document.querySelectorAll('.tab[data-tab]');

        tabs.forEach(tab => {
            tab.addEventListener('click', () => {
                const tabName = tab.dataset.tab;
                this.switchTab(tabName);
            });
        });
    }

    /**
     * Switch between tabs
     */
    switchTab(tabName) {
        // Close any open modals when switching tabs
        const activeIngredientsModal = document.getElementById('activeIngredientsModal');
        if (activeIngredientsModal) {
            activeIngredientsModal.classList.remove('active');
        }

        // Update active tab button
        document.querySelectorAll('.tab').forEach(tab => {
            tab.classList.remove('active');
            tab.setAttribute('aria-selected', 'false');
        });

        const activeTab = document.querySelector(`[data-tab="${tabName}"]`);
        if (activeTab) {
            activeTab.classList.add('active');
            activeTab.setAttribute('aria-selected', 'true');
        }

        // Update active panel
        document.querySelectorAll('.tab-panel').forEach(panel => {
            panel.classList.remove('active');
        });

        const activePanel = document.getElementById(`${tabName}-panel`);
        if (activePanel) {
            activePanel.classList.add('active');
        }

        // Update active classes on body to allow robust CSS styling
        Array.from(document.body.classList).forEach(className => {
            if (className.startsWith('tab-active-')) {
                document.body.classList.remove(className);
            }
        });
        document.body.classList.add(`tab-active-${tabName}`);

        this.currentTab = tabName;

        // Announce navigation
        AccessibilityManager.announceNavigation(tabName);

        // Load tab content
        this.loadTabContent(tabName);
    }

    /**
     * Show inventory routine breakdown modal
     */
    showInventoryRoutineBreakdown() {
        const modal = document.getElementById('routineBreakdownModal');
        if (modal) {
            // Refresh stats first to ensure latest data is shown
            this.loadInventoryStats();

            modal.classList.add('active');
            AccessibilityManager.announceNavigation('Routine Breakdown');
        }
    }

    /**
     * Setup Dashboard Drag and Drop reordering
     */
    setupDragAndDrop() {
        const grid = document.getElementById('dashboardGrid');
        if (!grid) return;

        // Load saved order first
        this.loadCardOrder(grid);

        const cards = grid.querySelectorAll('.dashboard-card[draggable="true"]');
        let draggedCard = null;

        cards.forEach(card => {
            card.addEventListener('dragstart', (e) => {
                draggedCard = card;
                card.classList.add('dragging');
                e.dataTransfer.effectAllowed = 'move';
                e.dataTransfer.setData('text/plain', card.dataset.cardId);
            });

            card.addEventListener('dragend', () => {
                card.classList.remove('dragging');
                cards.forEach(c => c.classList.remove('drag-over'));
                draggedCard = null;
                this.saveCardOrder(grid);
            });

            card.addEventListener('dragover', (e) => {
                e.preventDefault();
                e.dataTransfer.dropEffect = 'move';

                const targetCard = e.target.closest('.dashboard-card');
                if (targetCard && targetCard !== draggedCard) {
                    targetCard.classList.add('drag-over');
                }
            });

            card.addEventListener('dragleave', (e) => {
                const targetCard = e.target.closest('.dashboard-card');
                if (targetCard) {
                    targetCard.classList.remove('drag-over');
                }
            });

            card.addEventListener('drop', (e) => {
                e.preventDefault();
                const targetCard = e.target.closest('.dashboard-card');

                if (targetCard && draggedCard && targetCard !== draggedCard) {
                    // Determine where to drop (before or after)
                    const rect = targetCard.getBoundingClientRect();
                    const next = (e.clientY - rect.top) / (rect.bottom - rect.top) > 0.5;

                    grid.insertBefore(draggedCard, next ? targetCard.nextSibling : targetCard);
                }
            });
        });
    }

    /**
     * Save the current card order to localStorage
     */
    saveCardOrder(grid) {
        const order = Array.from(grid.querySelectorAll('.dashboard-card'))
            .map(card => card.dataset.cardId)
            .filter(id => id); // Only keep cards with IDs

        StorageManager.save('dashboardOrder', order);
        console.log('💾 Dashboard order saved:', order);
    }

    /**
     * Load and apply card order from localStorage
     */
    loadCardOrder(grid) {
        const savedOrder = StorageManager.load('dashboardOrder');
        if (!savedOrder || !Array.isArray(savedOrder)) return;

        console.log('📂 Loading dashboard order:', savedOrder);

        savedOrder.forEach(cardId => {
            const card = grid.querySelector(`[data-card-id="${cardId}"]`);
            if (card) {
                grid.appendChild(card);
            }
        });
    }

    /**
     * Load content for specific tab
     */
    loadTabContent(tabName) {
        switch (tabName) {
            case 'home':
                this.loadHomeScreen();
                break;
            case 'routine':
                if (window.routineManager) {
                    window.routineManager.updateTabStatus();
                    window.routineManager.updateRoutineAvailability(); // Ensure buttons match completion state
                    window.routineManager.renderRoutine('morning');
                    window.routineManager.renderRoutine('evening');
                }
                break;
            case 'products':
                this.loadDigitalShelf();
                break;
            case 'progress':
                this.loadProgressTracker();
                break;
            case 'profile':
                this.loadProfileSettings();
                break;
        }
    }

    /**
     * Setup header controls
     */
    /**
     * Setup collapsible sidebar
     */
    setupSidebarToggle() {
        const toggleBtn = document.getElementById('sidebarToggle');
        const sidebar = document.getElementById('appNav');
        const mainContent = document.querySelector('.app-main');

        if (!toggleBtn || !sidebar || !mainContent) return;

        // Restore state from localStorage
        const isCollapsed = localStorage.getItem('sidebarCollapsed') === 'true';
        if (isCollapsed) {
            sidebar.classList.add('collapsed');
            mainContent.classList.add('sidebar-collapsed');
        }

        toggleBtn.addEventListener('click', () => {
            const newState = sidebar.classList.toggle('collapsed');
            mainContent.classList.toggle('sidebar-collapsed', newState);

            // Persist state
            localStorage.setItem('sidebarCollapsed', newState);

            // Trigger resize event to fix any layout issues in charts/grids
            window.dispatchEvent(new Event('resize'));
        });
    }

    setupHeaderControls() {
        // Theme toggle
        const themeToggle = document.getElementById('themeToggle');
        if (themeToggle) {
            themeToggle.addEventListener('click', () => {
                this.cycleTheme();
            });
        }

        // Notification Toggle
        const notifToggle = document.getElementById('notifToggle');
        const notifPanel = document.getElementById('notifPanel');

        if (notifToggle && notifPanel) {
            notifToggle.onclick = (e) => {
                e.stopPropagation();
                notifPanel.classList.toggle('active');
                
                // Do NOT hide badge here anymore. 
                // It should only go away when items are marked as read.
            };

            // Close panel when clicking outside
            document.addEventListener('click', (e) => {
                if (notifPanel.classList.contains('active')) {
                    if (!notifPanel.contains(e.target) && !notifToggle.contains(e.target)) {
                        notifPanel.classList.remove('active');
                    }
                }
            });
        }

        // Profile Dropdown Toggle (Universal Support)
        const userProfile = document.getElementById('user-profile');
        const profileDropdown = document.getElementById('profileDropdown');
        const userProfileWeb = document.getElementById('user-profile-web');
        const profileDropdownWeb = document.getElementById('profileDropdownWeb');

        const toggleDropdown = (trigger, menu) => {
            if (!trigger || !menu) return;
            
            trigger.onclick = (e) => {
                e.stopPropagation();
                const isVisible = menu.style.display === 'flex';
                
                // Hide other panels
                if (notifPanel) notifPanel.classList.remove('active');
                if (profileDropdown && profileDropdown !== menu) profileDropdown.style.display = 'none';
                if (profileDropdownWeb && profileDropdownWeb !== menu) profileDropdownWeb.style.display = 'none';
                
                if (isVisible) {
                    menu.style.display = 'none';
                    trigger.classList.remove('active');
                } else {
                    menu.style.display = 'flex';
                    trigger.classList.add('active');
                    this.updateProfileDropdown();
                }
            };

            // Close when clicking outside
            document.addEventListener('click', (e) => {
                if (menu.style.display === 'flex' && !menu.contains(e.target) && !trigger.contains(e.target)) {
                    menu.style.display = 'none';
                    trigger.classList.remove('active');
                }
            });
        };

        toggleDropdown(userProfile, profileDropdown);
        toggleDropdown(userProfileWeb, profileDropdownWeb);

        // Sign out buttons
        const dropdownSignOut = document.getElementById('dropdownSignOut');
        const dropdownSignOutWeb = document.getElementById('dropdownSignOutWeb');

        [dropdownSignOut, dropdownSignOutWeb].forEach(btn => {
            if (btn) {
                btn.onclick = () => {
                    this.handleSignOut();
                };
            }
        });

        // Clear/Mark Notifications (Mobile & Web)
        const clearAllBtn = document.getElementById('clearAllNotifs') || document.getElementById('clearNotifs');
        const markAllReadBtn = document.getElementById('markAllRead');
        const closeNotifsBtn = document.getElementById('closeNotifs');

        if (clearAllBtn) {
            clearAllBtn.onclick = () => {
                this.notifications = [];
                this.renderNotifications();
                this.updateNotificationBadge();
            };
        }

        if (markAllReadBtn) {
            markAllReadBtn.onclick = () => {
                this.notifications.forEach(n => n.isNew = false);
                this.renderNotifications();
                this.updateNotificationBadge();
            };
        }

        if (closeNotifsBtn) {
            closeNotifsBtn.onclick = () => {
                if (notifPanel) notifPanel.classList.remove('active');
            };
        }

        // Individual Notification Actions (Event Delegation)
        const currentNotiList = document.getElementById('notifList') || document.getElementById('notiList');
        if (currentNotiList) {
            currentNotiList.onclick = (e) => {
                const readBtn = e.target.closest('.notif-action-btn.read');
                const clearBtn = e.target.closest('.notif-action-btn.clear');
                const item = e.target.closest('.notif-item');
                
                if (!item) return;
                const id = parseFloat(item.dataset.id);

                if (readBtn) {
                    const n = this.notifications.find(not => not.id === id);
                    if (n) n.isNew = false;
                    this.renderNotifications();
                    this.updateNotificationBadge();
                } else if (clearBtn) {
                    this.notifications = this.notifications.filter(not => not.id !== id);
                    this.renderNotifications();
                    this.updateNotificationBadge();
                }
            };
        }

        // Settings button
        const settingsBtn = document.getElementById('settingsBtn');
        if (settingsBtn) {
            settingsBtn.addEventListener('click', () => {
                this.openSettingsModal();
            });
        }

        // Web Content Header Controls
        const webSearch = document.getElementById('webSearch');
        if (webSearch) {
            webSearch.addEventListener('input', (e) => {
                this.handleGlobalSearch(e.target.value);
            });
        }

        // Mobile Content Header Controls
        const mobileSearchInput = document.getElementById('mobileSearchInput');
        if (mobileSearchInput) {
            mobileSearchInput.addEventListener('input', (e) => {
                this.handleGlobalSearch(e.target.value);
            });
        }

        const mobileSearchBtn = document.getElementById('mobileSearchBtn');
        const mobileSearchContainer = document.getElementById('mobileSearchContainer');
        if (mobileSearchBtn && mobileSearchContainer && mobileSearchInput) {
            mobileSearchBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                const isActive = mobileSearchContainer.classList.contains('active');
                if (isActive) {
                    mobileSearchContainer.classList.remove('active');
                    mobileSearchInput.blur();
                } else {
                    mobileSearchContainer.classList.add('active');
                    mobileSearchInput.focus();
                }
            });

            // Close when clicking outside
            document.addEventListener('click', (e) => {
                if (!mobileSearchContainer.contains(e.target)) {
                    mobileSearchContainer.classList.remove('active');
                    // Optional: could clear search on close, but keeping it is fine too
                }
            });
        }

        const webNotifToggle = document.getElementById('webNotifToggle');
        if (webNotifToggle) {
            webNotifToggle.addEventListener('click', (e) => {
                this.toggleNotifPanel(e);
            });
        }

        // Set Web Date
        const webDate = document.getElementById('webDate');
        if (webDate) {
            const options = { day: 'numeric', month: 'long', year: 'numeric' };
            webDate.textContent = new Date().toLocaleDateString('en-US', options);
        }

        // Sidebar & Web Profile Navigation
        const sidebarUser = document.getElementById('sidebarUser');
        const userPillWeb = document.querySelector('.user-pill-web');
        const profileTab = document.getElementById('profile-tab');

        if (sidebarUser && profileTab) {
            sidebarUser.addEventListener('click', (e) => {
                e.preventDefault();
                console.log('👤 Sidebar profile clicked');
                this.switchTab('profile');
            });
        }
    }

    /**
     * Handle global dashboard search with premium filtering
     * @param {string} query 
     */
    handleGlobalSearch(query) {
        const dashboardGrid = document.getElementById('dashboardGrid');
        if (!dashboardGrid) return;

        const cards = dashboardGrid.querySelectorAll('.dashboard-card');
        const searchTerm = query.toLowerCase().trim();

        cards.forEach((card, index) => {
            // Find the title - look for .card-title or h3 inside card-header
            const titleEl = card.querySelector('.card-title') || card.querySelector('h3');
            const titleText = titleEl ? titleEl.textContent.toLowerCase() : '';

            // Add searching class for optimized transitions
            card.classList.add('card-searching');

            if (searchTerm === '' || titleText.includes(searchTerm)) {
                // Show card with staggered delay for premium feel
                setTimeout(() => {
                    card.classList.remove('card-hidden');
                }, index * 30);
            } else {
                // Hide card
                card.classList.add('card-hidden');
            }
        });

        // Show "No results" if all cards are hidden
        const allHidden = Array.from(cards).every(c => c.classList.contains('card-hidden'));
        const noResults = document.getElementById('searchNoResults');

        if (allHidden && searchTerm !== '') {
            if (!noResults) {
                const msg = document.createElement('div');
                msg.id = 'searchNoResults';
                msg.style.cssText = 'grid-column: 1 / -1; padding: 100px 0; text-align: center; color: var(--color-text-secondary); animation: fadeIn 0.5s ease-out;';
                msg.innerHTML = `
                    <div style="font-size: 40px; margin-bottom: 15px;">🔍</div>
                    <h3 style="font-size: 18px; font-weight: 600; color: var(--color-text);">No cards found for "${query}"</h3>
                    <p style="font-size: 14px;">Try searching for "Health", "Routine", or "Inventory"</p>
                `;
                dashboardGrid.appendChild(msg);
            }
        } else if (noResults) {
            noResults.remove();
        }
    }

    toggleNotifPanel(e) {
        const notifPanel = document.getElementById('notifPanel');
        if (notifPanel) {
            e.stopPropagation();
            notifPanel.classList.toggle('active');
        }
    }

    /**
     * Cycle through themes with persistence and refresh
     */
    cycleTheme() {
        const themes = ['light', 'dark', 'high-contrast'];
        const currentTheme = document.body.getAttribute('data-theme') || 'light';
        const currentIndex = themes.indexOf(currentTheme);
        const nextTheme = themes[(currentIndex + 1) % themes.length];

        // Apply theme immediately for visual feedback
        AccessibilityManager.applyTheme(nextTheme);

        // Save selected theme for persistence
        const settings = AccessibilityManager.loadSettings();
        settings.theme = nextTheme;
        AccessibilityManager.saveSettings(settings);

        // Show feedback and reload to ensure all styles re-apply cleanly
        showToast(`Theme changed to ${nextTheme}. Reloading...`, 'success');

        setTimeout(() => {
            window.location.reload();
        }, 800);
    }

    /**
     * Setup quick action buttons
     */
    setupQuickActions() {
        const actionElements = document.querySelectorAll('[data-action]');

        actionElements.forEach(el => {
            el.addEventListener('click', (e) => {
                e.preventDefault();
                const action = el.dataset.action;
                this.handleQuickAction(action);
            });
        });
    }

    /**
     * Handle quick action clicks
     */
    handleQuickAction(action) {
        switch (action) {
            case 'start-routine':
                this.switchTab('routine');
                // TODO: Start routine flow
                break;
            case 'log-skin':
                this.switchTab('progress');
                // Wait for progressManager and its FAB button to be loaded in the DOM
                let attempts = 0;
                const checkAndTrigger = () => {
                    const logBtn = document.getElementById('btnLogProgress');
                    if (logBtn && window.progressManager) {
                        window.progressManager.openLogProgressFlow();
                    } else if (attempts < 100) {
                        attempts++;
                        requestAnimationFrame(checkAndTrigger);
                    }
                };
                requestAnimationFrame(checkAndTrigger);
                break;
            case 'add-product':
                this.switchTab('products');
                // TODO: Open add product modal
                break;
            case 'view-tips':
                this.showDailyTips();
                break;
        }
    }

    /**
     * Start a minimalist digital LCD clock
     */
    startClock() {
        const hEl = document.getElementById('lcdHours');
        const mEl = document.getElementById('lcdMinutes');
        const sEl = document.getElementById('lcdSeconds');
        const ampmEl = document.getElementById('lcdAMPM');
        
        // Analog clock elements
        const aHourEl = document.getElementById('analogHour');
        const aMinEl = document.getElementById('analogMinute');
        const aSecEl = document.getElementById('analogSecond');

        const updateClock = () => {
            const now = new Date();
            let hours = now.getHours();
            const minutes = now.getMinutes();
            const seconds = now.getSeconds();
            const ampm = hours >= 12 ? 'PM' : 'AM';

            // Analog clock logic
            if (aHourEl && aMinEl && aSecEl) {
                const secondsDegrees = ((seconds / 60) * 360);
                const minutesDegrees = ((minutes / 60) * 360) + ((seconds/60)*6);
                const hoursDegrees = ((hours / 12) * 360) + ((minutes/60)*30);
                
                // Prevent snap-back animation when resetting to 0
                if (seconds === 0) {
                    aSecEl.style.transition = 'none';
                } else {
                    aSecEl.style.transition = 'all 0.05s cubic-bezier(0.1, 2.7, 0.58, 1)';
                }

                aSecEl.style.transform = `rotate(${secondsDegrees}deg)`;
                aMinEl.style.transform = `rotate(${minutesDegrees}deg)`;
                aHourEl.style.transform = `rotate(${hoursDegrees}deg)`;
            }

            hours = hours % 12;
            hours = hours ? hours : 12; // 0 becomes 12

            if (hEl) hEl.textContent = hours.toString().padStart(2, '0');
            if (mEl) mEl.textContent = minutes.toString().padStart(2, '0');
            if (sEl) sEl.textContent = seconds.toString().padStart(2, '0');
            if (ampmEl) ampmEl.textContent = ampm;
        };

        updateClock();
        setInterval(updateClock, 1000);
    }

    /**
     * Refresh user data from storage/cloud
     */
    async refreshUserData() {
        // Load from storage first
        this.userProfile = StorageManager.load('userProfile');

        // Try to load from cloud if available
        if (window.FirebaseStorage && window.FirebaseStorage.isUserSignedIn()) {
            // Update email display in sidebar
            const user = window.firebaseAuth ? window.firebaseAuth.currentUser : null;
            if (user && user.email) {
                const emailEl = document.getElementById('webEmail');
                if (emailEl) emailEl.textContent = user.email;
            }

            // Only fetch if not already populated from sync (cache-first read)
            if (!this.userProfile || !this.userProfile.name) {
                try {
                    const cloudProfile = await window.FirebaseStorage.getUserProfile();
                    if (cloudProfile) {
                        this.userProfile = cloudProfile;
                        StorageManager.save('userProfile', cloudProfile);
                        this.addNotification('success', 'Data Sync', 'Your skin data has been successfully synced to the cloud.');
                    }
                } catch (e) {
                    console.warn('Cloud profile refresh failed:', e);
                }
            }
        }

        // If profile tab is active, refresh it too
        const profilePanel = document.getElementById('profile-panel');
        if (profilePanel && profilePanel.classList.contains('active')) {
            this.loadProfileSettings();
        }
    }

    /**
     * Load home screen
     */
    async loadHomeScreen() {
        // Ensure we have latest data
        if (!this.userProfile) {
            this.userProfile = StorageManager.load('userProfile');
        }

        // Get name with multiple fallbacks: Local Profile -> Firebase Auth -> "Friend"
        let name = 'Friend';
        if (this.userProfile && this.userProfile.name) {
            name = this.userProfile.name;
        } else if (window.firebaseAuth && window.firebaseAuth.currentUser && window.firebaseAuth.currentUser.displayName) {
            name = window.firebaseAuth.currentUser.displayName;
        }

        // Get avatar with multiple fallbacks
        const savedAvatar = StorageManager.load('userAvatar');
        const cloudPhoto = this.userProfile ? (this.userProfile.avatar || this.userProfile.photoURL) : null;
        const defaultAvatar = `https://ui-avatars.com/api/?name=${encodeURIComponent(name)}&background=3E2522&color=fff&size=128`;

        // Only use photo if it's a non-empty string
        let photo = defaultAvatar;
        if (savedAvatar && savedAvatar.trim() !== '') {
            photo = savedAvatar;
        } else if (cloudPhoto && cloudPhoto.trim() !== '') {
            photo = cloudPhoto;
        } else if (window.firebaseAuth && window.firebaseAuth.currentUser && window.firebaseAuth.currentUser.photoURL) {
            photo = window.firebaseAuth.currentUser.photoURL;
        }

        // Mobile/Main display
        const userNameEl = document.getElementById('userName');
        const userAvatarEl = document.getElementById('user-avatar');
        if (userNameEl) userNameEl.textContent = name;
        if (userAvatarEl) {
            userAvatarEl.src = photo;
            userAvatarEl.onerror = () => { userAvatarEl.src = defaultAvatar; };
        }

        // Sidebar (Web)
        const sidebarName = document.getElementById('sidebarName');
        const sidebarAvatar = document.getElementById('sidebarAvatar');
        if (sidebarName) sidebarName.textContent = name;
        if (sidebarAvatar) {
            sidebarAvatar.src = photo;
            sidebarAvatar.onerror = () => { sidebarAvatar.src = defaultAvatar; };
        }

        // Content Header (Web)
        const webName = document.getElementById('webName');
        const webAvatar = document.getElementById('webAvatar');

        if (webName) webName.textContent = name;
        if (webAvatar) webAvatar.src = photo;

        // Update dropdown too
        this.updateProfileDropdown();

        // Update current date
        const currentDateEl = document.getElementById('currentDate');
        if (currentDateEl) {
            currentDateEl.textContent = formatDate(new Date(), 'elegant');
        }

        // Load all dashboard widgets (except environmental data)
        await Promise.all([
            this.loadRoutineStatus(),
            this.loadHealthScore(),
            this.loadStreakData(),
            this.loadInventoryStats(),
            this.loadReminders(),
            this.loadDailyInsights(),
            this.loadProgressStats()
        ]);

        // Load environmental data in the background without blocking dashboard rendering
        this.loadEnvironmentalData().catch(err => {
            console.warn('⚠️ Background environmental data load failed:', err);
        });

        // Setup refresh weather button if not already setup
        const refreshWeatherBtn = document.getElementById('refreshWeatherBtn');
        if (refreshWeatherBtn && !refreshWeatherBtn.dataset.listener) {
            refreshWeatherBtn.addEventListener('click', () => this.loadEnvironmentalData());
            refreshWeatherBtn.dataset.listener = 'true';
        }

        // Setup set location button
        const setLocBtn = document.getElementById('setLocationBtn');
        if (setLocBtn && !setLocBtn.dataset.listener) {
            setLocBtn.addEventListener('click', () => this.toggleLocationSearch());
            setLocBtn.dataset.listener = 'true';
        }

        // Setup location search confirm button
        const confirmLocBtn = document.getElementById('confirmLocationBtn');
        if (confirmLocBtn && !confirmLocBtn.dataset.listener) {
            confirmLocBtn.addEventListener('click', () => this.searchLocation());
            confirmLocBtn.dataset.listener = 'true';
        }

        // Setup Enter key for search input
        const locSearchInput = document.getElementById('locationSearchInput');
        if (locSearchInput && !locSearchInput.dataset.listener) {
            locSearchInput.addEventListener('keypress', (e) => {
                if (e.key === 'Enter') this.searchLocation();
            });
            locSearchInput.dataset.listener = 'true';
        }

        // Setup Manage Reminders button
        const manageRemindersBtn = document.getElementById('manageRemindersBtn');
        if (manageRemindersBtn && !manageRemindersBtn.dataset.listener) {
            manageRemindersBtn.addEventListener('click', () => this.openReminderModal());
            manageRemindersBtn.dataset.listener = 'true';
        }

        // Setup Reminder Form
        const reminderForm = document.getElementById('reminderForm');
        if (reminderForm && !reminderForm.dataset.listener) {
            reminderForm.addEventListener('submit', (e) => this.saveReminder(e));
            reminderForm.dataset.listener = 'true';
        }

        // Setup Modal Close buttons
        const reminderModal = document.getElementById('reminderModal');
        if (reminderModal) {
            const closeBtns = reminderModal.querySelectorAll('.close-modal, #cancelReminder');
            closeBtns.forEach(btn => {
                if (!btn.dataset.listener) {
                    btn.addEventListener('click', () => {
                        document.getElementById('reminderModalOverlay').classList.remove('active');
                    });
                    btn.dataset.listener = 'true';
                }
            });

            // Close on outside click
            window.addEventListener('click', (event) => {
                const overlay = document.getElementById('reminderModalOverlay');
                if (event.target === overlay) {
                    overlay.classList.remove('active');
                }
            });
        }
    }

    /**
     * Load routine status
     */
    loadRoutineStatus() {
        const today = getLocalDateString();
        const todayRoutines = StorageManager.load(`routines_${today}`, { morning: false, evening: false });

        let isMorningAvailable = true;
        let isEveningAvailable = true;
        let morningStartStr = '05:00';
        let morningEndStr = '12:00';
        let eveningStartStr = '17:00';
        let eveningEndStr = '23:59';

        if (window.routineManager) {
            isMorningAvailable = window.routineManager.isRoutineAvailable('morning');
            isEveningAvailable = window.routineManager.isRoutineAvailable('evening');
            if (window.routineManager.routineTimings) {
                morningStartStr = window.routineManager.routineTimings.morning.start;
                morningEndStr = window.routineManager.routineTimings.morning.end;
                eveningStartStr = window.routineManager.routineTimings.evening.start;
                eveningEndStr = window.routineManager.routineTimings.evening.end;
            }
        } else {
            // Fallback if routineManager isn't available
            const now = new Date();
            const currentHour = now.getHours();
            isMorningAvailable = currentHour < 16;
            isEveningAvailable = currentHour >= 16;
        }

        const formatTimeStr = (timeStr) => {
            if (!timeStr) return '';
            const [h, m] = timeStr.split(':');
            let hours = parseInt(h, 10);
            const ampm = hours >= 12 ? 'PM' : 'AM';
            hours = hours % 12;
            hours = hours ? hours : 12;
            return `${hours.toString().padStart(2, '0')}:${m} ${ampm}`;
        };

        // Helper to handle nudge feedback
        const setupNudge = (btn, statusEl) => {
            btn.onclick = () => {
                statusEl.classList.remove('status-highlight');
                void statusEl.offsetWidth; // Trigger reflow
                statusEl.classList.add('status-highlight');
                // Remove class after animation finishes
                setTimeout(() => statusEl.classList.remove('status-highlight'), 800);
            };
        };

        // Update header date
        const headerDayEl = document.getElementById('routineHeaderDay');
        const headerDateEl = document.getElementById('routineHeaderDate');
        if (headerDayEl && headerDateEl) {
            const now = new Date();
            const days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
            const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

            headerDayEl.textContent = days[now.getDay()];
            headerDateEl.textContent = `${now.getDate()} ${months[now.getMonth()]}`;
        }

        // Update Today's Flow Times
        const flowMorningTime = document.getElementById('flowMorningTime');
        const flowEveningTime = document.getElementById('flowEveningTime');
        if (flowMorningTime) {
            flowMorningTime.textContent = `${formatTimeStr(morningStartStr)} - ${formatTimeStr(morningEndStr)}`;
        }
        if (flowEveningTime) {
            flowEveningTime.textContent = `${formatTimeStr(eveningStartStr)} - ${formatTimeStr(eveningEndStr)}`;
        }

        // Calculate time logic
        const now = new Date();
        const currentTime = now.getHours() * 100 + now.getMinutes();
        const [endH, endM] = morningEndStr.split(':').map(Number);
        const morningEndTime = endH * 100 + endM;
        const isPastMorning = currentTime > morningEndTime;
        
        const [evEndH, evEndM] = eveningEndStr.split(':').map(Number);
        const eveningEndTime = evEndH * 100 + evEndM;
        const isPastEvening = currentTime > eveningEndTime;

        // Update morning status
        const morningBtn = document.getElementById('startMorningBtn');
        const morningStatus = document.getElementById('morningStatus');
        if (morningBtn) {
            // Reset classes
            morningBtn.classList.remove('btn-done', 'btn-locked', 'btn-missed');
            morningBtn.disabled = false;

            if (todayRoutines.morning) {
                morningBtn.textContent = 'Done';
                morningBtn.classList.add('btn-done');
                morningBtn.disabled = true;
                if (morningStatus) morningStatus.innerHTML = '<span class="status-web">Completed for today</span><span class="status-mobile">Morning completed</span>';
            } else if (isPastMorning) {
                morningBtn.textContent = 'Missed';
                morningBtn.classList.add('btn-missed');
                morningBtn.disabled = true;
                if (morningStatus) {
                    morningStatus.innerHTML = `
                        <span class="status-web">Missed for today</span>
                        <span class="status-mobile" style="color: var(--color-danger); font-weight: 600;">Morning routine missed</span>
                    `;
                }
            } else if (!isMorningAvailable) {
                morningBtn.textContent = 'Start';
                morningBtn.classList.add('btn-locked');
                if (morningStatus) {
                    morningStatus.innerHTML = `<span class="status-web">Available at ${formatTimeStr(morningStartStr)}</span><span class="status-mobile">Starts at ${formatTimeStr(morningStartStr)}</span>`;
                    setupNudge(morningBtn, morningStatus);
                }
            } else {
                morningBtn.textContent = 'Start';
                morningBtn.onclick = () => this.startRoutine('morning');
                if (morningStatus) morningStatus.innerHTML = '<span class="status-web">Ready to start</span><span class="status-mobile">Ready to start</span>';
            }
        }

        // Update evening status
        const eveningBtn = document.getElementById('startEveningBtn');
        const eveningStatus = document.getElementById('eveningStatus');
        if (eveningBtn) {
            // Reset classes
            eveningBtn.classList.remove('btn-done', 'btn-locked');
            eveningBtn.disabled = false;

            if (todayRoutines.evening) {
                eveningBtn.textContent = 'Done';
                eveningBtn.classList.add('btn-done');
                eveningBtn.disabled = true;
                if (eveningStatus) eveningStatus.innerHTML = '<span class="status-web">Completed for today</span><span class="status-mobile">Evening completed</span>';
            } else if (!isEveningAvailable) {
                eveningBtn.textContent = 'Start';
                eveningBtn.classList.add('btn-locked');
                if (eveningStatus) {
                    eveningStatus.innerHTML = `<span class="status-web">Available at ${formatTimeStr(eveningStartStr)}</span><span class="status-mobile">Evening starts at ${formatTimeStr(eveningStartStr)}</span>`;
                    setupNudge(eveningBtn, eveningStatus);
                }
            } else {
                eveningBtn.textContent = 'Start';
                eveningBtn.onclick = () => this.startRoutine('evening');
                if (eveningStatus) eveningStatus.innerHTML = '<span class="status-web">Ready to start</span><span class="status-mobile">Ready to start</span>';
            }
        }

        // Update Today's Flow Section
        const flowMorningIcon = document.querySelector('#flowMorning .flow-icon');
        const flowEveningIcon = document.querySelector('#flowEvening .flow-icon');
        const flowMessage = document.getElementById('flowMessage');
        const flowConnector = document.querySelector('.connector-line');

        if (flowMorningIcon && flowEveningIcon && flowMessage) {
            const morningDone = todayRoutines.morning;
            const eveningDone = todayRoutines.evening;

            // Apply state classes for mobile CSS dynamic content swapping
            const flowMorningEl = document.getElementById('flowMorning');
            if (flowMorningEl) {
                flowMorningEl.classList.remove('state-done', 'state-missed', 'state-pending');
                if (morningDone) flowMorningEl.classList.add('state-done');
                else if (isPastMorning) flowMorningEl.classList.add('state-missed');
                else flowMorningEl.classList.add('state-pending');
            }

            const flowEveningEl = document.getElementById('flowEvening');
            if (flowEveningEl) {
                flowEveningEl.classList.remove('state-done', 'state-missed', 'state-pending');
                if (eveningDone) flowEveningEl.classList.add('state-done');
                else if (isPastEvening) flowEveningEl.classList.add('state-missed');
                else flowEveningEl.classList.add('state-pending');
            }

            // Update brightness/activity
            if (morningDone) flowMorningIcon.classList.add('active');
            else flowMorningIcon.classList.remove('active');

            if (eveningDone) flowEveningIcon.classList.add('active');
            else flowEveningIcon.classList.remove('active');

            // Update connector
            if (morningDone && eveningDone) flowConnector.classList.add('active');
            else flowConnector.classList.remove('active');

            // Update message based on status

            if (morningDone && eveningDone) {
                flowMessage.textContent = "Full routine completed! Keep it up!";
            } else if (morningDone) {
                flowMessage.textContent = "Morning routine complete! Don't forget your evening routine later.";
            } else if (eveningDone) {
                if (isPastMorning && !morningDone) {
                    flowMessage.textContent = "Evening routine complete! You missed your morning routine today, let's aim for consistency tomorrow.";
                } else {
                    flowMessage.textContent = "Evening routine complete! Make sure to do your morning routine tomorrow.";
                }
            } else if (isPastMorning) {
                flowMessage.textContent = "You missed your morning routine, but you can still stay on track with your evening one!";
            } else {
                flowMessage.textContent = "Start your day with doing your morning routine.";
            }
        }
    }

    /**
     * Start a routine
     */
    startRoutine(type) {
        this.switchTab('routine');
        if (window.routineManager) {
            window.routineManager.switchRoutine(type);
        }
    }

    async loadHealthScore() {
        const scoreNumber = document.getElementById('healthScore');
        const scoreDetails = document.getElementById('scoreDetails');

        if (!scoreNumber || !scoreDetails) return;

        // Get Today's Status
        const today = new Date();
        const dateStr = getLocalDateString(today);

        // 1. Routine Consistency (50 points max)
        const routineStats = StorageManager.load(`routines_${dateStr}`, { morning: false, evening: false });

        // 2. Skin Activity (50 points max)
        const skinLogs = StorageManager.load('skinLogs', []);
        const logForDay = skinLogs.find(l => l.date === dateStr);
        const progressEntries = await StorageManager.getProgressEntries();
        const photoForDay = progressEntries.find(p => p.date === dateStr);

        const morningDone = routineStats.morning;
        const eveningDone = routineStats.evening;
        const activityDone = !!(logForDay || photoForDay);
        const moodDone = activityDone && (
            (logForDay && (logForDay.mood === 'good' || (logForDay.sentiment && logForDay.sentiment.score > 1))) ||
            (photoForDay && (photoForDay.mood === 'good' || (photoForDay.sentiment && photoForDay.sentiment.score > 1)))
        );

        const todayScore = (morningDone ? 25 : 0) + (eveningDone ? 25 : 0) + (activityDone ? 25 : 0) + (moodDone ? 25 : 0);

        // Update Text
        scoreNumber.textContent = todayScore;

        // Update Segments (Circumference 282.7)
        // Offset 212.025 means 25% visible
        // Offset 282.7 means 0% visible
        const updateSegment = (id, active) => {
            const el = document.getElementById(id);
            if (el) el.style.strokeDashoffset = active ? 212.025 : 282.7;
        };

        updateSegment('segmentMorning', morningDone);
        updateSegment('segmentEvening', eveningDone);
        updateSegment('segmentActivity', activityDone);
        updateSegment('segmentMood', moodDone);

        // Update feedback with premium frame
        let feedback = '';
        if (todayScore >= 80) {
            feedback = `
                <div class="score-feedback-frame success">
                    <div class="feedback-icon">✨</div>
                    <p class="feedback-text">Your skin habits are excellent today! Keep it up for a perfect streak.</p>
                </div>`;
        } else if (todayScore >= 50) {
            feedback = `
                <div class="score-feedback-frame warning">
                    <div class="feedback-icon">💧</div>
                    <p class="feedback-text">Good progress today! Complete your remaining routines to boost your score.</p>
                </div>`;
        } else {
            feedback = `
                <div class="score-feedback-frame neutral">
                    <div class="feedback-icon">🌱</div>
                    <p class="feedback-text">Consistency is key. Complete your morning or evening routine to start seeing progress.</p>
                </div>`;
        }
        scoreDetails.innerHTML = feedback;

        // Initialize trend filters
        this.setupTrendFilters();
        this.updateTrendChart(this.currentTrendType);

        // Setup Buttons
        const updateBtn = document.getElementById('updateScoreBtn');
        if (updateBtn) updateBtn.onclick = () => this.switchTab('progress');

        const infoBtn = document.getElementById('scoreInfoBtn');
        const infoModal = document.getElementById('scoreInfoModalOverlay');
        const closeInfo = document.getElementById('closeScoreInfo');

        if (infoBtn && infoModal) {
            infoBtn.onclick = () => infoModal.classList.add('active');
        }
        if (closeInfo && infoModal) {
            closeInfo.onclick = () => infoModal.classList.remove('active');
        }
    }

    /**
     * Setup event listeners for trend chart toggles
     */
    setupTrendFilters() {
        const filters = document.querySelectorAll('.trend-filter-btn');
        filters.forEach(filter => {
            filter.addEventListener('click', () => {
                filters.forEach(f => f.classList.remove('active'));
                filter.classList.add('active');
                this.updateTrendChart(filter.dataset.type);
            });
        });
    }

    /**
     * Update the trend chart based on selected type
     */
    async updateTrendChart(type = 'health') {
        const dailyData = [];
        const history = StorageManager.load('routineHistory', []);

        for (let i = 6; i >= 0; i--) {
            const date = new Date();
            date.setHours(12, 0, 0, 0); // Avoid edge cases around midnight
            date.setDate(date.getDate() - i);
            const dateStr = getLocalDateString(date);

            if (type === 'health') {
                const score = await this.calculateDailyScore(date);
                dailyData.push(score);
            } else if (type === 'both') {
                const routines = StorageManager.load(`routines_${dateStr}`, { morning: false, evening: false });
                dailyData.push({
                    am: routines.morning ? 100 : 0,
                    pm: routines.evening ? 100 : 0
                });
            } else {
                const routines = StorageManager.load(`routines_${dateStr}`, { morning: false, evening: false });
                dailyData.push(routines[type] ? 100 : 0);
            }
        }
        this.renderScoreTrend(dailyData, type);
    }

    /**
     * Calculate a single day's score based on routines and logs
     */
    async calculateDailyScore(date) {
        const dateStr = getLocalDateString(date);

        // 1. Routine Consistency (50 points max)
        const routineStats = StorageManager.load(`routines_${dateStr}`, { morning: false, evening: false });
        let routineScore = 0;
        if (routineStats.morning) routineScore += 25;
        if (routineStats.evening) routineScore += 25;

        // 2. Skin Activity (50 points max)
        // Check for either a Skin Log (diary) OR a Progress Photo check-in
        const skinLogs = StorageManager.load('skinLogs', []);
        const logForDay = skinLogs.find(l => l.date === dateStr);

        const progressEntries = await StorageManager.getProgressEntries();
        const photoForDay = progressEntries.find(p => p.date === dateStr);

        let activityScore = 0;
        if (logForDay || photoForDay) {
            activityScore += 25; // Points for simply making any kind of entry

            // 3. Mood Activity (25 points max)
            // Check for 'Good' mood in either source
            const hasGoodMoodLog = logForDay && (logForDay.mood === 'good' || (logForDay.sentiment && logForDay.sentiment.score > 1));
            const hasGoodMoodPhoto = photoForDay && (photoForDay.mood === 'good' || (photoForDay.sentiment && photoForDay.sentiment.score > 1));

            if (hasGoodMoodLog || hasGoodMoodPhoto) {
                activityScore += 25;
            }
        }

        return Math.min(100, routineScore + activityScore);
    }

    /**
     * Load inventory stats
     */
    async loadInventoryStats() {
        // Ensure routines are migrated with the latest active-based detection logic
        if (this.routineManager) {
            this.routineManager.migrateRoutines();
        }

        const products = await StorageManager.getProducts();

        const totalEl = document.getElementById('totalProducts');
        const expiringEl = document.getElementById('expiringProducts');
        const expiredEl = document.getElementById('expiredProducts');
        const activeEl = document.getElementById('activeProducts');

        if (totalEl) totalEl.textContent = products.length;

        // Count expiring products (within 30 days) and expired products
        const today = new Date();
        today.setHours(0, 0, 0, 0);
        let expiringCount = 0;
        let expiredCount = 0;

        for (const p of products) {
            const hasPao = p.pao_months && p.date_opened;
            if (hasPao) {
                if (p.pao_status === 'expired' || p.days_remaining <= 0) {
                    expiredCount++;
                } else if (p.pao_status === 'expiring_soon' || (p.days_remaining <= 30 && p.days_remaining > 0)) {
                    expiringCount++;
                }
            } else if (p.expiryDate) {
                const expiryDate = new Date(p.expiryDate);
                expiryDate.setHours(0, 0, 0, 0);
                const oneDayMs = 24 * 60 * 60 * 1000;
                const diffMs = expiryDate.getTime() - today.getTime();
                const daysRemaining = Math.round(diffMs / oneDayMs);
                if (daysRemaining <= 0) {
                    expiredCount++;
                } else if (daysRemaining <= 30) {
                    expiringCount++;
                }
            }
        }

        if (expiringEl) expiringEl.textContent = expiringCount;
        if (expiredEl) expiredEl.textContent = expiredCount;

        // Count active products by looking at the actual routines
        const routines = StorageManager.load('routines', { morning: [], evening: [] });
        
        // Filter routines to only include "Active-Based" products (Using robust isActive property)
        const morningActives = (routines.morning || []).filter(s => s.isActive);
        const eveningActives = (routines.evening || []).filter(s => s.isActive);

        // Use Sets with fallback to name for older data that might lack productId
        const morningProdIds = new Set(morningActives.map(s => s.productId || s.name).filter(Boolean));
        const eveningProdIds = new Set(eveningActives.map(s => s.productId || s.name).filter(Boolean));

        const morningCount = morningProdIds.size;
        const eveningCount = eveningProdIds.size;

        // Total unique products across all routines
        const allActiveIds = new Set([...morningProdIds, ...eveningProdIds]);
        const uniqueActive = allActiveIds.size;

        console.log(`📈 Stats calculated: Morning=${morningCount}, Evening=${eveningCount}, Unique Total=${uniqueActive}`);

        if (activeEl) activeEl.textContent = uniqueActive;

        // Update breakdown modal if elements exist
        const bkMorning = document.getElementById('breakdownMorningCount');
        const bkEvening = document.getElementById('breakdownEveningCount');
        const bkTotal = document.getElementById('breakdownTotalCount');

        if (bkMorning) bkMorning.textContent = morningCount;
        if (bkEvening) bkEvening.textContent = eveningCount;
        if (bkTotal) bkTotal.textContent = uniqueActive;
    }

    /**
     * Load environmental data
     */
    /**
     * Load environmental data using Geolocation and real-time APIs
     */
    async loadEnvironmentalData() {
        const uvEl = document.getElementById('uvIndex');
        const humidityEl = document.getElementById('humidity');
        const tempEl = document.getElementById('temperature');
        const aqEl = document.getElementById('airQuality');
        const weatherBadge = document.getElementById('weatherBadge');
        const recommendation = document.getElementById('envRecommendation');
        const locDisplay = document.getElementById('locationDisplay');
        const locName = document.getElementById('locationName');

        if (!uvEl || !humidityEl || !tempEl || !aqEl) return;

        try {
            // Show loading state
            if (weatherBadge) weatherBadge.textContent = 'Updating...';

            let latitude, longitude, name;

            // Check for saved location in user profile (Firestore priority)
            let savedLoc = null;
            if (this.userProfile && this.userProfile.location) {
                savedLoc = this.userProfile.location;
            } else {
                savedLoc = StorageManager.load('manualLocation');
            }

            if (savedLoc) {
                latitude = savedLoc.latitude;
                longitude = savedLoc.longitude;
                name = savedLoc.name;
            } else {
                // Get user's location automatically
                const position = await this.getCurrentLocation();
                latitude = position.coords.latitude;
                longitude = position.coords.longitude;
                name = 'Current Location';
            }

            // Update location display
            if (locDisplay && locName) {
                locDisplay.style.display = 'flex';
                locName.textContent = name;
            }

            // Fetch Weather and Air Quality
            const weatherUrl = `https://api.open-meteo.com/v1/forecast?latitude=${latitude}&longitude=${longitude}&current=temperature_2m,relative_humidity_2m&daily=uv_index_max&timezone=auto&forecast_days=1`;
            const aqUrl = `https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${latitude}&longitude=${longitude}&current=european_aqi`;

            const results = await Promise.allSettled([
                fetch(weatherUrl),
                fetch(aqUrl)
            ]);

            let weatherData = null;
            let aqData = null;

            if (results[0].status === 'fulfilled') {
                try {
                    const weatherRes = results[0].value;
                    if (weatherRes.ok) {
                        weatherData = await weatherRes.json();
                    } else {
                        console.error('Weather API returned non-OK status:', weatherRes.status, await weatherRes.text());
                    }
                } catch (e) {
                    console.error('Error parsing Weather API JSON:', e);
                }
            } else {
                console.error('Weather API fetch failed:', results[0].reason);
            }

            if (results[1].status === 'fulfilled') {
                try {
                    const aqRes = results[1].value;
                    if (aqRes.ok) {
                        aqData = await aqRes.json();
                    } else {
                        console.error('Air Quality API returned non-OK status:', aqRes.status, await aqRes.text());
                    }
                } catch (e) {
                    console.error('Error parsing Air Quality API JSON:', e);
                }
            } else {
                console.error('Air Quality API fetch failed:', results[1].reason);
            }

            // Validate response shapes and extract data
            let uv = null;
            let humidity = null;
            let temp = null;
            let aqi = null;

            if (weatherData) {
                const hasUV = weatherData.daily && Array.isArray(weatherData.daily.uv_index_max) && weatherData.daily.uv_index_max.length > 0;
                const hasCurrent = weatherData.current;
                
                if (hasUV) {
                    uv = weatherData.daily.uv_index_max[0];
                } else {
                    console.error('Weather data is missing uv_index_max:', JSON.stringify(weatherData));
                }

                if (hasCurrent && weatherData.current.relative_humidity_2m !== undefined) {
                    humidity = weatherData.current.relative_humidity_2m;
                } else {
                    console.error('Weather data is missing relative_humidity_2m:', JSON.stringify(weatherData));
                }

                if (hasCurrent && weatherData.current.temperature_2m !== undefined) {
                    temp = Math.round(weatherData.current.temperature_2m);
                } else {
                    console.error('Weather data is missing temperature_2m:', JSON.stringify(weatherData));
                }
            }

            if (aqData) {
                if (aqData.current && aqData.current.european_aqi !== undefined) {
                    aqi = aqData.current.european_aqi;
                } else {
                    console.error('Air Quality data is missing european_aqi:', JSON.stringify(aqData));
                }
            }

            // Check if all fetches failed completely
            if (uv === null && humidity === null && temp === null && aqi === null) {
                throw new Error('All environmental fetches failed completely.');
            }

            const currentData = { uv, humidity, temp, aqi };

            // Update UI
            uvEl.textContent = currentData.uv !== null ? currentData.uv : '--';
            humidityEl.textContent = currentData.humidity !== null ? `${currentData.humidity}%` : '--%';
            tempEl.textContent = currentData.temp !== null ? currentData.temp : '--';
            aqEl.textContent = currentData.aqi !== null ? currentData.aqi : '--';

            // Update weather badge
            if (weatherBadge) {
                if (currentData.uv !== null) {
                    // WHO / ICNIRP UV categories (Part 56): low, moderate, high, very high, extreme.
                    const cat = EnvAdvice.uvCategory(currentData.uv);
                    weatherBadge.textContent = cat.label;
                    weatherBadge.className = 'badge ' + (cat.level === 'low' ? 'badge-success'
                        : cat.level === 'moderate' ? 'badge-warning' : 'badge-danger');
                } else {
                    weatherBadge.textContent = 'Offline/Error';
                    weatherBadge.className = 'badge badge-secondary';
                }
            }

            this.environmentalData = currentData;
            this.syncEnvironmentalDataToRoutines(currentData);
            this.updateEnvRecommendation(recommendation, currentData);

        } catch (error) {
            console.error('Error loading environmental data:', error);
            if (weatherBadge) {
                weatherBadge.textContent = 'Offline/Error';
                weatherBadge.className = 'badge badge-secondary';
            }
            this.setPlaceholderEnvironmentalData();
        }
    }

    /**
     * Show/hide in-app location search box
     */
    toggleLocationSearch() {
        const container = document.getElementById('locationSearchContainer');
        if (!container) return;

        const isHidden = container.style.display === 'none';
        container.style.display = isHidden ? 'flex' : 'none';

        if (isHidden) {
            const input = document.getElementById('locationSearchInput');
            if (input) input.focus();
        }
    }

    /**
     * Search for a location using Open-Meteo Geocoding API
     */
    async searchLocation() {
        const input = document.getElementById('locationSearchInput');
        const query = input ? input.value : '';

        if (!query || query.trim().length < 2) {
            showToast('Please enter a city name', 'warning');
            return;
        }

        try {
            showToast('Searching...', 'info');
            const res = await fetch(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(query)}&count=1&language=en&format=json`);
            const data = await res.json();

            if (data.results && data.results.length > 0) {
                const result = data.results[0];
                const newLoc = {
                    name: `${result.name}, ${result.country}`,
                    latitude: result.latitude,
                    longitude: result.longitude
                };

                // Save locally
                StorageManager.save('manualLocation', newLoc);

                // Save to user profile in Firestore
                if (window.FirebaseStorage && window.FirebaseStorage.isUserSignedIn()) {
                    const profile = StorageManager.load('userProfile') || {};
                    profile.location = newLoc;
                    await window.FirebaseStorage.saveUserProfile(profile);
                    this.userProfile = profile; // Update local state
                }

                showToast(`Location set to ${newLoc.name}`, 'success');

                // Reset UI
                if (input) input.value = '';
                this.toggleLocationSearch();
                this.loadEnvironmentalData();
            } else {
                showToast('Location not found', 'warning');
            }
        } catch (error) {
            console.error('Geocoding error:', error);
            showToast('Failed to search location', 'error');
        }
    }

    /**
     * Helper to get current location using Promise wrapper
     */
    getCurrentLocation() {
        return new Promise((resolve, reject) => {
            if (!navigator.geolocation) {
                reject(new Error('Geolocation not supported'));
                return;
            }
            navigator.geolocation.getCurrentPosition(resolve, reject, {
                timeout: 10000,
                enableHighAccuracy: false
            });
        });
    }

    /**
     * Set placeholder data if API fails or location denied
     */
    setPlaceholderEnvironmentalData() {
        const uvEl = document.getElementById('uvIndex');
        const humidityEl = document.getElementById('humidity');
        const tempEl = document.getElementById('temperature');
        const aqEl = document.getElementById('airQuality');
        const recommendation = document.getElementById('envRecommendation');

        if (uvEl) uvEl.textContent = '--';
        if (humidityEl) humidityEl.textContent = '--%';
        if (tempEl) tempEl.textContent = '--';
        if (aqEl) aqEl.textContent = '--';
        
        if (recommendation) {
            recommendation.innerHTML = `
                <div class="env-retry-banner" style="cursor: pointer; display: flex; align-items: center; gap: var(--space-xs); margin-top: var(--space-xs);" id="envRetryBannerHome">
                    <span style="font-size: 16px;">⚠️</span>
                    <p class="text-secondary text-sm" style="margin: 0; text-decoration: underline; color: var(--color-primary);">Unable to load environmental data — tap to retry</p>
                </div>
            `;
            const banner = document.getElementById('envRetryBannerHome');
            if (banner) {
                banner.onclick = () => {
                    this.loadEnvironmentalData();
                };
            }
        }

        // Set placeholders on Routine page
        const morningIds = {
            uv: 'routineUV',
            humidity: 'routineHumidity',
            temp: 'routineTemp',
            aq: 'routineAQ',
            text: 'routineEnvText'
        };
        const eveningIds = {
            uv: 'routineUV_evening',
            humidity: 'routineHumidity_evening',
            temp: 'routineTemp_evening',
            aq: 'routineAQ_evening',
            text: 'routineEnvText_evening'
        };

        [morningIds, eveningIds].forEach(ids => {
            const uv = document.getElementById(ids.uv);
            const humidity = document.getElementById(ids.humidity);
            const temp = document.getElementById(ids.temp);
            const aq = document.getElementById(ids.aq);
            const text = document.getElementById(ids.text);

            if (uv) uv.textContent = '--';
            if (humidity) humidity.textContent = '--%';
            if (temp) temp.textContent = '--';
            if (aq) aq.textContent = '--';

            if (text) {
                text.textContent = 'Unable to load environmental data — tap to retry';
                text.style.cursor = 'pointer';
                text.style.textDecoration = 'underline';
                text.style.color = 'var(--color-primary)';
                text.onclick = () => {
                    this.loadEnvironmentalData();
                };
            }
        });
    }

    /**
     * Load reminders from Firestore or Storage
     */
    async loadReminders() {
        const reminderList = document.getElementById('reminderList');
        if (!reminderList) return;

        try {
            let reminders = [];

            // Check if Firebase is available and user is signed in
            const isFirebaseAvailable = window.FirebaseStorage &&
                typeof window.FirebaseStorage.isUserSignedIn === 'function';

            if (isFirebaseAvailable && window.FirebaseStorage.isUserSignedIn()) {
                console.log('☁️ Loading reminders from Firestore');
                reminders = await window.FirebaseStorage.getReminders();
            } else {
                console.log('💾 Loading reminders from localStorage');
                reminders = StorageManager.load('userReminders', []);
            }

            if (reminders.length === 0) {
                reminderList.innerHTML = '<div class="reminder-empty" style="padding: var(--space-md); text-align: center; color: var(--color-text-secondary); font-style: italic;">No upcoming reminders</div>';
            } else {
                reminderList.innerHTML = reminders.map(r => `
                    <div class="reminder-item" data-id="${r.id}">
                        <div class="reminder-content">
                            <span class="reminder-time">${this.formatTime(r.time)}</span>
                            <span class="reminder-text">${r.text}</span>
                        </div>
                        <div class="reminder-actions">
                            <button class="reminder-btn edit" onclick="app.openReminderModal(${r.id})" title="Edit">
                                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                                    <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"></path>
                                    <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"></path>
                                </svg>
                            </button>
                            <button class="reminder-btn delete" onclick="app.deleteReminder(${r.id})" title="Delete">
                                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                                    <polyline points="3 6 5 6 21 6"></polyline>
                                    <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path>
                                </svg>
                            </button>
                        </div>
                    </div>
                `).join('');
            }

            this.reminders = reminders;

            // Start reminder check if not already running
            if (!this.reminderCheckInterval) {
                this.startReminderCheck();
            }

        } catch (error) {
            console.error('Error loading reminders:', error);
            reminderList.innerHTML = '<div class="reminder-error">Failed to load reminders</div>';
        }
    }

    /**
     * Start interval to check reminders every minute
     */
    startReminderCheck() {
        this.reminderCheckInterval = setInterval(() => this.checkReminders(), 60000);
        this.checkReminders(); // Initial check
    }

    /**
     * Check if any reminders match the current time
     */
    checkReminders() {
        if (!this.reminders || this.reminders.length === 0) return;

        const now = new Date();
        const currentTime = `${now.getHours().toString().padStart(2, '0')}:${now.getMinutes().toString().padStart(2, '0')}`;

        this.reminders.forEach(reminder => {
            if (reminder.time === currentTime) {
                // Show notification in floaty bar
                this.addNotification('alert', 'Reminder Now', reminder.text);
                console.log(`Reminder triggered: ${reminder.text}`);

                // If frequency is 'once', delete it
                if (reminder.frequency === 'once') {
                    this.deleteReminder(reminder.id, true);
                }
            }
        });
    }

    /**
     * Open reminder modal for add or edit
     */
    async openReminderModal(id = null) {
        const modal = document.getElementById('reminderModal');
        const form = document.getElementById('reminderForm');
        const title = document.getElementById('reminderModalTitle');

        if (!modal || !form) return;

        if (id) {
            const reminder = this.reminders.find(r => r.id === id);
            if (reminder) {
                title.textContent = 'Edit Reminder';
                document.getElementById('reminderId').value = reminder.id;
                document.getElementById('reminderTime').value = reminder.time;
                document.getElementById('reminderText').value = reminder.text;
                document.getElementById('reminderFrequency').value = reminder.frequency || 'daily';
            }
        } else {
            title.textContent = 'Add Reminder';
            form.reset();
            document.getElementById('reminderId').value = '';
        }

        const overlay = document.getElementById('reminderModalOverlay');
        if (overlay) overlay.classList.add('active');
    }

    /**
     * Save reminder from modal form
     */
    async saveReminder(e) {
        if (e) e.preventDefault();

        const id = document.getElementById('reminderId').value;
        const time = document.getElementById('reminderTime').value;
        const text = document.getElementById('reminderText').value;
        const frequency = document.getElementById('reminderFrequency').value;

        const reminderData = {
            id: id ? parseInt(id) : null,
            time,
            text,
            frequency,
            updatedAt: Date.now()
        };

        try {
            // showToast('Saving reminder...', 'info');

            if (window.FirebaseStorage && window.FirebaseStorage.isUserSignedIn()) {
                console.log('🧪 Saving reminder to Firestore...');
                await window.FirebaseStorage.saveReminder(reminderData);
            } else {
                console.log('💾 Saving reminder to LocalStorage (User not signed in)');
                const localReminders = StorageManager.load('userReminders', []);
                if (id) {
                    const idx = localReminders.findIndex(r => r.id === parseInt(id));
                    if (idx !== -1) localReminders[idx] = reminderData;
                } else {
                    reminderData.id = Date.now();
                    localReminders.push(reminderData);
                }
                StorageManager.save('userReminders', localReminders);
            }

            // showToast('Reminder saved successfully', 'success');
            document.getElementById('reminderModalOverlay').classList.remove('active');
            this.loadReminders();
        } catch (error) {
            console.error('Error saving reminder:', error);
            showToast('Failed to save reminder', 'error');
        }
    }

    /**
     * Delete a reminder
     */
    async deleteReminder(id, silent = false) {
        if (!id) return;
        if (!silent && !(await showConfirm('Delete Reminder?', 'Are you sure you want to delete this reminder?'))) return;

        try {
            if (window.FirebaseStorage && window.FirebaseStorage.isUserSignedIn()) {
                await window.FirebaseStorage.deleteReminder(id);
            } else {
                const localReminders = StorageManager.load('userReminders', []);
                const filtered = localReminders.filter(r => r.id !== id);
                StorageManager.save('userReminders', filtered);
            }

            // if (!silent) showToast('Reminder deleted', 'success');
            this.loadReminders();
        } catch (error) {
            console.error('Error deleting reminder:', error);
            showToast('Failed to delete reminder', 'error');
        }
    }

    /**
     * Helper to format time for display (24h to 12h)
     */
    formatTime(timeStr) {
        if (!timeStr || !timeStr.includes(':')) return timeStr;
        const [hours, minutes] = timeStr.split(':');
        const h = parseInt(hours);
        const ampm = h >= 12 ? 'PM' : 'AM';
        const h12 = h % 12 || 12;
        return `${h12}:${minutes} ${ampm}`;
    }

    /**
     * Load progress stats
     */
    async loadProgressStats() {
        // Get progress entries from Firestore (or IndexedDB fallback)
        const photos = await StorageManager.getProgressEntries();
        const skinLogs = StorageManager.load('skinLogs', []);

        const photoCountEl = document.getElementById('photoCount');
        const daysTrackedEl = document.getElementById('daysTracked');
        const improvementEl = document.getElementById('improvement');

        // photoCount is correct from length
        if (photoCountEl) photoCountEl.textContent = photos.length;

        // Calculate unique days tracked from photo dates
        if (daysTrackedEl) {
            const uniqueDays = new Set(photos.map(p => p.date));
            daysTrackedEl.textContent = uniqueDays.size;
        }

        // Calculate improvement comparing two latest photo sessions
        if (improvementEl) {
            if (photos.length >= 2) {
                // Sort by timestamp (newest first)
                const sorted = [...photos].sort((a, b) => b.timestamp - a.timestamp);
                const latest = sorted[0];
                const previous = sorted[1];

                const latestScore = this.calculateSkinScore(latest?.analysis);
                const previousScore = this.calculateSkinScore(previous?.analysis);

                /*
                 * Was: Math.round(((latest - previous) / previous) * 100), printed as a
                 * percentage and coloured green or red with no gate at all. Two faults.
                 *
                 * First, it was ungated: the composite varies by 1.26 points between repeat
                 * photographs of unchanged skin, so a 1-point move -- pure noise -- rendered
                 * as "+2%" in green on a base of 50.
                 *
                 * Second, a percentage CHANGE of the composite compounds arbitrariness. The
                 * index is a hand-weighted blend on an arbitrary 0-100 scale; it is not a
                 * percentage of anything, so a percentage of it is not either, and dividing
                 * by `previous` makes the same absolute move read larger at the bottom of
                 * the range than at the top.
                 *
                 * Now: a point difference, gated. Below the gate the honest statement is
                 * that nothing measurable happened.
                 */
                // A composite made by a different method (texture v2 on 8 Oct, then
                // texture removed the same day) is a different index; differencing across
                // that boundary is refused.
                const sameMethod = (typeof ProgressManager === 'undefined'
                    || !ProgressManager.compositeComparable)
                    || ProgressManager.compositeComparable(latest?.analysis, previous?.analysis);
                const gi = (sameMethod && typeof ProgressManager !== 'undefined'
                            && ProgressManager.gateDelta)
                    ? ProgressManager.gateDelta('composite', previousScore, latestScore)
                    : null;

                if (!gi || !gi.ok) {
                    improvementEl.textContent = '--';
                    improvementEl.title = 'Not comparable';
                    improvementEl.style.color = 'var(--color-text-tertiary)';
                } else if (!gi.significant) {
                    improvementEl.textContent = 'no change';
                    improvementEl.title = gi.text;
                    improvementEl.style.color = 'var(--color-text-secondary)';
                } else {
                    const pts = Math.round(gi.diff);
                    improvementEl.textContent = `${pts > 0 ? '+' : ''}${pts} pts`;
                    improvementEl.title = `Against a repeat variation of \u00B1${gi.gate.toFixed(1)} points`;
                    improvementEl.className = 'progress-stat-value improvement';
                    improvementEl.style.color = gi.direction === 'better'
                        ? 'var(--color-success)' : 'var(--color-danger)';
                }
            } else {
                improvementEl.textContent = '--';
                improvementEl.style.color = 'var(--color-text-tertiary)';
            }
        }
    }

    /**
     * Load daily insights based on weather and user data
     */
    async loadDailyInsights() {
        const insightsContainer = document.getElementById('dailyInsights');
        if (!insightsContainer) return;

        // Simulate loading
        await sleep(500);

        const insights = [];

        // Weather-based insight using live data
        if (this.environmentalData) {
            // Same rules and sources as the dashboard card (Part 56).
            EnvAdvice.evaluate(this.environmentalData).slice(0, 2).forEach(a => {
                insights.push({ icon: a.icon, title: a.title, description: a.text });
            });
        }

        // Routine reminder
        const lastRoutine = StorageManager.load('lastRoutineDate');
        if (!lastRoutine || !isToday(lastRoutine)) {
            insights.push({
                icon: '✨',
                title: 'Morning Routine',
                description: 'Ready to start your skincare routine?'
            });
        }

        // Product expiration check
        const products = await StorageManager.getProducts();
        const expiringProducts = products.filter(p => {
            if (p.expiryDate) {
                const daysUntilExpiry = daysBetween(new Date(), new Date(p.expiryDate));
                return daysUntilExpiry <= 30 && daysUntilExpiry > 0;
            }
            return false;
        });

        if (expiringProducts.length > 0) {
            insights.push({
                icon: '⚠️',
                title: 'Products Expiring Soon',
                description: `${expiringProducts.length} product(s) will expire within 30 days`
            });
        }

        // --- ML PREDICTION INTEGRATION ---
        if (window.predictionEngine) {
            const history = StorageManager.load('routineHistory', []);

            // 1. Flare-up Prediction
            const flareUpPrediction = window.predictionEngine.analyzeFlareUpRisk(this.environmentalData, history);
            if (flareUpPrediction) {
                insights.unshift(flareUpPrediction); // Prioritize risk alerts
            }

            // 2. Efficacy Forecast
            const morningActives = this.routineManager ? this.routineManager.analyzeRoutineIngredients('morning') : [];
            const eveningActives = this.routineManager ? this.routineManager.analyzeRoutineIngredients('evening') : [];
            const allActives = [...morningActives, ...eveningActives];

            // Filter unique ingredients
            const uniqueActives = [];
            const ids = new Set();
            allActives.forEach(a => {
                if (!ids.has(a.id)) {
                    ids.add(a.id);
                    uniqueActives.push(a);
                }
            });

            const efficacyForecasts = window.predictionEngine.forecastEfficacy(uniqueActives, products);
            efficacyForecasts.forEach(forecast => {
                insights.push({
                    icon: forecast.icon,
                    title: forecast.title,
                    description: forecast.description
                });
            });
        }

        // --- SENTIMENT & MOOD INTEGRATION ---
        if (window.sentimentEngine) {
            const progressEntries = await StorageManager.getProgressEntries();
            if (progressEntries && progressEntries.length > 0) {
                const recentEntries = [...progressEntries].sort((a, b) => b.timestamp - a.timestamp).slice(0, 5);
                const totalSentiment = recentEntries.reduce((acc, curr) => acc + (curr.sentiment?.score || 0), 0);
                const avgSentiment = totalSentiment / recentEntries.length;
                const hasNegativeReport = recentEntries.some(e => (e.sentiment?.score || 0) <= -1.5);

                // 1. Mood Trend Insight
                if (avgSentiment > 1.5) {
                    insights.push({
                        icon: '📈',
                        title: 'Confidence Trending Up',
                        description: 'Your recent diary entries show high satisfaction. Keep up the great routine!'
                    });
                } else if (avgSentiment < -1.0 || hasNegativeReport) {
                    insights.push({
                        icon: '🛑',
                        title: 'Skin Sensitivity Alert',
                        description: 'You\'ve reported discomfort recently. Consider simplifying your routine to basic soothing steps and skipping strong actives.'
                    });
                }

                // 2. Product Satisfaction Insight
                const allNotes = recentEntries.map(e => e.notes).filter(Boolean).join(' ');
                let suspicious = window.sentimentEngine.detectProductSentiments(allNotes, products);
                
                if (suspicious.length > 0) {
                    insights.unshift({
                        icon: '⚠️',
                        title: 'Product Satisfaction Warning',
                        description: `Your notes mention discomfort associated with ${suspicious[0].name}. You might want to patch test this product again.`
                    });
                } else if (hasNegativeReport) {
                    // If discomfort reported but no product named, look at active routine for strong ingredients
                    const actives = this.routineManager ? [...this.routineManager.analyzeRoutineIngredients('morning'), ...this.routineManager.analyzeRoutineIngredients('evening')] : [];
                    const strongActives = actives.filter(a => ['retinol', 'aha', 'bha', 'vitamin-c'].includes(a.id));
                    
                    if (strongActives.length > 0) {
                        insights.unshift({
                            icon: '🔬',
                            title: 'Potential Active Sensitivity',
                            description: `You've reported discomfort. Your routine contains ${strongActives[0].name}, which can sometimes cause stinging. Consider pausing it for 2 days.`
                        });
                    }
                }
            }
        }

        // Store globally so AI assistant can reference current insights
        window._currentInsights = insights;

        // Render insights with scroll area but without the View More button
        insightsContainer.innerHTML = `
            <div class="insights-scroll-area" id="insightsScrollArea">
                ${insights.map(insight => `
                    <div class="insight-item">
                        <div class="insight-icon">${insight.icon}</div>
                        <div class="insight-content">
                            <h4>${insight.title}</h4>
                            <p>${insight.description}</p>
                            <button class="ask-ai-btn" onclick="window.AIAssistant && window.AIAssistant.open('chat', '${(insight.title + ': ' + insight.description).replace(/'/g, "\\'")}')">
                                <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M9.5 2A2.5 2.5 0 0 1 12 4.5v15a2.5 2.5 0 0 1-4.96-.46 2.5 2.5 0 0 1-2.96-3.08 3 3 0 0 1-.34-5.58 2.5 2.5 0 0 1 1.32-4.24 2.5 2.5 0 0 1 1.98-3A2.5 2.5 0 0 1 9.5 2Z"/><path d="M14.5 2A2.5 2.5 0 0 0 12 4.5v15a2.5 2.5 0 0 0 4.96-.46 2.5 2.5 0 0 0 2.96-3.08 3 3 0 0 0 .34-5.58 2.5 2.5 0 0 0-1.32-4.24 2.5 2.5 0 0 0-1.98-3A2.5 2.5 0 0 0 14.5 2Z"/></svg>
                                Ask AI
                            </button>
                        </div>
                    </div>
                `).join('')}
            </div>
        `;

        // Sync with floating panel if in floaty mode
        if (localStorage.getItem('dearskin_insights_floaty_mode') === 'true') {
            this.populateInsightsFloatyPanel();
        }
    }

    /**
     * Setup Floaty Mode for Insights card (Mobile-first toggle and panel)
     */
    setupInsightsFloatyMode() {
        const toggleBtn = document.getElementById('insightsFloatyToggle');
        const floatyPanelToggle = document.getElementById('insightsFloatyPanelToggle');
        const floatyBtn = document.getElementById('insightsFloatyBtn');
        const floatyPanel = document.getElementById('insightsFloatyPanel');
        const closePanelBtn = document.getElementById('closeInsightsFloatyPanel');
        const insightsCard = document.querySelector('.insights-card');

        if (!floatyBtn || !floatyPanel || !insightsCard) return;

        // Toggle function
        const setFloatyMode = (enabled) => {
            localStorage.setItem('dearskin_insights_floaty_mode', enabled ? 'true' : 'false');
            
            if (enabled) {
                insightsCard.classList.add('card-floaty-hidden');
                floatyBtn.style.display = 'flex';
                this.populateInsightsFloatyPanel();
            } else {
                insightsCard.classList.remove('card-floaty-hidden');
                floatyBtn.style.display = 'none';
                floatyPanel.classList.remove('active');
            }
        };

        // Initialize state
        const initialFloaty = localStorage.getItem('dearskin_insights_floaty_mode') === 'true';
        setFloatyMode(initialFloaty);

        // Click on the toggle inside the card header
        if (toggleBtn) {
            toggleBtn.onclick = (e) => {
                e.stopPropagation();
                setFloatyMode(true);
            };
        }

        // Click on the toggle inside the floating panel header (to restore)
        if (floatyPanelToggle) {
            floatyPanelToggle.onclick = (e) => {
                e.stopPropagation();
                setFloatyMode(false);
            };
        }

        // Click on the floaty pill button (opens/toggles the panel)
        floatyBtn.onclick = (e) => {
            e.stopPropagation();
            const isActive = floatyPanel.classList.toggle('active');
            if (isActive) {
                this.populateInsightsFloatyPanel();
            }
        };

        // Click on close button in the panel
        if (closePanelBtn) {
            closePanelBtn.onclick = (e) => {
                e.stopPropagation();
                floatyPanel.classList.remove('active');
            };
        }

        // Close panel when clicking outside
        document.addEventListener('click', (e) => {
            if (floatyPanel.classList.contains('active')) {
                if (!floatyPanel.contains(e.target) && !floatyBtn.contains(e.target)) {
                    floatyPanel.classList.remove('active');
                }
            }
        });
    }

    /**
     * Populate Floating Insights Panel by cloning/mapping items from #dailyInsights
     */
    populateInsightsFloatyPanel() {
        const floatyList = document.getElementById('insightsFloatyList');
        const dailyInsights = document.getElementById('dailyInsights');
        if (!floatyList || !dailyInsights) return;

        const insightItems = dailyInsights.querySelectorAll('.insight-item');
        if (insightItems.length === 0) {
            floatyList.innerHTML = `
                <div style="padding: 40px 20px; text-align: center; color: var(--color-text-secondary); font-style: italic;">
                    No insights available for today
                </div>
            `;
            return;
        }

        let html = '';
        insightItems.forEach(item => {
            const iconEl = item.querySelector('.insight-icon');
            const h4El = item.querySelector('.insight-content h4');
            const pEl = item.querySelector('.insight-content p');

            const icon = iconEl ? iconEl.innerHTML : '💡';
            const title = h4El ? h4El.innerHTML : '';
            const desc = pEl ? pEl.innerHTML : '';

            html += `
                <div class="notif-item">
                    <div class="notif-icon-circle">${icon}</div>
                    <div class="notif-content">
                        <p><strong>${title}:</strong> ${desc}</p>
                    </div>
                </div>
            `;
        });
        floatyList.innerHTML = html;
    }

    /**
     * Load streak data
     */
    loadStreakData() {
        const streakCountEl = document.getElementById('streakCount');
        const streakCalendarEl = document.getElementById('streakCalendar');

        if (!streakCountEl || !streakCalendarEl) return;

        const routineHistory = StorageManager.load('routineHistory', []);

        // Calculate current streak
        let streak = 0;
        const today = new Date();

        for (let i = 0; i < 365; i++) {
            const checkDate = new Date(today);
            checkDate.setDate(checkDate.getDate() - i);
            const dateStr = getLocalDateString(checkDate);

            if (routineHistory.includes(dateStr)) {
                streak++;
            } else if (i > 0) {
                break;
            }
        }

        streakCountEl.textContent = streak;

        // Highlight the fire icon if streak is active
        const streakFireBtn = document.getElementById('streakFireBtn');
        if (streakFireBtn) {
            if (streak > 0) {
                streakFireBtn.classList.add('streak-active');
            } else {
                streakFireBtn.classList.remove('streak-active');
            }
        }

        // Render last 7 days
        const last7Days = [];
        for (let i = 6; i >= 0; i--) {
            const date = new Date(today);
            date.setDate(date.getDate() - i);
            const dateStr = getLocalDateString(date);
            const completed = routineHistory.includes(dateStr);
            const isCurrentDay = i === 0;

            last7Days.push({
                day: date.toLocaleDateString('en-US', { weekday: 'short' })[0],
                completed,
                isToday: isCurrentDay
            });
        }

        streakCalendarEl.innerHTML = last7Days.map(day => `
      <div class="streak-day ${day.completed ? 'completed' : ''} ${day.isToday ? 'today' : ''}">
        ${day.day}
      </div>
    `).join('');
    }

    /**
     * Show daily tips
     */
    showDailyTips() {
        const tips = [
            'Hydration is key! Drink at least 8 glasses of water today.',
            'Always apply sunscreen as the last step of your morning routine.',
            'Give new products at least 4-6 weeks to show results.',
            'Less is more - don\'t overload your skin with too many actives.',
            'Clean your pillowcase regularly to prevent breakouts.'
        ];

        const randomTip = tips[Math.floor(Math.random() * tips.length)];
        showToast(randomTip, 'info', 5000);

        if (AccessibilityManager.voiceEnabled) {
        }
    }

    /**
     * Load routine builder
     */
    loadRoutineBuilder() {
        // Routine builder is self-contained in routine-manager.js
        // The manager is initialized on page load via the script's DOMContentLoaded listener

        // Refresh session visuals when entering routine tab
        this.loadRoutineStatus();
    }

    /**
     * Load digital shelf (placeholder)
     */
    async loadDigitalShelf() {
        const container = document.getElementById('productsContent');
        if (!container) return;

        // Product manager is already initialized in init()
        // Just render the grid
        if (this.productManager) {
            await this.productManager.loadProducts();
            this.productManager.renderProductGrid();
        }
    }

    /**
     * Load progress tracker (placeholder)
     */
    loadProgressTracker() {
        const container = document.getElementById('progressContent');
        if (!container) return;

        // Check if progress manager is available
        if (window.progressManager && typeof window.progressManager.renderProgressContent === 'function') {
            // Progress manager will handle rendering
            window.progressManager.renderProgressContent();
        }
    }

    async loadProfileSettings() {
        const container = document.getElementById('profileContent');
        if (!container) return;

        // Get user data
        const userProfile = this.userProfile || StorageManager.load('userProfile');
        const savedAvatar = StorageManager.load('userAvatar') || userProfile?.avatar;
        const user = window.firebaseAuth ? window.firebaseAuth.currentUser : null;

        // Calculate stats
        const products = await StorageManager.getProducts();
        const photos = await StorageManager.getProgressEntries();
        const routineHistory = StorageManager.load('routineHistory', []);

        // Calculate days active with robust parsing
        let createdDate = userProfile?.createdAt || userProfile?.onboardingDate || new Date().toISOString();
        
        // Handle Firestore Timestamps if they exist
        if (createdDate && typeof createdDate === 'object' && createdDate.seconds) {
            createdDate = new Date(createdDate.seconds * 1000);
        }
        
        const createdTimestamp = new Date(createdDate).getTime();
        let daysActive = 1;
        
        if (!isNaN(createdTimestamp)) {
            daysActive = Math.max(1, Math.floor((Date.now() - createdTimestamp) / (1000 * 60 * 60 * 24)));
        }

        // Calculate active products
        const routines = StorageManager.load('routines', { morning: [], evening: [] });
        const morningActives = (routines.morning || []).filter(s => this.routineManager.isProductActive(s, s.category));
        const eveningActives = (routines.evening || []).filter(s => this.routineManager.isProductActive(s, s.category));
        
        const morningProdIds = new Set(morningActives.map(s => s.productId || s.name).filter(Boolean));
        const eveningProdIds = new Set(eveningActives.map(s => s.productId || s.name).filter(Boolean));
        const uniqueActive = new Set([...morningProdIds, ...eveningProdIds]).size;

        // Calculate routine sessions
        const routineStats = StorageManager.load('routineStats', { morning: 0, evening: 0 });
        const totalSessions = (routineStats.morning || 0) + (routineStats.evening || 0);

        // Composite index; weights and caveats live in ProgressManager.COMPOSITE
        const lastPhoto = photos.length > 0 ? photos.sort((a, b) => b.timestamp - a.timestamp)[0] : null;
        let skinScore = this.calculateSkinScore(lastPhoto?.analysis);

        // Match Daily Score dimensions: width 150px, height 150px, r=45, viewBox 0 0 100 100
        const scoreCircumference = 2 * Math.PI * 45;
        const scoreOffset = scoreCircumference - (skinScore / 100) * scoreCircumference;

        container.innerHTML = `
            <!-- Header -->
            <div class="panel-header-with-actions profile-title-bar" style="margin-bottom: var(--space-xs); padding: 0 var(--space-lg);">
                <div class="header-text-group">
                    <h2>Profile & Settings</h2>
                    <p class="text-secondary">Manage your preferences and track your skin journey.</p>
                </div>
            </div>

            <div class="profile-content-container">
                <!-- User Card -->
                <div class="user-card">
                <div class="user-avatar-wrapper">
                    ${savedAvatar
                ? `<img src="${savedAvatar}" alt="Profile" class="user-avatar" id="profileAvatarImg">`
                : `<div class="avatar-placeholder-circle"><span>${(userProfile?.name || 'U').charAt(0).toUpperCase()}</span></div>`
            }
                    <div class="avatar-camera-badge">
                        <label for="avatarUpload" style="cursor: pointer;">
                            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                                <path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"></path>
                                <circle cx="12" cy="13" r="4"></circle>
                            </svg>
                        </label>
                        <input type="file" id="avatarUpload" accept="image/*" style="display: none;">
                    </div>
                </div>
                <div class="user-details">
                    <h3>${sanitizeHTML(userProfile?.name || 'User')}</h3>
                    <p class="user-email">${user ? user.email : 'Not signed in'}</p>
                    <div class="user-member-since">Member since ${formatDate(createdDate, 'long')}</div>
                </div>
                <!-- Edit Button -->
                <button class="btn-edit-profile-pill" id="btnOpenEditProfile" onclick="app.showSkinProfileEditModal()" style="margin-left: auto; flex-shrink: 0;">
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5">
                        <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"></path>
                        <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"></path>
                    </svg>
                    Edit Profile
                </button>
            </div>

            <!-- Activity Summary -->
            <div class="section-label-bar">
                <h4>Activity Summary</h4>
            </div>
            <div class="activity-grid">
                <div class="activity-item" id="daysActiveCard">
                    <div class="activity-icon-box bg-purple">
                        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="4" width="18" height="18" rx="2" ry="2"></rect><line x1="16" y1="2" x2="16" y2="6"></line><line x1="8" y1="2" x2="8" y2="6"></line><line x1="3" y1="10" x2="21" y2="10"></line></svg>
                    </div>
                    <span class="activity-val">${daysActive}</span>
                    <span class="activity-lab">Days Active</span>
                </div>
                <div class="activity-item" id="sessionsCard" role="button" tabindex="0">
                    <div class="activity-icon-box bg-orange">
                        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M12 2l3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01L12 2z"></path></svg>
                    </div>
                    <span class="activity-val">${totalSessions}</span>
                    <span class="activity-lab">Routines Done</span>
                </div>
                <div class="activity-item" id="activeProductsCard" role="button" tabindex="0">
                    <div class="activity-icon-box bg-green">
                        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="20 6 9 17 4 12"></polyline></svg>
                    </div>
                    <span class="activity-val">${uniqueActive}</span>
                    <span class="activity-lab">Active Products</span>
                </div>
                <div class="activity-item" id="totalProductsCard" role="button" tabindex="0">
                    <div class="activity-icon-box bg-brown">
                        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"></path><polyline points="3.27 6.96 12 12.01 20.73 6.96"></polyline><line x1="12" y1="22.08" x2="12" y2="12"></line></svg>
                    </div>
                    <span class="activity-val">${products.length}</span>
                    <span class="activity-lab">Total Tracker</span>
                </div>
                <div class="activity-item" id="photosCard">
                    <div class="activity-icon-box bg-blue">
                        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"></path><circle cx="12" cy="13" r="4"></circle></svg>
                    </div>
                    <span class="activity-lab">Photos Logged</span>
                    <span class="activity-val">${photos.length}</span>
                </div>

            </div>

            <!-- Skin Snapshot -->
            <div class="snapshot-card">
                <div class="snapshot-header">
                    <div class="snapshot-title">
                        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                            <path d="M12 2l3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01L12 2z"></path>
                        </svg>
                        Skin Snapshot
                    </div>
                    <a href="#" class="view-all-link" onclick="app.switchTab('progress')">View All 
                        <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3"><polyline points="9 18 15 12 9 6"></polyline></svg>
                    </a>
                </div>
                <div class="snapshot-content">
                    <div class="score-overview-side">
                        <div class="score-circle">
                            <svg class="score-svg" viewBox="0 0 100 100" style="overflow: visible !important;">
                                <circle class="snapshot-bg" cx="50" cy="50" r="45" style="fill: none !important; stroke: rgba(0,0,0,0.05) !important; stroke-width: 8 !important;"></circle>
                                <circle class="snapshot-fill" cx="50" cy="50" r="45" 
                                        style="fill: none !important; stroke: var(--color-primary) !important; stroke-width: 8 !important; stroke-linecap: round !important; stroke-dasharray: ${scoreCircumference} !important; stroke-dashoffset: ${scoreOffset} !important; transition: stroke-dashoffset 1s ease-out !important;"></circle>
                            </svg>
                            <div class="score-text-center">
                                <span class="score-number">${skinScore}</span>
                                <span class="score-label">${(typeof ProgressManager !== 'undefined'
                                    && ProgressManager.COMPOSITE) ? ProgressManager.COMPOSITE.label
                                    : 'Composite Index'}</span>
                            </div>
                        </div>
                        ${(() => {
                            /*
                             * Was: a hardcoded <div class="score-status-pill success">Stable
                             * overview</div>, printed for every user on every render with no
                             * computation behind it. It asserted a positive status about
                             * someone's skin from nothing at all.
                             *
                             * Now it compares the two most recent readings and applies the
                             * composite's own 2xSD gate. Below the gate the honest statement
                             * is that no change was measured, not that things are "stable" --
                             * stability is a claim about the skin, and what we actually know
                             * is a fact about the instrument's resolution.
                             */
                            const sorted = photos.slice().sort((a, b) => b.timestamp - a.timestamp);
                            if (sorted.length < 2) {
                                return `<div class="score-status-pill neutral">
                                    <span class="status-dot"></span>First measurement</div>`;
                            }
                            const now = this.calculateSkinScore(sorted[0]?.analysis);
                            const prev = this.calculateSkinScore(sorted[1]?.analysis);
                            if (typeof ProgressManager !== 'undefined'
                                && ProgressManager.compositeComparable
                                && !ProgressManager.compositeComparable(sorted[0]?.analysis,
                                                                        sorted[1]?.analysis)) {
                                return `<div class="score-status-pill neutral"
                                    title="The overall score changed method on 8 Oct 2026, so scores from before and after are not compared.">
                                    <span class="status-dot"></span>Method updated</div>`;
                            }
                            const gate = (typeof ProgressManager !== 'undefined'
                                && ProgressManager.COMPOSITE) ? ProgressManager.COMPOSITE.gate : 2.52;
                            if (!now || !prev) {
                                return `<div class="score-status-pill neutral">
                                    <span class="status-dot"></span>Not enough data</div>`;
                            }
                            const d = now - prev;
                            if (Math.abs(d) < gate) {
                                return `<div class="score-status-pill neutral"
                                    title="Repeat photographs of unchanged skin vary by about ${gate} points.">
                                    <span class="status-dot"></span>No measurable change</div>`;
                            }
                            return `<div class="score-status-pill ${d > 0 ? 'success' : 'warn'}">
                                <span class="status-dot"></span>${d > 0 ? '+' : ''}${Math.round(d)} since last</div>`;
                        })()}
                        ${(typeof ProgressManager !== 'undefined' && ProgressManager.COMPOSITE
                            && ProgressManager.COMPOSITE.experimental) ? `
                        <div class="composite-note">${ProgressManager.COMPOSITE.note}</div>` : ''}
                    </div>
                    <div class="snapshot-details">
                        <div class="snapshot-list">
                            ${(() => {
                                const analysis = lastPhoto?.analysis || {
                                    acne: { score: 0, count: 0, severity: 'Pending', label: 'Acne' },
                                    pores: { score: 0, severity: 'Pending', label: 'Pores' },
                                    redness: { score: 0, severity: 'Pending', label: 'Redness' },
                                    skinType: { score: 0, fst: '-', value: 'Pending', label: 'Skin Type' }
                                };

                                const icons = {
                                    skinType: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M12 21c-4.418 0-8-3.582-8-8 0-4.418 3.582-8 8-8s8 3.582 8 8c0 4.418-3.582 8-8 8z"/><path d="M12 6v6l4 2"/></svg>`,
                                    acne: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="2"/></svg>`,
                                    pores: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M12 4v16m-4-4h8m-8-8h8"/></svg>`,
                                    redness: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M12 2v2m0 16v2M4.93 4.93l1.41 1.41m11.32 11.32l1.41 1.41M2 12h2m16 0h2M4.93 19.07l1.41-1.41m11.32-11.32l1.41-1.41"/></svg>`
                                };

                                const labels = {
                                    skinType: 'Skin Type',
                                    acne: 'Acne',
                                    pores: 'Pores',
                                    redness: 'Redness'
                                };

                                // darkSpots removed 3 Oct 2026 (RUNBOOK Part 34), texture 8 Oct
                                // (Part 49). Existing entries may still carry those fields;
                                // `order` not listing them is what keeps them off the screen.
                                const order = ['skinType', 'acne', 'pores', 'redness'];
                                return order.map(key => {
                                    const data = analysis[key];
                                    if (!data) return '';

                                    let valColor = 'var(--color-primary)';
                                    let valHsl = 'var(--h-primary), var(--s-primary), var(--l-primary)';
                                    const sev = (data.severity || data.value || '').toLowerCase();
                                    
                                    if (key === 'skinType') {
                                        valColor = 'var(--color-primary)';
                                        valHsl = 'var(--h-primary), var(--s-primary), var(--l-primary)';
                                    } else if (sev === 'significant' || sev === 'high' || sev === 'poor' || key === 'acne' || key === 'pores') {
                                        valColor = 'var(--color-warning)';
                                        valHsl = '35, 90%, 55%';
                                    } else if (sev === 'minimal' || sev === 'good' || key === 'redness') {
                                        valColor = 'var(--color-success)';
                                        valHsl = '140, 40%, 45%';
                                    }
                                    
                                    let displayValue = key === 'skinType' ? `Type ${data.fst || 'VI'}` : 
                                                     (key === 'acne' && data.count !== undefined ? `${data.count} Spots` : `${Math.round(data.score || 0)}%`);
                                    
                                    return `
                                        <div class="snap-row">
                                            <div class="snap-row-left">
                                                <div class="snap-icon-box">${icons[key] || '•'}</div>
                                                <span class="snap-label">${labels[key] || data.label || key}</span>
                                            </div>
                                            <div class="snap-row-right">
                                                <span class="snap-pill" style="color: ${valColor}; background: hsla(${valHsl}, 0.08)">${displayValue}</span>
                                            </div>
                                        </div>
                                    `;
                                }).join('');
                            })()}
                        </div>
                    </div>
                </div>
            </div>

            <!-- Skin & Routine -->
            <div class="section-label-bar">
                <h4>Skin & Routine</h4>
            </div>
            <div class="menu-group">
                <div class="menu-item" onclick="app.showSkinProfileEditModal()">
                    <div class="menu-icon-box">
                         <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"></path></svg>
                    </div>
                    <div class="menu-info">
                        <h5>Skin Profile</h5>
                        <p>View and update your skin information</p>
                    </div>
                    <svg class="menu-chevron" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="9 18 15 12 9 6"></polyline></svg>
                </div>
                <div class="menu-item" onclick="app.switchTab('routine')">
                    <div class="menu-icon-box">
                        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"></circle><polyline points="12 6 12 12 16 14"></polyline></svg>
                    </div>
                    <div class="menu-info">
                        <h5>Routine Preferences</h5>
                        <p>Manage your morning and evening routines</p>
                    </div>
                    <svg class="menu-chevron" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="9 18 15 12 9 6"></polyline></svg>
                </div>
                <div class="menu-item" onclick="app.switchTab('products')">
                    <div class="menu-icon-box">
                        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"></path><polyline points="3.27 6.96 12 12.01 20.73 6.96"></polyline><line x1="12" y1="22.08" x2="12" y2="12"></line></svg>
                    </div>
                    <div class="menu-info">
                        <h5>Product Shelf</h5>
                        <p>Track your products and expiry dates</p>
                    </div>
                    <svg class="menu-chevron" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="9 18 15 12 9 6"></polyline></svg>
                </div>
                <div class="menu-item" onclick="app.switchTab('progress')">
                    <div class="menu-icon-box">
                        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"></path><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"></path></svg>
                    </div>
                    <div class="menu-info">
                        <h5>Progress Diary</h5>
                        <p>View your skin progress over time</p>
                    </div>
                    <svg class="menu-chevron" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="9 18 15 12 9 6"></polyline></svg>
                </div>

            </div>

            <!-- App Settings -->
            <div class="section-label-bar">
                <h4>App Settings</h4>
            </div>
            <div class="menu-group">
                <div class="menu-item" onclick="app.openSettingsModal()">
                    <div class="menu-icon-box">
                        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="3"></circle><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z"></path></svg>
                    </div>
                    <div class="menu-info">
                        <h5>Appearance Settings</h5>
                        <p>Customize theme and color palette</p>
                    </div>
                    <svg class="menu-chevron" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="9 18 15 12 9 6"></polyline></svg>
                </div>
                <div class="menu-item" onclick="app.openReminderModal()">
                    <div class="menu-icon-box">
                        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"></circle><polyline points="12 6 12 12 16 14"></polyline></svg>
                    </div>
                    <div class="menu-info">
                        <h5>Reminders</h5>
                        <p>Set and manage skincare reminders</p>
                    </div>
                    <svg class="menu-chevron" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="9 18 15 12 9 6"></polyline></svg>
                </div>
                <!-- Biometric Toggle Setting Item -->
                <div class="menu-item" id="biometricToggleContainer" style="display: none; cursor: default;">
                    <div class="menu-icon-box">
                        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                            <rect x="3" y="3" width="18" height="18" rx="2" ry="2"></rect>
                            <path d="M9 10V9"></path>
                            <path d="M15 10V9"></path>
                            <path d="M8 14s1.5 2 4 2 4-2 4-2"></path>
                            <path d="M12 9v4"></path>
                        </svg>
                    </div>
                    <div class="menu-info">
                        <h5>Face ID Sign-in</h5>
                        <p>Sign in instantly with Face ID</p>
                    </div>
                    <label class="toggle-switch">
                        <input type="checkbox" id="biometricToggle" />
                        <span class="toggle-slider"></span>
                    </label>
                </div>
                <!-- 2FA Toggle Setting Item -->
                <div class="menu-item" id="totpToggleContainer" style="cursor: default;">
                    <div class="menu-icon-box">
                        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>
                    </div>
                    <div class="menu-info">
                        <h5>Two-Factor Authentication</h5>
                        <p>Require an authenticator code at sign-in</p>
                    </div>
                    <label class="toggle-switch">
                        <input type="checkbox" id="totpToggle" />
                        <span class="toggle-slider"></span>
                    </label>
                </div>
                <div class="menu-item" id="signOutBtnMenu">
                    <div class="menu-icon-box">
                        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"></path><polyline points="16 17 21 12 16 7"></polyline><line x1="21" y1="12" x2="9" y2="12"></line></svg>
                    </div>
                    <div class="menu-info">
                        <h5>Account</h5>
                        <p>Manage your account and security</p>
                    </div>
                    <svg class="menu-chevron" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="9 18 15 12 9 6"></polyline></svg>
                </div>
            </div>
            </div>
        `;

        // Setup event listeners
        this.setupProfileEventListeners();

        // Fix sign out listener for new menu item
        const signOutMenu = document.getElementById('signOutBtnMenu');
        if (signOutMenu) {
            signOutMenu.addEventListener('click', () => this.handleSignOut());
        }
    }

    /**
     * Setup profile page event listeners
     */
    setupProfileEventListeners() {
        // Avatar upload
        const avatarUpload = document.getElementById('avatarUpload');
        if (avatarUpload) {
            avatarUpload.addEventListener('change', (e) => this.handleAvatarUpload(e));
        }

        // Edit Skin Profile
        const editSkinProfileBtn = document.getElementById('editSkinProfileBtn');
        if (editSkinProfileBtn) {
            editSkinProfileBtn.addEventListener('click', (e) => {
                e.preventDefault();
                e.stopPropagation(); // Prevent accordion from toggling when clicking edit
                this.showSkinProfileEditModal();
            });
        }

        // Avatar remove
        const removeAvatarBtn = document.getElementById('removeAvatarBtn');
        if (removeAvatarBtn) {
            console.log('✅ Avatar remove button found, attaching listener');
            removeAvatarBtn.addEventListener('click', (e) => {
                e.preventDefault();
                e.stopPropagation();
                console.log('🗑️ Remove button clicked');
                this.handleAvatarRemove();
            });
        } else {
            console.log('ℹ️ No avatar to remove (button not found)');
        }

        // Theme change with page reload
        const themeSelect = document.getElementById('profileThemeSelect');
        if (themeSelect) {
            themeSelect.addEventListener('change', (e) => {
                AccessibilityManager.applyTheme(e.target.value);
                const settings = AccessibilityManager.loadSettings();
                settings.theme = e.target.value;
                AccessibilityManager.saveSettings(settings);
                showToast(`Theme changed to ${e.target.value}. Reloading...`, 'success');

                // Reload page after short delay to apply theme
                setTimeout(() => {
                    window.location.reload();
                }, 800);
            });
        }

        // Reduced Motion
        const reducedMotion = document.getElementById('profileReducedMotion');
        if (reducedMotion) {
            reducedMotion.addEventListener('change', (e) => {
                const settings = AccessibilityManager.loadSettings();
                settings.reducedMotion = e.target.checked;
                AccessibilityManager.saveSettings(settings);
                AccessibilityManager.applyReducedMotion(settings.reducedMotion);
                showToast('Reduced motion preference saved', 'success');
            });
        }

        // Color Palette Selection
        const paletteButtons = document.querySelectorAll('.palette-btn');
        paletteButtons.forEach(btn => {
            btn.addEventListener('click', () => {
                const palette = btn.dataset.palette;
                const settings = AccessibilityManager.loadSettings();
                settings.colorPalette = palette;
                AccessibilityManager.saveSettings(settings);
                AccessibilityManager.applyColorPalette(palette);

                // Update UI active state
                paletteButtons.forEach(b => b.classList.remove('active'));
                btn.classList.add('active');

                // Update header avatar color in real-time
                const user = window.firebaseAuth ? window.firebaseAuth.currentUser : null;
                if (window.AppAuthManager && user) {
                    window.AppAuthManager.updateAuthUI(user);
                }

                showToast(`Switched to ${palette === 'clinical' ? 'Clean Clinical' : 'Earthy Luxury'} palette`, 'success');
            });
        });

        // Voice guide toggle
        const voiceGuide = document.getElementById('profileVoiceGuide');
        const voiceRate = document.getElementById('profileVoiceRate');
        if (voiceGuide) {
            voiceGuide.addEventListener('change', (e) => {
                AccessibilityManager.voiceEnabled = e.target.checked;
                const settings = AccessibilityManager.loadSettings();
                settings.voiceEnabled = e.target.checked;
                AccessibilityManager.saveSettings(settings);
                showToast(`Voice guide ${e.target.checked ? 'enabled' : 'disabled'}`, 'success');

                // Enable/disable voice rate
                if (voiceRate) {
                    voiceRate.disabled = !e.target.checked;
                }
            });
        }

        // Voice rate change
        if (voiceRate) {
            voiceRate.addEventListener('change', (e) => {
                AccessibilityManager.voiceRate = parseFloat(e.target.value);
                const settings = AccessibilityManager.loadSettings();
                settings.voiceRate = parseFloat(e.target.value);
                AccessibilityManager.saveSettings(settings);
                showToast(`Voice speed updated`, 'success');
            });
        }

        // Routines Done Breakdown (Sessions)
        const sessionsStatCard = document.getElementById('sessionsStatCard');
        if (sessionsStatCard) {
            sessionsStatCard.addEventListener('click', () => {
                this.showRoutineSessionBreakdown();
            });
        }

        // In Routine Breakdown (Products)
        const routinesStatCard = document.getElementById('routinesStatCard');
        if (routinesStatCard) {
            routinesStatCard.addEventListener('click', () => {
                this.showInventoryRoutineBreakdown();
            });
        }

        // Products Tracked Breakdown
        const productsStatCard = document.getElementById('productsStatCard');
        if (productsStatCard) {
            productsStatCard.addEventListener('click', () => {
                this.showProductBreakdown();
            });
        }

        // Sign out
        const signOutBtn = document.getElementById('signOutBtn');
        if (signOutBtn) {
            signOutBtn.addEventListener('click', () => this.handleSignOut());
        }

        // Collapsible settings sections
        const sectionHeaders = document.querySelectorAll('.settings-section-header');
        sectionHeaders.forEach(header => {
            header.addEventListener('click', () => {
                const section = header.parentElement;
                const wasActive = section.classList.contains('active');

                // Optional: Collapse other sections (comment out if multiple can be open)
                // document.querySelectorAll('.settings-section').forEach(s => s.classList.remove('active'));

                if (!wasActive) {
                    section.classList.add('active');
                } else {
                    section.classList.remove('active');
                }
            });
        });

        // Biometric Toggle initialization and wiring
        if (window.BiometricAuth) {
            const container = document.getElementById('biometricToggleContainer');
            const toggle = document.getElementById('biometricToggle');
            if (container && toggle) {
                window.BiometricAuth.isAvailable().then(available => {
                    if (available) {
                        container.style.display = 'flex';
                        toggle.checked = window.BiometricAuth.isEnabled();

                        toggle.onchange = async () => {
                            if (toggle.checked) {
                                // Verify identity once before turning the lock on
                                const passed = await window.BiometricAuth.authenticate();
                                if (passed) {
                                    window.BiometricAuth.enable();
                                    showToast('Face ID enabled!', 'success');
                                } else {
                                    toggle.checked = false;
                                }
                            } else {
                                window.BiometricAuth.disable();
                                showToast('Face ID disabled', 'info');
                            }
                        };
                    } else {
                        container.style.display = 'none';
                    }
                }).catch(err => {
                    console.error('Error checking biometric availability in settings:', err);
                    container.style.display = 'none';
                });
            }
        }

        // 2FA Toggle initialization and wiring
        if (window.TOTPAuth) {
            const totpToggle = document.getElementById('totpToggle');
            const user = window.firebaseAuth ? window.firebaseAuth.currentUser : null;
            if (totpToggle && user) {
                window.TOTPAuth.isEnabledForUser(user.uid).then(enabled => {
                    totpToggle.checked = enabled;
                }).catch(err => console.error('Error checking 2FA status:', err));

                totpToggle.onchange = async () => {
                    if (totpToggle.checked) {
                        const success = await window.TOTPAuth.showSetupModal(user.uid, user.email);
                        if (success) {
                            showToast('Two-factor authentication enabled!', 'success');
                        } else {
                            totpToggle.checked = false;
                        }
                    } else {
                        try {
                            await window.TOTPAuth.disable(user.uid);
                            showToast('Two-factor authentication disabled', 'info');
                        } catch (error) {
                            console.error('Failed to disable 2FA:', error);
                            totpToggle.checked = true;
                        }
                    }
                };
            }
        }
    }

    /**
     * Show skin profile edit modal and populate with current data
     */
    showSkinProfileEditModal() {
        const userProfile = StorageManager.load('userProfile', {});

        // Modal elements
        const modal = document.getElementById('skinProfileModal');
        const form = document.getElementById('skinProfileForm');

        if (!modal || !form) {
            console.error('❌ Skin profile modal or form not found');
            return;
        }

        // Populate Display Name
        const nameInput = document.getElementById('editDisplayName');
        if (nameInput) nameInput.value = userProfile.name || '';

        // Populate Plan
        const planSelect = document.getElementById('editUserPlan');
        if (planSelect) planSelect.value = userProfile.plan || 'free';

        // Populate Skin Type
        const typeSelect = document.getElementById('editSkinType');
        if (typeSelect) typeSelect.value = userProfile.skinType || 'dry';

        // Populate Sensitivity
        const sensitivitySelect = document.getElementById('editSensitivity');
        if (sensitivitySelect) sensitivitySelect.value = userProfile.sensitivity || 'None';

        // Populate Concerns (checkboxes)
        const concernChecks = form.querySelectorAll('input[name="editConcerns"]');
        const currentConcerns = userProfile.concerns || [];
        concernChecks.forEach(check => {
            check.checked = currentConcerns.includes(check.value);
        });

        // Populate Goals (checkboxes)
        const goalChecks = form.querySelectorAll('input[name="editGoals"]');
        const currentGoals = userProfile.goals || [];
        goalChecks.forEach(check => {
            check.checked = currentGoals.includes(check.value);
        });

        // Show modal
        modal.classList.add('active');

        // Setup modal local listeners (Close/Cancel/Save)
        const closeBtn = document.getElementById('closeSkinProfileModal');
        const cancelBtn = document.getElementById('cancelSkinProfileModal');
        const saveBtn = document.getElementById('saveSkinProfileBtn');

        const closeModal = () => {
            modal.classList.remove('active');
        };

        if (closeBtn) closeBtn.onclick = closeModal;
        if (cancelBtn) cancelBtn.onclick = closeModal;

        if (saveBtn) {
            saveBtn.onclick = async (e) => {
                if (e) e.preventDefault();
                console.log('💾 Save button clicked');
                
                const originalText = saveBtn.textContent;
                saveBtn.disabled = true;
                saveBtn.textContent = 'Saving...';
                
                try {
                    await this.saveSkinProfile();
                    console.log('✅ Profile saved successfully');
                    closeModal();
                    if (window.showToast) window.showToast('Profile updated successfully', 'success');
                } catch (err) {
                    console.error('❌ Error in saveSkinProfile:', err);
                    if (window.showToast) window.showToast('Failed to save profile', 'error');
                } finally {
                    saveBtn.disabled = false;
                    saveBtn.textContent = originalText;
                }
            };
        }
    }

    /**
     * Save skin profile updates
     */
    async saveSkinProfile() {
        const form = document.getElementById('skinProfileForm');
        if (!form) return;

        // Collect data with safety checks
        const nameEl = document.getElementById('editDisplayName');
        const typeEl = document.getElementById('editSkinType');
        const sensitivityEl = document.getElementById('editSensitivity');
        const planEl = document.getElementById('editUserPlan');

        if (!nameEl || !typeEl || !sensitivityEl || !planEl) {
            console.error('❌ Missing required form fields');
            throw new Error('Form fields not found');
        }

        const displayName = nameEl.value;
        const skinType = typeEl.value;
        const sensitivity = sensitivityEl.value;
        const plan = planEl.value;

        const concerns = Array.from(form.querySelectorAll('input[name="editConcerns"]:checked'))
            .map(cb => cb.value);

        const goals = Array.from(form.querySelectorAll('input[name="editGoals"]:checked'))
            .map(cb => cb.value);

        const updatedProfile = {
            ...StorageManager.load('userProfile', {}),
            name: displayName,
            skinType,
            concerns,
            goals,
            sensitivity,
            plan,
            lastUpdated: new Date().toISOString()
        };

        // Save to StorageManager
        StorageManager.save('userProfile', updatedProfile);
        this.userProfile = updatedProfile;

        // Refresh UI
        try {
            console.log('🎨 Re-rendering profile...');
            this.renderProfile();
        } catch (err) {
            console.error('❌ Error rendering profile:', err);
        }

        // Save to Firestore if logged in
        if (window.FirebaseStorage && window.FirebaseStorage.isUserSignedIn()) {
            try {
                console.log('☁️ Syncing profile to cloud...', updatedProfile);
                await window.FirebaseStorage.saveUserProfile(updatedProfile);
                console.log('✅ Profile and Name synced to Firestore');
            } catch (error) {
                console.error('❌ Firestore sync failed:', error);
                if (window.showToast) window.showToast('Failed to sync changes to cloud', 'error');
            }
        }

        // Refresh UI
        this.loadProfileSettings();
        await this.loadHomeScreen();
        if (typeof showToast === 'function') {
            showToast('Skin profile updated successfully!', 'success');
        }
    }

    /**
     * Handle avatar upload
     */
    handleAvatarUpload(event) {
        const file = event.target.files[0];
        if (!file || !file.type.startsWith('image/')) {
            showToast('Please select a valid image file', 'warning');
            return;
        }

        const reader = new FileReader();
        reader.onload = (e) => {
            const img = new Image();
            img.onload = () => {
                // Compress image
                const canvas = document.createElement('canvas');
                const ctx = canvas.getContext('2d');

                const maxSize = 300;
                let width = img.width;
                let height = img.height;

                if (width > height) {
                    if (width > maxSize) {
                        height *= maxSize / width;
                        width = maxSize;
                    }
                } else {
                    if (height > maxSize) {
                        width *= maxSize / height;
                        height = maxSize;
                    }
                }

                canvas.width = width;
                canvas.height = height;
                ctx.drawImage(img, 0, 0, width, height);

                const compressedData = canvas.toDataURL('image/jpeg', 0.8);

                // Save to storage
                StorageManager.save('userAvatar', compressedData);

                // Save to Firestore if user is authenticated
                const user = window.firebaseAuth ? window.firebaseAuth.currentUser : null;
                if (user && window.FirebaseStorage) {
                    window.FirebaseStorage.saveUserProfile({
                        ...this.userProfile,
                        avatar: compressedData
                    });
                }

                showToast('Avatar updated successfully', 'success');
                this.loadProfileSettings(); // Reload profile

                // Update header avatar in real-time
                if (window.AppAuthManager && user) {
                    window.AppAuthManager.updateAuthUI(user);
                }
            };
            img.src = e.target.result;
        };
        reader.readAsDataURL(file);
    }

    /**
     * Handle avatar removal
     */
    handleAvatarRemove() {
        console.log('🗑️ handleAvatarRemove called');
        console.log('🔄 Removing avatar...');

        // Remove from localStorage
        StorageManager.remove('userAvatar');
        console.log('✅ Removed from localStorage');

        // Verify removal
        const check = StorageManager.load('userAvatar');
        console.log('🔍 Verification - Avatar in storage:', check);

        // Remove from Firestore if user is authenticated
        const user = window.firebaseAuth ? window.firebaseAuth.currentUser : null;
        if (user && window.FirebaseStorage) {
            console.log('🔄 Removing from Firestore...');
            window.FirebaseStorage.saveUserProfile({
                ...this.userProfile,
                avatar: null
            });
            console.log('✅ Removed from Firestore');
        }

        showToast('Avatar removed', 'success');
        console.log('🔄 Reloading profile page...');

        // Reload profile
        this.loadProfileSettings();

        // Update header avatar in real-time
        if (window.AppAuthManager && user) {
            window.AppAuthManager.updateAuthUI(user);
        }
    }

    /**
     * Handle data export
     */
    async handleExportData() {
        try {
            const data = await StorageManager.exportData();
            const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = `dearskin-data-${new Date().toISOString().split('T')[0]}.json`;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            URL.revokeObjectURL(url);
            showToast('Data exported successfully', 'success');
        } catch (error) {
            console.error('Export error:', error);
            showToast('Failed to export data', 'error');
        }
    }

    /**
     * Handle clear data
     */
    async handleClearData() {
        if (await showConfirm('Clear All Data?', '⚠️ This will delete ALL your local data. This action cannot be undone. Are you sure?')) {
            try {
                await StorageManager.clearAllData();
                showToast('All data cleared', 'success');
                setTimeout(() => {
                    window.location.href = 'onboarding.html';
                }, 1500);
            } catch (error) {
                console.error('Clear data error:', error);
                showToast('Failed to clear data', 'error');
            }
        }
    }

    /**
     * Handle sign out
     */
    async handleSignOut() {
        if (await this.showIOSConfirm('Sign Out', 'Are you sure you want to sign out?', { isDestructive: true, confirmText: 'Sign Out' })) {
            try {
                this._syncHasRun = false; // Reset sync guard flag on sign out

                // Capture UID and onboarding status BEFORE clearing data
                const currentUser = window.firebaseAuth?.currentUser;
                const uid = currentUser?.uid;
                const profile = StorageManager.load('userProfile');
                const hasCompletedOnboarding = profile?.onboardingCompleted === true;

                // Disable biometric lock on sign-out (no credentials to delete —
                // biometrics just gates the session, which is about to end anyway)
                if (window.BiometricAuth) {
                    window.BiometricAuth.disable();
                }

                // Clear local data to prevent cross-contamination
                if (window.StorageManager) {
                    await window.StorageManager.clearAllData();
                }

                // Re-save UID-keyed onboarding flag AFTER clear (localStorage.clear() wiped it)
                if (uid && hasCompletedOnboarding) {
                    localStorage.setItem(`onboarding_${uid}`, 'true');
                }

                if (window.FirebaseAuthManager) {
                    await window.FirebaseAuthManager.signOut();
                }
                showToast('Signed out successfully', 'success');
                setTimeout(() => {
                    window.location.href = 'auth.html';
                }, 1000);
            } catch (error) {
                console.error('Sign out error:', error);
                showToast('Failed to sign out', 'error');
            }
        }
    }

    /**
     * Setup settings modal
     */
    setupSettingsModal() {
        const modal = document.getElementById('settingsModal');
        const closeBtn = document.getElementById('closeSettings');
        const cancelBtn = document.getElementById('cancelSettings');
        const saveBtn = document.getElementById('saveSettings');

        if (closeBtn) {
            closeBtn.addEventListener('click', () => {
                modal.classList.remove('active');
            });
        }

        if (cancelBtn) {
            cancelBtn.addEventListener('click', () => {
                modal.classList.remove('active');
            });
        }

        if (saveBtn) {
            saveBtn.addEventListener('click', () => {
                this.saveAccessibilitySettings();
                modal.classList.remove('active');
            });
        }

        // Close on overlay click
        modal.addEventListener('click', (e) => {
            if (e.target === modal) {
                modal.classList.remove('active');
            }
        });
    }

    /**
     * Setup Inventory Breakdown Modal
     */
    setupInventoryBreakdownModal() {
        const modal = document.getElementById('routineBreakdownModal');
        const modalSheet = modal ? modal.querySelector('.modal') : null;
        const closeBtn = document.getElementById('closeRoutineBreakdownModal');
        const footerClose = document.getElementById('closeBreakdownFooter');
        
        const morningCard = document.getElementById('morningActiveCard');
        const eveningCard = document.getElementById('eveningActiveCard');

        const closeModal = () => {
            if (modal) modal.classList.remove('active');
            // Hide product lists on close
            const morningList = document.getElementById('morningProductsList');
            const eveningList = document.getElementById('eveningProductsList');
            if (morningList) morningList.style.display = 'none';
            if (eveningList) eveningList.style.display = 'none';

            // Clean up any inline drag styles/transitions to keep it perfect next time
            if (modalSheet) {
                modalSheet.style.transform = '';
                modalSheet.style.transition = '';
            }
            if (modal) {
                modal.style.background = '';
                modal.style.backdropFilter = '';
                modal.style.webkitBackdropFilter = '';
                modal.style.transition = '';
            }
        };

        if (closeBtn) closeBtn.addEventListener('click', closeModal);
        if (footerClose) footerClose.addEventListener('click', closeModal);

        // Close on overlay click
        if (modal) {
            modal.addEventListener('click', (e) => {
                if (e.target === modal) closeModal();
            });
        }

        // Add Routine Card Listeners
        if (morningCard) {
            morningCard.onclick = () => this.toggleRoutineActiveProducts('morning');
        }
        if (eveningCard) {
            eveningCard.onclick = () => this.toggleRoutineActiveProducts('evening');
        }

        // Native iOS Drag-to-Dismiss Touch Interaction for Breakdown Modal
        if (modalSheet) {
            let startY = 0;
            let currentY = 0;
            let isDragging = false;

            const onTouchStart = (e) => {
                const target = e.target;
                
                // Allow drag start from header, drag handle, title, or the modal container itself
                const isHeaderTouch = target.classList.contains('modal-header') || 
                                      target.classList.contains('modal-title') || 
                                      target.closest('.modal-header') !== null;
                const isModalBaseTouch = target === modalSheet;
                const isModalBodyPara = target.tagName.toLowerCase() === 'p' && target.closest('.modal-body');

                if ((isHeaderTouch || isModalBaseTouch || isModalBodyPara) && 
                    !target.closest('#closeRoutineBreakdownModal') && 
                    !target.closest('#closeBreakdownFooter')) {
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
                    // Dragging up: elastic resistance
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
                
                modalSheet.style.transition = '';
                modal.style.transition = 'background-color 0.3s ease, backdrop-filter 0.3s ease, -webkit-backdrop-filter 0.3s ease';
                
                const deltaY = currentY - startY;
                
                if (deltaY > 120) {
                    closeModal();
                    // Clean transitions immediately after close
                    setTimeout(() => {
                        if (modalSheet) {
                            modalSheet.style.transform = '';
                            modalSheet.style.transition = '';
                        }
                        if (modal) {
                            modal.style.background = '';
                            modal.style.backdropFilter = '';
                            modal.style.webkitBackdropFilter = '';
                            modal.style.transition = '';
                        }
                    }, 300);
                } else {
                    // Bounce back
                    if (modalSheet) modalSheet.style.transform = '';
                    if (modal) {
                        modal.style.background = '';
                        modal.style.backdropFilter = '';
                        modal.style.webkitBackdropFilter = '';
                    }
                    
                    setTimeout(() => {
                        if (modal) modal.style.transition = '';
                    }, 300);
                }
            };

            modalSheet.addEventListener('touchstart', onTouchStart, { passive: false });
            modalSheet.addEventListener('touchmove', onTouchMove, { passive: false });
            modalSheet.addEventListener('touchend', onTouchEnd);
            modalSheet.addEventListener('touchcancel', onTouchEnd);
        }
    }

    /**
     * Toggle display of active-based products for a specific routine
     */
    async toggleRoutineActiveProducts(type) {
        const listEl = document.getElementById(`${type}ProductsList`);
        if (!listEl) return;

        // Toggle if already open
        if (listEl.style.display === 'block') {
            listEl.style.display = 'none';
            return;
        }

        // Close other list
        const otherType = type === 'morning' ? 'evening' : 'morning';
        const otherList = document.getElementById(`${otherType}ProductsList`);
        if (otherList) otherList.style.display = 'none';

        // Load routines and products
        const routines = StorageManager.load('routines', { morning: [], evening: [] });
        const allProducts = await StorageManager.getProducts();
        
        const steps = routines[type] || [];
        
        // Filter products that are "Active-Based" (Using robust isProductActive method)
        const activeSteps = steps.filter(step => {
            return this.routineManager.isProductActive(step, step.category);
        });

        if (activeSteps.length === 0) {
            listEl.innerHTML = `<div class="empty-active-message">No active-based products in this routine.</div>`;
        } else {
            // Render the list
            listEl.innerHTML = activeSteps.map(step => {
                const product = allProducts.find(p => p.id === step.productId);
                const photo = product ? product.photo : step.photo;
                
                return `
                    <div class="product-breakdown-item mini">
                        <div class="product-mini-photo">
                            ${photo 
                                ? `<img src="${photo}" alt="${step.name}">`
                                : `<div class="product-mini-photo-placeholder">✨</div>`
                            }
                        </div>
                        <div class="product-breakdown-info">
                            <div class="product-breakdown-name">${sanitizeHTML(step.name)}</div>
                            <div class="product-breakdown-meta">
                                ${step.brand ? `<span>${sanitizeHTML(step.brand)}</span>` : ''}
                                <span class="product-breakdown-category">${sanitizeHTML(step.category.replace(/-/g, ' '))}</span>
                            </div>
                        </div>
                    </div>
                `;
            }).join('');
        }

        listEl.style.display = 'block';
        listEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }

    /**
     * Open settings modal
     */
    openSettingsModal() {
        const modal = document.getElementById('settingsModal');
        const settings = AccessibilityManager.loadSettings();

        // Populate current settings
        if (document.getElementById('themeSelect')) {
            document.getElementById('themeSelect').value = settings.theme || 'light';
        }
        
        // Populate color palette radio buttons
        const activePalette = settings.colorPalette || 'caring';
        const radioBtn = document.querySelector(`input[name="colorPalette"][value="${activePalette}"]`);
        if (radioBtn) {
            radioBtn.checked = true;
        }

        modal.classList.add('active');

        // Focus first input
        setTimeout(() => {
            const themeSelect = document.getElementById('themeSelect');
            if (themeSelect) themeSelect.focus();
        }, 100);
    }

    /**
     * Save accessibility settings
     */
    saveAccessibilitySettings() {
        const selectedPaletteElement = document.querySelector('input[name="colorPalette"]:checked');
        const selectedPalette = selectedPaletteElement ? selectedPaletteElement.value : 'caring';

        const settings = {
            theme: document.getElementById('themeSelect').value,
            colorPalette: selectedPalette,
            // Keep defaults for compatibility
            fontSize: 'normal',
            reducedMotion: false,
            voiceEnabled: false,
            voiceRate: 1.0
        };

        AccessibilityManager.applyTheme(settings.theme);
        AccessibilityManager.applyColorPalette(settings.colorPalette);
        AccessibilityManager.applyFontSize(settings.fontSize);
        AccessibilityManager.applyReducedMotion(settings.reducedMotion);
        AccessibilityManager.voiceEnabled = settings.voiceEnabled;
        AccessibilityManager.voiceRate = settings.voiceRate;

        AccessibilityManager.saveSettings(settings);

        showToast('Appearance settings saved successfully', 'success');
    }



    /**
     * Check if user has completed onboarding
     */
    async checkOnboardingStatus() {
        try {
            // Check local storage first (fastest and handles offline/lag)
            const localProfile = StorageManager.load('userProfile');
            if (localProfile && localProfile.onboardingCompleted) {
                console.log('✅ Local onboarding check passed');
                return true;
            }

            // Wait for Firebase auth to be ready
            if (!window.firebaseAuth || !window.firebaseDb) {
                console.warn('Firebase not ready, checking localStorage');
                return !!StorageManager.load('userProfile');
            }

            // Wait for auth state to be determined
            const user = await new Promise((resolve) => {
                const unsubscribe = window.firebaseAuth.onAuthStateChanged((user) => {
                    unsubscribe();
                    resolve(user);
                });
            });

            if (user) {
                const uidFlag = localStorage.getItem(`onboarding_${user.uid}`);
                if (uidFlag === 'true') {
                    console.log('✅ UID-keyed onboarding flag found, skipping onboarding');
                    return true;
                }
            }

            if (!user) {
                console.log('❌ No user signed in');
                return false;
            }

            console.log('🔍 Checking onboarding status for user:', user.email);

            const db = window.firebaseDb;
            const userDoc = await db.collection('users').doc(user.uid).get();

            if (userDoc.exists) {
                const data = userDoc.data();
                // If onboardingCompleted is explicitly false, never treat as completed
                const explicitlyIncomplete = data.onboardingCompleted === false || 
                                              data.profile?.onboardingCompleted === false;

                const hasCompleted = !explicitlyIncomplete && (
                    data.onboardingCompleted === true ||
                    data.profile?.onboardingCompleted === true ||
                    !!(data.skinType || data.profile?.skinType) ||
                    !!(data.goals && data.goals.length > 0) ||
                    !!(data.profile?.goals && data.profile.goals.length > 0)
                );

                console.log('📄 User document found. Onboarding completed:', hasCompleted);
                
                if (hasCompleted) {
                    // Populate local storage so we don't have to fetch again
                    StorageManager.save('userProfile', {
                        onboardingCompleted: true,
                        name: data.name || data.profile?.name || user.displayName || user.email.split('@')[0],
                        email: data.email || data.profile?.email || user.email,
                        skinType: data.skinType || data.profile?.skinType || '',
                        concerns: data.concerns || data.profile?.concerns || [],
                        ageRange: data.ageRange || data.profile?.ageRange || '',
                        goals: data.goals || data.profile?.goals || [],
                        routineTimes: data.routineTimes || data.profile?.routineTimes || [],
                        notificationsEnabled: data.notificationsEnabled || data.profile?.notificationsEnabled || false
                    });
                }
                
                return hasCompleted;
            }

            console.log('❌ User document not found in Firestore');
            return false;
        } catch (error) {
            console.error('❌ Error checking onboarding status:', error);
            // Fallback to localStorage
            return !!StorageManager.load('userProfile')?.onboardingCompleted;
        }
    }

    /**
     * Request notification permission
     */
    async requestNotificationPermission() {
        if ('Notification' in window && Notification.permission === 'default') {
            // Don't ask immediately, wait for user engagement
            setTimeout(async () => {
                const permission = await Notification.requestPermission();
                if (permission === 'granted') {
                    showToast('Notifications enabled! You\'ll receive routine reminders.', 'success');
                }
            }, 5000);
        }
    }

    /**
     * Register service worker for PWA
     */
    async registerServiceWorker() {
        if ('serviceWorker' in navigator) {
            try {
                const registration = await navigator.serviceWorker.register('/service-worker.js');
                console.log('Service Worker registered:', registration);
            } catch (error) {
                console.error('Service Worker registration failed:', error);
            }
        }
    }


    /**
     * Show product breakdown modal
     */
    showProductBreakdown() {
        const products = this.productManager?.products || [];

        const modalHTML = `
            <div class="modal-overlay active" id="productBreakdownModal">
                <div class="modal stats-breakdown-modal" role="dialog">
                    <div class="modal-header">
                        <h3 class="modal-title">Tracked Products (${products.length})</h3>
                        <button class="btn btn-icon" id="closeProductBreakdown" aria-label="Close">
                            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                                <line x1="18" y1="6" x2="6" y2="18"></line>
                                <line x1="6" y1="6" x2="18" y2="18"></line>
                            </svg>
                        </button>
                    </div>
                    <div class="modal-body">
                        <div class="product-breakdown-list">
                            ${products.length === 0 ? `
                                <div class="empty-state">
                                    <p>No products added yet.</p>
                                </div>
                            ` : products.map(product => `
                                <div class="product-breakdown-item">
                                    <div class="product-mini-photo">
                                        ${product.photo
                ? `<img src="${product.photo}" alt="${product.name}">`
                : `<div class="product-mini-photo-placeholder">📦</div>`
            }
                                    </div>
                                    <div class="product-breakdown-info">
                                        <div class="product-breakdown-name">${sanitizeHTML(product.name)}</div>
                                        <div class="product-breakdown-meta">
                                            ${product.brand ? `<span>${sanitizeHTML(product.brand)}</span> • ` : ''}
                                            <span class="product-breakdown-category">${sanitizeHTML(product.category || 'Other')}</span>
                                        </div>
                                    </div>
                                </div>
                            `).join('')}
                        </div>
                    </div>
                </div>
            </div>
        `;

        // Inject modal
        document.body.insertAdjacentHTML('beforeend', modalHTML);

        // Close logic
        const modal = document.getElementById('productBreakdownModal');
        const closeBtn = document.getElementById('closeProductBreakdown');

        const closeHandler = () => {
            modal.classList.remove('active');
            setTimeout(() => modal.remove(), 300);
        };

        closeBtn.addEventListener('click', closeHandler);
        modal.addEventListener('click', (e) => {
            if (e.target === modal) closeHandler();
        });
    }
    /**
     * Render the score trend sparkline
     */
    renderScoreTrend(data, type = 'health') {
        const chartContainer = document.getElementById('scoreTrendChart');
        const avgValueEl = document.getElementById('weeklyAvgValue');
        const avgLabelEl = document.querySelector('.trend-avg-label');
        if (!chartContainer) return;

        // Update Labels based on type
        if (avgLabelEl) {
            if (type === 'health') avgLabelEl.textContent = 'Weekly Average Score';
            else if (type === 'morning') avgLabelEl.textContent = 'AM Consistency';
            else if (type === 'evening') avgLabelEl.textContent = 'PM Consistency';
            else avgLabelEl.textContent = 'Routine Consistency';
        }

        // Calculate Average for Header
        let sum = 0;
        if (type === 'both') {
            sum = data.reduce((a, b) => a + (b.am + b.pm) / 2, 0);
        } else {
            sum = data.reduce((a, b) => a + b, 0);
        }
        const avg = data.length > 0 ? (sum / data.length).toFixed(1) : "0.0";
        if (avgValueEl) avgValueEl.textContent = `${avg}%`;

        // Chart dimensions
        const width = chartContainer.clientWidth || 300;
        const height = 180;
        const padding = 25;
        const chartWidth = width - (padding * 2);
        const chartHeight = height - (padding * 2);

        // Map data to coordinates
        const getPoints = (values, offset = 0) => values.map((val, i) => ({
            x: padding + (i * (chartWidth / (data.length - 1))),
            y: (height - padding - (val / 100 * chartHeight)) + offset,
            val
        }));

        const generatePath = (points) => {
            let path = `M ${points[0].x} ${points[0].y}`;
            for (let i = 0; i < points.length - 1; i++) {
                const curr = points[i];
                const next = points[i + 1];
                const cp1x = curr.x + (next.x - curr.x) / 2;
                path += ` C ${cp1x} ${curr.y}, ${cp1x} ${next.y}, ${next.x} ${next.y}`;
            }
            return path;
        };

        let chartContent = '';
        if (type === 'both') {
            const amPoints = getPoints(data.map(d => d.am));
            // Apply a small -4px jitter to PM so it doesn't perfectly overlap AM
            const pmPoints = getPoints(data.map(d => d.pm), -4);
            const amPath = generatePath(amPoints);
            const pmPath = generatePath(pmPoints);

            chartContent = `
                <path d="${amPath}" class="chart-line" style="stroke: var(--color-primary); stroke-width: 2.5;" />
                <path d="${pmPath}" class="chart-line" style="stroke: var(--color-secondary); stroke-width: 2.5; stroke-dasharray: 4, 2;" />
                ${amPoints.map(p => `<circle cx="${p.x}" cy="${p.y}" r="3.5" fill="var(--color-primary)" />`).join('')}
                ${pmPoints.map(p => `<circle cx="${p.x}" cy="${p.y}" r="3.5" fill="var(--color-secondary)" />`).join('')}
            `;
        } else {
            const points = getPoints(data);
            const path = generatePath(points);
            const area = `${path} L ${points[points.length - 1].x} ${height - padding} L ${points[0].x} ${height - padding} Z`;

            chartContent = `
                <path d="${area}" class="chart-area" />
                <path d="${path}" class="chart-line" />
                ${points.map(p => `<circle cx="${p.x}" cy="${p.y}" r="4" class="chart-point" />`).join('')}
            `;
        }

        // Days labels
        const days = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];
        const dayLabels = [];
        for (let i = 6; i >= 0; i--) {
            const date = new Date();
            date.setDate(date.getDate() - i);
            dayLabels.push(days[date.getDay()]);
        }

        chartContainer.innerHTML = `
            <svg class="chart-svg" viewBox="0 0 ${width} ${height}">
                <defs>
                    <linearGradient id="chartGradient" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0%" stop-color="var(--color-primary)" />
                        <stop offset="100%" stop-color="var(--color-primary)" stop-opacity="0" />
                    </linearGradient>
                </defs>
                
                <!-- Grid Lines -->
                <!-- Grid Lines & Y-Axis Labels -->
                ${[0, 20, 40, 60, 80, 100].map(yVal => {
            const yPos = height - padding - (yVal / 100 * chartHeight);
            const isBase = yVal === 0;
            return `
                        <line x1="${padding}" y1="${yPos}" x2="${width - padding}" y2="${yPos}" 
                              class="${isBase ? '' : 'chart-grid-line'}" 
                              style="${isBase ? 'stroke: var(--color-border); stroke-width: 1.5;' : ''}" />
                        <text x="${padding - 12}" y="${yPos + 4}" text-anchor="end" class="chart-axis-label">${yVal}</text>
                    `;
        }).join('')}
                
                ${chartContent}
                
                ${dayLabels.map((label, i) => {
            const x = padding + (i * (chartWidth / (data.length - 1)));
            return `<text x="${x}" y="${height - 5}" text-anchor="middle" class="chart-axis-label">${label}</text>`;
        }).join('')}
            </svg>
            ${type === 'both' ? `
                <div style="display: flex; gap: 15px; justify-content: center; margin-top: 5px; font-size: 10px; font-weight: 700; color: var(--color-text-tertiary);">
                    <div style="display: flex; align-items: center; gap: 4px;"><div style="width: 8px; height: 8px; border-radius: 50%; background: var(--color-primary);"></div> Morning</div>
                    <div style="display: flex; align-items: center; gap: 4px;"><div style="width: 8px; height: 8px; border-radius: 50%; background: var(--color-secondary);"></div> Evening</div>
                </div>
            ` : ''}
        `;
    }

    /**
     * Show routine sessions breakdown modal (Morning vs Evening counts)
     */
    showRoutineSessionBreakdown() {
        const stats = StorageManager.load('routineStats', { morning: 0, evening: 0 });
        const morningCount = stats.morning || 0;
        const eveningCount = stats.evening || 0;
        const total = morningCount + eveningCount;

        const modalHTML = `
            <div class="modal-overlay active" id="sessionsBreakdownModal">
                <div class="modal stats-breakdown-modal" role="dialog">
                    <div class="modal-header">
                        <h3 class="modal-title">Routine Activity</h3>
                        <button class="btn btn-icon" id="closeSessionsBreakdown" aria-label="Close">
                            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                                <line x1="18" y1="6" x2="6" y2="18"></line>
                                <line x1="6" y1="6" x2="18" y2="18"></line>
                            </svg>
                        </button>
                    </div>
                    <div class="modal-body">
                        <div class="routine-breakdown-list">
                            <div class="routine-breakdown-item">
                                <div class="routine-breakdown-info">
                                    <span class="routine-breakdown-icon">
                                        <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                                            <circle cx="12" cy="12" r="5"></circle>
                                            <line x1="12" y1="1" x2="12" y2="3"></line>
                                            <line x1="12" y1="21" x2="12" y2="23"></line>
                                            <line x1="4.22" y1="4.22" x2="5.64" y2="5.64"></line>
                                            <line x1="18.36" y1="18.36" x2="19.78" y2="19.78"></line>
                                            <line x1="1" y1="12" x2="3" y2="12"></line>
                                            <line x1="21" y1="12" x2="23" y2="12"></line>
                                            <line x1="4.22" y1="19.78" x2="5.64" y2="18.36"></line>
                                            <line x1="18.36" y1="5.64" x2="19.78" y2="4.22"></line>
                                        </svg>
                                    </span>
                                    <div class="routine-breakdown-text">
                                        <h4>Morning Sessions</h4>
                                        <p>Total routine completions</p>
                                    </div>
                                </div>
                                <div class="routine-breakdown-count morning">${morningCount}</div>
                            </div>

                            <div class="routine-breakdown-item">
                                <div class="routine-breakdown-info">
                                    <span class="routine-breakdown-icon">
                                        <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                                            <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"></path>
                                        </svg>
                                    </span>
                                    <div class="routine-breakdown-text">
                                        <h4>Evening Sessions</h4>
                                        <p>Total routine completions</p>
                                    </div>
                                </div>
                                <div class="routine-breakdown-count evening">${eveningCount}</div>
                            </div>
                        </div>

                        <p class="unique-products-summary">
                            You have completed a total of <b>${total}</b> skincare sessions!
                        </p>
                    </div>
                </div>
            </div>
        `;

        // Inject modal
        document.body.insertAdjacentHTML('beforeend', modalHTML);

        // Close logic
        const modal = document.getElementById('sessionsBreakdownModal');
        const closeBtn = document.getElementById('closeSessionsBreakdown');

        const closeHandler = () => {
            modal.classList.remove('active');
            setTimeout(() => modal.remove(), 300);
        };

        closeBtn.addEventListener('click', closeHandler);
        modal.addEventListener('click', (e) => {
            if (e.target === modal) closeHandler();
        });

        AccessibilityManager.announceNavigation('Routine Sessions Breakdown');
    }

    /**
     * Show a native iOS-style confirmation dialog
     */
    showIOSConfirm(title, message, options = {}) {
        return new Promise((resolve) => {
            const overlay = document.createElement('div');
            overlay.className = 'ios-alert-overlay';

            overlay.innerHTML = `
                <div class="ios-alert">
                    <div class="ios-alert-body">
                        <h3 class="ios-alert-title">${title}</h3>
                        <p class="ios-alert-message">${message}</p>
                    </div>
                    <div class="ios-alert-actions">
                        <button class="ios-alert-action cancel">${options.cancelText || 'Cancel'}</button>
                        <button class="ios-alert-action confirm ${options.isDestructive ? 'destructive' : ''}">${options.confirmText || 'OK'}</button>
                    </div>
                </div>
            `;

            const cleanup = (result) => {
                overlay.remove();
                resolve(result);
            };

            overlay.querySelector('.cancel').onclick = () => cleanup(false);
            overlay.querySelector('.confirm').onclick = () => cleanup(true);

            document.body.appendChild(overlay);
        });
    }

    syncEnvironmentalDataToRoutines(data) {
        // The routine steps themselves respond to the weather (Part 57).
        if (window.routineManager && typeof window.routineManager.applyWeather === 'function') {
            window.routineManager.applyWeather(data);
        } else {
            this._pendingWeather = data;
        }

        const morningIds = {
            uv: 'routineUV',
            humidity: 'routineHumidity',
            temp: 'routineTemp',
            aq: 'routineAQ',
            text: 'routineEnvText'
        };
        const eveningIds = {
            uv: 'routineUV_evening',
            humidity: 'routineHumidity_evening',
            temp: 'routineTemp_evening',
            aq: 'routineAQ_evening',
            text: 'routineEnvText_evening'
        };

        [morningIds, eveningIds].forEach(ids => {
            const uv = document.getElementById(ids.uv);
            const humidity = document.getElementById(ids.humidity);
            const temp = document.getElementById(ids.temp);
            const aq = document.getElementById(ids.aq);
            const text = document.getElementById(ids.text);

            if (uv) uv.textContent = data.uv !== null ? data.uv : '--';
            if (humidity) humidity.textContent = data.humidity !== null ? `${data.humidity}%` : '--%';
            if (temp) temp.textContent = data.temp !== null ? data.temp : '--';
            if (aq) aq.textContent = data.aqi !== null ? data.aqi : '--';

            if (text) {
                // Restore styles if previously set as link
                text.style.cursor = '';
                text.style.textDecoration = '';
                text.style.color = '';
                text.onclick = null;
                
                // The most important advice for THIS routine (Part 56): morning leads with
                // sun protection, evening with cleansing. Sources: js/env-advice.js and
                // REFERENCES_WEATHER_ADVICE.md (not shown in the app).
                const slot = ids === eveningIds ? 'evening' : 'morning';
                text.textContent = EnvAdvice.forSlot(data, slot).text;
            }
        });
    }

    updateEnvRecommendation(recommendation, currentData) {
        if (!recommendation) return;
        // Every rule that applies today, most important first (Part 56; rules and their
        // references in js/env-advice.js — references are not shown in the app).
        const esc = (t) => String(t).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
        const list = EnvAdvice.evaluate(currentData).slice(0, 3);
        const items = list.length ? list : [EnvAdvice.CALM];
        recommendation.innerHTML = items.map(a => `
            <div class="score-feedback-frame ${a.tone} env-advice-item">
                <div class="feedback-icon">${a.icon}</div>
                <div class="env-advice-body">
                    <p class="feedback-text">${esc(a.text)}</p>
                </div>
            </div>`).join('');
    }

    /**
     * Unified calculation for the composite index across the app
     * Handles objects, numbers, and legacy formats
     */
    calculateSkinScore(analysis) {
        if (!analysis) return 0;
        
        // Use pre-calculated score if available
        if (typeof analysis.score === 'number' && analysis.score > 0) return Math.round(analysis.score);
        if (typeof analysis.score === 'string') {
            const parsed = parseFloat(analysis.score.replace('%', ''));
            if (!isNaN(parsed) && parsed > 0) return Math.round(parsed);
        }

        // Fallback weighted calculation (matches ProgressManager)
        const getVal = (v) => {
            if (typeof v === 'number') return v;
            if (typeof v === 'string') return parseFloat(v.replace('%', '')) || 0;
            if (v && typeof v === 'object') {
                const innerScore = (v.score !== undefined) ? v.score : v.value;
                if (typeof innerScore === 'number') return innerScore;
                if (typeof innerScore === 'string') return parseFloat(innerScore.replace('%', '')) || 0;
            }
            return 0;
        };

        // Weights come from ProgressManager.COMPOSITE -- the single definition. This file
        // used to carry its own copy of the five literals, which could drift from that one
        // without anything failing. The fallback below exists only for the case where
        // main-progress.js has not loaded; it is marked so a stale result is detectable.
        const parts = {
            redness:   getVal(analysis.redness),
            acne:      getVal(analysis.acne),
            pores:     getVal(analysis.pores)
            // texture removed 8 Oct 2026 (Part 49); COMPOSITE.weights no longer names it
        };
        if (typeof ProgressManager !== 'undefined' && ProgressManager.compositeScore) {
            return ProgressManager.compositeScore(parts) || 0;
        }
        console.warn('[composite] ProgressManager unavailable; weights unknown, returning 0');
        return 0;
    }

    /**
     * Update profile dropdown content with real data
     */
    async updateProfileDropdown() {
        const dropdownScoreText = document.getElementById('dropdownScoreText');
        const dropdownScoreVal = document.getElementById('dropdownScoreVal');
        const dropdownScoreFill = document.getElementById('dropdownScoreFill');
        const dropdownLastDate = document.getElementById('dropdownLastDate');
        
        // Mobile & Web Email Headers
        const emailHeaderMobile = document.getElementById('userEmailHeader');
        const emailHeaderWeb = document.getElementById('webEmail');

        // Update email
        const user = window.firebaseAuth ? window.firebaseAuth.currentUser : null;
        if (user) {
            if (emailHeaderMobile) emailHeaderMobile.textContent = user.email;
            if (emailHeaderWeb) emailHeaderWeb.textContent = user.email;
        }

        // Update user plan information
        const plan = (this.userProfile && this.userProfile.plan) || 'free';
        const updatePlanUI = (suffix = '') => {
            const planBadge = document.getElementById('userPlanBadge' + suffix);
            const planName = document.getElementById('userPlanName' + suffix);
            const planTag = document.getElementById('userPlanTag' + suffix);

            if (planBadge && planName && planTag) {
                // Clear old plan classes
                planBadge.classList.remove('plan-free', 'plan-premium', 'plan-pro');
                
                if (plan === 'premium') {
                    planBadge.classList.add('plan-premium');
                    planName.textContent = 'Premium Plan';
                    planTag.textContent = 'PREMIUM';
                } else if (plan === 'pro') {
                    planBadge.classList.add('plan-pro');
                    planName.textContent = 'Pro Plan';
                    planTag.textContent = 'PRO';
                } else {
                    planBadge.classList.add('plan-free');
                    planName.textContent = 'Free Plan';
                    planTag.textContent = 'FREE';
                }
            }
        };
        updatePlanUI('');
        updatePlanUI('Web');

        // Get latest analysis
        const photos = await StorageManager.getProgressEntries();
        if (photos && photos.length > 0) {
            const lastPhoto = photos.sort((a, b) => b.timestamp - a.timestamp)[0];
            const score = this.calculateSkinScore(lastPhoto.analysis);

            // Update UI (Both Mobile and Web)
            const updateUI = (suffix = '') => {
                const textEl = document.getElementById('dropdownScoreText' + suffix);
                const valEl = document.getElementById('dropdownScoreVal' + suffix);
                const dateEl = document.getElementById('dropdownLastDate' + suffix);
                const fillEl = document.getElementById('dropdownScoreFill' + suffix);

                // No '%'. The composite is a weighted blend on an arbitrary 0-100 scale,
                // not a percentage of anything, and the suffix invited the reading that
                // it was (e.g. "my skin is 72% good"). Bare number; the label beside it
                // already says what it is.
                if (textEl) textEl.textContent = `${score}`;
                if (valEl) valEl.textContent = `${score}`;
                if (dateEl) {
                    const date = new Date(lastPhoto.timestamp);
                    dateEl.textContent = `Last Analysis: ${date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}`;
                }
                if (fillEl) {
                    const circumference = 2 * Math.PI * 45;
                    const offset = circumference - (score / 100) * circumference;
                    fillEl.style.strokeDasharray = `${circumference}`;
                    fillEl.style.strokeDashoffset = `${offset}`;
                }
            };

            updateUI('');    // Mobile
            updateUI('Web'); // Desktop
        } else {
            // No photos yet
            const clearUI = (suffix = '') => {
                const textEl = document.getElementById('dropdownScoreText' + suffix);
                const valEl = document.getElementById('dropdownScoreVal' + suffix);
                const dateEl = document.getElementById('dropdownLastDate' + suffix);
                const fillEl = document.getElementById('dropdownScoreFill' + suffix);

                if (textEl) textEl.textContent = '0%';
                if (valEl) valEl.textContent = 'Pending';
                if (dateEl) dateEl.textContent = 'Take your first photo';
                if (fillEl) fillEl.style.strokeDashoffset = `282.7`;
            };

            clearUI('');
            clearUI('Web');
        }
    }
}

// Initialize app safely
const initApp = () => {
    console.log('📅 Initializing DearSkinApp...');
    window.app = new DearSkinApp();
    console.log('✅ DearSkinApp instance assigned to window.app');
};

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initApp);
} else {
    initApp();
}

console.log('🏁 DearSkin App script reached end.');
