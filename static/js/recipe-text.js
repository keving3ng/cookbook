/**
 * Splits pasted recipe text into its parts. No DOM access.
 *
 * This is a guess that the cook checks before saving, so every line has to end up somewhere:
 * what fits nowhere else goes to the notes.
 */

const HEADINGS = {
    ingredients: /^(?:(?:the )?ingredients?(?: list)?|what you(?:'|’)?(?:ll)? (?:will )?need|you(?:'|’)?(?:ll)? (?:will )?need|shopping list)$/i,
    instructions: /^(?:(?:cooking |the )?(?:instructions?|directions?|method|preparation|steps|procedure)|how to (?:make|cook|prepare)(?: \S+){0,4}|what to do)$/i,
    notes: /^(?:(?:(?:recipe|cook(?:'|’)?s|chef(?:'|’)?s) )?(?:notes?|tips?)|nutrition(?:al)?(?: facts| info(?:rmation)?)?|equipment|storage)$/i,
};
const BULLET = /^(?:[•◦▪▢☐□✓*·‣●○–—-]\s*)+(?=\S)/u;
const NUMBERING = /^(?:step\s+\d{1,2}\s*(?:[.):–—-]\s*|$)|\d{1,2}[.)]\s+)/i;
const AMOUNT = /^[\d¼½¾⅐-⅞]/;
const DURATION = /^\d[\d\s–-]*(?:min|hour|hr|h\b)/i;
const SERVINGS = /\b(?:serves|feeds|servings?|yields?|makes)\b\D{0,15}(\d{1,3})\b|\b(\d{1,3})\s+(?:servings|portions|people)\b/i;
// The same in words. Stricter, because "makes one" and "serves as one" say something else.
const NUMBERS = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'];
const WORD = `(${NUMBERS.join('|')})`;
const SERVINGS_IN_WORDS = new RegExp(
    `\\b(?:serves|feeds|servings?)\\b[\\s:]*(?:about |around |up to )?${WORD}\\b|\\b${WORD}\\s+(?:servings|portions|people)\\b`, 'i',
);

/** The number of servings a line states, or null. */
function servingsIn(line) {
    const digits = SERVINGS.exec(line);
    if (digits) return Number(digits[1] ?? digits[2]) || null;
    const words = SERVINGS_IN_WORDS.exec(line);
    return words && NUMBERS.indexOf((words[1] ?? words[2]).toLowerCase()) + 1;
}

/** The section a line starts and any text after its colon, or null for an ordinary line. */
function heading(line) {
    const [, label, rest] = /^([^:]*):?(.*)$/u.exec(line.replace(/^#+\s*/, '').replace(/\*\*/g, ''));
    // "Ingredients (serves 4)" and "Ingredients for 4 people" are headings too.
    const name = label.replace(/\(.*?\)/g, '').replace(/\s+(?:for|serves)\s+\d.*$/i, '').trim();
    const section = Object.keys(HEADINGS).find((key) => HEADINGS[key].test(name));
    if (!section) return null;
    const text = rest.trim();
    // "Preparation: 10 minutes" is a fact and "Tip: use cold butter" belongs where it stands.
    if (DURATION.test(text) || (text && section === 'notes')) return null;
    return { section, rest: text };
}

const isAmount = (line) => AMOUNT.test(line.replace(BULLET, '')) && line.length <= 100
    && !NUMBERING.test(line) && !DURATION.test(line) && !SERVINGS.test(line);
const isInstruction = (line) => NUMBERING.test(line) || line.length > 90
    || (/\s.*[.!]$/.test(line) && !isAmount(line) && !/to (?:taste|serve)\.$/i.test(line));

export function splitRecipe(text) {
    const lines = text.split(/\r\n|[\n\r\u2028\u2029]/).map((line) => line.trim()).filter(Boolean);
    const parts = { title: '', servings: null, ingredients: [], instructions: [], notes: [] };

    const first = lines[0] ?? '';
    const startsWithIngredients = isAmount(first) && isAmount(lines[1] ?? '');
    if (first && !heading(first) && !startsWithIngredients) {
        parts.title = lines.shift().replace(/^#+\s*/, '').replace(/^(?:title|recipe)\s*:\s*/i, '');
    }

    // Where no heading names a section, the look of the lines has to tell.
    const named = new Set(lines.map((line) => heading(line)?.section));
    let section = 'notes';
    let started = false;
    for (const line of lines) {
        const found = heading(line);
        if (found || section === 'notes') {
            parts.servings ??= servingsIn(line);
        }
        if (found) {
            ({ section } = found);
            started = true;
            // Keep a heading that says more than its name, such as "Ingredients (serves 4)".
            if (/\d/.test(line) && !found.rest) parts.notes.push(line);
            if (found.rest) parts[section].push(found.rest);
            continue;
        }
        if (!started && !named.has('ingredients') && isAmount(line)) {
            section = 'ingredients';
            started = true;
        } else if (section === 'ingredients' && !named.has('instructions')
            && parts.ingredients.length > 0 && isInstruction(line)) {
            section = 'instructions';
        }
        const plain = line.replace(BULLET, '');
        const item = section === 'instructions' ? plain.replace(NUMBERING, '') : plain;
        if (item) parts[section].push(item);
    }
    return parts;
}
