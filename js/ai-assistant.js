/**
 * DearSkin AI Assistant
 * Powers 4 features triggered from the AI brain icon:
 *   1. Chat  — conversational follow-up on any insight
 *   2. Summary — weekly/monthly skin narrative
 *   3. Products — product concern reasoning + alternatives
 *   4. Alerts — multi-signal predictive scoring
 */

class AIAssistant {
    constructor() {
        this.chatHistory = [];   // [{role, content}]
        this.activeTab = 'chat';
        this.pendingContext = null; // insight passed from "Ask AI" button
        this._init();
    }

    // ─── Data ────────────────────────────────────────────────────────────────

    _getUserData() {
        const profile   = StorageManager.load('userProfile', {});
        const skinLogs  = StorageManager.load('skinLogs', []);
        const routines  = StorageManager.load('routines', { morning: [], evening: [] });
        const morningH  = StorageManager.load('morningHistory', []);
        const eveningH  = StorageManager.load('eveningHistory', []);

        // Last 7 days routine completion
        const last7 = [];
        for (let i = 0; i < 7; i++) {
            const d = new Date(); d.setDate(d.getDate() - i);
            const key = d.toISOString().split('T')[0];
            const s = StorageManager.load(`routines_${key}`, { morning: false, evening: false });
            last7.push({ date: key, morning: s.morning, evening: s.evening });
        }

        // Last 10 skin log entries
        const recentLogs = [...skinLogs]
            .sort((a, b) => new Date(b.date) - new Date(a.date))
            .slice(0, 10)
            .map(l => ({ date: l.date, note: l.note || l.text || '', mood: l.mood, rating: l.rating }));

        // Active products (from IndexedDB via window if available)
        const products = (window._cachedProducts || []).map(p => ({
            name: p.name, category: p.category, ingredients: p.ingredients
        }));

        // Current insights on screen
        const insights = (window._currentInsights || []).map(i => `${i.title}: ${i.description}`);

        return {
            name: profile.name || 'User',
            skinType: profile.skinType || 'unknown',
            concerns: (profile.concerns || []).join(', ') || 'none listed',
            goals: (profile.goals || []).join(', ') || 'none listed',
            morningRoutineCount: (routines.morning || []).length,
            eveningRoutineCount: (routines.evening || []).length,
            last7DaysRoutine: last7,
            recentSkinLogs: recentLogs,
            products,
            currentInsights: insights
        };
    }

    _systemPrompt(data) {
        const routineSummary = data.last7DaysRoutine
            .map(d => `  ${d.date}: AM=${d.morning ? '✓' : '✗'} PM=${d.evening ? '✓' : '✗'}`)
            .join('\n');
        const logSummary = data.recentSkinLogs
            .map(l => `  ${l.date}: "${l.note}" (mood: ${l.mood || 'N/A'}, rating: ${l.rating || 'N/A'})`)
            .join('\n') || '  No recent entries.';

        return `You are an expert AI skin coach inside the DearSkin app. Be concise, warm, and evidence-based.

USER PROFILE:
- Name: ${data.name}
- Skin type: ${data.skinType}
- Concerns: ${data.concerns}
- Goals: ${data.goals}
- Morning products: ${data.morningRoutineCount}, Evening products: ${data.eveningRoutineCount}

ROUTINE LAST 7 DAYS:
${routineSummary}

RECENT SKIN LOG NOTES:
${logSummary}

ACTIVE PRODUCTS:
${data.products.length ? data.products.map(p => `  - ${p.name} (${p.category})`).join('\n') : '  None.'}

TODAY'S INSIGHTS ON SCREEN:
${data.currentInsights.length ? data.currentInsights.map(i => `  • ${i}`).join('\n') : '  None.'}

Always give actionable advice. Keep responses under 150 words unless a summary is requested.`;
    }

    // ─── API (Groq — 100% free, no credit card, 14,400 req/day) ─────────────

    _getApiKey() {
        // Developer-embedded key — users never need to configure anything.
        // Override with localStorage key if set (allows developer to swap key without rebuild).
        // The key lives in js/app-secrets.js (git-ignored), never in this file.
        const EMBEDDED_KEY = (window.DEARSKIN_SECRETS && window.DEARSKIN_SECRETS.groqApiKey) || 'YOUR_GROQ_KEY_HERE';
        return localStorage.getItem('dearskin_ai_key') || EMBEDDED_KEY;
    }

    async _callClaude(messages, maxTokens = 512) {
        const key = this._getApiKey();
        if (!key || key === 'YOUR_GROQ_KEY_HERE') throw new Error('NO_KEY');

        const data = this._getUserData();

        const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${key}`
            },
            body: JSON.stringify({
                model: 'llama-3.3-70b-versatile',
                max_tokens: maxTokens,
                temperature: 0.7,
                messages: [
                    { role: 'system', content: this._systemPrompt(data) },
                    ...messages
                ]
            })
        });

        if (!res.ok) {
            const err = await res.json().catch(() => ({}));
            throw new Error(err.error?.message || `API error ${res.status}`);
        }
        const json = await res.json();
        return json.choices?.[0]?.message?.content || 'No response received.';
    }

    // ─── Feature 1: Chat ─────────────────────────────────────────────────────

    async sendChat(userMessage) {
        this.chatHistory.push({ role: 'user', content: userMessage });
        this._appendChatBubble('user', userMessage);
        this._setInputState(true);

        const thinkingEl = this._appendThinking();
        try {
            const reply = await this._callClaude([...this.chatHistory]);
            this.chatHistory.push({ role: 'assistant', content: reply });
            thinkingEl.remove();
            this._appendChatBubble('assistant', reply);
        } catch (e) {
            thinkingEl.remove();
            this._appendChatBubble('assistant', `⚠️ ${e.message === 'NO_KEY' ? 'Please add your API key in Settings.' : e.message}`);
        } finally {
            this._setInputState(false);
        }
    }

    // ─── Feature 2: Weekly Summary ───────────────────────────────────────────

    async generateWeeklySummary(period = 'week') {
        const content = document.getElementById('aiContent-summary');
        if (!content) return;
        content.innerHTML = `<div class="ai-loading"><div class="ai-spinner"></div><p>Generating your ${period}ly summary…</p></div>`;

        try {
            const prompt = `Write a personal skin health narrative summary for the past ${period === 'week' ? '7 days' : '30 days'} based on my routine completion, skin log notes, and current insights. Include: key patterns observed, best/worst days and why, top recommendation for next ${period}. Format with clear sections using **bold** headings.`;
            const reply = await this._callClaude([{ role: 'user', content: prompt }], 600);
            content.innerHTML = `<div class="ai-summary-card">${this._parseMarkdown(reply)}</div>
            <button class="ai-regen-btn" onclick="window.AIAssistant.generateWeeklySummary('${period}')">↻ Regenerate</button>`;
        } catch (e) {
            content.innerHTML = `<div class="ai-error">${e.message === 'NO_KEY' ? '🔑 Tap the key icon above to add your free Google AI key.' : '⚠️ ' + e.message}</div>`;
        }
    }

    // ─── Feature 3: Product Advice ───────────────────────────────────────────

    async generateProductAdvice() {
        const content = document.getElementById('aiContent-products');
        if (!content) return;
        content.innerHTML = `<div class="ai-loading"><div class="ai-spinner"></div><p>Analysing your products…</p></div>`;

        try {
            const data = this._getUserData();
            const productList = data.products.map(p =>
                `${p.name} (${p.category})${p.ingredients ? ': ' + p.ingredients.slice(0, 80) : ''}`
            ).join('\n') || 'No products in shelf.';

            const prompt = `Based on my skin type (${data.skinType}), concerns (${data.concerns}), recent skin log notes, and current insights, analyse my current products:\n\n${productList}\n\nFor each concern flagged in my insights:\n1. Identify which product(s) may be contributing\n2. Explain why\n3. Suggest what to do (continue / patch test / replace)\nBe specific and use **bold** for product names.`;
            const reply = await this._callClaude([{ role: 'user', content: prompt }], 700);
            content.innerHTML = `<div class="ai-summary-card">${this._parseMarkdown(reply)}</div>
            <button class="ai-regen-btn" onclick="window.AIAssistant.generateProductAdvice()">↻ Refresh</button>`;
        } catch (e) {
            content.innerHTML = `<div class="ai-error">${e.message === 'NO_KEY' ? '🔑 Tap the key icon above to add your free Google AI key.' : '⚠️ ' + e.message}</div>`;
        }
    }

    // ─── Feature 4: Smart Alerts ─────────────────────────────────────────────

    async generateSmartAlerts() {
        const content = document.getElementById('aiContent-alerts');
        if (!content) return;
        content.innerHTML = `<div class="ai-loading"><div class="ai-spinner"></div><p>Running multi-signal analysis…</p></div>`;

        try {
            const data = this._getUserData();
            const missedDays = data.last7DaysRoutine.filter(d => !d.morning || !d.evening).length;
            const negativeLogs = data.recentSkinLogs.filter(l =>
                /irritat|break|worse|dry|flak|sting|itch|red/i.test(l.note)
            ).length;

            const prompt = `Using ALL signals below, generate 2-4 predictive skin health alerts with a risk level (Low/Medium/High) and a confidence score (0-100%). Each alert must combine multiple signals, not just one factor.

SIGNALS:
- Routine gaps last 7 days: ${missedDays}/7 sessions missed
- Negative skin log entries (last 10): ${negativeLogs}
- Skin type: ${data.skinType}
- Concerns: ${data.concerns}
- Active products: ${data.products.length}
- Today's rule-based insights: ${data.currentInsights.join('; ') || 'None'}

Format each alert as:
**[Alert Title]** — Risk: High/Medium/Low | Confidence: XX%
One sentence explanation combining the signals.
Recommended action.`;

            const reply = await this._callClaude([{ role: 'user', content: prompt }], 600);
            content.innerHTML = `<div class="ai-summary-card">${this._parseMarkdown(reply)}</div>
            <button class="ai-regen-btn" onclick="window.AIAssistant.generateSmartAlerts()">↻ Re-analyze</button>`;
        } catch (e) {
            content.innerHTML = `<div class="ai-error">${e.message === 'NO_KEY' ? '🔑 Tap the key icon above to add your free Google AI key.' : '⚠️ ' + e.message}</div>`;
        }
    }

    // ─── UI ──────────────────────────────────────────────────────────────────

    _init() {
        document.addEventListener('DOMContentLoaded', () => {
            this._injectPanel();
            this._bindBrainIcons();
        });
    }

    _injectPanel() {
        const panel = document.createElement('div');
        panel.id = 'aiAssistantPanel';
        panel.className = 'ai-panel';
        panel.innerHTML = `
            <div class="ai-panel-inner">
                <div class="ai-panel-header">
                    <div class="ai-panel-title">
                        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M9.5 2A2.5 2.5 0 0 1 12 4.5v15a2.5 2.5 0 0 1-4.96-.46 2.5 2.5 0 0 1-2.96-3.08 3 3 0 0 1-.34-5.58 2.5 2.5 0 0 1 1.32-4.24 2.5 2.5 0 0 1 1.98-3A2.5 2.5 0 0 1 9.5 2Z"/><path d="M14.5 2A2.5 2.5 0 0 0 12 4.5v15a2.5 2.5 0 0 0 4.96-.46 2.5 2.5 0 0 0 2.96-3.08 3 3 0 0 0 .34-5.58 2.5 2.5 0 0 0-1.32-4.24 2.5 2.5 0 0 0-1.98-3A2.5 2.5 0 0 0 14.5 2Z"/></svg>
                        <span>AI Skin Assistant</span>
                    </div>
                    <button class="ai-close-btn" id="aiPanelClose">&times;</button>
                </div>

                <!-- Tabs -->
                <div class="ai-tabs">
                    <button class="ai-tab active" data-tab="chat">💬 Chat</button>
                    <button class="ai-tab" data-tab="summary">📅 Summary</button>
                    <button class="ai-tab" data-tab="products">🧴 Products</button>
                    <button class="ai-tab" data-tab="alerts">⚡ Alerts</button>
                </div>

                <!-- Tab content -->
                <div class="ai-tab-body">
                    <!-- Chat -->
                    <div class="ai-tab-pane active" id="aiPane-chat">
                        <div class="ai-chat-messages" id="aiChatMessages"></div>
                        <div class="ai-chat-input-row">
                            <input type="text" id="aiChatInput" placeholder="Ask anything about your skin…" />
                            <button id="aiChatSend">
                                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><line x1="22" y1="2" x2="11" y2="13"/><polygon points="22 2 15 22 11 13 2 9 22 2"/></svg>
                            </button>
                        </div>
                    </div>

                    <!-- Summary -->
                    <div class="ai-tab-pane" id="aiPane-summary">
                        <div class="ai-period-row">
                            <button class="ai-period-btn active" data-period="week">This Week</button>
                            <button class="ai-period-btn" data-period="month">This Month</button>
                        </div>
                        <div id="aiContent-summary" class="ai-pane-content"></div>
                    </div>

                    <!-- Products -->
                    <div class="ai-tab-pane" id="aiPane-products">
                        <div id="aiContent-products" class="ai-pane-content"></div>
                    </div>

                    <!-- Alerts -->
                    <div class="ai-tab-pane" id="aiPane-alerts">
                        <div id="aiContent-alerts" class="ai-pane-content"></div>
                    </div>
                </div>
            </div>
        `;
        document.body.appendChild(panel);

        // Backdrop
        const backdrop = document.createElement('div');
        backdrop.id = 'aiPanelBackdrop';
        backdrop.className = 'ai-panel-backdrop';
        backdrop.addEventListener('click', () => this.close());
        document.body.appendChild(backdrop);

        this._bindPanelEvents();
    }

    _bindPanelEvents() {
        // Close
        document.getElementById('aiPanelClose').addEventListener('click', () => this.close());

        // Clear any stale manually-entered key so embedded key always wins
        localStorage.removeItem('dearskin_ai_key');

        // Tabs
        document.querySelectorAll('.ai-tab').forEach(btn => {
            btn.addEventListener('click', () => this._switchTab(btn.dataset.tab));
        });

        // Period buttons (Summary tab)
        document.querySelectorAll('.ai-period-btn').forEach(btn => {
            btn.addEventListener('click', () => {
                document.querySelectorAll('.ai-period-btn').forEach(b => b.classList.remove('active'));
                btn.classList.add('active');
                this.generateWeeklySummary(btn.dataset.period);
            });
        });

        // Chat send
        const chatInput = document.getElementById('aiChatInput');
        const chatSend = document.getElementById('aiChatSend');
        const sendMsg = () => {
            const msg = chatInput.value.trim();
            if (msg) { chatInput.value = ''; this.sendChat(msg); }
        };
        chatSend.addEventListener('click', sendMsg);
        chatInput.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendMsg(); } });
    }

    _bindBrainIcons() {
        // Make both brain icon badges clickable
        document.querySelectorAll('.insights-ai-badge').forEach(el => {
            el.style.pointerEvents = 'auto';
            el.style.cursor = 'pointer';
            el.addEventListener('click', () => this.open('chat'));
        });
    }

    open(tab = 'chat', insightContext = null) {
        document.getElementById('aiAssistantPanel').classList.add('active');
        document.getElementById('aiPanelBackdrop').classList.add('active');
        this._switchTab(tab);

        // If triggered from an "Ask AI" button on an insight card
        if (insightContext) {
            this._switchTab('chat');
            const msg = `Why is this happening and what should I do?\n\nInsight: ${insightContext}`;
            setTimeout(() => {
                document.getElementById('aiChatInput').value = msg;
            }, 100);
        }
    }

    close() {
        document.getElementById('aiAssistantPanel').classList.remove('active');
        document.getElementById('aiPanelBackdrop').classList.remove('active');
    }

    _switchTab(tab) {
        this.activeTab = tab;
        document.querySelectorAll('.ai-tab').forEach(b => b.classList.toggle('active', b.dataset.tab === tab));
        document.querySelectorAll('.ai-tab-pane').forEach(p => p.classList.toggle('active', p.id === `aiPane-${tab}`));

        // Auto-load non-chat tabs on first visit
        const contentEl = document.getElementById(`aiContent-${tab}`);
        if (contentEl && !contentEl.innerHTML.trim()) {
            if (tab === 'summary') this.generateWeeklySummary('week');
            if (tab === 'products') this.generateProductAdvice();
            if (tab === 'alerts') this.generateSmartAlerts();
        }
    }

    // ─── Chat UI helpers ─────────────────────────────────────────────────────

    _appendChatBubble(role, text) {
        const el = document.createElement('div');
        el.className = `ai-bubble ai-bubble-${role}`;
        el.innerHTML = this._parseMarkdown(text);
        const container = document.getElementById('aiChatMessages');
        container.appendChild(el);
        container.scrollTop = container.scrollHeight;
        return el;
    }

    _appendThinking() {
        return this._appendChatBubble('assistant', '<span class="ai-dots"><span>.</span><span>.</span><span>.</span></span>');
    }

    _setInputState(disabled) {
        const input = document.getElementById('aiChatInput');
        const btn = document.getElementById('aiChatSend');
        input.disabled = disabled;
        btn.disabled = disabled;
    }

    _parseMarkdown(text) {
        return text
            .replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>')
            .replace(/\*(.*?)\*/g, '<em>$1</em>')
            .replace(/\n\n/g, '</p><p>')
            .replace(/\n/g, '<br>')
            .replace(/^(.*)$/, '<p>$1</p>');
    }
}

// Expose globally
window.AIAssistant = new AIAssistant();
