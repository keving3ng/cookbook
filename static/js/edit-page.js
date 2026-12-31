/** The correction page. Load this before Alpine, which starts as soon as it has loaded. */

import { ask } from './ask.js';
import { formatShare, stepParts } from './engine/amounts.js';
import {
    addAfter, addIngredient, addNeed, addStep, addUse, equipmentName, ingredientName, isShown,
    leftOf, moveStep, readForm, removeAfter, removeIngredient, removeNeed, removeStep, removeUse,
    sharesOf, showInInstruction, stepName, stepTitle, toBody, viewProblems,
} from './recipe-form.js';
import { viewRecipe } from './recipe-view.js';

/** How long the cook must stop typing before the server checks the recipe. */
const CHECK_DELAY = 400;
const KEPT = 'Your changes are still here, but they are not saved.';

const count = (number, word) => `${number} ${word}${number === 1 ? '' : 's'}`;
const copy = (value) => JSON.parse(JSON.stringify(value));

export function editPage(recipeId) {
    const url = `/api/recipes/${recipeId}`;
    let checkTimer;
    let lastCheck = 0;

    return {
        loading: true,
        /** Why the page could not be opened. */
        error: '',
        original: null,
        form: null,
        /** Parts of the saved recipe that the form cannot hold. */
        lost: [],
        /** The form as a compiled recipe, and the same as text for comparing. */
        body: null,
        text: '',
        /** The newest revision this page knows of. Revision 0 means there is none yet. */
        revision: 0,
        status: 'draft',
        savedText: '',
        /** True when some version can be cooked already. */
        hasReady: false,

        problems: [],
        /** The text the problems belong to. */
        checkedText: null,
        checkError: '',
        view: null,

        /** The status being saved, or empty. */
        saving: '',
        saveError: '',
        justSaved: '',
        /** Someone else's newer revision, when it got in the way of a save. */
        newer: null,
        newerStatus: '',
        leaving: false,

        newIngredient: '',
        newStep: '',

        async init() {
            const [original, newest, ready] = await Promise.all([
                ask(url), ask(`${url}/compiled`), ask(`${url}/compiled?status=ready`),
            ]);
            // Only a clear "there is none" may open an empty form.
            const failed = original.status !== 200 ? original
                : [newest, ready].find(({ status }) => status !== 200 && status !== 404);
            if (failed) {
                this.error = failed.message;
            } else {
                this.original = original.data;
                this.hasReady = ready.status === 200;
                this.open(newest.status === 200 ? newest.data : {
                    revision: 0,
                    status: 'draft',
                    body: {
                        title: original.data.title,
                        servings: original.data.servings ?? undefined,
                        ingredients: [],
                        steps: [],
                    },
                });
            }
            this.loading = false;
        },

        /** Show a saved revision and forget any changes. */
        open({ revision, status, body }) {
            const { form, lost } = readForm(body);
            Object.assign(this, {
                form, lost, revision, status, newer: null, saveError: '', justSaved: '',
                problems: [], checkedText: null, view: null,
            });
            this.savedText = JSON.stringify(toBody(form));
            this.text = '';
            this.changed(0);
        },

        /** Call after every change to the form. The page does this with x-effect. */
        changed(delay = CHECK_DELAY) {
            const body = toBody(this.form);
            const text = JSON.stringify(body);
            if (text === this.text) return;
            this.body = body;
            this.text = text;
            clearTimeout(checkTimer);
            checkTimer = setTimeout(() => this.check(), delay);
        },

        /** Ask the server for the problems. Without errors the timeline follows. */
        async check() {
            clearTimeout(checkTimer);
            const number = ++lastCheck;
            // Paths in the answer are about the form as it is now, not as it may be by then.
            const { body, text } = this;
            const sent = copy(this.form);
            const { status, data, message } = await ask(`${url}/compiled/check`, { body });
            if (number !== lastCheck) return;
            if (status !== 200) {
                this.checkError = message;
                return;
            }
            this.checkError = '';
            this.problems = viewProblems(sent, data.problems);
            this.checkedText = text;
            this.view = this.errors ? null : this.preview(body);
        },

        preview(body) {
            try {
                return viewRecipe(body, body.servings, 'written');
            } catch (error) {
                console.error('Could not work out the timeline:', error);
                return null;
            }
        },

        // --- State in words

        get dirty() {
            return this.text !== this.savedText;
        },

        get errors() {
            return this.problems.filter(({ group }) => group === 'error').length;
        },

        get groups() {
            return [
                ['error', 'Must be fixed'],
                ['warning', 'Worth a look'],
                ['estimated', 'Guessed times'],
            ].map(([group, title]) => ({
                group, title, problems: this.problems.filter((problem) => problem.group === group),
            })).filter(({ problems }) => problems.length);
        },

        /** Why the recipe cannot be marked ready now, or empty when it can. */
        get notReady() {
            if (this.checkError) return `The recipe could not be checked. ${this.checkError}`;
            if (this.errors) return `Fix ${count(this.errors, 'error')} before marking it ready.`;
            if (this.checkedText !== this.text) return 'Checking the recipe...';
            if (this.status === 'ready' && !this.dirty) return 'This version is ready to cook.';
            return '';
        },

        get statusText() {
            if (this.status === 'ready' && !this.dirty) return 'This recipe is ready to cook.';
            if (this.hasReady) {
                return 'You can still cook the earlier version. It is replaced when you mark this one ready.';
            }
            return 'This is a draft. It can be cooked once you mark it ready.';
        },

        problemAt(field) {
            return this.problems.filter((problem) => problem.field === field)
                .map(({ message }) => message).join(' ');
        },

        // --- Saving

        async save(status) {
            if (this.saving || (status === 'ready' && this.notReady)) return;
            this.saving = status;
            this.saveError = '';
            this.justSaved = '';
            const { body, text } = this;
            const answer = await ask(
                `${url}/compiled`, { base_revision: this.revision, status, body }, 'PUT',
            );
            if (answer.status === 200) {
                this.saved(answer.data, text);
            } else if (answer.status === 409) {
                await this.findNewer(status, text);
            } else {
                this.saveError = `${answer.message} ${KEPT}`;
                // The server found errors that this page did not know about.
                if (answer.data.problems) await this.check();
            }
            this.saving = '';
        },

        saved({ revision, status }, text) {
            Object.assign(this, {
                revision, status, savedText: text, newer: null, lost: [], justSaved: status,
            });
            if (status === 'ready') this.hasReady = true;
        },

        async findNewer(status, text) {
            const { status: found, data } = await ask(`${url}/compiled`);
            if (found !== 200) {
                this.saveError = `Someone else changed this recipe, and their version could not be loaded. ${KEPT} Try saving again.`;
            } else if (data.status === status && JSON.stringify(data.body) === text) {
                // It is this very save: an earlier try arrived, but its answer got lost.
                this.saved(data, text);
            } else {
                this.newer = data;
                this.newerStatus = status;
                if (data.status === 'ready') this.hasReady = true;
            }
        },

        /** Save this form after the newer revision, which stays stored. */
        async saveOverNewer() {
            this.revision = this.newer.revision;
            // This page has not saved that revision, so it is never "already ready" here.
            this.status = 'draft';
            await this.save(this.newerStatus);
        },

        takeNewer() {
            if (globalThis.confirm('Drop your changes and open the newer version?')) {
                this.open(this.newer);
            }
        },

        // --- Leaving

        /** Closing the tab, reloading, or going back. */
        warnBeforeLeaving(event) {
            if (!this.dirty || this.leaving) return;
            event.preventDefault();
            event.returnValue = true; // Older browsers need this.
        },

        /** Links ask here, because phones do not all warn when a page is left. */
        warnBeforeLink(event) {
            const link = event.target.closest('a[href]');
            const otherTab = link?.target === '_blank' || event.ctrlKey || event.metaKey || event.shiftKey;
            if (!link || otherTab || !this.dirty) return;
            if (globalThis.confirm('Your changes are not saved. Leave without saving?')) {
                this.leaving = true;
            } else {
                event.preventDefault();
            }
        },

        // --- Changes

        /** Go to a field once the page shows it. */
        goTo(field) {
            this.$nextTick(() => {
                const element = document.getElementById(field);
                if (!element) return;
                const fold = element.closest('details');
                if (fold) fold.open = true;
                element.scrollIntoView({ block: 'center' });
                element.focus({ preventScroll: true });
            });
        },

        addIngredient() {
            if (!this.newIngredient.trim()) return;
            const { key } = addIngredient(this.form, this.newIngredient);
            this.newIngredient = '';
            this.goTo(`${key}.amount`);
        },

        addStep() {
            if (!this.newStep.trim()) return;
            const { key } = addStep(this.form, this.newStep);
            this.newStep = '';
            this.goTo(`${key}.do`);
        },

        removeIngredient(ingredient) {
            const used = sharesOf(this.form, ingredient.id).length;
            const name = ingredientName(this.form, ingredient.id);
            const uses = used ? ` It is used in ${count(used, 'place')}.` : '';
            if (!globalThis.confirm(`Remove ${name}?${uses}`)) return;
            removeIngredient(this.form, ingredient);
            this.goTo('ingredients-title');
        },

        removeStep(step) {
            if (!globalThis.confirm(`Remove ${stepTitle(this.form, step.id)}?`)) return;
            removeStep(this.form, step);
            this.goTo('steps');
        },

        moveStep(step, by) {
            moveStep(this.form, step, by);
            this.goTo(step.key);
        },

        addUse(step, id) {
            addUse(this.form, step, id);
            this.goTo(`${step.key}.do`);
        },

        /** From an ingredient's own card, so the cook stays there. */
        useIn(ingredient, stepId) {
            const step = this.form.steps.find(({ id }) => id === stepId);
            addUse(this.form, step, ingredient.id);
            this.goTo(`${ingredient.key}.shares`);
        },

        removeUse(step, use) {
            removeUse(this.form, step, use);
        },

        removeAfter(step, input) {
            removeAfter(this.form, step, input);
        },

        /** A typed number of servings is the cook's own, so it is no longer a guess. */
        setServings(servings) {
            this.form.servings = servings;
            this.form.servingsSource = 'recipe';
        },

        /** Typed minutes are the cook's own, so they are no longer a guess. */
        setMinutes(step, minutes) {
            step.minutes = minutes;
            step.source = 'recipe';
        },

        addNeed(step, name) {
            if (name.trim()) addNeed(step, name);
        },

        addAfter,
        removeNeed,
        showInInstruction,
        isShown,
        equipmentName,

        // --- What the cards show

        ingredientName(id) { return ingredientName(this.form, id); },
        stepName(id) { return stepName(this.form, id); },
        stepTitle(id) { return stepTitle(this.form, id); },
        sharesOf(ingredient) { return sharesOf(this.form, ingredient.id); },

        leftText(ingredient) {
            const left = leftOf(this.form, ingredient.id);
            if (!left) return 'Left over: unknown, because a share cannot be read';
            if (left.over) return `${left.over} too much is used`;
            if (left.left === '1') return 'All of it is left over';
            return left.left ? `Left over: ${left.left}` : 'Nothing left over';
        },

        isAllUsed(ingredient) {
            const left = leftOf(this.form, ingredient.id);
            return Boolean(left && !left.left && !left.over);
        },

        /** The amount one step uses, or empty while it cannot be worked out. */
        shareAmount(step, ingredientId) {
            try {
                const saved = this.body.steps.find(({ id }) => id === step.id);
                return formatShare(this.body, saved, ingredientId, this.body.servings) ?? 'to taste';
            } catch {
                return '';
            }
        },

        /** The instruction as the cook will see it, or empty while something in it is wrong. */
        readsAs(step) {
            try {
                const saved = this.body.steps.find(({ id }) => id === step.id);
                return stepParts(this.body, saved, this.body.servings).map(({ text }) => text).join('');
            } catch {
                return '';
            }
        },

        unusedIngredients(step) {
            return this.form.ingredients.filter(
                ({ id }) => !step.uses.some((use) => use.ingredient === id),
            );
        },

        stepsWithout(ingredient) {
            return this.form.steps.filter(
                ({ uses }) => !uses.some((use) => use.ingredient === ingredient.id),
            );
        },

        otherSteps(step) {
            return this.form.steps.filter(
                ({ id }) => id !== step.id && !step.after.some((input) => input.id === id),
            );
        },

        /** Equipment used anywhere in the recipe, as suggestions. */
        get equipment() {
            const names = this.form.steps.flatMap(({ needs }) => needs.map(({ name }) => name));
            return [...new Set(['burner', 'oven', ...names])].map(equipmentName);
        },

        get originalUrl() {
            return /^https?:/i.test(this.original.url) ? this.original.url : null;
        },
    };
}

globalThis.document?.addEventListener('alpine:init', () => {
    globalThis.Alpine.data('editPage', editPage);
});
