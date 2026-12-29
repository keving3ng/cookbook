import assert from 'node:assert/strict';
import { afterEach, beforeEach, mock, test } from 'node:test';

import { homePage } from '../../static/js/home-page.js';

let stored;
let lists;
let deleteStatus;
let listStatus;
/** Searches whose answer is held back until the test calls the function kept here. */
let held;
/** Called after each list answer has been made. */
let afterList;

const store = (count) => {
    stored = Array.from({ length: count }, (_, i) => ({ id: count - i, title: `Recipe ${count - i}` }));
};
const json = (body, status = 200) => new Response(JSON.stringify(body), { status });

/** Answers like app/api/recipes.py: 100 recipes unless asked otherwise, never over 500. */
async function fakeServer(input, { method = 'GET' } = {}) {
    const url = new URL(input, 'http://cookbook.test');
    if (method === 'DELETE') {
        if (deleteStatus === 'lost') throw new TypeError('fetch failed');
        if (deleteStatus !== 204) return json({ detail: 'no' }, deleteStatus);
        stored = stored.filter(({ id }) => id !== Number(url.pathname.split('/').at(-1)));
        return new Response(null, { status: 204 });
    }
    const search = url.searchParams.get('search') ?? '';
    const skip = Number(url.searchParams.get('skip') ?? 0);
    const limit = Number(url.searchParams.get('limit') ?? 100);
    lists.push({ search, skip, limit });
    if (limit < 1 || limit > 500) return json({ detail: 'bad limit' }, 422);
    const status = listStatus;
    const found = stored.filter(({ title }) => title.includes(search));
    const answer = json({ recipes: found.slice(skip, skip + limit), total: found.length }, status);
    afterList();
    if (search in held) await new Promise((resolve) => { held[search] = resolve; });
    return answer;
}

beforeEach(() => {
    lists = [];
    held = {};
    deleteStatus = 204;
    listStatus = 200;
    afterList = () => {};
    mock.method(globalThis, 'fetch', fakeServer);
    mock.method(console, 'error', () => {});
    globalThis.confirm = mock.fn(() => true);
    globalThis.alert = mock.fn();
});
afterEach(() => {
    mock.restoreAll();
    delete globalThis.confirm;
    delete globalThis.alert;
});

const opened = async (count) => {
    store(count);
    const page = homePage();
    await page.init();
    return page;
};
const ids = (page) => page.recipes.map(({ id }) => id);
const storedIds = () => stored.map(({ id }) => id);

test('with 101 recipes the count says 101 and Show more reaches the last one', async () => {
    const page = await opened(101);
    assert.equal(page.total, 101);
    assert.equal(page.recipes.length, 100);
    await page.showMore();
    assert.deepEqual(ids(page), storedIds());
    assert.equal(page.total, 101);
});

test('more recipes than one answer can hold are all reachable', async () => {
    const page = await opened(620);
    while (page.recipes.length < page.total) await page.showMore();
    assert.deepEqual(ids(page), storedIds());
});

test('a list that changes between two answers is read again', async () => {
    const page = await opened(620);
    for (let i = 0; i < 5; i += 1) await page.showMore();
    afterList = () => {
        afterList = () => {};
        stored = stored.slice(1);
    };
    await page.showMore();
    assert.deepEqual(ids(page), storedIds());
    assert.equal(page.total, 619);
});

test('a new search starts at the first page and counts its matches', async () => {
    const page = await opened(301);
    await page.showMore();
    page.searchQuery = 'Recipe 1';
    await page.search();
    assert.equal(page.total, 111);
    assert.equal(page.recipes.length, 100);
});

test('when Show more fails the list stays and it can be tried again', async () => {
    const page = await opened(101);
    listStatus = 500;
    await page.showMore();
    assert.equal(page.recipes.length, 100);
    assert.match(page.loadError, /Could not load/);
    assert.equal(page.loading, false);
    listStatus = 200;
    await page.showMore();
    assert.equal(page.recipes.length, 101);
    assert.equal(page.loadError, '');
});

test('a failed search shows an error, not the recipes of the search before', async () => {
    const page = await opened(3);
    listStatus = 500;
    page.searchQuery = 'Recipe 2';
    await page.search();
    assert.deepEqual(page.recipes, []);
    assert.equal(page.shownQuery, null);
    assert.match(page.loadError, /Could not load/);
});

for (const refusal of [500, 404, 'lost']) {
    test(`a delete answered with ${refusal} shows an error and keeps the recipe`, async () => {
        const page = await opened(3);
        deleteStatus = refusal;
        await page.deleteRecipe(2);
        assert.equal(globalThis.alert.mock.callCount(), 1);
        assert.deepEqual(ids(page), [3, 2, 1]);
        assert.equal(page.total, 3);
    });
}

test('a delete keeps as many recipes on screen and shows no error', async () => {
    const page = await opened(250);
    await page.showMore();
    await page.deleteRecipe(250);
    assert.equal(globalThis.alert.mock.callCount(), 0);
    assert.equal(page.total, 249);
    assert.deepEqual(ids(page), storedIds().slice(0, 200));
});

test('a deleted recipe goes away even if the list cannot be loaded again', async () => {
    const page = await opened(3);
    listStatus = 500;
    await page.deleteRecipe(2);
    assert.deepEqual(ids(page), [3, 1]);
    assert.equal(page.total, 2);
});

test('nothing is deleted without a yes', async () => {
    const page = await opened(3);
    globalThis.confirm = () => false;
    await page.deleteRecipe(2);
    assert.equal(stored.length, 3);
});

for (const olderStatus of [200, 500]) {
    test(`a late ${olderStatus} answer to an older search changes nothing`, async () => {
        const page = await opened(30);
        held['Recipe 1'] = null;
        listStatus = olderStatus;
        page.searchQuery = 'Recipe 1';
        const older = page.search();
        listStatus = 200;
        page.searchQuery = 'Recipe 25';
        await page.search();
        held['Recipe 1']();
        await older;
        assert.deepEqual(ids(page), [25]);
        assert.equal(page.total, 1);
        assert.equal(page.loadError, '');
    });
}

test('an older answer does not end the loading of a newer search', async () => {
    const page = await opened(30);
    held['Recipe 1'] = null;
    held['Recipe 25'] = null;
    page.searchQuery = 'Recipe 1';
    const older = page.search();
    page.searchQuery = 'Recipe 25';
    const newer = page.search();
    held['Recipe 1']();
    await older;
    assert.equal(page.replacing, true);
    held['Recipe 25']();
    await newer;
    assert.equal(page.replacing, false);
    assert.deepEqual(ids(page), [25]);
});
