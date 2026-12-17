const MAX_NOTIFICATION_ITEMS = 50;
const DEFAULT_FILTER = 'all';
const DEFAULT_STORAGE_KEY = 'meetminder_activity_history';

function safeString(value, fallback = '') {
    if (value === null || value === undefined) return fallback;
    const text = String(value).trim();
    if (!text || text === 'undefined' || text === 'null' || text === 'NaN') return fallback;
    return text;
}

function clampProgress(value) {
    if (value === null || value === undefined || Number.isNaN(Number(value))) return null;
    return Math.max(0, Math.min(100, Math.round(Number(value))));
}

function resolveDefaultStorage() {
    try {
        return typeof window !== 'undefined' && window.localStorage ? window.localStorage : null;
    } catch {
        return null;
    }
}

function formatItemTime(ts, justNowLabel = 'Just now') {
    const deltaMs = Date.now() - Number(ts || 0);
    if (deltaMs >= 0 && deltaMs < 45_000) return justNowLabel;
    try {
        return new Intl.DateTimeFormat(undefined, {
            hour: '2-digit',
            minute: '2-digit',
            hour12: false,
        }).format(new Date(ts));
    } catch {
        return '';
    }
}

export class NotificationCenter {
    constructor({
        maxItems = MAX_NOTIFICATION_ITEMS,
        t = (key) => key,
        storage = resolveDefaultStorage(),
        storageKey = DEFAULT_STORAGE_KEY,
        onTriggerAction = null,
    } = {}) {
        this.maxItems = maxItems;
        this.t = t;
        this.storage = storage;
        this.storageKey = storageKey;
        this.onTriggerAction = typeof onTriggerAction === 'function' ? onTriggerAction : null;
        this.items = [];
        this.filter = DEFAULT_FILTER;
        this.isOpen = false;
        this._nextId = 1;
        this._bound = false;
        this._loadFromStorage();
    }

    _loadFromStorage() {
        if (!this.storage || !this.storageKey) return;
        try {
            const raw = this.storage.getItem(this.storageKey);
            if (!raw) return;
            const parsed = JSON.parse(raw);
            if (!Array.isArray(parsed)) return;

            this.items = parsed
                .filter((entry) => entry && typeof entry === 'object')
                .slice(0, this.maxItems)
                .map((entry) => {
                    const wasRunning = entry.status === 'running';
                    const actionPayload = entry.actionPayload && typeof entry.actionPayload === 'object'
                        ? entry.actionPayload
                        : null;
                    const canPersistAction = actionPayload && actionPayload.type !== 'expand_retranscript';
                    return {
                        id: `notif-${this._nextId++}`,
                        key: entry.key ? String(entry.key) : null,
                        kind: safeString(entry.kind, 'info'),
                        status: wasRunning ? 'info' : safeString(entry.status, 'info'),
                        title: safeString(entry.title, this.t('notif.title')),
                        detail: safeString(entry.detail, ''),
                        progress: null,
                        unread: false,
                        createdAt: Number(entry.createdAt) || Date.now(),
                        updatedAt: Number(entry.updatedAt) || Date.now(),
                        actionLabel: canPersistAction ? (safeString(entry.actionLabel, '') || null) : null,
                        actionPayload: canPersistAction ? actionPayload : null,
                        onAction: null,
                    };
                });
        } catch (err) {
            console.warn('[NotificationCenter] Failed to load activity history:', err);
        }
    }

    _saveToStorage() {
        if (!this.storage || !this.storageKey) return;
        try {
            const serializable = this.items.slice(0, this.maxItems).map((item) => ({
                key: item.key,
                kind: item.kind,
                status: item.status,
                title: item.title,
                detail: item.detail,
                createdAt: item.createdAt,
                updatedAt: item.updatedAt,
                actionLabel: item.actionPayload ? item.actionLabel : null,
                actionPayload: item.actionPayload || null,
            }));
            this.storage.setItem(this.storageKey, JSON.stringify(serializable));
        } catch (err) {
            console.warn('[NotificationCenter] Failed to persist activity history:', err);
        }
    }

    upsert(key, patch = {}) {
        const normalizedKey = key ? String(key) : null;
        const now = Date.now();
        const existingIndex = normalizedKey
            ? this.items.findIndex((item) => item.key === normalizedKey)
            : -1;

        if (existingIndex >= 0) {
            const current = this.items[existingIndex];
            const nextStatus = safeString(patch.status, current.status);
            const statusChanged = nextStatus !== current.status;
            const updated = {
                ...current,
                kind: safeString(patch.kind, current.kind),
                status: nextStatus,
                title: safeString(patch.title, current.title),
                detail: patch.detail !== undefined ? safeString(patch.detail, '') : current.detail,
                progress: patch.progress !== undefined
                    ? clampProgress(patch.progress)
                    : (nextStatus === 'running' ? current.progress : null),
                unread: this.isOpen
                    ? false
                    : (patch.unread !== undefined
                        ? Boolean(patch.unread)
                        : (statusChanged && nextStatus !== 'running' ? true : current.unread)),
                updatedAt: now,
                actionLabel: patch.actionLabel !== undefined
                    ? (safeString(patch.actionLabel, '') || null)
                    : current.actionLabel,
                actionPayload: patch.actionPayload !== undefined ? patch.actionPayload : current.actionPayload,
                onAction: patch.onAction !== undefined ? patch.onAction : current.onAction,
            };

            this.items.splice(existingIndex, 1);
            if (statusChanged) {
                this.items.unshift(updated);
            } else {
                this.items.splice(existingIndex, 0, updated);
            }
            this._saveToStorage();
            this.render();
            return updated;
        }

        const item = {
            id: `notif-${this._nextId++}`,
            key: normalizedKey,
            kind: safeString(patch.kind, 'info'),
            status: safeString(patch.status, 'info'),
            title: safeString(patch.title, this.t('notif.title')),
            detail: safeString(patch.detail, ''),
            progress: clampProgress(patch.progress),
            unread: this.isOpen ? false : (patch.unread !== undefined ? Boolean(patch.unread) : true),
            createdAt: now,
            updatedAt: now,
            actionLabel: safeString(patch.actionLabel, '') || null,
            actionPayload: patch.actionPayload && typeof patch.actionPayload === 'object' ? patch.actionPayload : null,
            onAction: typeof patch.onAction === 'function' ? patch.onAction : null,
        };

        this.items.unshift(item);
        if (this.items.length > this.maxItems) {
            this.items.length = this.maxItems;
        }
        this._saveToStorage();
        this.render();
        return item;
    }

    setFilter(filter) {
        if (filter !== 'all' && filter !== 'running' && filter !== 'error') return;
        this.filter = filter;
        this.render();
    }

    markAllRead() {
        let changed = false;
        for (const item of this.items) {
            if (item.unread) {
                item.unread = false;
                changed = true;
            }
        }
        if (changed) this.render();
        return changed;
    }

    getCounts() {
        let unread = 0;
        let running = 0;
        let error = 0;
        for (const item of this.items) {
            if (item.unread) unread++;
            if (item.status === 'running') running++;
            if (item.status === 'error') error++;
        }
        return {
            total: this.items.length,
            unread,
            running,
            error,
        };
    }

    getFilteredItems() {
        if (this.filter === 'running') {
            return this.items.filter((item) => item.status === 'running');
        }
        if (this.filter === 'error') {
            return this.items.filter((item) => item.status === 'error');
        }
        return this.items;
    }

    _hasAction(item) {
        return typeof item.onAction === 'function'
            || Boolean(item.actionPayload && this.onTriggerAction);
    }

    async _runItemAction(item) {
        if (typeof item.onAction === 'function') {
            await item.onAction();
            return;
        }
        if (item.actionPayload && this.onTriggerAction) {
            await this.onTriggerAction(item.actionPayload, item);
        }
    }

    mount() {
        if (typeof document === 'undefined' || this._bound) return;
        this._bound = true;

        const btn = document.getElementById('btn-notifications');
        const popover = document.getElementById('notification-center-popover');
        const closeBtn = document.getElementById('btn-notification-center-close');
        const listEl = document.getElementById('notification-center-list');

        btn?.addEventListener('click', (e) => {
            e.stopPropagation();
            this.toggle();
        });

        closeBtn?.addEventListener('click', () => {
            this.close({ restoreFocus: true });
        });

        popover?.querySelectorAll('.notif-filter-tab').forEach((tab) => {
            tab.addEventListener('click', () => {
                this.setFilter(tab.dataset.notifFilter);
            });
        });

        listEl?.addEventListener('click', async (e) => {
            const actionBtn = e.target.closest('[data-notif-action-id]');
            const row = e.target.closest('[data-notif-id]');
            const targetId = actionBtn?.dataset.notifActionId || row?.dataset.notifId;
            if (!targetId) return;

            const item = this.items.find((entry) => entry.id === targetId);
            if (!item) return;

            if (this._hasAction(item)) {
                this.close();
                try {
                    await this._runItemAction(item);
                } catch (err) {
                    console.warn('[NotificationCenter] action failed:', err);
                }
            }
        });

        document.addEventListener('pointerdown', (e) => {
            if (!this.isOpen) return;
            if (popover?.contains(e.target) || btn?.contains(e.target)) return;
            this.close();
        });

        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape' && this.isOpen) {
                e.stopPropagation();
                this.close({ restoreFocus: true });
            }
        });

        this.render();
    }

    open() {
        this.isOpen = true;
        for (const item of this.items) {
            item.unread = false;
        }
        this.render();
    }

    close({ restoreFocus = false } = {}) {
        if (!this.isOpen) return;
        this.isOpen = false;
        this.render();
        if (restoreFocus && typeof document !== 'undefined') {
            document.getElementById('btn-notifications')?.focus();
        }
    }

    toggle() {
        if (this.isOpen) this.close({ restoreFocus: true });
        else this.open();
    }

    render() {
        if (typeof document === 'undefined') return;

        const btn = document.getElementById('btn-notifications');
        const badge = document.getElementById('notifications-badge');
        const popover = document.getElementById('notification-center-popover');
        const runningPill = document.getElementById('notification-center-running-pill');
        const listEl = document.getElementById('notification-center-list');
        const footerHint = document.getElementById('notification-center-footer-hint');
        if (!btn || !popover || !listEl) return;

        const counts = this.getCounts();
        btn.classList.toggle('active', this.isOpen);
        btn.classList.toggle('has-running', counts.running > 0);
        btn.classList.toggle('has-error', counts.error > 0);
        btn.setAttribute('aria-expanded', String(this.isOpen));
        popover.style.display = this.isOpen ? 'flex' : 'none';

        if (badge) {
            if (counts.unread > 0) {
                badge.textContent = counts.unread > 99 ? '99+' : String(counts.unread);
                badge.style.display = 'flex';
                badge.classList.toggle('is-error', counts.error > 0);
            } else {
                badge.style.display = 'none';
                badge.classList.remove('is-error');
            }
        }

        if (runningPill) {
            if (counts.running > 0) {
                runningPill.textContent = this.t('notif.runningCount', { count: counts.running });
                runningPill.style.display = '';
                runningPill.classList.add('is-running');
            } else {
                runningPill.style.display = 'none';
                runningPill.classList.remove('is-running');
            }
        }

        const countAll = document.getElementById('notif-count-all');
        const countRunning = document.getElementById('notif-count-running');
        const countError = document.getElementById('notif-count-error');
        if (countAll) countAll.textContent = String(counts.total);
        if (countRunning) countRunning.textContent = String(counts.running);
        if (countError) countError.textContent = String(counts.error);

        popover.querySelectorAll('.notif-filter-tab').forEach((tab) => {
            const active = tab.dataset.notifFilter === this.filter;
            tab.classList.toggle('active', active);
            tab.setAttribute('aria-selected', String(active));
        });

        if (footerHint) {
            footerHint.textContent = this.t('notif.footerHint', { max: this.maxItems });
        }

        const visibleItems = this.getFilteredItems();
        listEl.replaceChildren();
        if (visibleItems.length === 0) {
            const empty = document.createElement('div');
            empty.className = 'notif-empty-state';
            empty.textContent = counts.total === 0
                ? this.t('notif.emptyAll')
                : this.t('notif.emptyFiltered');
            listEl.appendChild(empty);
            return;
        }

        const fragment = document.createDocumentFragment();
        for (const item of visibleItems) {
            fragment.appendChild(this._buildItemElement(item));
        }
        listEl.appendChild(fragment);
    }

    _buildItemElement(item) {
        const row = document.createElement('div');
        const hasAction = this._hasAction(item);
        row.className = `notif-item is-${item.status}${hasAction ? ' is-clickable' : ''}`;
        row.dataset.notifId = item.id;

        const icon = document.createElement('div');
        icon.className = `notif-item-icon is-${item.status}`;
        icon.setAttribute('aria-hidden', 'true');
        if (item.status === 'running') {
            const spinner = document.createElement('span');
            spinner.className = 'notif-spinner';
            icon.appendChild(spinner);
        } else if (item.status === 'done') {
            icon.textContent = '✓';
        } else if (item.status === 'error') {
            icon.textContent = '!';
        } else if (item.kind === 'update') {
            icon.textContent = '🚀';
        } else {
            icon.textContent = 'ℹ';
        }

        const body = document.createElement('div');
        body.className = 'notif-item-body';

        const header = document.createElement('div');
        header.className = 'notif-item-header';

        const title = document.createElement('span');
        title.className = 'notif-item-title';
        title.textContent = item.title;

        const time = document.createElement('span');
        time.className = 'notif-item-time';
        time.textContent = formatItemTime(item.updatedAt, this.t('notif.justNow'));

        header.append(title, time);
        body.appendChild(header);

        if (item.detail) {
            const detail = document.createElement('div');
            detail.className = 'notif-item-detail';
            detail.textContent = item.detail;
            body.appendChild(detail);
        }

        if (item.status === 'running' && item.progress !== null) {
            const track = document.createElement('div');
            track.className = 'notif-progress-track';
            const fill = document.createElement('div');
            fill.className = 'notif-progress-fill';
            fill.style.width = `${item.progress}%`;
            track.appendChild(fill);
            body.appendChild(track);
        }

        if (item.actionLabel && hasAction) {
            const footer = document.createElement('div');
            footer.className = 'notif-item-footer';
            const actionBtn = document.createElement('button');
            actionBtn.type = 'button';
            actionBtn.className = `notif-item-action${item.status === 'error' ? ' is-error' : ''}`;
            actionBtn.dataset.notifActionId = item.id;
            actionBtn.textContent = `${item.actionLabel} →`;
            footer.appendChild(actionBtn);
            body.appendChild(footer);
        }

        row.append(icon, body);
        return row;
    }
}
