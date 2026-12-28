import { Format } from "../format";
import { SegmentClass } from "./segment";

export class HKVPAProps {
    public segNo: number;
    public vopId: string;
}

/**
 * HKVPA (Namensabgleich Ausführungsauftrag)
 * Verification of Payee, section C.10.7.1.2
 */
export class HKVPA extends SegmentClass(HKVPAProps) {
    public type = "HKVPA";

    protected defaults() {
        this.version = 1;
    }

    protected serialize() {
        return [Format.stringWithLength(this.vopId)];
    }

    protected deserialize() {
        throw new Error("Not implemented.");
    }
}
