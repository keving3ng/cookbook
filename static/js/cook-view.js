/**
 * Works out what the cook screen shows, as plain data with no DOM. What to do and when comes
 * from the engine; this module only puts it into words.
 *
 * All text is untrusted: show it with `x-text` or `textContent`, never as HTML.
 */

import { MINUTE, forecast, newState, next } from './engine/plan.js';
import { EXTRA_MINUTES } from './cook-session.js';
import { durationText, viewRecipe } from './recipe-view.js';

const MOST_UPCOMING = 2;
const STATUS = { waiting: 'To do', running: 'Under way', done: 'Done' };

const capital = (text) => text.charAt(0).toUpperCase() + text.slice(1);
const plainText = (parts) => parts.map(({ text }) => text).join('');
const equipmentName = (id) => id.replaceAll('_', ' ');
/** "sauce" and "a hot pan" become "the sauce" and "the hot pan". */
const the = (name) => `the ${name.replace(/^(?:an?|the|some) /i, '')}`;

function listText(items) {
    return [items.slice(0, -1).join(', '), items.at(-1)].filter(Boolean).join(' and ');
}

export function clockText(time) {
    const minute = Math.round(time / MINUTE) * MINUTE;
    return new Date(minute).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

/** Time left, such as "4:05" or "1:04:05". Reaches 0:00 exactly when the timer ends. */
export function countdownText(milliseconds) {
    const seconds = Math.max(0, Math.ceil(milliseconds / 1000));
    const parts = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60];
    const shown = parts[0] ? parts : parts.slice(1);
    return shown.map((part, i) => (i ? String(part).padStart(2, '0') : part)).join(':');
}

// --- Get ready

/** Each piece of equipment once, with how many are in use together if that is more than one. */
function viewEquipment(recipe, servings) {
    const plan = forecast({ recipe, servings }, newState(recipe), 0).steps;
    const names = new Set(recipe.steps.flatMap(({ needs }) => needs));
    const inUse = (name, time) => plan.reduce((sum, { start, end }, i) => (
        start <= time && time < end
            ? sum + recipe.steps[i].needs.filter((need) => need === name).length
            : sum
    ), 0);
    return [...names].map((name) => {
        const most = Math.max(...plan.map(({ start }) => inUse(name, start)));
        return equipmentName(name) + (most > 1 ? ` (${most} at once)` : '');
    });
}

export function viewReady(recipe, servings, units) {
    const { ingredients, timeline, smallPans } = viewRecipe(recipe, servings, units);
    return {
        title: recipe.title,
        ingredients,
        equipment: viewEquipment(recipe, servings),
        total: timeline.total,
        smallPans,
    };
}

// --- Resume

export function viewSaved(session, finished) {
    // Also shows that every amount in the saved copy can still be read.
    const { title } = viewReady(session.recipe, session.servings, session.units);
    const began = new Date(session.startedAt).toLocaleString([], {
        weekday: 'long', hour: 'numeric', minute: '2-digit',
    });
    return { title, finished, servings: session.servings, began };
}

// --- Cooking

/** Why a step is not started yet, such as "Start in about 5 min so it is ready with the sauce". */
function waitText({ start, wait }, makes, now) {
    const when = `Start in about ${Math.max(1, Math.round((start - now) / MINUTE))} min`;
    const names = wait.steps.map((id) => the(makes(id)));
    if (wait.reason === 'held') return `${when} so it is ready with ${names[0]}`;
    if (wait.reason === 'hands') return `${when}, when your hands are free`;
    if (wait.reason === 'equipment') {
        const equipment = wait.equipment.map(equipmentName);
        return `${when}, when the ${listText(equipment)} ${equipment.length > 1 ? 'are' : 'is'} free`;
    }
    return `${when}, after ${listText(names)}`;
}

function undoText({ taps }, makes) {
    const last = taps.at(-1);
    if (!last) return 'Undo: cooking started';
    const what = {
        start: 'started', done: 'done', extend: `${EXTRA_MINUTES} more minutes`,
    }[last.kind];
    return `Undo: ${makes(last.id)}, ${what}`;
}

/**
 * The cooking screen at this moment:
 *
 *     due       passive steps whose time is up, longest ago first
 *     now       the passive step to start, if any, and then the hands-on step under way
 *     timers    passive steps that are still counting down, soonest first
 *     upcoming  up to two steps that come next, with why they wait
 */
export function viewCooking(session, now) {
    const { recipe, servings, units, state } = session;
    const shown = new Map(viewRecipe(recipe, servings, units).steps.map((step, i) => (
        [step.id, { ...step, name: capital(recipe.steps[i].makes), handsOn: recipe.steps[i].attention === 'hands_on' }]
    )));
    const makes = (id) => recipe.steps.find((step) => step.id === id).makes;
    const plan = next(session, state, now);

    const offers = plan.start.filter((id) => !shown.get(id).handsOn);
    const current = plan.running.filter(({ id }) => shown.get(id).handsOn);
    const timers = plan.running
        .filter(({ id }) => !shown.get(id).handsOn)
        .sort((a, b) => a.end - b.end)
        .map(({ id, end, due }) => {
            const { name, until } = shown.get(id);
            const over = Math.floor((now - end) / MINUTE);
            return {
                id,
                name,
                end,
                due,
                left: countdownText(end - now),
                until,
                question: until ? `${capital(until)}?` : `Is ${the(makes(id))} ready?`,
                over: over > 0 ? `Time was up ${durationText(over)} ago` : 'Time is up',
            };
        });
    const upcoming = [
        ...offers.slice(1).map((id) => ({ id, why: 'Start this too, right after the step above' })),
        ...plan.upcoming.map((step) => ({ id: step.id, why: waitText(step, makes, now) })),
    ];
    return {
        title: recipe.title,
        due: timers.filter(({ due }) => due),
        now: [...offers.slice(0, 1), ...current.map(({ id }) => id)].map((id) => shown.get(id)),
        timers: timers.filter(({ due }) => !due),
        upcoming: upcoming.slice(0, MOST_UPCOMING).map(({ id, why }) => (
            { id, text: plainText(shown.get(id).parts), why }
        )),
        warnings: plan.overheld.map(({ id }) => ({
            id, text: `${shown.get(id).name}: this has waited longer than it should. Use it as soon as you can.`,
        })),
        finish: clockText(forecast(session, state, now).finish),
        undo: undoText(session, makes),
        steps: [...shown.values()].map(({ id, parts }) => (
            { id, text: plainText(parts), status: STATUS[state.steps[id].status] }
        )),
    };
}

// --- Finished

export function viewFinished(session) {
    const { recipe, startedAt, state } = session;
    const ended = Math.max(...Object.values(state.steps).map(({ end }) => end));
    const expected = forecast(session, newState(recipe), startedAt).finish - startedAt;
    const minutes = Math.round((ended - startedAt) / MINUTE);
    const extra = minutes - expected / MINUTE;
    const difference = extra
        ? `${durationText(Math.abs(extra))} ${extra > 0 ? 'longer' : 'shorter'} than expected`
        : 'Just as long as expected';
    return {
        title: recipe.title,
        total: minutes ? durationText(minutes) : 'Less than a minute',
        expected: durationText(expected / MINUTE),
        difference,
        undo: undoText(session, (id) => recipe.steps.find((step) => step.id === id).makes),
    };
}

const TIME_IS_FOR = {
    fixed: () => '',
    linear: ({ servings }) => ` for ${servings} ${servings === 1 ? 'serving' : 'servings'}`,
    batches: () => ' for each batch',
};

/** Timing changes from `suggestTimes`, in words. `answer` is filled in once one is accepted. */
export function viewSuggestions(recipe, changes) {
    return changes.map(({ id, minutes }) => {
        const { makes, time } = recipe.steps.find((step) => step.id === id);
        const longer = minutes > time.minutes ? 'longer' : 'less time';
        return {
            id,
            minutes,
            name: capital(makes),
            time: durationText(minutes),
            text: `The last three cooks took ${longer} than the recipe says. `
                + `Change ${durationText(time.minutes)} to ${durationText(minutes)}${TIME_IS_FOR[time.scale](recipe)}?`,
            answer: '',
        };
    });
}
