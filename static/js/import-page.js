/** The import page. Load this before Alpine, which starts as soon as it has loaded. */

import { splitRecipe } from './recipe-text.js';

/** Ask the server. `message` is the reason in plain words when the answer is not a success. */
async function ask(url, body) {
    let response;
    try {
        response = await fetch(url, body === undefined ? {} : {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
        });
    } catch (error) {
        console.error('No answer from the server:', error);
        return { status: 0, data: {}, message: 'The connection to the server was lost.' };
    }
    const { status, ok } = response;
    const data = await response.json().catch(() => null);
    if (ok && data) return { status, data, message: '' };
    const message = typeof data?.detail === 'string'
        ? data.detail
        : 'The server could not do that. Check what you entered and try again.';
    return { status: ok ? 0 : status, data: data ?? {}, message };
}

/** @param savedId a saved recipe to go on with, or null to add a new one. */
export function importPage(savedId) {
    return {
        /** loading, input, saving, drafting, drafted or undrafted. */
        stage: 'input',
        /** How the recipe comes in: link or text. */
        source: 'link',
        link: '',
        pasted: '',
        /** The pasted text split into fields, for the cook to check. */
        parts: null,
        error: '',
        /** The saved recipe. From here on nothing can lose it. */
        recipe: null,
        draft: null,
        draftingOff: false,

        async init() {
            if (savedId === null) return;
            this.stage = 'loading';
            const { status, data, message } = await ask(`/api/recipes/${savedId}`);
            if (status === 200) {
                this.recipe = data;
                await this.findDraft();
            } else {
                this.error = message;
                this.stage = 'input';
            }
        },

        choose(source) {
            this.source = source;
            this.error = '';
        },

        split() {
            const { title, servings, ingredients, instructions, notes } = splitRecipe(this.pasted);
            this.parts = {
                title,
                servings: servings ?? '',
                ingredients: ingredients.join('\n'),
                instructions: instructions.join('\n'),
                notes: notes.join('\n'),
            };
            this.error = '';
        },

        addLink() {
            return this.save('/api/recipes', { url: this.link });
        },

        addText() {
            const { title, servings, ingredients, instructions, notes } = this.parts;
            return this.save('/api/recipes/text', {
                title,
                servings: Number(servings) || null,
                ingredients: ingredients.split('\n'),
                instructions: instructions.split('\n'),
                description: notes,
            });
        },

        /** Save the original first, then draft. */
        async save(url, body) {
            if (this.stage !== 'input') return;
            this.stage = 'saving';
            this.error = '';
            const { status, data, message } = await ask(url, body);
            if (status === 409 && data.recipe_id) {
                globalThis.location.assign(`/recipes/${data.recipe_id}`);
                return;
            }
            if (status !== 201) {
                this.error = message;
                this.stage = 'input';
                return;
            }
            this.recipe = data;
            // Reloading the page now goes on with this recipe.
            globalThis.history.replaceState(null, '', `/import?recipe=${data.id}`);
            await this.makeDraft();
        },

        async makeDraft() {
            this.stage = 'drafting';
            this.error = '';
            const { status, data, message } = await ask(`/api/recipes/${this.recipe.id}/draft`, {});
            this.draftingOff = status === 503;
            this.showDraft(status === 201 ? data : null, message);
        },

        /** Show the draft if there is one. Returns false only when there surely is none. */
        async findDraft() {
            const { status, data, message } = await ask(`/api/recipes/${this.recipe.id}/compiled`);
            this.showDraft(status === 200 ? data : null, status === 404 ? '' : message);
            return status !== 404;
        },

        /** A draft may have been saved although its answer got lost, so look before paying again. */
        async tryAgain() {
            this.stage = 'loading';
            if (!await this.findDraft()) await this.makeDraft();
        },

        showDraft(draft, message) {
            this.draft = draft;
            this.error = message;
            this.stage = draft ? 'drafted' : 'undrafted';
        },

        /** The draft's problems, errors first. */
        get problems() {
            const problems = this.draft?.problems ?? [];
            return ['error', 'warning'].flatMap((level) => problems.filter((p) => p.level === level));
        },
    };
}

globalThis.document?.addEventListener('alpine:init', () => {
    globalThis.Alpine.data('importPage', importPage);
});
