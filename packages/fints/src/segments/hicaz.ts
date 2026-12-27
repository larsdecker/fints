import { decodeXml } from "../utils";
import { SegmentClass } from "./segment";

export class HICAZProps {
    public segNo: number;
    /**
     * The first booked document. Use `bookedDocuments` to get all of them.
     */
    public bookedTransactions: string;
    /**
     * All booked documents. Banks usually send one document per booking day.
     */
    public bookedDocuments: string[];
    public pendingTransactions: string;
}

/**
 * HICAZ (CAMT account transactions response)
 */
export class HICAZ extends SegmentClass(HICAZProps) {
    public type = "HICAZ";

    protected serialize(): string[][] {
        throw new Error("Not implemented.");
    }

    protected deserialize(input: string[][]) {
        // HICAZ1 layout: [account, camtDescriptor, bookedTransactions, pendingTransactions?]
        const bookedTransactions = input[2];
        const pendingTransactions = input[3];
        if (bookedTransactions?.[0]) {
            this.bookedDocuments = bookedTransactions.filter((document) => !!document).map(decodeXml);
            this.bookedTransactions = this.bookedDocuments[0];
        }
        if (pendingTransactions?.[0]) {
            this.pendingTransactions = decodeXml(pendingTransactions[0]);
        }
    }
}
