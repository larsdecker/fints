import { Parse } from "../parse";
import { SegmentClass } from "./segment";

export class HIUPAProps {
    public segNo: number;
    public userId: string;
    public updVersion: number;
}

/**
 * HIUPA (Userparameter allgemein)
 * Section E.1
 */
export class HIUPA extends SegmentClass(HIUPAProps) {
    public type = "HIUPA";

    protected serialize(): string[][] {
        throw new Error("Not implemented.");
    }

    protected deserialize(input: string[][]) {
        const [[userId], [updVersion]] = input;
        this.userId = userId;
        this.updVersion = Parse.num(updVersion);
    }
}
