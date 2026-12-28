import { toLocalIsoString } from "./dates";
import {
    DirectDebitRequest,
    DirectDebitSubmission,
    SEPAAccount,
    CreditTransferRequest,
    CreditTransferSubmission,
} from "./types";
import { ensureSepaIdentifier, ensureSepaText } from "./sepa-text";
import { unescapeFinTS } from "./utils";

export interface Pain008Message {
    xml: string;
    messageId: string;
    paymentInformationId: string;
    endToEndId: string;
    namespace: string;
}

export interface Pain001Message {
    xml: string;
    messageId: string;
    paymentInformationId: string;
    endToEndId: string;
    namespace: string;
}

const DEFAULT_DIRECT_DEBIT_SEQUENCE = "OOFF";
const DEFAULT_LOCAL_INSTRUMENT = "CORE";
const DEFAULT_CURRENCY = "EUR";
const MAX_AMOUNT = 999999999.99;

function escapeXml(value: string): string {
    return value
        .normalize("NFC")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&apos;");
}

function formatDate(date: Date): string {
    return toLocalIsoString(date).slice(0, 10);
}

function formatDateTime(date: Date): string {
    return toLocalIsoString(date).slice(0, 19);
}

function formatAmount(amount: number): string {
    return amount.toFixed(2);
}

function ensureAmount(amount: number, description: string) {
    if (!(amount > 0)) {
        throw new Error(`${description} must be greater than zero.`);
    }
    if (!(amount <= MAX_AMOUNT)) {
        throw new Error(`${description} must not exceed ${MAX_AMOUNT}.`);
    }
    // Tolerates the inaccuracy of floating point numbers (e.g. 0.1 + 0.2), but never rounds a real fraction of a cent.
    if (Math.abs(amount * 100 - Math.round(amount * 100)) > 1e-4) {
        throw new Error(`${description} must not have more than two decimal places.`);
    }
}

/**
 * Remove the spaces of the printed representation.
 */
function normalizeIban(iban: string): string {
    return iban.replace(/\s/g, "").toUpperCase();
}

function ensureIban(value: string, description: string) {
    ensureText(value, description);
    const iban = normalizeIban(value);
    let remainder = NaN;
    if (/^[A-Z]{2}\d{2}[A-Z\d]{11,30}$/.test(iban) && (!iban.startsWith("DE") || /^DE\d{20}$/.test(iban))) {
        const digits = (iban.slice(4) + iban.slice(0, 4)).replace(/[A-Z]/g, (letter) => String(parseInt(letter, 36)));
        remainder = Array.from(digits).reduce((result, digit) => (result * 10 + Number(digit)) % 97, 0);
    }
    if (remainder !== 1) {
        throw new Error(`${description} is not a valid IBAN.`);
    }
}

function ensureBic(value: string, description: string) {
    if (!/^[A-Z\d]{4}[A-Z]{2}[A-Z\d]{2}([A-Z\d]{3})?$/.test(value)) {
        throw new Error(`${description} is not a valid BIC.`);
    }
}

function ensureDate(value: Date, description: string) {
    if (!(value instanceof Date) || isNaN(value.getTime())) {
        throw new Error(`${description} must be a valid date.`);
    }
}

function ensureText(value: string, description: string) {
    if (!value || value.trim().length === 0) {
        throw new Error(`${description} must be provided.`);
    }
}

/**
 * Check the parts which direct debits and credit transfers have in common.
 */
function ensureOptionalTexts(request: DirectDebitRequest | CreditTransferRequest) {
    ensureSepaText(request.remittanceInformation ?? "", "Remittance information");
    ensureSepaIdentifier(request.endToEndId ?? "", "End-to-end identifier");
    ensureSepaIdentifier(request.messageId ?? "", "Message identifier");
    ensureSepaIdentifier(request.paymentInformationId ?? "", "Payment information identifier");
}

function ensureName(value: string, description: string) {
    ensureText(value, description);
    ensureSepaText(value.trim(), description);
}

function namespaceFromDescriptor(descriptor: string): string {
    const unescaped = unescapeFinTS(descriptor);
    const versionMatch = unescaped.match(/pain\.008\.\d{3}\.\d{2}/);
    if (versionMatch) {
        return `urn:iso:std:iso:20022:tech:xsd:${versionMatch[0]}`;
    }
    return unescaped.replace(/\.xsd$/i, "");
}

function namespaceFromDescriptorPain001(descriptor: string): string {
    const unescaped = unescapeFinTS(descriptor);
    const versionMatch = unescaped.match(/pain\.001\.\d{3}\.\d{2}/);
    if (versionMatch) {
        return `urn:iso:std:iso:20022:tech:xsd:${versionMatch[0]}`;
    }
    return unescaped.replace(/\.xsd$/i, "");
}

export function selectPain001Descriptor(painFormats: string[]): string {
    const preferredVersions = ["pain.001.003.03", "pain.001.001.03", "pain.001.003.02", "pain.001.001.02"];
    for (const version of preferredVersions) {
        const descriptor = painFormats.find((candidate) => candidate.includes(version));
        if (descriptor) {
            return descriptor;
        }
    }
    const fallback = painFormats.find((candidate) => candidate.includes("pain.001"));
    if (fallback) {
        return fallback;
    }
    throw new Error("Bank does not advertise support for pain.001 credit transfer messages.");
}

export function selectPain008Descriptor(painFormats: string[]): string {
    const preferredVersions = ["pain.008.003.02", "pain.008.003.01", "pain.008.002.02", "pain.008.001.02"];
    for (const version of preferredVersions) {
        const descriptor = painFormats.find((candidate) => candidate.includes(version));
        if (descriptor) {
            return descriptor;
        }
    }
    const fallback = painFormats.find((candidate) => candidate.includes("pain.008"));
    if (fallback) {
        return fallback;
    }
    throw new Error("Bank does not advertise support for pain.008 direct debit messages.");
}

/**
 * Check a direct debit before anything is sent to the bank.
 *
 * @throws If a value is missing or invalid.
 */
export function validateDirectDebit(request: DirectDebitRequest, account: SEPAAccount): void {
    ensureIban(account.iban, "Creditor IBAN");
    ensureText(account.bic, "Creditor BIC");
    ensureBic(account.bic, "Creditor BIC");
    ensureName(request.creditorName, "Creditor name");
    ensureText(request.creditorId, "Creditor identifier");
    ensureSepaIdentifier(request.creditorId, "Creditor identifier");
    ensureName(request.debtor?.name, "Debtor name");
    ensureIban(request.debtor?.iban, "Debtor IBAN");
    ensureText(request.mandateId, "Mandate identifier");
    ensureSepaIdentifier(request.mandateId, "Mandate identifier");
    if (request.debtor.bic) {
        ensureBic(request.debtor.bic, "Debtor BIC");
    }
    ensureAmount(request.amount, "Direct debit amount");
    ensureDate(request.mandateSignatureDate, "Mandate signature date");
    ensureDate(request.requestedCollectionDate, "Requested collection date");
    ensureOptionalTexts(request);
}

export function buildPain008(request: DirectDebitRequest, account: SEPAAccount, descriptor: string): Pain008Message {
    validateDirectDebit(request, account);

    const createdAt = request.creationDateTime ? new Date(request.creationDateTime) : new Date();
    const messageId = request.messageId || `DD-${toLocalIsoString(createdAt).replace(/\D/g, "")}`;
    const paymentInformationId = request.paymentInformationId || messageId;
    const endToEndId = request.endToEndId || "NOTPROVIDED";
    const currency = request.currency || DEFAULT_CURRENCY;
    const sequenceType = request.sequenceType || DEFAULT_DIRECT_DEBIT_SEQUENCE;
    const localInstrument = request.localInstrument || DEFAULT_LOCAL_INSTRUMENT;
    const batchBooking = request.batchBooking === true;
    const namespace = namespaceFromDescriptor(descriptor);
    const debtorBic = request.debtor.bic;
    const amount = formatAmount(request.amount);
    const creditorName = request.creditorName.trim();
    const debtorName = request.debtor.name.trim();

    const xmlParts = [
        '<?xml version="1.0" encoding="UTF-8"?>',
        `<Document xmlns="${escapeXml(namespace)}">`,
        "  <CstmrDrctDbtInitn>",
        "    <GrpHdr>",
        `      <MsgId>${escapeXml(messageId)}</MsgId>`,
        `      <CreDtTm>${formatDateTime(createdAt)}</CreDtTm>`,
        "      <NbOfTxs>1</NbOfTxs>",
        `      <CtrlSum>${amount}</CtrlSum>`,
        "      <InitgPty>",
        `        <Nm>${escapeXml(creditorName)}</Nm>`,
        "      </InitgPty>",
        "    </GrpHdr>",
        "    <PmtInf>",
        `      <PmtInfId>${escapeXml(paymentInformationId)}</PmtInfId>`,
        "      <PmtMtd>DD</PmtMtd>",
        `      <BtchBookg>${batchBooking ? "true" : "false"}</BtchBookg>`,
        "      <NbOfTxs>1</NbOfTxs>",
        `      <CtrlSum>${amount}</CtrlSum>`,
        "      <PmtTpInf>",
        "        <SvcLvl>",
        "          <Cd>SEPA</Cd>",
        "        </SvcLvl>",
        "        <LclInstrm>",
        `          <Cd>${escapeXml(localInstrument)}</Cd>`,
        "        </LclInstrm>",
        `        <SeqTp>${escapeXml(sequenceType)}</SeqTp>`,
        "      </PmtTpInf>",
        `      <ReqdColltnDt>${formatDate(request.requestedCollectionDate)}</ReqdColltnDt>`,
        "      <Cdtr>",
        `        <Nm>${escapeXml(creditorName)}</Nm>`,
        "      </Cdtr>",
        "      <CdtrAcct>",
        "        <Id>",
        `          <IBAN>${escapeXml(normalizeIban(account.iban))}</IBAN>`,
        "        </Id>",
        "      </CdtrAcct>",
        "      <CdtrAgt>",
        "        <FinInstnId>",
        `          <BIC>${escapeXml(account.bic)}</BIC>`,
        "        </FinInstnId>",
        "      </CdtrAgt>",
        "      <ChrgBr>SLEV</ChrgBr>",
        "      <CdtrSchmeId>",
        "        <Id>",
        "          <PrvtId>",
        "            <Othr>",
        `              <Id>${escapeXml(request.creditorId)}</Id>`,
        "              <SchmeNm>",
        "                <Prtry>SEPA</Prtry>",
        "              </SchmeNm>",
        "            </Othr>",
        "          </PrvtId>",
        "        </Id>",
        "      </CdtrSchmeId>",
        "      <DrctDbtTxInf>",
        "        <PmtId>",
        `          <EndToEndId>${escapeXml(endToEndId)}</EndToEndId>`,
        "        </PmtId>",
        `        <InstdAmt Ccy="${escapeXml(currency)}">${amount}</InstdAmt>`,
        "        <DrctDbtTx>",
        "          <MndtRltdInf>",
        `            <MndtId>${escapeXml(request.mandateId)}</MndtId>`,
        `            <DtOfSgntr>${formatDate(request.mandateSignatureDate)}</DtOfSgntr>`,
        "          </MndtRltdInf>",
        "        </DrctDbtTx>",
    ];

    if (debtorBic) {
        xmlParts.push(
            "        <DbtrAgt>",
            "          <FinInstnId>",
            `            <BIC>${escapeXml(debtorBic)}</BIC>`,
            "          </FinInstnId>",
            "        </DbtrAgt>",
        );
    }

    xmlParts.push(
        "        <Dbtr>",
        `          <Nm>${escapeXml(debtorName)}</Nm>`,
        "        </Dbtr>",
        "        <DbtrAcct>",
        "          <Id>",
        `            <IBAN>${escapeXml(normalizeIban(request.debtor.iban))}</IBAN>`,
        "          </Id>",
        "        </DbtrAcct>",
    );

    if (request.purposeCode) {
        xmlParts.push("        <Purp>", `          <Cd>${escapeXml(request.purposeCode)}</Cd>`, "        </Purp>");
    }

    if (request.remittanceInformation) {
        xmlParts.push(
            "        <RmtInf>",
            `          <Ustrd>${escapeXml(request.remittanceInformation)}</Ustrd>`,
            "        </RmtInf>",
        );
    }

    xmlParts.push("      </DrctDbtTxInf>", "    </PmtInf>", "  </CstmrDrctDbtInitn>", "</Document>");

    const xml = xmlParts.join(" ");

    return {
        xml,
        messageId,
        paymentInformationId,
        endToEndId,
        namespace,
    };
}

/**
 * Check a credit transfer before anything is sent to the bank.
 *
 * @throws If a value is missing or invalid.
 */
export function validateCreditTransfer(request: CreditTransferRequest, account: SEPAAccount): void {
    ensureIban(account.iban, "Debtor IBAN");
    ensureText(account.bic, "Debtor BIC");
    ensureBic(account.bic, "Debtor BIC");
    ensureName(request.debtorName, "Debtor name");
    ensureName(request.creditor?.name, "Creditor name");
    ensureIban(request.creditor?.iban, "Creditor IBAN");
    if (request.creditor.bic) {
        ensureBic(request.creditor.bic, "Creditor BIC");
    }
    ensureAmount(request.amount, "Credit transfer amount");
    ensureOptionalTexts(request);
    if (request.executionDate) {
        ensureDate(request.executionDate, "Requested execution date");
    }
}

export function buildPain001(request: CreditTransferRequest, account: SEPAAccount, descriptor: string): Pain001Message {
    validateCreditTransfer(request, account);

    const createdAt = request.creationDateTime ? new Date(request.creationDateTime) : new Date();
    const executionDate = request.executionDate ? new Date(request.executionDate) : new Date();
    ensureDate(executionDate, "Requested execution date");

    const messageId = request.messageId || `CT-${toLocalIsoString(createdAt).replace(/\D/g, "")}`;
    const paymentInformationId = request.paymentInformationId || messageId;
    const endToEndId = request.endToEndId || "NOTPROVIDED";
    const currency = request.currency || DEFAULT_CURRENCY;
    const batchBooking = request.batchBooking === true;
    const namespace = namespaceFromDescriptorPain001(descriptor);
    const creditorBic = request.creditor.bic;
    const amount = formatAmount(request.amount);
    const debtorName = request.debtorName.trim();
    const creditorName = request.creditor.name.trim();

    const xmlParts = [
        '<?xml version="1.0" encoding="UTF-8"?>',
        `<Document xmlns="${escapeXml(namespace)}">`,
        "  <CstmrCdtTrfInitn>",
        "    <GrpHdr>",
        `      <MsgId>${escapeXml(messageId)}</MsgId>`,
        `      <CreDtTm>${formatDateTime(createdAt)}</CreDtTm>`,
        "      <NbOfTxs>1</NbOfTxs>",
        `      <CtrlSum>${amount}</CtrlSum>`,
        "      <InitgPty>",
        `        <Nm>${escapeXml(debtorName)}</Nm>`,
        "      </InitgPty>",
        "    </GrpHdr>",
        "    <PmtInf>",
        `      <PmtInfId>${escapeXml(paymentInformationId)}</PmtInfId>`,
        "      <PmtMtd>TRF</PmtMtd>",
        `      <BtchBookg>${batchBooking ? "true" : "false"}</BtchBookg>`,
        "      <NbOfTxs>1</NbOfTxs>",
        `      <CtrlSum>${amount}</CtrlSum>`,
        "      <PmtTpInf>",
        "        <SvcLvl>",
        "          <Cd>SEPA</Cd>",
        "        </SvcLvl>",
        "      </PmtTpInf>",
        `      <ReqdExctnDt>${formatDate(executionDate)}</ReqdExctnDt>`,
        "      <Dbtr>",
        `        <Nm>${escapeXml(debtorName)}</Nm>`,
        "      </Dbtr>",
        "      <DbtrAcct>",
        "        <Id>",
        `          <IBAN>${escapeXml(normalizeIban(account.iban))}</IBAN>`,
        "        </Id>",
        "      </DbtrAcct>",
        "      <DbtrAgt>",
        "        <FinInstnId>",
        `          <BIC>${escapeXml(account.bic)}</BIC>`,
        "        </FinInstnId>",
        "      </DbtrAgt>",
        "      <ChrgBr>SLEV</ChrgBr>",
        "      <CdtTrfTxInf>",
        "        <PmtId>",
        `          <EndToEndId>${escapeXml(endToEndId)}</EndToEndId>`,
        "        </PmtId>",
        "        <Amt>",
        `          <InstdAmt Ccy="${escapeXml(currency)}">${amount}</InstdAmt>`,
        "        </Amt>",
    ];

    if (creditorBic) {
        xmlParts.push(
            "        <CdtrAgt>",
            "          <FinInstnId>",
            `            <BIC>${escapeXml(creditorBic)}</BIC>`,
            "          </FinInstnId>",
            "        </CdtrAgt>",
        );
    }

    xmlParts.push(
        "        <Cdtr>",
        `          <Nm>${escapeXml(creditorName)}</Nm>`,
        "        </Cdtr>",
        "        <CdtrAcct>",
        "          <Id>",
        `            <IBAN>${escapeXml(normalizeIban(request.creditor.iban))}</IBAN>`,
        "          </Id>",
        "        </CdtrAcct>",
    );

    if (request.purposeCode) {
        xmlParts.push("        <Purp>", `          <Cd>${escapeXml(request.purposeCode)}</Cd>`, "        </Purp>");
    }

    if (request.remittanceInformation) {
        xmlParts.push(
            "        <RmtInf>",
            `          <Ustrd>${escapeXml(request.remittanceInformation)}</Ustrd>`,
            "        </RmtInf>",
        );
    }

    xmlParts.push("      </CdtTrfTxInf>", "    </PmtInf>", "  </CstmrCdtTrfInitn>", "</Document>");

    const xml = xmlParts.join(" ");

    return {
        xml,
        messageId,
        paymentInformationId,
        endToEndId,
        namespace,
    };
}

export function buildDirectDebitSubmission(
    request: DirectDebitRequest,
    account: SEPAAccount,
    descriptor: string,
): DirectDebitSubmission {
    const { xml, messageId, paymentInformationId, endToEndId } = buildPain008(request, account, descriptor);
    return {
        taskId: undefined,
        messageId,
        paymentInformationId,
        endToEndId,
        painDescriptor: descriptor,
        xml,
    };
}

export function buildCreditTransferSubmission(
    request: CreditTransferRequest,
    account: SEPAAccount,
    descriptor: string,
): CreditTransferSubmission {
    const { xml, messageId, paymentInformationId, endToEndId } = buildPain001(request, account, descriptor);
    return {
        taskId: undefined,
        messageId,
        paymentInformationId,
        endToEndId,
        painDescriptor: descriptor,
        xml,
    };
}
