/**
 * Types specific to the FinTS 4.1 protocol.
 */
import { SEPAAccount } from "../types";

/**
 * The bank asks for a TAN.
 */
export interface TanChallenge {
    /** The text to show to the user. May contain simple HTML tags like `<br>` and `<b>`. */
    challengeText?: string;
    /** Identifies the order at the bank. */
    transactionReference: string;
    /** Data for a chipTAN device (HHD_UC), e.g. to be shown as flicker code. */
    challengeHhd?: string;
    /** The security function of the TAN procedure in use, e.g. "912". */
    tanMethodId?: string;
    /** Name of the TAN medium in use. */
    tanMedium?: string;
    /** The TAN has to be entered before, if the bank limits the time. */
    validUntil?: Date;
}

/**
 * Asks the user for a TAN. An error thrown by it cancels the request.
 *
 * @example
 * ```typescript
 * const tanCallback: TanCallback = async (challenge) => {
 *   console.log(challenge.challengeText);
 *   return await promptUser("Enter TAN: ");
 * };
 * ```
 */
export type TanCallback = (challenge: TanChallenge) => Promise<string>;

/**
 * How to identify and authenticate the user.
 */
export interface FinTS4Credentials {
    /** The bank's identification number (Bankleitzahl). */
    blz: string;
    /** The username or identification number. */
    name: string;
    /** The customer identification (Kundenkennung), if the bank distinguishes it from the username. */
    customerId?: string;
    /** The PIN code or password. */
    pin: string;
}

/**
 * Configuration for a FinTS 4.1 dialog.
 */
export interface FinTS4DialogConfig extends FinTS4Credentials {
    /** The registration number issued by the German Banking Industry Committee. */
    productId?: string;
    /** The security function of the TAN procedure. */
    tanMethodId?: string;
    /** Name of the TAN medium. */
    tanMedium?: string;
    /** Without it, a `FinTS4TanRequiredError` is thrown if a TAN is required. */
    tanCallback?: TanCallback;
}

/**
 * Configuration for the FinTS 4.1 client.
 */
export interface FinTS4ClientConfig extends FinTS4DialogConfig {
    /** The URL of the FinTS 4.1 server. */
    url: string;
    /**
     * The security function of the TAN procedure to use, e.g. "912". Defaults to the first one the user may use.
     * See `FinTS4Client.tanMethods()`.
     */
    tanMethodId?: string;
    /** Name of the TAN medium to use, see `FinTS4Client.tanMedia()`. */
    tanMedium?: string;
    /** If set to true, will log all requests and responses. */
    debug?: boolean;
    /** Timeout in milliseconds for HTTP requests. */
    timeout?: number;
    /** Maximum number of retry attempts. Payments and TANs are never sent twice. */
    maxRetries?: number;
    /** Base delay for retry backoff in milliseconds. */
    retryDelay?: number;
    /**
     * Additional options passed directly to the underlying `fetch()` call.
     * Useful for providing a custom TLS agent in Node.js:
     * ```typescript
     * const agent = createTlsAgent({ ca });
     * const client = new FinTS4Client({ ..., fetchOptions: { agent } });
     * ```
     */
    fetchOptions?: Record<string, unknown>;
    /** TLS configuration for bank-specific certificate requirements (Node.js only). */
    tlsOptions?: FinTS4TlsOptions;
    /** @deprecated Has no effect. The version is determined by the namespaces and can't be negotiated. */
    preferredHbciVersion?: string;
}

/**
 * TLS configuration for FinTS 4.1 connections (Node.js only).
 */
export interface FinTS4TlsOptions {
    /**
     * Whether to reject connections with unauthorized (e.g. self-signed) certificates.
     * Defaults to `true`. Set to `false` only for testing — never in production.
     */
    rejectUnauthorized?: boolean;
    /**
     * Custom CA certificate(s) as PEM-encoded strings.
     * Use this when the bank uses a certificate signed by a private CA.
     */
    ca?: string | string[];
}

/**
 * A single return value (Rückmeldung) of the bank.
 */
export interface FinTS4ReturnValue {
    /** The return code, e.g. "0010". */
    code: string;
    message: string;
    /** Whether the code reports an error, i.e. starts with 9. */
    isError: boolean;
    parameters: string[];
    /** XPath of the element of the request the value refers to. */
    elementReference?: string;
}

/**
 * The answer to a single order.
 */
export interface FinTS4OrderResponse {
    returnValues: FinTS4ReturnValue[];
    /** Name of the element with the data, e.g. "AcctBal_2_Resp". */
    name?: string;
    /** The parsed element with the data. */
    data?: import("./xml").XmlNode;
}

/**
 * A request for a TAN of `OneTimePasswordReply`.
 */
export interface FinTS4TanRequest {
    challenge?: string;
    challengeHhd?: string;
    validUntil?: Date;
    orderReference?: string;
}

/**
 * A parsed message of the bank.
 */
export interface FinTS4Response {
    /** Identifies the dialog at the bank. */
    bankReference?: string;
    messageNumber?: number;
    /** All return values, also those of single orders. */
    returnValues: FinTS4ReturnValue[];
    orders: FinTS4OrderResponse[];
    tanRequests: FinTS4TanRequest[];
    /** Whether the dialog was ended by this message. */
    isTerminated: boolean;
    bankParameters?: BankParameterData;
    userParameters?: UserParameterData;
    /** Messages of the bank to the user. */
    bankMessages: { subject: string; text: string }[];
}

/**
 * A TAN procedure offered by the bank.
 */
export interface FinTS4TanMethod {
    /** The security function, to be used as `tanMethodId`. */
    id: string;
    technicalId?: string;
    /** Procedure according to the German Banking Industry Committee, e.g. "HHDUC" or "mobileTAN". */
    zkaTanMode?: string;
    maxTanLength?: number;
    /** Whether `tanMedium` has to be provided. */
    mediumName: "forbidden" | "optional" | "required";
}

/**
 * Bank parameter data (BPD).
 */
export interface BankParameterData {
    version?: number;
    bankName?: string;
    bic?: string;
    supportedVersions: string[];
    supportedLanguages: string[];
    tanMethods: FinTS4TanMethod[];
    /** Whether the login needs strong customer authentication. */
    scaForLogin: "unsupported" | "optional" | "required";
    /** Orders which need a TAN (`true`) or only the PIN (`false`). Missing ones are not listed by the bank. */
    tanRequired: Map<string, boolean>;
    /** Parameters of the supported orders by the name of the order without suffix, e.g. "AcctBal_2". */
    orders: Map<string, import("./xml").XmlNode>;
}

/**
 * User parameter data (UPD).
 */
export interface UserParameterData {
    version?: number;
    /** The security functions the user may use. */
    allowedTanMethodIds: string[];
    accounts: UserAccount[];
}

/**
 * An account of the user parameter data.
 */
export interface UserAccount extends SEPAAccount {
    /** 1-9 current account, 10-19 savings, 30-39 securities, 50-59 credit card, … */
    accountType?: number;
    currency?: string;
    customerId?: string;
    /** Names of the orders allowed for this account without their version, e.g. "AcctBal". */
    allowedOrders: string[];
}

/**
 * A parsed camt.052 or camt.053 entry.
 */
export interface CamtEntry {
    /** Entry reference. */
    entryReference?: string;
    /** Amount of the entry, negative for debits. */
    amount: number;
    /** Currency code. */
    currency: string;
    /** Credit or Debit indicator. */
    creditDebitIndicator: "CRDT" | "DBIT";
    /** Booking date. */
    bookingDate?: Date;
    /** Value date. */
    valueDate?: Date;
    /** Remittance information / payment purpose. */
    remittanceInformation?: string;
    /** Creditor/Debtor name. */
    counterpartyName?: string;
    /** Creditor/Debtor IBAN. */
    counterpartyIban?: string;
    /** Creditor/Debtor BIC. */
    counterpartyBic?: string;
    /** End-to-end reference. */
    endToEndReference?: string;
    /** Mandate reference. */
    mandateReference?: string;
    /** Bank transaction code. */
    bankTransactionCode?: string;
}

/**
 * A parsed camt.052 or camt.053 statement.
 */
export interface CamtStatement {
    /** Statement ID. */
    id: string;
    /** Account IBAN. */
    iban?: string;
    /** Statement creation date. */
    creationDate?: Date;
    /** Opening balance. */
    openingBalance?: number;
    /** Closing balance. */
    closingBalance?: number;
    /** Currency. */
    currency?: string;
    /** Statement entries (transactions). */
    entries: CamtEntry[];
}

/**
 * Connection interface for FinTS 4.1.
 */
export interface FinTS4Connection {
    /**
     * Send an XML request and receive an XML response.
     *
     * @param options.isRepeatable `false` if the request must not be sent again after a failure. Defaults to `true`.
     */
    send(xmlRequest: string, options?: { isRepeatable?: boolean }): Promise<string>;
}
