import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, mock, test } from 'node:test';

import { readCookLink } from '../../static/js/cook-link.js';
import { recipePage } from '../../static/js/recipe-page.js';
import { durationText, viewRecipe } from '../../static/js/recipe-view.js';

const fixture = (name) => JSON.parse(readFileSync(
    new URL(`../../app/fixtures/recipes/${name}.json`, import.meta.url), 'utf8',
));
const pasta = fixture('sausage-pasta');
const pancakes = fixture('buttermilk-pancakes');

const totals = (view) => view.ingredients.map(({ amount, name }) => `${amount} ${name}`.trim());
const texts = (view) => view.steps.map(({ parts }) => parts.map(({ text }) => text).join(''));

test('pasta for 8 shows doubled amounts everywhere and takes 43 minutes', () => {
    const view = viewRecipe(pasta, 8, 'written');
    assert.deepEqual(totals(view), [
        '8 l water', '2 onion', '6 cloves garlic', '800 g sausage meat',
        '1.6 kg chopped tomatoes', '700 g dried pasta',
    ]);
    assert.deepEqual(texts(view), [
        'Bring 8 l water to the boil',
        'Dice 2 onion and mince 6 cloves garlic',
        'Brown 800 g sausage meat, breaking it up',
        'Add chopped onion and garlic and 1.6 kg chopped tomatoes to browned sausage and simmer',
        'Cook 700 g dried pasta in boiling water',
        'Drain cooked pasta and toss with sauce',
    ]);
    assert.equal(view.timeline.total, '43 minutes');
    assert.equal(view.timeline.handsOn, '28 minutes');
});

test('the timeline lists steps by start time and keeps their step numbers', () => {
    const { rows, ticks } = viewRecipe(pasta, 4, 'written').timeline;
    assert.deepEqual(rows.map(({ number, name, when }) => `${number} ${name}: ${when}`), [
        '1 boiling water: 0 to 12 min, background',
        '3 browned sausage: 0 to 8 min, hands-on',
        '2 chopped onion and garlic: 8 to 13 min, hands-on',
        '4 sauce: 13 to 28 min, background',
        '5 cooked pasta: 18 to 28 min, background',
        '6 dinner: 28 to 30 min, hands-on',
    ]);
    assert.deepEqual([rows[0].left, rows[0].width], [0, 40]);
    assert.equal(rows.at(-1).left + rows.at(-1).width, 100);
    assert.deepEqual(ticks.map(({ minutes }) => minutes), [0, 5, 10, 15, 20, 25, 30]);
});

test('the time axis stays readable for very short and very long recipes', () => {
    for (const minutes of [1, 7, 43, 61, 500, 10_000, 100_000]) {
        const step = { ...pasta.steps[0], time: { minutes, scale: 'fixed' } };
        const recipe = { ...pasta, ingredients: [pasta.ingredients[0]], steps: [step] };
        const { ticks } = viewRecipe(recipe, 4, 'written').timeline;
        assert.ok(ticks.length >= 2 && ticks.length <= 7, `${minutes}: ${ticks.length} marks`);
    }
});

test('metric changes the ingredient list and the steps', () => {
    const view = viewRecipe(pancakes, 4, 'metric');
    assert.ok(totals(view).includes('255 g plain flour'));
    assert.ok(totals(view).includes('maple syrup, to taste'));
    assert.match(texts(view)[2], /^Whisk 255 g plain flour,/);
});

test('guessed times and large batches are pointed out', () => {
    const guessed = structuredClone(pasta);
    guessed.steps[0].time.source = 'estimated';
    assert.equal(viewRecipe(guessed, 4, 'written').steps[0].time, 'about 12 minutes, background');
    assert.equal(viewRecipe(pasta, 8, 'written').smallPans, false);
    assert.equal(viewRecipe(pasta, 9, 'written').smallPans, true);
});

test('durations are in words', () => {
    assert.deepEqual([1, 43, 60, 61, 125].map(durationText), [
        '1 minute', '43 minutes', '1 hour', '1 hour 1 minute', '2 hours 5 minutes',
    ]);
});

// --- The page, with a fake server

const original = { url: 'https://example.com/pasta', title: 'Pasta', ingredients: ['350 g pasta'] };
let answers;

beforeEach(() => {
    answers = {
        '/api/recipes/7': [200, original],
        '/api/recipes/7/compiled?status=ready': [200, { body: pasta }],
    };
    mock.method(globalThis, 'fetch', async (url) => {
        const [status, body] = answers[url];
        return new Response(JSON.stringify(body), { status });
    });
    mock.method(console, 'error', () => {});
});
afterEach(() => mock.restoreAll());

async function open() {
    const page = recipePage(7);
    await page.init();
    assert.equal(page.loading, false);
    return page;
}

test('servings and units change the whole view together', async () => {
    const page = await open();
    assert.deepEqual([page.servings, page.units, page.notice], [4, 'written', '']);
    page.update(8, 'metric');
    assert.deepEqual([page.servings, page.units], [8, 'metric']);
    assert.deepEqual(page.view, viewRecipe(pasta, 8, 'metric'));
    page.update(0, 'metric');
    assert.equal(page.servings, 8);
});

test('Cook links to the cook screen with the chosen servings and units', async () => {
    const page = await open();
    assert.equal(page.cookUrl, '/recipes/7/cook?servings=4&units=written');
    page.update(8, 'metric');
    assert.equal(page.cookUrl, '/recipes/7/cook?servings=8&units=metric');
    assert.deepEqual(readCookLink(new URL(page.cookUrl, 'http://x').search), { servings: 8, units: 'metric' });
});

test('a recipe with no ready version says so and keeps its original text', async () => {
    answers['/api/recipes/7/compiled?status=ready'] = [404, {}];
    const page = await open();
    assert.equal(page.view, null);
    assert.match(page.notice, /has not been compiled yet/);
    assert.deepEqual(page.recipe, original);
});

test('a failed load is not reported as "not compiled"', async () => {
    answers['/api/recipes/7/compiled?status=ready'] = [500, {}];
    const page = await open();
    assert.equal(page.view, null);
    assert.match(page.notice, /Could not work out the amounts/);
    assert.deepEqual(page.recipe, original);
});

test('a compiled recipe that cannot be read falls back to the original text', async () => {
    const broken = structuredClone(pasta);
    broken.ingredients[0].amount = 'lots';
    answers['/api/recipes/7/compiled?status=ready'] = [200, { body: broken }];
    const page = await open();
    assert.equal(page.view, null);
    assert.match(page.notice, /Could not work out the amounts/);
});

test('a missing recipe shows an error', async () => {
    answers['/api/recipes/7'] = [404, {}];
    const page = await open();
    assert.equal(page.recipe, null);
    assert.equal(page.error, 'Recipe not found');
});

test('only web addresses are linked as the original', async () => {
    const page = await open();
    assert.equal(page.originalUrl, 'https://example.com/pasta');
    for (const url of ['manual:123', 'javascript:alert(1)']) {
        page.recipe = { ...original, url };
        assert.equal(page.originalUrl, null);
    }
});

test('markup in recipe text is passed on unchanged, and the template never shows HTML', () => {
    const hostile = structuredClone(pasta);
    hostile.ingredients[0].name = '<b>x</b>';
    hostile.steps[0].do = '<b>x</b> {water}';
    const view = viewRecipe(hostile, 4, 'written');
    assert.equal(totals(view)[0], '4 l <b>x</b>');
    assert.equal(texts(view)[0], '<b>x</b> 4 l <b>x</b>');

    const template = readFileSync(new URL('../../templates/recipe.html', import.meta.url), 'utf8');
    assert.doesNotMatch(template, /x-html|innerHTML/);
});
