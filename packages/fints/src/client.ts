import "isomorphic-fetch";
import { Dialog, DialogConfig, PendingStatements, PendingTransfer } from "./dialog";
import { Parse } from "./parse";
import {
    Segment,
    HKSPA,
    HISPA,
    HKKAZ,
    HIKAZ,
    HKCAZ,
    HICAZ,
    HKSAL,
    HISAL,
    HKCDB,
    HICDB,
    HKTAN,
    HKWPD,
    HIWPD,
    HKDSE,
    HIDSE,
    HKCCS,
    HICCS,
    HKPAE,
    HKCSE,
    HICSE,
    HKTAB,
    HITAB,
    HIRMS,
    HIVPP,
    HKVPA,
    HKVPP,
} from "./segments";
import { parseCamt052 } from "./camt052-parser";
import { Request } from "./request";
import { Response } from "./response";
import {
    SEPAAccount,
    Statement,
    Balance,
    StandingOrder,
    Holding,
    DirectDebitRequest,
    DirectDebitSubmission,
    CreditTransferRequest,
    CreditTransferSubmission,
    ScheduledCreditTransferRequest,
    ScheduledCreditTransferSubmission,
    BankCapabilities,
    TanMedium,
} from "./types";
import { read } from "mt940-js";
import { parse86Structured } from "./mt940-86-structured";
import { MT535Parser } from "./mt535";
import {
    selectPain008Descriptor,
    buildDirectDebitSubmission,
    selectPain001Descriptor,
    buildCreditTransferSubmission,
    validateCreditTransfer,
    validateDirectDebit,
} from "./pain";
import { ResponseError } from "./errors/response-error";
import { TanRequiredError } from "./errors/tan-required-error";
import { DirectDebitOutcomeUnknownError } from "./errors/direct-debit-outcome-unknown-error";
import { TransferOutcomeUnknownError } from "./errors/transfer-outcome-unknown-error";
import { VopConfirmationRequiredError } from "./errors/vop-confirmation-required-error";
import { HITAN } from "./segments/hitan";
import { TanMethod } from "./tan-method";
import { VopCheck } from "./vop";

/**
 * How long to wait for the bank to check the name of a payee.
 */
const VOP_TIMEOUT = 120000;

type TransferOrder = Pick<PendingTransfer, "orderType" | "account">;

/**
 * An abstract class for communicating with a fints server.
 * For a common implementation look at `PinTanClient`.
 */
export abstract class Client {
    /**
     * Create a new dialog.
     */
    protected abstract createDialog(dialogConfig?: DialogConfig): Dialog;
    /**
     * Create a request.
     */
    protected abstract createRequest(dialog: Dialog, segments: Segment<any>[], tan?: string): Request;

    /**
     * Use a new PIN for all further requests after the bank confirmed a PIN change.
     * Clients which keep their own copy of the PIN need to override this method and update it.
     *
     * @param dialog The dialog in which the PIN was changed.
     * @param newPin The PIN which is valid from now on.
     */
    protected applyNewPin(dialog: Dialog, newPin: string): void {
        dialog.pin = newPin;
        dialog.pendingPin = undefined;
    }

    /**
     * Make sure the parameters of the bank are known before a dialog is initialized.
     */
    private async synchronizeDialog(dialog: Dialog): Promise<void> {
        if (!dialog.isSynchronized) {
            await dialog.sync();
        }
    }

    /**
     * Fetch the TAN methods the user can choose from. Pass the `securityFunction` of the desired one as `tanMethodId`.
     */
    public async tanMethods(): Promise<TanMethod[]> {
        const dialog = this.createDialog();
        await this.synchronizeDialog(dialog);
        return dialog.tanMethods;
    }

    /**
     * Fetch the TAN media (e.g. mobile phones) registered at the bank. Pass the `name` of the desired one as `tanMedium`.
     *
     * Banks usually answer without requesting a TAN, as the medium needs to be known before a TAN can be requested.
     *
     * @param existingDialog Optionally reuse an already authenticated dialog instance.
     */
    public async tanMedia(existingDialog?: Dialog): Promise<TanMedium[]> {
        const dialog = existingDialog ?? this.createDialog();
        if (!existingDialog) {
            await this.synchronizeDialog(dialog);
        }
        if (!dialog.hktabVersion) {
            throw new Error("Querying the TAN media (HKTAB) is not supported by this bank.");
        }
        if (!existingDialog) {
            await dialog.init("HKTAB");
        }
        const response = await dialog.send(
            this.createRequest(dialog, [new HKTAB({ segNo: 3, version: dialog.hktabVersion })]),
        );
        if (!existingDialog) {
            await dialog.end();
        }
        return response.findSegments(HITAB).flatMap((segment) => segment.tanMedia);
    }

    /**
     * Retrieve the capabilities of the bank by performing a synchronisation request.
     *
     * The capabilities are derived from the parameter segments the bank advertises during
     * the initial sync dialog (e.g. HIKAZS, HISALS, HIWPDS, HICCSS, HIDSES, …).
     * No additional authentication beyond the configured credentials is required.
     * The bank is not contacted if the parameters are already known from an earlier dialog.
     *
     * @return An object describing what operations this bank supports.
     */
    public async capabilities(): Promise<BankCapabilities> {
        const dialog = this.createDialog();
        await this.synchronizeDialog(dialog);
        return dialog.capabilities;
    }

    /**
     * Fetch a list of all SEPA accounts accessible by the user.
     *
     * @param existingDialog Optionally reuse an already authenticated dialog instance.
     * @return An array of all SEPA accounts.
     */
    public async accounts(existingDialog?: Dialog): Promise<SEPAAccount[]> {
        const dialog = existingDialog ?? this.createDialog();
        const shouldInitializeDialog = !existingDialog;
        if (shouldInitializeDialog) {
            await this.synchronizeDialog(dialog);
            await dialog.init();
        }
        const response = await dialog.send(this.createRequest(dialog, [new HKSPA({ segNo: 3 })]));
        if (shouldInitializeDialog) {
            await dialog.end();
        }
        const hispa = response.findSegment(HISPA);

        return hispa.accounts.map((account) => {
            const hiupd = (dialog.hiupd ?? []).find((element) => element.account.iban === account.iban);
            if (!hiupd) {
                return account;
            }
            const { accountOwnerName1, accountName, limitValue } = hiupd.account;
            return {
                ...account,
                accountOwnerName: accountOwnerName1 || undefined,
                accountName: accountName || undefined,
                limitValue: limitValue ? Parse.num(limitValue) : undefined,
            };
        });
    }

    /**
     * Fetch the balance for a SEPA account.
     *
     * @param account The SEPA account to fetch the balance for.
     * @param existingDialog Optionally reuse an already authenticated dialog instance.
     *
     * @return The balance of the given SEPA account.
     */
    public async balance(account: SEPAAccount, existingDialog?: Dialog): Promise<Balance> {
        const dialog = existingDialog ?? this.createDialog();
        const shouldInitializeDialog = !existingDialog;
        if (shouldInitializeDialog) {
            await this.synchronizeDialog(dialog);
            await dialog.init();
        }
        let touchdowns: Map<string, string>;
        let touchdown: string | undefined;
        const responses: Response[] = [];
        do {
            const request = this.createRequest(dialog, [
                new HKSAL({
                    segNo: 3,
                    version: dialog.hisalsVersion,
                    account,
                    touchdown,
                }),
            ]);
            const response = await dialog.send(request);
            touchdowns = response.getTouchdowns(request);
            touchdown = touchdowns.get("HKSAL");
            responses.push(response);
        } while (touchdown);
        if (shouldInitializeDialog) {
            await dialog.end();
        }
        const segments: HISAL[] = responses.reduce((result, response: Response) => {
            result.push(...response.findSegments(HISAL));
            return result;
        }, []);
        const hisal: HISAL | undefined = segments.find((s) =>
            s.account.iban && account.iban
                ? s.account.iban === account.iban
                : s.account.accountNumber === account.accountNumber && s.account.blz === account.blz,
        );
        if (!hisal) {
            throw new Error("The bank did not return a balance for the requested account.");
        }
        return {
            account,
            availableBalance: hisal.availableBalance,
            bookedBalance: hisal.bookedBalance,
            currency: hisal.currency,
            creditLimit: hisal.creditLimit,
            pendingBalance: hisal.pendingBalance,
            productName: hisal.productName,
        };
    }

    /**
     * Fetch the list of holdings for a depot account.
     *
     * @param account The account to fetch holdings for.
     * @param existingDialog Optionally reuse an already authenticated dialog instance.
     *
     * @return A list of holdings contained in the depot.
     */
    public async holdings(account: SEPAAccount, existingDialog?: Dialog): Promise<Holding[]> {
        const dialog = existingDialog ?? this.createDialog();
        const shouldInitializeDialog = !existingDialog;
        if (shouldInitializeDialog) {
            await this.synchronizeDialog(dialog);
        }
        if (!dialog.hiwpdsVersion) {
            throw new Error("Holdings are not supported by this bank.");
        }
        if (shouldInitializeDialog) {
            await dialog.init();
        }
        let touchdowns: Map<string, string>;
        let touchdown: string | undefined;
        const responses: Response[] = [];
        do {
            const request = this.createRequest(dialog, [
                new HKWPD({
                    segNo: 3,
                    version: dialog.hiwpdsVersion,
                    account,
                    touchdown,
                }),
            ]);
            const response = await dialog.send(request);
            touchdowns = response.getTouchdowns(request);
            touchdown = touchdowns.get("HKWPD");
            responses.push(response);
        } while (touchdown);
        if (shouldInitializeDialog) {
            await dialog.end();
        }
        const parser = new MT535Parser();
        return responses.reduce((result: Holding[], response: Response) => {
            response.findSegments(HIWPD).forEach((segment) => {
                const raw = segment.holdings;
                if (!raw) {
                    return;
                }
                const lines = raw.split(/\r?\n/);
                if (lines.length > 0 && lines[0] === "") {
                    lines.shift();
                }
                result.push(...parser.parse(lines));
            });
            return result;
        }, []);
    }

    /**
     * Fetch a list of bank statements deserialized from the MT940 transmitted by the fints server.
     *
     * @param startDate The start of the range. If omitted, the bank returns everything it has available.
     * @param endDate The end of the range. If omitted, the range is open-ended.
     * @param existingDialog Optionally reuse an already authenticated dialog instance.
     *
     * @return A list of all statements in the specified range.
     */
    public async statements(
        account: SEPAAccount,
        startDate?: Date,
        endDate?: Date,
        existingDialog?: Dialog,
    ): Promise<Statement[]> {
        const dialog = existingDialog ?? this.createDialog();
        const shouldInitializeDialog = !existingDialog;
        if (shouldInitializeDialog) {
            await this.synchronizeDialog(dialog);
            await dialog.init();
        }
        // Prefer HKCAZ (CAMT) when bank doesn't support HKKAZ (MT940)
        const orderType = !dialog.supportsTransactions && dialog.supportsCamtTransactions ? "HKCAZ" : "HKKAZ";
        const query: PendingStatements = { orderType, account, startDate, endDate, parts: [] };
        return await this.collectStatements(dialog, query, this.statementSegments(dialog, query), {
            shouldEndDialog: shouldInitializeDialog,
        });
    }

    /**
     * Complete a query for statements that was interrupted by a TAN challenge.
     *
     * @param savedDialog The dialog returned with the {@link TanRequiredError}.
     * @param transactionReference The transaction reference from the challenge message.
     * @param tan The TAN to authorize the query.
     *
     * @return A list of all statements in the range requested originally.
     */
    public async completeStatements(
        savedDialog: DialogConfig,
        transactionReference: string,
        tan: string,
    ): Promise<Statement[]> {
        const dialog = this.createDialog(savedDialog);
        const query = dialog.pendingStatements;
        dialog.pendingStatements = undefined;
        const segments: Segment<any>[] = [];
        const version = dialog.hktanVersion >= 7 ? 7 : 6;
        segments.push(
            new HKTAN({
                segNo: 3,
                version,
                process: "2",
                segmentReference: query?.orderType ?? "HKKAZ",
                aref: transactionReference,
                medium: dialog.hktanMedium,
            }),
        );
        return await this.collectStatements(dialog, query, segments, { tan, shouldEndDialog: true });
    }

    /**
     * Fetch the statements after the user approved the query in an app.
     *
     * @param waitForApproval Resolves with the response of the bank once the user approved the query.
     */
    protected async completeApprovedStatements(
        dialog: Dialog,
        waitForApproval: () => Promise<Response>,
    ): Promise<Statement[]> {
        const query = dialog.pendingStatements;
        if (!query) {
            throw new Error("There is no query for statements awaiting approval.");
        }
        const approval = await waitForApproval();
        dialog.pendingStatements = undefined;
        // The status request, which only consists of HKTAN.
        const version = dialog.hktanVersion >= 7 ? 7 : 6;
        const segments = [new HKTAN({ segNo: 3, version, process: "S" })];
        return await this.collectStatements(dialog, query, segments, { approval, shouldEndDialog: true });
    }

    /**
     * Complete a login flow that has been interrupted by a TAN challenge.
     *
     * @param savedDialog The dialog data returned with the {@link TanRequiredError}.
     * @param transactionReference The transaction reference from the challenge message.
     * @param tan The TAN that should be used to authorize the login.
     *
     * @return A dialog that can be reused to continue the original request.
     * The caller is responsible for ending the dialog once no further messages
     * should be sent.
     */
    public async completeLogin(savedDialog: DialogConfig, transactionReference: string, tan: string): Promise<Dialog> {
        const dialog = this.createDialog(savedDialog);
        const version = dialog.hktanVersion >= 7 ? 7 : 6;
        const segments: Segment<any>[] = [
            new HKTAN({
                segNo: 3,
                version,
                process: "2",
                segmentReference: "HKIDN",
                aref: transactionReference,
                medium: dialog.hktanMedium,
            }),
        ];
        await dialog.send(this.createRequest(dialog, segments, tan));
        return dialog;
    }

    /**
     * Build the segments for one page of statements.
     */
    private statementSegments(dialog: Dialog, query: PendingStatements, touchdown?: string): Segment<any>[] {
        const { orderType, account } = query;
        // The dates are strings if the dialog was serialized while waiting for the TAN.
        const startDate = query.startDate && new Date(query.startDate);
        const endDate = query.endDate && new Date(query.endDate);
        const isCamt = orderType === "HKCAZ";
        const segments: Segment<any>[] = [
            isCamt
                ? new HKCAZ({
                      segNo: 3,
                      version: dialog.hicazsVersion,
                      account,
                      startDate,
                      endDate,
                      camtFormat: dialog.hicazsCamtFormat,
                      touchdown,
                  })
                : new HKKAZ({ segNo: 3, version: dialog.hikazsVersion, account, startDate, endDate, touchdown }),
        ];
        // Also required in an existing dialog, otherwise the bank can not ask for a TAN.
        if (dialog.hktanVersion >= 6 && (!isCamt || dialog.tanMethods.length > 0)) {
            segments.push(
                new HKTAN({
                    segNo: 4,
                    version: dialog.hktanVersion >= 7 ? 7 : 6,
                    process: "4",
                    segmentReference: orderType,
                    medium: dialog.hktanMedium,
                }),
            );
        }
        return segments;
    }

    /**
     * Send a query for statements, follow all of its pages and parse the result.
     *
     * @param query The original query. Unknown if a TAN is submitted with a dialog which was not created by this version.
     * @param segments The segments of the first message, either the query itself or the HKTAN submitting the TAN.
     * @param options.approval The response to the first message if it was sent already.
     */
    private async collectStatements(
        dialog: Dialog,
        query: PendingStatements | undefined,
        segments: Segment<any>[],
        { tan, approval, shouldEndDialog }: { tan?: string; approval?: Response; shouldEndDialog: boolean },
    ): Promise<Statement[]> {
        let orderType = query?.orderType;
        const parts = [...(query?.parts ?? [])];
        let touchdown: string | undefined;
        do {
            const request = this.createRequest(dialog, segments, tan);
            let response: Response;
            try {
                response = approval ?? (await dialog.send(request));
                approval = undefined;
            } catch (error) {
                if (!(error instanceof TanRequiredError)) {
                    throw error;
                }
                if (orderType === "HKCAZ" && error.isDecoupledTan()) {
                    // 0030: standard decoupled TAN challenge
                    response = await dialog.handleDecoupledTan(error.transactionReference, error.challengeText || "");
                } else {
                    // Needed by `completeStatements` to continue after the TAN was entered.
                    dialog.pendingStatements = query && { ...query, parts };
                    throw error;
                }
            }
            if (orderType === "HKCAZ") {
                // 3955/3956: Sparda-style push notification without 0030 — bank sent push to trusted device
                const returnValues = response.returnValues();
                if (returnValues.has("3955") || returnValues.has("3956")) {
                    const hitan = response.findSegment(HITAN);
                    if (hitan?.transactionReference) {
                        response = await dialog.handleDecoupledTan(
                            hitan.transactionReference,
                            hitan.challengeText || "",
                        );
                    }
                }
            }
            orderType = orderType ?? (response.findSegment(HICAZ) ? "HKCAZ" : "HKKAZ");
            if (orderType === "HKCAZ") {
                parts.push(...response.findSegments(HICAZ).flatMap((segment) => segment.bookedDocuments ?? []));
            } else {
                parts.push(...response.findSegments(HIKAZ).map((segment) => segment.bookedTransactions || ""));
            }
            // After a TAN the bank refers to HKTAN instead of the original order.
            const touchdowns = response.getTouchdowns(request);
            touchdown = touchdowns.get(orderType) ?? touchdowns.get("HKTAN");
            if (touchdown) {
                if (!query) {
                    throw new Error(
                        "The bank has more statements, but the original query is unknown. " +
                            "Pass the dialog of the TanRequiredError to completeStatements().",
                    );
                }
                segments = this.statementSegments(dialog, query, touchdown);
                tan = undefined;
            }
        } while (touchdown);
        if (shouldEndDialog) {
            await dialog.end();
        }
        if (orderType === "HKCAZ") {
            // Every part is a complete XML document and needs to be parsed on its own.
            return parts.flatMap((document) => parseCamt052(document));
        }
        const unprocessedStatements = await read(Buffer.from(parts.join(""), "latin1"));
        return unprocessedStatements.map((statement) => {
            const transactions = statement.transactions.map((transaction) => {
                const descriptionStructured = parse86Structured(transaction.description);
                return { ...transaction, descriptionStructured };
            });
            return { ...statement, transactions };
        });
    }

    /**
     * Fetch a list of standing orders for the given account.
     *
     * @param account The account to fetch standing orders for.
     * @param existingDialog Optionally reuse an already authenticated dialog instance.
     *
     * @return A list of all standing orders for the given account.
     */
    public async standingOrders(account: SEPAAccount, existingDialog?: Dialog): Promise<StandingOrder[]> {
        const dialog = existingDialog ?? this.createDialog();
        const shouldInitializeDialog = !existingDialog;
        if (shouldInitializeDialog) {
            await this.synchronizeDialog(dialog);
            await dialog.init();
        }
        let touchdowns: Map<string, string>;
        let touchdown: string;
        const responses: Response[] = [];
        do {
            const request = this.createRequest(dialog, [
                new HKCDB({
                    segNo: 3,
                    version: dialog.hicdbVersion,
                    account,
                    painFormats: dialog.painFormats,
                    touchdown,
                }),
            ]);
            const response = await dialog.send(request);
            touchdowns = response.getTouchdowns(request);
            touchdown = touchdowns.get("HKCDB");
            responses.push(response);
        } while (touchdown);
        if (shouldInitializeDialog) {
            await dialog.end();
        }
        const segments: HICDB[] = responses.reduce((result, response: Response) => {
            result.push(...response.findSegments(HICDB));
            return result;
        }, []);

        return segments.map((s) => s.standingOrder);
    }

    /**
     * Submit a SEPA credit transfer.
     *
     * If the login requires a TAN, a {@link TanRequiredError} without a `creditTransferSubmission` is thrown. Nothing was
     * submitted then: Complete the login and call this method again with the authenticated dialog.
     *
     * @param account The debtor SEPA account.
     * @param request The credit transfer details.
     * @param existingDialog Optionally reuse an already authenticated dialog instance, e.g. if the login required a TAN.
     *                       It stays open, unless the order itself requires a TAN or a confirmation.
     */
    public async creditTransfer(
        account: SEPAAccount,
        request: CreditTransferRequest,
        existingDialog?: Dialog,
    ): Promise<CreditTransferSubmission> {
        validateCreditTransfer(request, account);
        const dialog = existingDialog ?? this.createDialog();
        if (!existingDialog) {
            await this.synchronizeDialog(dialog);
            await dialog.init();
        }
        const descriptor = selectPain001Descriptor(dialog.painFormats);
        const submission = buildCreditTransferSubmission(request, account, descriptor);
        return this.submitTransfer(dialog, { orderType: "HKCCS", account }, submission, !existingDialog);
    }

    /**
     * Execute a (scheduled) transfer although the name of the payee does not match or could not be checked.
     *
     * @param savedDialog The dialog provided by the {@link VopConfirmationRequiredError}.
     * @param submission The submission provided by the {@link VopConfirmationRequiredError}.
     */
    public async confirmCreditTransfer(
        savedDialog: DialogConfig,
        submission: CreditTransferSubmission,
    ): Promise<CreditTransferSubmission> {
        const dialog = this.createDialog(savedDialog);
        // Also prevent a second confirmation with the same object, as it would submit the transfer again.
        (savedDialog as Partial<Dialog>).pendingTransfer = undefined;
        return this.confirmPayee(dialog, submission, true);
    }

    /**
     * The order itself and the request for a TAN.
     */
    private transferSegments(
        dialog: Dialog,
        { orderType, account }: TransferOrder,
        submission: CreditTransferSubmission,
        segNo: number,
    ): Segment<any>[] {
        const props = { segNo, account, painDescriptor: submission.painDescriptor, painMessage: submission.xml };
        const segments: Segment<any>[] = [
            orderType === "HKCCS"
                ? new HKCCS({ ...props, version: dialog.hkccsVersion || 1 })
                : new HKCSE({ ...props, version: dialog.hkcseVersion || 1 }),
        ];
        if (dialog.hktanVersion >= 6 && dialog.tanMethods.length > 0) {
            const version = dialog.hktanVersion >= 7 ? 7 : dialog.hktanVersion;
            segments.push(
                new HKTAN({
                    segNo: segNo + 1,
                    version,
                    process: "4",
                    segmentReference: orderType,
                    medium: dialog.hktanMedium,
                }),
            );
        }
        return segments;
    }

    /**
     * Send an order or a message belonging to it.
     * Only throws a `ResponseError` if the bank definitely did not execute the order.
     *
     * @param createUnknownError Creates the error to throw if the outcome is unknown.
     */
    private async sendOrder(
        dialog: Dialog,
        request: Request,
        createUnknownError: (reason: string, cause: unknown) => Error,
    ): Promise<Response> {
        try {
            return await dialog.exchange(request);
        } catch (error) {
            if (error instanceof ResponseError) {
                const hkvpa = request.segments.find((segment) => segment.type === "HKVPA");
                const isAmbiguous =
                    // The status of the order is unknown.
                    error.response.returnValues().has("9000") ||
                    // The order does not exist or was already executed.
                    (hkvpa && this.returnCodes(error.response, hkvpa.segNo).includes("9210"));
                if (!isAmbiguous) {
                    throw error;
                }
            }
            throw createUnknownError(error.message, error);
        }
    }

    private async sendTransfer(
        dialog: Dialog,
        request: Request,
        submission: CreditTransferSubmission,
    ): Promise<Response> {
        return this.sendOrder(
            dialog,
            request,
            (reason, cause) => new TransferOutcomeUnknownError(reason, submission, cause),
        );
    }

    /**
     * The return codes referring to a segment of the request.
     */
    private returnCodes(response: Response, segNo: number): string[] {
        return response
            .findSegments(HIRMS)
            .filter((hirms) => hirms.reference === segNo)
            .flatMap((hirms) => Array.from(hirms.returnValues.keys()));
    }

    private async submitTransfer(
        dialog: Dialog,
        order: TransferOrder,
        submission: CreditTransferSubmission,
        shouldEndDialog: boolean,
    ): Promise<CreditTransferSubmission> {
        if (dialog.vopOrders.includes(order.orderType)) {
            return this.submitVerifiedTransfer(dialog, order, submission, shouldEndDialog);
        }
        const request = this.createRequest(dialog, this.transferSegments(dialog, order, submission, 3));
        const response = await this.sendTransfer(dialog, request, submission);
        return this.finishTransfer(dialog, request, response, submission, shouldEndDialog);
    }

    /**
     * Submit a transfer together with the request to check the name of the payee.
     *
     * The return codes determine how to proceed, not the result (Verification of Payee, section E.8.1):
     * - 3091: The payee does not need to be confirmed.
     * - 3076: No TAN is required.
     * - 3945: The order needs to be sent again together with the confirmation.
     */
    private async submitVerifiedTransfer(
        dialog: Dialog,
        order: TransferOrder,
        submission: CreditTransferSubmission,
        shouldEndDialog: boolean,
    ): Promise<CreditTransferSubmission> {
        const { vopReportFormats: reportFormats } = dialog;
        const check = new VopCheck();
        const deadline = Date.now() + VOP_TIMEOUT;
        let hasResult = false;
        let request = this.createRequest(dialog, [
            new HKVPP({ segNo: 3, reportFormats }),
            ...this.transferSegments(dialog, order, submission, 4),
        ]);
        let response = await this.sendTransfer(dialog, request, submission);
        while (true) {
            const hivpp = response.findSegment(HIVPP);
            if (hivpp) {
                hasResult = true;
                check.add(hivpp);
            }
            const touchdown = response.getTouchdowns(request).get("HKVPP");
            if (check.vopId || !touchdown) {
                break;
            }
            if (Date.now() > deadline) {
                throw new TransferOutcomeUnknownError("The check of the payee was not completed in time.", submission);
            }
            const waitSeconds = Math.max(hivpp?.waitSeconds ?? 1, 0.5);
            await new Promise((resolve) => setTimeout(resolve, waitSeconds * 1000));
            const { pollingId } = check;
            request = this.createRequest(dialog, [new HKVPP({ segNo: 3, reportFormats, pollingId, touchdown })]);
            response = await this.sendTransfer(dialog, request, submission);
        }

        const returnValues = response.returnValues();
        const isConfirmationNeeded = !returnValues.has("3091");
        const isRefused = returnValues.has("3945");
        const { vopId } = check;
        if (hasResult) {
            submission.vopResult = check.getResult(dialog.vopNoticeStructured);
        }
        if (!isRefused && (!isConfirmationNeeded || !hasResult)) {
            return this.finishTransfer(dialog, request, response, submission, shouldEndDialog, true);
        }
        if (!vopId) {
            throw new TransferOutcomeUnknownError("The bank did not complete the check of the payee.", submission);
        }
        const isMatch = submission.vopResult.result === "match";
        if (isMatch && !isRefused && dialog.getTanChallenge(request, response, true)) {
            dialog.vopIdForTan = vopId;
            return this.finishTransfer(dialog, request, response, submission, shouldEndDialog, true);
        }
        dialog.pendingTransfer = { ...order, vopId, isHeld: isMatch && !isRefused && returnValues.has("3076") };
        if (isMatch) {
            return this.confirmPayee(dialog, submission, shouldEndDialog);
        }
        throw new VopConfirmationRequiredError(submission.vopResult, dialog, submission);
    }

    private async confirmPayee(
        dialog: Dialog,
        submission: CreditTransferSubmission,
        shouldEndDialog: boolean,
    ): Promise<CreditTransferSubmission> {
        const { pendingTransfer } = dialog;
        if (!pendingTransfer) {
            throw new Error("There is no transfer awaiting confirmation.");
        }
        // Must not be sent twice.
        dialog.pendingTransfer = undefined;
        const { vopId, isHeld } = pendingTransfer;
        const request = this.createRequest(dialog, [
            new HKVPA({ segNo: 3, vopId }),
            ...(isHeld ? [] : this.transferSegments(dialog, pendingTransfer, submission, 4)),
        ]);
        const response = await this.sendTransfer(dialog, request, submission);
        return this.finishTransfer(dialog, request, response, submission, shouldEndDialog);
    }

    /**
     * Evaluate the response to a transfer: Either a TAN is required or the bank accepted the transfer.
     *
     * @param isVerified Whether the response is about the check of the payee, too. Success messages may only refer to
     *                   the check then, hence the transfer needs to be acknowledged explicitly.
     */
    private async finishTransfer(
        dialog: Dialog,
        request: Request,
        response: Response,
        submission: CreditTransferSubmission,
        shouldEndDialog: boolean,
        isVerified = false,
    ): Promise<CreditTransferSubmission> {
        let challenge: TanRequiredError | undefined;
        try {
            challenge = dialog.getTanChallenge(request, response, isVerified);
        } catch (error) {
            throw new TransferOutcomeUnknownError(error.message, submission, error);
        }
        const order = request.segments.find((segment) => ["HKCCS", "HKCSE"].includes(segment.type));
        if (challenge) {
            challenge.triggeringSegment = order?.type ?? challenge.triggeringSegment;
            challenge.creditTransferSubmission = submission;
            challenge.vopResult = submission.vopResult;
            throw challenge;
        }
        const returnValues = response.returnValues();
        if (returnValues.has("3945")) {
            throw new TransferOutcomeUnknownError("The bank refused the approval (3945).", submission);
        }
        const isWaived = returnValues.has("3091") && returnValues.has("3076");
        const isAcknowledged = order && this.returnCodes(response, order.segNo).some((code) => code.startsWith("0"));
        if (isVerified && !isWaived && !isAcknowledged) {
            throw new TransferOutcomeUnknownError("The bank did not acknowledge the transfer.", submission);
        }
        const approval = request.segments.find((segment) => segment.type === "HKTAN");
        this.applyAcknowledgement(submission, response, (order ?? approval)?.segNo);
        if (shouldEndDialog) {
            try {
                await dialog.end();
            } catch {
                // The transfer was accepted, this must not look like a failure.
            }
        }
        return submission;
    }

    /**
     * @param segNo The number of the order or its approval within the request. A success message for the confirmation of
     *              the payee only means that the confirmation was received, so it does not prove the execution.
     */
    protected applyAcknowledgement(
        submission: CreditTransferSubmission | DirectDebitSubmission,
        response: Response,
        segNo?: number,
    ): void {
        const acknowledgement =
            response.findSegment(HICCS) ?? response.findSegment(HICSE) ?? response.findSegment(HIDSE);
        if (acknowledgement) {
            submission.taskId = acknowledgement.taskId;
        }
        const codes = segNo === undefined ? [] : this.returnCodes(response, segNo);
        submission.status = codes.includes("0020") && !codes.includes("0010") ? "executed" : "received";
    }

    /**
     * Submit a SEPA direct debit.
     *
     * If the login requires a TAN, a {@link TanRequiredError} without a `directDebitSubmission` is thrown. Nothing was
     * submitted then: Complete the login and call this method again with the authenticated dialog.
     *
     * @param account The creditor SEPA account.
     * @param request The direct debit details.
     * @param existingDialog Optionally reuse an already authenticated dialog instance, e.g. if the login required a TAN.
     *                       It stays open, unless the order itself requires a TAN or a confirmation.
     */
    public async directDebit(
        account: SEPAAccount,
        request: DirectDebitRequest,
        existingDialog?: Dialog,
    ): Promise<DirectDebitSubmission> {
        validateDirectDebit(request, account);
        const dialog = existingDialog ?? this.createDialog();
        if (!existingDialog) {
            await this.synchronizeDialog(dialog);
            await dialog.init();
        }
        const descriptor = selectPain008Descriptor(dialog.painFormats);
        const submission = buildDirectDebitSubmission(request, account, descriptor);
        const segments: Segment<any>[] = [
            new HKDSE({
                segNo: 3,
                version: dialog.hkdseVersion || 1,
                account,
                painDescriptor: descriptor,
                painMessage: submission.xml,
            }),
        ];
        if (dialog.hktanVersion >= 6 && dialog.tanMethods.length > 0) {
            const version = dialog.hktanVersion >= 7 ? 7 : dialog.hktanVersion;
            segments.push(
                new HKTAN({
                    segNo: 4,
                    version,
                    process: "4",
                    segmentReference: "HKDSE",
                    medium: dialog.hktanMedium,
                }),
            );
        }
        return this.sendDirectDebit(dialog, this.createRequest(dialog, segments), submission, !existingDialog);
    }

    private async sendDirectDebit(
        dialog: Dialog,
        request: Request,
        submission: DirectDebitSubmission,
        shouldEndDialog: boolean,
    ): Promise<DirectDebitSubmission> {
        const createUnknownError = (reason: string, cause?: unknown) =>
            new DirectDebitOutcomeUnknownError(reason, submission, cause);
        const response = await this.sendOrder(dialog, request, createUnknownError);
        let challenge: TanRequiredError | undefined;
        try {
            challenge = dialog.getTanChallenge(request, response);
        } catch (error) {
            throw createUnknownError(error.message, error);
        }
        if (challenge) {
            challenge.directDebitSubmission = submission;
            throw challenge;
        }
        if (response.returnValues().has("3945")) {
            throw createUnknownError("The bank refused the approval (3945).");
        }
        // Either the order itself or the HKTAN submitting the TAN.
        this.applyAcknowledgement(submission, response, request.segments[0].segNo);
        if (shouldEndDialog) {
            try {
                await dialog.end();
            } catch {
                // The direct debit was accepted, this must not look like a failure.
            }
        }
        return submission;
    }

    public async completeCreditTransfer(
        savedDialog: DialogConfig,
        transactionReference: string,
        tan: string,
        submission: CreditTransferSubmission,
    ): Promise<CreditTransferSubmission> {
        return this.completeTransfer(savedDialog, "HKCCS", transactionReference, tan, submission);
    }

    private async completeTransfer(
        savedDialog: DialogConfig,
        orderType: TransferOrder["orderType"],
        transactionReference: string,
        tan: string,
        submission: CreditTransferSubmission,
    ): Promise<CreditTransferSubmission> {
        const dialog = this.createDialog(savedDialog);
        const { vopIdForTan } = dialog;
        const version = dialog.hktanVersion >= 7 ? 7 : dialog.hktanVersion;
        const segments: Segment<any>[] = [
            ...(vopIdForTan ? [new HKVPA({ segNo: 3, vopId: vopIdForTan })] : []),
            new HKTAN({
                segNo: vopIdForTan ? 4 : 3,
                version,
                process: "2",
                segmentReference: orderType,
                aref: transactionReference,
                medium: dialog.hktanMedium,
            }),
        ];
        const request = this.createRequest(dialog, segments, tan);
        const response = await this.sendTransfer(dialog, request, submission);
        dialog.vopIdForTan = undefined;
        return this.finishTransfer(dialog, request, response, submission, true);
    }

    public async completeDirectDebit(
        savedDialog: DialogConfig,
        transactionReference: string,
        tan: string,
        submission: DirectDebitSubmission,
    ): Promise<DirectDebitSubmission> {
        const dialog = this.createDialog(savedDialog);
        const version = dialog.hktanVersion >= 7 ? 7 : dialog.hktanVersion;
        const segments: Segment<any>[] = [
            new HKTAN({
                segNo: 3,
                version,
                process: "2",
                segmentReference: "HKDSE",
                aref: transactionReference,
                medium: dialog.hktanMedium,
            }),
        ];
        return this.sendDirectDebit(dialog, this.createRequest(dialog, segments, tan), submission, true);
    }

    /**
     * Change the PIN for the currently authenticated user.
     *
     * Sends an HKPAE segment with the new PIN. The old PIN is provided via the
     * standard HNSHA authentication mechanism (i.e. the `pin` field of the client
     * configuration).
     *
     * Once the bank confirmed the change, this client uses the new PIN for all further
     * requests. If the bank requires a TAN, a {@link TanRequiredError} is thrown and the old
     * PIN stays in use until {@link completeChangePin} succeeded.
     *
     * @param newPin The new PIN to set.
     * @param existingDialog Optionally reuse an already authenticated dialog instance.
     */
    public async changePin(newPin: string, existingDialog?: Dialog): Promise<void> {
        const dialog = existingDialog ?? this.createDialog();
        const shouldInitializeDialog = !existingDialog;
        if (shouldInitializeDialog) {
            await this.synchronizeDialog(dialog);
            await dialog.init();
        }
        const segments: Segment<any>[] = [new HKPAE({ segNo: 3, version: 3, newPin })];
        if (dialog.hktanVersion >= 6 && dialog.tanMethods.length > 0) {
            const version = dialog.hktanVersion >= 7 ? 7 : dialog.hktanVersion;
            segments.push(
                new HKTAN({
                    segNo: 4,
                    version,
                    process: "4",
                    segmentReference: "HKPAE",
                    medium: dialog.hktanMedium,
                }),
            );
        }
        try {
            await dialog.send(this.createRequest(dialog, segments));
        } catch (error) {
            if (error instanceof TanRequiredError) {
                dialog.pendingPin = newPin;
            }
            throw error;
        }
        // The bank may apply the change immediately, so even HKEND has to use the new PIN.
        this.applyNewPin(dialog, newPin);
        if (shouldInitializeDialog) {
            await dialog.end();
        }
    }

    /**
     * Complete a PIN change that was interrupted by a TAN challenge.
     *
     * @param savedDialog The dialog data returned with the {@link TanRequiredError}.
     * @param transactionReference The transaction reference from the challenge message.
     * @param tan The TAN to authorize the PIN change.
     * @param newPin The new PIN as passed to {@link changePin}.
     */
    public async completeChangePin(
        savedDialog: DialogConfig,
        transactionReference: string,
        tan: string,
        newPin: string,
    ): Promise<void> {
        const dialog = this.createDialog(savedDialog);
        const version = dialog.hktanVersion >= 7 ? 7 : dialog.hktanVersion;
        const segments: Segment<any>[] = [
            new HKTAN({
                segNo: 3,
                version,
                process: "2",
                segmentReference: "HKPAE",
                aref: transactionReference,
                medium: dialog.hktanMedium,
            }),
        ];
        await dialog.send(this.createRequest(dialog, segments, tan));
        this.applyNewPin(dialog, newPin);
        await dialog.end();
    }

    /**
     * Submit a scheduled (future-dated) SEPA credit transfer (Terminüberweisung).
     *
     * The execution date is encoded inside the pain.001 XML message as
     * ReqdExctnDt.  The bank must advertise HICSES support during synchronisation;
     * otherwise an error is thrown.
     *
     * @param account The debtor SEPA account.
     * @param request The scheduled credit transfer details (must include `executionDate`).
     * @param existingDialog Optionally reuse an already authenticated dialog instance, e.g. if the login required a TAN.
     *                       It stays open, unless the order itself requires a TAN or a confirmation.
     * @return Submission metadata including the bank-assigned task ID.
     */
    public async scheduledCreditTransfer(
        account: SEPAAccount,
        request: ScheduledCreditTransferRequest,
        existingDialog?: Dialog,
    ): Promise<ScheduledCreditTransferSubmission> {
        validateCreditTransfer(request, account);
        const dialog = existingDialog ?? this.createDialog();
        if (!existingDialog) {
            await this.synchronizeDialog(dialog);
        }
        if (!dialog.supportsScheduledCreditTransfer) {
            throw new Error("Scheduled credit transfers (HKCSE) are not supported by this bank.");
        }
        if (!existingDialog) {
            await dialog.init();
        }
        const descriptor = selectPain001Descriptor(dialog.painFormats);
        const submission = buildCreditTransferSubmission(request, account, descriptor);
        return this.submitTransfer(dialog, { orderType: "HKCSE", account }, submission, !existingDialog);
    }

    /**
     * Complete a scheduled credit transfer that was interrupted by a TAN challenge.
     *
     * @param savedDialog The dialog data returned with the {@link TanRequiredError}.
     * @param transactionReference The transaction reference from the challenge message.
     * @param tan The TAN to authorize the submission.
     * @param submission The submission object returned by {@link scheduledCreditTransfer}.
     * @return The updated submission with the final task ID.
     */
    public async completeScheduledCreditTransfer(
        savedDialog: DialogConfig,
        transactionReference: string,
        tan: string,
        submission: ScheduledCreditTransferSubmission,
    ): Promise<ScheduledCreditTransferSubmission> {
        return this.completeTransfer(savedDialog, "HKCSE", transactionReference, tan, submission);
    }
}
