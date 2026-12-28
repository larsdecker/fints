/**
 * The server answered with a redirect.
 *
 * It is not followed, because the request contains the PIN and must only be sent to the configured URL.
 */
export class RedirectError extends Error {
    constructor(location?: string) {
        super(
            "The FinTS endpoint redirects to a different address. This is not followed, as the request contains the PIN. " +
                `Check the configured URL${location ? ` (redirected to ${location})` : ""}.`,
        );

        if (Error.captureStackTrace) {
            Error.captureStackTrace(this, RedirectError);
        }
    }
}

/**
 * Expects a response to a request sent with `redirect: "manual"`.
 *
 * @throws A `RedirectError` if the response is a redirect.
 */
export function rejectRedirect(response: globalThis.Response, url: string): void {
    // Browsers hide the status and location of a redirect.
    if (response.type !== "opaqueredirect" && !(response.status >= 300 && response.status < 400)) {
        return;
    }
    const location = response.headers?.get("location");
    let target: string | undefined;
    try {
        // Without the query, which may contain identifiers.
        const { origin, pathname } = new URL(location, url);
        target = location ? origin + pathname : undefined;
    } catch {
        // The location is only informative.
    }
    throw new RedirectError(target);
}
