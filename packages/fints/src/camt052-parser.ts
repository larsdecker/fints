import { Statement, Transaction, BatchTransaction, StructuredDescription } from "./types";
import { XMLParser, XMLValidator } from "fast-xml-parser";

const parserOptions = {
    ignoreAttributes: false,
    attributeNamePrefix: "@_",
    parseAttributeValue: false,
    parseTagValue: false,
    trimValues: true,
    removeNSPrefix: true,
    isArray: (name: string) => ["Rpt", "Ntry", "Bal", "Ustrd", "NtryDtls", "TxDtls"].includes(name),
};

function getVal(obj: unknown, path: string): unknown {
    const parts = path.split(".");
    let cur: unknown = obj;
    for (const p of parts) {
        if (cur == null || typeof cur !== "object") return undefined;
        cur = (cur as Record<string, unknown>)[p];
    }
    return cur;
}

function getStr(obj: unknown, path: string): string | undefined {
    const v = getVal(obj, path);
    return v == null ? undefined : String(v);
}

function parseDate(dateStr: string | undefined): Date {
    if (!dateStr) return new Date(0);
    const d = new Date(dateStr.trim());
    return isNaN(d.getTime()) ? new Date(0) : d;
}

function parseAmount(amtNode: unknown): { value: number; currency: string } {
    if (amtNode == null) return { value: 0, currency: "EUR" };
    if (typeof amtNode === "object") {
        const obj = amtNode as Record<string, unknown>;
        return {
            value: parseFloat(String(obj["#text"] ?? 0)) || 0,
            currency: String(obj["@_Ccy"] ?? "EUR"),
        };
    }
    return { value: parseFloat(String(amtNode)) || 0, currency: "EUR" };
}

function ensureArray<T>(value: T | T[] | undefined | null): T[] {
    if (value == null) return [];
    return Array.isArray(value) ? value : [value];
}

/**
 * Parse the counterparty and the references of a single `TxDtls` element.
 */
function parseDetails(txDtls: Record<string, unknown> | undefined, isCredit: boolean, fallbackDescription: string) {
    const debtorName =
        getStr(txDtls, "RltdPties.Dbtr.Pty.Nm") || getStr(txDtls, "RltdPties.Dbtr.Nm") || getStr(txDtls, "Dbtr.Nm");
    const creditorName =
        getStr(txDtls, "RltdPties.Cdtr.Pty.Nm") || getStr(txDtls, "RltdPties.Cdtr.Nm") || getStr(txDtls, "Cdtr.Nm");
    const name = (isCredit ? debtorName : creditorName) || "";

    const dbtrIban = getStr(txDtls, "RltdPties.DbtrAcct.Id.IBAN") || getStr(txDtls, "DbtrAcct.Id.IBAN");
    const cdtrIban = getStr(txDtls, "RltdPties.CdtrAcct.Id.IBAN") || getStr(txDtls, "CdtrAcct.Id.IBAN");
    const counterpartyIban = (isCredit ? dbtrIban : cdtrIban) || "";

    const dbtrBic =
        getStr(txDtls, "RltdAgts.DbtrAgt.FinInstnId.BICFI") ||
        getStr(txDtls, "RltdAgts.DbtrAgt.FinInstnId.BIC") ||
        getStr(txDtls, "DbtrAgt.FinInstnId.BICFI") ||
        getStr(txDtls, "DbtrAgt.FinInstnId.BIC");
    const cdtrBic =
        getStr(txDtls, "RltdAgts.CdtrAgt.FinInstnId.BICFI") ||
        getStr(txDtls, "RltdAgts.CdtrAgt.FinInstnId.BIC") ||
        getStr(txDtls, "CdtrAgt.FinInstnId.BICFI") ||
        getStr(txDtls, "CdtrAgt.FinInstnId.BIC");
    const counterpartyBic = (isCredit ? dbtrBic : cdtrBic) || "";

    const rmtInf = getVal(txDtls, "RmtInf") as Record<string, unknown> | undefined;
    const ustrdArr: string[] = rmtInf ? ensureArray(rmtInf.Ustrd as string[]).map(String) : [];
    const ustrd = ustrdArr.join(" ");
    const description = ustrd || fallbackDescription;

    const endToEndId = getStr(txDtls, "Refs.EndToEndId") || "";
    const mandateId = getStr(txDtls, "Refs.MndtId") || "";
    const creditorId =
        getStr(txDtls, "RltdPties.Cdtr.Pty.Id.PrvtId.Othr.Id") ||
        getStr(txDtls, "RltdPties.Cdtr.Id.PrvtId.Othr.Id") ||
        "";

    const descriptionStructured: Partial<StructuredDescription> = {
        name,
        text: description,
        iban: counterpartyIban,
        bic: counterpartyBic,
        primaNota: "",
        reference: {
            raw: description,
            endToEndRef: endToEndId || undefined,
            mandateRef: mandateId || undefined,
            creditorId: creditorId || undefined,
        },
    };

    return { name, description, endToEndId, mandateId, descriptionStructured };
}

/**
 * Parse one of multiple `TxDtls` elements of a batch booking.
 */
function parseBatchTransaction(
    txDtls: Record<string, unknown>,
    entryIsCredit: boolean,
    entryCurrency: string,
): BatchTransaction {
    const indicator = (getStr(txDtls, "CdtDbtInd") || "").trim().toUpperCase();
    const isCredit = indicator ? indicator === "CRDT" : entryIsCredit;
    const { name, description, descriptionStructured } = parseDetails(txDtls, isCredit, "");
    const amtNode = getVal(txDtls, "Amt") ?? getVal(txDtls, "AmtDtls.TxAmt.Amt");
    const { value: amount, currency } =
        amtNode == null ? { value: undefined, currency: entryCurrency } : parseAmount(amtNode);
    return { amount, currency, isCredit, name, description, descriptionStructured };
}

/**
 * Parse a camt.052 document.
 *
 * @throws If the document is not a valid camt.052 document, as an empty result would look like an account
 * without transactions.
 */
export function parseCamt052(xml: string): Statement[] {
    if (!xml?.trim()) return [];

    const validation = XMLValidator.validate(xml);
    if (validation !== true) {
        throw new Error(`Invalid CAMT document: ${validation.err.msg}`);
    }
    const parser = new XMLParser(parserOptions);
    const parsed = parser.parse(xml);
    if (!("Document" in parsed) && !("BkToCstmrAcctRpt" in parsed)) {
        throw new Error("Invalid CAMT document: The root element is missing.");
    }
    const doc = parsed.Document || parsed;
    const report = doc.BkToCstmrAcctRpt || doc;
    const reports: Record<string, unknown>[] = ensureArray(report.Rpt);

    if (reports.length === 0) return [];

    return reports.map((rpt) => {
        const accountIdentification = getStr(rpt, "Acct.Id.IBAN") || getStr(rpt, "Acct.Id.Id") || "";

        const balances: Record<string, unknown>[] = ensureArray(rpt.Bal as Record<string, unknown>[]);
        const openingBal = balances.find((b) => /OPBD|PRCD/.test(getStr(b, "Tp.CdOrPrtry.Cd") || ""));
        const closingBal = balances.find((b) => /CLBD|CLAV/.test(getStr(b, "Tp.CdOrPrtry.Cd") || ""));

        const toBalance = (bal: Record<string, unknown> | undefined) => {
            if (!bal) return undefined;
            const { value, currency } = parseAmount(getVal(bal, "Amt"));
            const dateStr = getStr(bal, "Dt.Dt") || getStr(bal, "Dt.DtTm");
            // The amount itself is unsigned, `CdtDbtInd` is the only indicator for a debit balance.
            const isCredit = (getStr(bal, "CdtDbtInd") || "").trim().toUpperCase() !== "DBIT";
            return { isCredit, date: parseDate(dateStr), currency, value };
        };

        const entries: Record<string, unknown>[] = ensureArray(rpt.Ntry as Record<string, unknown>[]);

        const transactions: Transaction[] = entries.map((ntry) => {
            const { value: amount, currency } = parseAmount(getVal(ntry, "Amt"));
            const cdtDbtInd = (getStr(ntry, "CdtDbtInd") || "").trim().toUpperCase();
            const isCredit = cdtDbtInd === "CRDT";
            const isReversal = (getStr(ntry, "RvslInd") || "").trim().toLowerCase() === "true";

            const date = parseDate(getStr(ntry, "BookgDt.Dt") || getStr(ntry, "BookgDt.DtTm"));
            const valueDate = parseDate(getStr(ntry, "ValDt.Dt") || getStr(ntry, "ValDt.DtTm"));
            const acctSvcrRef = getStr(ntry, "AcctSvcrRef") || "";

            const addtlNtryInf = getStr(ntry, "AddtlNtryInf") || getStr(ntry, "AddtlTxInf") || "";
            const txDtlsList = ensureArray(ntry.NtryDtls as Record<string, unknown>[]).flatMap((ntryDtls) =>
                ensureArray(ntryDtls?.TxDtls as Record<string, unknown>[]),
            );
            const { name, description, endToEndId, mandateId, descriptionStructured } = parseDetails(
                txDtlsList[0],
                isCredit,
                addtlNtryInf,
            );
            const batch: BatchTransaction[] | undefined =
                txDtlsList.length > 1
                    ? txDtlsList.map((txDtls) => parseBatchTransaction(txDtls, isCredit, currency))
                    : undefined;

            return {
                id: acctSvcrRef,
                date,
                valueDate,
                amount,
                isCredit,
                isExpense: !isCredit,
                isReversal,
                currency,
                name,
                description,
                bankReference: description,
                descriptionStructured,
                details: [name, description, endToEndId, mandateId].filter(Boolean).join("\n"),
                ...(batch ? { batch } : {}),
            } as unknown as Transaction;
        });

        return {
            accountIdentification,
            openingBalance: toBalance(openingBal),
            closingBalance: toBalance(closingBal),
            transactions,
        } as unknown as Statement;
    });
}
