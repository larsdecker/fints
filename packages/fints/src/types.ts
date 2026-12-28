import { VopResult } from "./vop";
import { Request } from "./request";
import { Response } from "./response";

export interface Constructable<T> {
    new (...args: any[]): T;
}

/**
 * A payment reference as wrapped in a structured description in the 86 section of the MT 940 format.
 * Most properties will likely be `undefined` if no matching tags were found.
 */
export interface PaymentReference {
    /**
     * The unprocessed, raw payment reference as a string.
     */
    raw: string;
    /**
     * The principal's IBAN (IBAN+ tag).
     */
    iban?: string;
    /**
     * The principal's BIC (BIC+ tag).
     */
    bic?: string;
    /**
     * End to end reference of the transaction (EREF+ tag).
     */
    endToEndRef?: string;
    /**
     * Customer reference (KREF+).
     */
    customerRef?: string;
    /**
     * Mandate reference (MREF+). Specified if the transaction was a debit.
     */
    mandateRef?: string;
    /**
     * Creditor identification (CRED+). Specified if the transaction was a debit.
     */
    creditorId?: string;
    /**
     * Original amount of turnover (OAMT+). Specified if the transaction was a return.
     */
    originalTurnover?: string;
    /**
     * Interest compensation (COAM+). Specified if the transaction was a return.
     */
    interestCompensation?: string;
    /**
     * Specified if the principal of the transaction was diverging (ABWA+).
     */
    divergingPrincipal?: string;
    /**
     * Specified if the recipient of the transaction was diverging (ABWE+).
     */
    divergingRecipient?: string;
    /**
     * Bank identification reference (BREF+).
     */
    bank?: string;
    /**
     * Return reference (RREF+). Specified if the transaction was a return.
     */
    back?: string;
    /**
     * The originator's id (DEBT+).
     */
    originatorId?: string;
    /**
     * The transaction's date (DATUM).
     */
    date?: Date;
    /**
     * The tan associated with the transaction (TAN).
     */
    tan?: {
        num: number;
        value: string;
    };
    /**
     * The principal's specified payment reference (description text of the transaction) (SVWZ+).
     */
    text?: string;
    /** Purpose code */
    purpose?: string;
}

/**
 * A parsed structure from the description in the 86 section of a MT940 list of s
 */
export interface StructuredDescription {
    /**
     * Payment reference. Can be a parsed structure using tags or only contain the textual representation in the
     * property named `raw`.
     */
    reference: PaymentReference;
    /**
     * The name of the principal or benefitiary.
     */
    name: string;
    /**
     * The IBAN of the principal or benefitiary.
     */
    iban: string;
    /**
     * The textual, not parsed representation of the description.
     */
    text: string;
    /**
     * The BIC of the principal or benefitiary.
     */
    bic: string;
    /**
     * The prima nota associated with this transaction.
     * Used by some german banks. See: https://de.wikipedia.org/wiki/Primanota
     */
    primaNota: string;
}

/**
 * An unparsed raw sub section from the structured 86 section.
 */
export interface Section {
    /**
     * The section's code.
     */
    code: number;
    /**
     * The section's raw content.
     */
    content: string;
}

/**
 * A single SEPA account.
 */
export interface SEPAAccount {
    /**
     * The account's IBAN.
     */
    iban: string;
    /**
     * The account's BIC.
     */
    bic: string;
    /**
     * The account's internal account number used together with the BLZ before SEPA.
     */
    accountNumber: string;
    /**
     * An optional sub account identification.
     */
    subAccount?: string;
    /**
     * The account's BLZ used together with the account number before SEPA.
     */
    blz: string;
    /**
     * Name of the account owner if known
     */
    accountOwnerName?: string;

    accountName?: string;

    limitValue?: number;
}

/**
 * A single SEPA account.
 */
export interface SEPAAccountHiupd {
    accountNumber: string;
    iban: string;
    accountOwnerName1: string;
    accountName: string;
    limitValue: string;
}

/**
 * A single standing order.
 */
export interface StandingOrder {
    /**
     * The next time this standing order will trigger a transaction.
     */
    nextOrderDate: Date;
    /**
     * Unit of the order-interval.
     */
    timeUnit: string;
    /**
     * Interval of repeating transactions.
     */
    interval: number;
    /**
     * Day in month when transaction is triggered.
     */
    orderDay?: number;
    /**
     * The last time this standing order will trigger a transaction.
     */
    lastOrderDate?: Date;
    /**
     * Creation date of this standing order.
     */
    creationDate: Date;
    /**
     * The debitor.
     */
    debitor: PartyIdentification;
    /**
     * The creditor.
     */
    creditor: PartyIdentification;
    /**
     * The amount of every transaction.
     */
    amount: number;
    /**
     * The payment purpose (text of the transaction).
     */
    paymentPurpose: string;
}

export type DirectDebitScheme = "CORE" | "B2B" | "COR1";

export type DirectDebitSequenceType = "OOFF" | "FRST" | "RCUR" | "FNAL";

export interface DirectDebitParty {
    name: string;
    iban: string;
    bic?: string;
}

export interface DirectDebitRequest {
    creditorName: string;
    creditorId: string;
    debtor: DirectDebitParty;
    amount: number;
    currency?: string;
    endToEndId?: string;
    remittanceInformation?: string;
    purposeCode?: string;
    mandateId: string;
    mandateSignatureDate: Date;
    requestedCollectionDate: Date;
    sequenceType?: DirectDebitSequenceType;
    localInstrument?: DirectDebitScheme;
    batchBooking?: boolean;
    messageId?: string;
    paymentInformationId?: string;
    creationDateTime?: Date;
}

export interface DirectDebitSubmission {
    taskId?: string;
    /**
     * - `executed`: The bank confirmed that it processed the order. The amount is still collected on the requested date
     *   and can be returned by the debtor.
     * - `received`: The bank accepted the order without confirming that it was processed yet.
     *
     * `undefined` as long as the direct debit awaits a TAN.
     */
    status?: "executed" | "received";
    messageId: string;
    paymentInformationId: string;
    endToEndId: string;
    painDescriptor: string;
    xml: string;
}

export interface CreditTransferParty {
    name: string;
    iban: string;
    bic?: string;
}

export interface CreditTransferRequest {
    debtorName: string;
    creditor: CreditTransferParty;
    amount: number;
    currency?: string;
    endToEndId?: string;
    remittanceInformation?: string;
    purposeCode?: string;
    executionDate?: Date;
    batchBooking?: boolean;
    messageId?: string;
    paymentInformationId?: string;
    creationDateTime?: Date;
}

export interface CreditTransferSubmission {
    taskId?: string;
    /**
     * - `executed`: The bank confirmed the execution.
     * - `received`: The bank accepted the transfer without confirming the execution yet.
     *
     * `undefined` as long as the transfer awaits a confirmation or TAN.
     */
    status?: "executed" | "received";
    /**
     * The result of the comparison of the payee's name with the IBAN, if the bank performed one.
     */
    vopResult?: VopResult;
    messageId: string;
    paymentInformationId: string;
    endToEndId: string;
    painDescriptor: string;
    xml: string;
}

/**
 * Request for a scheduled (future-dated) SEPA credit transfer (Terminüberweisung).
 * Extends the regular credit transfer with a mandatory execution date.
 */
export interface ScheduledCreditTransferRequest extends CreditTransferRequest {
    /**
     * The desired execution date for this transfer (must be a future date).
     */
    executionDate: Date;
}

/**
 * Submission result of a scheduled SEPA credit transfer (Terminüberweisung).
 */
export type ScheduledCreditTransferSubmission = CreditTransferSubmission;

/**
 * Represents a creditor or debitor identification object.
 */
export interface PartyIdentification {
    /**
     * Name of the party.
     */
    name: string;
    /**
     * IBAN of the party.
     */
    iban: string;
    /**
     * BIC of the party.
     */
    bic: string;
}

/**
 * The balance of an account at a certain date.
 */
export interface BalanceInfo {
    /**
     * `false` if the account is overdrawn.
     */
    isCredit: boolean;
    /**
     * Formatted as YYYY-MM-DD. Empty if there is no earlier statement.
     */
    date: string;
    currency: string;
    /**
     * Unsigned amount, see `isCredit`.
     */
    value: number;
}

/**
 * A transaction of an account statement.
 */
export interface Transaction {
    /**
     * Derived from the content of the transaction, so equal transactions of the same day have the same id.
     */
    id: string;
    /**
     * The transaction type, e.g. "NTRF".
     */
    code: string;
    fundsCode: string;
    /**
     * Whether the transaction increases the balance. Reversals are taken into account.
     */
    isCredit: boolean;
    /**
     * The opposite of `isCredit`.
     */
    isExpense: boolean;
    /**
     * Whether the transaction reverses an earlier one.
     */
    isReversal?: boolean;
    currency: string;
    /**
     * The unprocessed description, see `descriptionStructured`.
     */
    description: string;
    /**
     * Unsigned amount, see `isCredit`.
     */
    amount: number;
    /**
     * Formatted as YYYY-MM-DD.
     */
    valueDate: string;
    /**
     * Formatted as YYYY-MM-DD.
     */
    entryDate: string;
    customerReference: string;
    bankReference: string;
    descriptionStructured?: StructuredDescription;
    /**
     * The single payments of a batch booking (CAMT only). Missing for bookings with only one payment.
     */
    batch?: BatchTransaction[];
}

/**
 * A single payment of a batch booking.
 */
export interface BatchTransaction {
    /**
     * Unsigned amount, `undefined` if the bank only provides the total.
     */
    amount?: number;
    currency: string;
    isCredit: boolean;
    name: string;
    description: string;
    descriptionStructured: Partial<StructuredDescription>;
}

/**
 * An account statement.
 */
export interface Statement {
    transactions: Transaction[];
    referenceNumber?: string;
    relatedReferenceNumber?: string;
    accountId?: string;
    number?: string;
    openingBalance?: BalanceInfo;
    closingBalance?: BalanceInfo;
    closingAvailableBalance?: BalanceInfo;
    forwardAvailableBalance?: BalanceInfo;
    /**
     * Information about the statement as a whole.
     */
    additionalInformation?: string;
}

/**
 * Represents the balance for a single SEPA account.
 */
export interface Balance {
    /**
     * The SEPA account, this balance belongs to.
     */
    account: SEPAAccount;
    /**
     * The product name of this account.
     */
    productName: string;
    /**
     * The currency of this account.
     */
    currency: string;
    /**
     * Balance which is already booked of this account. Negative if the account is overdrawn.
     * `undefined` if the bank did not report it.
     */
    bookedBalance: number;
    /**
     * Balance of pending transactions of this account. Negative for a debit balance.
     */
    pendingBalance: number;
    /**
     * Available credit limit of this account.
     */
    creditLimit: number;
    /**
     * Balance which is accessible for this account.
     */
    availableBalance: number;
}

/**
 * Represents a single security or holding entry returned by the bank.
 */
export interface Holding {
    /**
     * International Securities Identification Number of the holding.
     */
    isin?: string;
    /**
     * Human readable name of the holding.
     */
    name?: string;
    /**
     * Latest market price transmitted by the bank.
     */
    marketPrice?: number;
    /**
     * Currency in which all monetary values are denominated.
     */
    currency?: string;
    /**
     * Date of the valuation.
     */
    valuationDate?: Date;
    /**
     * Number of units held.
     */
    pieces?: number;
    /**
     * Total value of the position.
     */
    totalValue?: number;
    /**
     * Acquisition price communicated by the institute.
     */
    acquisitionPrice?: number;
}

/**
 * Describes the capabilities of a bank as determined during the initial synchronisation dialog.
 *
 * Each flag reflects whether the bank advertises support for the corresponding FinTS business
 * transaction via its parameter segments (e.g. HIKAZS, HISALS, HIWPDS, …).
 */
export interface BankCapabilities {
    /**
     * Whether the bank supports retrieving the list of SEPA accounts (HKSPA).
     * This is always `true` for any conforming FinTS server.
     */
    supportsAccounts: boolean;
    /**
     * Whether the bank supports querying account balances (HKSAL).
     * Derived from the presence of a HISALS parameter segment in the sync response.
     */
    supportsBalance: boolean;
    /**
     * Whether the bank supports fetching bank statements / transaction history (HKKAZ).
     * Derived from the presence of a HIKAZS parameter segment in the sync response.
     */
    supportsTransactions: boolean;
    /**
     * Whether the bank supports fetching securities and holdings for a depot account (HKWPD).
     * Derived from the presence of a HIWPDS parameter segment in the sync response.
     */
    supportsHoldings: boolean;
    /**
     * Whether the bank supports fetching standing orders (HKCDB).
     * Derived from the presence of a HICDBS parameter segment in the sync response.
     */
    supportsStandingOrders: boolean;
    /**
     * Whether the bank supports initiating SEPA credit transfers (HKCCS).
     * Derived from the presence of a HICCSS parameter segment in the sync response.
     */
    supportsCreditTransfer: boolean;
    /**
     * Whether the bank supports submitting SEPA direct debits (HKDSE).
     * Derived from the presence of a HIDSES parameter segment in the sync response.
     */
    supportsDirectDebit: boolean;
    /**
     * Whether the bank supports scheduled (future-dated) SEPA credit transfers (HKCSE).
     * Derived from the presence of a HICSES parameter segment in the sync response.
     */
    supportsScheduledCreditTransfer: boolean;
    /**
     * Whether a TAN is required to fetch bank statements.
     * Derived from the `minSignatures` field of the HIKAZS parameter segment (`minSignatures > 0`).
     */
    requiresTanForTransactions: boolean;
    /**
     * Whether a TAN is required to query account balances.
     * Derived from the `minSignatures` field of the HISALS parameter segment (`minSignatures > 0`).
     */
    requiresTanForBalance: boolean;
}

/**
 * A TAN medium registered at the bank, e.g. a mobile phone or a card.
 */
export interface TanMedium {
    /**
     * The name to pass as `tanMedium` to the client.
     */
    name?: string;
    /**
     * L: TAN list, G: TAN generator, M: mobile phone, S: secoder, B: bilaterally agreed (e.g. banking app)
     */
    mediumClass: string;
    isActive: boolean;
    /**
     * The security function of the TAN method this medium belongs to. Only provided for bilaterally agreed methods.
     */
    securityFunction?: string;
    /**
     * Usually obfuscated by the bank.
     */
    phoneNumber?: string;
    cardNumber?: string;
}

/**
 * A connection used in the client to contact the server.
 */
export interface Connection {
    /**
     * Send a request to the server and return the response received.
     *
     * @param request Request to send to the server.
     *
     * @return The response received from the server.
     */
    send(request: Request): Promise<Response>;
}
