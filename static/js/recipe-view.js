/**
 * Works out what the recipe page shows for a compiled recipe, as plain data with no DOM.
 *
 * All text is untrusted: show it with `x-text` or `textContent`, never as HTML.
 */

import { formatTotal, pansMayBeTooSmall, scaleMinutes, stepParts } from './engine/amounts.js';
import { MINUTE, forecast, newState } from './engine/plan.js';

const ATTENTION = { hands_on: 'hands-on', passive: 'background' };
const TICK_MINUTES = [1, 2, 5, 10, 15, 30, 60, 120, 180, 240, 360, 720, 1440];
const MOST_TICKS = 6;

const count = (number, word) => `${number} ${word}${number === 1 ? '' : 's'}`;

/** Whole minutes in words, such as "43 minutes" or "1 hour 5 minutes". */
export function durationText(minutes) {
    const hours = Math.floor(minutes / 60);
    const rest = minutes % 60;
    return [
        hours ? count(hours, 'hour') : '',
        rest || !hours ? count(rest, 'minute') : '',
    ].filter(Boolean).join(' ');
}

/** The gap between marks on the time axis, so that there are only a few. */
function tickGap(total) {
    return TICK_MINUTES.find((gap) => total / gap <= MOST_TICKS)
        ?? Math.ceil(total / MOST_TICKS / 1440) * 1440;
}

/** The expected order of work from minute 0, soonest first. Positions are percentages. */
function viewTimeline(recipe, servings) {
    const plan = forecast({ recipe, servings }, newState(recipe), 0);
    const total = plan.finish / MINUTE;
    const percent = (minutes) => (100 * minutes) / total;
    const rows = plan.steps.map(({ id, start, end }, index) => {
        const step = recipe.steps[index];
        const [from, to] = [start / MINUTE, end / MINUTE];
        return {
            id,
            number: index + 1,
            name: step.makes,
            handsOn: step.attention === 'hands_on',
            when: `${from} to ${to} min, ${ATTENTION[step.attention]}`,
            minutes: to - from,
            left: percent(from),
            width: percent(to - from),
        };
    });
    const gap = tickGap(total);
    return {
        rows: rows.sort((a, b) => a.left - b.left || a.number - b.number),
        total: durationText(total),
        handsOn: durationText(
            rows.filter((row) => row.handsOn).reduce((sum, row) => sum + row.minutes, 0),
        ),
        gap: percent(gap),
        ticks: Array.from({ length: Math.floor(total / gap) + 1 }, (_, i) => (
            { minutes: i * gap, left: percent(i * gap) }
        )),
    };
}

/** Everything on the page that depends on the servings or the units. */
export function viewRecipe(recipe, servings, units) {
    return {
        ingredients: recipe.ingredients.map(({ id, name }) => {
            const amount = formatTotal(recipe, id, servings, units);
            return { id, amount: amount ?? '', name: amount === null ? `${name}, to taste` : name };
        }),
        steps: recipe.steps.map((step) => ({
            id: step.id,
            parts: stepParts(recipe, step, servings, units),
            until: step.until ?? '',
            time: [
                step.time.source === 'estimated' ? 'about ' : '',
                durationText(scaleMinutes(recipe, step, servings)),
                `, ${ATTENTION[step.attention]}`,
            ].join(''),
        })),
        timeline: viewTimeline(recipe, servings),
        smallPans: pansMayBeTooSmall(recipe, servings),
    };
}
