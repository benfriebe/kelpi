/**
 * The control secret: what a caller presents before the daemon reads anything else on a TCP
 * control connection (wire-protocol.md §1.3).
 *
 * The unix control socket is mode 0600, so only its owner can connect, and it needs nothing more.
 * A loopback TCP port is open to every local user and, through a cross-protocol `fetch`, possibly
 * to a web page. So on TCP the FIRST line must be
 *
 *     {"command":"auth","secret":"<64 hex chars>"}
 *
 * and anything else ends the connection: a different command is answered with one
 * `{"ok":false,"code":"unauthorized",…}` line and closed, a line that is not a JSON object (an
 * HTTP request line, say) is closed without an answer. Success is silent, so a client writes the
 * auth line and its request together and reads one reply, as it always has.
 *
 * The secret lives in `<run dir>/control.secret` (0600, in the 0700 run dir), minted once and kept
 * across daemon restarts and protocol bumps, because shells outlive their daemon and carry it in
 * their environment as `KELPI_SOCKET_SECRET`. A `kelpi` run where the variable is unset reads the
 * file instead (`packages/cli/src/transport.ts`).
 *
 * Pure: names and shapes only, no file or socket access.
 */

/** The first line on a TCP control connection names this command. */
export const CONTROL_AUTH_COMMAND = 'auth';

/** The pane environment variable carrying the secret beside `KELPI_SOCKET`. */
export const CONTROL_SECRET_ENV = 'KELPI_SOCKET_SECRET';

/** The file in the run directory holding it. Not protocol-versioned, like `pane-route.port`. */
export const CONTROL_SECRET_FILE = 'control.secret';

/** `code` of the one reply a refused TCP connection gets. */
export const CONTROL_UNAUTHORIZED_CODE = 'unauthorized';

/** What a refused caller is told; it names the cause without saying which half was wrong. */
export const CONTROL_UNAUTHORIZED_ERROR = 'missing or wrong secret on the TCP control route';

/** A secret is 32 random bytes as 64 lower-case hex characters. */
export function isControlSecret(value: unknown): value is string {
    return typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
}

/** The auth line, newline included. */
export function controlAuthLine(secret: string): string {
    return `${JSON.stringify({ command: CONTROL_AUTH_COMMAND, secret })}\n`;
}

/** Is this parsed reply the daemon refusing an unauthenticated TCP caller? */
export function isControlUnauthorizedReply(reply: unknown): boolean {
    return (
        typeof reply === 'object' &&
        reply !== null &&
        !Array.isArray(reply) &&
        (reply as Record<string, unknown>)['ok'] === false &&
        (reply as Record<string, unknown>)['code'] === CONTROL_UNAUTHORIZED_CODE
    );
}
