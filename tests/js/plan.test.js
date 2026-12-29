import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';

import { scaleMinutes } from '../../static/js/engine/amounts.js';
import {
    MINUTE, done, extend, forecast, newState, next, start, undo,
} from '../../static/js/engine/plan.js';
import { randomCook, randomNumbers } from './random-recipes.js';

const FIXTURES = new URL('../../app/fixtures/recipes/', import.meta.url);
const fixtures = readdirSync(FIXTURES)
    .filter((name) => name.endsWith('.json'))
    .map((name) => JSON.parse(readFileSync(new URL(name, FIXTURES), 'utf8')));
const fixture = (word) => fixtures.find((recipe) => recipe.title.toLowerCase().includes(word));

const pasta = { recipe: fixture('pasta'), servings: 4 };
const pancakes = { recipe: fixture('pancakes'), servings: 4 };

const at = (minutes) => minutes * MINUTE;
const oneAtATime = ({ recipe, servings }) => recipe.steps
    .reduce((sum, step) => sum + scaleMinutes(recipe, step, servings), 0);

/** A forecast as `{ chop: '8-13', ... }`, in minutes. */
const timeline = (cook, state, now) => Object.fromEntries(
    forecast(cook, state, now).steps.map(({ id, start: from, end }) => (
        [id, `${from / MINUTE}-${end / MINUTE}`]
    )),
);

/** Apply actions such as [8, 'done', 'brown'] in order. */
function play(cook, actions, state = newState(cook.recipe)) {
    for (const [minute, action, id, minutes] of actions) {
        if (action === 'start') state = start(cook, state, id, at(minute));
        if (action === 'done') state = done(state, id, at(minute));
        if (action === 'extend') state = extend(state, id, minutes, at(minute));
    }
    return state;
}

/** A cook made of short step descriptions. Steps are passive unless `hands` is set. */
function cookOf(steps, kitchen) {
    return {
        servings: 1,
        kitchen,
        recipe: {
            servings: 1,
            steps: Object.entries(steps).map(([id, { minutes, after = [], needs = [], hands, holds }]) => ({
                id,
                after,
                needs,
                attention: hands ? 'hands_on' : 'passive',
                time: { minutes, scale: 'fixed' },
                ...(holds === undefined ? {} : { holds_min: holds }),
            })),
        },
    };
}

/** Freeze a value all the way down, so that changing it throws. */
function freeze(value) {
    if (value && typeof value === 'object') Object.values(Object.freeze(value)).forEach(freeze);
    return value;
}

// --- The expected results in docs/design.md

for (const [name, servings, burner, total, single] of [
    ['pasta', 4, 4, 30, 52],
    ['pasta', 4, 1, 47, 52],
    ['pasta', 8, 4, 43, 77],
    ['shakshuka', 2, 4, 31, 31],
    ['shakshuka', 4, 4, 37, 37],
    ['pancakes', 4, 4, 31, 46],
    ['pancakes', 8, 4, 43, 58],
]) {
    test(`${name} for ${servings} with ${burner} burners takes ${total} minutes`, () => {
        const cook = { recipe: fixture(name), servings, kitchen: { burner } };
        assert.equal(forecast(cook, newState(cook.recipe), 0).finish, at(total));
        assert.equal(oneAtATime(cook), single);
    });
}

test('pasta timeline', () => {
    assert.deepEqual(timeline(pasta, newState(pasta.recipe), 0), {
        boil_water: '0-12', brown: '0-8', chop: '8-13', simmer: '13-28', cook_pasta: '18-28',
        toss: '28-30',
    });
});

const LATE_CHOP = [
    [0, 'start', 'boil_water'], [0, 'start', 'brown'], [8, 'done', 'brown'],
    [8, 'start', 'chop'], [12, 'done', 'boil_water'],
];

test('pasta timeline when chop takes 9 minutes', () => {
    const state = play(pasta, [...LATE_CHOP, [17, 'done', 'chop']]);
    assert.deepEqual(timeline(pasta, state, at(17)), {
        boil_water: '0-12', brown: '0-8', chop: '8-17', simmer: '17-32', cook_pasta: '22-32',
        toss: '32-34',
    });
});

test('pancakes timeline', () => {
    assert.deepEqual(timeline(pancakes, newState(pancakes.recipe), 0), {
        melt_butter: '0-2', heat_oven: '0-10', mix_dry: '0-3', mix_wet: '3-6', combine: '6-8',
        rest_batter: '8-18', heat_pan: '13-16', fry: '18-30', serve: '30-31',
    });
});

// --- Forecasts during a cook

test('the forecast does not depend on where the clock started', () => {
    const now = 1_798_500_000_123;
    assert.equal(forecast(pasta, newState(pasta.recipe), now).finish, now + at(30));
});

test('an overdue step is expected to end in a minute, so the finish is never in the past', () => {
    const state = play(pasta, LATE_CHOP);
    assert.equal(forecast(pasta, state, at(13)).finish, at(30));
    assert.deepEqual(timeline(pasta, state, at(15)), {
        boil_water: '0-12', brown: '0-8', chop: '8-16', simmer: '16-31', cook_pasta: '21-31',
        toss: '31-33',
    });

    const last = cookOf({ only: { minutes: 5 } });
    const running = play(last, [[0, 'start', 'only']]);
    assert.equal(forecast(last, running, at(100)).finish, at(101));
    assert.equal(forecast(last, play(last, [[100, 'done', 'only']], running), at(200)).finish, at(100));
});

// --- What to do now

test('says what to start, what is running, what is next and why it waits', () => {
    const fresh = newState(pasta.recipe);
    assert.deepEqual(next(pasta, fresh, 0), {
        start: ['boil_water', 'brown'],
        running: [],
        upcoming: [
            { id: 'chop', start: at(8), wait: { reason: 'hands', steps: ['brown'] } },
            { id: 'simmer', start: at(13), wait: { reason: 'inputs', steps: ['chop', 'brown'] } },
            { id: 'cook_pasta', start: at(18), wait: { reason: 'inputs', steps: ['boil_water'] } },
            { id: 'toss', start: at(28), wait: { reason: 'inputs', steps: ['simmer', 'cook_pasta'] } },
        ],
        overheld: [],
    });

    const simmering = play(pasta, [...LATE_CHOP, [13, 'done', 'chop'], [13, 'start', 'simmer']]);
    assert.deepEqual(next(pasta, simmering, at(14)), {
        start: [],
        running: [{ id: 'simmer', start: at(13), end: at(28), due: false }],
        upcoming: [
            { id: 'cook_pasta', start: at(18), wait: { reason: 'held', steps: ['simmer'] } },
            { id: 'toss', start: at(28), wait: { reason: 'inputs', steps: ['simmer', 'cook_pasta'] } },
        ],
        overheld: [],
    });
    assert.deepEqual(next(pasta, simmering, at(18)).start, ['cook_pasta']);
    assert.equal(next(pasta, simmering, at(28)).running[0].due, true);
});

test('names the equipment a step waits for', () => {
    const cook = { ...pasta, kitchen: { burner: 1 } };
    const state = play(cook, [[0, 'start', 'boil_water']]);
    const { start: now, upcoming } = next(cook, state, 0);
    assert.deepEqual(now, ['chop']);
    assert.deepEqual(upcoming.find(({ id }) => id === 'brown').wait, {
        reason: 'equipment', equipment: ['burner'], steps: ['boil_water'],
    });
});

test('offers a passive step while hands are busy', () => {
    const cook = cookOf({ stir: { minutes: 9, hands: true }, heat: { minutes: 3 }, cut: { minutes: 1, hands: true } });
    const state = play(cook, [[0, 'start', 'stir']]);
    assert.deepEqual(next(cook, state, 0).start, ['heat']);
});

test('ties go to the step listed first', () => {
    const step = { minutes: 5, hands: true };
    assert.deepEqual(next(cookOf({ b: step, a: step }), newState(cookOf({ b: step, a: step }).recipe), 0).start, ['b']);
});

const MUTUAL = cookOf({
    a: { minutes: 2, holds: 0 },
    b: { minutes: 3, holds: 0 },
    after_a: { minutes: 10, after: ['a'] },
    after_b: { minutes: 10, after: ['b'] },
    use_a: { minutes: 1, after: ['a', 'after_b'] },
    use_b: { minutes: 1, after: ['b', 'after_a'] },
});

test('rule 3: starts one of two steps that would wait for each other', () => {
    const fresh = newState(MUTUAL.recipe);
    const now = next(MUTUAL, fresh, 0);
    assert.deepEqual(now.start, ['b']);
    assert.deepEqual(now.upcoming.find(({ id }) => id === 'a').wait, {
        reason: 'held', steps: ['after_b'],
    });
    // Once something is running, the other one is held back as usual.
    assert.deepEqual(next(MUTUAL, play(MUTUAL, [[0, 'start', 'b']]), 0).start, []);
    assert.deepEqual(timeline(MUTUAL, fresh, 0), {
        a: '11-13', b: '0-3', after_a: '13-23', after_b: '3-13', use_a: '13-14', use_b: '23-24',
    });
});

test('a step is not held back for an input that waits for it', () => {
    const cook = cookOf({
        long: { minutes: 30 },
        stock: { minutes: 5, holds: 0 },
        reduce: { minutes: 10, after: ['stock'] },
        mix: { minutes: 1, after: ['stock', 'reduce'] },
    });
    assert.deepEqual(next(cook, newState(cook.recipe), 0).start, ['long', 'stock']);
});

test('warns when a result has waited too long, until it is used', () => {
    const cook = cookOf({
        sauce: { minutes: 5, holds: 2 }, serve: { minutes: 1, hands: true, after: ['sauce'] },
    });
    const state = play(cook, [[0, 'start', 'sauce'], [5, 'done', 'sauce']]);
    assert.deepEqual(next(cook, state, at(7)).overheld, []);
    assert.deepEqual(next(cook, state, at(8)).overheld, [{ id: 'sauce', since: at(7) }]);
    assert.deepEqual(next(cook, play(cook, [[8, 'start', 'serve']], state), at(9)).overheld, []);
});

test('a step that needs more than the kitchen has takes all of it', () => {
    const cook = cookOf({
        griddle: { minutes: 5, needs: ['burner', 'burner'] }, boil: { minutes: 3, needs: ['burner'] },
    }, { burner: 1 });
    assert.deepEqual(timeline(cook, newState(cook.recipe), 0), { griddle: '0-5', boil: '5-8' });
    assert.equal(forecast({ ...cook, kitchen: { burner: 3 } }, newState(cook.recipe), 0).finish, at(5));
});

test('a very long step does not slow the forecast down', () => {
    // `quick` stays held back by `cut`, which cannot start until `knead` ends.
    const cook = cookOf({
        knead: { minutes: 1e9, hands: true },
        cut: { minutes: 3, hands: true },
        quick: { minutes: 1, holds: 0 },
        mix: { minutes: 1, after: ['cut', 'quick'] },
    });
    const { steps } = forecast(cook, newState(cook.recipe), 0);
    assert.equal(steps[2].start, at(1e9 + 2));
});

// --- Actions

test('extend adds to the time left, or counts from now when the time is up', () => {
    const state = play(pasta, [[0, 'start', 'boil_water']]);
    const end = (after) => after.steps.boil_water.end;
    assert.equal(end(extend(state, 'boil_water', 2, at(5))), at(14));
    assert.equal(end(extend(state, 'boil_water', 2, at(12))), at(14));
    assert.equal(end(extend(state, 'boil_water', 2, at(20))), at(22));
});

test('undo restores exactly the state before each action, and actions change nothing in place', () => {
    const states = [freeze(newState(pasta.recipe))];
    const actions = [
        [0, 'start', 'boil_water'], [0, 'start', 'brown'], [8, 'done', 'brown'],
        [8, 'start', 'chop'], [12, 'extend', 'boil_water', 2], [13, 'extend', 'boil_water', 2],
        [15, 'done', 'boil_water'],
    ];
    for (const action of actions) states.push(freeze(play(pasta, [action], states.at(-1))));
    let state = JSON.parse(JSON.stringify(states.pop()));
    while (states.length) {
        state = undo(state);
        assert.deepEqual(state, states.pop());
    }
    assert.throws(() => undo(state), /nothing to undo/);
});

test('refuses actions that are not possible', () => {
    const fresh = newState(pasta.recipe);
    const busy = play(pasta, [[0, 'start', 'brown']]);
    assert.throws(() => start(pasta, fresh, 'constructor', 0), /no step/);
    assert.throws(() => start(pasta, fresh, 'toss', 0), /waiting for other steps/);
    assert.throws(() => start(pasta, busy, 'brown', 0), /is running/);
    assert.throws(() => start(pasta, busy, 'chop', 0), /hands/);
    assert.throws(() => start({ ...pasta, kitchen: { burner: 1 } }, busy, 'boil_water', 0), /equipment/);
    assert.throws(() => done(fresh, 'brown', 0), /is waiting/);
    assert.throws(() => extend(fresh, 'brown', 2, 0), /is waiting/);
    for (const minutes of [0, -1, 1.5, '2']) {
        assert.throws(() => extend(busy, 'brown', minutes, 0), RangeError);
    }
    for (const now of [undefined, NaN, '5']) {
        assert.throws(() => next(pasta, busy, now), RangeError);
        assert.throws(() => forecast(pasta, busy, now), RangeError);
        assert.throws(() => done(busy, 'brown', now), RangeError);
    }
    assert.throws(() => next({ ...pasta, kitchen: { burner: 0 } }, fresh, 0), RangeError);
});

// --- Random recipes

const RECIPES = 2500;

/** Check a finished timeline against the recipe, without using the engine's own helpers. */
function checkTimeline({ recipe, kitchen }, steps, label) {
    assert.deepEqual(steps.map(({ id }) => id), recipe.steps.map(({ id }) => id), label);
    const times = new Map(steps.map((step) => [step.id, step]));
    for (const { id, after } of recipe.steps) {
        assert.ok(times.get(id).start < times.get(id).end, `${label}: ${id} runs`);
        for (const input of after) {
            assert.ok(times.get(id).start >= times.get(input).end, `${label}: ${id} waits for ${input}`);
        }
    }
    // Use only ever rises when a step starts, so those are the only moments to look at.
    for (const { start: moment } of steps) {
        const active = recipe.steps.filter(({ id }) => (
            times.get(id).start <= moment && moment < times.get(id).end
        ));
        const hands = active.filter(({ attention }) => attention === 'hands_on');
        assert.ok(hands.length <= 1, `${label}: one hands-on step at a time`);
        const used = {};
        for (const name of active.flatMap(({ needs }) => needs)) used[name] = (used[name] ?? 0) + 1;
        for (const [name, count] of Object.entries(used)) {
            assert.ok(count <= (kitchen[name] ?? 1), `${label}: ${name} is not over-used`);
        }
    }
}

test(`${RECIPES} random recipes: forecasts keep every rule and never get stuck`, () => {
    for (let seed = 1; seed <= RECIPES; seed += 1) {
        const cook = randomCook(seed);
        const { steps, finish } = forecast(cook, newState(cook.recipe), 0);
        checkTimeline(cook, steps, `seed ${seed}`);
        for (const [i, step] of cook.recipe.steps.entries()) {
            const expected = at(scaleMinutes(cook.recipe, step, cook.servings));
            assert.equal(steps[i].end - steps[i].start, expected, `seed ${seed}: ${step.id}`);
        }
        assert.equal(finish, Math.max(...steps.map(({ end }) => end)));
        assert.ok(finish <= at(oneAtATime(cook)), `seed ${seed}: slower than one at a time`);
    }
});

test(`${RECIPES} random recipes: a cook who is early or late can always go on`, () => {
    for (let seed = 1; seed <= RECIPES; seed += 1) {
        const cook = randomCook(seed);
        const random = randomNumbers(seed + RECIPES);
        const ids = cook.recipe.steps.map(({ id }) => id);
        let state = newState(cook.recipe);
        let now = 0;
        const act = (after) => {
            assert.deepEqual(undo(after), state, `seed ${seed}: undo`);
            state = after;
        };
        // Each step is started and finished once, so the cook is over after this many turns.
        for (let turn = 0; ids.some((id) => state.steps[id].status !== 'done'); turn += 1) {
            assert.ok(turn < ids.length * 2, `seed ${seed}: stuck`);
            for (const id of next(cook, state, now).start) act(start(cook, state, id, now));
            const { running, upcoming } = next(cook, state, now);
            assert.ok(running.length, `seed ${seed}: nothing to do`);
            assert.equal(running.length + upcoming.length, ids.filter(
                (id) => state.steps[id].status !== 'done',
            ).length, `seed ${seed}: every step is shown`);
            const { id } = running[random.below(running.length)];
            now += 1 + random.below(at(15));
            if (random.below(4) === 0) act(extend(state, id, 2, now));
            assert.ok(forecast(cook, state, now).finish >= now, `seed ${seed}: finish in the past`);
            act(done(state, id, now));
        }
        checkTimeline(cook, forecast(cook, state, now).steps, `seed ${seed}`);
    }
});
