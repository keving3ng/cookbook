/**
 * The link from the recipe page to the cook screen. It carries the chosen servings and units,
 * so that the cook starts with the amounts that were on the recipe page.
 */

const UNITS = ['written', 'metric'];

export const cookLink = (recipeId, servings, units) => (
    `/recipes/${recipeId}/cook?${new URLSearchParams({ servings, units })}`
);

/** The choice in a link's query. Null for what is missing or makes no sense: anyone can type a link. */
export function readCookLink(query) {
    const params = new URLSearchParams(query);
    const servings = params.get('servings') ?? '';
    const units = params.get('units');
    return {
        servings: /^[1-9]\d*$/.test(servings) && Number.isSafeInteger(Number(servings))
            ? Number(servings) : null,
        units: UNITS.includes(units) ? units : null,
    };
}
