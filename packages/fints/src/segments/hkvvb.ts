import { Format } from "../format";
import { SegmentClass } from "./segment";
import { LANG_DE, PRODUCT_NAME, PRODUCT_VERSION } from "../constants";

export class HKVVBProps {
    public segNo: number;
    public lang?: number;
    /**
     * The versions of the parameters known to the client. The bank sends its current ones if they differ.
     */
    public bpdVersion?: number;
    public updVersion?: number;
    protected productId: string;
}

/**
 * HKVVB (Verarbeitungsvorbereitung)
 * Section C.3.1.3
 */
export class HKVVB extends SegmentClass(HKVVBProps) {
    public type = "HKVVB";

    protected defaults() {
        this.version = 3;
        this.lang = LANG_DE;
        this.bpdVersion = 0;
        this.updVersion = 0;
        this.productId = PRODUCT_NAME;
    }

    protected serialize() {
        const { lang, productId, bpdVersion, updVersion } = this;
        return [
            Format.num(bpdVersion),
            Format.num(updVersion),
            Format.num(lang),
            Format.stringEscaped(productId),
            Format.stringEscaped(PRODUCT_VERSION),
        ];
    }

    protected deserialize() {
        throw new Error("Not implemented.");
    }
}
