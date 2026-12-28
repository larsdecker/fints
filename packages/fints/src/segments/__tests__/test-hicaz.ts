import { HICAZ } from "../hicaz";
import { testSegment } from "./utils";

testSegment(
    HICAZ,
    [
        {
            serialized: "HICAZ:5:1:3+++@10@abcdefghij'",
            structured: {
                type: "HICAZ",
                segNo: 5,
                version: 1,
                reference: 3,
                bookedTransactions: "abcdefghij",
                bookedDocuments: ["abcdefghij"],
            },
        },
        {
            serialized: "HICAZ:5:1:3+++@3@a:b:@3@c'd'",
            structured: {
                type: "HICAZ",
                segNo: 5,
                version: 1,
                reference: 3,
                bookedTransactions: "a:b",
                bookedDocuments: ["a:b", "c'd"],
            },
        },
        {
            serialized: "HICAZ:5:1:3++++@10@abcdefghij'",
            structured: {
                type: "HICAZ",
                segNo: 5,
                version: 1,
                reference: 3,
                pendingTransactions: "abcdefghij",
            },
        },
    ],
    "in",
);
