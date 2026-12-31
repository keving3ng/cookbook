import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, mock, test } from 'node:test';

import { cookDevice } from '../../static/js/cook-device.js';
import { logOutbox } from '../../static/js/cook-log.js';
import { cookPage } from '../../static/js/cook-page.js';
import { sessionStore } from '../../static/js/cook-session.js';
import { clockText, countdownText, viewReady } from '../../static/js/cook-view.js';

const fixture = (name) => JSON.parse(readFileSync(
    new URL(`../../app/fixtures/recipes/${name}.json`, import.meta.url), 'utf8',
));
const pasta = fixture('sausage-pasta');
const pancakes = fixture('buttermilk-pancakes');

const T0 = Date.UTC(2026, 11, 29, 18);
const CREATED = T0 - 60_000;
let now;
let items;
let calls;
let answer;

beforeEach(() => {
    now = T0;
    items = {};
    calls = [];
    answer = { status: 200, body: { body: pasta, revision: 1 } };
    mock.method(globalThis, 'fetch', async () => {
        if (!answer) throw new TypeError('offline');
        return new Response(JSON.stringify(answer.body), { status: answer.status });
    });
    mock.method(globalThis, 'setInterval', () => 0);
    mock.method(console, 'error', () => {});
    mock.method(console, 'warn', () => {});
});
afterEach(() => mock.restoreAll());

const storage = () => ({
    getItem: (key) => items[key] ?? null,
    setItem: (key, value) => { items[key] = value; },
    removeItem: (key) => { delete items[key]; },
});
const device = () => Object.fromEntries(
    ['keepAwake', 'letSleep', 'allowSound', 'ring'].map((name) => [name, () => calls.push(name)]),
);

/** Open the page, as after a reload. */
async function open(getStorage = storage, createdAt = CREATED, query = '') {
    const page = cookPage(7, createdAt, {
        store: sessionStore(7, getStorage),
        outbox: logOutbox(getStorage),
        device: device(),
        clock: () => now,
        query,
    });
    await page.init();
    return page;
}

/** Go to this minute of the cook, one second at a time like the real page would show it. */
function wait(page, minute) {
    now = T0 + minute * 60_000;
    page.tick();
    now += 600;
}

const shownNow = (page) => page.cooking.now.map(({ id }) => id);
const ids = (list) => list.map(({ id }) => id);

test('Get ready shows amounts, equipment and time for the chosen servings', async () => {
    const page = await open();
    assert.equal(page.screen, 'ready');
    assert.equal(page.ready.total, '30 minutes');
    assert.deepEqual(page.ready.equipment, ['burner (2 at once)', 'large pot', 'large pan']);
    page.choose(8, 'written');
    assert.equal(page.ready.total, '43 minutes');
    assert.equal(page.ready.ingredients[3].amount, '800 g');
    page.choose(0, 'written');
    assert.equal(page.servings, 8);
});

test('Get ready starts with the servings and units of the link, and cooks with them', async () => {
    const page = await open(storage, CREATED, '?servings=8&units=metric');
    assert.deepEqual([page.screen, page.servings, page.units], ['ready', 8, 'metric']);
    assert.deepEqual(page.ready, viewReady(pasta, 8, 'metric'));
    page.startCooking();
    const [saved] = Object.values(items).map((text) => JSON.parse(text));
    assert.deepEqual([saved.servings, saved.units], [8, 'metric']);
});

test('the choice in the link survives a failed load', async () => {
    answer = null;
    const page = await open(storage, CREATED, '?servings=8&units=metric');
    assert.equal(page.ready, null);
    answer = { status: 200, body: { body: pasta, revision: 1 } };
    await page.load();
    assert.deepEqual([page.servings, page.units], [8, 'metric']);
});

test("without a usable choice in the link the recipe's own values are used", async () => {
    for (const query of [
        '', '?servings=&units=', '?servings=0&units=cups', '?servings=-2', '?servings=2.5',
        '?servings=1e3', '?servings=99999999999999999999', '?servings=lots&units=METRIC',
    ]) {
        const page = await open(storage, CREATED, query);
        assert.deepEqual([page.servings, page.units, page.problem], [4, 'written', ''], query);
        assert.deepEqual(page.ready, viewReady(pasta, 4, 'written'));
    }
    const page = await open(storage, CREATED, '?servings=0&units=metric');
    assert.deepEqual([page.servings, page.units], [4, 'metric']);
});

test('a saved cook keeps its own servings and units, and starting over uses the link', async () => {
    let page = await open();
    page.choose(6, 'written');
    page.startCooking();
    now += 600;
    const link = [storage, CREATED, '?servings=8&units=metric'];
    page = await open(...link);
    assert.deepEqual([page.screen, page.saved.servings], ['resume', 6]);
    page.resume();
    const [saved] = Object.values(items).map((text) => JSON.parse(text));
    assert.deepEqual([saved.servings, saved.units], [6, 'written']);
    assert.match(page.cooking.now[1].parts.map(({ text }) => text).join(''), /600 g sausage meat/);

    page = await open(...link);
    now += 600;
    page.startOver();
    assert.deepEqual([page.screen, page.servings, page.units], ['ready', 8, 'metric']);
});

test('the pasta can be cooked to the end by tapping, with no network after loading', async () => {
    const page = await open();
    answer = null;
    page.startCooking();
    assert.deepEqual(shownNow(page), ['boil_water', 'brown']);
    assert.equal(page.cooking.finish, clockText(T0 + 30 * 60_000));
    now += 600;
    page.startStep('boil_water');
    assert.deepEqual(shownNow(page), ['brown']);
    assert.deepEqual(page.cooking.upcoming.map(({ why }) => why), [
        'Start in about 8 min, when your hands are free',
        'Start in about 13 min, after the chopped onion and garlic and the browned sausage',
    ]);

    wait(page, 8);
    page.finishStep('brown');
    assert.deepEqual(shownNow(page), ['chop']);
    wait(page, 12.1);
    assert.equal(page.cooking.due[0].question, 'At a rolling boil?');
    page.finishStep('boil_water');
    wait(page, 13);
    page.finishStep('chop');
    now += 600;
    page.startStep('simmer');
    assert.deepEqual(shownNow(page), []);
    assert.deepEqual(page.cooking.upcoming[0], {
        id: 'cook_pasta',
        text: 'Cook 350 g dried pasta in boiling water',
        why: 'Start in about 5 min so it is ready with the sauce',
    });
    wait(page, 18.1);
    page.startStep('cook_pasta');
    wait(page, 28.2);
    assert.deepEqual(ids(page.cooking.due), ['simmer', 'cook_pasta']);
    page.finishStep('simmer');
    now += 600;
    page.finishStep('cook_pasta');
    assert.deepEqual(shownNow(page), ['toss']);
    wait(page, 34);
    page.finishStep('toss');
    assert.equal(page.screen, 'finished');
    assert.equal(page.finished.total, '34 minutes');
    assert.equal(page.finished.difference, '4 minutes longer than expected');
    assert.equal(calls.at(-1), 'letSleep');

    now += 600;
    page.undo();
    assert.equal(page.screen, 'cooking');
    assert.deepEqual(shownNow(page), ['toss']);
    // Only the recipe at the start and the timings at the end.
    assert.deepEqual(fetch.mock.calls.map(({ arguments: [url] }) => url), [
        '/api/recipes/7/compiled?status=ready', '/api/recipes/7/cook-logs',
    ]);
});

test('reloading offers Resume, and a timer that ended meanwhile shows as finished', async () => {
    let page = await open();
    page.startCooking();
    now += 600;
    page.startStep('boil_water');
    const began = now;
    now = began + 5 * 60_000;
    page = await open();
    assert.equal(page.screen, 'resume');
    assert.equal(page.saved.finished, false);
    page.tick();
    assert.equal(page.screen, 'resume');
    page.resume();
    assert.deepEqual(page.cooking.timers.map(({ id, left }) => [id, left]), [['boil_water', '7:00']]);
    assert.deepEqual(shownNow(page), ['brown']);

    now = began + 15 * 60_000;
    calls = [];
    page = await open();
    page.resume();
    const [due] = page.cooking.due;
    assert.deepEqual([due.id, due.over], ['boil_water', 'Time was up 3 minutes ago']);
    assert.ok(calls.includes('ring') && calls.includes('keepAwake'));
    assert.match(page.announcement, /Boiling water: time is up/);
});

test('a cook in progress keeps its version when the recipe is edited or gone', async () => {
    let page = await open();
    page.startCooking();
    const edited = structuredClone(pasta);
    edited.ingredients[3].amount = '999';
    answer = { status: 200, body: { body: edited, revision: 2 } };
    now += 60_000;
    page = await open();
    assert.equal(page.edited, true);
    page.resume();
    assert.match(page.cooking.now[1].parts.map(({ text }) => text).join(''), /400 g sausage meat/);

    for (const gone of [null, { status: 404, body: { detail: 'Compiled recipe not found' } }]) {
        answer = gone;
        page = await open();
        page.resume();
        assert.equal(page.screen, 'cooking');
    }
    answer = { status: 200, body: { body: edited, revision: 2 } };
    page = await open();
    page.startOver();
    now += 600;
    assert.equal(page.ready.ingredients[3].amount, '1 kg');
    // Nothing is lost until the new cook begins.
    assert.equal((await open()).screen, 'resume');
    page.startCooking();
    now += 600;
    assert.equal((await open()).edited, false);
});

test('the cook of a deleted recipe is not offered for a new recipe with the same id', async () => {
    let page = await open();
    page.startCooking();
    assert.equal((await open()).screen, 'resume');
    // The recipe is deleted: its cook can go on.
    assert.equal((await open(storage, null)).screen, 'resume');

    // Both are at revision 1. The clocks of browser and server may differ either way.
    answer = { status: 200, body: { body: pancakes, revision: 1 } };
    for (const createdAt of [T0 + 60_000, T0 - 1]) {
        page = await open(storage, createdAt);
        assert.deepEqual([page.screen, page.saved], ['ready', null]);
        assert.equal(page.ready.title, pancakes.title);
        page.tick();
        assert.equal(page.screen, 'ready');
    }

    now += 600;
    page.startCooking();
    page = await open(storage, T0 - 1);
    assert.deepEqual([page.screen, page.saved.title], ['resume', pancakes.title]);
});

test('a cook saved before cooks knew their recipe is judged by when it began', async () => {
    (await open()).startCooking();
    const [key] = Object.keys(items);
    const { recipeCreatedAt, ...older } = JSON.parse(items[key]);
    assert.equal(recipeCreatedAt, CREATED);
    items[key] = JSON.stringify(older);
    assert.equal((await open()).screen, 'resume');
    assert.equal((await open(storage, T0 + 1)).screen, 'ready');
});

test('without localStorage the cook works and the page says it is not saved', async () => {
    const page = await open(() => { throw new Error('refused'); });
    assert.equal(page.screen, 'ready');
    page.startCooking();
    assert.equal(page.unsaved, true);
    now += 600;
    page.startStep('boil_water');
    assert.deepEqual(ids(page.cooking.timers), ['boil_water']);
});

test('undoing the start of the cook goes back to Get ready and forgets the cook', async () => {
    const page = await open();
    page.choose(6, 'metric');
    page.startCooking();
    now += 600;
    page.undo();
    assert.deepEqual([page.screen, page.servings, page.units], ['ready', 6, 'metric']);
    assert.deepEqual(items, {});
    page.tick();
    assert.equal(page.screen, 'ready');
});

test('a double tap on Done finishes one step, not the next one too', async () => {
    const page = await open();
    page.startCooking();
    now += 600;
    page.finishStep('brown');
    now += 200;
    page.finishStep('chop');
    assert.deepEqual(shownNow(page), ['boil_water', 'chop']);
    now += 600;
    page.finishStep('chop');
    assert.ok(!shownNow(page).includes('chop'));
});

test('a tap is ignored just after a timer pushed the buttons down', async () => {
    const page = await open();
    page.startCooking();
    now += 600;
    page.startStep('boil_water');
    now += 12 * 60_000;
    page.tick();
    now += 100;
    page.finishStep('brown');
    assert.ok(shownNow(page).includes('brown'));
});

test('a timer sounds when it ends, again after half a minute, and after more time', async () => {
    const page = await open();
    page.startCooking();
    now += 600;
    page.startStep('boil_water');
    const end = now + 12 * 60_000;
    const ringsAt = (time) => {
        calls = [];
        now = time;
        page.tick();
        return calls.filter((call) => call === 'ring').length;
    };
    assert.deepEqual([end - 1, end, end + 1000, end + 30_000, end + 31_000].map(ringsAt), [0, 1, 0, 1, 0]);
    now += 600;
    page.addTime('boil_water');
    assert.equal(page.announcement, '');
    assert.deepEqual([now + 119_000, now + 120_000].map(ringsAt), [0, 1]);
});

test('an impossible tap changes nothing', async () => {
    const page = await open();
    page.startCooking();
    now += 600;
    page.startStep('toss');
    assert.deepEqual(shownNow(page), ['boil_water', 'brown']);
});

test('a recipe that is not ready and a lost connection are told apart', async () => {
    answer = { status: 404, body: { detail: 'Compiled recipe not found' } };
    let page = await open();
    assert.deepEqual([page.unready, page.ready], [true, null]);
    answer = null;
    page = await open();
    assert.deepEqual([page.unready, page.problem], [false, 'The connection to the server was lost.']);
    answer = { status: 200, body: { body: pasta, revision: 1 } };
    await page.load();
    assert.deepEqual([page.problem, page.ready.title], ['', pasta.title]);
});

test('countdowns, and equipment used once', () => {
    assert.deepEqual([0, -5000, 1, 61_000, 3_845_000].map(countdownText), [
        '0:00', '0:00', '0:01', '1:01', '1:04:05',
    ]);
    assert.deepEqual(viewReady(pancakes, 4, 'written').equipment, [
        'oven', 'burner', 'small pan', 'frying pan',
    ]);
});

// --- The device

test('a browser without wake lock or sound is no problem', async () => {
    const refusing = {
        navigator: { wakeLock: { request: async () => { throw new Error('low battery'); } } },
        AudioContext: class { constructor() { throw new Error('no sound'); } },
    };
    for (const scope of [{}, { navigator: {} }, refusing]) {
        const quiet = cookDevice(scope);
        await quiet.keepAwake();
        await quiet.allowSound();
        quiet.ring();
        await quiet.letSleep();
    }
});

test('the wake lock is asked for again once lost, and let go at the end', async () => {
    const locks = [];
    const request = async () => {
        const lock = { released: false, async release() { lock.released = true; } };
        locks.push(lock);
        return lock;
    };
    const awake = cookDevice({ navigator: { wakeLock: { request } } });
    await Promise.all([awake.keepAwake(), awake.keepAwake()]);
    assert.equal(locks.length, 1);
    locks[0].released = true;
    await awake.keepAwake();
    assert.equal(locks.length, 2);
    const again = awake.keepAwake();
    await awake.letSleep();
    await again;
    assert.ok(locks.every(({ released }) => released));
});
