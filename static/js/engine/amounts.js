/**
 * Scales and shows amounts and step times. The rules are in docs/design.md, section 4.
 *
 * Amounts are exact fractions, `{ n, d }` with BigInt parts in lowest terms, and are
 * rounded only while they are turned into text. Recipes are format 1 objects that
 * passed the validator. Anything this module cannot read throws, so that a wrong
 * amount is never shown.
 *
 * `units` is "written" (as the recipe has it) or "metric".
 */

// --- Exact fractions

function fraction(n, d = 1n) {
    let [a, b] = [n, d];
    while (b) [a, b] = [b, a % b];
    return { n: n / a, d: d / a };
}

const whole = (value) => fraction(BigInt(value));
const add = (a, b) => fraction(a.n * b.d + b.n * a.d, a.d * b.d);
const multiply = (a, b) => fraction(a.n * b.n, a.d * b.d);
const divide = (a, b) => fraction(a.n * b.d, a.d * b.n);
const compare = (a, b) => {
    const difference = a.n * b.d - b.n * a.d;
    return difference < 0n ? -1 : difference > 0n ? 1 : 0;
};
/** The nearest whole number, halves up, as a BigInt. */
const round = (a) => (2n * a.n + a.d) / (2n * a.d);

const ONE = whole(1);

// --- Reading amounts. Keep in step with app/compiler/amounts.py.

const FRACTION_CHARACTERS = new Map(Object.entries({
    '½': '1/2', '⅓': '1/3', '⅔': '2/3', '¼': '1/4', '¾': '3/4',
    '⅕': '1/5', '⅖': '2/5', '⅗': '3/5', '⅘': '4/5', '⅙': '1/6', '⅚': '5/6',
    '⅛': '1/8', '⅜': '3/8', '⅝': '5/8', '⅞': '7/8',
}));
const DECIMAL = /^([0-9]{1,9})(?:\.([0-9]{1,9}))?$/;
const FRACTION = /^(?:([0-9]{1,9}) )?([0-9]{1,9})\/([0-9]{1,9})$/;

/** Read "400", "1.5", "1/2", "1 1/2", "½" or "1½". Null if it is none of these. */
export function parseAmount(text) {
    if (typeof text !== 'string') return null;
    const character = FRACTION_CHARACTERS.get(text.at(-1));
    if (character) {
        text = `${text.slice(0, -1).replace(/ $/, '')} ${character}`.trimStart();
    }
    const decimal = DECIMAL.exec(text);
    if (decimal) {
        const [, units, decimals = ''] = decimal;
        return fraction(BigInt(units + decimals), 10n ** BigInt(decimals.length));
    }
    const match = FRACTION.exec(text);
    if (!match || BigInt(match[3]) === 0n) return null;
    return add(whole(match[1] ?? 0), fraction(BigInt(match[2]), BigInt(match[3])));
}

function readAmount(text) {
    const amount = parseAmount(text);
    if (!amount || amount.n === 0n) throw new RangeError(`Cannot read the amount "${text}"`);
    return amount;
}

/**
 * What is left of an ingredient after these shares, such as ["1/3", "1/2"]:
 * `{ left, over }`, where `left` is the unused part and `over` is how much too much is used.
 * Each is text such as "1/6", or null when there is none. Null if a share cannot be read.
 */
export function shareLeft(shares) {
    const amounts = shares.map(parseAmount);
    if (!amounts.every((amount) => amount?.n > 0n)) return null;
    const { n, d } = amounts.reduce(add, whole(0));
    const text = (part) => {
        const size = fraction(part, d);
        return size.d === 1n ? `${size.n}` : `${size.n}/${size.d}`;
    };
    return { left: n < d ? text(d - n) : null, over: n > d ? text(n - d) : null };
}

// --- Scaling

function checkServings(servings) {
    if (!Number.isSafeInteger(servings) || servings < 1) {
        throw new RangeError(`Servings must be a whole number, 1 or more, not ${servings}`);
    }
    return servings;
}

function findById(items, id, kind) {
    const item = items.find((candidate) => candidate.id === id);
    if (!item) throw new Error(`There is no ${kind} "${id}"`);
    return item;
}

/** The scaled total, and whether rounding to whole items changed it. Null means to taste. */
function scaleTotal(recipe, ingredient, servings) {
    const factor = divide(
        whole(checkServings(servings)), whole(checkServings(recipe.servings)),
    );
    if (ingredient.amount === null) return null;
    const written = readAmount(ingredient.amount);
    const scale = ingredient.scale ?? 'linear';
    if (scale === 'fixed') return { amount: written, rounded: false };
    const exact = multiply(written, factor);
    if (scale === 'linear') return { amount: exact, rounded: false };
    if (scale !== 'whole') throw new Error(`Unknown ingredient scale "${scale}"`);
    const items = fraction(round(exact) || 1n);
    return { amount: items, rounded: compare(items, exact) !== 0 };
}

/** One step's part of the scaled total. A step may list the same ingredient twice. */
function scaleShare(recipe, step, ingredient, servings) {
    const uses = step.uses.filter((use) => use.ingredient === ingredient.id);
    if (!uses.length) throw new Error(`Step "${step.id}" does not use "${ingredient.id}"`);
    const total = scaleTotal(recipe, ingredient, servings);
    if (!total) return null;
    const share = uses.map((use) => readAmount(use.share ?? '1')).reduce(add);
    return { ...total, amount: multiply(total.amount, share) };
}

/** An ingredient's exact scaled total, in its written unit. Null means to taste. */
export function exactTotal(recipe, ingredientId, servings) {
    const ingredient = findById(recipe.ingredients, ingredientId, 'ingredient');
    return scaleTotal(recipe, ingredient, servings)?.amount ?? null;
}

/** The exact amount of an ingredient one step uses, in its written unit. Null means to taste. */
export function exactShare(recipe, step, ingredientId, servings) {
    const ingredient = findById(recipe.ingredients, ingredientId, 'ingredient');
    return scaleShare(recipe, step, ingredient, servings)?.amount ?? null;
}

// --- Showing amounts. These return `{ text, about }`.

const GRAMS = new Map([
    ['g', '1'], ['kg', '1000'], ['oz', '28.35'], ['lb', '453.6'],
].map(([unit, grams]) => [unit, parseAmount(grams)]));
const MILLILITRES = new Map([
    ['ml', '1'], ['l', '1000'], ['tsp', '5'], ['tbsp', '15'], ['cup', '240'],
].map(([unit, ml]) => [unit, parseAmount(ml)]));
const SPOONS_AND_CUPS = new Set(['tsp', 'tbsp', 'cup']);
const PLURALS = new Map([['cup', 'cups'], ['clove', 'cloves'], ['can', 'cans']]);
const OTHER_UNITS = new Set(['oz', 'lb', 'clove', 'can', null]);

const SHOWN_FRACTIONS = ['1/8', '1/4', '1/3', '1/2', '2/3', '3/4'].map(parseAmount);
const SMALLEST_FRACTION = SHOWN_FRACTIONS[0];
const SMALLEST_CUP = parseAmount('1/4');
const LEAST_METRIC_ML = whole(15);

/** Round to a number of decimals and drop the zeros at the end. */
function decimalText(value, places) {
    const digits = round(multiply(value, whole(10 ** places))).toString().padStart(places + 1, '0');
    const [units, decimals] = [digits.slice(0, -places), digits.slice(-places)];
    return `${units}.${decimals}`.replace(/\.?0+$/, '');
}

/** Show an amount in g or ml, or in kg or l from 1000 up. */
function showMetric(value, small, large) {
    if (compare(value, whole(10)) < 0) {
        // Rounding would show "0 g" below this, which reads as "leave it out".
        const tiny = compare(value, parseAmount('0.05')) < 0;
        return { text: `${tiny ? '0.1' : decimalText(value, 1)} ${small}`, about: tiny };
    }
    const step = compare(value, whole(100)) <= 0 ? 1n : 5n;
    const rounded = round(divide(value, fraction(step))) * step;
    if (rounded < 1000n) return { text: `${rounded} ${small}`, about: false };
    return { text: `${decimalText(divide(value, whole(1000)), 2)} ${large}`, about: false };
}

/** The nearest amount a cook can measure: a whole number plus one of the shown fractions. */
function nearestShown(value) {
    if (compare(value, SMALLEST_FRACTION) < 0) return SMALLEST_FRACTION;
    const base = fraction(value.n / value.d);
    const choices = [base, ...SHOWN_FRACTIONS.map((part) => add(base, part)), add(base, ONE)];
    // Choices go up, so the first one whose midpoint with the next is above the value is
    // the nearest, and an exact tie goes up.
    return choices.find((choice, i) => (
        i === choices.length - 1
        || compare(multiply(value, whole(2)), add(choice, choices[i + 1])) < 0
    ));
}

const isShown = (value) => compare(nearestShown(value), value) === 0;

function showFractions(value, unit) {
    const shown = nearestShown(value);
    const items = shown.n / shown.d;
    const rest = shown.n % shown.d;
    const number = [items || !rest ? `${items}` : '', rest ? `${rest}/${shown.d}` : ''];
    const name = compare(shown, ONE) > 0 ? PLURALS.get(unit) ?? unit : unit;
    return {
        text: [...number, name].filter(Boolean).join(' '),
        about: compare(shown, value) !== 0,
    };
}

/** Show spoons and cups, moving up a unit when the result is exact. */
function showSpoons(value, unit) {
    const ml = multiply(value, MILLILITRES.get(unit));
    const cups = divide(ml, MILLILITRES.get('cup'));
    if (compare(cups, SMALLEST_CUP) >= 0 && isShown(cups)) return showFractions(cups, 'cup');
    if (unit === 'tsp') {
        const tablespoons = divide(ml, MILLILITRES.get('tbsp'));
        if (tablespoons.d <= 2n) return showFractions(tablespoons, 'tbsp');
    }
    return showFractions(value, unit);
}

function showAsWritten(value, unit) {
    if (SPOONS_AND_CUPS.has(unit)) return showSpoons(value, unit);
    if (unit === 'g' || unit === 'kg') {
        return showMetric(multiply(value, GRAMS.get(unit)), 'g', 'kg');
    }
    if (unit === 'ml' || unit === 'l') {
        return showMetric(multiply(value, MILLILITRES.get(unit)), 'ml', 'l');
    }
    if (OTHER_UNITS.has(unit)) return showFractions(value, unit);
    throw new Error(`Unknown unit "${unit}"`);
}

function showInMetric(value, unit, gramsPerMl) {
    if (GRAMS.has(unit)) return showMetric(multiply(value, GRAMS.get(unit)), 'g', 'kg');
    if (!MILLILITRES.has(unit)) return showAsWritten(value, unit);
    const ml = multiply(value, MILLILITRES.get(unit));
    if (compare(ml, LEAST_METRIC_ML) < 0) {
        if (unit !== 'cup') return showAsWritten(value, unit);
        return showSpoons(divide(ml, MILLILITRES.get('tsp')), 'tsp');
    }
    // Only a density from the recipe may turn a volume into a weight.
    if (gramsPerMl === undefined) return showMetric(ml, 'ml', 'l');
    return showMetric(multiply(ml, readAmount(gramsPerMl)), 'g', 'kg');
}

function show(scaled, ingredient, units) {
    if (units !== 'written' && units !== 'metric') throw new Error(`Unknown units "${units}"`);
    if (!scaled) return null;
    const { text, about } = units === 'metric'
        ? showInMetric(scaled.amount, ingredient.unit, ingredient.grams_per_ml)
        : showAsWritten(scaled.amount, ingredient.unit);
    return about || scaled.rounded ? `about ${text}` : text;
}

/** An ingredient's scaled total, such as "about 5" or "1 1/2 cups". Null means to taste. */
export function formatTotal(recipe, ingredientId, servings, units = 'written') {
    const ingredient = findById(recipe.ingredients, ingredientId, 'ingredient');
    return show(scaleTotal(recipe, ingredient, servings), ingredient, units);
}

/** The amount of an ingredient one step uses, such as "40 g". Null means to taste. */
export function formatShare(recipe, step, ingredientId, servings, units = 'written') {
    const ingredient = findById(recipe.ingredients, ingredientId, 'ingredient');
    return show(scaleShare(recipe, step, ingredient, servings), ingredient, units);
}

// --- Step text

/**
 * A step's instruction as a list of parts, in order:
 *
 *     { type: 'text', text }
 *     { type: 'ingredient', id, amount, name, text }   amount is null for "to taste"
 *     { type: 'step', id, text }                       text is what that step makes
 *
 * Joining every `text` gives the whole instruction. The text is untrusted: show it
 * with `x-text` or `textContent`, never as HTML.
 */
export function stepParts(recipe, step, servings, units = 'written') {
    // Splitting on a group puts the placeholder names at the odd positions.
    return step.do.split(/\{([^{}]*)\}/).flatMap((text, i) => {
        if (i % 2 === 0) return text ? [{ type: 'text', text }] : [];
        if (text.startsWith('@')) {
            const id = text.slice(1);
            return [{ type: 'step', id, text: findById(recipe.steps, id, 'step').makes }];
        }
        const { id, name } = findById(recipe.ingredients, text, 'ingredient');
        const amount = formatShare(recipe, step, id, servings, units);
        return [{
            type: 'ingredient', id, amount, name, text: amount === null ? name : `${amount} ${name}`,
        }];
    });
}

// --- Times

const divideRoundingUp = (a, b) => Number((a + b - 1n) / b);

/** A step's expected whole minutes for the wanted servings. */
export function scaleMinutes(recipe, step, servings) {
    const { minutes, scale, servings_per_batch: perBatch } = step.time;
    const wanted = BigInt(checkServings(servings));
    const written = BigInt(checkServings(recipe.servings));
    if (scale === 'fixed') return minutes;
    if (scale === 'linear') return divideRoundingUp(BigInt(minutes) * wanted, written);
    if (scale === 'batches') {
        return minutes * divideRoundingUp(wanted, BigInt(checkServings(perBatch)));
    }
    throw new Error(`Unknown time scale "${scale}"`);
}

/**
 * The opposite of `scaleMinutes`: what a step that took this long for these servings would
 * take as the recipe writes it, which is for its own servings or for one batch.
 */
export function unscaleSeconds(recipe, step, servings, seconds) {
    const { scale, servings_per_batch: perBatch } = step.time;
    checkServings(servings);
    if (scale === 'fixed') return seconds;
    if (scale === 'linear') return (seconds * checkServings(recipe.servings)) / servings;
    if (scale === 'batches') return seconds / Math.ceil(servings / checkServings(perBatch));
    throw new Error(`Unknown time scale "${scale}"`);
}

/** True above twice the recipe's servings, when the cook should be warned about pan size. */
export function pansMayBeTooSmall(recipe, servings) {
    return checkServings(servings) > 2 * checkServings(recipe.servings);
}
