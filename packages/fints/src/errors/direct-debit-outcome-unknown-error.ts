import { DirectDebitSubmission } from "../types";

/**
 * The direct debit was sent, but the bank neither confirmed nor rejected it, e.g. because the connection was interrupted.
 *
 * Check the submitted orders at the bank before submitting the direct debit again, as it may have been accepted.
 */
export class DirectDebitOutcomeUnknownError extends Error {
    constructor(
        reason: string,
        public directDebitSubmission: DirectDebitSubmission,
        public cause?: unknown,
    ) {
        super(`The outcome of the direct debit is unknown, check with the bank before submitting it again: ${reason}`);

        if (Error.captureStackTrace) {
            Error.captureStackTrace(this, DirectDebitOutcomeUnknownError);
        }
    }
}
