import { formatErrorCode } from "../error-codes";
import { FinTS4Response, FinTS4ReturnValue, TanChallenge } from "./types";

/**
 * The bank rejected a request.
 */
export class FinTS4ResponseError extends Error {
    /** Only the return values which report an error. */
    public readonly errors: FinTS4ReturnValue[];

    constructor(public readonly response: FinTS4Response) {
        const errors = response.returnValues.filter(({ isError }) => isError);
        const texts = errors.map(({ code, message }) => formatErrorCode(code, message));
        super(`FinTS 4.1: The bank rejected the request: ${Array.from(new Set(texts)).join(", ")}`);
        this.name = "FinTS4ResponseError";
        this.errors = errors;
    }

    public hasCode(code: string): boolean {
        return this.response.returnValues.some((value) => value.code === code);
    }
}

/**
 * A TAN is required, but no `tanCallback` is configured.
 */
export class FinTS4TanRequiredError extends Error {
    constructor(public readonly challenge: TanChallenge) {
        super(
            `FinTS 4.1: A TAN is required, provide a tanCallback to enter it: ${challenge.challengeText ?? "no challenge"}`,
        );
        this.name = "FinTS4TanRequiredError";
    }
}

/**
 * It is unknown whether the bank received and processed a request.
 */
export class FinTS4ConnectionError extends Error {
    constructor(
        message: string,
        public readonly cause?: unknown,
    ) {
        super(message);
        this.name = "FinTS4ConnectionError";
    }
}
