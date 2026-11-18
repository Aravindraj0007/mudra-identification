/**
 * StarLight AI Tutor - Floating Chat Widget
 * UI only. The Gemini agent loop and API key live in the Electron main process
 * (electron/tutor); this widget talks to it through window.electronAPI.tutor.
 * Conversation history is kept in the main process, so it survives page changes.
 */

(function () {
    const tutorApi = window.electronAPI && window.electronAPI.tutor;
    const scriptSrc = document.currentScript ? document.currentScript.src : window.location.href;
    const avatarSrc = new URL('../assets/images/no-bg/Mayura_no_bg.png', scriptSrc).href;

    const ERROR_MESSAGES = {
        NO_API_KEY: 'Add your Gemini API key in settings (gear icon) to start chatting.',
        INVALID_API_KEY: 'The Gemini API key was rejected. Please check it in settings.',
        RATE_LIMITED: 'Too many requests. Please wait a moment and try again.',
        NETWORK_ERROR: 'Network error. Please check your internet connection.',
        EMPTY_RESPONSE: 'I received an empty response. Please try rephrasing your question.',
        BLOCKED: 'I cannot answer that one. Please ask something else about Bharatanatyam.',
        BUSY: 'Still thinking about your last message...',
        MESSAGE_TOO_LONG: 'That message is too long. Please keep it under 2000 characters.',
        DEFAULT: 'Something went wrong. Please try again.',
    };

    const TOOL_LABELS = {
        lookup_mudra: 'looked up mudra',
        compare_mudras: 'compared mudras',
        get_user_progress: 'checked your progress',
        update_profile: 'remembered about you',
        plan_practice: 'planned your week',
        review_plan: 'updated your plan',
        get_today_session: "checked today's plan",
        start_detection: 'opening practice',
        get_live_feedback: 'watched your hand',
        start_quiz: 'opening quiz',
        save_session_notes: 'saved notes',
    };

    const widgetHTML = `
        <div id="chat-widget-container">
            <div id="chat-window" class="chat-window hidden">
                <div class="chat-header">
                    <div class="chat-header-bg"></div>
                    <div class="chat-title">
                        <div class="chat-avatar">
                            <img src="${avatarSrc}" alt="Guru" onerror="this.onerror=null; this.parentNode.innerHTML='<span></span>'">
                        </div>
                        <div class="chat-identity">
                            <h4>StarLight AI Tutor</h4>
                            <span class="status-indicator"><span class="status-dot"></span> <span id="chat-status-text">Online</span></span>
                        </div>
                    </div>
                    <div class="chat-header-actions">
                        <button id="chat-settings-btn" aria-label="Tutor settings" title="Settings">
                            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"></circle><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"></path></svg>
                        </button>
                        <button id="chat-close-btn" aria-label="Close Chat">
                            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>
                        </button>
                    </div>
                </div>

                <div id="chat-settings" class="chat-settings hidden">
                    <label for="chat-api-key">Gemini API key</label>
                    <div class="chat-settings-row">
                        <input type="password" id="chat-api-key" placeholder="Paste your key" autocomplete="off">
                        <button id="chat-key-save" type="button">Save</button>
                        <button id="chat-key-remove" type="button">Remove</button>
                    </div>
                    <p id="chat-key-status" class="chat-settings-status"></p>
                    <label class="chat-settings-toggle"><input id="chat-coach-toggle" type="checkbox"> Live coach tips while practising</label>
                    <button id="chat-reset" type="button" class="chat-link-btn">Start a new conversation</button>
                    <a id="chat-insights-link" class="chat-link-btn" href="#">Agent insights (traces, latency, coach results)</a>
                </div>

                <div id="chat-messages" class="chat-messages">
                    <div class="message-bubble bot welcome">
                        <div class="message-content">
                            <p><strong>Namaskaram! 🙏</strong><br>I am StarLight, your mudra tutor. Ask me about any mudra, say <em>"What should I practice?"</em>, or <em>"Help me practice Pataka"</em> and I will open the camera and coach you.</p>
                        </div>
                        <span class="message-time">Just now</span>
                    </div>
                </div>

                <div class="chat-input-area">
                    <div class="input-wrapper">
                        <input type="text" id="chat-input" placeholder="Ask about a Mudra..." autocomplete="off" maxlength="2000">
                        <button id="chat-send-btn" aria-label="Send">
                            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="22" y1="2" x2="11" y2="13"></line><polygon points="22 2 15 22 11 13 2 9 22 2"></polygon></svg>
                        </button>
                    </div>
                </div>
            </div>

            <button id="chat-widget-btn" class="chat-widget-btn" aria-label="Open Chat">
                <div class="btn-content">
                    <span class="icon-open">
                        <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"></path></svg>
                    </span>
                    <span class="icon-close hidden">
                        <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>
                    </span>
                </div>
            </button>
        </div>
    `;

    const div = document.createElement('div');
    div.innerHTML = widgetHTML;
    document.body.appendChild(div);

    const $ = (id) => document.getElementById(id);
    const chatBtn = $('chat-widget-btn');
    const chatWindow = $('chat-window');
    const closeBtn = $('chat-close-btn');
    const chatInput = $('chat-input');
    const sendBtn = $('chat-send-btn');
    const messagesContainer = $('chat-messages');
    const statusText = $('chat-status-text');
    const settingsBtn = $('chat-settings-btn');
    const settingsPanel = $('chat-settings');
    const keyInput = $('chat-api-key');
    const keySave = $('chat-key-save');
    const keyRemove = $('chat-key-remove');
    const keyStatus = $('chat-key-status');
    const resetBtn = $('chat-reset');
    const coachToggle = $('chat-coach-toggle');
    $('chat-insights-link').href = new URL('../pages/agent-insights.html', scriptSrc).href;
    const coachApi = window.electronAPI && window.electronAPI.coach;

    let isOpen = false;
    let sending = false;

    // ============================================================
    // UI HELPERS
    // ============================================================

    function toggleChat(forceOpen) {
        isOpen = forceOpen === true ? true : !isOpen;
        chatWindow.classList.toggle('hidden', !isOpen);
        chatBtn.classList.toggle('open', isOpen);
        if (isOpen) setTimeout(() => chatInput.focus(), 300);
    }

    function updateStatus(status) {
        const statusDot = chatWindow.querySelector('.status-dot');
        statusText.textContent = status;
        statusDot.style.background = status === 'Online' ? '#28c840'
            : (status === 'Thinking...' || status === 'Opening...') ? '#ffbd2e' : '#ff5f57';
    }

    function formatTime(ts) {
        return new Date(ts || Date.now()).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    }

    function addMessage(text, isUser, ts) {
        const msgDiv = document.createElement('div');
        msgDiv.className = `message-bubble ${isUser ? 'user' : 'bot'}`;
        const content = isUser ? escapeHtml(text) : formatBotResponse(text);
        msgDiv.innerHTML = `<p>${content}</p><span class="message-time">${formatTime(ts)}</span>`;
        messagesContainer.appendChild(msgDiv);
        scrollToBottom();
    }

    function addNote(text) {
        const note = document.createElement('div');
        note.className = 'chat-tool-note';
        note.textContent = text;
        messagesContainer.appendChild(note);
        scrollToBottom();
    }

    function addErrorMessage(code) {
        addMessage(ERROR_MESSAGES[code] || ERROR_MESSAGES.DEFAULT, false);
    }

    function addLoadingIndicator() {
        const loader = document.createElement('div');
        loader.id = 'chat-loader';
        loader.className = 'message-bubble bot loading';
        loader.innerHTML = '<div class="typing-dots"><span></span><span></span><span></span></div>';
        messagesContainer.appendChild(loader);
        scrollToBottom();
    }

    function removeLoadingIndicator() {
        const loader = $('chat-loader');
        if (loader) loader.remove();
    }

    function scrollToBottom() {
        messagesContainer.scrollTop = messagesContainer.scrollHeight;
    }

    function escapeHtml(text) {
        const d = document.createElement('div');
        d.textContent = text;
        return d.innerHTML;
    }

    function formatBotResponse(text) {
        if (!text) return '';
        let html = text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
        html = html.replace(/^### (.*$)/gim, '<h3>$1</h3>');
        html = html.replace(/^## (.*$)/gim, '<h2>$1</h2>');
        html = html.replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>');
        html = html.replace(/\*(.*?)\*/g, '<em>$1</em>');
        html = html.replace(/^\s*[-*]\s+(.*)$/gim, '<li>$1</li>');
        html = html.replace(/(<li>.*<\/li>\s*)+/gim, '<ul>$&</ul>');
        html = html.replace(/\n/g, '<br>');
        html = html.replace(/<\/ul><br>/g, '</ul>').replace(/<\/h3><br>/g, '</h3>').replace(/<\/h2><br>/g, '</h2>');
        return html;
    }

    function setInputEnabled(enabled, placeholder) {
        chatInput.disabled = !enabled;
        sendBtn.disabled = !enabled;
        if (placeholder) chatInput.placeholder = placeholder;
    }

    // ============================================================
    // WEEKLY PLAN CARD (plan text comes from the LLM: built with textContent only)
    // ============================================================

    const plannerApi = window.electronAPI && window.electronAPI.planner;
    const ACTIVITY_NAMES = { ghost: 'Camera practice', quiz: 'Quiz', flashcard: 'Flashcards', sequence: 'Sequence game', library: 'Read in library' };
    const DAY_NAMES = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

    function el(tag, className, text) {
        const node = document.createElement(tag);
        if (className) node.className = className;
        if (text !== undefined) node.textContent = text;
        return node;
    }

    function removePlanCard() {
        const old = document.getElementById('chat-plan-card');
        if (old) old.remove();
    }

    function renderPlanCard(card) {
        removePlanCard();
        if (!card || !card.plan || !Array.isArray(card.plan.days)) return;
        const box = el('div', 'chat-plan-card');
        box.id = 'chat-plan-card';
        box.appendChild(el('div', 'plan-card-title', card.plan.title || 'Your weekly plan'));
        if (card.plan.summary) box.appendChild(el('p', 'plan-card-summary', card.plan.summary));
        if (Array.isArray(card.focus) && card.focus.length) {
            box.appendChild(el('p', 'plan-card-focus', 'Focus: ' + card.focus.map(f => f.name).join(', ')));
        }
        const list = el('ul', 'plan-card-days');
        card.plan.days.forEach(day => {
            const items = (day.items || []).map(i => `${ACTIVITY_NAMES[i.activity] || i.activity}: ${(Array.isArray(i.mudras) ? i.mudras : []).join(', ')} (${i.minutes} min)`);
            const li = el('li');
            li.appendChild(el('strong', null, (DAY_NAMES[day.day - 1] || `Day ${day.day}`) + ' '));
            li.appendChild(document.createTextNode(items.length ? items.join(' · ') : 'Rest day'));
            list.appendChild(li);
        });
        box.appendChild(list);
        if (card.notice) box.appendChild(el('p', 'plan-card-note', card.notice));
        else if (card.source === 'template') box.appendChild(el('p', 'plan-card-note', 'Standard plan (AI drafting was unavailable).'));

        const actions = el('div', 'plan-card-actions');
        const approve = el('button', 'plan-btn primary', 'Approve');
        const change = el('button', 'plan-btn', 'Change');
        const cancel = el('button', 'plan-btn', 'Cancel');
        [approve, change, cancel].forEach(b => { b.type = 'button'; actions.appendChild(b); });
        box.appendChild(actions);

        const setBusy = (busy) => [approve, change, cancel].forEach(b => { b.disabled = busy; });
        approve.addEventListener('click', async () => {
            setBusy(true);
            const r = await plannerApi.resume({ action: 'approve' });
            if (r && r.status === 'approved') {
                removePlanCard();
                addNote('Plan saved');
                addMessage("Your plan is saved! Ask me \"what's today's practice?\" any day and we'll start.", false);
            } else {
                setBusy(false);
                addMessage((r && r.error) || 'Could not save the plan. Please try again.', false);
            }
        });
        change.addEventListener('click', () => {
            chatInput.value = 'Change the plan: ';
            chatInput.focus();
        });
        cancel.addEventListener('click', async () => {
            setBusy(true);
            await plannerApi.resume({ action: 'cancel' });
            removePlanCard();
            addNote('Plan discarded');
        });

        messagesContainer.appendChild(box);
        scrollToBottom();
    }

    // ============================================================
    // SETTINGS (API key is sent to the main process and never read back)
    // ============================================================

    async function refreshStatus() {
        const s = await tutorApi.getStatus();
        const fromEnv = s.source === 'env';
        keyStatus.textContent = !s.hasKey ? 'Not set. Get a free key from Google AI Studio.'
            : fromEnv ? 'Using the GEMINI_API_KEY environment variable.'
            : s.encrypted ? 'Saved (encrypted on this computer).' : 'Saved.';
        keyInput.disabled = fromEnv;
        keySave.disabled = fromEnv;
        keyRemove.disabled = fromEnv || !s.hasKey;
        return s;
    }

    function toggleSettings(show) {
        const visible = show === undefined ? settingsPanel.classList.contains('hidden') : show;
        settingsPanel.classList.toggle('hidden', !visible);
        if (visible) {
            refreshStatus();
            if (coachApi) coachApi.getStatus().then(c => { coachToggle.checked = !!(c && c.enabled); }).catch(() => {});
        }
    }

    // ============================================================
    // MESSAGE HANDLING
    // ============================================================

    async function sendMessage() {
        const text = chatInput.value.trim();
        if (!text || sending) return;

        sending = true;
        addMessage(text, true);
        chatInput.value = '';
        addLoadingIndicator();
        updateStatus('Thinking...');

        try {
            const result = await tutorApi.send(text);
            removeLoadingIndicator();

            if (result.error) {
                updateStatus('Online');
                addErrorMessage(result.error);
                if (result.error === 'NO_API_KEY' || result.error === 'INVALID_API_KEY') toggleSettings(true);
                return;
            }

            const tools = [...new Set(result.toolsUsed || [])].map(t => TOOL_LABELS[t] || t);
            if (tools.length) addNote(`StarLight ${tools.join(' · ')}`);
            addMessage(result.reply, false);
            if (result.planCard && plannerApi) renderPlanCard(result.planCard);
            else if ((result.toolsUsed || []).includes('review_plan')) removePlanCard();

            if (result.navigating) {
                updateStatus('Opening...');
                setInputEnabled(false, 'Opening...');
            } else {
                updateStatus('Online');
            }
        } catch (err) {
            removeLoadingIndicator();
            updateStatus('Online');
            console.error('Tutor error:', err);
            addErrorMessage('DEFAULT');
        } finally {
            sending = false;
        }
    }

    // ============================================================
    // EVENT LISTENERS & INIT
    // ============================================================

    chatBtn.addEventListener('click', () => toggleChat());
    closeBtn.addEventListener('click', () => toggleChat());
    sendBtn.addEventListener('click', sendMessage);
    chatInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') sendMessage();
    });

    if (!tutorApi) {
        // Plain browser: the tutor needs the desktop app (keeps the API key out of web pages)
        settingsBtn.style.display = 'none';
        updateStatus('Offline');
        setInputEnabled(false, 'Available in the desktop app');
        addMessage('The AI tutor is available in the Mudra Academy desktop app.', false);
        return;
    }

    settingsBtn.addEventListener('click', () => toggleSettings());
    keySave.addEventListener('click', async () => {
        const res = await tutorApi.setApiKey(keyInput.value);
        keyInput.value = '';
        if (!res.ok) {
            keyStatus.textContent = res.error || 'Could not save the key.';
            return;
        }
        await refreshStatus();
        toggleSettings(false);
        updateStatus('Online');
    });
    keyRemove.addEventListener('click', async () => {
        await tutorApi.clearApiKey();
        await refreshStatus();
    });
    if (coachApi) {
        coachToggle.addEventListener('change', () => coachApi.setEnabled(coachToggle.checked));
    } else {
        coachToggle.closest('label').style.display = 'none';
    }
    resetBtn.addEventListener('click', async () => {
        await tutorApi.reset();
        messagesContainer.querySelectorAll('.message-bubble:not(.welcome), .chat-tool-note').forEach(el => el.remove());
        toggleSettings(false);
    });

    // Small API for other scripts on the page (the live coach hands questions and plans to the tutor)
    window.MudraTutorChat = {
        open: () => toggleChat(true),
        ask(text) {
            if (typeof text !== 'string' || !text.trim()) return;
            toggleChat(true);
            chatInput.value = text.slice(0, 500);
            sendMessage();
        },
        showPlan(card) {
            if (!plannerApi || !card) return;
            toggleChat(true);
            addNote('Coach drafted a new weekly plan');
            renderPlanCard(card);
        },
    };

    (async function init() {
        try {
            const [status, history] = await Promise.all([tutorApi.getStatus(), tutorApi.getHistory()]);
            history.forEach(m => addMessage(m.text, m.role === 'user', m.ts));
            // Re-show a plan draft that is still waiting for approval (e.g. after page navigation)
            if (plannerApi) {
                plannerApi.getPending().then(p => {
                    if (p && p.status === 'awaiting_approval') renderPlanCard(p);
                    else if (p && p.error) console.warn('Planner unavailable:', p.error);
                }).catch((e) => console.warn('Could not restore pending plan:', e));
            }
            const openedByTutor = new URLSearchParams(window.location.search).get('tutor') === '1';
            if (openedByTutor) toggleChat(true);
            if (!status.hasKey) {
                updateStatus('Setup needed');
                if (openedByTutor) toggleSettings(true);
            }
        } catch (e) {
            console.error('Tutor init failed:', e);
            updateStatus('Offline');
        }
    })();
})();
