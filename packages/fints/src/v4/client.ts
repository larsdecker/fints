/**
 * Client for the XML-based protocol FinTS 4.1.
 *
 * Provides the same operations as the `PinTanClient` for FinTS 3.0, as far as they are specified for FinTS 4.1.
 */
import { DirectDebitOutcomeUnknownError } from "../errors/direct-debit-outcome-unknown-error";
import { TransferOutcomeUnknownError } from "../errors/transfer-outcome-unknown-error";
import { parseCamt052 as parseCamtStatements } from "../camt052-parser";
import { parseMt940 } from "../mt940";
import { parse86Structured } from "../mt940-86-structured";
import { MT535Parser } from "../mt535";
import {
    buildCreditTransferSubmission,
    buildDirectDebitSubmission,
    selectPain001Descriptor,
    selectPain008Descriptor,
    validateCreditTransfer,
    validateDirectDebit,
} from "../pain";
import {
    Balance,
    BankCapabilities,
    CreditTransferRequest,
    CreditTransferSubmission,
    DirectDebitRequest,
    DirectDebitSubmission,
    Holding,
    ScheduledCreditTransferRequest,
    ScheduledCreditTransferSubmission,
    SEPAAccount,
    Statement,
    TanMedium,
} from "../types";
import { parseCamt052 } from "./camt-parser";
import { createTlsAgent, FinTS4HttpConnection } from "./connection";
import {
    CAMT_052_NAMESPACE,
    CODE_MORE_ENTRIES,
    CODE_STATUS_UNKNOWN,
    DEFAULT_PAIN_001,
    DEFAULT_PAIN_008,
} from "./constants";
import { FinTS4Dialog } from "./dialog";
import { FinTS4ConnectionError, FinTS4ResponseError } from "./errors";
import {
    balanceOrder,
    camtOrder,
    holdingsOrder,
    mt940Order,
    Order,
    PaymentOrderName,
    paymentOrder,
    tanMediaOrder,
} from "./orders";
import { decodeText } from "./response-message";
import {
    BankParameterData,
    CamtStatement,
    FinTS4ClientConfig,
    FinTS4Connection,
    FinTS4OrderResponse,
    FinTS4TanMethod,
    UserAccount,
} from "./types";
import { allTexts, find, findAll, numberOf, textOf, textsOf, XmlNode } from "./xml";

const CAMT_ORDER = "AcctMvmtsSpecifiedPeriodCamt_1";
const MT940_ORDER = "AcctMvmtsSpecifiedPeriod_2";
const HOLDINGS_ORDER = "PortfList_1";
const TRANSFER_ORDER = "SEPASingRemitt_1";
const SCHEDULED_TRANSFER_ORDER = "SubmitPostdatedSEPASingRemitt_1";

/** 1: active, 3: active successor of a card. */
const ACTIVE_STATES = ["1", "3"];

/** The type `amt`. */
function parseAmount(node: XmlNode | undefined): number | undefined {
    return numberOf(node, "Value");
}

/** The type `bal`, negative for a debit balance. */
function parseSignedAmount(node: XmlNode | undefined): number | undefined {
    const amount = parseAmount(find(node, "Amount"));
    return amount !== undefined && textOf(node, "DebitCreditFlag") === "D" ? -amount : amount;
}

/**
 * Client for FinTS 4.1. Fetches the bank parameters and allowed TAN methods once and reuses them for all calls.
 */
export class FinTS4Client {
    private readonly connection: FinTS4Connection;
    private bankParameters?: BankParameterData;
    private allowedTanMethodIds?: string[];

    /**
     * @param connection Replaces the HTTP connection, e.g. for tests.
     */
    constructor(
        private readonly config: FinTS4ClientConfig,
        connection?: FinTS4Connection,
    ) {
        this.connection = connection ?? this.createConnection();
    }

    private createConnection(): FinTS4Connection {
        const { url, debug, timeout, maxRetries, retryDelay, tlsOptions } = this.config;
        let fetchOptions = this.config.fetchOptions ?? {};
        if (tlsOptions && !fetchOptions["agent"]) {
            fetchOptions = { ...fetchOptions, agent: createTlsAgent(tlsOptions) };
        }
        return new FinTS4HttpConnection({ url, debug, timeout, maxRetries, retryDelay, fetchOptions });
    }

    /**
     * Create a dialog. Usually not necessary, as every method of the client uses its own one.
     */
    public createDialog(): FinTS4Dialog {
        const dialog = new FinTS4Dialog(this.config, this.connection);
        dialog.bankParameters = this.bankParameters;
        return dialog;
    }

    /**
     * Retrieve the capabilities of the bank. Does not log in.
     */
    public async capabilities(): Promise<BankCapabilities> {
        const parameters = await this.loadBankParameters();
        const { orders } = parameters;
        const dialog = this.createDialog();
        const mayNeedTan = (...names: string[]) =>
            names.filter((name) => orders.has(name)).some((name) => dialog.mayNeedTan({ name }));
        return {
            supportsAccounts: true,
            supportsBalance: orders.has("AcctBal_2"),
            supportsTransactions: orders.has(CAMT_ORDER) || orders.has(MT940_ORDER),
            supportsHoldings: orders.has(HOLDINGS_ORDER),
            supportsStandingOrders: false,
            supportsCreditTransfer: orders.has(TRANSFER_ORDER),
            supportsDirectDebit: this.selectDirectDebitOrder(parameters, "CORE") !== undefined,
            supportsScheduledCreditTransfer: orders.has(SCHEDULED_TRANSFER_ORDER),
            requiresTanForTransactions: mayNeedTan(CAMT_ORDER, MT940_ORDER),
            requiresTanForBalance: mayNeedTan("AcctBal_2"),
        };
    }

    /**
     * The TAN methods the user may use. Pass the `id` as `tanMethodId` to the client.
     */
    public async tanMethods(): Promise<FinTS4TanMethod[]> {
        const { tanMethods } = await this.loadBankParameters();
        const allowed = await this.loadAllowedTanMethodIds();
        return tanMethods.filter(({ id }) => allowed.includes(id));
    }

    /**
     * The TAN media of the user. Pass the `name` as `tanMedium` to the client.
     */
    public async tanMedia(): Promise<TanMedium[]> {
        const dialog = await this.prepareDialog({ isMediumNeeded: false });
        const { data } = await dialog.executeIsolated(tanMediaOrder());
        return findAll(data, "TANMedium").map((medium) => ({
            name: textOf(medium, "TANMediumName"),
            mediumClass: textOf(medium, "TANMediumClass") ?? "",
            isActive: ACTIVE_STATES.includes(textOf(medium, "State") ?? ""),
            phoneNumber: textOf(medium, "CoveredMobilePhoneNumber") ?? textOf(medium, "MobilePhoneNumber"),
            cardNumber: textOf(medium, "CardNo"),
        }));
    }

    /**
     * Fetch a list of all accounts accessible by the user. They are part of the user parameters.
     */
    public async accounts(): Promise<UserAccount[]> {
        return this.withDialog(async (dialog) => {
            if (!dialog.userParameters) {
                throw new Error("FinTS 4.1: The bank did not provide the accounts of the user.");
            }
            return dialog.userParameters.accounts;
        });
    }

    /**
     * Fetch the balance for an account.
     */
    public async balance(account: SEPAAccount): Promise<Balance> {
        return this.withDialog(async (dialog) => {
            const [response] = await this.fetchPages(dialog, (options) => balanceOrder(account, options));
            const record = find(response?.data, "RespRec");
            if (record === undefined) {
                throw new Error("FinTS 4.1: The bank did not provide a balance.");
            }
            return {
                account,
                productName: textOf(record, "AcctName") ?? "",
                currency: textOf(record, "AcctCcy") ?? "",
                bookedBalance: parseSignedAmount(find(record, "Current_ValutaBal")),
                pendingBalance: parseSignedAmount(find(record, "IncludingPendingTrans_Bal")),
                creditLimit: parseAmount(find(record, "OverdraftLim")),
                availableBalance: parseAmount(find(record, "AvailableFunds")),
            };
        });
    }

    /**
     * Fetch the list of holdings for a depot account.
     */
    public async holdings(account: SEPAAccount): Promise<Holding[]> {
        return this.withDialog(async (dialog) => {
            this.ensureSupported(dialog, HOLDINGS_ORDER);
            const responses = await this.fetchPages(dialog, (options) => holdingsOrder(account, options));
            return responses
                .flatMap(({ data }) => textsOf(data, "PortfSecurities_List"))
                .flatMap((list) => new MT535Parser().parse(decodeText(list).trim().split(/\r?\n/)));
        });
    }

    /**
     * Fetch the statements in the common format, either from camt.052 or MT940 depending on the bank.
     */
    public async statements(account: SEPAAccount, startDate?: Date, endDate?: Date): Promise<Statement[]> {
        return this.withDialog(async (dialog) => {
            if (this.selectCamtFormat(dialog)) {
                const documents = await this.fetchCamt(dialog, account, startDate, endDate);
                return documents.flatMap((document) => parseCamtStatements(document));
            }
            this.ensureSupported(dialog, MT940_ORDER);
            const responses = await this.fetchPages(dialog, (options) =>
                mt940Order(account, { ...options, startDate, endDate }),
            );
            // A statement may be continued on the next page.
            const content = responses
                .flatMap(({ data }) => textsOf(data, "RespRec", "BookedTrans"))
                .map(decodeText)
                .join("");
            return parseMt940(content).map((statement) => ({
                ...statement,
                transactions: statement.transactions.map((transaction) => ({
                    ...transaction,
                    descriptionStructured: parse86Structured(transaction.description),
                })),
            }));
        });
    }

    /**
     * Fetch the statements in the structure of camt.052.
     */
    public async camtStatements(account: SEPAAccount, startDate?: Date, endDate?: Date): Promise<CamtStatement[]> {
        return this.withDialog(async (dialog) => {
            if (!this.selectCamtFormat(dialog)) {
                throw new Error("FinTS 4.1: The bank does not provide statements in the format camt.052.");
            }
            const documents = await this.fetchCamt(dialog, account, startDate, endDate);
            return documents.flatMap((document) => parseCamt052(document));
        });
    }

    /**
     * Submit a SEPA credit transfer to be executed as soon as possible.
     *
     * @throws {TransferOutcomeUnknownError} If the transfer may have been executed. Check this before repeating it.
     */
    public async creditTransfer(
        account: SEPAAccount,
        request: CreditTransferRequest,
    ): Promise<CreditTransferSubmission> {
        // The specification requires this date for transfers which are not scheduled ([Messages] III.10.2.1).
        return this.submitTransfer(TRANSFER_ORDER, account, { ...request, executionDate: new Date(1999, 0, 1) });
    }

    /**
     * Submit a SEPA credit transfer to be executed at a given date.
     *
     * @throws {TransferOutcomeUnknownError} If the transfer may have been accepted. Check this before repeating it.
     */
    public async scheduledCreditTransfer(
        account: SEPAAccount,
        request: ScheduledCreditTransferRequest,
    ): Promise<ScheduledCreditTransferSubmission> {
        return this.submitTransfer(SCHEDULED_TRANSFER_ORDER, account, request);
    }

    /**
     * Submit a SEPA direct debit.
     *
     * @throws {DirectDebitOutcomeUnknownError} If it may have been accepted. Check this before repeating it.
     */
    public async directDebit(account: SEPAAccount, request: DirectDebitRequest): Promise<DirectDebitSubmission> {
        validateDirectDebit(request, account);
        return this.withDialog(async (dialog) => {
            const scheme = request.localInstrument ?? "CORE";
            const name = this.selectDirectDebitOrder(dialog.bankParameters, scheme);
            if (!name) {
                throw new Error(`FinTS 4.1: The bank does not support ${scheme} direct debits.`);
            }
            const formats = this.painFormats(dialog, name, "pain.008");
            const painDescriptor = formats.length > 0 ? selectPain008Descriptor(formats) : DEFAULT_PAIN_008;
            const submission = buildDirectDebitSubmission(request, account, painDescriptor);
            await this.submitPayment(
                dialog,
                paymentOrder(name, account, submission.xml),
                submission,
                (reason, cause) => new DirectDebitOutcomeUnknownError(reason, submission, cause),
            );
            return submission;
        });
    }

    private async submitTransfer(
        name: PaymentOrderName,
        account: SEPAAccount,
        request: CreditTransferRequest,
    ): Promise<CreditTransferSubmission> {
        validateCreditTransfer(request, account);
        return this.withDialog(async (dialog) => {
            this.ensureSupported(dialog, name);
            const formats = this.painFormats(dialog, name, "pain.001");
            const painDescriptor = formats.length > 0 ? selectPain001Descriptor(formats) : DEFAULT_PAIN_001;
            const submission = buildCreditTransferSubmission(request, account, painDescriptor);
            await this.submitPayment(
                dialog,
                paymentOrder(name, account, submission.xml),
                submission,
                (reason, cause) => new TransferOutcomeUnknownError(reason, submission, cause),
            );
            return submission;
        });
    }

    private async submitPayment(
        dialog: FinTS4Dialog,
        order: Order,
        submission: CreditTransferSubmission | DirectDebitSubmission,
        outcomeUnknown: (reason: string, cause?: unknown) => Error,
    ): Promise<void> {
        let response: FinTS4OrderResponse;
        try {
            response = await dialog.execute(order);
        } catch (error) {
            const isUnknown =
                error instanceof FinTS4ConnectionError ||
                (error instanceof FinTS4ResponseError && error.hasCode(CODE_STATUS_UNKNOWN));
            throw isUnknown ? outcomeUnknown((error as Error).message, error) : error;
        }
        const codes = response.returnValues.map(({ code }) => code);
        if (codes.includes("3918")) {
            throw outcomeUnknown("The bank requires the approval of another person (3918).");
        }
        if (!codes.some((code) => /^00[12]0$/.test(code))) {
            throw outcomeUnknown("The bank did not acknowledge the order.");
        }
        submission.taskId = textOf(response.data, "OrderID");
        submission.status = codes.includes("0020") && !codes.includes("0010") ? "executed" : "received";
    }

    /**
     * Run a function within a dialog.
     */
    private async withDialog<T>(callback: (dialog: FinTS4Dialog) => Promise<T>): Promise<T> {
        const dialog = await this.prepareDialog({ isMediumNeeded: true });
        try {
            await dialog.init();
            this.bankParameters = dialog.bankParameters;
            return await callback(dialog);
        } finally {
            await dialog.end();
        }
    }

    private async prepareDialog({ isMediumNeeded }: { isMediumNeeded: boolean }): Promise<FinTS4Dialog> {
        const { tanMethods } = await this.loadBankParameters();
        const dialog = this.createDialog();
        dialog.tanMethodId = this.config.tanMethodId ?? (await this.selectTanMethodId(tanMethods));
        const method = tanMethods.find(({ id }) => id === dialog.tanMethodId);
        if (isMediumNeeded && method?.mediumName === "required" && !this.config.tanMedium) {
            throw new Error("FinTS 4.1: The bank requires the name of the TAN medium, see tanMedia() and tanMedium.");
        }
        return dialog;
    }

    private async selectTanMethodId(tanMethods: FinTS4TanMethod[]): Promise<string> {
        const allowed = await this.loadAllowedTanMethodIds();
        const tanMethodId = allowed.find((id) => tanMethods.some((method) => method.id === id)) ?? allowed[0];
        if (!tanMethodId) {
            throw new Error("FinTS 4.1: The bank does not offer a TAN method to the user.");
        }
        return tanMethodId;
    }

    private async loadBankParameters(): Promise<BankParameterData> {
        this.bankParameters ??= await this.createDialog().fetchBankParameters();
        return this.bankParameters;
    }

    private async loadAllowedTanMethodIds(): Promise<string[]> {
        this.allowedTanMethodIds ??= await this.createDialog().fetchAllowedTanMethodIds();
        return this.allowedTanMethodIds;
    }

    /**
     * Repeat an order until the bank provided all of its data ([Formals] II.8).
     */
    private async fetchPages(
        dialog: FinTS4Dialog,
        createOrder: (options: { scrollReference?: string }) => Order,
    ): Promise<FinTS4OrderResponse[]> {
        const responses: FinTS4OrderResponse[] = [];
        const visited = new Set<string>();
        let scrollReference: string | undefined;
        do {
            const response = await dialog.execute(createOrder({ scrollReference }));
            responses.push(response);
            scrollReference = response.returnValues.find(({ code }) => code === CODE_MORE_ENTRIES)?.parameters[0];
            if (scrollReference && visited.has(scrollReference)) {
                throw new Error("FinTS 4.1: The bank repeats the same page.");
            }
            visited.add(scrollReference);
        } while (scrollReference);
        return responses;
    }

    private async fetchCamt(dialog: FinTS4Dialog, account: SEPAAccount, startDate?: Date, endDate?: Date) {
        const format = this.selectCamtFormat(dialog);
        const responses = await this.fetchPages(dialog, (options) =>
            camtOrder(account, format, { ...options, startDate, endDate }),
        );
        return responses.flatMap(({ data }) => textsOf(data, "RespRec", "BookedTrans_Camt")).map(decodeText);
    }

    /**
     * The format to request statements in, `undefined` if the bank does not provide camt.052.
     */
    private selectCamtFormat(dialog: FinTS4Dialog): string | undefined {
        const parameters = dialog.bankParameters?.orders.get(CAMT_ORDER);
        if (parameters === undefined) {
            return undefined;
        }
        const formats = allTexts(parameters).filter((text) => text.includes("camt."));
        return formats.length === 0 ? CAMT_052_NAMESPACE : formats.find((format) => format.includes("camt.052"));
    }

    /** The parameters of an order may list the supported formats. */
    private painFormats(dialog: FinTS4Dialog, name: string, type: string): string[] {
        return allTexts(dialog.bankParameters?.orders.get(name)).filter((text) => text.includes(type));
    }

    private selectDirectDebitOrder(
        parameters: BankParameterData | undefined,
        scheme: DirectDebitRequest["localInstrument"],
    ): PaymentOrderName | undefined {
        const type = scheme === "CORE" ? "" : scheme;
        return ([2, 1] as const)
            .map((version): PaymentOrderName => `SubmitPostdatedSEPA${type}SingDirDeb_${version}`)
            .find((name) => parameters?.orders.has(name));
    }

    private ensureSupported(dialog: FinTS4Dialog, name: string): void {
        if (!dialog.bankParameters?.orders.has(name)) {
            throw new Error(`FinTS 4.1: The bank does not support this order (${name}).`);
        }
    }
}
