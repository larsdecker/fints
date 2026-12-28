import { Connection, BankCapabilities, SEPAAccount } from "./types";
import {
    HKIDN,
    HKVVB,
    HKSYN,
    HKTAN,
    HKEND,
    HISALS,
    HIKAZS,
    HICAZS,
    HICDBS,
    HIUPD,
    HITANS,
    HIWPDS,
    HIBPA,
    HIDSES,
    HITABS,
    HIVPPS,
    HIUPA,
    HICCSS,
    HICSES,
    Segment,
} from "./segments";
import { Request } from "./request";
import { Response } from "./response";
import { TanMethod } from "./tan-method";
import { escapeFinTS } from "./utils";
import { ResponseError } from "./errors/response-error";
import { TanRequiredError, TanProcessStep } from "./errors/tan-required-error";
import { HITAN } from "./segments/hitan";
import { PRODUCT_NAME } from "./constants";
import { BANK_PARAMETER_NAMES, BankParameters, BankSession } from "./session";
import {
    DecoupledTanManager,
    DecoupledTanStatusCallback,
    DecoupledTanConfig,
    DecoupledTanState,
} from "./decoupled-tan";

/**
 * Properties passed to configure a `Dialog`.
 */
export class DialogConfig {
    /**
     * The product ID that was assigned by ZKA
     */
    public productId = PRODUCT_NAME;
    /**
     * The banks identification number (Bankleitzahl).
     */
    public blz: string;
    /**
     * The username or identification number.
     */
    public name: string;
    /**
     * The pin code or password used for authenticating with the fints server.
     */
    public pin: string;
    /**
     * The system's id. This id needs to be stored across all dialogs and will be assigned
     * by the server at the first request.
     */
    public systemId: string;
    /**
     * The security function of the TAN method to use, e.g. "923". Defaults to the first one allowed by the bank.
     */
    public tanMethodId?: string;
    /**
     * The name of the TAN medium to use, e.g. the name of the registered mobile phone.
     */
    public tanMedium?: string;
}

/**
 * A transfer which awaits the confirmation of the payee.
 */
export interface PendingTransfer {
    orderType: "HKCCS" | "HKCSE";
    account: SEPAAccount;
    vopId: string;
    /**
     * Whether the bank kept the order, so that it only needs to be confirmed but not sent again.
     */
    isHeld: boolean;
}

/**
 * A query for statements which was interrupted by a TAN challenge.
 */
export interface PendingStatements {
    orderType: "HKKAZ" | "HKCAZ";
    account: SEPAAccount;
    startDate?: Date;
    endDate?: Date;
    /**
     * The booked transactions (MT940) or documents (CAMT) received before the bank asked for a TAN.
     */
    parts: string[];
}

/**
 * A dialog consisting of multiple related requests and responses.
 */
export class Dialog extends DialogConfig {
    /**
     * All messages sent within a dialog are numbered.
     * This counter is kept here.
     */
    public msgNo = 1;
    /**
     * A unique id for the dialog.
     * Assigned by the server as response to the initial request.
     * For the initial request a `0` needs to be sent.
     */
    public dialogId = "0";
    /**
     * A list of allowed TAN methods as configured by the server.
     */
    public tanMethods: TanMethod[] = [];
    /**
     * The server will only accept a certain version for the HISALS segment.
     * This version defaults to the latest version (6).
     * The server's maximum supported version can be parsed from the initial requests and is stored here.
     */
    public hisalsVersion = 6;
    /**
     * The server will only accept a certain version for the HIKAZS segment.
     * This version defaults to the latest version (6).
     * The server's maximum supported version can be parsed from the initial requests and is stored here.
     */
    public hikazsVersion = 6;
    /**
     * The server will only accept a certain version for the HICDB segment.
     * This version defaults to the latest version (1).
     * The server's maximum supported version can be parsed from the initial requests and is stored here.
     */
    public hicdbVersion = 1;

    public hktanVersion = 1;
    public hkdseVersion = 1;
    public hkccsVersion = 1;
    /**
     * The server will only accept a certain version for the HIWPD segment.
     * Stores the maximum supported version parsed during synchronization.
     */
    public hiwpdsVersion = 0;
    /**
     * Whether the bank supports querying account balances (HKSAL).
     * Set to `true` during synchronization if the bank returns a HISALS parameter segment.
     */
    public supportsBalance = false;
    /**
     * Whether the bank supports fetching bank statements / transaction history (HKKAZ).
     * Set to `true` during synchronization if the bank returns a HIKAZS parameter segment.
     */
    public supportsTransactions = false;
    /**
     * Whether the bank supports fetching CAMT account transactions (HKCAZ).
     * Set to `true` during synchronization if the bank returns a HICAZS parameter segment.
     */
    public supportsCamtTransactions = false;
    /** Version of the HKCAZ segment supported by the bank (from HICAZS). */
    public hicazsVersion = 1;
    /** CAMT format URI advertised by the bank in HICAZS, required in HKCAZ requests. */
    public hicazsCamtFormat = "";
    /**
     * Whether the bank supports fetching standing orders (HKCDB).
     * Set to `true` during synchronization if the bank returns a HICDBS parameter segment.
     */
    public supportsStandingOrders = false;
    /**
     * Whether the bank supports SEPA credit transfers (HKCCS).
     * Set to `true` during synchronization if the bank returns a HICCSS parameter segment.
     */
    public supportsCreditTransfer = false;
    /**
     * Whether the bank supports SEPA direct debits (HKDSE).
     * Set to `true` during synchronization if the bank returns a HIDSES parameter segment.
     */
    public supportsDirectDebit = false;
    /**
     * Whether the bank supports scheduled SEPA credit transfers (HKCSE).
     * Set to `true` during synchronization if the bank returns a HICSES parameter segment.
     */
    public supportsScheduledCreditTransfer = false;
    /**
     * Negotiated version for HKCSE (scheduled credit transfer).
     */
    public hkcseVersion = 1;
    /**
     * Minimum number of signatures required to fetch bank statements (from HIKAZS).
     * A value greater than `0` means a TAN is required.
     */
    public hikazsMinSignatures = 0;
    /**
     * Minimum number of signatures required to query account balances (from HISALS).
     * A value greater than `0` means a TAN is required.
     */
    public hisalsMinSignatures = 0;
    /**
     * A list of supported SEPA pain-formats as configured by the server.
     */
    public painFormats: string[] = [];

    public hiupd: HIUPD[];

    /**
     * Highest supported version of HKTAB (TAN media), `0` if the bank does not support it.
     */
    public hktabVersion = 0;

    /**
     * Whether the parameters of the bank are known, either from `sync()` or from a stored session.
     */
    public isSynchronized = false;
    /**
     * Versions of the parameters known to this dialog, `0` if unknown.
     */
    public bpdVersion = 0;
    public updVersion = 0;
    /**
     * All TAN methods of the bank, including those the user is not allowed to use.
     */
    private bankTanMethods: TanMethod[] = [];

    /**
     * A new PIN which was submitted to the bank but still awaits authorization by TAN.
     */
    public pendingPin?: string;

    /**
     * The query for statements which awaits authorization by TAN.
     */
    public pendingStatements?: PendingStatements;

    /**
     * The transfer which awaits the confirmation of the payee.
     */
    public pendingTransfer?: PendingTransfer;

    /**
     * Identifies the check of the payee which needs to be confirmed together with the TAN.
     */
    public vopIdForTan?: string;

    /**
     * Parameters for checking the payee's name (Verification of Payee).
     */
    public vopOrders: string[] = [];
    public vopReportFormats: string[] = [];
    public vopNoticeStructured = false;

    public connection: Connection;

    /**
     * Active decoupled TAN manager if a decoupled TAN process is in progress
     */
    private decoupledTanManager?: DecoupledTanManager;

    /**
     * Configuration for decoupled TAN behavior
     */
    public decoupledTanConfig?: DecoupledTanConfig;

    constructor(config: DialogConfig, connection: Connection, decoupledTanConfig?: DecoupledTanConfig) {
        super();
        Object.assign(this, config);
        this.connection = connection;
        this.decoupledTanConfig = decoupledTanConfig;
    }

    /**
     * Send a synchronization request to the server.
     * Only one synchronization is needed per dialog.
     * This is most likely the initial request sent.
     * It will be answered with the system's id and a list of supported TAN methods.
     * The supported HISALS and HIKAZS version can also be parsed from this request.
     *
     * @return The response as received by the server.
     */
    public async sync() {
        // The bank only assigns a new system id if none is sent.
        this.systemId = "0";
        const { blz, name, pin, systemId, dialogId, msgNo } = this;
        const segments = [
            new HKIDN({ segNo: 3, blz, name, systemId }),
            new HKVVB({ segNo: 4, productId: this.productId, lang: 0 }),
            new HKSYN({ segNo: 5 }),
        ];
        const response = await this.send(new Request({ blz, name, pin, systemId, dialogId, msgNo, segments }));
        this.systemId = escapeFinTS(response.systemId);
        this.dialogId = response.dialogId;
        this.applyBankParameters(response);
        this.applyUserParameters(response);
        this.isSynchronized = true;
        await this.end();
    }

    /**
     * Use the parameters contained in a response. Banks send them during the initialization of a dialog if the
     * versions known to the client are outdated, some only after the login was authorized.
     */
    public updateParameters(response: Response): void {
        if (response.findSegment(HIBPA)) {
            this.applyBankParameters(response);
        } else {
            const allowed = response.allowedTanMethodIds ?? [];
            // Must not fail here, as the response may confirm an order which was already executed.
            if (!this.tanMethodId || allowed.includes(String(this.tanMethodId))) {
                this.applyAllowedTanMethods(allowed);
            }
        }
        if (response.findSegment(HIUPA)) {
            this.applyUserParameters(response);
        }
    }

    private applyAllowedTanMethods(allowed: string[]): void {
        const tanMethods = this.bankTanMethods.filter((method) => allowed.includes(method.securityFunction));
        if (tanMethods.length > 0) {
            this.tanMethods = this.preferSelectedTanMethod(tanMethods);
        }
    }

    private applyBankParameters(response: Response): void {
        this.bpdVersion = response.findSegment(HIBPA)?.bpdVersion ?? 0;
        const hisalsVer = response.segmentMaxVersion(HISALS);
        this.supportsBalance = hisalsVer > 0;
        if (hisalsVer > 0) this.hisalsVersion = hisalsVer;
        const hikazsVer = response.segmentMaxVersion(HIKAZS);
        this.supportsTransactions = hikazsVer > 0;
        if (hikazsVer > 0) this.hikazsVersion = hikazsVer;
        const hicazsVer = response.segmentMaxVersion(HICAZS);
        this.supportsCamtTransactions = hicazsVer > 0;
        if (hicazsVer > 0) this.hicazsVersion = hicazsVer;
        const hicazs = response.findSegment(HICAZS);
        if (hicazs?.camtFormat) this.hicazsCamtFormat = hicazs.camtFormat;
        const hicdbVer = response.segmentMaxVersion(HICDBS);
        this.supportsStandingOrders = hicdbVer > 0;
        if (hicdbVer > 0) this.hicdbVersion = hicdbVer;
        const hkdseVersion = response.segmentMaxVersion(HIDSES);
        this.hkdseVersion = hkdseVersion > 0 ? hkdseVersion : 1;
        this.supportsDirectDebit = hkdseVersion > 0;
        const hkccsVersion = response.segmentMaxVersion(HICCSS);
        this.hkccsVersion = hkccsVersion > 0 ? hkccsVersion : 1;
        this.supportsCreditTransfer = hkccsVersion > 0;
        this.hiwpdsVersion = response.segmentMaxVersion(HIWPDS);
        this.hktanVersion = response.segmentMaxVersion(HITANS);
        const hkcseVersion = response.segmentMaxVersion(HICSES);
        this.hkcseVersion = hkcseVersion > 0 ? hkcseVersion : 1;
        this.supportsScheduledCreditTransfer = hkcseVersion > 0;
        this.hktabVersion = Math.max(
            0,
            ...response
                .findSegments(HITABS)
                .map((segment) => segment.version)
                .filter((version) => version === 4 || version === 5),
        );
        this.bankTanMethods = response.findSegments(HITANS).flatMap((segment) => segment.tanMethods);
        // Without 3920 in this response the methods allowed so far remain valid.
        this.applyAllowedTanMethods(
            response.allowedTanMethodIds ?? this.tanMethods.map((method) => method.securityFunction),
        );
        this.painFormats = response.painFormats;
        const hivpps = response.findSegments(HIVPPS).find((segment) => segment.version === 1);
        this.vopOrders = hivpps?.orders ?? [];
        this.vopReportFormats = hivpps?.reportFormats ?? [];
        this.vopNoticeStructured = hivpps?.noticeStructured ?? false;
        const hikazs = response.findSegment(HIKAZS);
        this.hikazsMinSignatures = hikazs?.minSignatures ?? 0;
        const hisals = response.findSegment(HISALS);
        this.hisalsMinSignatures = hisals?.minSignatures ?? 0;
    }

    private applyUserParameters(response: Response): void {
        this.updVersion = response.findSegment(HIUPA)?.updVersion ?? 0;
        this.hiupd = response.findSegments(HIUPD);
    }

    /**
     * The state to reuse in later dialogs, `undefined` if this dialog is not synchronized.
     */
    public exportSession(): BankSession | undefined {
        if (!this.isSynchronized) {
            return undefined;
        }
        const parameters = Object.fromEntries(
            BANK_PARAMETER_NAMES.map((name) => [name, this[name]]),
        ) as unknown as BankParameters;
        // A copy, as the caller must not be able to change this dialog.
        return JSON.parse(
            JSON.stringify({
                formatVersion: 1,
                blz: this.blz,
                name: this.name,
                systemId: this.systemId,
                bpdVersion: this.bpdVersion,
                updVersion: this.updVersion,
                parameters,
                bankTanMethods: this.bankTanMethods,
                allowedTanMethodIds: this.tanMethods.map((method) => method.securityFunction),
                accounts: (this.hiupd ?? []).map((segment) => segment.account),
            }),
        );
    }

    /**
     * Continue with the state of an earlier dialog instead of calling `sync()`.
     */
    public restoreSession(session: BankSession): void {
        if (session.formatVersion !== 1) {
            throw new Error(`Unsupported session format ${session.formatVersion}.`);
        }
        if (session.blz !== this.blz || session.name !== this.name) {
            throw new Error("The session belongs to a different bank or user.");
        }
        const copy: BankSession = JSON.parse(JSON.stringify(session));
        Object.assign(this, copy.parameters);
        this.systemId = copy.systemId;
        // Sessions stored by an older version lack parameters, let the bank send all of them again.
        const isComplete = !!copy.parameters.vopOrders;
        this.bpdVersion = isComplete ? copy.bpdVersion : 0;
        this.updVersion = copy.updVersion;
        this.bankTanMethods = copy.bankTanMethods;
        this.tanMethods = this.preferSelectedTanMethod(
            copy.bankTanMethods.filter((method) => copy.allowedTanMethodIds.includes(method.securityFunction)),
        );
        this.hiupd = copy.accounts.map((account) => ({ account }) as HIUPD);
        this.isSynchronized = true;
    }

    /**
     * All requests use the first TAN method, hence move the selected one to the front.
     */
    private preferSelectedTanMethod(tanMethods: TanMethod[]): TanMethod[] {
        if (!this.tanMethodId) {
            return tanMethods;
        }
        const isSelected = (method: TanMethod) => method.securityFunction === String(this.tanMethodId);
        if (!tanMethods.some(isSelected)) {
            const available = tanMethods.map((method) => `${method.securityFunction} (${method.name})`).join(", ");
            throw new Error(`TAN method ${this.tanMethodId} is not available. Available methods: ${available}`);
        }
        return [...tanMethods.filter(isSelected), ...tanMethods.filter((method) => !isSelected(method))];
    }

    /**
     * The TAN medium to send in HKTAN, already escaped. `undefined` if none should be sent.
     */
    public get hktanMedium(): string | undefined {
        if (this.tanMedium) {
            return escapeFinTS(this.tanMedium);
        }
        const [tanMethod] = this.tanMethods;
        // Without a selected medium only a placeholder can be sent if the bank insists on a value.
        const isRequired = tanMethod?.descriptionRequired === "2" || this.hktanVersion < 6;
        return isRequired && tanMethod?.name ? escapeFinTS(tanMethod.name) : undefined;
    }

    /**
     * Send the initializing request to the server.
     * The dialog is ready for performing custom requests afterwards.
     *
     * @param tanReference The order this dialog is opened for. Only needed for orders which are exempt from strong
     *                     customer authentication, i.e. "HKTAB".
     */
    public async init(tanReference?: string): Promise<Response> {
        const { blz, name, pin, systemId, dialogId, msgNo, tanMethods } = this;
        const segments: Segment<any>[] = [
            new HKIDN({ segNo: 3, blz, name, systemId }),
            new HKVVB({
                segNo: 4,
                productId: this.productId,
                lang: 0,
                bpdVersion: this.bpdVersion,
                updVersion: this.updVersion,
            }),
        ];
        if (this.hktanVersion >= 6) {
            const version = this.hktanVersion >= 7 ? 7 : 6;
            const medium = this.tanMedium && !tanReference ? this.hktanMedium : undefined;
            segments.push(
                new HKTAN({ segNo: 5, version, process: "4", segmentReference: tanReference ?? "HKIDN", medium }),
            );
        }
        const response: Response = await this.send(
            new Request({ blz, name, pin, systemId, dialogId, msgNo, segments, tanMethods }),
        );
        this.dialogId = response.dialogId;
        return response;
    }

    /**
     * End the currently open request.
     */
    public async end() {
        const { blz, name, pin, systemId, dialogId, msgNo } = this;
        const segments = [new HKEND({ segNo: 3, dialogId })];
        await this.send(new Request({ blz, name, pin, systemId, dialogId, msgNo, segments }));
        this.dialogId = "0";
        this.msgNo = 1;
    }

    /**
     * Send a custom request to the fints server and return the received response.
     *
     * @param request The request to send to the server.
     *
     * @return The response received from the server.
     */
    public async send(request: Request): Promise<Response> {
        const response = await this.exchange(request);
        const challenge = this.getTanChallenge(request, response);
        if (challenge) {
            throw challenge;
        }
        return response;
    }

    /**
     * Send a request like `send()`, but leave it to the caller to evaluate whether the bank requires a TAN.
     */
    public async exchange(request: Request): Promise<Response> {
        request.msgNo = this.msgNo;
        request.dialogId = this.dialogId;
        request.tanMethods = this.tanMethods;

        const response = await this.connection.send(request);
        this.dialogId = response.dialogId;
        // The bank has consumed this message number, even if it reports an error or requires a TAN.
        this.msgNo++;
        if (!response.success) {
            throw new ResponseError(response);
        }
        // Before a TAN is requested, as the response to a login may contain both.
        if (response instanceof Response) {
            this.updateParameters(response);
        }
        return response;
    }

    /**
     * Evaluate whether the bank requires a TAN.
     *
     * @param isExpected Whether to also accept a challenge which is not announced by a return code.
     */
    public getTanChallenge(request: Request, response: Response, isExpected = false): TanRequiredError | undefined {
        const returnValues = response.returnValues();
        const hasTanRequiredCode = returnValues.has("0030");
        let hitan: HITAN | undefined;
        let tanRequiredCode: "0030" | "3955" | undefined;
        if (hasTanRequiredCode) {
            tanRequiredCode = "0030";
        } else if (returnValues.has("3955")) {
            hitan = response.findSegment(HITAN);
            tanRequiredCode = hitan ? "3955" : undefined;
        } else if (isExpected && !returnValues.has("3076")) {
            hitan = response.findSegment(HITAN);
            const hasReference = !!hitan?.transactionReference && hitan.transactionReference !== "noref";
            const isDecoupledMethod = this.tanMethods[0]?.decoupledMaxStatusRequests !== undefined;
            tanRequiredCode = hasReference ? (isDecoupledMethod ? "3955" : "0030") : undefined;
        }
        if (tanRequiredCode) {
            hitan = hitan ?? response.findSegment(HITAN);
            if (!hitan) {
                throw new Error("The bank requires a TAN but did not send a challenge.");
            }
            const returnValue = returnValues.get(tanRequiredCode);

            // Determine which segment triggered the TAN requirement
            const triggeringSegment = request.segments.length > 0 ? request.segments[0].type : undefined;

            // Check for decoupled TAN indicators per FinTS 3.0 PINTAN specification:
            // - "3956": Indicates strong customer authentication (SCA) is pending on trusted device
            // - "3076": PSD2-mandated strong customer authentication required
            // - "3955": Security approval takes place in another channel
            // These codes indicate a decoupled TAN flow where the user must approve the
            // transaction in a separate app or device. "3955" can either accompany "0030"
            // or be the primary TAN-required return code itself when returned with HITAN.
            const isDecoupled =
                tanRequiredCode === "3955" ||
                returnValues.has("3956") ||
                returnValues.has("3076") ||
                returnValues.has("3955");
            const fallbackMessage =
                tanRequiredCode === "3955"
                    ? "TAN required: Security approval via alternate channel (3955)"
                    : "TAN required";

            const error = new TanRequiredError(
                returnValue?.message ?? fallbackMessage,
                hitan.transactionReference,
                hitan.challengeText,
                hitan.challengeMedia,
                this,
                TanProcessStep.CHALLENGE_RESPONSE_NEEDED,
                triggeringSegment,
                {
                    returnCode: tanRequiredCode,
                    requestSegments: request.segments.map((s) => s.type),
                },
            );

            // Mark as decoupled if detected
            if (isDecoupled) {
                error.decoupledTanState = DecoupledTanState.INITIATED;
            }

            return error;
        }
        return undefined;
    }

    /**
     * Handle a decoupled TAN challenge by starting the polling process
     *
     * Implements the FinTS 3.0 PINTAN decoupled TAN authentication flow (tanProcess="2").
     * This method automatically polls the server for transaction approval until the user
     * confirms the transaction in their trusted device (e.g., mobile banking app).
     *
     * **FinTS Specification:**
     * - Uses HKTAN segment with process="2" for status polling
     * - Monitors return codes: 3956 (pending), 0030 (confirmed)
     * - Respects server timing from HITANS segment parameters
     *
     * **Polling Behavior:**
     * - Waits before first request (default: 2000ms, configurable)
     * - Polls at regular intervals (default: 2000ms, configurable)
     * - Maximum requests (default: 60, configurable)
     * - Total timeout (default: 5 minutes, configurable)
     *
     * @param transactionReference The transaction reference from the TAN challenge (HITAN segment)
     * @param challengeText The challenge text to display to the user
     * @param statusCallback Optional callback for status updates during polling
     * @return The final response after confirmation
     *
     * @throws {DecoupledTanError} If timeout occurs, max requests exceeded, or user cancels
     *
     * @see DecoupledTanManager for detailed polling implementation
     * @see https://www.hbci-zka.de/ for FinTS specification
     */
    public async handleDecoupledTan(
        transactionReference: string,
        challengeText: string,
        statusCallback?: DecoupledTanStatusCallback,
    ): Promise<Response> {
        // Ensure TAN methods are available before attempting decoupled TAN handling
        if (!this.tanMethods || this.tanMethods.length === 0) {
            throw new Error(
                "No TAN methods are available for decoupled TAN handling. " +
                    "Ensure the dialog is properly initialized and TAN methods have been retrieved.",
            );
        }

        // Find the appropriate TAN method (prefer one with decoupled support)
        const tanMethod = this.tanMethods.find((m) => m.decoupledMaxStatusRequests !== undefined) || this.tanMethods[0];

        this.decoupledTanManager = new DecoupledTanManager(
            transactionReference,
            challengeText,
            this,
            this.decoupledTanConfig,
            tanMethod,
        );

        return this.decoupledTanManager.pollForConfirmation(statusCallback);
    }

    /**
     * Check the status of an active decoupled TAN process
     *
     * @return Current status if a process is active, undefined otherwise
     */
    public checkDecoupledTanStatus() {
        return this.decoupledTanManager?.getStatus();
    }

    /**
     * Cancel an active decoupled TAN process
     */
    public cancelDecoupledTan(): void {
        if (this.decoupledTanManager) {
            this.decoupledTanManager.cancel();
            this.decoupledTanManager = undefined;
        }
    }

    /**
     * Returns the capabilities of the bank based on the parameter segments
     * received during the last synchronisation.
     *
     * Call this only after `sync()` has been invoked so that all version
     * fields have been populated from the server response.
     */
    public get capabilities(): BankCapabilities {
        return {
            supportsAccounts: true,
            supportsBalance: this.supportsBalance,
            supportsTransactions: this.supportsTransactions,
            supportsHoldings: this.hiwpdsVersion > 0,
            supportsStandingOrders: this.supportsStandingOrders,
            supportsCreditTransfer: this.supportsCreditTransfer,
            supportsDirectDebit: this.supportsDirectDebit,
            supportsScheduledCreditTransfer: this.supportsScheduledCreditTransfer,
            requiresTanForTransactions: this.hikazsMinSignatures > 0,
            requiresTanForBalance: this.hisalsMinSignatures > 0,
        };
    }
}
