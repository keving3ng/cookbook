/**
 * Learns step times from real cooks. The rule is in docs/design.md, section 9.
 *
 * Every function is pure. `cook` and `state` are the ones engine/plan.js uses.
 */

import { scaleMinutes, unscaleSeconds } from './amounts.js';
import { MINUTE } from './plan.js';

const COOKS_NEEDED = 3;
/** A step confirmed this long after its timer ended was forgotten, not cooking. */
const FORGOTTEN = 30 * MINUTE;

/**
 * How long each step of a finished cook took: `[{ step_id, expected_seconds, actual_seconds }]`.
 * Leaves out the steps that say nothing about cooking time.
 */
export function stepTimings({ recipe, servings }, state) {
    return recipe.steps.flatMap((step) => {
        const { start, end } = state.steps[step.id];
        // What the last action on the step replaced: the step as it ran, with its timer's end.
        const timer = state.history.findLast(({ id }) => id === step.id).before;
        // A clock that was set back during the step makes it end before it began.
        if (end < start || end - timer.end > FORGOTTEN) return [];
        return [{
            step_id: step.id,
            expected_seconds: scaleMinutes(recipe, step, servings) * 60,
            actual_seconds: Math.round((end - start) / 1000),
        }];
    });
}

/** 1 or -1 when a time is more than 20% above or below the expected one, otherwise 0. */
const direction = (actual, expected) => (
    Math.abs(actual - expected) * 5 > expected ? Math.sign(actual - expected) : 0
);

/** Servings within 25% of the ones just cooked. */
const isSimilar = (servings, cooked) => Math.abs(servings - cooked) * 4 <= cooked;

/**
 * Suggested changes to `recipe`, its newest version: `[{ id, minutes }]`, where `minutes`
 * replaces the step's own `time.minutes`.
 *
 * `cooked` is `{ servings, steps }`, the cook that just finished. `timings` are the steps of
 * all cooks including that one, the latest cook first, each as `stepTimings` gives them with
 * the `servings` cooked.
 */
export function suggestTimes(recipe, cooked, timings) {
    const logged = new Set(cooked.steps.map((step) => step.step_id));
    return recipe.steps.filter(({ id }) => logged.has(id)).flatMap((step) => {
        const last = timings.filter((timing) => (
            timing.step_id === step.id && isSimilar(timing.servings, cooked.servings)
        )).slice(0, COOKS_NEEDED);
        if (last.length < COOKS_NEEDED) return [];

        // The time may have been corrected since a cook. A cook only counts when it differs
        // both from the time it was cooked with and from the time the recipe has now.
        const ways = last.flatMap(({ servings, expected_seconds: expected, actual_seconds: actual }) => [
            direction(actual, expected),
            direction(actual, scaleMinutes(recipe, step, servings) * 60),
        ]);
        const way = ways[0];
        if (!way || ways.some((other) => other !== way)) return [];

        const seconds = last
            .map((timing) => unscaleSeconds(recipe, step, timing.servings, timing.actual_seconds))
            .sort((a, b) => a - b)[Math.floor(COOKS_NEEDED / 2)];
        const minutes = Math.max(1, Math.round(seconds / 60));
        // Whole minutes can round the difference away.
        return Math.sign(minutes - step.time.minutes) === way ? [{ id: step.id, minutes }] : [];
    });
}

/** The recipe with one step's minutes changed. A learned time is no longer a guess. */
export function withMinutes(recipe, id, minutes) {
    const steps = recipe.steps.map((step) => (
        step.id === id ? { ...step, time: { ...step.time, minutes, source: 'recipe' } } : step
    ));
    return { ...recipe, steps };
}
