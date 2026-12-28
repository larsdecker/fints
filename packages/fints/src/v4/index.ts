/**
 * FinTS 4.1 module exports.
 */
export { FinTS4Client } from "./client";
export { FinTS4Dialog } from "./dialog";
export { FinTS4ConnectionError, FinTS4ResponseError, FinTS4TanRequiredError } from "./errors";
export { FinTS4HttpConnection, createTlsAgent } from "./connection";
export type { FinTS4ConnectionConfig } from "./connection";
export type {
    BankParameterData,
    CamtEntry,
    CamtStatement,
    FinTS4ClientConfig,
    FinTS4Connection,
    FinTS4Credentials,
    FinTS4DialogConfig,
    FinTS4OrderResponse,
    FinTS4Response,
    FinTS4ReturnValue,
    FinTS4TanMethod,
    FinTS4TanRequest,
    FinTS4TlsOptions,
    TanCallback,
    TanChallenge,
    UserAccount,
    UserParameterData,
} from "./types";
export { FINTS_VERSION, FINTS_NAMESPACES, CAMT_052_NAMESPACE, CAMT_053_NAMESPACE } from "./constants";
export { parseCamt052, parseCamt053 } from "./camt-parser";
