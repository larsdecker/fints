import { randomBytes } from "crypto";
import { RedirectError } from "../http-redirect";
import { verbose } from "../logger";
import {
    CODE_ALLOWED_OPTIONS,
    CODE_APPROVAL_REQUIRED,
    CODE_DIALOG_ABORTED,
    CODE_NO_APPROVAL_REQUIRED,
    CODE_ONE_STEP_NOT_ALLOWED,
    CODE_PARTIALLY_FAULTY,
    ONE_STEP_OPTION,
    FINTS_VERSION,
} from "./constants";
import { FinTS4ConnectionError, FinTS4ResponseError, FinTS4TanRequiredError } from "./errors";
import { approve, Order, submitForApproval } from "./orders";
import {
    buildAnonymousRequest,
    buildStandardRequest,
    HeaderOptions,
    LOCATIONS,
    SignatureOptions,
    StandardRequestOptions,
} from "./request-message";
import { parseResponse } from "./response-message";
import {
    BankParameterData,
    FinTS4Connection,
    FinTS4DialogConfig,
    FinTS4OrderResponse,
    FinTS4Response,
    FinTS4ReturnValue,
    TanChallenge,
    UserParameterData,
} from "./types";
import { childrenOf, find } from "./xml";

interface SendOptions extends StandardRequestOptions {
    challengeFor?: string;
    tan?: SignatureOptions["tan"];
    /** `false` if the request must not be sent twice. */
    isRepeatable?: boolean;
}

/**
 * A dialog with the bank ([Formals] III.4), authenticated by PIN and TAN.
 *
 * A TAN is always provided in a second step: the first message contains the login or order and requests a challenge,
 * the second one signs it with the TAN ([PINTAN] II.4).
 */
export class FinTS4Dialog {
    /** Bank parameter data, provided by the anonymous dialog or the login. */
    public bankParameters?: BankParameterData;
    /** User parameter data, provided by the login. */
    public userParameters?: UserParameterData;
    /** The security function used for the whole dialog. */
    public tanMethodId?: string;

    private readonly userReference = randomBytes(15).toString("hex");
    private bankReference?: string;
    private messageNumber = 0;
    private isActive = false;

    constructor(
        private readonly config: FinTS4DialogConfig,
        private readonly connection: FinTS4Connection,
    ) {
        this.tanMethodId = config.tanMethodId;
    }

    /**
     * Fetch the bank parameters without logging in. Such a dialog only consists of a single message.
     */
    public async fetchBankParameters(): Promise<BankParameterData> {
        const request = buildAnonymousRequest(this.nextHeader(), { productId: this.config.productId });
        const response = this.ensureSuccess(await this.exchange(request, true));
        if (!response.bankParameters) {
            throw new Error("FinTS 4.1: The bank did not provide its parameters.");
        }
        return response.bankParameters;
    }

    /**
     * Ask for the TAN procedures the user may use. Such a dialog only consists of a single message.
     */
    public async fetchAllowedTanMethodIds(): Promise<string[]> {
        this.tanMethodId = ONE_STEP_OPTION;
        const response = await this.send({ init: this.initOptions(), terminate: true });
        const allowed = this.allowedTanMethodIds(response);
        // Any other error, like a wrong PIN, must not be ignored: the login would send the PIN again and might lock it.
        const isExpected = ({ code, isError }: FinTS4ReturnValue) =>
            !isError || [CODE_PARTIALLY_FAULTY, CODE_DIALOG_ABORTED, CODE_ONE_STEP_NOT_ALLOWED].includes(code);
        if (allowed.length === 0 || !response.returnValues.every(isExpected)) {
            this.ensureSuccess(response);
        }
        return allowed;
    }

    /**
     * Log in.
     */
    public async init(): Promise<void> {
        const isScaSupported = (this.bankParameters?.scaForLogin ?? "unsupported") !== "unsupported";
        const response = await this.send({
            init: this.initOptions(),
            challengeFor: isScaSupported ? LOCATIONS.identification : undefined,
        });
        this.ensureSuccess(response);
        this.isActive = !response.isTerminated;
        if (this.isApprovalRequired(response)) {
            await this.approveByTan(response, response.tanRequests[0]?.orderReference);
        }
    }

    /**
     * Log in, execute a single order which does not need any approval and end the dialog, all by a single message.
     */
    public async executeIsolated(order: Order): Promise<FinTS4OrderResponse> {
        const isScaSupported = (this.bankParameters?.scaForLogin ?? "unsupported") !== "unsupported";
        const response = await this.send({
            init: this.initOptions(),
            order: order.xml,
            terminate: true,
            // Refers to the order instead of the login to get along without approval ([PINTAN] II.4.2.1.3).
            challengeFor: isScaSupported ? LOCATIONS.order : undefined,
        });
        return this.orderResponse(this.ensureSuccess(response));
    }

    /**
     * Execute an order. Asks for a TAN if required.
     */
    public async execute(order: Order): Promise<FinTS4OrderResponse> {
        const content = this.mayNeedTan(order)
            ? { order: submitForApproval(order), challengeFor: LOCATIONS.order }
            : { order: order.xml };
        const response = this.ensureSuccess(await this.send({ ...content, isRepeatable: !order.isPayment }));
        if (!this.isApprovalRequired(response)) {
            return this.orderResponse(response);
        }
        const orderReference = this.stringOf(response, "DistSigsID") ?? response.tanRequests[0]?.orderReference;
        return this.orderResponse(await this.approveByTan(response, orderReference));
    }

    /**
     * Log out. Never fails, as the result of the orders does not depend on it.
     */
    public async end(): Promise<void> {
        if (!this.isActive) {
            return;
        }
        this.isActive = false;
        try {
            await this.send({ terminate: true });
        } catch (error) {
            verbose(`FinTS 4.1: Could not end the dialog: ${(error as Error).message}`);
        }
    }

    /**
     * Whether to submit an order for approval. The bank finally decides by its answer, whether a TAN is necessary.
     */
    public mayNeedTan({ name, isPayment }: Pick<Order, "name" | "isPayment">): boolean {
        return this.bankParameters?.tanRequired.get(name) ?? isPayment ?? false;
    }

    private initOptions() {
        return { productId: this.config.productId, bankParametersVersion: this.bankParameters?.version };
    }

    private nextHeader(): HeaderOptions {
        const { bankReference, userReference } = this;
        return { blz: this.config.blz, bankReference, userReference, messageNumber: ++this.messageNumber };
    }

    private async send({ challengeFor, tan, isRepeatable, ...content }: SendOptions): Promise<FinTS4Response> {
        if (!this.tanMethodId) {
            throw new Error("FinTS 4.1: No TAN method selected.");
        }
        const method = this.bankParameters?.tanMethods.find(({ id }) => id === this.tanMethodId);
        const isMediumAllowed = this.tanMethodId !== ONE_STEP_OPTION && method?.mediumName !== "forbidden";
        const request = buildStandardRequest(
            this.nextHeader(),
            {
                ...this.config,
                option: this.tanMethodId,
                tanMedium: isMediumAllowed ? this.config.tanMedium : undefined,
                timestamp: new Date(),
                challengeFor,
                tan,
            },
            content,
        );
        // A TAN is only valid once.
        return this.exchange(request, (isRepeatable ?? true) && !tan);
    }

    private async exchange(request: string, isRepeatable: boolean): Promise<FinTS4Response> {
        let response: FinTS4Response;
        try {
            response = parseResponse(await this.connection.send(request, { isRepeatable }));
        } catch (error) {
            this.isActive = false;
            if (error instanceof RedirectError) {
                throw error;
            }
            const { message } = error as Error;
            throw new FinTS4ConnectionError(
                message.startsWith("FinTS 4.1") ? message : `FinTS ${FINTS_VERSION}: ${message}`,
                error,
            );
        }
        this.bankReference ??= response.bankReference;
        this.bankParameters = response.bankParameters ?? this.bankParameters;
        this.userParameters = response.userParameters ?? this.userParameters;
        if (response.isTerminated) {
            this.isActive = false;
        }
        for (const { code, message } of response.returnValues) {
            verbose(`FinTS 4.1: [${code}] ${message}`);
        }
        return response;
    }

    private ensureSuccess(response: FinTS4Response): FinTS4Response {
        if (response.returnValues.some(({ isError }) => isError)) {
            throw new FinTS4ResponseError(response);
        }
        if (response.returnValues.length === 0) {
            throw new FinTS4ConnectionError("FinTS 4.1: The answer of the bank does not contain any status.");
        }
        return response;
    }

    private isApprovalRequired({ returnValues }: FinTS4Response): boolean {
        const hasCode = (code: string) => returnValues.some((value) => value.code === code);
        return hasCode(CODE_APPROVAL_REQUIRED) && !hasCode(CODE_NO_APPROVAL_REQUIRED);
    }

    /**
     * Ask the user for the TAN and sign the login or order with it.
     */
    private async approveByTan(response: FinTS4Response, orderReference?: string): Promise<FinTS4Response> {
        const [request] = response.tanRequests;
        if (!orderReference) {
            throw new Error("FinTS 4.1: The bank requires a TAN, but did not provide a reference for it.");
        }
        const challenge: TanChallenge = {
            challengeText: request?.challenge,
            challengeHhd: request?.challengeHhd,
            validUntil: request?.validUntil,
            transactionReference: orderReference,
            tanMethodId: this.tanMethodId,
            tanMedium: this.config.tanMedium,
        };
        if (!this.config.tanCallback) {
            throw new FinTS4TanRequiredError(challenge);
        }
        const value = (await this.config.tanCallback(challenge))?.trim();
        if (!value) {
            throw new FinTS4TanRequiredError(challenge);
        }
        const tan = { value, orderReference: request?.orderReference };
        return this.ensureSuccess(await this.send({ order: approve(orderReference), tan }));
    }

    private allowedTanMethodIds(response: FinTS4Response): string[] {
        const allowed = response.returnValues
            .filter(({ code }) => code === CODE_ALLOWED_OPTIONS)
            .flatMap(({ parameters }) => parameters);
        // One-step procedures do not provide strong authentication.
        return [...allowed, ...(response.userParameters?.allowedTanMethodIds ?? [])].filter(
            (id) => /^9\d\d$/.test(id) && id !== ONE_STEP_OPTION,
        );
    }

    private stringOf(response: FinTS4Response, name: string): string | undefined {
        const value = find(response.orders[0]?.data, name);
        return typeof value === "string" && value ? value : undefined;
    }

    /**
     * The answer to the actual order, which is wrapped if the order was submitted for approval.
     */
    private orderResponse(response: FinTS4Response): FinTS4OrderResponse {
        const [order] = response.orders;
        // Values of the message only confirm its receipt, not the execution of the order.
        const returnValues = order?.returnValues ?? [];
        if (!order?.name?.startsWith("DistSigs")) {
            return { ...order, returnValues };
        }
        const [name, data] = childrenOf(find(order.data, "ResponseData"))[0] ?? [];
        return { returnValues, name, data };
    }
}
