import { Parse } from "../parse";
import { SegmentClass } from "./segment";

/**
 * The result for a single transfer, an alternative to the pain.002 report.
 */
export interface VopSingleResult {
    iban: string;
    closeMatchName?: string;
    code: string;
    notApplicableReason?: string;
}

export class HIVPPProps {
    public segNo: number;
    /**
     * Only present once the result is complete.
     */
    public vopId?: string;
    public pollingId?: string;
    /**
     * A pain.002 document or a part of it as binary string.
     */
    public report?: string;
    public singleResult?: VopSingleResult;
    public notice?: string;
    public waitSeconds?: number;
}

/**
 * HIVPP (Namensabgleich Prüfergebnis)
 * Verification of Payee, section C.10.7.1.1
 */
export class HIVPP extends SegmentClass(HIVPPProps) {
    public type = "HIVPP";

    protected serialize(): string[][] {
        throw new Error("Not implemented.");
    }

    protected deserialize(input: string[][]) {
        const [
            [vopId] = [],
            [], // [validUntilDate, validUntilTime]
            [pollingId] = [],
            [], // [reportDescriptor]
            [report] = [],
            [iban, , closeMatchName, , code, notApplicableReason] = [], // [iban, ibanInfo, name, otherId, code, reason]
            [notice] = [],
            [waitSeconds] = [],
        ] = [...input, ...Array.from({ length: 8 }, (): string[] => [])];
        this.vopId = vopId || undefined;
        this.pollingId = pollingId || undefined;
        this.report = report || undefined;
        this.singleResult = code
            ? {
                  iban,
                  closeMatchName: closeMatchName || undefined,
                  code,
                  notApplicableReason: notApplicableReason || undefined,
              }
            : undefined;
        this.notice = notice || undefined;
        this.waitSeconds = waitSeconds ? Parse.num(waitSeconds) : undefined;
    }
}
