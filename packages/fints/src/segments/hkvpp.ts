import { Format } from "../format";
import { SegmentClass } from "./segment";

export class HKVPPProps {
    public segNo: number;
    /**
     * The pain.002 formats as listed by the bank in HIVPPS.
     */
    public reportFormats: string[];
    /**
     * Both are only sent when asking again for a result which was not available yet.
     */
    public pollingId?: string;
    public touchdown?: string;
}

/**
 * HKVPP (Namensabgleich Prüfauftrag)
 * Verification of Payee, section C.10.7.1.1
 */
export class HKVPP extends SegmentClass(HKVPPProps) {
    public type = "HKVPP";

    protected defaults() {
        this.version = 1;
    }

    protected serialize() {
        const { reportFormats, pollingId, touchdown } = this;
        const formats = reportFormats.map((format) => Format.stringEscaped(format));
        if (!touchdown) {
            return [formats];
        }
        return [formats, pollingId ? Format.stringWithLength(pollingId) : "", "", Format.stringEscaped(touchdown)];
    }

    protected deserialize() {
        throw new Error("Not implemented.");
    }
}
