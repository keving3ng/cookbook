/**
 * The cook screen. Load this before Alpine, which starts as soon as it has loaded.
 *
 * It shows the session and sends taps to it. Nothing here needs the server once the recipe
 * has loaded: the timings of a finished cook are kept until they can be sent.
 */

import { ask } from './ask.js';
import { cookDevice } from './cook-device.js';
import { readCookLink } from './cook-link.js';
import { begin, isCookOf, isFinished, sessionStore, settle, tap, undoTap } from './cook-session.js';
import { cookLog, logOutbox } from './cook-log.js';
import { viewCooking, viewFinished, viewReady, viewSaved, viewSuggestions } from './cook-view.js';
import { suggestTimes, withMinutes } from './engine/learn.js';

/** A second tap this soon is a slip: the button under the thumb may belong to another step. */
const SLIP_MS = 500;
const RING_AGAIN_MS = 30_000;

/** `recipeCreatedAt` is in milliseconds, or null when the server no longer has the recipe. */
export function cookPage(recipeId, recipeCreatedAt, {
    store = sessionStore(recipeId), device = cookDevice(), clock = Date.now, outbox = logOutbox(),
    query = globalThis.location?.search ?? '',
} = {}) {
    /** What was chosen on the recipe page. A saved cook has its own servings and units. */
    const chosen = readCookLink(query);
    // Kept out of the page's reactive data: only the views below are shown.
    let session = null;
    let latest = null;
    /** What suggestions are based on: the timings of all cooks, and the newest revision. */
    let timings = [];
    let newest = null;
    let ignoreTapsUntil = 0;
    let layout = '';
    const rung = new Set();

    return {
        /** "resume", "ready", "cooking" or "finished". */
        screen: 'ready',
        /** The saved cook on offer. Nothing moves on until the cook has answered. */
        saved: null,
        /** True when the recipe has a newer version than the saved cook. */
        edited: false,
        ready: null,
        cooking: null,
        finished: null,
        servings: 1,
        units: chosen.units ?? 'written',
        /** Why the recipe cannot be cooked now, and whether that is because it is not ready. */
        problem: '',
        unready: false,
        /** True when the browser refused to save the cook. */
        unsaved: false,
        /** Read out by screen readers when a timer ends. */
        announcement: '',
        /** Timing changes to accept or ignore, and what went wrong with them. */
        suggestions: [],
        timingNote: '',
        saving: false,

        async init() {
            setInterval(() => this.tick(), 1000).unref?.();
            globalThis.document?.addEventListener('visibilitychange', () => {
                if (document.visibilityState !== 'visible') return;
                this.tick();
                if (this.screen === 'cooking') device.keepAwake();
            });
            this.offerSaved();
            await this.load();
        },

        offerSaved() {
            const found = store.load();
            if (!found) return;
            // Without a recipe there is no other one to mistake it for.
            if (recipeCreatedAt !== null && !isCookOf(found, recipeCreatedAt)) return;
            try {
                this.saved = viewSaved(found, isFinished(found));
                session = found;
                this.screen = 'resume';
            } catch (error) {
                console.error('Could not read the saved cook:', error);
            }
        },

        /** Get the newest ready version. A saved cook can go on without it. */
        async load() {
            this.problem = '';
            const { status, data, message } = await ask(
                `/api/recipes/${recipeId}/compiled?status=ready`,
            );
            if (status === 200) {
                this.useLatest(data);
                this.edited = Boolean(session) && session.revision !== latest.revision;
                return;
            }
            this.unready = status === 404;
            this.problem = this.unready ? 'This recipe is not ready to cook yet.' : message;
        },

        useLatest({ body, revision }) {
            latest = { recipe: body, revision };
            this.choose(this.ready ? this.servings : chosen.servings ?? body.servings, this.units);
        },

        /** Change the servings and units together with everything that depends on them. */
        choose(servings, units) {
            if (servings < 1) return;
            try {
                this.ready = viewReady(latest.recipe, servings, units);
                this.servings = servings;
                this.units = units;
            } catch (error) {
                console.error('Could not work out the amounts:', error);
                this.ready = null;
                this.problem = 'Could not work out the amounts and times of this recipe.';
            }
        },

        // --- Taps

        startCooking() {
            if (this.isSlip()) return;
            const choice = {
                ...latest, recipeCreatedAt, servings: this.servings, units: this.units,
            };
            this.enterCook(begin(choice, clock()));
            this.save();
        },

        resume() {
            if (this.isSlip()) return;
            this.enterCook(session);
        },

        /** The saved cook stays until a new one begins, so a slip here loses nothing. */
        startOver() {
            if (this.isSlip()) return;
            session = null;
            this.showReady();
        },

        startStep(id) { this.act(() => tap(session, 'start', id, clock())); },
        finishStep(id) { this.act(() => tap(session, 'done', id, clock())); },
        addTime(id) { this.act(() => tap(session, 'extend', id, clock())); },

        undo() {
            const before = session;
            this.act(() => undoTap(session, clock()));
            if (isFinished(before) && session !== before) outbox.drop(recipeId, before);
        },

        /** Save a new revision with the suggested time. */
        async acceptTime(suggestion) {
            if (this.saving || this.isSlip()) return;
            const cook = session;
            this.saving = true;
            this.timingNote = '';
            try {
                const { status, data, message } = await ask(`/api/recipes/${recipeId}/compiled`, {
                    base_revision: newest.revision,
                    status: newest.status,
                    body: withMinutes(newest.body, suggestion.id, suggestion.minutes),
                }, 'PUT');
                if (status === 200) {
                    newest = data;
                    suggestion.answer = data.status === 'ready'
                        ? `Changed to ${suggestion.time}.`
                        : `Changed to ${suggestion.time} in your draft. Mark the draft ready to cook with it.`;
                    if (data.status === 'ready') this.useLatest(data);
                    this.keepFocus();
                } else if (status === 409) {
                    await this.suggest(cook);
                    this.timingNote ||= 'The recipe was changed somewhere else, so its times were checked again.';
                } else {
                    this.timingNote = `The time was not changed. ${message}`;
                }
            } catch (error) {
                console.error('Could not check the times again:', error);
                this.timingNote = 'Could not work out timing changes from this cook.';
            } finally {
                this.saving = false;
            }
        },

        /** Remembered with this cook, so only a new cook can bring the suggestion back. */
        ignoreTime({ id }) {
            if (this.saving || this.isSlip()) return;
            session = { ...session, ignored: [...session.ignored ?? [], id] };
            this.save();
            this.suggestions = this.suggestions.filter((suggestion) => suggestion.id !== id);
            this.keepFocus();
        },

        // --- Behind the taps

        isSlip() {
            const now = clock();
            if (now < ignoreTapsUntil) return true;
            ignoreTapsUntil = now + SLIP_MS;
            return false;
        },

        act(change) {
            if (this.isSlip()) return;
            device.allowSound();
            try {
                session = change();
            } catch (error) {
                // The step changed under the thumb. Showing it as it is now is the answer.
                console.error('That tap was not possible:', error);
            }
            if (!session) {
                store.clear();
                device.letSleep();
                this.showReady();
                return;
            }
            this.save();
            this.show();
            this.keepFocus();
        },

        enterCook(entered) {
            session = entered;
            this.saved = null;
            device.allowSound();
            this.tick();
            this.keepFocus();
        },

        save() {
            this.unsaved = !store.save(session);
        },

        showReady() {
            this.screen = 'ready';
            this.saved = null;
            this.keepFocus();
        },

        /** Time has passed: a hands-on step may start by itself, and timers may have ended. */
        tick() {
            if (!session || this.saved) return;
            const settled = settle(session, clock());
            if (settled !== session) {
                session = settled;
                this.save();
            }
            this.show();
        },

        show() {
            if (isFinished(session)) {
                this.finished = viewFinished(session);
                if (this.screen === 'finished') return;
                this.screen = 'finished';
                device.letSleep();
                this.sendTimings(session);
                return;
            }
            const now = clock();
            if (this.screen !== 'cooking') device.keepAwake();
            this.cooking = viewCooking(session, now);
            this.screen = 'cooking';
            this.noticeMoves(now);
            this.callOut(now);
        },

        /** Also done when a finished cook is opened again: the server saves each cook once. */
        async sendTimings(cook) {
            this.suggestions = [];
            this.timingNote = '';
            try {
                const { sent, kept, data } = await outbox.send(recipeId, cook);
                if (session !== cook) return;
                if (sent) {
                    timings = data.timings;
                    await this.suggest(cook);
                } else {
                    this.timingNote = kept
                        ? 'The timings of this cook could not be sent. They are kept in this browser and sent the next time you open the app.'
                        : 'The timings of this cook could not be saved.';
                }
            } catch (error) {
                console.error('Could not learn from this cook:', error);
                if (session === cook) this.timingNote = 'Could not work out timing changes from this cook.';
            }
        },

        /** Compare with the newest revision, because accepting a change builds on that one. */
        async suggest(cook) {
            const { status, data } = await ask(`/api/recipes/${recipeId}/compiled`);
            if (session !== cook) return;
            this.suggestions = [];
            if (status !== 200) {
                this.timingNote = 'The timings are saved, but the recipe could not be loaded to compare them.';
                return;
            }
            newest = data;
            // The times of an unfinished draft with errors may not even be numbers.
            if (data.problems.some(({ level }) => level === 'error')) return;
            const changes = suggestTimes(data.body, cookLog(cook), timings)
                .filter(({ id }) => !cook.ignored?.includes(id));
            this.suggestions = viewSuggestions(data.body, changes);
        },

        /** Something new above a button pushes it down, just as a thumb may be on its way. */
        noticeMoves(now) {
            const { due, now: steps } = this.cooking;
            const shown = [...due, ...steps].map(({ id }) => id).join(' ');
            if (shown === layout) return;
            layout = shown;
            ignoreTapsUntil = Math.max(ignoreTapsUntil, now + SLIP_MS);
        },

        /** Sound when a timer ends, and again every half minute until it is answered. */
        callOut(now) {
            const { due } = this.cooking;
            const calls = due.map(({ id, end }) => (
                `${id} ${end} ${Math.floor((now - end) / RING_AGAIN_MS)}`
            ));
            if (calls.some((call) => !rung.has(call))) device.ring();
            calls.forEach((call) => rung.add(call));
            this.announcement = due.map(({ name, question }) => (
                `${name}: time is up. ${question}`
            )).join(' ');
        },

        /** A tapped button often disappears. Move the keyboard to what replaced it. */
        keepFocus() {
            // Alpine finds the root from the tapped button, so ask while that is still there.
            const root = this.$root;
            this.$nextTick?.(() => {
                if (document.activeElement && document.activeElement !== document.body) return;
                root.querySelector('[data-focus]')?.focus();
            });
        },
    };
}

globalThis.document?.addEventListener('alpine:init', () => {
    globalThis.Alpine.data('cookPage', (recipeId, createdAt) => cookPage(recipeId, createdAt));
});
