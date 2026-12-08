// ========================================
// Biometric Authentication Module
// Uses @aparajita/capacitor-biometric-auth (SPM-compatible)
//
// Design: Firebase Auth already persists the user's session locally
// between app launches (no explicit sign-out = still logged in). So
// biometrics here act as a GATE on that already-active session, not
// as a credential store. No password ever touches the Keychain.
// ========================================

class BiometricAuth {
    constructor() {
        this.enabledKey = 'dearskin_biometric_enabled';
        this.promptedKey = 'dearskin_biometric_prompted';
    }

    _getPlugin() {
        // Native bridge registers this plugin under its Swift jsName,
        // which is "BiometricAuthNative" — not "BiometricAuth".
        return window.Capacitor?.Plugins?.BiometricAuthNative || null;
    }

    /**
     * Check if device supports biometrics
     */
    async isAvailable() {
        try {
            const plugin = this._getPlugin();
            if (!plugin) {
                console.log('ℹ️ BiometricAuthNative plugin not available in this environment');
                return false;
            }
            const result = await Promise.race([
                plugin.checkBiometry(),
                new Promise((_, reject) => setTimeout(() => reject(new Error('Biometric check timeout')), 3000))
            ]);
            return !!result.isAvailable;
        } catch (error) {
            console.warn('⚠️ Error checking biometric availability:', error);
            return false;
        }
    }

    /**
     * Run the Face ID / Touch ID prompt. Resolves true if the user passed,
     * false if they cancelled, failed, or the plugin isn't available.
     */
    async authenticate() {
        try {
            const plugin = this._getPlugin();
            if (!plugin) return false;

            // The native plugin method is "internalAuthenticate" — the friendly
            // "authenticate" name only exists in the npm package's JS wrapper
            // class, which isn't loaded here (no bundler). Calling the native
            // method directly resolves/rejects exactly the same way.
            await Promise.race([
                plugin.internalAuthenticate({
                    reason: 'Sign in to DearSkin',
                    cancelTitle: 'Use Password',
                    iosFallbackTitle: 'Use Passcode',
                    allowDeviceCredential: true
                }),
                new Promise((_, reject) => setTimeout(() => reject(new Error('Biometric verify timeout')), 10000))
            ]);
            return true;
        } catch (error) {
            console.warn('⚠️ Biometric authentication failed or cancelled:', error.message);
            return false;
        }
    }

    /**
     * Mark biometric lock as enabled for this device (no secrets stored).
     */
    enable() {
        localStorage.setItem(this.enabledKey, 'true');
    }

    /**
     * Disable biometric lock for this device.
     */
    disable() {
        localStorage.removeItem(this.enabledKey);
        localStorage.removeItem(this.promptedKey);
    }

    isEnabled() {
        return localStorage.getItem(this.enabledKey) === 'true';
    }

    /**
     * Ask user if they want to enable biometrics (shown after first successful login)
     */
    async promptToEnable() {
        try {
            if (localStorage.getItem(this.promptedKey) === 'true') return;
            if (!await this.isAvailable()) return;

            localStorage.setItem(this.promptedKey, 'true');

            return new Promise((resolve) => {
                const overlay = document.createElement('div');
                overlay.className = 'modal-overlay';
                overlay.id = 'biometricPromptModal';
                overlay.style.zIndex = '9999';

                overlay.innerHTML = `
                    <div class="modal" style="max-width: 340px; text-align: center; padding: 32px 24px; border-radius: 24px;">
                        <div style="margin-bottom: 20px; color: var(--color-primary);">
                            <svg width="64" height="64" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
                                <rect x="3" y="3" width="18" height="18" rx="2" ry="2"></rect>
                                <path d="M9 10V9"></path>
                                <path d="M15 10V9"></path>
                                <path d="M8 14s1.5 2 4 2 4-2 4-2"></path>
                                <path d="M12 9v4"></path>
                            </svg>
                        </div>
                        <h3 class="modal-title" style="margin-bottom: 8px; font-size: 1.35rem; font-weight: 700; text-align: center; color: var(--color-text);">Enable Face ID?</h3>
                        <p style="color: var(--color-text-muted); margin-bottom: 24px; font-size: 0.9rem; line-height: 1.4;">Sign in instantly next time.</p>
                        <div style="display: flex; flex-direction: column; gap: 10px; width: 100%;">
                            <button class="btn btn-primary" id="btnEnableBiometrics" style="width: 100%; padding: 12px; border-radius: 12px; font-weight: 600;">Enable</button>
                            <button class="btn btn-secondary" id="btnCancelBiometrics" style="width: 100%; padding: 12px; border-radius: 12px; background: transparent; border: 1px solid var(--color-border); font-weight: 600; color: var(--color-text-muted);">Not now</button>
                        </div>
                    </div>
                `;

                const cleanup = (enable) => {
                    overlay.classList.remove('active');
                    setTimeout(() => overlay.remove(), 300);
                    resolve(enable);
                };

                document.body.appendChild(overlay);
                overlay.offsetHeight;
                overlay.classList.add('active');

                overlay.querySelector('#btnEnableBiometrics').onclick = () => {
                    this.enable();
                    if (window.showToast) window.showToast('Face ID enabled!', 'success');
                    cleanup(true);
                };

                overlay.querySelector('#btnCancelBiometrics').onclick = () => cleanup(false);
            });
        } catch (error) {
            console.error('⚠️ Error in promptToEnable:', error);
        }
    }
}

window.BiometricAuth = new BiometricAuth();
