/**
 * Keeps the screen on and makes the timer sound. Both are extras: where the browser lacks or
 * refuses them, nothing happens and the cook goes on.
 */

const BEEPS = [0, 0.3, 0.6];
const BEEP_SECONDS = 0.2;

export function cookDevice(scope = globalThis) {
    let audio = null;
    let lock = null;
    let asking = false;
    let wanted = false;

    /** Browsers let go of the lock whenever the page is hidden, so this is called again then. */
    async function keepAwake() {
        if (!wanted || asking || (lock && !lock.released)) return;
        asking = true;
        try {
            lock = await scope.navigator.wakeLock.request('screen');
            if (!wanted) await lock.release();
        } catch {
            lock = null;
        } finally {
            asking = false;
        }
    }

    return {
        keepAwake() {
            wanted = true;
            return keepAwake();
        },
        async letSleep() {
            wanted = false;
            await lock?.release().catch(() => {});
        },
        /** Call this from a tap. Browsers keep sound off until then, and may pause it later. */
        async allowSound() {
            try {
                audio ??= new (scope.AudioContext ?? scope.webkitAudioContext)();
                if (audio.state !== 'running') await audio.resume();
            } catch {
                // No sound. The screen still says that the time is up.
            }
        },
        ring() {
            if (audio?.state !== 'running') return;
            for (const delay of BEEPS) {
                const from = audio.currentTime + delay;
                const tone = audio.createOscillator();
                const volume = audio.createGain();
                tone.frequency.value = 880;
                volume.gain.setValueAtTime(0.5, from);
                // Fading out avoids a click at the end.
                volume.gain.exponentialRampToValueAtTime(0.001, from + BEEP_SECONDS);
                tone.connect(volume).connect(audio.destination);
                tone.start(from);
                tone.stop(from + BEEP_SECONDS);
            }
        },
    };
}
