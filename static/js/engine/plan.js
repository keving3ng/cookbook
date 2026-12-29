/**
 * Chooses the next step and estimates the finish. The rules are in docs/design.md, section 5.
 *
 * Every function is pure. The `cook` argument is `{ recipe, servings, kitchen }`, where
 * `recipe` passed the validator and `kitchen` optionally overrides how many of something
 * there are, such as `{ burner: 1 }`. All times, including `now`, are in milliseconds from
 * any fixed point, such as `Date.now()` gives. This module never reads a clock.
 *
 * The state is plain JSON, so it can be saved as it is:
 *
 *     { steps: { chop: { status: 'waiting' } | { status: 'running' or 'done', start, end } },
 *       history: [{ id, before }] }
 *
 * `end` is the expected end of a running step and the real end of a done one. `history`
 * holds what each action replaced, for undo. Actions return a new state and throw when the
 * action is not possible.
 */

import { scaleMinutes } from './amounts.js';

export const MINUTE = 60_000;

const DEFAULT_KITCHEN = { burner: 4 };
const HANDS_ON = 'hands_on';

// --- Reading the recipe

/** Remember the answer for each id, so that shared inputs are worked out only once. */
function remember(work) {
    const answers = new Map();
    return (id) => {
        if (!answers.has(id)) answers.set(id, work(id));
        return answers.get(id);
    };
}

function kitchenCounts(kitchen) {
    const counts = new Map(Object.entries({ ...DEFAULT_KITCHEN, ...kitchen }));
    for (const [name, count] of counts) {
        if (!Number.isSafeInteger(count) || count < 1) {
            throw new RangeError(`The kitchen needs 1 or more of "${name}", not ${count}`);
        }
    }
    return (name) => counts.get(name) ?? 1;
}

/** How many of each thing a step needs. One that asks for more than there is takes them all. */
function countNeeds(step, owned) {
    const needs = new Map();
    for (const name of step.needs) {
        needs.set(name, Math.min((needs.get(name) ?? 0) + 1, owned(name)));
    }
    return needs;
}

/** The steps by id, in recipe order, with everything the rules need worked out. */
function readCook({ recipe, servings, kitchen }) {
    const owned = kitchenCounts(kitchen);
    const steps = new Map(recipe.steps.map((step) => [step.id, {
        id: step.id,
        handsOn: step.attention === HANDS_ON,
        after: step.after,
        usedBy: recipe.steps.filter((other) => other.after.includes(step.id)).map(({ id }) => id),
        needs: countNeeds(step, owned),
        length: scaleMinutes(recipe, step, servings) * MINUTE,
        holds: step.holds_min === undefined ? null : step.holds_min * MINUTE,
    }]));

    const tail = remember((id) => {
        const { length, usedBy } = steps.get(id);
        return length + Math.max(0, ...usedBy.map(tail));
    });
    const followers = remember((id) => new Set(
        steps.get(id).usedBy.flatMap((user) => [user, ...followers(user)]),
    ));
    for (const step of steps.values()) {
        step.tail = tail(step.id);
        // What this result will meet. An input that itself follows this step is left out:
        // it gets later by as much as this step does, so waiting for it gains nothing.
        const inputs = step.usedBy.flatMap((user) => steps.get(user).after);
        step.meets = [...new Set(inputs)].filter(
            (id) => id !== step.id && !followers(step.id).has(id),
        );
    }
    return { steps, owned };
}

// --- The rules. `states` maps every step id to its state.

const isDone = (states, id) => states[id].status === 'done';
const isRunning = (states, id) => states[id].status === 'running';
const isWaiting = (states, id) => states[id].status === 'waiting';

const runningSteps = ({ steps }, states) => (
    [...steps.values()].filter(({ id }) => isRunning(states, id))
);
const unfinishedInputs = (states, step) => step.after.filter((id) => !isDone(states, id));

/** The names of the equipment a step needs and cannot have yet. */
function missingEquipment({ steps, owned }, states, step) {
    const running = runningSteps({ steps }, states);
    return [...step.needs].filter(([name, count]) => {
        const used = running.reduce((sum, other) => sum + (other.needs.get(name) ?? 0), 0);
        return used + count > owned(name);
    }).map(([name]) => name);
}

const isAvailable = (kitchen, states, step) => (
    isWaiting(states, step.id)
    && !unfinishedInputs(states, step).length
    && !missingEquipment(kitchen, states, step).length
);

/** An overdue step is expected to end one minute from now. */
const expectedEnd = (state, now) => (state.end < now ? now + MINUTE : state.end);

/** Roughly when each result is ready. Ignores whether hands or equipment are free. */
function readyTimes({ steps }, states, now) {
    const ready = remember((id) => {
        if (isDone(states, id)) return now;
        if (isRunning(states, id)) return expectedEnd(states[id], now);
        const { after, length } = steps.get(id);
        return Math.max(now, ...after.map(ready)) + length;
    });
    return ready;
}

/** The latest useful start of a step, or null when it never has to wait for one. */
function latestStart(kitchen, states, step, now) {
    if (step.holds === null || !step.meets.length) return null;
    const ready = readyTimes(kitchen, states, now);
    return Math.max(...step.meets.map(ready)) - step.length - step.holds;
}

const isHeldBack = (kitchen, states, step, now) => (
    latestStart(kitchen, states, step, now) > now
);

/** The step with the longest tail. Ties go to the one listed first. */
const longestTail = (steps) => steps.reduce(
    (best, step) => (best && best.tail >= step.tail ? best : step), undefined,
);

function pickStep(kitchen, states, now) {
    const available = [...kitchen.steps.values()].filter(
        (step) => isAvailable(kitchen, states, step),
    );
    const ready = available.filter((step) => !isHeldBack(kitchen, states, step, now));
    const passive = longestTail(ready.filter((step) => !step.handsOn));
    if (passive) return passive;
    const running = runningSteps(kitchen, states);
    if (!running.some((step) => step.handsOn)) {
        const handsOn = longestTail(ready.filter((step) => step.handsOn));
        if (handsOn) return handsOn;
    }
    // Everything left is held back. Start one anyway, or they could wait for each other forever.
    return running.length ? undefined : longestTail(available);
}

const startedAt = (step, now) => ({ status: 'running', start: now, end: now + step.length });

/** Start everything the rules allow now. Returns the new states and the started ids in order. */
function applyRules(kitchen, states, now) {
    const after = { ...states };
    const started = [];
    for (let step; (step = pickStep(kitchen, after, now));) {
        after[step.id] = startedAt(step, now);
        started.push(step.id);
    }
    return { states: after, started };
}

/** When something can next change: a step ends, or one that is held back may start. */
function nextEvent(kitchen, states, now) {
    const times = runningSteps(kitchen, states).map(({ id }) => states[id].end);
    for (const step of kitchen.steps.values()) {
        if (!isAvailable(kitchen, states, step)) continue;
        const release = latestStart(kitchen, states, step, now);
        // If it would still be held back then, only another step ending can free it.
        if (release > now && !isHeldBack(kitchen, states, step, release)) times.push(release);
    }
    return Math.min(...times);
}

/** Run the rules forward with every step taking its expected time. All steps end up done. */
function runForward(kitchen, states, now) {
    let current = { ...states };
    for (const { id } of runningSteps(kitchen, current)) {
        current[id] = { ...current[id], end: expectedEnd(current[id], now) };
    }
    for (let time = now; ; time = nextEvent(kitchen, current, time)) {
        for (const { id } of runningSteps(kitchen, current)) {
            if (current[id].end <= time) current[id] = { ...current[id], status: 'done' };
        }
        current = applyRules(kitchen, current, time).states;
        if (!runningSteps(kitchen, current).length) return current;
    }
}

// --- What to do now

/** Why a waiting step does not start now. `states` already has this moment's starts in it. */
function reasonToWait(kitchen, states, step, now) {
    const inputs = unfinishedInputs(states, step);
    if (inputs.length) return { reason: 'inputs', steps: inputs };

    const running = runningSteps(kitchen, states);
    const equipment = missingEquipment(kitchen, states, step);
    if (equipment.length) {
        const users = running.filter(({ needs }) => equipment.some((name) => needs.has(name)));
        return { reason: 'equipment', equipment, steps: users.map(({ id }) => id) };
    }
    if (isHeldBack(kitchen, states, step, now)) {
        const ready = readyTimes(kitchen, states, now);
        const others = step.meets.filter((id) => !isDone(states, id));
        return { reason: 'held', steps: others.sort((a, b) => ready(b) - ready(a)) };
    }
    return { reason: 'hands', steps: running.filter(({ handsOn }) => handsOn).map(({ id }) => id) };
}

function checkTime(now) {
    if (!Number.isFinite(now)) throw new RangeError(`The time must be a number, not ${now}`);
    return now;
}

/**
 * What the cook should see now:
 *
 *     start     ids to start now, best first: any passive steps and at most one hands-on step
 *     running   [{ id, start, end, due }]   due is true once the timer has reached its end
 *     upcoming  [{ id, start, wait }]       every other waiting step, soonest first, with its
 *                                           estimated start
 *     overheld  [{ id, since }]             results that have waited longer than they should
 *
 * `wait` is `{ reason, steps }`, where `steps` are the ids it is waiting for:
 *
 *     inputs     it needs their results
 *     equipment  they are using what it needs, which `equipment` names
 *     held       it would be ready too early: its result should meet theirs, the last one first
 *     hands      the cook is busy with them
 */
export function next(cook, state, now) {
    checkTime(now);
    const kitchen = readCook(cook);
    const { states, started } = applyRules(kitchen, state.steps, now);
    const expected = runForward(kitchen, state.steps, now);
    const steps = [...kitchen.steps.values()];
    return {
        start: started,
        running: runningSteps(kitchen, state.steps).map(({ id }) => {
            const { start, end } = state.steps[id];
            return { id, start, end, due: end <= now };
        }),
        upcoming: steps.filter(({ id }) => isWaiting(states, id)).map((step) => ({
            id: step.id,
            start: expected[step.id].start,
            wait: reasonToWait(kitchen, states, step, now),
        })).sort((a, b) => a.start - b.start),
        overheld: steps.filter(({ id, holds, usedBy }) => (
            holds !== null && isDone(state.steps, id) && state.steps[id].end + holds < now
            && usedBy.some((user) => isWaiting(state.steps, user))
        )).map(({ id, holds }) => ({ id, since: state.steps[id].end + holds })),
    };
}

/**
 * The expected timeline: `{ steps: [{ id, start, end }], finish }`, in recipe order. Steps
 * that are done keep their real times.
 */
export function forecast(cook, state, now) {
    const kitchen = readCook(cook);
    const expected = runForward(kitchen, state.steps, checkTime(now));
    const steps = [...kitchen.steps.keys()].map((id) => {
        const { start, end } = expected[id];
        return { id, start, end };
    });
    return { steps, finish: Math.max(...steps.map(({ end }) => end)) };
}

// --- Actions

/** The state before anything has started. */
export function newState(recipe) {
    return {
        steps: Object.fromEntries(recipe.steps.map(({ id }) => [id, { status: 'waiting' }])),
        history: [],
    };
}

function change(state, id, after) {
    return {
        steps: { ...state.steps, [id]: after },
        history: [...state.history, { id, before: state.steps[id] }],
    };
}

function checkStatus(state, id, status) {
    if (!Object.hasOwn(state.steps, id)) throw new Error(`There is no step "${id}"`);
    const step = state.steps[id];
    if (step.status !== status) throw new Error(`Step "${id}" is ${step.status}, not ${status}`);
    return step;
}

/** Start a waiting step. One that is held back may be started; the cook decides. */
export function start(cook, state, id, now) {
    checkTime(now);
    checkStatus(state, id, 'waiting');
    const kitchen = readCook(cook);
    const step = kitchen.steps.get(id);
    if (!isAvailable(kitchen, state.steps, step)) {
        throw new Error(`Step "${id}" is still waiting for other steps or equipment`);
    }
    if (step.handsOn && runningSteps(kitchen, state.steps).some(({ handsOn }) => handsOn)) {
        throw new Error(`Step "${id}" needs hands that are busy`);
    }
    return change(state, id, startedAt(step, now));
}

/** Finish a running step, early or late. */
export function done(state, id, now) {
    checkTime(now);
    return change(state, id, { ...checkStatus(state, id, 'running'), status: 'done', end: now });
}

/** Give a running step more minutes, counted from now if its time is already up. */
export function extend(state, id, minutes, now) {
    checkTime(now);
    if (!Number.isSafeInteger(minutes) || minutes < 1) {
        throw new RangeError(`Minutes must be a whole number, 1 or more, not ${minutes}`);
    }
    const step = checkStatus(state, id, 'running');
    return change(state, id, { ...step, end: Math.max(step.end, now) + minutes * MINUTE });
}

/** Take back the last start, done or extend. Can be repeated back to the beginning. */
export function undo(state) {
    if (!state.history.length) throw new Error('There is nothing to undo');
    const { id, before } = state.history.at(-1);
    return { steps: { ...state.steps, [id]: before }, history: state.history.slice(0, -1) };
}
