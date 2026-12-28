/**
 * Send a request using a custom `https.Agent`. The `fetch()` of Node.js silently ignores the option `agent`, so the
 * request is sent by the https module instead.
 *
 * Redirects are never followed, like with `redirect: "manual"`.
 */
export function fetchWithAgent(url: string, init: RequestInit, agent: unknown): Promise<globalThis.Response> {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const https = require("https") as typeof import("https");
    const headers: Record<string, string> = {};
    new Headers(init.headers).forEach((value, name) => (headers[name] = value));
    return new Promise((resolve, reject) => {
        // Aborting while the response is received would otherwise look like a lost connection.
        const fail = (error: Error) => reject(init.signal?.aborted ? init.signal.reason : error);
        const request = https.request(
            url,
            {
                method: init.method,
                headers,
                agent: agent as import("https").Agent,
                signal: init.signal ?? undefined,
            },
            (message) => {
                const chunks: Buffer[] = [];
                message.on("data", (chunk: Buffer) => chunks.push(chunk));
                message.on("error", fail);
                message.on("end", () => {
                    const { statusCode: status } = message;
                    const { location } = message.headers;
                    // A response with one of these states must not have a body.
                    const body = [204, 205, 304].includes(status) ? null : Buffer.concat(chunks);
                    resolve(new Response(body, { status, headers: location ? { location } : {} }));
                });
            },
        );
        request.on("error", fail);
        request.end(init.body);
    });
}
