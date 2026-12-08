// ========================================
// Accessibility Manager
// ========================================

const AccessibilityManager = {

    /**
     * Initialize accessibility features
     */
    init() {
        this.loadSettings();
        this.setupKeyboardNavigation();
        this.setupFocusManagement();
    },

    /**
     * Load accessibility settings from storage
     */
    loadSettings() {
        const settings = StorageManager.load('accessibilitySettings', {
            theme: 'light',
            colorPalette: 'caring',
            fontSize: 'normal',
            reducedMotion: false
        });

        this.applyTheme(settings.theme);
        this.applyColorPalette(settings.colorPalette);
        this.applyFontSize(settings.fontSize);
        this.applyReducedMotion(settings.reducedMotion);

        return settings;
    },

    /**
     * Save accessibility settings
     */
    saveSettings(settings) {
        StorageManager.save('accessibilitySettings', settings);
    },

    /**
     * Apply theme
     */
    applyTheme(theme) {
        document.documentElement.setAttribute('data-theme', theme);
        announceToScreenReader(`Theme changed to ${theme}`);
    },

    /**
     * Apply color palette
     */
    applyColorPalette(palette) {
        document.documentElement.setAttribute('data-palette', palette);
        announceToScreenReader(`Color palette changed to ${palette}`);
    },

    /**
     * Apply font size
     */
    applyFontSize(size) {
        document.body.className = document.body.className.replace(/font-size-\w+/g, '');
        if (size !== 'normal') {
            document.body.classList.add(`font-size-${size}`);
        }
        announceToScreenReader(`Font size changed to ${size}`);
    },

    /**
     * Apply reduced motion preference
     */
    applyReducedMotion(enabled) {
        if (enabled) {
            document.body.style.setProperty('--transition-fast', '0.01ms');
            document.body.style.setProperty('--transition-base', '0.01ms');
            document.body.style.setProperty('--transition-slow', '0.01ms');
        } else {
            document.body.style.removeProperty('--transition-fast');
            document.body.style.removeProperty('--transition-base');
            document.body.style.removeProperty('--transition-slow');
        }
    },

    /**
     * Setup keyboard navigation
     */
    setupKeyboardNavigation() {
        document.addEventListener('keydown', (e) => {
            // Escape key closes modals
            if (e.key === 'Escape') {
                this.closeAllModals();
            }

            // Tab key management for focus trapping in modals
            if (e.key === 'Tab') {
                const modal = document.querySelector('.modal-overlay.active');
                if (modal) {
                    this.trapFocus(modal, e);
                }
            }
        });
    },

    /**
     * Setup focus management
     */
    setupFocusManagement() {
        // Add visible focus indicators
        document.addEventListener('mousedown', () => {
            document.body.classList.add('using-mouse');
        });

        document.addEventListener('keydown', (e) => {
            if (e.key === 'Tab') {
                document.body.classList.remove('using-mouse');
            }
        });
    },

    /**
     * Trap focus within an element (for modals)
     */
    trapFocus(element, event) {
        const focusableElements = element.querySelectorAll(
            'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'
        );

        if (focusableElements.length === 0) return;

        const firstFocusable = focusableElements[0];
        const lastFocusable = focusableElements[focusableElements.length - 1];

        if (event.shiftKey) {
            if (document.activeElement === firstFocusable) {
                lastFocusable.focus();
                event.preventDefault();
            }
        } else {
            if (document.activeElement === lastFocusable) {
                firstFocusable.focus();
                event.preventDefault();
            }
        }
    },

    /**
     * Close all open modals
     */
    closeAllModals() {
        const modals = document.querySelectorAll('.modal-overlay.active');
        modals.forEach(modal => {
            modal.classList.remove('active');
            announceToScreenReader('Modal closed');
        });
    },

    /**
     * Announce routine step
     */
    announceRoutineStep(step, stepNumber, totalSteps) {
        const message = `Step ${stepNumber} of ${totalSteps}: ${step.name}. ${step.instructions || ''}`;
        announceToScreenReader(message);
    },

    /**
     * Announce navigation
     */
    announceNavigation(pageName) {
        const message = `Navigated to ${pageName}`;
        announceToScreenReader(message);
    },

    /**
     * Announce action completion
     */
    announceCompletion(action) {
        const message = `${action} completed`;
        announceToScreenReader(message);
    },

    /**
     * Make element screen reader friendly
     */
    makeAccessible(element, label, role = null) {
        if (label) {
            element.setAttribute('aria-label', label);
        }
        if (role) {
            element.setAttribute('role', role);
        }
        return element;
    },

    /**
     * Create skip link for keyboard navigation
     */
    createSkipLink(targetId, text = 'Skip to main content') {
        const skipLink = createElement('a', {
            href: `#${targetId}`,
            className: 'skip-link sr-only',
            textContent: text
        });

        skipLink.addEventListener('focus', () => {
            skipLink.classList.remove('sr-only');
        });

        skipLink.addEventListener('blur', () => {
            skipLink.classList.add('sr-only');
        });

        return skipLink;
    }
};

// Initialize on load
document.addEventListener('DOMContentLoaded', () => {
    AccessibilityManager.init();
});
