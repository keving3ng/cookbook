import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, mock, test } from 'node:test';

import { importPage } from '../../static/js/import-page.js';
import { splitRecipe } from '../../static/js/recipe-text.js';

const SOUP = {
    title: 'Leek soup',
    ingredients: ['3 leeks', 'Salt, to taste'],
    instructions: ['Slice the leeks.', 'Simmer them for 20 minutes.'],
};
const mainParts = ({ title, ingredients, instructions }) => ({ title, ingredients, instructions });

test('text with headings, bullets and step numbers is split', () => {
    const parts = splitRecipe(`
        Leek soup

        A soup for cold days. 3 leeks are plenty.
        Prep: 10 minutes
        Ingredients (serves 4):
        • 3 leeks
        - Salt, to taste

        METHOD
        1. Slice the leeks.
        Step 2: Simmer them for 20 minutes.

        Notes
        Freezes well.
    `);
    assert.deepEqual(mainParts(parts), SOUP);
    assert.equal(parts.servings, 4);
    assert.deepEqual(parts.notes, [
        'A soup for cold days. 3 leeks are plenty.', 'Prep: 10 minutes',
        'Ingredients (serves 4):', 'Freezes well.',
    ]);
});

test('text without headings is split by the look of its lines', () => {
    const parts = splitRecipe(
        'Leek soup\r\nServes 4\r\n30 minutes\r\n3 leeks\r\nSalt, to taste\r\nSlice the leeks.\r\nSimmer them for 20 minutes.',
    );
    assert.deepEqual(mainParts(parts), SOUP);
    assert.equal(parts.servings, 4);
    assert.deepEqual(parts.notes, ['Serves 4', '30 minutes']);
});

test('COOKBOOK-18: servings stated in words are found, so they are not guessed later', () => {
    const stated = (line) => splitRecipe(`Soup\n${line}\nIngredients\n3 leeks\nMethod\nCook.`).servings;
    for (const line of ['Serves four', 'Servings: Four', 'Feeds up to four', 'Four portions', 'Feeds 4', 'Serves 4']) {
        assert.equal(stated(line), 4, line);
    }
    assert.equal(splitRecipe('Soup\nIngredients (serves four)\n3 leeks\nMethod\nCook.').servings, 4);
    for (const line of ['A good soup.', 'It serves as one of my staples.', 'Makes one feel at home.']) {
        assert.equal(stated(line), null, line);
    }
});

test('one heading is enough', () => {
    const [ingredients, instructions] = [SOUP.ingredients.join('\n'), SOUP.instructions.join('\n')];
    assert.deepEqual(mainParts(splitRecipe(`Leek soup\nIngredients\n${ingredients}\n${instructions}`)), SOUP);
    assert.deepEqual(mainParts(splitRecipe(`Leek soup\n${ingredients}\nDirections:\n${instructions}`)), SOUP);
});

test('with an instructions heading, a sentence among the ingredients stays there', () => {
    const { ingredients } = splitRecipe('Soup\nIngredients\n3 leeks\nSalt and pepper to taste.\n1 onion\nMethod\nCook.');
    assert.deepEqual(ingredients, ['3 leeks', 'Salt and pepper to taste.', '1 onion']);
});

test('decimals and ranges are not mistaken for step numbers', () => {
    const { ingredients } = splitRecipe('Soup\nIngredients\n1.5 cups milk\n2-3 leeks\n½ onion\nMethod\nCook.');
    assert.deepEqual(ingredients, ['1.5 cups milk', '2-3 leeks', '½ onion']);
});

test('a tip between two steps does not end the steps', () => {
    const { instructions } = splitRecipe('Soup\nIngredients\n1 leek\nMethod\nChop.\nTip: use a sharp knife\nCook.');
    assert.deepEqual(instructions, ['Chop.', 'Tip: use a sharp knife', 'Cook.']);
});

test('a missing part is left empty and no text is lost', () => {
    assert.equal(splitRecipe('Ingredients\n1 leek').title, '');
    assert.equal(splitRecipe('2 eggs\n1 leek').title, '');
    assert.deepEqual(splitRecipe('Soup\nJust some words').notes, ['Just some words']);
    assert.deepEqual(mainParts(splitRecipe(' \n ')), { title: '', ingredients: [], instructions: [] });
});

// --- The page, with a fake server

const DRAFT = {
    status: 'draft',
    problems: [{ level: 'warning', message: 'guess' }, { level: 'error', message: 'loop' }],
};
let answers;
let calls;

beforeEach(() => {
    calls = [];
    answers = {
        'POST /api/recipes': [201, { id: 7, title: 'Leek soup' }],
        'POST /api/recipes/text': [201, { id: 7, title: 'Leek soup' }],
        'POST /api/recipes/7/draft': [201, DRAFT],
        'GET /api/recipes/7': [200, { id: 7, title: 'Leek soup' }],
        'GET /api/recipes/7/compiled': [404, { detail: 'Compiled recipe not found' }],
    };
    mock.method(globalThis, 'fetch', async (url, { method = 'GET', body } = {}) => {
        const key = `${method} ${url}`;
        calls.push([key, body && JSON.parse(body)]);
        if (answers[key] === 'lost') throw new TypeError('fetch failed');
        const [status, answer] = answers[key];
        return new Response(typeof answer === 'string' ? answer : JSON.stringify(answer), { status });
    });
    mock.method(console, 'error', () => {});
    globalThis.location = { assign: mock.fn() };
    globalThis.history = { replaceState: mock.fn() };
});
afterEach(() => {
    mock.restoreAll();
    delete globalThis.location;
    delete globalThis.history;
});

const asked = () => calls.map(([key]) => key);

function withLink() {
    const page = importPage(null);
    page.link = 'https://example.com/soup';
    return page;
}

test('a link is saved first and then drafted', async () => {
    const page = withLink();
    const adding = page.addLink();
    assert.equal(page.stage, 'saving');
    await page.addLink(); // A second tap does nothing.
    await adding;
    assert.deepEqual(calls[0], ['POST /api/recipes', { url: 'https://example.com/soup' }]);
    assert.deepEqual(asked(), ['POST /api/recipes', 'POST /api/recipes/7/draft']);
    assert.equal(page.stage, 'drafted');
    assert.deepEqual(page.problems.map(({ message }) => message), ['loop', 'guess']);
    assert.equal(globalThis.history.replaceState.mock.calls[0].arguments[2], '/import?recipe=7');
});

test('COOKBOOK-20: a draft the server already had is shown, not reported as missing', async () => {
    answers['POST /api/recipes/7/draft'] = [200, DRAFT];
    const page = withLink();
    await page.addLink();
    assert.deepEqual([page.stage, page.error, page.draft], ['drafted', '', DRAFT]);
});

test('pasted text is split, corrected, saved and drafted', async () => {
    const page = importPage(null);
    page.choose('text');
    page.pasted = 'Soup\nServes 4\nIngredients\n3 leeks\nSalt\nMethod\nCook.';
    page.split();
    page.parts.title = 'Leek soup';
    await page.addText();
    assert.deepEqual(calls[0], ['POST /api/recipes/text', {
        title: 'Leek soup', servings: 4, ingredients: ['3 leeks', 'Salt'], instructions: ['Cook.'],
        description: 'Serves 4',
    }]);
    assert.equal(page.stage, 'drafted');
});

test('a link that is already saved opens the existing recipe', async () => {
    answers['POST /api/recipes'] = [409, { detail: 'This link is already saved.', recipe_id: 3 }];
    await withLink().addLink();
    assert.deepEqual(globalThis.location.assign.mock.calls[0].arguments, ['/recipes/3']);
    assert.deepEqual(asked(), ['POST /api/recipes']);
});

test('a site that cannot be read says so, and the paste box can be opened', async () => {
    answers['POST /api/recipes'] = [400, { detail: 'No recipe could be found on that page.' }];
    const page = withLink();
    await page.addLink();
    assert.deepEqual([page.stage, page.recipe], ['input', null]);
    assert.equal(page.error, 'No recipe could be found on that page.');
    page.choose('text');
    assert.deepEqual([page.source, page.error], ['text', '']);
});

test('with drafting off the recipe stays saved, and trying again works once it is on', async () => {
    answers['POST /api/recipes/7/draft'] = [503, { detail: 'Drafting is off.' }];
    const page = withLink();
    await page.addLink();
    assert.deepEqual([page.stage, page.draftingOff, page.recipe.id], ['undrafted', true, 7]);
    assert.equal(page.error, 'Drafting is off.');
    answers['POST /api/recipes/7/draft'] = [201, DRAFT];
    await page.tryAgain();
    assert.deepEqual([page.stage, page.draftingOff, page.error], ['drafted', false, '']);
    assert.equal(asked().filter((key) => key === 'POST /api/recipes').length, 1);
});

test('trying again after a lost answer finds the draft instead of making another', async () => {
    answers['POST /api/recipes/7/draft'] = 'lost';
    const page = withLink();
    await page.addLink();
    assert.equal(page.stage, 'undrafted');
    assert.match(page.error, /connection to the server was lost/);
    answers['GET /api/recipes/7/compiled'] = [200, DRAFT];
    await page.tryAgain();
    assert.equal(page.stage, 'drafted');
    assert.equal(asked().filter((key) => key.endsWith('/draft')).length, 1);
});

test('an answer that is not JSON is a failure, never a success', async () => {
    for (const status of [200, 201, 502]) {
        answers['POST /api/recipes'] = [status, '<html>Bad gateway</html>'];
        const page = withLink();
        await page.addLink();
        assert.equal(page.stage, 'input');
        assert.match(page.error, /could not do that/);
    }
});

test('opening the page for a saved recipe shows its draft or offers to make one', async () => {
    const page = importPage(7);
    await page.init();
    assert.deepEqual([page.stage, page.error], ['undrafted', '']);
    answers['GET /api/recipes/7/compiled'] = [500, {}];
    await page.init();
    assert.equal(page.stage, 'undrafted');
    assert.notEqual(page.error, '');
    answers['GET /api/recipes/7/compiled'] = [200, DRAFT];
    await page.init();
    assert.equal(page.stage, 'drafted');
    answers['GET /api/recipes/7'] = [404, { detail: 'Recipe not found' }];
    await page.init();
    assert.deepEqual([page.stage, page.error], ['input', 'Recipe not found']);
    assert.ok(asked().every((key) => key.startsWith('GET')));
});

test('the template never shows HTML', () => {
    const template = readFileSync(new URL('../../templates/import.html', import.meta.url), 'utf8');
    assert.doesNotMatch(template, /x-html|innerHTML|\|\s*safe/);
});
