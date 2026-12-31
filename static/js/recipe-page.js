/** The recipe page. Load this before Alpine, which starts as soon as it has loaded. */

import { cookLink } from './cook-link.js';
import { viewRecipe } from './recipe-view.js';

/** The newest ready version of a recipe, or null when it has none. */
async function loadCompiled(recipeId) {
    const response = await fetch(`/api/recipes/${recipeId}/compiled?status=ready`);
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`Server answered ${response.status}`);
    return (await response.json()).body;
}

async function loadOriginal(recipeId) {
    const response = await fetch(`/api/recipes/${recipeId}`);
    if (!response.ok) {
        throw new Error(response.status === 404
            ? 'Recipe not found'
            : 'Could not load this recipe. Please try again.');
    }
    return response.json();
}

export function recipePage(recipeId) {
    return {
        recipe: null,
        /** The ready compiled recipe. While it is null the page shows the original text. */
        compiled: null,
        /** The amounts, steps and timeline for the chosen servings and units. */
        view: null,
        servings: 1,
        units: 'written',
        loading: true,
        error: '',
        /** Why the original text is shown. */
        notice: '',
        /** True when the server says there is no ready version, not when loading it failed. */
        uncompiled: false,

        async init() {
            try {
                const [recipe, compiled] = await Promise.all([
                    loadOriginal(recipeId),
                    // The original is still worth showing when only this fails.
                    loadCompiled(recipeId).catch((error) => {
                        console.error('Could not load the compiled recipe:', error);
                        return undefined;
                    }),
                ]);
                if (compiled) this.showCompiled(compiled);
                else if (compiled === null) {
                    this.uncompiled = true;
                    this.notice = 'This recipe has not been compiled yet, so its amounts cannot be changed.';
                }
                else this.showOriginalAfterError();
                this.recipe = recipe;
            } catch (error) {
                this.error = error.message;
            } finally {
                this.loading = false;
            }
        },

        showCompiled(compiled) {
            this.compiled = compiled;
            this.update(compiled.servings, this.units);
        },

        showOriginalAfterError() {
            this.compiled = null;
            this.view = null;
            this.notice = 'Could not work out the amounts and times, so this is the original text. Please reload the page to try again.';
        },

        /** Change the servings and units together with everything that depends on them. */
        update(servings, units) {
            if (servings < 1) return;
            try {
                this.view = viewRecipe(this.compiled, servings, units);
                this.servings = servings;
                this.units = units;
            } catch (error) {
                console.error('Could not work out the amounts:', error);
                this.showOriginalAfterError();
            }
        },

        /** Opens the cook screen with the servings and units chosen here. */
        get cookUrl() {
            return cookLink(recipeId, this.servings, this.units);
        },

        /** A link to the page the recipe came from. Pasted recipes have none. */
        get originalUrl() {
            return /^https?:/i.test(this.recipe.url) ? this.recipe.url : null;
        },
    };
}

globalThis.document?.addEventListener('alpine:init', () => {
    globalThis.Alpine.data('recipePage', recipePage);
});
