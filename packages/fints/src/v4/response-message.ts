/**
 * Parsing of the messages received from the bank ([Syntax] III).
 */
import {
    BankParameterData,
    FinTS4OrderResponse,
    FinTS4Response,
    FinTS4ReturnValue,
    FinTS4TanMethod,
    FinTS4TanRequest,
    UserAccount,
    UserParameterData,
} from "./types";
import { childrenOf, find, findAll, has, numberOf, parseXml, textOf, textsOf, XmlNode } from "./xml";

/** Dates of the bank are given in its time, which is the best guess for the user's time as well. */
export function parseTimestamp(node: XmlNode | undefined): Date | undefined {
    const date = textOf(node, "Date");
    if (!date) return undefined;
    const [year, month, day] = date.split("-").map(Number);
    const [hours = 0, minutes = 0, seconds = 0] = (textOf(node, "Time") ?? "").split(":").map(Number);
    const result = new Date(year, month - 1, day, hours, minutes, seconds);
    return isNaN(result.getTime()) ? undefined : result;
}

export function decodeBinary(value: string): Buffer {
    return Buffer.from(value.replace(/\s/g, ""), "base64");
}

/** Texts of other formats are contained as binary data, whose character set is not specified. */
export function decodeText(value: string): string {
    const binary = decodeBinary(value);
    const text = binary.toString("utf8");
    return text.includes("\ufffd") ? binary.toString("latin1") : text;
}

function parseReturnValue(node: XmlNode): FinTS4ReturnValue {
    const code = textOf(node, "RespCode") ?? "";
    const elementReference = textOf(node, "ElementRef");
    return {
        code,
        message: textOf(node, "RespText") ?? "",
        isError: code.startsWith("9"),
        parameters: textsOf(node, "RespParam"),
        ...(elementReference ? { elementReference } : {}),
    };
}

const parseReturnValues = (node: XmlNode | undefined, ...names: string[]) =>
    names.flatMap((name) => findAll(node, name).map(parseReturnValue));

function parseOrderResponse(node: XmlNode): FinTS4OrderResponse {
    const [name, data] =
        childrenOf(node).find(([child]) => child !== "RequestRef" && child !== "RequestRespState") ?? [];
    return { returnValues: parseReturnValues(node, "RequestRespState"), name, data };
}

/** The value `nochallenge` and `noref` have to be ignored ([PINTAN] II.4.2.2). */
const unless = (value: string | undefined, placeholder: string) =>
    value?.trim().toLowerCase() === placeholder ? undefined : value;

function parseTanRequest(node: XmlNode): FinTS4TanRequest {
    const challengeHhd = textOf(node, "ChallengeHHD");
    return {
        challenge: unless(textOf(node, "Challenge"), "nochallenge"),
        // The character set of HHD_UC is ISO 646.
        challengeHhd: challengeHhd && decodeBinary(challengeHhd).toString("latin1"),
        validUntil: parseTimestamp(find(node, "ChallengeValidTil")),
        orderReference: unless(textOf(node, "SCARef"), "noref"),
    };
}

function parseTanMethods(method: XmlNode): FinTS4TanMethod[] {
    return findAll(method, "OTP").flatMap((otp): FinTS4TanMethod[] => {
        const id = textOf(otp, "Option");
        const parameters = find(otp, "OneTimePasswordParam");
        const process = find(parameters, "TwoStepProcess");
        if (!id) return [];
        const method: FinTS4TanMethod = {
            id,
            technicalId: textOf(parameters, "TechnicalId"),
            zkaTanMode: textOf(process, "ZkaTANMode"),
            maxTanLength: numberOf(process, "LenInpChallenge") ?? numberOf(parameters, "MaxLenTAN"),
            mediumName:
                ({ "0": "forbidden", "2": "required" } as const)[
                    textOf(process, "TANMediumNameRequired") as "0" | "2"
                ] ?? "optional",
        };
        return [method];
    });
}

export function parseBankParameters(node: XmlNode): BankParameterData {
    const general = find(node, "GenericBankParam");
    const security = find(node, "SecurityMethodParam");
    const sca = textOf(security, "SCARequired");
    const tanRequired = new Map<string, boolean>();
    for (const transaction of findAll(security, "OTPTransactions", "BusinessTransAllowed", "BusinessTrans")) {
        const id = textOf(transaction, "ID");
        if (id && has(transaction, "SCA")) {
            tanRequired.set(id, textOf(transaction, "SCA") !== "false");
        }
    }
    const orders = childrenOf(find(node, "BusinessTransParams"))
        .filter(([name]) => name.endsWith("_Par"))
        .map(([name, parameters]): [string, XmlNode] => [name.replace(/_Par$/, ""), parameters]);
    return {
        version: numberOf(general, "BpdVersion"),
        bankName: textOf(general, "BankName"),
        bic: textOf(general, "BIC"),
        supportedVersions: textsOf(general, "SupportedVersions", "Version"),
        supportedLanguages: textsOf(general, "SupportedLanguages", "SupportedLang"),
        tanMethods: findAll(security, "SupportedMethod").flatMap(parseTanMethods),
        scaForLogin: sca === "2" ? "required" : sca === "1" ? "optional" : "unsupported",
        tanRequired,
        orders: new Map(orders),
    };
}

function parseAccount(node: XmlNode): UserAccount {
    // One of three alternatives ([Syntax] figure 85): complete, international or national information.
    const account = find(node, "Acct");
    const details =
        find(account, "CompleteAcctInfo") ??
        find(account, "IntlAcctInfo") ??
        find(account, "NationalAcctInfo") ??
        account;
    const iban = textOf(details, "IBAN") ?? "";
    // The BLZ and account number are part of a German IBAN.
    const [, blz, accountNumber] = /^DE\d\d(\d{8})(\d{10})$/.exec(iban) ?? [];
    const owner = ["AcctHolder_Name_1", "AcctHolder_Name_2"].map((name) => textOf(node, name)).filter(Boolean);
    return {
        iban,
        bic: textOf(details, "BIC") ?? "",
        accountNumber: textOf(details, "AcctNo") ?? accountNumber ?? "",
        subAccount: textOf(details, "SubAcctCharacteristic"),
        blz: textOf(details, "BankID", "BankCode") ?? blz ?? "",
        accountOwnerName: owner.join(" ") || undefined,
        accountName: textOf(node, "AcctName"),
        accountType: numberOf(node, "AcctType"),
        currency: textOf(node, "AcctCcy"),
        customerId: textOf(node, "CustID"),
        allowedOrders: textsOf(node, "BusinessTransAllowed", "BusinessTrans", "Name"),
    };
}

export function parseUserParameters(node: XmlNode): UserParameterData {
    const general = find(node, "GenericUserParam");
    return {
        version: numberOf(general, "UpdVersion"),
        allowedTanMethodIds: textsOf(general, "AllowedSecurityMethod", "OTP", "Option"),
        accounts: findAll(node, "AcctInfo").map(parseAccount),
    };
}

/** Find an element anywhere below a node. */
function search(node: XmlNode | undefined, name: string): XmlNode | undefined {
    const children = childrenOf(node);
    const match = children.find(([child]) => child === name);
    if (match) return match[1];
    for (const [, child] of children) {
        const result = search(child, name);
        if (result !== undefined) return result;
    }
    return undefined;
}

/**
 * @throws If it is no FinTS 4.1 message.
 */
export function parseResponse(xml: string): FinTS4Response {
    const message = parseXml(xml).RespMsg;
    const header = find(message, "RespMsgHeader");
    const body = find(message, "RespMsgBody");
    if (header === undefined || body === undefined) {
        const isEncrypted = has(message, "EncryptedData");
        throw new Error(isEncrypted ? "Encrypted messages are not supported." : "The answer is no FinTS 4.1 message.");
    }
    const [, content] = childrenOf(body).find(([name]) => name.endsWith("Resp")) ?? [];
    const lists = findAll(content, "ResponseList");
    const orders = lists.flatMap((list) => findAll(list, "Response").map(parseOrderResponse));
    // After an approval of the login, the parameters may be part of the answer to the approval.
    const bankParameters = search(content, "BankParamData");
    const userParameters = search(content, "UserParamData");
    return {
        bankReference: textOf(header, "BankRef"),
        messageNumber: numberOf(header, "MsgNo"),
        returnValues: [
            ...parseReturnValues(content, "MsgTotalState", "MsgRespState"),
            ...lists.flatMap((list) => parseReturnValues(list, "ReqListTotalState", "ReqListRespState")),
            ...orders.flatMap(({ returnValues }) => returnValues),
        ],
        orders,
        tanRequests: findAll(body, "MessengerSig", "OneTimePasswordReply", "TANRequest").map(parseTanRequest),
        isTerminated: has(content, "TermSession"),
        bankParameters: bankParameters === undefined ? undefined : parseBankParameters(bankParameters),
        userParameters: userParameters === undefined ? undefined : parseUserParameters(userParameters),
        bankMessages: findAll(content, "InitResp", "BankMessage").map((node) => ({
            subject: textOf(node, "Subject") ?? "",
            text: textOf(node, "PlainTextMessage") ?? "",
        })),
    };
}
