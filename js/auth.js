// ========================================
// Authentication Page Logic
// ========================================

class AuthPage {
    constructor() {
        this.signinForm = document.getElementById('signinForm');
        this.signupForm = document.getElementById('signupForm');
        this.isSigningUp = false; // Flag to prevent redirect during signup
        this.isSigningIn = false; // Flag to prevent redirect during sign-in
        this.init();
    }

    /**
     * Initialize auth page
     */
    init() {
        this.setupTabSwitching();
        this.setupFormHandlers();
        this.setupGoogleAuth();
        this.checkExistingAuth();
    }

    /**
     * Setup tab switching
     */
    setupTabSwitching() {
        const forms = document.querySelectorAll('.auth-form');
        const footer = document.getElementById('authFooter');

        // Global delegation for anything that switches tabs
        document.addEventListener('click', (e) => {
            const tabBtn = e.target.closest('.auth-tab, .switch-tab');
            if (!tabBtn) return;

            e.preventDefault();
            const targetTab = tabBtn.dataset.tab;
            if (!targetTab) return;

            // Update tab buttons
            document.querySelectorAll('.auth-tab').forEach(t => {
                t.classList.remove('active');
            });
            const activeTabBtn = document.querySelector(`.auth-tab[data-tab="${targetTab}"]`);
            if (activeTabBtn) {
                activeTabBtn.classList.add('active');
            }

            // Update forms
            forms.forEach(form => {
                form.classList.remove('active');
            });
            const activeForm = document.getElementById(`${targetTab}Form`);
            if (activeForm) {
                activeForm.classList.add('active');
            }

            // Update footer text dynamically
            if (footer) {
                if (targetTab === 'signin') {
                    footer.innerHTML = `<p>Don't have an account? <a href="#" class="switch-tab" data-tab="signup">Sign up</a></p>`;
                } else {
                    footer.innerHTML = `<p>Already have an account? <a href="#" class="switch-tab" data-tab="signin">Sign in</a></p>`;
                }
            }
        });
    }

    /**
     * Setup form submission handlers
     */
    setupFormHandlers() {
        // Sign in form
        this.signinForm.addEventListener('submit', async (e) => {
            e.preventDefault();
            await this.handleSignIn();
        });

        // Sign up form
        this.signupForm.addEventListener('submit', async (e) => {
            e.preventDefault();
            await this.handleSignUp();
        });

        // Forgot password
        const forgotPasswordLink = document.getElementById('forgotPasswordLink');
        if (forgotPasswordLink) {
            forgotPasswordLink.addEventListener('click', async (e) => {
                e.preventDefault();
                await this.handleForgotPassword();
            });
        }
    }

    /**
     * Setup Google authentication
     */
    setupGoogleAuth() {
        const googleSigninBtn = document.getElementById('googleSigninBtn');
        const googleSignupBtn = document.getElementById('googleSignupBtn');

        if (googleSigninBtn) {
            googleSigninBtn.addEventListener('click', async () => {
                await this.handleGoogleSignIn();
            });
        }

        if (googleSignupBtn) {
            googleSignupBtn.addEventListener('click', async () => {
                await this.handleGoogleSignIn();
            });
        }
    }

    /**
     * Check if user is already authenticated
     */
    checkExistingAuth() {
        let isInitialCheck = true; // Flag to detect if this is the initial page load

        firebase.auth().onAuthStateChanged(async (user) => {
            if (user) {
                // Only redirect on initial page load if user is already signed in
                // Don't redirect during signup or active sign-in process
                if (isInitialCheck && !this.isSigningUp && !this.isSigningIn) {
                    isInitialCheck = false;
                    console.log('✅ User already signed in on page load:', user.email);

                    // If biometric lock is enabled, Face ID gates entry to the
                    // already-active Firebase session — no stored password needed.
                    if (window.BiometricAuth && window.BiometricAuth.isEnabled()) {
                        console.log('🔑 Biometric lock enabled — requiring Face ID...');
                        const passed = await window.BiometricAuth.authenticate();
                        if (!passed) {
                            console.log('⚠️ Biometric verification failed/cancelled — staying on login page');
                            await firebase.auth().signOut();
                            return;
                        }
                        console.log('✅ Biometric verification successful');
                    }

                    this.handleExistingUserRedirect();
                }
            }

            // After first check, set flag to false
            isInitialCheck = false;
        });
    }

    /**
     * Handle redirect for already-signed-in users
     */
    async handleExistingUserRedirect() {
        // Check onboarding status before redirecting
        const hasCompletedOnboarding = await this.checkOnboardingStatus();

        if (hasCompletedOnboarding) {
            this.redirectToApp();
        } else {
            this.redirectToOnboarding();
        }
    }

    /**
     * Handle sign in
     */
    async handleSignIn() {
        const email = document.getElementById('signin-email').value.trim();
        const password = document.getElementById('signin-password').value;
        const submitBtn = document.getElementById('signinBtn');
        const errorDiv = document.getElementById('signinError');

        // Clear previous errors
        this.hideError(errorDiv);

        // Validate inputs
        if (!email || !password) {
            this.showError(errorDiv, 'Please fill in all fields');
            return;
        }

        try {
            // Disable button
            this.setButtonLoading(submitBtn, true, 'Signing in...');

            // Set flag to prevent auth state listener from redirecting
            this.isSigningIn = true;

            // Sign in with Firebase
            await window.FirebaseAuthManager.signIn(email, password);

            // If 2FA is enabled for this account, require a valid TOTP code before proceeding
            if (window.TOTPAuth) {
                const user = firebase.auth().currentUser;
                const secret = user ? await window.TOTPAuth.getSecret(user.uid) : null;
                if (secret) {
                    const verified = await window.TOTPAuth.promptForCode(secret);
                    if (!verified) {
                        // User cancelled — sign back out and abort
                        await firebase.auth().signOut();
                        this.isSigningIn = false;
                        this.setButtonLoading(submitBtn, false, 'Sign In');
                        return;
                    }
                }
            }

            // After successful sign-in, prompt biometric enrollment
            if (window.BiometricAuth) {
                await window.BiometricAuth.promptToEnable();
            }

            // Check if user has completed onboarding
            const hasCompletedOnboarding = await this.checkOnboardingStatus();

            // Clear the flag
            this.isSigningIn = false;

            // Redirect based on onboarding status
            if (hasCompletedOnboarding) {
                console.log('✅ User has completed onboarding, redirecting to app');
                this.redirectToApp();
            } else {
                console.log('⚠️ User has NOT completed onboarding, redirecting to onboarding page');
                this.redirectToOnboarding();
            }
        } catch (error) {
            console.error('Sign in error:', error);
            this.isSigningIn = false; // Clear flag on error
            this.showError(errorDiv, this.getErrorMessage(error));
        } finally {
            this.setButtonLoading(submitBtn, false, 'Sign In');
        }
    }

    /**
     * Handle sign up
     */
    async handleSignUp() {
        const name = document.getElementById('signup-name').value.trim();
        const email = document.getElementById('signup-email').value.trim();
        const password = document.getElementById('signup-password').value;
        const submitBtn = document.getElementById('signupBtn');
        const errorDiv = document.getElementById('signupError');

        // Clear previous errors
        this.hideError(errorDiv);

        // Validate inputs
        if (!name || !email || !password) {
            this.showError(errorDiv, 'Please fill in all fields');
            return;
        }

        if (password.length < 6) {
            this.showError(errorDiv, 'Password must be at least 6 characters');
            return;
        }

        try {
            // Disable button
            this.setButtonLoading(submitBtn, true, 'Creating account...');

            // Set flag to prevent auth state listener from redirecting
            this.isSigningUp = true;

            // Sign up with Firebase
            await window.FirebaseAuthManager.signUp(email, password, name);

            // Clear any lingering local data BEFORE the first session starts
            if (window.StorageManager) {
                await window.StorageManager.clearAllData();
            }

            // Immediately sign out the user before auth state listener can redirect
            await firebase.auth().signOut();

            // Clear the flag
            this.isSigningUp = false;

            // Success - show message and switch to sign-in tab
            showToast('Account created successfully! Please sign in.', 'success');

            // Switch to sign-in tab immediately (no delay)
            const signinTab = document.querySelector('.auth-tab[data-tab="signin"]');
            if (signinTab) {
                signinTab.click();
            }

            // Clear form
            this.signupForm.reset();

        } catch (error) {
            console.error('Sign up error:', error);
            this.isSigningUp = false; // Clear flag on error
            this.showError(errorDiv, this.getErrorMessage(error));
        } finally {
            this.setButtonLoading(submitBtn, false, 'Create Account');
        }
    }

    /**
     * Handle Google sign in
     */
    async handleGoogleSignIn() {
        try {
            // Set flag to prevent auth state listener from redirecting
            this.isSigningIn = true;

            await window.FirebaseAuthManager.signInWithGoogle();

            // Check if user has completed onboarding
            const hasCompletedOnboarding = await this.checkOnboardingStatus();

            // Clear the flag
            this.isSigningIn = false;

            if (hasCompletedOnboarding) {
                console.log('✅ User has completed onboarding, redirecting to app');
                this.redirectToApp();
            } else {
                console.log('⚠️ User has NOT completed onboarding, redirecting to onboarding page');
                this.redirectToOnboarding();
            }
        } catch (error) {
            console.error('Google sign in error:', error);
            this.isSigningIn = false; // Clear flag on error
            showToast('Google sign-in failed', 'error');
        }
    }

    /**
     * Handle forgot password
     */
    async handleForgotPassword() {
        const email = document.getElementById('signin-email').value.trim();

        if (!email) {
            showToast('Please enter your email address', 'warning');
            return;
        }

        try {
            await window.FirebaseAuthManager.sendPasswordReset(email);
            showToast('Password reset email sent! Check your inbox.', 'success');
        } catch (error) {
            console.error('Password reset error:', error);
            showToast('Failed to send reset email', 'error');
        }
    }

    /**
     * Show error message
     */
    showError(errorDiv, message) {
        if (errorDiv) {
            errorDiv.textContent = message;
            errorDiv.classList.add('show');
        }
    }

    /**
     * Hide error message
     */
    hideError(errorDiv) {
        if (errorDiv) {
            errorDiv.classList.remove('show');
        }
    }

    /**
     * Set button loading state
     */
    setButtonLoading(button, loading, text) {
        if (!button) return;

        button.disabled = loading;
        button.textContent = text;

        if (loading) {
            button.innerHTML = `
                <svg style="width: 18px; height: 18px; animation: spin 0.8s linear infinite;" viewBox="0 0 24 24">
                    <circle cx="12" cy="12" r="10" stroke="currentColor" stroke-width="3" fill="none" opacity="0.25"/>
                    <path d="M12 2a10 10 0 0 1 10 10" stroke="currentColor" stroke-width="3" fill="none"/>
                </svg>
                ${text}
            `;
        }
    }

    /**
     * Get user-friendly error message
     */
    getErrorMessage(error) {
        const errorMessages = {
            'auth/email-already-in-use': 'This email is already registered',
            'auth/invalid-email': 'Invalid email address',
            'auth/weak-password': 'Password is too weak',
            'auth/user-not-found': 'No account found with this email',
            'auth/wrong-password': 'Incorrect password',
            'auth/too-many-requests': 'Too many failed attempts. Try again later',
            'auth/network-request-failed': 'Network error. Check your connection'
        };

        return errorMessages[error.code] || 'Authentication failed. Please try again.';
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

            const user = firebase.auth().currentUser;
            if (user) {
                const uidFlag = localStorage.getItem(`onboarding_${user.uid}`);
                if (uidFlag === 'true') {
                    console.log('✅ UID-keyed onboarding flag found, skipping onboarding');
                    return true;
                }
            }

            if (!user) {
                console.log('❌ No user signed in, cannot check onboarding status');
                return false;
            }

            console.log('🔍 Checking onboarding status for user:', user.email);

            const db = window.firebaseDb;
            const userDoc = await retryWithBackoff(
                () => Promise.race([
                    db.collection('users').doc(user.uid).get(),
                    new Promise((_, reject) =>
                        setTimeout(() => reject(new Error('Onboarding check timeout')), 6000)
                    )
                ]),
                { maxRetries: 3, baseDelay: 1000, fallback: null }
            );
            if (!userDoc) {
                console.warn('⚠️ All retries failed for onboarding check');
                return false;
            }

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

                if (!hasCompleted) {
                    console.log('➡️ Redirecting to onboarding page...');
                } else {
                    console.log('➡️ Redirecting to main app...');
                    // Set UID-keyed flag so future checks skip Firestore on this device
                    localStorage.setItem(`onboarding_${user.uid}`, 'true');

                    // Populate local storage so index.html loads immediately with real user info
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
            return false;
        }
    }

    /**
     * Redirect to onboarding
     */
    redirectToOnboarding() {
        console.log('🔄 Redirecting to onboarding page...');
        showToast('Redirecting to complete your profile...', 'info');
        setTimeout(() => {
            window.location.href = 'onboarding.html';
        }, 1000);
    }

    /**
     * Redirect to main app
     */
    redirectToApp() {
        console.log('🔄 Redirecting to main app...');
        showToast('Welcome back!', 'success');
        setTimeout(() => {
            window.location.href = 'index.html';
        }, 1000);
    }
}

// Initialize auth page when DOM is loaded
document.addEventListener('DOMContentLoaded', () => {
    // Poll for actual Firebase readiness instead of a blind delay
    const initWhenReady = () => {
        if (window.firebase && window.firebaseAuth && window.firebaseDb) {
            window.AuthManager = new AuthPage();
        } else {
            setTimeout(initWhenReady, 50);
        }
    };
    initWhenReady();
});

// Add spin animation
const style = document.createElement('style');
style.textContent = `
    @keyframes spin {
        to { transform: rotate(360deg); }
    }
`;
document.head.appendChild(style);
