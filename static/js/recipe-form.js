/**
 * The compiled recipe as a form: `readForm` opens a saved body, `toBody` turns the form back
 * into one, and the functions in between make the changes that touch more than one field.
 * No DOM access.
 *
 * What the cook types stays text, even when it is wrong, so that the server can say what is
 * wrong with it. There are no validation rules here.
 *
 * Ingredients and steps refer to each other by id. The cook never sees or changes an id, so
 * renaming cannot break a reference. Every item also has a `key`, which stays the same when
 * it moves and names its fields on the page, such as "s3.time.minutes".
 */

import { shareLeft } from './engine/amounts.js';

const ID = /^[a-z][a-z0-9_]*$/;
const PLACEHOLDER = /\{([^{}]*)\}/g;

const INGREDIENT_FIELDS = ['id', 'name', 'amount', 'unit', 'scale', 'grams_per_ml'];
const STEP_FIELDS = [
    'id', 'do', 'makes', 'uses', 'after', 'attention', 'time', 'needs', 'until', 'holds_min',
];
const TIME_FIELDS = ['minutes', 'scale', 'servings_per_batch', 'source'];

/** What each field is called on the page. */
const LABELS = {
    title: 'Title',
    servings: 'Servings',
    servings_source: 'Servings',
    ingredients: 'Ingredients',
    steps: 'Steps',
    name: 'Name',
    amount: 'Amount',
    unit: 'Unit',
    scale: 'When servings change',
    grams_per_ml: 'Grams per ml',
    share: 'Share',
    do: 'Instruction',
    makes: 'What it makes',
    uses: 'Ingredients used',
    after: 'Needs the results of',
    attention: 'Attention',
    minutes: 'Minutes',
    servings_per_batch: 'Servings per batch',
    source: 'Time',
    needs: 'Equipment',
    until: 'Done when',
    holds_min: 'Can wait',
};

let keys = 0;
const newKey = (kind) => `${kind}${++keys}`;

const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);
const tidy = (text) => text.trim().replace(/\s+/g, ' ');

/** An unused id made from a name, such as "red_onion" or "red_onion_2". */
function newId(name, items, kind) {
    const plain = name.normalize('NFKD').toLowerCase().replace(/\p{M}/gu, '')
        .replace(/[^a-z0-9]+/g, '_').replace(/^[_0-9]+|_+$/g, '').slice(0, 40);
    const base = plain || kind;
    const taken = new Set(items.map(({ id }) => id));
    let id = base;
    for (let number = 2; taken.has(id); number++) id = `${base}_${number}`;
    return id;
}

// --- Opening a saved body

/**
 * Turn a saved body into a form. The body may be a draft with any kind of mistake in it.
 *
 * `lost` says in plain words what the form cannot hold, so that nothing disappears quietly.
 */
export function readForm(body) {
    const lost = [];

    const text = (value, place) => {
        if (typeof value === 'string') return value;
        if (typeof value === 'number') return String(value);
        if (value !== undefined && value !== null) lost.push(`${place} could not be read.`);
        return '';
    };
    const list = (value, place) => {
        if (Array.isArray(value)) return value;
        if (value !== undefined) lost.push(`${place} could not be read.`);
        return [];
    };
    const objects = (value, place) => list(value, place).filter((item) => {
        if (!isObject(item)) lost.push(`An item in ${place} could not be read.`);
        return isObject(item);
    });
    const extras = (value, known, place) => {
        for (const name of Object.keys(value)) {
            if (!known.includes(name)) lost.push(`${place} had an unknown part "${name}".`);
        }
    };
    const choice = (value, choices, missing = '') => (
        value === undefined ? missing : choices.includes(value) ? value : ''
    );

    extras(body, ['format', 'title', 'servings', 'servings_source', 'ingredients', 'steps'], 'The recipe');

    const ingredients = objects(body.ingredients, 'the ingredients').map((item, index) => {
        const place = `Ingredient ${index + 1}`;
        extras(item, INGREDIENT_FIELDS, place);
        // Empty means "to taste", so a missing amount must not turn into that unseen.
        if (item.amount === undefined || item.amount === '') lost.push(`${place} had no amount. It is now to taste.`);
        return {
            key: newKey('i'),
            id: item.id,
            name: text(item.name, `The name of ingredient ${index + 1}`),
            amount: text(item.amount, `The amount of ingredient ${index + 1}`),
            unit: text(item.unit, `The unit of ingredient ${index + 1}`),
            scale: choice(item.scale, ['linear', 'whole', 'fixed'], 'linear'),
            density: text(item.grams_per_ml, `The grams per ml of ingredient ${index + 1}`),
        };
    });

    const steps = objects(body.steps, 'the steps').map((item, index) => {
        const place = `step ${index + 1}`;
        extras(item, STEP_FIELDS, `Step ${index + 1}`);
        if (item.time !== undefined && !isObject(item.time)) {
            lost.push(`The time of ${place} could not be read.`);
        }
        const time = isObject(item.time) ? item.time : {};
        extras(time, TIME_FIELDS, `The time of ${place}`);
        return {
            key: newKey('s'),
            id: item.id,
            do: text(item.do, `The instruction of ${place}`),
            makes: text(item.makes, `What ${place} makes`),
            uses: objects(item.uses, `the ingredients of ${place}`).map((use) => {
                extras(use, ['ingredient', 'share'], `An ingredient of ${place}`);
                return {
                    key: newKey('u'),
                    ingredient: text(use.ingredient, `An ingredient of ${place}`),
                    share: use.share === undefined ? '1' : text(use.share, `A share in ${place}`),
                };
            }),
            after: list(item.after, `What ${place} needs`).map((id) => ({
                key: newKey('a'), id: text(id, `A result ${place} needs`),
            })),
            attention: choice(item.attention, ['hands_on', 'passive']),
            minutes: text(time.minutes, `The minutes of ${place}`),
            timeScale: choice(time.scale, ['fixed', 'linear', 'batches']),
            perBatch: text(time.servings_per_batch, `The servings per batch of ${place}`),
            source: time.source === 'estimated' ? 'estimated' : 'recipe',
            needs: list(item.needs, `The equipment of ${place}`).map((name) => ({
                key: newKey('n'), name: text(name, `A piece of equipment of ${place}`),
            })),
            until: text(item.until, `The cue of ${place}`),
            holds: text(item.holds_min, `How long ${place} can wait`),
        };
    });

    const form = {
        title: text(body.title, 'The title'),
        servings: text(body.servings, 'The servings'),
        servingsSource: body.servings_source === 'estimated' ? 'estimated' : 'recipe',
        ingredients,
        steps,
    };
    repairIds(form);
    return { form, lost };
}

/**
 * Give every item a unique, well formed id. The page does not show ids, so the cook could
 * not correct one. References follow the item that had the id first.
 */
function repairIds({ ingredients, steps }) {
    const repair = (items, kind, nameOf, follow) => {
        const seen = new Set();
        const broken = items.filter((item) => {
            const fine = typeof item.id === 'string' && ID.test(item.id) && !seen.has(item.id);
            if (fine) seen.add(item.id);
            return !fine;
        });
        const followed = new Set();
        for (const item of broken) {
            const old = item.id;
            item.id = newId(nameOf(item), items, kind);
            if (typeof old !== 'string' || seen.has(old) || followed.has(old)) continue;
            followed.add(old);
            steps.forEach((step) => follow(step, old, item.id));
        }
    };
    repair(ingredients, 'ingredient', ({ name }) => name, (step, old, id) => {
        for (const use of step.uses) if (use.ingredient === old) use.ingredient = id;
        step.do = replacePlaceholder(step.do, old, `{${id}}`);
    });
    repair(steps, 'step', ({ makes }) => makes, (step, old, id) => {
        for (const input of step.after) if (input.id === old) input.id = id;
        step.do = replacePlaceholder(step.do, `@${old}`, `{@${id}}`);
    });
}

// --- Back to a body

/** Whole numbers become numbers. Anything else stays as typed, for the server to refuse. */
const toNumber = (text) => (/^[0-9]{1,15}$/.test(text.trim()) ? Number(text) : text.trim());

/** The form as a format 1 body. */
export function toBody(form) {
    return {
        format: 1,
        title: tidy(form.title),
        servings: toNumber(form.servings),
        ...(form.servingsSource === 'estimated' && { servings_source: 'estimated' }),
        ingredients: form.ingredients.map((item) => ({
            id: item.id,
            name: tidy(item.name),
            amount: tidy(item.amount) || null,
            unit: item.unit || null,
            scale: item.scale,
            ...(item.density.trim() && { grams_per_ml: tidy(item.density) }),
        })),
        steps: form.steps.map((step) => ({
            id: step.id,
            do: step.do.trim(),
            makes: tidy(step.makes),
            uses: step.uses.map(({ ingredient, share }) => ({ ingredient, share: tidy(share) })),
            after: step.after.map(({ id }) => id),
            attention: step.attention,
            time: {
                minutes: toNumber(step.minutes),
                scale: step.timeScale,
                ...(step.timeScale === 'batches' && step.perBatch.trim()
                    && { servings_per_batch: toNumber(step.perBatch) }),
                source: step.source,
            },
            needs: step.needs.map(({ name }) => name),
            ...(step.until.trim() && { until: tidy(step.until) }),
            ...(step.holds.trim() && { holds_min: toNumber(step.holds) }),
        })),
    };
}

// --- Names

const byId = (items, id) => items.find((item) => item.id === id);

/** An ingredient's name, or its id when there is no such ingredient. */
export const ingredientName = (form, id) => {
    const item = byId(form.ingredients, id);
    return item ? tidy(item.name) || 'unnamed ingredient' : id;
};

/** What a step makes, or its id when there is no such step. */
export const stepName = (form, id) => {
    const step = byId(form.steps, id);
    return step ? tidy(step.makes) || 'unnamed step' : id;
};

/** "Step 2: sauce", or the bare id when there is no such step. */
export const stepTitle = (form, id) => {
    const index = form.steps.findIndex((step) => step.id === id);
    return index < 0 ? id : `Step ${index + 1}: ${stepName(form, id)}`;
};

/** Equipment is stored like "large_pan", so that every step means the same pan. */
export const equipmentName = (stored) => stored.replaceAll('_', ' ');

// --- Placeholders in instructions

/** The replacement is a function, because "$&" in a plain one has a special meaning. */
function replacePlaceholder(text, name, replacement) {
    return text.replaceAll(`{${name}}`, () => replacement);
}

/** Whether an instruction shows an ingredient, or a step's result as "@id". */
export const isShown = (step, name) => (
    [...step.do.matchAll(PLACEHOLDER)].some((match) => match[1] === name)
);

/** Show an ingredient or a result ("@id") at the end of the instruction, unless it is there. */
export function showInInstruction(step, name) {
    if (!isShown(step, name)) step.do = `${step.do.trimEnd()} {${name}}`.trimStart();
}

// --- Changes

function removeByKey(items, key) {
    const index = items.findIndex((item) => item.key === key);
    if (index >= 0) items.splice(index, 1);
}

export function addIngredient(form, name) {
    const item = {
        key: newKey('i'),
        id: newId(name, form.ingredients, 'ingredient'),
        name: tidy(name),
        amount: '',
        unit: '',
        scale: 'linear',
        density: '',
    };
    form.ingredients.push(item);
    return item;
}

export function addStep(form, makes) {
    const step = {
        key: newKey('s'),
        id: newId(makes, form.steps, 'step'),
        do: '',
        makes: tidy(makes),
        uses: [],
        after: [],
        attention: 'hands_on',
        minutes: '',
        timeScale: 'fixed',
        perBatch: '',
        source: 'recipe',
        needs: [],
        until: '',
        holds: '',
    };
    form.steps.push(step);
    return step;
}

/** The shares of one ingredient, in step order: `[{ use, step }]`. */
export const sharesOf = (form, id) => form.steps.flatMap((step) => (
    step.uses.filter((use) => use.ingredient === id).map((use) => ({ use, step }))
));

/** What is left of an ingredient. See `shareLeft`. */
export const leftOf = (form, id) => (
    shareLeft(sharesOf(form, id).map(({ use }) => tidy(use.share)))
);

/** Use what is left of an ingredient in a step, or all of it when nothing is known to be left. */
export function addUse(form, step, id) {
    step.uses.push({ key: newKey('u'), ingredient: id, share: leftOf(form, id)?.left ?? '1' });
    showInInstruction(step, id);
}

/** Stop using an ingredient in a step. The instruction keeps its name as plain words. */
export function removeUse(form, step, { key, ingredient }) {
    removeByKey(step.uses, key);
    if (step.uses.some((use) => use.ingredient === ingredient)) return;
    step.do = replacePlaceholder(step.do, ingredient, ingredientName(form, ingredient));
}

export function addAfter(step, id) {
    step.after.push({ key: newKey('a'), id });
}

/** Stop needing a step's result. The instruction keeps what it makes as plain words. */
export function removeAfter(form, step, { key, id }) {
    removeByKey(step.after, key);
    if (step.after.some((input) => input.id === id)) return;
    step.do = replacePlaceholder(step.do, `@${id}`, stepName(form, id));
}

export function addNeed(step, name) {
    step.needs.push({ key: newKey('n'), name: tidy(name).toLowerCase().replaceAll(' ', '_') });
}

export function removeNeed(step, { key }) {
    removeByKey(step.needs, key);
}

/** Remove an ingredient everywhere. */
export function removeIngredient(form, { key, id }) {
    for (const { use, step } of sharesOf(form, id)) removeUse(form, step, use);
    removeByKey(form.ingredients, key);
}

/** Remove a step everywhere. */
export function removeStep(form, { key, id }) {
    for (const step of form.steps) {
        for (const input of step.after.filter((other) => other.id === id)) {
            removeAfter(form, step, input);
        }
    }
    removeByKey(form.steps, key);
}

/** Move a step up (-1) or down (1). Does nothing at either end. */
export function moveStep(form, { key }, by) {
    const from = form.steps.findIndex((step) => step.key === key);
    if (from + by < 0 || from + by >= form.steps.length) return;
    form.steps.splice(from + by, 0, ...form.steps.splice(from, 1));
}

// --- Problems from the server

/** The page field a problem's path means, and the last part of the path. */
function locate(form, path) {
    const [, kind, index, rest = ''] = /^(ingredients|steps)\[(\d+)\]\.?(.*)$/.exec(path) ?? [];
    const item = kind && form[kind][index];
    if (!item) return { field: path in LABELS ? path : 'title', label: LABELS[path] ?? 'Recipe' };
    const place = kind === 'steps'
        ? stepTitle(form, item.id)
        : ingredientName(form, item.id);
    const at = (field, name) => ({ field, label: LABELS[name] ? `${place}, ${LABELS[name]}` : place });

    if (kind === 'ingredients') {
        return rest && rest !== 'id' ? at(`${item.key}.${rest}`, rest) : at(`${item.key}.shares`, '');
    }
    const [, list, position, part] = /^(uses|after|needs)\[(\d+)\]\.?(.*)$/.exec(rest) ?? [];
    const row = list && item[list][position];
    if (row) return at(part === 'share' ? `${row.key}.share` : row.key, part === 'share' ? part : list);
    if (rest === 'time') return at(`${item.key}.time.minutes`, 'minutes');
    return at(`${item.key}.${rest}`, rest.replace('time.', ''));
}

/** Use the names on the page in a message, instead of ids and the names of stored fields. */
function inPageWords(form, path, message) {
    if (path === 'ingredients') return message; // It quotes the original recipe.
    const aboutSteps = path === 'steps' || /\.(after\[\d+\]|do)$/.test(path);
    const items = aboutSteps ? form.steps : form.ingredients;
    const nameOf = aboutSteps ? stepName : ingredientName;
    return message
        .replace(/"([a-z][a-z0-9_]*)"/g, (quoted, word) => (
            byId(items, word) ? `"${nameOf(form, word)}"` : LABELS[word] ? `"${LABELS[word]}"` : quoted
        ))
        .replace(/, or null\.$/, ', or empty.');
}

const GROUPS = ['error', 'warning', 'estimated'];

/**
 * The server's problems for this form, for the page: errors, then warnings, then estimated
 * times. `field` is the id of the element to go to and stays right when items move.
 */
export function viewProblems(form, problems) {
    return problems.map(({ level, path, message }) => ({
        ...locate(form, path),
        group: path.endsWith('.time.source') && level === 'warning' ? 'estimated' : level,
        message: inPageWords(form, path, message),
    })).sort((a, b) => GROUPS.indexOf(a.group) - GROUPS.indexOf(b.group));
}
