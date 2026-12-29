/**
 * One cook in progress: begins, changes with each tap, and is saved and restored. No DOM access.
 *
 * A session is plain JSON and never changed in place:
 *
 *     { format, revision, recipe, recipeCreatedAt, servings, units, startedAt, state, taps }
 *
 * `recipe` is a copy, so editing the recipe does not touch a cook that has begun. `state`
 * belongs to engine/plan.js. `taps` are `{ kind, id, from }`, where `from` is how long the
 * engine's history was before the tap. One tap can be several engine actions, because a
 * hands-on step starts by itself as soon as the engine offers it.
 *
 * `recipeCreatedAt` tells recipes apart: the server gives the id of a deleted recipe to a new one.
 *
 * Times are clock times in milliseconds, as `Date.now()` gives, so timers stay right while the
 * page is closed. A session can be used as the engine's `cook` argument.
 */

import { done, extend, newState, next, start, undo } from './engine/plan.js';

export const EXTRA_MINUTES = 2;

const FORMAT = 1;
const TAPS = {
    start: (session, id, now) => start(session, session.state, id, now),
    done: (session, id, now) => done(session.state, id, now),
    extend: (session, id, now) => extend(session.state, id, EXTRA_MINUTES, now),
};

/** Start the hands-on step the engine offers, if there is one. `startOf` gives its start time. */
export function settle(session, now, startOf = () => now) {
    const handsOn = next(session, session.state, now).start.find((id) => (
        session.recipe.steps.find((step) => step.id === id).attention === 'hands_on'
    ));
    if (!handsOn) return session;
    return { ...session, state: start(session, session.state, handsOn, startOf(handsOn)) };
}

/** Begin cooking. `choice` is `{ recipe, recipeCreatedAt, revision, servings, units }`. */
export function begin({ recipe, recipeCreatedAt, revision, servings, units }, now) {
    return settle({
        format: FORMAT,
        revision,
        recipe: structuredClone(recipe),
        recipeCreatedAt,
        servings,
        units,
        startedAt: now,
        state: newState(recipe),
        taps: [],
    }, now);
}

/** Apply a tap: "start", "done" or "extend" a step. Throws when that is not possible. */
export function tap(session, kind, id, now) {
    const taps = [...session.taps, { kind, id, from: session.state.history.length }];
    return settle({ ...session, state: TAPS[kind](session, id, now), taps }, now);
}

/** Take back the last tap. Null when that was the tap that began the cook. */
export function undoTap(session, now) {
    const last = session.taps.at(-1);
    if (!last) return null;
    let { state } = session;
    while (state.history.length > last.from) state = undo(state);
    // A hands-on step that began by itself after this tap may not depend on it. If it is
    // still the one to do, it carries on from when it really began.
    const before = session.state.steps;
    return settle({ ...session, state, taps: session.taps.slice(0, -1) }, now, (id) => (
        before[id].status === 'running' ? before[id].start : now
    ));
}

export const isFinished = ({ recipe, state }) => (
    recipe.steps.every(({ id }) => state.steps[id].status === 'done')
);

// --- Saving

/**
 * Whether this is a cook of the recipe created at this time, and not of a deleted recipe that
 * had the same id. A cook saved before `recipeCreatedAt` was kept can only be judged by when
 * it began.
 */
export const isCookOf = ({ recipeCreatedAt, startedAt }, createdAt) => (
    Number.isFinite(recipeCreatedAt) ? recipeCreatedAt === createdAt : startedAt >= createdAt
);

const isStepState = (step) => step?.status === 'waiting' || (
    ['running', 'done'].includes(step?.status)
    && Number.isFinite(step.start) && Number.isFinite(step.end)
);

function isSession(value) {
    return value?.format === FORMAT
        && Number.isFinite(value.startedAt)
        && Array.isArray(value.taps)
        && Array.isArray(value.state?.history)
        && Array.isArray(value.recipe?.steps)
        && value.recipe.steps.length > 0
        && value.recipe.steps.every(({ id }) => isStepState(value.state.steps?.[id]));
}

/**
 * Keeps one session per recipe. `getStorage` returns something like `localStorage`; browsers
 * may refuse even to hand that over, so it is only called where failing is expected.
 */
export function sessionStore(recipeId, getStorage = () => globalThis.localStorage) {
    const key = `cookbook.cook.${recipeId}`;
    /** True when it worked. */
    const attempt = (work) => {
        try {
            work(getStorage());
            return true;
        } catch (error) {
            console.warn('Could not use the saved cook:', error);
            return false;
        }
    };
    return {
        /** The saved session, or null when there is none that can be used. */
        load() {
            let saved = null;
            attempt((storage) => { saved = JSON.parse(storage.getItem(key)); });
            return isSession(saved) ? saved : null;
        },
        save: (session) => attempt((storage) => storage.setItem(key, JSON.stringify(session))),
        clear: () => attempt((storage) => storage.removeItem(key)),
    };
}
