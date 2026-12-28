/**
 * Building of the messages sent to the bank ([Syntax] III).
 */
import { PRODUCT_NAME, PRODUCT_VERSION } from "../constants";
import { COUNTRY_CODE, FINTS_NAMESPACES, LANG_DE } from "./constants";
import { FinTS4Credentials } from "./types";
import { element, optional, Xml, XmlContent } from "./xml";

const BODY = "/fintsmsg:ReqMsg/fintsmsg:ReqMsgBody";

/**
 * Locations of the parts of a message a TAN can refer to. A message contains at most one order.
 *
 * The TAN itself has to refer to the body of the message ([Syntax] IV.3.2), the request for a challenge to the part
 * which has to be approved ([PINTAN] II.4.1.1 and II.4.2).
 */
export const LOCATIONS = {
    body: BODY,
    identification: `${BODY}/fintsmsg:StandardReq/fintsmsg:InitReq/fintsmsg:PersonalizedIdentification`,
    order: `${BODY}/fintsmsg:StandardReq/fintsmsg:RequestList[1]/fintsmsg:Orders/*[1]`,
} as const;

export interface HeaderOptions {
    blz: string;
    userReference: string;
    bankReference?: string;
    messageNumber: number;
}

export interface SignatureOptions extends FinTS4Credentials {
    /** The security function, i.e. the TAN procedure of the dialog. */
    option: string;
    tanMedium?: string;
    timestamp: Date;
    /** Location of the part of the message to request a challenge for. */
    challengeFor?: string;
    tan?: { value: string; orderReference?: string };
}

export interface InitOptions {
    productId?: string;
    bankParametersVersion?: number;
}

export interface StandardRequestOptions {
    init?: InitOptions;
    terminate?: boolean;
    order?: Xml;
}

/** The type `bank`. The name of the element is declared by the message, its content by the types. */
export function bankId(blz: string): Xml[] {
    return [element("fintstype:CountryCode", COUNTRY_CODE), element("fintstype:BankCode", blz)];
}

function twoDigits(value: number): string {
    return String(value).padStart(2, "0");
}

/** The type `dat` in local time. */
export function formatDate(date: Date): string {
    const year = String(date.getFullYear()).padStart(4, "0");
    return `${year}-${twoDigits(date.getMonth() + 1)}-${twoDigits(date.getDate())}`;
}

/** The type `tim` in local time. */
export function formatTime(date: Date): string {
    return [date.getHours(), date.getMinutes(), date.getSeconds()].map(twoDigits).join(":");
}

function header({ blz, userReference, bankReference, messageNumber }: HeaderOptions): Xml {
    return element(
        "fintsmsg:ReqMsgHeader",
        element("fintsmsg:BankID", bankId(blz)),
        element("fintsmsg:UserRef", userReference),
        element("fintsmsg:UserTextRef", userReference),
        optional("fintsmsg:BankRef", bankReference),
        element("fintsmsg:MsgNo", messageNumber),
    );
}

function preparation({ productId, bankParametersVersion }: InitOptions): Xml {
    return element(
        "fintsmsg:ProcPreparation",
        optional("fintsmsg:BpdVersion", bankParametersVersion),
        // The supported languages are only known from the bank parameters.
        bankParametersVersion === undefined ? undefined : element("fintsmsg:SessionLang", LANG_DE),
        // Registered products have to use their registration number as name ([Data Dictionary], ProductName).
        element("fintsmsg:ProductName", productId || PRODUCT_NAME),
        element("fintsmsg:ProductVersion", PRODUCT_VERSION),
    );
}

/**
 * The PIN/TAN signature of the messenger ([Syntax] figure 139).
 */
function signature(options: SignatureOptions): Xml {
    const { blz, name, pin, option, tanMedium, timestamp, challengeFor, tan } = options;
    return element(
        "fintsmsg:MessengerSig",
        element(
            "fintsmsg:OneTimePassword",
            element(
                "fintsmsg:FinTSProperty",
                element("fintsmsg:SignerRole", "ISS"),
                element(
                    "fintsmsg:Timestamp",
                    element("fintstype:Date", formatDate(timestamp)),
                    element("fintstype:Time", formatTime(timestamp)),
                ),
            ),
            element("fintsmsg:BankID", bankId(blz)),
            element("fintsmsg:UserID", name),
            element("fintsmsg:Option", option),
            optional("fintsmsg:NameTANMedium", tanMedium),
            element("fintsmsg:SCARequested", challengeFor !== undefined),
            element("fintsmsg:PIN", pin),
            tan &&
                element(
                    "fintsmsg:TANRef",
                    element("fintsmsg:TAN", tan.value),
                    element("fintsmsg:XPath", LOCATIONS.body),
                    optional("fintsmsg:SCARef", tan.orderReference),
                ),
            challengeFor && element("fintsmsg:ChallengeRequest", element("fintsmsg:XPath", challengeFor)),
        ),
    );
}

function message(options: HeaderOptions, ...body: XmlContent[]): string {
    const content = [header(options), element("fintsmsg:ReqMsgBody", ...body)].join("");
    const namespaces = Object.entries(FINTS_NAMESPACES).map(([prefix, uri]) => `xmlns:${prefix}="${uri}"`);
    return `<?xml version="1.0" encoding="UTF-8"?><fintsmsg:ReqMsg ${namespaces.join(" ")}>${content}</fintsmsg:ReqMsg>`;
}

/**
 * A message without authentication. The dialog has to be ended by the same message ([Syntax] III.3.2).
 */
export function buildAnonymousRequest(options: HeaderOptions, init: InitOptions): string {
    return message(
        options,
        element(
            "fintsmsg:AnonymousReq",
            element(
                "fintsmsg:InitReq",
                element("fintsmsg:AnonymousIdentification", element("fintsmsg:BankID", bankId(options.blz))),
                preparation(init),
            ),
            element("fintsmsg:TermSession"),
        ),
    );
}

/**
 * A message signed by the user, which may start a dialog, contain an order and end the dialog.
 */
export function buildStandardRequest(
    options: HeaderOptions,
    signatureOptions: SignatureOptions,
    { init, terminate, order }: StandardRequestOptions,
): string {
    const { blz, name, customerId } = signatureOptions;
    return message(
        options,
        signature(signatureOptions),
        element(
            "fintsmsg:StandardReq",
            init &&
                element(
                    "fintsmsg:InitReq",
                    element(
                        "fintsmsg:PersonalizedIdentification",
                        element("fintsmsg:BankID", bankId(blz)),
                        element("fintsmsg:CustID", customerId || name),
                    ),
                    preparation(init),
                ),
            terminate ? element("fintsmsg:TermSession") : undefined,
            order && element("fintsmsg:RequestList", element("fintsmsg:Orders", order)),
        ),
    );
}
