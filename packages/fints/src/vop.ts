import { XMLParser, XMLValidator } from "fast-xml-parser";
import { HIVPP, VopSingleResult } from "./segments/hivpp";
import { decodeXml } from "./utils";

/**
 * The result of comparing the name of the payee with the holder of the account (Verification of Payee).
 */
export interface VopResult {
    /**
     * - `match`: The name belongs to the IBAN.
     * - `closeMatch`: The name is similar, see `suggestedName`.
     * - `noMatch`: The name does not belong to the IBAN.
     * - `notApplicable`: The check was not possible or the bank did not provide a readable result.
     */
    result: "match" | "closeMatch" | "noMatch" | "notApplicable";
    /**
     * The name of the account holder in case of a close match.
     */
    suggestedName?: string;
    /**
     * Why the check was not possible.
     */
    reason?: string;
    /**
     * The bank's explanation of the consequences. It must be shown before the user confirms the transfer.
     */
    notice?: string;
    /**
     * Whether `notice` contains simple HTML tags (br, p, b, i, u, ul, ol, li, a). It is plain text otherwise.
     */
    isNoticeHtml: boolean;
}

type Node = Record<string, any>;

interface Report {
    codes: string[];
    suggestedName?: string;
    reason?: string;
}

const parser = new XMLParser({
    parseTagValue: false,
    // A name can be split into two lines right before or after a space.
    trimValues: false,
    removeNSPrefix: true,
    htmlEntities: true,
    isArray: (name) => ["OrgnlPmtInfAndSts", "TxInfAndSts", "NbOfTxsPerSts", "StsRsnInf", "AddtlInf"].includes(name),
});

function text(value: unknown): string | undefined {
    return typeof value === "string" ? value.trim() || undefined : undefined;
}

function parseReport(xml: string): Report {
    const report: Node | undefined = parser.parse(xml)?.Document?.CstmrPmtStsRpt;
    const group: Node = report?.OrgnlGrpInfAndSts || {};
    const payments: Node[] = (report?.OrgnlPmtInfAndSts || []).filter((payment: unknown) => !!payment);
    const transactions: Node[] = payments.flatMap((payment) => payment.TxInfAndSts || []);
    const counted = [group, ...payments]
        .flatMap((node) => node.NbOfTxsPerSts || [])
        .filter((count: Node) => Number(count.DtldNbOfTxs) > 0)
        .map((count: Node) => count.DtldSts);
    const codes = [
        group.GrpSts,
        ...payments.map((payment) => payment.PmtInfSts),
        ...counted,
        ...transactions.map((transaction) => transaction.TxSts),
    ];
    const reasons: Node[] = transactions.flatMap((transaction) => transaction.StsRsnInf || []);
    const [name, continuation] = reasons.flatMap((reason): string[] => reason.AddtlInf || []);
    return {
        codes: codes.map(text).filter((code) => !!code),
        // The second line of a long name starts with a quotation mark.
        suggestedName: text(continuation?.startsWith("“") ? name + continuation.slice(1) : name),
        reason: reasons.map((reason) => text(reason.Rsn?.Cd) ?? text(reason.Rsn?.Prtry)).find((code) => !!code),
    };
}

/**
 * Anything but an unambiguous match is reported as a deviation, so that the user has to decide.
 */
function interpret(codes: string[]): VopResult["result"] {
    if (codes.length > 0 && codes.every((code) => code === "RCVC")) {
        return "match";
    }
    // RVCM summarizes that at least one transaction deviates.
    if (codes.some((code) => code === "RVNM")) {
        return "noMatch";
    }
    if (codes.includes("RVMC")) {
        return "closeMatch";
    }
    return codes.includes("RVCM") && !codes.includes("RVNA") ? "noMatch" : "notApplicable";
}

/**
 * Collects the result of a check, which the bank may deliver in several responses.
 */
export class VopCheck {
    public vopId?: string;
    public pollingId?: string;
    private reports: Report[] = [];
    private fragment = "";
    private singleResult?: VopSingleResult;
    private notice?: string;

    public add(hivpp: HIVPP): void {
        this.vopId = hivpp.vopId ?? this.vopId;
        this.pollingId = hivpp.pollingId ?? this.pollingId;
        this.notice = hivpp.notice ?? this.notice;
        this.singleResult = hivpp.singleResult ?? this.singleResult;
        if (hivpp.report) {
            // A large report is cut into pieces.
            this.fragment += hivpp.report;
            const xml = decodeXml(this.fragment);
            if (XMLValidator.validate(xml) === true) {
                this.reports.push(parseReport(xml));
                this.fragment = "";
            }
        }
    }

    public getResult(isNoticeHtml: boolean): VopResult {
        const { reports, singleResult, notice } = this;
        const latest = reports[reports.length - 1];
        const isIncomplete = this.fragment.trim() !== "";
        const codes = [...(singleResult ? [singleResult.code] : []), ...(latest?.codes ?? [])];
        const result = isIncomplete ? "notApplicable" : interpret(codes);
        // The last report may only contain the number of transactions per result.
        const find = (key: "suggestedName" | "reason") => reports.map((report) => report[key]).find((value) => !!value);
        return {
            result,
            suggestedName:
                result === "closeMatch" ? (singleResult?.closeMatchName ?? find("suggestedName")) : undefined,
            reason: result === "notApplicable" ? (singleResult?.notApplicableReason ?? find("reason")) : undefined,
            notice,
            isNoticeHtml,
        };
    }
}
