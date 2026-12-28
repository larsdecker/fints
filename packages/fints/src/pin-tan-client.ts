import { Client } from "./client";
import { Dialog, DialogConfig } from "./dialog";
import { Request } from "./request";
import { HttpConnection, ConnectionConfig } from "./http-connection";
import { Segment } from "./segments";
import { HITAN } from "./segments/hitan";
import { Connection, Statement } from "./types";
import { PRODUCT_NAME } from "./constants";
import { DecoupledTanConfig, DecoupledTanStatusCallback } from "./decoupled-tan";
import { TanRequiredError } from "./errors/tan-required-error";
import { Response } from "./response";
import { BankSession } from "./session";

/**
 * Set of options needed to construct a `PinTanClient`.
 */
export interface PinTanClientConfig extends Partial<ConnectionConfig> {
    /**
     * The fints product identification.
     */
    productId?: string;
    /**
     * The banks identification number (Bankleitzahl).
     */
    blz: string;
    /**
     * The username or identification number.
     */
    name: string;
    /**
     * The pin code or password used for authenticating with the fints server.
     */
    pin: string;
    /**
     * The URL to reach the server at.
     */
    url: string;
    /**
     * If set to `true`, will log all requests performed and responses received.
     */
    debug?: boolean;
    /**
     * The security function of the TAN method to use, e.g. "923". Defaults to the first one allowed by the bank.
     */
    tanMethodId?: string;
    /**
     * The name of the TAN medium to use, e.g. the name of the registered mobile phone.
     */
    tanMedium?: string;
    /**
     * The session of an earlier client, see `PinTanClient.session`. Saves the synchronisation.
     */
    session?: BankSession;
    /**
     * Configuration for decoupled TAN (asynchronous authentication)
     */
    decoupledTanConfig?: DecoupledTanConfig;
}

export class PinTanClient extends Client {
    /**
     * Connection used to reach the server.
     */
    private connection: Connection;
    /**
     * Configuration for connecting and authenticating.
     */
    protected config: PinTanClientConfig;
    /**
     * The session to start new dialogs with, unless the latest dialog provides a newer one.
     */
    private storedSession?: BankSession;
    private latestDialog?: Dialog;

    constructor(config: PinTanClientConfig) {
        super();
        this.config = config;
        const { url, debug, timeout, maxRetries, retryDelay } = config;
        const connectionConfig: ConnectionConfig = {
            url,
            debug: debug ?? false,
            timeout: timeout ?? 30000,
            maxRetries: maxRetries ?? 3,
            retryDelay: retryDelay ?? 1000,
        };
        this.connection = new HttpConnection(connectionConfig);
        this.storedSession = config.session;
    }

    public createDialog(dialogConfig?: DialogConfig) {
        const { blz, name, pin, productId = PRODUCT_NAME, tanMethodId, tanMedium, decoupledTanConfig } = this.config;
        const { connection } = this;
        const dialog = new Dialog(
            dialogConfig ? dialogConfig : { blz, name, pin, systemId: "0", productId, tanMethodId, tanMedium },
            connection,
            decoupledTanConfig,
        );
        this.storedSession = this.session;
        // A TAN method unknown to the session may have been activated since, hence synchronize again in this case.
        const isUsable = !tanMethodId || this.storedSession?.allowedTanMethodIds.includes(String(tanMethodId));
        if (!dialogConfig && this.storedSession && isUsable) {
            dialog.restoreSession(this.storedSession);
        }
        this.latestDialog = dialog;
        return dialog;
    }

    /**
     * The state to reuse in later clients, so that the bank recognizes them as the same system and no further
     * synchronisation is necessary. `undefined` as long as the bank was not contacted.
     *
     * Can be stored as JSON. The bank may update it with every request, so store it again after using the client.
     * Contains no PIN, but the user's name and account numbers.
     */
    public get session(): BankSession | undefined {
        return this.latestDialog?.exportSession() ?? this.storedSession;
    }

    /**
     * Discard the session and synchronize again. Necessary if the bank does not accept the system id any longer.
     */
    public async synchronize(): Promise<BankSession> {
        this.storedSession = undefined;
        this.latestDialog = undefined;
        await this.createDialog().sync();
        return this.session;
    }

    public createRequest(dialog: Dialog, segments: Segment<any>[], tan?: string) {
        const { blz, name, pin } = this.config;
        const { systemId, dialogId, msgNo, tanMethods } = dialog;
        return new Request({ blz, name, pin, systemId, dialogId, msgNo, segments, tanMethods, tan });
    }

    protected applyNewPin(dialog: Dialog, newPin: string): void {
        super.applyNewPin(dialog, newPin);
        // Copy instead of mutating, as the config object belongs to the caller.
        this.config = { ...this.config, pin: newPin };
    }

    /**
     * Handle a decoupled TAN challenge with automatic polling
     *
     * High-level method for handling decoupled TAN authentication flow.
     * Automatically manages the polling lifecycle and provides status updates
     * through an optional callback.
     *
     * **Usage Pattern:**
     * ```typescript
     * try {
     *   await client.creditTransfer(account, transfer);
     * } catch (error) {
     *   if (error instanceof TanRequiredError && error.isDecoupledTan()) {
     *     await client.handleDecoupledTanChallenge(error, (status) => {
     *       console.log(`State: ${status.state}, Requests: ${status.statusRequestCount}`);
     *     });
     *   }
     * }
     * ```
     *
     * **FinTS Specification:**
     * - Implements tanProcess="2" polling per FinTS 3.0 PINTAN
     * - Uses HKTAN segment for status checks
     * - Respects server timing from HITANS segment
     *
     * Use {@link completeDecoupledStatements} for statements instead, as the response only contains the first page.
     *
     * @param error The TanRequiredError that contains the challenge information
     * @param statusCallback Optional callback for status updates during polling
     * @return The final response after confirmation
     *
     * @throws {Error} If the error is not a decoupled TAN challenge
     * @throws {DecoupledTanError} If polling fails (timeout, cancellation, etc.)
     *
     * @see Dialog.handleDecoupledTan for lower-level control
     * @see https://www.hbci-zka.de/ for FinTS specification
     */
    public async handleDecoupledTanChallenge(
        error: TanRequiredError,
        statusCallback?: DecoupledTanStatusCallback,
    ): Promise<Response> {
        if (!error.isDecoupledTan()) {
            throw new Error(
                "The provided TanRequiredError does not represent a decoupled TAN challenge. " +
                    "Only call handleDecoupledTanChallenge when error.isDecoupledTan() returns true. " +
                    "For regular TAN challenges, use your normal TAN handling flow instead.",
            );
        }

        const { dialog } = error;
        const response = await dialog.handleDecoupledTan(
            error.transactionReference,
            error.challengeText,
            statusCallback,
        );
        if (dialog.pendingPin !== undefined) {
            this.applyNewPin(dialog, dialog.pendingPin);
        }
        const submission = error.creditTransferSubmission ?? error.directDebitSubmission;
        if (submission) {
            // HITAN refers to the status request, which may have been sent together with other segments.
            const segNo = response.findSegment(HITAN)?.reference;
            this.applyAcknowledgement(submission, response, segNo);
        }
        return response;
    }

    /**
     * Wait until the user approved a query for statements in an app and fetch all of its pages.
     *
     * The bank may ask for another approval while fetching further pages. In this case a new `TanRequiredError` is
     * thrown, which can be passed to this method again. Pages received before are kept.
     *
     * @param error The TanRequiredError thrown by `statements()`.
     * @param statusCallback Optional callback for status updates during polling
     * @return A list of all statements in the range requested originally.
     *
     * @throws {Error} If the error is not a decoupled TAN challenge for statements
     * @throws {DecoupledTanError} If polling fails (timeout, cancellation, etc.)
     */
    public async completeDecoupledStatements(
        error: TanRequiredError,
        statusCallback?: DecoupledTanStatusCallback,
    ): Promise<Statement[]> {
        return this.completeApprovedStatements(error.dialog, () =>
            this.handleDecoupledTanChallenge(error, statusCallback),
        );
    }
}
