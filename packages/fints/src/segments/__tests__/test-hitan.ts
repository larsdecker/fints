import { HITAN } from "../hitan";
import { testSegment } from "./utils";

testSegment(
    HITAN,
    [
        {
            serialized:
                "HITAN:5:6:4+4++9BPTSkw1q28BAAD4GXdqn7BCCgQA+Ihre TAN wurde als SMS an die Nummer 123456789 gesendet.'",
            structured: {
                type: "HITAN",
                segNo: 5,
                version: 6,
                process: 4,
                reference: 4,
                transactionHash: "",
                transactionReference: "9BPTSkw1q28BAAD4GXdqn7BCCgQA",
                challengeText: "Ihre TAN wurde als SMS an die Nummer 123456789 gesendet.",
            },
        },
    ],
    "in",
);

describe("HITAN challenge media", () => {
    const media = "\u0000\u0009image/png\u0000\u0003abc";

    test.each([6, 7])("reads the image of version %i", (version) => {
        const segment = new HITAN(`HITAN:5:${version}:4+4++ref+text+@${media.length}@${media}+20260315:120000+Handy'`);
        expect(segment.challengeMediaType).toBe("image/png");
        expect(segment.challengeMedia.toString()).toBe("abc");
    });

    test.each([6, 7])("accepts a missing image followed by further groups in version %i", (version) => {
        const segment = new HITAN(`HITAN:5:${version}:4+4++ref+text++20260315:120000+Handy'`);
        expect(segment.transactionReference).toBe("ref");
        expect(segment.challengeMedia).toHaveLength(0);
    });
});
