import { hashTransaction } from "./mt940-id";
import { BalanceInfo, Statement, Transaction } from "./types";

interface Field {
    tag: string;
    lines: string[];
}

/**
 * The fields of MT940 and MT942. Other lines starting with a colon belong to the text of the previous field.
 */
const FIELD_PATTERN = /^:(13D?|20|21|25P?|28C?|34F|60[FM]|61|62[FM]|64|65|86|90[CD]):/;
const BALANCE_PATTERN = /^([CD])(\d{6}|0)([A-Z]{3})(\d+(?:[.,]\d*)?)/;
const TRANSACTION_PATTERN =
    /^\s*(\d{2})(\d{2})(\d{2})(?:(\d{2})(\d{2}))?(RC|RD|C|D)([A-Z])?(\d+(?:[.,]\d*)?)([A-Z0-9]{4})?(.*)$/;

/**
 * Split the content into fields. A field may span multiple lines.
 */
function splitFields(content: string): Field[] {
    const fields: Field[] = [];
    const lines = content.split(/\r\n|\r|\n/);
    let field: Field | undefined;
    for (const line of lines) {
        const match = FIELD_PATTERN.exec(line);
        if (match) {
            field = { tag: match[1], lines: [line.slice(match[0].length)] };
            fields.push(field);
        } else if (field) {
            field.lines.push(line);
        } else if (!/^[\s-]*$/.test(line)) {
            throw new Error("Invalid MT940 document: It does not start with a field.");
        }
    }
    // Every message ends with a line consisting of a dash. Elsewhere such a line belongs to the text.
    fields.forEach(({ lines }, index) => {
        const next = fields[index + 1];
        if (next && next.tag !== "20") {
            return;
        }
        while (lines.length > 1 && /^(\s*|-)$/.test(lines[lines.length - 1])) {
            lines.pop();
        }
    });
    return fields;
}

function fullYear(year: string): number {
    return Number(year) > 80 ? 1900 + Number(year) : 2000 + Number(year);
}

function parseAmount(amount: string): number {
    return parseFloat(amount.replace(",", "."));
}

function parseBalance(content: string): BalanceInfo | undefined {
    const match = BALANCE_PATTERN.exec(content);
    if (!match) {
        return undefined;
    }
    const [, mark, date, currency, amount] = match;
    const [year, month, day] = [date.slice(0, 2), date.slice(2, 4), date.slice(4)];
    return {
        isCredit: mark === "C",
        // Zero if there is no earlier statement.
        date: Number(date) === 0 ? "" : `${fullYear(year)}-${month}-${day}`,
        currency,
        value: parseAmount(amount),
    };
}

/**
 * Identifies a transaction. Calculated exactly like by mt940-js, which was used up to version 0.17, including the values
 * it determined wrongly. Applications may have stored the ids to recognize transactions they already know.
 */
function transactionId(match: RegExpExecArray, currency: string): string {
    const [, year, month, day, entryMonth, entryDay, mark, fundsCode, amount, code, references] = match;
    const [customerReference] = /^[^/]{0,16}/.exec(references);
    const bankReference = /^\/\/([A-Z0-9]{16})/.exec(references.slice(customerReference.length))?.[1];
    return hashTransaction(
        JSON.stringify({
            id: "",
            code,
            fundsCode: fundsCode ?? "",
            isCredit: mark.includes("C"),
            isExpense: !["N653", "N654", "N060"].includes(code),
            currency,
            description: "",
            amount: parseAmount(amount),
            valueDate: `${fullYear(year)}-${month}-${day}`,
            entryDate: entryMonth ? `${fullYear(year)}-${entryMonth}-${entryDay}` : "",
            customerReference: customerReference === "NONREF" ? "" : customerReference,
            bankReference: bankReference ?? "",
        }),
    );
}

function parseTransaction(content: string, currency: string): Transaction {
    const match = TRANSACTION_PATTERN.exec(content);
    if (!match) {
        // Must not be skipped, as the statement would be incomplete without any notice.
        throw new Error(`Invalid MT940 document: The transaction "${content}" can not be parsed.`);
    }
    const [, year, month, day, entryMonth, entryDay, mark, fundsCode, amount, code, references] = match;
    // The entry date has no year. It can be in the year before or after the one of the value date.
    const monthsBetween = entryMonth ? Number(entryMonth) - Number(month) : 0;
    const entryYear = fullYear(year) + (monthsBetween > 6 ? -1 : monthsBetween < -6 ? 1 : 0);
    // The reversal of a credit is a debit and vice versa.
    const isCredit = mark === "C" || mark === "RD";
    const separator = references.indexOf("//");
    const customerReference = (separator < 0 ? references : references.slice(0, separator)).trim();
    const bankReference = separator < 0 ? "" : references.slice(separator + 2).trim();
    return {
        id: transactionId(match, currency),
        code: code ?? "",
        fundsCode: fundsCode ?? "",
        isCredit,
        isExpense: !isCredit,
        isReversal: mark.length > 1,
        currency,
        description: "",
        amount: parseAmount(amount),
        valueDate: `${fullYear(year)}-${month}-${day}`,
        entryDate: entryMonth ? `${entryYear}-${entryMonth}-${entryDay}` : "",
        customerReference: customerReference === "NONREF" ? "" : customerReference,
        bankReference: bankReference === "NONREF" ? "" : bankReference,
    };
}

/**
 * Parse account statements in the SWIFT format MT940, including the variant MT942 for transactions not booked yet.
 * See "FinTS Messages - Finanzdatenformate", chapters C.8 and C.9.
 *
 * @throws If the content is no MT940 document or contains a transaction which can not be parsed.
 */
export function parseMt940(content: string): Statement[] {
    const statements: Statement[] = [];
    let statement: Statement | undefined;
    // The transaction the next field 86 belongs to. Without one it describes the statement as a whole.
    let transaction: Transaction | undefined;
    for (const { tag, lines } of splitFields(content)) {
        if (tag === "20" || !statement) {
            statement = { transactions: [] };
            statements.push(statement);
            transaction = undefined;
        }
        const [line] = lines;
        switch (tag) {
            case "20":
                statement.referenceNumber = line;
                break;
            case "21":
                statement.relatedReferenceNumber = line;
                break;
            case "25":
            case "25P":
                statement.accountId = line;
                break;
            case "28":
            case "28C":
                statement.number = line.split("/")[0];
                break;
            case "60F":
            case "60M":
                statement.openingBalance = parseBalance(line);
                break;
            case "61":
                transaction = parseTransaction(line, statement.openingBalance?.currency ?? "");
                statement.transactions.push(transaction);
                break;
            case "62F":
            case "62M":
                statement.closingBalance = parseBalance(line);
                transaction = undefined;
                break;
            case "64":
                statement.closingAvailableBalance = parseBalance(line);
                transaction = undefined;
                break;
            case "65":
                statement.forwardAvailableBalance = parseBalance(line);
                transaction = undefined;
                break;
            case "86": {
                const text = lines.join("").replace(/ +/g, " ").trim();
                if (transaction) {
                    transaction.description = text;
                    transaction = undefined;
                } else {
                    statement.additionalInformation = text;
                }
                break;
            }
        }
    }
    return statements;
}
