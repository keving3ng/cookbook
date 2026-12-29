/** Random valid recipes for the plan tests. The same seed always gives the same recipe. */

/** Seeded random whole numbers (the mulberry32 generator). */
export function randomNumbers(seed) {
    let a = seed;
    const below = (limit) => {
        a = (a + 0x6d2b79f5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return Math.floor((((t ^ (t >>> 14)) >>> 0) / 2 ** 32) * limit);
    };
    return { below, chance: (percent) => below(100) < percent };
}

const EQUIPMENT = ['burner', 'burner', 'oven', 'large_pan', 'large_pot'];

function randomTime({ below }) {
    const minutes = 1 + below(20);
    const scale = ['fixed', 'linear', 'batches'][below(3)];
    return scale === 'batches'
        ? { minutes, scale, servings_per_batch: 1 + below(6) }
        : { minutes, scale };
}

/** A cook: a random recipe with random servings and a random number of burners. */
export function randomCook(seed) {
    const random = randomNumbers(seed);
    const { below, chance } = random;
    const burner = 1 + below(4);
    const count = 1 + below(12);
    const density = 10 + below(50);
    const steps = Array.from({ length: count }, (_, i) => {
        const needs = EQUIPMENT.filter(() => chance(25));
        return {
            id: `s${i}`,
            do: i === 0 ? 'Use {x}' : 'Cook',
            makes: `result ${i}`,
            uses: i === 0 ? [{ ingredient: 'x' }] : [],
            after: Array.from({ length: i }, (__, j) => `s${j}`).filter(() => chance(density)),
            attention: chance(50) ? 'hands_on' : 'passive',
            time: randomTime(random),
            // Two burners at once is allowed, but only in a kitchen that has them.
            needs: burner === 1 ? [...new Set(needs)] : needs,
            ...(chance(60) ? { holds_min: chance(40) ? 0 : below(20) } : {}),
        };
    });
    // The order the steps are listed in must not matter, beyond settling ties.
    for (let i = count - 1; i > 0; i -= 1) {
        const j = below(i + 1);
        [steps[i], steps[j]] = [steps[j], steps[i]];
    }
    const recipe = {
        format: 1,
        title: `Random ${seed}`,
        servings: 1 + below(6),
        ingredients: [{ id: 'x', name: 'x', amount: '1', unit: null }],
        steps,
    };
    return { recipe, servings: 1 + below(12), kitchen: { burner } };
}
