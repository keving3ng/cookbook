import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mock, test } from 'node:test';

import {
    begin, isFinished, sessionStore, settle, tap, undoTap,
} from '../../static/js/cook-session.js';
import { MINUTE, forecast, next } from '../../static/js/engine/plan.js';
import { randomCook, randomNumbers } from './random-recipes.js';

const fixture = (name) => JSON.parse(readFileSync(
    new URL(`../../app/fixtures/recipes/${name}.json`, import.meta.url), 'utf8',
));
const pasta = fixture('sausage-pasta');

const T0 = Date.UTC(2026, 11, 29, 18);
const at = (minutes) => T0 + minutes * MINUTE;
const choose = (recipe, servings = recipe.servings) => (
    { recipe, recipeCreatedAt: T0 - 1, revision: 3, servings, units: 'written' }
);
const statuses = ({ state }) => Object.fromEntries(
    Object.entries(state.steps).map(([id, { status }]) => [id, status]),
);
const finish = (session, now) => (forecast(session, session.state, now).finish - T0) / MINUTE;

/** Tap as soon as the engine offers something and as soon as each time is up. */
function cookThrough(recipe) {
    const taps = [];
    let session = begin(choose(recipe), T0);
    for (let minute = 0; !isFinished(session); minute += 1) {
        assert.ok(minute < 500, 'the cook got stuck');
        for (let more = true; more;) {
            session = settle(session, at(minute));
            const plan = next(session, session.state, at(minute));
            const due = plan.running.find((step) => step.due);
            more = due ? ['done', due.id] : plan.start.length && ['start', plan.start[0]];
            if (!more) break;
            session = tap(session, ...more, at(minute));
            taps.push(`${minute} ${more.join(' ')}`);
        }
    }
    return { session, taps };
}

test('the pasta is cooked by tapping through in the order of the design', () => {
    const { session, taps } = cookThrough(pasta);
    assert.deepEqual(taps, [
        '0 start boil_water', '8 done brown', '12 done boil_water', '13 done chop',
        '13 start simmer', '18 start cook_pasta', '28 done simmer', '28 done cook_pasta',
        '30 done toss',
    ]);
    const { steps } = session.state;
    assert.deepEqual(Object.values(steps).map(({ start, end }) => (
        [start, end].map((time) => (time - T0) / MINUTE)
    )), [[0, 12], [8, 13], [0, 8], [13, 28], [18, 28], [28, 30]]);
});

const step = (id, minutes, extra) => ({
    id, do: id, makes: id, uses: [], after: [], needs: [], attention: 'hands_on',
    time: { minutes, scale: 'fixed' }, ...extra,
});
/** The egg is held back until minute 8, so that it is ready with the rice. */
const eggs = {
    format: 1, title: 'Eggs', servings: 1, ingredients: [],
    steps: [
        step('rice', 10, { attention: 'passive' }),
        step('tea', 1, { attention: 'passive' }),
        step('egg', 2, { holds_min: 0 }),
        step('plate', 1, { after: ['rice', 'egg'] }),
    ],
};

test('a hands-on step that was held back starts by itself when its time comes', () => {
    let session = tap(begin(choose(eggs), T0), 'start', 'rice', at(0));
    assert.equal(settle(session, at(7)), session);
    session = settle(session, at(8));
    assert.deepEqual(statuses(session), {
        rice: 'running', tea: 'waiting', egg: 'running', plate: 'waiting',
    });
    // Undo takes back the tap before it, not a start the cook never tapped.
    assert.deepEqual(statuses(undoTap(session, at(9))), {
        rice: 'waiting', tea: 'waiting', egg: 'waiting', plate: 'waiting',
    });
});

test('"2 more minutes" and a late Done both move the finish', () => {
    let session = tap(begin(choose(pasta), T0), 'start', 'boil_water', at(0));
    session = tap(session, 'done', 'brown', at(8));
    assert.equal(finish(session, at(8)), 30);
    session = tap(session, 'done', 'boil_water', at(12));
    session = tap(session, 'done', 'chop', at(17));
    session = tap(session, 'start', 'simmer', at(17));
    assert.equal(finish(session, at(17)), 34);
    session = tap(session, 'start', 'cook_pasta', at(22));
    session = tap(session, 'extend', 'simmer', at(32));
    assert.equal(session.state.steps.simmer.end, at(34));
    assert.equal(finish(session, at(32)), 36);
});

test('undo takes back each kind of tap exactly, back to before the cook began', () => {
    const moves = [
        ['start', 'boil_water', 0], ['done', 'brown', 8], ['done', 'boil_water', 12],
        ['done', 'chop', 13], ['start', 'simmer', 13], ['start', 'cook_pasta', 18],
        ['extend', 'cook_pasta', 28], ['done', 'simmer', 28], ['done', 'cook_pasta', 30],
        ['done', 'toss', 32],
    ];
    const sessions = [begin(choose(pasta), T0)];
    for (const [kind, id, minute] of moves) {
        sessions.push(tap(sessions.at(-1), kind, id, at(minute)));
    }
    let session = sessions.at(-1);
    assert.ok(isFinished(session));
    for (const earlier of sessions.slice(0, -1).reverse()) {
        session = undoTap(session, at(33));
        assert.deepEqual(session, earlier);
    }
    assert.equal(undoTap(session, at(33)), null);
});

test('undo keeps the real start of a hands-on step that did not need the tap', () => {
    let session = tap(begin(choose(eggs), T0), 'start', 'rice', at(0));
    session = tap(session, 'start', 'tea', at(0));
    session = settle(session, at(8));
    session = undoTap(session, at(9));
    assert.equal(session.state.steps.tea.status, 'waiting');
    assert.deepEqual(session.state.steps.egg, { status: 'running', start: at(8), end: at(10) });
});

test('random cooks with random taps and undos never get stuck', () => {
    for (let seed = 1; seed <= 300; seed += 1) {
        const { recipe, servings } = randomCook(seed);
        const { below, chance } = randomNumbers(seed);
        let session = begin(choose(recipe, servings), T0);
        let now = T0;
        for (let turns = 0; !isFinished(session); turns += 1) {
            assert.ok(turns < 2000, `seed ${seed} got stuck`);
            now += below(3) * MINUTE;
            session = settle(session, now);
            const { start, running } = next(session, session.state, now);
            const choices = [
                ...start.slice(0, 1).map((id) => ['start', id]),
                ...running.map(({ id }) => ['done', id]),
            ];
            assert.ok(choices.length, `seed ${seed} has nothing to tap`);
            const before = session;
            session = tap(session, ...choices[below(choices.length)], now);
            if (chance(20)) {
                session = undoTap(session, now);
                assert.deepEqual(session, before, `seed ${seed}`);
            }
        }
    }
});

test('the session keeps its own copy of the recipe', () => {
    const recipe = structuredClone(pasta);
    const session = begin(choose(recipe), T0);
    recipe.steps[0].time.minutes = 99;
    recipe.title = 'Changed';
    assert.deepEqual(session.recipe, pasta);
});

function fakeStorage(items = {}) {
    return {
        items,
        getItem: (key) => items[key] ?? null,
        setItem: (key, value) => { items[key] = String(value); },
        removeItem: (key) => { delete items[key]; },
    };
}

test('a saved session comes back exactly as it was, and only for its own recipe', () => {
    const storage = fakeStorage();
    const store = sessionStore(7, () => storage);
    assert.equal(store.load(), null);
    const session = tap(begin(choose(pasta), T0), 'start', 'boil_water', at(0));
    assert.equal(store.save(session), true);
    assert.deepEqual(store.load(), session);
    assert.equal(sessionStore(8, () => storage).load(), null);
    store.clear();
    assert.equal(store.load(), null);
});

test('a damaged saved session is ignored', (t) => {
    t.mock.method(console, 'warn', () => {});
    const session = begin(choose(pasta), T0);
    const damaged = [
        '{"format": 1', 'null', '[]', '{}',
        JSON.stringify({ ...session, format: 2 }),
        JSON.stringify({ ...session, state: { steps: {}, history: [] } }),
        JSON.stringify({ ...session, startedAt: null }),
        // Without its end the forecast would never reach it.
        JSON.stringify({ ...session, state: { ...session.state, steps: {
            ...session.state.steps, brown: { status: 'running', start: T0 },
        } } }),
    ];
    for (const text of damaged) {
        const storage = fakeStorage({ 'cookbook.cook.7': text });
        assert.equal(sessionStore(7, () => storage).load(), null, text);
    }
});

test('without localStorage saving reports that it failed and nothing throws', () => {
    const warn = mock.method(console, 'warn', () => {});
    const session = begin(choose(pasta), T0);
    const full = { ...fakeStorage(), setItem() { throw new Error('full'); } };
    for (const get of [() => undefined, () => { throw new Error('refused'); }, () => full]) {
        const store = sessionStore(7, get);
        assert.equal(store.save(session), false);
        assert.equal(store.load(), null);
        store.clear();
    }
    warn.mock.restore();
});
