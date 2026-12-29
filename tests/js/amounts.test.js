import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';

import {
    exactShare, exactTotal, formatShare, formatTotal, pansMayBeTooSmall, parseAmount,
    scaleMinutes, stepParts,
} from '../../static/js/engine/amounts.js';

const FIXTURES = new URL('../../app/fixtures/recipes/', import.meta.url);
const fixtures = readdirSync(FIXTURES)
    .filter((name) => name.endsWith('.json'))
    .map((name) => JSON.parse(readFileSync(new URL(name, FIXTURES), 'utf8')));
const fixture = (title) => fixtures.find((recipe) => recipe.title === title);

/** A recipe for 4 with one ingredient, "x", and one step that uses `share` of it. */
function recipeWith(ingredient, share = '1') {
    const step = { id: 's', do: 'Add {x}', makes: 'mix', uses: [{ ingredient: 'x', share }], after: [] };
    return { servings: 4, ingredients: [{ id: 'x', name: 'x', unit: null, ...ingredient }], steps: [step] };
}

/** Show a total. `times` is the scale factor, in quarters because the recipe serves 4. */
function shown(amount, unit, { times = 1, units, ...rest } = {}) {
    return formatTotal(recipeWith({ amount, unit, ...rest }), 'x', times * 4, units);
}

const value = (text) => {
    const amount = parseAmount(text);
    return amount && `${amount.n}/${amount.d}`;
};

test('parses the same amounts as app/compiler/amounts.py', () => {
    const cases = {
        '400': '400/1', '1.5': '3/2', '0.1': '1/10', '1/2': '1/2', '2/4': '1/2', '1 1/2': '3/2',
        '½': '1/2', '1½': '3/2', '1 ½': '3/2', '⅞': '7/8', '0': '0/1',
    };
    for (const [text, expected] of Object.entries(cases)) assert.equal(value(text), expected, text);
    for (const text of [
        '', '-1', '1/0', '1e3', '1½½', '1/2½', '1.5 1/2', '1\n', '٣', '½ cup', 'a few', '1.', '.5',
        '1  ½', '1234567890', null, undefined, 4,
    ]) {
        assert.equal(parseAmount(text), null, JSON.stringify(text));
    }
});

test('the table in section 4 of the design', () => {
    assert.equal(shown('1 1/2', 'cup', { times: 2 }), '3 cups');
    assert.equal(shown('1/2', 'cup', { times: 2 }), '1 cup');
    assert.equal(shown('2', 'tsp', { times: 3 }), '2 tbsp');
    assert.equal(shown('1', 'tbsp', { times: 4 }), '1/4 cup');
    assert.equal(shown('5', 'tbsp'), '5 tbsp');
    assert.equal(shown('3/4', 'tsp', { times: 0.5 }), 'about 1/3 tsp');
    assert.equal(shown('350', 'g', { times: 1.5 }), '525 g');
    const butter = recipeWith({ amount: '60', unit: 'g' }, '2/3');
    assert.equal(formatShare(butter, butter.steps[0], 'x', 4), '40 g');
    assert.equal(shown('3', null, { times: 1.5, scale: 'whole' }), 'about 5');
    assert.equal(shown('2', 'cup', { grams_per_ml: '0.53', units: 'metric' }), '255 g');
});

test('fraction characters scale like written fractions', () => {
    assert.equal(shown('1½', 'cup', { times: 2 }), '3 cups');
    assert.equal(shown('½', 'cup', { times: 2 }), '1 cup');
});

test('step shares add up to the scaled total in every fixture', () => {
    assert.equal(fixtures.length, 3);
    for (const recipe of fixtures) {
        for (const times of [0.5, 1, 2, 3]) {
            const servings = recipe.servings * times;
            for (const { id, amount } of recipe.ingredients) {
                const total = exactTotal(recipe, id, servings);
                const shares = recipe.steps
                    .filter((step) => step.uses.some((use) => use.ingredient === id))
                    .map((step) => exactShare(recipe, step, id, servings));
                const label = `${recipe.title}, ${id}, times ${times}`;
                if (amount === null) {
                    assert.equal(total, null, label);
                    assert.ok(shares.every((share) => share === null), label);
                    continue;
                }
                // Cross-multiplied here so the check does not lean on the module's own adding.
                const sum = shares.reduce(
                    (a, b) => ({ n: a.n * b.d + b.n * a.d, d: a.d * b.d }), { n: 0n, d: 1n },
                );
                assert.equal(sum.n * total.d, total.n * sum.d, label);
                assert.ok(total.n > 0n, label);
            }
        }
    }
});

test('thirds and very long amounts stay exact', () => {
    const recipe = recipeWith({ amount: '999999999.999999999', unit: 'g' }, '1/3');
    recipe.steps.push({ ...recipe.steps[0], id: 't', uses: [{ ingredient: 'x', share: '2/3' }] });
    recipe.servings = 7;
    const [a, b] = recipe.steps.map((step) => exactShare(recipe, step, 'x', 3));
    const total = exactTotal(recipe, 'x', 3);
    assert.equal((a.n * b.d + b.n * a.d) * total.d, total.n * a.d * b.d);
});

test('a step that lists an ingredient twice shows both shares together', () => {
    const recipe = recipeWith({ amount: '60', unit: 'g' }, '1/3');
    recipe.steps[0].uses.push({ ingredient: 'x', share: '1/6' });
    assert.equal(formatShare(recipe, recipe.steps[0], 'x', 4), '30 g');
});

test('whole and fixed ingredients', () => {
    const eggs = (amount, times) => shown(amount, null, { times, scale: 'whole' });
    assert.equal(eggs('3', 1), '3');
    assert.equal(eggs('3', 2), '6');
    assert.equal(eggs('1', 1.5), 'about 2');
    assert.equal(eggs('1', 1.25), 'about 1');
    assert.equal(eggs('1', 0.25), 'about 1');
    assert.equal(shown('2', 'tsp', { times: 3, scale: 'fixed' }), '2 tsp');
    // The total was rounded, so a part of it is not exact either.
    const recipe = recipeWith({ amount: '3', unit: null, scale: 'whole' }, '1/2');
    assert.equal(formatShare(recipe, recipe.steps[0], 'x', 6), 'about 2 1/2');
});

test('weights and metric volumes round by size', () => {
    const cases = {
        '0.01': 'about 0.1', '0.05': '0.1', '2.5': '2.5', '3.14': '3.1', '5': '5', '9.94': '9.9',
        '9.96': '10', '10.4': '10', '10.5': '11', '99.6': '100', '100': '100', '102': '100',
        '102.5': '105', '997': '995',
    };
    for (const [amount, expected] of Object.entries(cases)) {
        assert.equal(shown(amount, 'g'), expected + ' g');
        assert.equal(shown(amount, 'ml'), expected + ' ml');
    }
    const large = { '998': '1', '1000': '1', '1234': '1.23', '1250': '1.25', '1500': '1.5', '10000': '10' };
    for (const [amount, expected] of Object.entries(large)) {
        assert.equal(shown(amount, 'g'), expected + ' kg');
        assert.equal(shown(amount, 'ml'), expected + ' l');
    }
    assert.equal(shown('1', 'kg', { times: 0.5 }), '500 g');
    assert.equal(shown('4', 'l', { times: 2 }), '8 l');
});

test('spoons, cups and counts show the nearest fraction', () => {
    assert.equal(shown('1/8', 'tsp'), '1/8 tsp');
    assert.equal(shown('1/100', 'tsp'), 'about 1/8 tsp');
    assert.equal(shown('3/16', 'tsp'), 'about 1/4 tsp');
    assert.equal(shown('7/8', 'cup'), 'about 1 cup');
    assert.equal(shown('1.9', 'cup'), 'about 2 cups');
    assert.equal(shown('1 1/3', 'cup'), '1 1/3 cups');
    assert.equal(shown('1', null, { times: 0.5 }), '1/2');
    assert.equal(shown('3', 'clove', { times: 0.5 }), '1 1/2 cloves');
    assert.equal(shown('1', 'can'), '1 can');
    assert.equal(shown('1', 'lb', { times: 1.5 }), '1 1/2 lb');
});

test('moves up a unit only when the result is exact', () => {
    assert.equal(shown('3', 'tsp'), '1 tbsp');
    assert.equal(shown('4 1/2', 'tsp'), '1 1/2 tbsp');
    assert.equal(shown('4', 'tsp'), '4 tsp');
    assert.equal(shown('12', 'tsp'), '1/4 cup');
    assert.equal(shown('2', 'tbsp'), '2 tbsp');
    assert.equal(shown('6', 'tbsp'), '6 tbsp');
    assert.equal(shown('8', 'tbsp'), '1/2 cup');
    assert.equal(shown('24', 'tbsp'), '1 1/2 cups');
});

test('metric', () => {
    const metric = (amount, unit, rest) => shown(amount, unit, { units: 'metric', ...rest });
    assert.equal(metric('1', 'cup'), '240 ml');
    assert.equal(metric('1', 'tbsp'), '15 ml');
    assert.equal(metric('5', 'cup'), '1.2 l');
    assert.equal(metric('2', 'tsp'), '2 tsp');
    assert.equal(metric('1/2', 'tbsp'), '1/2 tbsp');
    assert.equal(metric('1/32', 'cup'), '1/2 tbsp');
    assert.equal(metric('10', 'ml'), '10 ml');
    assert.equal(metric('1', 'oz'), '28 g');
    assert.equal(metric('1', 'lb'), '455 g');
    assert.equal(metric('3', 'clove'), '3 cloves');
    assert.equal(metric('2', 'tsp', { grams_per_ml: '1.2' }), '2 tsp');
});

test('a volume without a density is never a weight', () => {
    for (const unit of ['tsp', 'tbsp', 'cup', 'ml', 'l']) {
        for (const amount of ['1/8', '1', '7', '400']) {
            for (const units of ['written', 'metric']) {
                assert.doesNotMatch(shown(amount, unit, { units }), /\b(g|kg|oz|lb)$/);
            }
        }
    }
    assert.equal(shown('2', 'cup', { grams_per_ml: '0.53' }), '2 cups');
});

test('step text comes back as parts', () => {
    const pancakes = fixture('Buttermilk pancakes');
    const step = (id) => pancakes.steps.find((candidate) => candidate.id === id);
    assert.deepEqual(stepParts(pancakes, step('fry'), 8), [
        { type: 'text', text: 'Fry ' },
        { type: 'step', id: 'rest_batter', text: 'rested batter' },
        { type: 'text', text: ' in batches with ' },
        { type: 'ingredient', id: 'butter', amount: '40 g', name: 'butter', text: '40 g butter' },
        { type: 'text', text: ', keeping them warm in the oven' },
    ]);
    assert.deepEqual(stepParts(pancakes, step('serve'), 4).at(-1), {
        type: 'ingredient', id: 'syrup', amount: null, name: 'maple syrup', text: 'maple syrup',
    });
    assert.equal(
        stepParts(pancakes, step('mix_dry'), 4, 'metric').map((part) => part.text).join(''),
        'Whisk 255 g plain flour, 2 tsp baking powder, 30 ml sugar and 1/2 tsp salt',
    );
});

test('step text leaves markup alone', () => {
    const recipe = recipeWith({ name: '<b>x</b>', amount: '1' });
    recipe.steps[0].do = '<i>Add</i> {x} }{';
    assert.deepEqual(stepParts(recipe, recipe.steps[0], 4).map((part) => part.text), [
        '<i>Add</i> ', '1 <b>x</b>', ' }{',
    ]);
});

test('step times', () => {
    const minutes = (time, servings) => scaleMinutes({ servings: 4 }, { time }, servings);
    assert.equal(minutes({ minutes: 10, scale: 'fixed' }, 12), 10);
    assert.equal(minutes({ minutes: 5, scale: 'linear' }, 8), 10);
    assert.equal(minutes({ minutes: 5, scale: 'linear' }, 2), 3);
    assert.equal(minutes({ minutes: 5, scale: 'linear' }, 4), 5);
    const batches = { minutes: 8, scale: 'batches', servings_per_batch: 4 };
    assert.equal(minutes(batches, 1), 8);
    assert.equal(minutes(batches, 4), 8);
    assert.equal(minutes(batches, 5), 16);
    assert.equal(minutes(batches, 12), 24);
});

test('warns about pan size only above twice the servings', () => {
    assert.equal(pansMayBeTooSmall({ servings: 4 }, 8), false);
    assert.equal(pansMayBeTooSmall({ servings: 4 }, 9), true);
});

test('throws instead of showing a wrong amount', () => {
    for (const servings of [0, -1, 1.5, NaN, '4', undefined]) {
        assert.throws(() => formatTotal(recipeWith({ amount: '1' }), 'x', servings), RangeError);
        assert.throws(
            () => scaleMinutes({ servings: 4 }, { time: { minutes: 1, scale: 'fixed' } }, servings),
            RangeError,
        );
    }
    assert.throws(() => shown('a few', 'g'), /Cannot read/);
    assert.throws(() => shown('0', 'g'), /Cannot read/);
    assert.throws(() => shown(undefined, 'g'), /Cannot read/);
    assert.throws(() => shown('1', 'stone'), /Unknown unit/);
    assert.throws(() => shown('1', 'g', { units: 'imperial' }), /Unknown units/);
    const recipe = recipeWith({ amount: '1' });
    assert.throws(() => formatTotal(recipe, 'constructor', 4), /no ingredient/);
    recipe.steps[0].do = 'Add {@nothing}';
    assert.throws(() => stepParts(recipe, recipe.steps[0], 4), /no step/);
});
