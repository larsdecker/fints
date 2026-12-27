import { Dialog } from "../dialog";
import { CreditTransferSubmission } from "../types";
import { VopResult } from "../vop";

/**
 * The name of the payee does not match the IBAN or could not be checked. The transfer was not executed yet.
 *
 * Show `vopResult` including its `notice` to the user. Call `client.confirmCreditTransfer()` to execute the transfer
 * nevertheless, or `dialog.end()` to discard it.
 */
export class VopConfirmationRequiredError extends Error {
    constructor(
        public vopResult: VopResult,
        public dialog: Dialog,
        public creditTransferSubmission: CreditTransferSubmission,
    ) {
        super(`The payee needs to be confirmed (result of the name check: ${vopResult.result}).`);

        if (Error.captureStackTrace) {
            Error.captureStackTrace(this, VopConfirmationRequiredError);
        }
    }
}
