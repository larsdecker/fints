import { CreditTransferSubmission } from "../types";

/**
 * The transfer was sent, but the bank neither confirmed nor rejected it, e.g. because the connection was interrupted.
 *
 * Look for the `endToEndId` in the statements before submitting the transfer again, as it may have been executed.
 */
export class TransferOutcomeUnknownError extends Error {
    constructor(
        reason: string,
        public creditTransferSubmission: CreditTransferSubmission,
        public cause?: unknown,
    ) {
        super(`The outcome of the transfer is unknown, check the account before submitting it again: ${reason}`);

        if (Error.captureStackTrace) {
            Error.captureStackTrace(this, TransferOutcomeUnknownError);
        }
    }
}
