import "isomorphic-fetch";
import { verbose } from "./logger";
import { encodeBase64, decodeBase64 } from "./utils";
import { Request } from "./request";
import { Response } from "./response";
import { Connection } from "./types";
import { RedirectError, rejectRedirect } from "./http-redirect";

/**
 * Configuration specifying how to reach the fints server.
 */
export class ConnectionConfig {
    /**
     * The URL to reach the server at.
     */
    public url: string;
    /**
     * If set to `true`, will log all requests performed and responses received.
     */
    public debug = false;
    /**
     * Timeout in milliseconds for HTTP requests. Default: 30000 (30 seconds)
     */
    public timeout = 30000;
    /**
     * Maximum number of retry attempts for failed requests. Default: 3
     * Orders (e.g. transfers) and messages carrying a TAN are never sent again.
     */
    public maxRetries = 3;
    /**
     * Base delay in milliseconds for exponential backoff. Default: 1000 (1 second)
     */
    public retryDelay = 1000;
}

/**
 * A connection used by clients to reach the fints server.
 */
export class HttpConnection extends ConnectionConfig implements Connection {
    constructor(config: ConnectionConfig) {
        super();
        Object.assign(this, config);
    }

    public async send(request: Request): Promise<Response> {
        const { url } = this;
        // Don't log full request string to avoid exposing credentials
        verbose(`Sending Request to ${url}`);
        if (this.debug) {
            verbose(`Parsed Request:\n${request.debugString}`);
        }

        const maxRetries = request.isRepeatable ? this.maxRetries : 0;
        let lastError: Error | null = null;
        let attempt = 0;

        while (attempt <= maxRetries) {
            try {
                const controller = new AbortController();
                const timeoutId = setTimeout(() => controller.abort(), this.timeout);

                try {
                    const httpRequest = await fetch(url, {
                        method: "POST",
                        body: encodeBase64(String(request)),
                        signal: controller.signal,
                        redirect: "manual",
                    });
                    rejectRedirect(httpRequest, url);

                    if (!httpRequest.ok) {
                        throw new Error(`Received bad status code ${httpRequest.status} from FinTS endpoint.`);
                    }

                    const responseString = decodeBase64(await httpRequest.text());
                    verbose(`Received Response: ${responseString}`);
                    const response = new Response(responseString);
                    if (this.debug) {
                        verbose(`Parsed Response:\n${response.debugString}`);
                    }
                    return response;
                } finally {
                    clearTimeout(timeoutId);
                }
            } catch (error) {
                if (error instanceof RedirectError) {
                    throw error;
                }
                lastError = error as Error;
                attempt++;

                // Check if error is due to timeout (AbortError is thrown when fetch is aborted)
                const isTimeout = error.name === "AbortError";

                if (attempt <= maxRetries) {
                    // Calculate exponential backoff delay
                    const delay = this.retryDelay * Math.pow(2, attempt - 1);
                    verbose(
                        `Request failed (attempt ${attempt}/${maxRetries + 1}), retrying in ${delay}ms: ${error.message}`,
                    );
                    await new Promise((resolve) => setTimeout(resolve, delay));
                } else {
                    // Max retries reached
                    const hint = request.isRepeatable
                        ? ""
                        : ". The bank may have processed the order nevertheless, check this before submitting it again.";
                    if (isTimeout) {
                        throw new Error(
                            `FinTS request timed out after ${maxRetries + 1} attempts (timeout: ${this.timeout}ms)${hint}`,
                        );
                    }
                    throw new Error(
                        `FinTS request failed after ${maxRetries + 1} attempts: ${lastError.message}${hint}`,
                    );
                }
            }
        }

        // This should never be reached, but TypeScript needs it
        throw lastError || new Error("Unknown error during FinTS request");
    }
}
