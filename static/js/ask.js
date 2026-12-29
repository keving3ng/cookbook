/** Ask the server. `message` is the reason in plain words when the answer is not a success. */
export async function ask(url, body, method = 'POST') {
    let response;
    try {
        response = await fetch(url, body === undefined ? {} : {
            method,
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
