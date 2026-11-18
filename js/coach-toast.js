/**
 * Live coach nudges (UI only). The coach agent runs in the main process and
 * pushes nudges here; buttons go back through electronAPI.coach.act, which only
 * accepts the actions that nudge offered. All text is set with textContent.
 */
(function () {
    const api = window.electronAPI && window.electronAPI.coach;
    if (!api) return;

    const SHOW_MS = 12000;
    let hideTimer = null;

    const box = document.createElement('div');
    box.className = 'coach-toast hidden';
    box.setAttribute('role', 'status');
    box.setAttribute('aria-live', 'polite');
    document.body.appendChild(box);

    function el(tag, className, text) {
        const node = document.createElement(tag);
        if (className) node.className = className;
        if (text !== undefined) node.textContent = text;
        return node;
    }

    function hide() {
        box.classList.add('hidden');
        clearTimeout(hideTimer);
    }

    function show(nudge) {
        if (!nudge || typeof nudge.message !== 'string') return;
        clearTimeout(hideTimer);
        box.replaceChildren();

        const head = el('div', 'coach-toast-head');
        head.appendChild(el('span', 'coach-toast-title', 'Coach'));
        const close = el('button', 'coach-toast-close', '×');
        close.type = 'button';
        close.setAttribute('aria-label', 'Dismiss');
        close.addEventListener('click', hide);
        head.appendChild(close);
        box.appendChild(head);
        box.appendChild(el('p', 'coach-toast-msg', nudge.message));

        const actions = el('div', 'coach-toast-actions');
        (Array.isArray(nudge.actions) ? nudge.actions : []).forEach(a => {
            const b = el('button', 'coach-toast-btn primary', a.label);
            b.type = 'button';
            b.addEventListener('click', () => run(nudge.id, a.id, b));
            actions.appendChild(b);
        });
        const mute = el('button', 'coach-toast-btn', 'Mute coach');
        mute.type = 'button';
        mute.addEventListener('click', async () => {
            await api.setEnabled(false);
            box.replaceChildren(el('p', 'coach-toast-msg', 'Coach muted. Turn it back on from the chat settings.'));
            hideTimer = setTimeout(hide, 3000);
        });
        actions.appendChild(mute);
        box.appendChild(actions);

        box.classList.remove('hidden');
        // Keep it on screen while the pointer is over it
        hideTimer = setTimeout(hide, SHOW_MS);
    }

    async function run(id, action, button) {
        button.disabled = true;
        clearTimeout(hideTimer);
        if (action === 'replan') button.textContent = 'Drafting...';
        const r = await api.act({ id, action });
        hide();
        if (!r || r.error) {
            console.warn('Coach action failed:', r && r.error);
            return;
        }
        const chat = window.MudraTutorChat;
        if (action === 'ask_tutor' && r.question && chat) chat.ask(r.question);
        if (action === 'replan' && r.plan && chat) {
            if (r.plan.status === 'awaiting_approval') chat.showPlan(r.plan);
            else chat.open();
        }
    }

    box.addEventListener('mouseenter', () => clearTimeout(hideTimer));
    box.addEventListener('mouseleave', () => {
        if (!box.classList.contains('hidden')) hideTimer = setTimeout(hide, 4000);
    });

    api.onNudge(show);
})();
