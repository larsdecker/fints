import { TanMethod } from "./tan-method";
import { SEPAAccountHiupd } from "./types";

/**
 * Everything the bank told about itself and the user during the synchronisation.
 */
export interface BankParameters {
    hisalsVersion: number;
    hikazsVersion: number;
    hicazsVersion: number;
    hicazsCamtFormat: string;
    hicdbVersion: number;
    hiwpdsVersion: number;
    hktabVersion: number;
    hktanVersion: number;
    hkccsVersion: number;
    hkcseVersion: number;
    hkdseVersion: number;
    hikazsMinSignatures: number;
    hisalsMinSignatures: number;
    supportsBalance: boolean;
    supportsTransactions: boolean;
    supportsCamtTransactions: boolean;
    supportsStandingOrders: boolean;
    supportsCreditTransfer: boolean;
    supportsScheduledCreditTransfer: boolean;
    supportsDirectDebit: boolean;
    painFormats: string[];
    /**
     * The orders which require a check of the payee's name, e.g. "HKCCS".
     */
    vopOrders: string[];
    vopReportFormats: string[];
    vopNoticeStructured: boolean;
}

/**
 * The state which can be reused by later dialogs, so that no further synchronisation is necessary.
 *
 * Can be stored as JSON and passed to a new client. Contains no PIN, but the user's name and account numbers.
 */
export interface BankSession {
    /**
     * Version of this format, not of the bank's data.
     */
    formatVersion: 1;
    blz: string;
    name: string;
    systemId: string;
    /**
     * Version of the bank's parameters (BPD). The bank only sends them again if they changed.
     */
    bpdVersion: number;
    /**
     * Version of the user's parameters (UPD). The bank only sends them again if they changed.
     */
    updVersion: number;
    parameters: BankParameters;
    /**
     * All TAN methods of the bank.
     */
    bankTanMethods: TanMethod[];
    /**
     * The security functions of the TAN methods the user is allowed to use.
     */
    allowedTanMethodIds: string[];
    accounts: SEPAAccountHiupd[];
}

/**
 * The names of all properties shared by `Dialog` and `BankParameters`.
 */
export const BANK_PARAMETER_NAMES: (keyof BankParameters)[] = [
    "hisalsVersion",
    "hikazsVersion",
    "hicazsVersion",
    "hicazsCamtFormat",
    "hicdbVersion",
    "hiwpdsVersion",
    "hktabVersion",
    "hktanVersion",
    "hkccsVersion",
    "hkcseVersion",
    "hkdseVersion",
    "hikazsMinSignatures",
    "hisalsMinSignatures",
    "supportsBalance",
    "supportsTransactions",
    "supportsCamtTransactions",
    "supportsStandingOrders",
    "supportsCreditTransfer",
    "supportsScheduledCreditTransfer",
    "supportsDirectDebit",
    "painFormats",
    "vopOrders",
    "vopReportFormats",
    "vopNoticeStructured",
];
