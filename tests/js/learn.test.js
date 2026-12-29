import assert from 'node:assert/strict';
import { test } from 'node:test';

import { begin, tap } from '../../static/js/cook-session.js';
import { MINUTE } from '../../static/js/engine/plan.js';
import { stepTimings, suggestTimes, withMinutes } from '../../static/js/engine/learn.js';

const T0 = Date.UTC(2026, 11, 29, 18);
const recipeWith = (time, servings = 4) => ({
    format: 1, title: 'Soup', servings, ingredients: [],
    steps: [{
        id: 'chop', do: 'Chop', makes: 'onion', uses: [], after: [], needs: [],
        attention: 'hands_on', time,
    }],
});
const fixed = (minutes) => recipeWith({ minutes, scale: 'fixed' });
const cook = (actual, expected = 5, servings = 4) => ({
    step_id: 'chop', servings, expected_seconds: expected * 60, actual_seconds: actual * 60,
});
/** What is suggested after these cooks, the latest first. */
const suggest = (recipe, ...cooks) => (
    suggestTimes(recipe, { servings: cooks[0].servings, steps: [cooks[0]] }, cooks)
        .map(({ minutes }) => minutes)
);

test('three cooks at 9 minutes for a 5 minute step suggest 9, two do not', () => {
    assert.deepEqual(suggest(fixed(5), cook(9), cook(9), cook(9)), [9]);
    assert.deepEqual(suggest(fixed(5), cook(9), cook(9)), []);
    assert.deepEqual(suggest(fixed(5), cook(3), cook(3), cook(3)), [3]);
});

test('three cooks that disagree in direction suggest nothing', () => {
    assert.deepEqual(suggest(fixed(5), cook(9), cook(2), cook(9)), []);
});

test('the suggestion is the median of the last three only', () => {
    assert.deepEqual(suggest(fixed(5), cook(8), cook(20), cook(9), cook(40), cook(40)), [9]);
    assert.deepEqual(suggest(fixed(5), cook(5), cook(9), cook(9), cook(9)), []);
    assert.deepEqual(suggest(fixed(5), cook(9), cook(9), cook(9), cook(5)), [9]);
});

test('exactly 20% is not enough', () => {
    assert.deepEqual(suggest(fixed(5), cook(9), cook(9), cook(6)), []);
    assert.deepEqual(suggest(fixed(5), cook(9), cook(9), cook(6.1)), [9]);
    assert.deepEqual(suggest(fixed(5), cook(3), cook(3), cook(4)), []);
});

test('only cooks with servings within 25% count', () => {
    assert.deepEqual(suggest(fixed(5), cook(9), cook(9, 5, 5), cook(9, 5, 3)), [9]);
    assert.deepEqual(suggest(fixed(5), cook(9), cook(9, 5, 6), cook(9)), []);
    assert.deepEqual(suggest(fixed(5), cook(9), cook(2, 5, 8), cook(9), cook(9)), [9]);
});

test('a time that scales is compared at the servings cooked and converted back', () => {
    const linear = recipeWith({ minutes: 5, scale: 'linear' });
    assert.deepEqual(suggest(linear, ...Array(3).fill(cook(18, 10, 8))), [9]);
    assert.deepEqual(suggest(linear, ...Array(3).fill(cook(10, 10, 8))), []);
    // 8, 10 and 6 servings are 2, 2.5 and 1.5 times the recipe.
    assert.deepEqual(suggest(linear, cook(18, 10, 8), cook(22.5, 13, 10), cook(13.5, 8, 6)), [9]);
    const batches = recipeWith({ minutes: 5, scale: 'batches', servings_per_batch: 4 });
    assert.deepEqual(suggest(batches, ...Array(3).fill(cook(27, 15, 9))), [9]);
});

test('a time corrected since is not suggested again, but goes on learning', () => {
    assert.deepEqual(suggest(fixed(9), cook(9), cook(9), cook(9)), []);
    assert.deepEqual(suggest(fixed(9), cook(12, 9), cook(9), cook(9)), []);
    assert.deepEqual(suggest(fixed(9), cook(12, 9), cook(12, 9), cook(12, 9)), [12]);
    // Older cooks that matched the time of their day are no reason to go back to it.
    assert.deepEqual(suggest(fixed(20), cook(12, 20), cook(5), cook(5)), []);
});

test('a change that whole minutes round away, or turn round, is not suggested', () => {
    assert.deepEqual(suggest(fixed(1), ...Array(3).fill(cook(1.3, 1))), []);
    assert.deepEqual(suggest(fixed(1), ...Array(3).fill(cook(0.1, 1))), []);
    const linear = recipeWith({ minutes: 2, scale: 'linear' });
    assert.deepEqual(suggest(linear, ...Array(3).fill(cook(0.75, 1, 1))), []);
});

test('a step that this cook left out, or that is gone, gets no suggestion', () => {
    const cooks = Array(3).fill(cook(9));
    assert.deepEqual(suggestTimes(fixed(5), { servings: 4, steps: [] }, cooks), []);
    const renamed = fixed(5);
    renamed.steps[0].id = 'slice';
    assert.deepEqual(suggest(renamed, ...cooks), []);
});

test('an accepted time changes only that step, and is no longer a guess', () => {
    const recipe = recipeWith({ minutes: 5, scale: 'linear', source: 'estimated' });
    const before = structuredClone(recipe);
    assert.deepEqual(withMinutes(recipe, 'chop', 9).steps[0].time, {
        minutes: 9, scale: 'linear', source: 'recipe',
    });
    assert.deepEqual(recipe, before);
});

// --- What is logged

/** Finish the only step after these minutes, with "2 more minutes" tapped at `extendAt`. */
function finishAt(minutes, { recipe = fixed(5), servings = 4, extendAt } = {}) {
    let session = begin({ recipe, revision: 1, servings, units: 'written' }, T0);
    if (extendAt) session = tap(session, 'extend', 'chop', T0 + extendAt * MINUTE);
    session = tap(session, 'done', 'chop', T0 + minutes * MINUTE);
    return stepTimings(session, session.state);
}

test('the log has the real time and the time expected for the servings cooked', () => {
    const recipe = recipeWith({ minutes: 5, scale: 'linear' });
    assert.deepEqual(finishAt(17.5, { recipe, servings: 8 }), [
        { step_id: 'chop', expected_seconds: 600, actual_seconds: 1050 },
    ]);
});

test('a step confirmed more than 30 minutes after its timer ended is left out', () => {
    assert.equal(finishAt(35).length, 1);
    assert.deepEqual(finishAt(35.1), []);
    // More time moves the timer's end, but not what was expected.
    assert.deepEqual(finishAt(37, { extendAt: 5 }), [
        { step_id: 'chop', expected_seconds: 300, actual_seconds: 2220 },
    ]);
    assert.deepEqual(finishAt(37.1, { extendAt: 5 }), []);
});

test('a clock that was set back gives no time to learn from', () => {
    assert.deepEqual(finishAt(-1), []);
});
