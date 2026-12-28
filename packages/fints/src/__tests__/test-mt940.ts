import { createHash } from "crypto";
import { hashTransaction } from "../mt940-id";
import { parseMt940 } from "../mt940";

const statement = (lines: string[], opening = "C261201EUR100,00") =>
    [":20:STARTUMS", ":25:12030000/202051", ":28C:5/1", `:60F:${opening}`, ...lines, ""].join("\r\n");
const closing = ":62F:C261231EUR90,00";
const parseTransaction = (line: string) => parseMt940(statement([`:61:${line}`, closing, "-"]))[0].transactions[0];

describe("parseMt940()", () => {
    test("parses the example of the specification", () => {
        // FinTS Messages - Finanzdatenformate 2014-01-20, chapter C.8.1
        const [result, ...others] = parseMt940(
            [
                ":20:1234567",
                ":21:9876543210",
                ":25:10020030/1234567",
                ":28C:5/1",
                ":60F:C011101EUR2187,95",
                ":61:0111011102DR800,NSTONONREF//55555",
                "/OCMT/EUR409,03/",
                ":86:008?00DAUERAUFTRAG?100599?20Miete Nov",
                "ember?3010020030?31234567",
                "?32MUELLER?34339",
                ":61:0111021102CR3000,NTRFNONREF//55555",
                "/OCMT/EUR1533,88/",
                ":86:051?00UEBERWEISUNG?100599?20Gehalt Ok",
                "tober",
                "?21Firma Mustermann GmbH?3050060400?31084",
                "7564700?32MUELLER?34339",
                ":62F:C011131EUR4387,95",
                "-",
            ].join("\r\n"),
        );
        expect(others).toEqual([]);
        expect(result).toMatchObject({
            referenceNumber: "1234567",
            relatedReferenceNumber: "9876543210",
            accountId: "10020030/1234567",
            number: "5",
            openingBalance: { isCredit: true, date: "2001-11-01", currency: "EUR", value: 2187.95 },
            closingBalance: { isCredit: true, date: "2001-11-31", currency: "EUR", value: 4387.95 },
        });
        const common = { currency: "EUR", fundsCode: "R", customerReference: "", bankReference: "55555" };
        expect(result.transactions).toMatchObject([
            {
                ...common,
                code: "NSTO",
                isCredit: false,
                amount: 800,
                valueDate: "2001-11-01",
                entryDate: "2001-11-02",
                description: "008?00DAUERAUFTRAG?100599?20Miete November?3010020030?31234567?32MUELLER?34339",
            },
            { ...common, code: "NTRF", isCredit: true, amount: 3000 },
        ]);
    });

    test.each([
        ["C", true, false],
        ["D", false, false],
        ["RC", false, true],
        ["RD", true, true],
    ])("the mark %s results in isCredit = %s", (mark, isCredit, isReversal) => {
        expect(parseTransaction(`2612011201${mark}1,50NTRFNONREF`)).toMatchObject({
            isCredit,
            isReversal,
            isExpense: !isCredit,
            amount: 1.5,
        });
    });

    test.each([
        ["2601021231", "2026-01-02", "2025-12-31"],
        ["2512310102", "2025-12-31", "2026-01-02"],
        ["2606300701", "2026-06-30", "2026-07-01"],
        ["260630", "2026-06-30", ""],
    ])("determines the dates of %s", (dates, valueDate, entryDate) => {
        expect(parseTransaction(`${dates}C1,00NTRFNONREF`)).toMatchObject({ valueDate, entryDate });
    });

    test.each([
        ["NONREF", "", ""],
        ["NONREF//NONREF", "", ""],
        ["REF123//ABC12345", "REF123", "ABC12345"],
        ["RE/2026/1//ABCDEFGHIJKLMNOP", "RE/2026/1", "ABCDEFGHIJKLMNOP"],
        ["//A-1", "", "A-1"],
    ])("parses the references %s", (references, customerReference, bankReference) => {
        expect(parseTransaction(`261201C1,00NTRF${references}`)).toMatchObject({ customerReference, bankReference });
    });

    test("does not mix up the description of a transaction and the one of the statement", () => {
        const [result] = parseMt940(
            statement([":61:261201C1,00NTRFNONREF", closing, ":64:C261231EUR80,00", ":86:Hinweis", "der Bank", "-"]),
        );
        expect(result.transactions[0].description).toBe("");
        expect(result.additionalInformation).toBe("Hinweisder Bank");
        expect(result.closingAvailableBalance.value).toBe(80);
    });

    test("keeps lines which only look like a field or the end of the message", () => {
        const [first, second] = parseMt940(
            statement([":61:261201C1,00NTRFNONREF", ":86:166?20Termin", ":12:30 Uhr", "-", "Raum 1", closing, "-"]) +
                statement([":61:261201C2,00NTRFNONREF", ":86:166?20Ende", "-", ""]),
        );
        expect(first.transactions[0].description).toBe("166?20Termin:12:30 Uhr-Raum 1");
        expect(second.transactions[0].description).toBe("166?20Ende");
    });

    test("ignores the additional fields of MT942", () => {
        const [result] = parseMt940(
            [":20:X", ":25:1/2", ":28C:0", ":34F:EUR0,", ":13D:2612011200+0100", ":61:261201D1,00NTRFNONREF"]
                .concat([":86:166?20Text", ":90D:1EUR1,00", ":90C:0EUR0,00", "-"])
                .join("\r\n"),
        );
        expect(result.transactions).toMatchObject([{ description: "166?20Text", amount: 1 }]);
    });

    test.each(["\r\n", "\n", "\r"])("supports the line break %j", (lineBreak) => {
        const content = statement([":61:261201C1,00NTRFNONREF", ":86:166?20A", "B", closing, "-"]);
        const [{ transactions }] = parseMt940(content.replace(/\r\n/g, lineBreak));
        expect(transactions).toMatchObject([{ description: "166?20AB" }]);
    });

    test("does not lose transactions if the reference of the statement is missing", () => {
        const content = statement([":61:261201C1,00NTRFNONREF", closing, "-"]).replace(":20:STARTUMS\r\n", "");
        expect(parseMt940(content)[0].transactions).toHaveLength(1);
    });

    test.each(["C0EUR0,00", "C000000EUR0,"])("supports the opening balance %s of the first statement", (opening) => {
        const [{ openingBalance }] = parseMt940(statement([closing], opening));
        expect(openingBalance).toEqual({ isCredit: true, date: "", currency: "EUR", value: 0 });
    });

    test.each(["", "\r\n", "-\r\n"])("returns nothing for the empty document %j", (content) => {
        expect(parseMt940(content)).toEqual([]);
    });

    test("reports invalid documents instead of returning incomplete statements", () => {
        expect(() => parseMt940("<html>Wartung</html>")).toThrow("does not start with a field");
        expect(() => parseTransaction("261201X1,00NTRFNONREF")).toThrow('"261201X1,00NTRFNONREF" can not be parsed');
    });

    test("the ids are the same as the ones of mt940-js", () => {
        // Determined with mt940-js 1.0.0
        expect(parseTransaction("2601021231C1,00NTRFREF//ABCDEFGHIJKLMNOP").id).toBe(
            "584bb199420d171210d02cd49a13b667",
        );
        expect(parseTransaction("261201RC1,00NTRFRE/1//ABC").id).toBe("57c43e9bfb26b093b5067d529e2d4c5a");
        expect(parseTransaction("2612011201DR800,N060NONREF").id).toBe("52cd4386dc9aa36e9c7e5bcdce9bd30d");
    });
});

test("hashTransaction() equals MD5 for inputs shorter than a block", () => {
    for (let length = 0; length < 64; length++) {
        const input = Array.from({ length }, (_, i) => String.fromCharCode((i * 37 + length) % 256)).join("");
        expect(hashTransaction(input)).toBe(createHash("md5").update(input, "latin1").digest("hex"));
    }
});
