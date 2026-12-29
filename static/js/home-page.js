/** The home page. Load this before Alpine, which starts as soon as it has loaded. */

/** How many recipes are shown at first, and added by each "Show more". */
export const PAGE_SIZE = 100;
/** The most the server gives in one answer. */
const MAX_LIMIT = 500;

/** The first `wanted` recipes that match the search, and how many match in all. */
async function fetchRecipes(search, wanted) {
    let recipes = [];
    let total = 0;
    do {
        const params = new URLSearchParams({
            skip: recipes.length,
            limit: Math.min(MAX_LIMIT, wanted - recipes.length),
        });
        if (search) params.set('search', search);
        const response = await fetch(`/api/recipes?${params}`);
        if (!response.ok) throw new Error(`Server answered ${response.status}`);
        const data = await response.json();
        // The list changed between two answers, so they do not fit together: start again.
        const changed = recipes.length > 0 && data.total !== total;
        recipes = changed ? [] : [...recipes, ...data.recipes];
        total = data.total;
        if (!changed && data.recipes.length === 0) break;
    } while (recipes.length < Math.min(wanted, total));
    return { recipes, total };
}

export function homePage() {
    /** Counts the loads, so that only the answer to the newest one is used. */
    let newest = 0;
    /** How many recipes to show, if there are that many. */
    let wanted = PAGE_SIZE;

    return {
        recipes: [],
        /** How many recipes match the search, shown or not. */
        total: 0,
        searchQuery: '',
        /** The search that `recipes` answers, or null when nothing has been loaded. */
        shownQuery: null,
        loading: false,
        /** Whether the list on screen is for another search than the one being loaded. */
        replacing: false,
        loadError: '',

        init() {
            return this.search();
        },

        search() {
            wanted = PAGE_SIZE;
            return this.load();
        },

        showMore() {
            wanted = this.recipes.length + PAGE_SIZE;
            return this.load();
        },

        async load() {
            newest += 1;
            const request = newest;
            const query = this.searchQuery;
            this.loading = true;
            this.replacing = query !== this.shownQuery;
            this.loadError = '';
            try {
                const { recipes, total } = await fetchRecipes(query, wanted);
                if (request !== newest) return;
                this.recipes = recipes;
                this.total = total;
                this.shownQuery = query;
            } catch (error) {
                if (request !== newest) return;
                console.error('Failed to load recipes:', error);
                // Recipes already on screen for this search are still right, so they stay.
                if (this.replacing) {
                    this.recipes = [];
                    this.total = 0;
                    this.shownQuery = null;
                }
                this.loadError = 'Could not load recipes. Please try again.';
            }
            this.loading = false;
            this.replacing = false;
        },

        async deleteRecipe(id) {
            if (!globalThis.confirm('Are you sure you want to delete this recipe?')) return;
            try {
                const response = await fetch(`/api/recipes/${id}`, { method: 'DELETE' });
                if (!response.ok) throw new Error(`Server answered ${response.status}`);
            } catch (error) {
                console.error('Failed to delete recipe:', error);
                globalThis.alert('Failed to delete recipe');
                return;
            }
            // Take it off the screen even if loading the list again fails.
            const left = this.recipes.filter((recipe) => recipe.id !== id);
            this.total -= this.recipes.length - left.length;
            this.recipes = left;
            await this.load();
        },
    };
}

globalThis.document?.addEventListener('alpine:init', () => {
    globalThis.Alpine.data('homePage', homePage);
});
