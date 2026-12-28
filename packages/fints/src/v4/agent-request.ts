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
                    const { location, "content-encoding": encoding } = message.headers;
                    const headers = location ? { location } : {};
                    // A response with one of these states must not have a body.
                    if ([204, 205, 304].includes(status)) {
                        return resolve(new Response(null, { status, headers }));
                    }
                    try {
                        resolve(new Response(decompress(Buffer.concat(chunks), encoding), { status, headers }));
                    } catch (error) {
                        reject(error);
                    }
                });
            },
        );
        request.on("error", fail);
        request.end(init.body);
    });
}

/**
 * In contrast to `fetch()`, the https module does not decompress the body.
 */
function decompress(body: Buffer<ArrayBuffer>, encoding = ""): Buffer<ArrayBuffer> {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const zlib = require("zlib") as typeof import("zlib");
    const encodings = encoding.toLowerCase().split(",");
    // They are listed in the order in which they were applied.
    return encodings.reduceRight((content, name) => {
        switch (name.trim()) {
            case "gzip":
            case "x-gzip":
            case "deflate":
                return content.length > 0 ? zlib.unzipSync(content) : content;
            case "br":
                return content.length > 0 ? zlib.brotliDecompressSync(content) : content;
            default:
                return content;
        }
    }, body);
}
