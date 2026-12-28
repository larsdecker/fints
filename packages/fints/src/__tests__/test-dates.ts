import { parseCompactDate, toLocalIsoString } from "../dates";
import { Format } from "../format";

describe("toLocalIsoString()", () => {
    test("uses the local time zone and pads every part", () => {
        expect(toLocalIsoString(new Date(2026, 0, 2, 3, 4, 5, 6))).toBe("2026-01-02T03:04:05.006");
    });

    test("supports timestamps", () => {
        expect(toLocalIsoString(new Date(2026, 0, 2).getTime() as any)).toBe("2026-01-02T00:00:00.000");
    });

    test.each([undefined, null, new Date(NaN), "abc"])("rejects %s", (date) => {
        expect(() => toLocalIsoString(date as any)).toThrow("Invalid time value");
    });
});

describe("parseCompactDate()", () => {
    test.each([
        ["20261228", new Date(2026, 11, 28)],
        ["20240229", new Date(2024, 1, 29)],
        ["99991231", new Date(9999, 11, 31)],
        ["20261228 ", new Date(2026, 11, 28)],
    ])("parses %j", (str, expected) => {
        expect(parseCompactDate(str)).toEqual(expected);
    });

    test.each(["", "abc", "00000000", "20260229", "20261301", "20260100", "2026-12-28", "2026122", "202612281"])(
        "returns an invalid date for %j",
        (str) => {
            expect(parseCompactDate(str).getTime()).toBeNaN();
        },
    );
});

test("Format.date() and Format.time() use the formats of FinTS", () => {
    const date = new Date(2026, 0, 2, 3, 4, 5);
    expect(Format.date(date)).toBe("20260102");
    expect(Format.time(date)).toBe("030405");
});
