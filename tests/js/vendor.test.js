import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

const read = (path) => readFile(new URL(`../../${path}`, import.meta.url));

test('Alpine is the unmodified 3.13.3 build', async () => {
    const script = await read('static/vendor/alpinejs-3.13.3/cdn.min.js');
    const hash = createHash('sha256').update(script).digest('hex');
    assert.equal(hash, 'c8fa8ff457abdcd212f37a07ef2f292c999011dffabcaa577fb1e1e0076ca658');
    assert.match(script.toString(), /version:"3\.13\.3"/);
});

test('Alpine ships with its licence', async () => {
    const licence = await read('static/vendor/alpinejs-3.13.3/LICENSE.md');
    assert.match(licence.toString(), /MIT License[\s\S]*Caleb Porzio/);
});
