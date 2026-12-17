import test from 'node:test';
import assert from 'node:assert/strict';

import { NotificationCenter } from './notification-center.js';

function createMemoryStorage() {
    const map = new Map();
    return {
        getItem(key) {
            return map.has(key) ? map.get(key) : null;
        },
        setItem(key, value) {
            map.set(key, String(value));
        },
    };
}

test('upsert updates matching key in place and open() clears unread counts automatically', () => {
    const center = new NotificationCenter({ maxItems: 10, storage: null });

    const running = center.upsert('save:sess-1', {
        kind: 'save',
        status: 'running',
        title: 'Saving meeting',
        detail: 'Hiblead',
        unread: false,
    });
    center.upsert('other:1', {
        kind: 'minutes',
        status: 'done',
        title: 'Minutes ready',
    });

    assert.equal(center.items.length, 2);
    assert.equal(center.items[0].key, 'other:1');

    const completed = center.upsert('save:sess-1', {
        status: 'done',
        title: 'Meeting saved',
        detail: 'Saved to Meeting Logs',
    });

    assert.equal(completed.id, running.id);
    assert.equal(center.items.length, 2);
    assert.equal(center.items[0].key, 'save:sess-1');
    assert.equal(center.getCounts().unread, 2);

    center.open();
    assert.equal(center.getCounts().unread, 0);
});

test('filter and maxItems keep history organized without manual clear buttons', () => {
    const center = new NotificationCenter({ maxItems: 4, storage: null });
    center.upsert('a', { kind: 'save', status: 'done', title: 'Saved A' });
    center.upsert('b', { kind: 'retranscript', status: 'running', title: 'Running B', progress: 40 });
    center.upsert('c', { kind: 'git', status: 'error', title: 'Git error C' });
    center.upsert('d', { kind: 'update', status: 'info', title: 'Update D' });
    center.upsert('e', { kind: 'minutes', status: 'done', title: 'Minutes E' });

    assert.equal(center.items.length, 4);

    center.setFilter('running');
    assert.deepEqual(center.getFilteredItems().map((i) => i.key), ['b']);

    center.setFilter('error');
    assert.deepEqual(center.getFilteredItems().map((i) => i.key), ['c']);

    center.setFilter('all');
    assert.equal(center.getFilteredItems().length, 4);
});

test('persists activity history across restarts and downgrades stale running items', async () => {
    const storage = createMemoryStorage();
    const first = new NotificationCenter({ storage, storageKey: 'hist' });
    first.upsert('save:sess-9', {
        kind: 'save',
        status: 'done',
        title: 'Saved sess-9',
        actionLabel: 'Open log',
        actionPayload: { type: 'open_session', sessionId: 'sess-9', tab: null, minutesLang: null },
    });
    first.upsert('retranscript:sess-10', {
        kind: 'retranscript',
        status: 'running',
        title: 'Retranscribing sess-10',
        progress: 55,
        actionLabel: 'View details',
        actionPayload: { type: 'expand_retranscript' },
    });

    const triggered = [];
    const reloaded = new NotificationCenter({
        storage,
        storageKey: 'hist',
        onTriggerAction: (payload) => triggered.push(payload),
    });

    assert.equal(reloaded.items.length, 2);
    assert.equal(reloaded.items[0].status, 'info');
    assert.equal(reloaded.items[0].actionPayload, null);
    assert.equal(reloaded.items[1].status, 'done');
    assert.equal(reloaded.items[1].actionLabel, 'Open log');
    assert.equal(reloaded.getCounts().unread, 0);

    await reloaded._runItemAction(reloaded.items[1]);
    assert.deepEqual(triggered, [
        { type: 'open_session', sessionId: 'sess-9', tab: null, minutesLang: null },
    ]);
});

test('sanitizes undefined/null text and clamps progress values', () => {
    const center = new NotificationCenter({ storage: null });
    const item = center.upsert('x', {
        title: 'undefined',
        detail: 'null',
        progress: 145,
    });

    assert.equal(item.title, 'notif.title');
    assert.equal(item.detail, '');
    assert.equal(item.progress, 100);
});
