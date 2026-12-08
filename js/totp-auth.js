// ========================================
// TOTP-based Two-Factor Authentication
// RFC 6238 compliant, uses Web Crypto API (no third-party crypto)
// Compatible with Google Authenticator, Authy, 1Password, etc.
// ========================================

class TOTPAuth {
    constructor() {
        this.issuer = 'DearSkin';
        this.period = 30;   // seconds per code window
        this.digits = 6;
    }

    // ─── Base32 encode/decode (RFC 4648) ──────────────────────────────────

    _base32Encode(bytes) {
        const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
        let bits = '', output = '';
        for (const byte of bytes) bits += byte.toString(2).padStart(8, '0');
        for (let i = 0; i < bits.length; i += 5) {
            const chunk = bits.substring(i, i + 5).padEnd(5, '0');
            output += alphabet[parseInt(chunk, 2)];
        }
        return output;
    }

    _base32Decode(base32) {
        const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
        let bits = '';
        for (const char of base32.toUpperCase().replace(/=+$/, '')) {
            const val = alphabet.indexOf(char);
            if (val === -1) continue;
            bits += val.toString(2).padStart(5, '0');
        }
        const bytes = [];
        for (let i = 0; i + 8 <= bits.length; i += 8) {
            bytes.push(parseInt(bits.substring(i, i + 8), 2));
        }
        return new Uint8Array(bytes);
    }

    // ─── Secret generation ─────────────────────────────────────────────────

    generateSecret() {
        const randomBytes = new Uint8Array(20);
        crypto.getRandomValues(randomBytes);
        return this._base32Encode(randomBytes);
    }

    getOtpAuthUrl(secret, email) {
        const label = encodeURIComponent(`${this.issuer}:${email}`);
        const params = `secret=${secret}&issuer=${encodeURIComponent(this.issuer)}&algorithm=SHA1&digits=${this.digits}&period=${this.period}`;
        return `otpauth://totp/${label}?${params}`;
    }

    // ─── TOTP code generation (HMAC-SHA1 via Web Crypto API) ──────────────

    async _hmacSha1(keyBytes, msgBytes) {
        const key = await crypto.subtle.importKey(
            'raw', keyBytes, { name: 'HMAC', hash: 'SHA-1' }, false, ['sign']
        );
        const signature = await crypto.subtle.sign('HMAC', key, msgBytes);
        return new Uint8Array(signature);
    }

    _counterToBytes(counter) {
        const bytes = new Uint8Array(8);
        for (let i = 7; i >= 0; i--) {
            bytes[i] = counter & 0xff;
            counter = Math.floor(counter / 256);
        }
        return bytes;
    }

    async _generateCode(secret, counter) {
        const keyBytes = this._base32Decode(secret);
        const counterBytes = this._counterToBytes(counter);
        const hmac = await this._hmacSha1(keyBytes, counterBytes);

        const offset = hmac[hmac.length - 1] & 0x0f;
        const binCode = ((hmac[offset] & 0x7f) << 24) |
                         ((hmac[offset + 1] & 0xff) << 16) |
                         ((hmac[offset + 2] & 0xff) << 8) |
                         (hmac[offset + 3] & 0xff);

        return (binCode % Math.pow(10, this.digits)).toString().padStart(this.digits, '0');
    }

    async getCurrentCode(secret) {
        const counter = Math.floor(Date.now() / 1000 / this.period);
        return this._generateCode(secret, counter);
    }

    /**
     * Verify a user-entered code, allowing ±1 time window for clock drift.
     */
    async verifyCode(secret, userCode) {
        const counter = Math.floor(Date.now() / 1000 / this.period);
        for (const offset of [0, -1, 1]) {
            const code = await this._generateCode(secret, counter + offset);
            if (code === userCode.trim()) return true;
        }
        return false;
    }

    // ─── Firestore persistence ─────────────────────────────────────────────

    async saveSecret(userId, secret) {
        const db = window.firebaseDb;
        await db.collection('users').doc(userId).set({
            twoFactor: { enabled: true, secret, enrolledAt: new Date().toISOString() }
        }, { merge: true });
    }

    async getSecret(userId) {
        const db = window.firebaseDb;
        // Timeout + retry so a slow/offline Firestore read never blocks sign-in
        const doc = await retryWithBackoff(
            () => Promise.race([
                db.collection('users').doc(userId).get(),
                new Promise((_, reject) => setTimeout(() => reject(new Error('2FA check timeout')), 6000))
            ]),
            { maxRetries: 2, baseDelay: 1000, fallback: null }
        );
        if (!doc || !doc.exists) return null;
        const data = doc.data();
        return data.twoFactor?.enabled ? data.twoFactor.secret : null;
    }

    async disable(userId) {
        const db = window.firebaseDb;
        await db.collection('users').doc(userId).set({
            twoFactor: { enabled: false, secret: null }
        }, { merge: true });
    }

    async isEnabledForUser(userId) {
        const secret = await this.getSecret(userId);
        return !!secret;
    }

    // ─── UI: Setup modal (QR code + verify) ────────────────────────────────

    async showSetupModal(userId, email) {
        const secret = this.generateSecret();
        const otpUrl = this.getOtpAuthUrl(secret, email);

        return new Promise((resolve) => {
            const overlay = document.createElement('div');
            overlay.className = 'modal-overlay';
            overlay.id = 'totpSetupModal';
            overlay.style.zIndex = '9999';

            overlay.innerHTML = `
                <div class="modal" style="max-width: 360px; text-align: center; padding: 28px 24px; border-radius: 24px;">
                    <h3 class="modal-title" style="margin-bottom: 6px; font-size: 1.25rem; font-weight: 700; color: var(--color-text);">Set Up 2FA</h3>
                    <p style="color: var(--color-text-muted); margin-bottom: 16px; font-size: 0.85rem; line-height: 1.4;">Scan with Google Authenticator, Authy, or any TOTP app.</p>
                    <div id="totpQrContainer" style="display: flex; justify-content: center; margin-bottom: 16px; background: #fff; padding: 12px; border-radius: 12px;"></div>
                    <p style="color: var(--color-text-muted); font-size: 0.7rem; word-break: break-all; margin-bottom: 12px; font-family: monospace;">${secret}</p>
                    <button type="button" id="totpDevCodeBtn" style="background: var(--color-background); border: 1px dashed var(--color-border); border-radius: 10px; padding: 8px 12px; margin-bottom: 16px; width: 100%; cursor: pointer; font-family: monospace; font-size: 1rem; letter-spacing: 3px; color: var(--color-primary);">
                        <span style="font-family: var(--font-base, inherit); letter-spacing: normal; font-size: 0.65rem; color: var(--color-text-muted); display: block; margin-bottom: 2px;">No authenticator app handy? Tap to autofill current code (testing)</span>
                        <span id="totpDevCodeValue">------</span>
                    </button>
                    <input type="text" id="totpVerifyInput" placeholder="Enter 6-digit code" maxlength="6" inputmode="numeric"
                        style="width: 100%; padding: 12px; border-radius: 10px; border: 1px solid var(--color-border); background: var(--color-background); color: var(--color-text); font-size: 1.1rem; text-align: center; letter-spacing: 4px; box-sizing: border-box; margin-bottom: 8px;" />
                    <div id="totpVerifyError" style="color: var(--color-error); font-size: 0.8rem; margin-bottom: 16px; display: none;">Incorrect code, try again</div>
                    <div style="display: flex; gap: 10px;">
                        <button class="btn btn-secondary" id="btnCancelTotp" style="flex: 1; padding: 12px; border-radius: 12px; background: transparent; border: 1px solid var(--color-border); font-weight: 600; color: var(--color-text-muted);">Cancel</button>
                        <button class="btn btn-primary" id="btnConfirmTotp" style="flex: 1; padding: 12px; border-radius: 12px; font-weight: 600;">Confirm</button>
                    </div>
                </div>
            `;

            document.body.appendChild(overlay);
            overlay.offsetHeight;
            overlay.classList.add('active');

            // Render QR code (qrcode.js loaded via CDN in index.html)
            if (window.QRCode) {
                new QRCode(overlay.querySelector('#totpQrContainer'), {
                    text: otpUrl, width: 180, height: 180
                });
            }

            // Live-refreshing dev code so this can be tested in the simulator
            // without a separate phone/authenticator app to scan the QR code.
            const devCodeEl = overlay.querySelector('#totpDevCodeValue');
            const refreshDevCode = async () => {
                if (!devCodeEl.isConnected) return;
                devCodeEl.textContent = await this.getCurrentCode(secret);
            };
            refreshDevCode();
            const devCodeInterval = setInterval(refreshDevCode, 1000);

            const cleanup = (success) => {
                clearInterval(devCodeInterval);
                overlay.classList.remove('active');
                setTimeout(() => overlay.remove(), 300);
                resolve(success);
            };

            overlay.querySelector('#totpDevCodeBtn').onclick = () => {
                overlay.querySelector('#totpVerifyInput').value = devCodeEl.textContent;
            };

            overlay.querySelector('#btnCancelTotp').onclick = () => cleanup(false);

            overlay.querySelector('#btnConfirmTotp').onclick = async () => {
                const code = overlay.querySelector('#totpVerifyInput').value;
                const errorEl = overlay.querySelector('#totpVerifyError');
                const valid = await this.verifyCode(secret, code);
                if (valid) {
                    await this.saveSecret(userId, secret);
                    cleanup(true);
                } else {
                    errorEl.style.display = 'block';
                }
            };
        });
    }

    // ─── UI: Sign-in verification modal ────────────────────────────────────
    // Resolves true on successful verification, false if the user cancels.
    // Verification happens inside the modal so it can stay open and show
    // an inline error on a wrong code instead of closing/reopening.

    async promptForCode(secret) {
        return new Promise((resolve) => {
            const overlay = document.createElement('div');
            overlay.className = 'modal-overlay';
            overlay.id = 'totpVerifyModal';
            overlay.style.zIndex = '9999';

            overlay.innerHTML = `
                <div class="modal" style="max-width: 340px; text-align: center; padding: 32px 24px; border-radius: 24px;">
                    <div style="margin-bottom: 16px; color: var(--color-primary);">
                        <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>
                    </div>
                    <h3 class="modal-title" style="margin-bottom: 6px; font-size: 1.25rem; font-weight: 700; color: var(--color-text);">Two-Factor Verification</h3>
                    <p style="color: var(--color-text-muted); margin-bottom: 20px; font-size: 0.85rem;">Enter the 6-digit code from your authenticator app.</p>
                    <input type="text" id="totpCodeInput" placeholder="000000" maxlength="6" inputmode="numeric"
                        style="width: 100%; padding: 12px; border-radius: 10px; border: 1px solid var(--color-border); background: var(--color-background); color: var(--color-text); font-size: 1.3rem; text-align: center; letter-spacing: 6px; box-sizing: border-box; margin-bottom: 8px;" />
                    <div id="totpCodeError" style="color: var(--color-error); font-size: 0.8rem; margin-bottom: 16px; display: none;">Incorrect code</div>
                    <button type="button" id="totpDevCodeBtn2" style="background: var(--color-background); border: 1px dashed var(--color-border); border-radius: 10px; padding: 8px 12px; margin-bottom: 16px; width: 100%; cursor: pointer; font-family: monospace; font-size: 0.95rem; letter-spacing: 3px; color: var(--color-primary);">
                        <span style="font-family: var(--font-base, inherit); letter-spacing: normal; font-size: 0.65rem; color: var(--color-text-muted); display: block; margin-bottom: 2px;">No authenticator app handy? Tap to autofill (testing)</span>
                        <span id="totpDevCodeValue2">------</span>
                    </button>
                    <div style="display: flex; gap: 10px;">
                        <button class="btn btn-secondary" id="btnCancelTotpVerify" style="flex: 1; padding: 12px; border-radius: 12px; background: transparent; border: 1px solid var(--color-border); font-weight: 600; color: var(--color-text-muted);">Cancel</button>
                        <button class="btn btn-primary" id="btnSubmitTotp" style="flex: 1; padding: 12px; border-radius: 12px; font-weight: 600;">Verify</button>
                    </div>
                </div>
            `;

            document.body.appendChild(overlay);
            overlay.offsetHeight;
            overlay.classList.add('active');

            const input = overlay.querySelector('#totpCodeInput');
            const errorEl = overlay.querySelector('#totpCodeError');
            input.focus();

            // Live-refreshing dev code so this can be tested in the simulator
            // without a separate phone/authenticator app holding the live code.
            const devCodeEl = overlay.querySelector('#totpDevCodeValue2');
            const refreshDevCode = async () => {
                if (!devCodeEl.isConnected) return;
                devCodeEl.textContent = await this.getCurrentCode(secret);
            };
            refreshDevCode();
            const devCodeInterval = setInterval(refreshDevCode, 1000);

            overlay.querySelector('#totpDevCodeBtn2').onclick = () => {
                input.value = devCodeEl.textContent;
            };

            const cleanup = (success) => {
                clearInterval(devCodeInterval);
                overlay.classList.remove('active');
                setTimeout(() => overlay.remove(), 300);
                resolve(success);
            };

            const attemptVerify = async () => {
                const code = input.value.trim();
                if (code.length !== 6) return;
                const valid = await this.verifyCode(secret, code);
                if (valid) {
                    cleanup(true);
                } else {
                    errorEl.style.display = 'block';
                    input.value = '';
                    input.focus();
                }
            };

            overlay.querySelector('#btnCancelTotpVerify').onclick = () => cleanup(false);
            overlay.querySelector('#btnSubmitTotp').onclick = attemptVerify;
            input.onkeydown = (e) => { if (e.key === 'Enter') attemptVerify(); };
        });
    }
}

window.TOTPAuth = new TOTPAuth();
