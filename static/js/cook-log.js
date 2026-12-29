/**
 * Sends the timings of finished cooks to the server. No DOM access.
 *
 * A log is kept in the browser until the server has it, so a lost connection or a closed page
 * loses nothing. Each cook has its own key, so that open pages do not overwrite each other.
 */

import { ask } from './ask.js';
import { stepTimings } from './engine/learn.js';

const PREFIX = 'cookbook.log.';

export function cookLog(session) {
    const { revision, servings, startedAt, state } = session;
    return {
        revision,
        servings,
        // The server knows the cook by this, so sending it twice saves it once.
        started_at: new Date(startedAt).toISOString(),
        steps: stepTimings(session, state),
    };
}

/** `getStorage` returns something like `localStorage`. Browsers may refuse to hand it over. */
export function logOutbox(getStorage = () => globalThis.localStorage) {
    const attempt = (work, otherwise) => {
        try {
            return work(getStorage());
        } catch (error) {
            console.warn('Could not use the saved cook logs:', error);
            return otherwise;
        }
    };
    const keyOf = (recipeId, startedAt) => `${PREFIX}${recipeId}.${startedAt}`;

    /** Send what is kept under this key, and forget it once there is no more use for it. */
    async function deliver(key, recipeId, text) {
        const answer = await ask(`/api/recipes/${recipeId}/cook-logs`, JSON.parse(text));
        // Only these can never work later. A 404 may also come from a proxy in front of the app.
        const refused = answer.status === 422
            || (answer.status === 404 && answer.data.detail === 'Recipe not found');
        if (refused) console.error('The server refused a cook log:', answer.data);
        if (answer.status === 200 || refused) {
            attempt((storage) => {
                // The cook may have been undone and finished again meanwhile.
                if (storage.getItem(key) === text) storage.removeItem(key);
            });
        }
        return { ...answer, refused };
    }

    return {
        /** Send one cook. `kept` is true when it failed and will be tried again. */
        async send(recipeId, session) {
            const key = keyOf(recipeId, session.startedAt);
            const text = JSON.stringify(cookLog(session));
            const saved = attempt((storage) => {
                storage.setItem(key, text);
                return true;
            }, false);
            const { status, data, refused } = await deliver(key, recipeId, text);
            return { sent: status === 200, kept: saved && status !== 200 && !refused, data };
        },

        /** The cook goes on after all, so it has no final timings yet. */
        drop: (recipeId, session) => attempt(
            (storage) => storage.removeItem(keyOf(recipeId, session.startedAt)),
        ),

        /** Try again to send everything that is still here. */
        async sendWaiting() {
            const waiting = attempt((storage) => (
                Array.from({ length: storage.length }, (_, i) => storage.key(i))
                    .filter((key) => key.startsWith(PREFIX))
                    .map((key) => [key, storage.getItem(key)])
            ), []);
            for (const [key, text] of waiting) {
                try {
                    await deliver(key, key.slice(PREFIX.length).split('.')[0], text);
                } catch (error) {
                    // One that cannot be read must not hold up the others.
                    console.error('Could not send a cook log:', error);
                }
            }
        },
    };
}
