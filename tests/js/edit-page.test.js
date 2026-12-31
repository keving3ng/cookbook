import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, mock, test } from 'node:test';

import { editPage } from '../../static/js/edit-page.js';
import { shareLeft } from '../../static/js/engine/amounts.js';
import {
    addIngredient, addStep, addUse, leftOf, moveStep, readForm, removeAfter, removeIngredient,
    removeStep, removeUse, toBody, viewProblems,
} from '../../static/js/recipe-form.js';

const fixture = (name) => JSON.parse(readFileSync(
    new URL(`../../app/fixtures/recipes/${name}.json`, import.meta.url), 'utf8',
));
const pasta = fixture('sausage-pasta');
const formOf = (body) => readForm(structuredClone(body)).form;
const stepOf = (form, id) => form.steps.find((step) => step.id === id);

// --- The form

test('opening and saving a recipe changes nothing but written-out defaults', () => {
    for (const name of ['sausage-pasta', 'buttermilk-pancakes', 'shakshuka']) {
        const body = fixture(name);
        const { form, lost } = readForm(body);
        const expected = structuredClone(body);
        for (const item of expected.ingredients) item.scale ??= 'linear';
        for (const step of expected.steps) {
            step.time.source ??= 'recipe';
            for (const use of step.uses) use.share ??= '1';
        }
        assert.deepEqual(toBody(form), expected);
        assert.deepEqual(lost, []);
    }
});

test('what the cook types stays as it is, so the server can refuse it', () => {
    const form = formOf(pasta);
    form.servings = 'four';
    form.ingredients[0].amount = 'lots';
    form.ingredients[1].amount = ' ';
    form.steps[0].minutes = '1.5';
    form.steps[0].holds = '0';
    const body = toBody(form);
    assert.equal(body.servings, 'four');
    assert.deepEqual(body.ingredients.slice(0, 2).map(({ amount }) => amount), ['lots', null]);
    assert.equal(body.steps[0].time.minutes, '1.5');
    assert.equal(body.steps[0].holds_min, 0);
});

test('renaming keeps every reference', () => {
    const form = formOf(pasta);
    form.ingredients[1].name = 'shallot';
    stepOf(form, 'chop').makes = 'chopped shallot';
    const body = toBody(form);
    assert.equal(body.ingredients[1].id, 'onion');
    assert.deepEqual(body.steps.map(({ uses, after }) => [uses.length, after]),
        pasta.steps.map(({ uses, after }) => [uses.length, after]));
});

test('a broken draft opens, and says what it leaves out', () => {
    const { form, lost } = readForm({
        title: ['x'], extra: 1, servings: 2,
        ingredients: ['salt', { id: 'a', name: 'oil', unit: 'sprig' }],
        steps: [{ id: 's', uses: 'oil', after: [3], time: 5, note: 'hi' }],
    });
    assert.equal(form.ingredients[0].unit, 'sprig');
    assert.equal(form.steps[0].attention, '');
    for (const part of [/title/, /"extra"/, /ingredients could not/, /no amount/, /time of step 1/, /"note"/]) {
        assert.ok(lost.some((text) => part.test(text)), `${part} in ${lost}`);
    }
    assert.doesNotThrow(() => readForm({ ingredients: null, steps: {} }));
});

test('bad and repeated ids are repaired together with their references', () => {
    const body = structuredClone(pasta);
    body.ingredients[1].id = 'Red onion';
    body.steps[1].uses[0].ingredient = 'Red onion';
    body.steps[1].do = 'Dice {Red onion} and mince {garlic}';
    body.ingredients.push({ ...body.ingredients[2], name: 'more garlic' });
    const repaired = toBody(formOf(body));
    assert.equal(repaired.steps[1].uses[0].ingredient, 'onion');
    assert.equal(repaired.steps[1].do, 'Dice {onion} and mince {garlic}');
    assert.deepEqual(repaired.ingredients.map(({ id }) => id).filter((id) => /garlic/.test(id)),
        ['garlic', 'more_garlic']);
});

test('new items get their own ids, whatever they are called', () => {
    const form = formOf(pasta);
    const ids = ['Onion', 'Crème fraîche', '7 spice', '塩'].map((name) => addIngredient(form, name).id);
    assert.deepEqual(ids, ['onion_2', 'creme_fraiche', 'spice', 'ingredient']);
    assert.equal(addStep(form, 'sauce').id, 'sauce');
});

test('removing an ingredient or a step leaves plain words, never a loose reference', () => {
    const form = formOf(pasta);
    form.ingredients[1].name = 'onion $& x';
    removeIngredient(form, form.ingredients[1]);
    assert.equal(stepOf(form, 'chop').do, 'Dice onion $& x and mince {garlic}');
    removeStep(form, stepOf(form, 'chop'));
    const simmer = stepOf(form, 'simmer');
    assert.match(simmer.do, /^Add chopped onion and garlic and \{tomatoes\}/);
    assert.deepEqual(simmer.after.map(({ id }) => id), ['brown']);
    removeAfter(form, simmer, simmer.after[0]);
    assert.match(simmer.do, /to browned sausage and simmer/);
});

test('adding an ingredient to a step uses what is left and shows it once', () => {
    const form = formOf(pasta);
    const [simmer, toss] = [stepOf(form, 'simmer'), stepOf(form, 'toss')];
    simmer.uses[0].share = '2/3';
    assert.deepEqual(leftOf(form, 'tomatoes'), { left: '1/3', over: null });
    addUse(form, toss, 'tomatoes');
    assert.equal(toss.uses[0].share, '1/3');
    assert.match(toss.do, / \{tomatoes\}$/);
    removeUse(form, toss, toss.uses[0]);
    assert.match(toss.do, / chopped tomatoes$/);
});

test('what is left of an ingredient is exact', () => {
    assert.deepEqual(shareLeft(['1/3', '1/3', '1/3']), { left: null, over: null });
    assert.deepEqual(shareLeft(['0.1', '1/2']), { left: '2/5', over: null });
    assert.deepEqual(shareLeft(['1', '½']), { left: null, over: '1/2' });
    assert.deepEqual(shareLeft([]), { left: '1', over: null });
    assert.equal(shareLeft(['1/2', 'some']), null);
    assert.equal(shareLeft(['0']), null);
});

test('steps move one place and stop at the ends', () => {
    const form = formOf(pasta);
    const [first] = form.steps;
    moveStep(form, first, -1);
    assert.equal(form.steps[0], first);
    moveStep(form, first, 1);
    assert.deepEqual(form.steps.slice(0, 2).map(({ id }) => id), ['chop', 'boil_water']);
});

test('problems come first by how bad they are, in the words on the page', () => {
    const form = formOf(pasta);
    const [chop, simmer] = [form.steps[1], form.steps[3]];
    const seen = viewProblems(form, [
        { level: 'warning', path: 'steps[1].time.source', message: 'Guess.' },
        { level: 'warning', path: 'ingredients', message: 'The original recipe lists "onion", but' },
        { level: 'error', path: 'ingredients[4]', message: 'No step uses "tomatoes".' },
        { level: 'error', path: 'steps[3].uses[0].share', message: '"share" must be text.' },
        { level: 'error', path: 'steps[3].after[1]', message: 'Loop: "chop", "brown".' },
        { level: 'error', path: 'steps[3].holds_min', message: '"holds_min" must be 0.' },
        { level: 'error', path: 'steps[3].time', message: '"time" is missing.' },
        { level: 'error', path: 'title', message: '"title" is missing.' },
        { level: 'error', path: 'nowhere[9]', message: 'x' },
    ]);
    assert.deepEqual(seen.map(({ field }) => field), [
        `${form.ingredients[4].key}.shares`, `${simmer.uses[0].key}.share`, simmer.after[1].key,
        `${simmer.key}.holds_min`, `${simmer.key}.time.minutes`, 'title', 'title',
        'ingredients', `${chop.key}.time.source`,
    ]);
    assert.equal(seen[0].message, 'No step uses "chopped tomatoes".');
    assert.equal(seen[2].message, 'Loop: "chopped onion and garlic", "browned sausage".');
    assert.equal(seen[3].message, '"Can wait" must be 0.');
    assert.equal(seen[3].label, 'Step 4: sauce, Can wait');
    assert.match(seen[7].message, /lists "onion"/);
    assert.deepEqual(seen.map(({ group }) => group).slice(-2), ['warning', 'estimated']);
});

// --- The page, with a fake server

const PAGE = '/api/recipes/7';
const SAVE = `PUT ${PAGE}/compiled`;
const NEWEST = `GET ${PAGE}/compiled`;
const CHECK = `POST ${PAGE}/compiled/check`;
const error = { level: 'error', path: 'ingredients[2]', message: 'No step uses "garlic".' };
let answers;
let calls;

beforeEach(() => {
    calls = [];
    answers = {
        [`GET ${PAGE}`]: [200, { url: 'manual:1', title: 'Pasta', servings: 4, ingredients: [], instructions: [] }],
        [NEWEST]: [200, { revision: 3, status: 'draft', body: pasta }],
        [`GET ${PAGE}/compiled?status=ready`]: [404, {}],
        [CHECK]: [200, { problems: [] }],
        [SAVE]: ({ base_revision: base, status }) => [200, { revision: base + 1, status }],
    };
    mock.method(globalThis, 'fetch', async (url, { method = 'GET', body } = {}) => {
        const key = `${method} ${url}`;
        const sent = body && JSON.parse(body);
        calls.push([key, sent]);
        const answer = typeof answers[key] === 'function' ? await answers[key](sent) : answers[key];
        if (answer === 'lost') throw new TypeError('fetch failed');
        return new Response(JSON.stringify(answer[1]), { status: answer[0] });
    });
    mock.method(console, 'error', () => {});
    // The tests call check() themselves.
    mock.method(globalThis, 'setTimeout', () => 0);
    globalThis.confirm = mock.fn(() => true);
});
afterEach(() => {
    mock.restoreAll();
    delete globalThis.confirm;
});

async function open() {
    const page = editPage(7);
    page.goTo = mock.fn();
    await page.init();
    if (page.form) await page.check();
    return page;
}

async function rename(page, title) {
    page.form.title = title;
    page.changed();
    await page.check();
}

const saves = () => calls.filter(([key]) => key === SAVE).map(([, sent]) => sent);

test('mark ready is off while there are errors, and says why', async () => {
    answers[CHECK] = [200, { problems: [error] }];
    const page = await open();
    assert.equal(page.notReady, 'Fix 1 error before marking it ready.');
    assert.equal(page.view, null);
    await page.save('ready');
    assert.deepEqual(saves(), []);

    answers[CHECK] = [200, { problems: [] }];
    await rename(page, 'Fixed');
    assert.equal(page.notReady, '');
    assert.equal(page.view.timeline.total, '30 minutes');
    await page.save('ready');
    assert.deepEqual([page.revision, page.status, page.dirty, page.hasReady], [4, 'ready', false, true]);
    assert.equal(saves()[0].base_revision, 3);
});

test('mark ready waits for the check, and a failed check is not a pass', async () => {
    const page = await open();
    page.form.title = 'New';
    page.changed();
    assert.match(page.notReady, /Checking/);
    answers[CHECK] = 'lost';
    await page.check();
    assert.match(page.notReady, /could not be checked/);
    await page.save('ready');
    assert.deepEqual(saves(), []);
});

test('an older check that answers late is ignored', async () => {
    const page = await open();
    let release;
    answers[CHECK] = () => new Promise((resolve) => { release = resolve; });
    const slow = page.check();
    answers[CHECK] = [200, { problems: [error] }];
    await page.check();
    release([200, { problems: [] }]);
    await slow;
    assert.equal(page.errors, 1);
});

test('a newer save by someone else keeps the edits and can be saved over', async () => {
    const page = await open();
    await rename(page, 'Mine');
    answers[SAVE] = [409, { detail: 'Changed.' }];
    answers[NEWEST] = [200, { revision: 5, status: 'ready', body: { ...pasta, title: 'Theirs' } }];
    await page.save('ready');
    assert.equal(page.newer.revision, 5);
    assert.deepEqual([page.form.title, page.dirty, page.revision], ['Mine', true, 3]);

    answers[SAVE] = [200, { revision: 6, status: 'ready' }];
    await page.saveOverNewer();
    assert.deepEqual([saves().at(-1).base_revision, saves().at(-1).body.title], [5, 'Mine']);
    assert.deepEqual([page.newer, page.dirty, page.status], [null, false, 'ready']);
});

test('the newer version replaces the edits only when the cook agrees', async () => {
    const page = await open();
    await rename(page, 'Mine');
    answers[SAVE] = [409, {}];
    answers[NEWEST] = [200, { revision: 5, status: 'draft', body: { ...pasta, title: 'Theirs' } }];
    await page.save('draft');
    globalThis.confirm = () => false;
    page.takeNewer();
    assert.equal(page.form.title, 'Mine');
    globalThis.confirm = () => true;
    page.takeNewer();
    assert.deepEqual([page.form.title, page.revision, page.dirty], ['Theirs', 5, false]);
});

test('a save whose answer got lost is recognised, not reported as someone else', async () => {
    const page = await open();
    await rename(page, 'Mine');
    answers[SAVE] = 'lost';
    await page.save('draft');
    assert.match(page.saveError, /still here/);
    assert.equal(page.dirty, true);
    answers[SAVE] = [409, {}];
    answers[NEWEST] = [200, { revision: 4, status: 'draft', body: saves()[0].body }];
    await page.save('draft');
    assert.deepEqual([page.newer, page.dirty, page.revision], [null, false, 4]);
});

test('typing during a save stays unsaved', async () => {
    const page = await open();
    await rename(page, 'One');
    const saving = page.save('draft');
    page.form.title = 'Two';
    page.changed();
    await saving;
    assert.equal(saves()[0].body.title, 'One');
    assert.equal(page.dirty, true);
});

test('leaving warns only when there are unsaved changes', async () => {
    const page = await open();
    const leave = () => {
        const event = { preventDefault: mock.fn(), target: { closest: () => ({ target: '' }) } };
        page.warnBeforeLeaving(event);
        const closing = event.preventDefault.mock.callCount();
        page.warnBeforeLink(event);
        return [closing, event.preventDefault.mock.callCount() - closing];
    };
    assert.deepEqual(leave(), [0, 0]);
    await rename(page, 'Mine');
    globalThis.confirm = () => false;
    assert.deepEqual(leave(), [1, 1]);
    globalThis.confirm = () => true;
    assert.deepEqual(leave(), [1, 0]);
    assert.deepEqual(leave(), [0, 0]); // Already agreed, so the browser does not ask again.
});

test('editing a ready recipe says the earlier version can still be cooked', async () => {
    answers[NEWEST] = [200, { revision: 3, status: 'ready', body: pasta }];
    answers[`GET ${PAGE}/compiled?status=ready`] = answers[NEWEST];
    const page = await open();
    assert.match(page.statusText, /ready to cook/);
    assert.match(page.notReady, /is ready to cook/);
    await rename(page, 'Mine');
    assert.match(page.statusText, /still cook the earlier version/);
    assert.equal(page.notReady, '');
});

test('only a clear "none" opens an empty form', async () => {
    answers[NEWEST] = [500, {}];
    let page = await open();
    assert.equal(page.form, null);
    assert.notEqual(page.error, '');
    answers[NEWEST] = [404, {}];
    page = await open();
    assert.deepEqual([page.revision, page.form.title, page.form.servings], [0, 'Pasta', '4']);
});

test('typed minutes are no longer a guess', async () => {
    const page = await open();
    const [step] = page.form.steps;
    step.source = 'estimated';
    page.setMinutes(step, '9');
    assert.deepEqual([step.minutes, step.source], ['9', 'recipe']);
});

test('COOKBOOK-18: guessed servings are a warning until the cook confirms or changes them', async () => {
    const guessed = { ...pasta, servings_source: 'estimated' };
    const warning = { level: 'warning', path: 'servings_source', message: 'A guess.' };
    answers[NEWEST] = [200, { revision: 3, status: 'draft', body: guessed }];
    // Like the real server, which warns about the mark and nothing else.
    answers[CHECK] = ({ body }) => [200, { problems: body.servings_source === 'estimated' ? [warning] : [] }];
    const clear = {
        confirm: (page) => { page.form.servingsSource = 'recipe'; },
        change: (page) => page.setServings('6'),
    };
    for (const [how, servings] of [['confirm', 4], ['change', 6]]) {
        const page = await open();
        assert.deepEqual([page.lost, page.dirty, page.body.servings_source], [[], false, 'estimated']);
        assert.equal(page.groups[0].title, 'Worth a look');
        assert.equal(page.problemAt('servings_source'), 'A guess.');
        assert.equal(page.problems[0].label, 'Servings');

        clear[how](page);
        page.changed();
        await page.check();
        assert.deepEqual(page.problems, []);
        assert.equal(page.dirty, true); // so the cook can save it
        await page.save('draft');
        assert.deepEqual([saves().at(-1).body.servings, 'servings_source' in saves().at(-1).body], [servings, false]);
    }
});

test('the template never shows HTML and never binds "disabled" to text', () => {
    for (const name of ['edit', '_timeline']) {
        const template = readFileSync(new URL(`../../templates/${name}.html`, import.meta.url), 'utf8');
        assert.doesNotMatch(template, /x-html|innerHTML|\|\s*safe/);
        // Alpine reads an empty string as "disabled", so these must be made true or false.
        assert.doesNotMatch(template, /:disabled="(?!Boolean)[^"]*(saving|notReady)/);
    }
});
