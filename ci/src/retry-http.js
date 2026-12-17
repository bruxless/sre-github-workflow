import { setTimeout as delay } from 'node:timers/promises';

const transientStatuses = new Set([408, 429, 500, 502, 503, 504]);
const transientCodes = new Set(['ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'EAI_AGAIN', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_SOCKET', 'UND_ERR_HEADERS_TIMEOUT']);

function retryDelay(response, now, maxDelay) {
    const header = response.headers?.get('retry-after');
    if (!header) return 1000;
    const value = /^\d+$/.test(header) ? Number(header) * 1000 : Date.parse(header) - now();
    if (!Number.isFinite(value)) return 1000;
    // Do not disregard a server's requested wait or hold a runner for minutes.
    return value > maxDelay ? null : Math.max(1000, value);
}

/** Retry a safe read or explicitly idempotent request at most once.
 * The caller must provide a fresh per-attempt timeout signal.
 */
export async function retryHttp(operation, { pause = delay, now = Date.now, maxDelay = 5000 } = {}) {
    let response;
    try {
        response = await operation();
    } catch (error) {
        if (error.name !== 'TimeoutError' && !transientCodes.has(error.cause?.code ?? error.code)) throw error;
        await pause(1000);
        return operation();
    }
    if (!transientStatuses.has(response.status)) return response;
    const wait = retryDelay(response, now, maxDelay);
    if (wait === null) return response;
    // Release the unsuccessful response before making a second request.
    try { await response.body?.cancel(); } catch { /* The connection may already be closed. */ }
    await pause(wait);
    return operation();
}
