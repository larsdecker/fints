import { Parse } from "../parse";
import { SegmentClass } from "./segment";

export class HIVPPSProps {
    public segNo: number;
    public noticeStructured: boolean;
    public reportFormats: string[];
    /**
     * The orders which must be checked, e.g. "HKCCS".
     */
    public orders: string[];
}

/**
 * HIVPPS (Namensabgleich Prüfauftrag Parameter)
 * Verification of Payee, section C.10.7.1.1
 */
export class HIVPPS extends SegmentClass(HIVPPSProps) {
    public type = "HIVPPS";

    protected serialize(): string[][] {
        throw new Error("Not implemented.");
    }

    protected deserialize(input: string[][]) {
        const [, , , parameters = []] = input;
        const [, noticeStructured, , , , ...rest] = parameters;
        this.noticeStructured = Parse.bool(noticeStructured);
        const isOrder = (value: string) => /^HK[A-Z]{3}$/.test(value);
        this.orders = rest.filter(isOrder);
        this.reportFormats = rest
            .filter((value) => !isOrder(value))
            .flatMap((value) => value.split(";"))
            .map((value) => value.trim())
            .filter((value) => !!value);
    }
}
