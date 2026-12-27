import { HISAL } from "../hisal";
import { testSegment } from "./utils";

const accountNumber = "01234";
const blz = "12345678";
const bookedBalance = 2024.75;
const pendingBalance = 23.02;
const creditLimit = 100;
const availableBalance = 2124.75;

testSegment(
    HISAL,
    [
        {
            serialized:
                "HISAL:5:5:3+01234::280:" +
                "12345678+Giro-Plus+" +
                "EUR+C:2024,75:EUR:20190118+C:23,02:EUR:20190118+100," +
                ":EUR+2124,75:EUR'HNSHA:6:2+9909961'",
            structured: {
                type: "HISAL",
                segNo: 5,
                version: 5,
                reference: 3,
                account: { accountNumber, blz, iban: null, bic: null, subAccount: "" },
                productName: "Giro-Plus",
                currency: "EUR",
                bookedBalance,
                pendingBalance,
                creditLimit,
                availableBalance,
            },
        },
    ],
    "in",
);

describe("HISAL version 7", () => {
    const iban = "DE02120300000000202051";

    test("reads the international account", () => {
        const segment = new HISAL(
            `HISAL:5:7:3+${iban}:COBADEFFXXX:01234::280:12345678+Giro-Plus+EUR+C:2024,75:EUR:20190118+` +
                "C:23,02:EUR:20190118+100,:EUR+2124,75:EUR'",
        );
        expect(segment.account).toEqual({ iban, bic: "COBADEFFXXX", accountNumber: "01234", subAccount: "", blz });
        expect(segment.bookedBalance).toBe(bookedBalance);
        expect(segment.availableBalance).toBe(availableBalance);
    });

    test("accepts an account with only an IBAN and omitted optional groups", () => {
        const segment = new HISAL(`HISAL:5:7:3+${iban}+Giro-Plus+EUR+C:2024,75:EUR:20190118'`);
        expect(segment.account.iban).toBe(iban);
        expect(segment.bookedBalance).toBe(bookedBalance);
        expect(segment.availableBalance).toBeUndefined();
    });

    test("accepts the national account format", () => {
        const segment = new HISAL("HISAL:5:7:3+01234::280:12345678+Giro-Plus+EUR+C:2024,75:EUR:20190118'");
        expect(segment.account).toEqual({ iban: null, bic: null, accountNumber, subAccount: "", blz });
    });

    test("accepts the international account format without an IBAN", () => {
        const segment = new HISAL("HISAL:5:7:3+::01234::280:12345678+Giro-Plus+EUR+C:2024,75:EUR:20190118'");
        expect(segment.account).toEqual({ iban: null, bic: null, accountNumber, subAccount: "", blz });
    });
});

describe("HISAL debit mark", () => {
    const parse = (booked: string, pending: string) =>
        new HISAL(
            `HISAL:5:6:3+01234::280:12345678+Giro-Plus+EUR+${booked}:EUR:20190118+${pending}:EUR:20190118+100,:EUR'`,
        );

    test("reports debit balances as negative", () => {
        const segment = parse("D:2024,75", "D:23,02");
        expect(segment.bookedBalance).toBe(-2024.75);
        expect(segment.pendingBalance).toBe(-23.02);
        expect(segment.creditLimit).toBe(100);
    });

    test("evaluates the mark of each balance separately", () => {
        const segment = parse("D:2024,75", "C:23,02");
        expect(segment.bookedBalance).toBe(-2024.75);
        expect(segment.pendingBalance).toBe(23.02);
    });

    test("does not report a negative zero", () => {
        expect(parse("D:0,", "C:0,").bookedBalance).toBe(0);
    });
});

describe("HISAL without a booked balance", () => {
    const start = "HISAL:5:7:3+DE02120300000000202051+Giro-Plus";

    test.each([
        ["the segment ends before the booked balance", `${start}+EUR'`],
        ["the segment ends before the currency", `${start}'`],
        ["the booked balance is empty", `${start}+EUR+'`],
        ["the amount is empty", `${start}+EUR+C::EUR:20190118'`],
    ])("does not fail or report zero if %s", (_, serialized) => {
        const segment = new HISAL(serialized);
        expect(segment.account.iban).toBe("DE02120300000000202051");
        expect(segment.bookedBalance).toBeUndefined();
        expect(segment.pendingBalance).toBeUndefined();
    });

    test("still reads the following balances", () => {
        const segment = new HISAL(`${start}+EUR++D:23,02:EUR:20190118+:EUR+0,:EUR'`);
        expect(segment.bookedBalance).toBeUndefined();
        expect(segment.pendingBalance).toBe(-23.02);
        expect(segment.creditLimit).toBeUndefined();
        expect(segment.availableBalance).toBe(0);
    });
});
