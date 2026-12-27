import { SegmentClass } from "./segment";

export class HITABSProps {
    public segNo: number;
}

/**
 * HITABS (Parameters for querying the TAN media)
 */
export class HITABS extends SegmentClass(HITABSProps) {
    public type = "HITABS";

    protected serialize(): string[][] {
        throw new Error("Not implemented.");
    }

    protected deserialize(): void {
        return;
    }
}
