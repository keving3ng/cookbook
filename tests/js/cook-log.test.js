import assert from 'node:assert/strict';
import { afterEach, beforeEach, mock, test } from 'node:test';

import { logOutbox } from '../../static/js/cook-log.js';
import { cookPage } from '../../static/js/cook-page.js';
import { sessionStore } from '../../static/js/cook-session.js';

const MINUTE = 60_000;
const T0 = Date.UTC(2026, 11, 29, 18);
const step = (id, minutes, after = []) => ({
    id, do: id, makes: id, uses: [], after, needs: [], attention: 'hands_on',
    time: { minutes, scale: 'fixed' },
});
const LOGS = '/api/recipes/7/cook-logs';
const LOG_KEY = `cookbook.log.7.${T0}`;

let now;
let items;
let server;
let requests;

/** A small stand-in for the server, with the rules of the real routes that matter here. */
function answer(url, { method = 'GET', body } = {}) {
    if (server.fail) return server.fail(url, method);
    const newest = server.revisions.at(-1);
    if (url.endsWith('/cook-logs')) {
        const log = JSON.parse(body);
        server.logs.set(log.started_at, log);
        const cooks = [...server.logs.values()].sort((a, b) => (a.started_at < b.started_at ? 1 : -1));
        return [200, { timings: cooks.flatMap(({ servings, steps }) => (
            steps.map((timing) => ({ ...timing, servings }))
        )) }];
    }
    if (method === 'PUT') {
        const save = JSON.parse(body);
        if (save.base_revision !== newest.revision) return [409, { detail: 'Changed.' }];
        server.revisions.push({ ...save, revision: newest.revision + 1, problems: [] });
        return [200, server.revisions.at(-1)];
    }
    return [200, url.endsWith('?status=ready')
        ? server.revisions.findLast(({ status }) => status === 'ready') : newest];
}

beforeEach(() => {
    now = T0;
    items = {};
    requests = [];
    const body = { format: 1, title: 'Soup', servings: 4, ingredients: [], steps: [step('chop', 5), step('serve', 2, ['chop'])] };
    server = { logs: new Map(), revisions: [{ revision: 1, status: 'ready', body, problems: [] }] };
    mock.method(globalThis, 'fetch', async (url, options) => {
        requests.push(url);
        const [status, data] = answer(url, options);
        return new Response(typeof data === 'string' ? data : JSON.stringify(data), { status });
    });
    mock.method(globalThis, 'setInterval', () => 0);
    mock.method(console, 'error', () => {});
    mock.method(console, 'warn', () => {});
});
afterEach(() => mock.restoreAll());

const storage = () => ({
    get length() { return Object.keys(items).length; },
    key: (i) => Object.keys(items)[i],
    getItem: (key) => items[key] ?? null,
    setItem: (key, value) => { items[key] = value; },
    removeItem: (key) => { delete items[key]; },
});
const settled = () => new Promise((resolve) => { setTimeout(resolve, 5); });
const quiet = { keepAwake() {}, letSleep() {}, allowSound() {}, ring() {} };

async function open(getStorage = storage) {
    const page = cookPage(7, null, {
        store: sessionStore(7, getStorage), outbox: logOutbox(getStorage), device: quiet, clock: () => now,
    });
    await page.init();
    return page;
}

/** Cook the soup on this day, taking so many minutes to chop. */
async function cook(day, chopMinutes, getStorage) {
    items = {};
    now = T0 + day * 1440 * MINUTE;
    const page = await open(getStorage);
    page.startCooking();
    now += chopMinutes * MINUTE;
    page.finishStep('chop');
    now += 2 * MINUTE;
    page.finishStep('serve');
    await settled();
    now += 600;
    return page;
}

const minutesOf = ({ body }) => body.steps.map(({ time }) => time.minutes);

test('the third slow cook suggests a time, and accepting saves a new revision', async () => {
    assert.deepEqual((await cook(0, 9)).suggestions, []);
    assert.deepEqual((await cook(1, 9)).suggestions, []);
    const page = await cook(2, 9);
    assert.equal(server.logs.size, 3);
    assert.equal(page.timingNote, '');
    assert.deepEqual(page.suggestions.map(({ id, text }) => [id, text]), [
        ['chop', 'The last three cooks took longer than the recipe says. Change 5 minutes to 9 minutes?'],
    ]);
    // Nothing changes by itself.
    assert.equal(server.revisions.length, 1);

    await page.acceptTime(page.suggestions[0]);
    assert.equal(page.suggestions[0].answer, 'Changed to 9 minutes.');
    assert.deepEqual(server.revisions.map(minutesOf), [[5, 2], [9, 2]]);
    assert.equal(server.revisions[1].status, 'ready');
    // The next cook on this page uses it, and the same cook does not suggest it again.
    assert.equal(page.ready.total, '11 minutes');
    const again = await open();
    again.resume();
    await settled();
    assert.deepEqual(again.suggestions, []);
});

test('an ignored suggestion changes nothing and stays away until a new cook', async () => {
    await cook(0, 9);
    await cook(1, 9);
    let page = await cook(2, 9);
    page.ignoreTime(page.suggestions[0]);
    assert.deepEqual(page.suggestions, []);

    page = await open();
    now += 600;
    page.resume();
    await settled();
    assert.deepEqual([page.screen, page.suggestions, server.logs.size], ['finished', [], 3]);
    now += 600;
    page.undo();
    now += 600;
    page.finishStep('serve');
    await settled();
    assert.deepEqual([page.screen, page.suggestions, server.logs.size], ['finished', [], 3]);
    assert.equal(server.revisions.length, 1);

    assert.deepEqual((await cook(3, 9)).suggestions.map(({ minutes }) => minutes), [9]);
});

test('a recipe changed meanwhile is compared again and never overwritten', async () => {
    await cook(0, 9);
    await cook(1, 9);
    const page = await cook(2, 9);
    const edited = structuredClone(server.revisions[0]);
    edited.body.title = 'Better soup';
    server.revisions.push({ ...edited, revision: 2 });
    await page.acceptTime(page.suggestions[0]);
    assert.equal(server.revisions.length, 2);
    assert.match(page.timingNote, /changed somewhere else/);
    now += 600;
    await page.acceptTime(page.suggestions[0]);
    assert.deepEqual(minutesOf(server.revisions[2]), [9, 2]);
    assert.equal(server.revisions[2].body.title, 'Better soup');
});

test('a draft newer than the recipe cooked stays a draft, and one with errors is left alone', async () => {
    await cook(0, 9);
    await cook(1, 9);
    const draft = { ...structuredClone(server.revisions[0]), revision: 2, status: 'draft' };
    server.revisions.push(draft);
    draft.problems = [{ level: 'error', path: 'steps', message: 'Broken' }];
    assert.deepEqual((await cook(2, 9)).suggestions, []);
    draft.problems = [];
    const page = await cook(3, 9);
    await page.acceptTime(page.suggestions[0]);
    assert.match(page.suggestions[0].answer, /in your draft/);
    assert.deepEqual([server.revisions[2].status, page.ready.total], ['draft', '7 minutes']);
});

test('a failed accept says so and can be tried again', async () => {
    await cook(0, 9);
    await cook(1, 9);
    const page = await cook(2, 9);
    server.fail = () => { throw new TypeError('offline'); };
    await page.acceptTime(page.suggestions[0]);
    assert.match(page.timingNote, /not changed.*connection/);
    assert.equal(page.suggestions[0].answer, '');
    server.fail = null;
    now += 600;
    await page.acceptTime(page.suggestions[0]);
    assert.deepEqual([page.timingNote, server.revisions.length], ['', 2]);
});

test('a log that cannot be sent is kept and sent when the app opens again', async () => {
    const failures = [
        () => { throw new TypeError('offline'); },
        () => [500, 'Internal Server Error'],
        () => [404, '404 page not found'], // a proxy, while the app is down
        () => [200, '<html>Log in to the wifi</html>'],
    ];
    for (const fail of failures) {
        server.logs.clear();
        server.fail = (url, method) => (url === LOGS ? fail() : [200, server.revisions[0], method]);
        const page = await cook(0, 9);
        assert.match(page.timingNote, /kept in this browser/);
        await logOutbox(storage).sendWaiting();
        assert.ok(items[LOG_KEY], 'still kept while it keeps failing');
        server.fail = null;
        await logOutbox(storage).sendWaiting();
        assert.equal(items[LOG_KEY], undefined);
        assert.deepEqual([...server.logs.values()], [{
            revision: 1,
            servings: 4,
            started_at: '2026-12-29T18:00:00.000Z',
            steps: [
                { step_id: 'chop', expected_seconds: 300, actual_seconds: 540 },
                { step_id: 'serve', expected_seconds: 120, actual_seconds: 120 },
            ],
        }]);
    }
});

test('a log that can never be saved is not kept for ever', async () => {
    for (const refusal of [[404, { detail: 'Recipe not found' }], [422, { detail: 'No such step' }]]) {
        server.fail = (url) => (url === LOGS ? refusal : [200, server.revisions[0]]);
        const page = await cook(0, 9);
        assert.equal(page.timingNote, 'The timings of this cook could not be saved.');
        assert.equal(items[LOG_KEY], undefined);
    }
});

test('undoing the last tap takes back a log that was not sent yet', async () => {
    server.fail = (url) => (url === LOGS ? [500, ''] : [200, server.revisions[0]]);
    const page = await cook(0, 9);
    assert.ok(items[LOG_KEY]);
    page.undo();
    assert.equal(items[LOG_KEY], undefined);
});

test('a log replaced while it was being sent is still kept', async () => {
    const outbox = logOutbox(storage);
    items[LOG_KEY] = '{"old":1}';
    server.fail = () => {
        items[LOG_KEY] = '{"new":1}';
        return [200, { timings: [] }];
    };
    await outbox.sendWaiting();
    assert.equal(items[LOG_KEY], '{"new":1}');
});

test('one unreadable log does not hold up the others, and other keys are left alone', async () => {
    items = { 'cookbook.cook.7': '{}', 'cookbook.log.7.1': '{broken', 'cookbook.log.8.2': '{"started_at":"x","steps":[]}' };
    await logOutbox(storage).sendWaiting();
    assert.deepEqual(requests, ['/api/recipes/8/cook-logs']);
    assert.deepEqual(Object.keys(items), ['cookbook.cook.7', 'cookbook.log.7.1']);
});

test('without localStorage the log is still sent', async () => {
    const refused = () => { throw new Error('refused'); };
    await logOutbox(refused).sendWaiting();
    assert.equal((await cook(0, 9, refused)).timingNote, '');
    assert.equal(server.logs.size, 1);
    server.fail = (url) => (url === LOGS ? [500, ''] : [200, server.revisions[0]]);
    assert.equal((await cook(1, 9, refused)).timingNote, 'The timings of this cook could not be saved.');
});
