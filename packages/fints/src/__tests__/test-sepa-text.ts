import { buildPain001, validateCreditTransfer, validateDirectDebit } from "../pain";
import { toSepaText } from "../sepa-text";

const account = {
    iban: "DE02120300000000202051",
    bic: "BYLADEM1001",
    accountNumber: "202051",
    subAccount: "",
    blz: "12030000",
};
const transfer = { debtorName: "Max", creditor: { name: "ACME", iban: "DE89370400440532013000" }, amount: 1 };
const debit = {
    creditorName: "ACME",
    creditorId: "DE98ZZZ09999999999",
    debtor: { name: "Max", iban: "DE89370400440532013000" },
    amount: 1,
    mandateId: "M1",
    mandateSignatureDate: new Date(2026, 0, 2),
    requestedCollectionDate: new Date(2026, 1, 2),
};

describe("character set of SEPA orders", () => {
    test("accepts everything German banks have to support", () => {
        const text = "ÄÖÜäöüß & Co. (50%) $*/-?:,'+ 1";
        const request = { ...transfer, debtorName: text, remittanceInformation: text, creditor: transfer.creditor };
        expect(() => validateCreditTransfer(request, account)).not.toThrow();
        expect(() => validateDirectDebit({ ...debit, creditorName: text }, account)).not.toThrow();
    });

    test.each([
        ["Debtor name", { debtorName: "André" }, '"é"'],
        ["Creditor name", { creditor: { ...transfer.creditor, name: "A <b> €" } }, '"<", ">", "€"'],
        ["Remittance information", { remittanceInformation: "Zeile 1\nZeile 2 😀" }, '"\\n", "😀"'],
        ["End-to-end identifier", { endToEndId: "Größe" }, '"ö", "ß"'],
        ["Message identifier", { messageId: "A_1" }, '"_"'],
        ["Payment information identifier", { paymentInformationId: "A&B" }, '"&"'],
    ])("rejects unsupported characters of the transfer: %s", (description, change, characters) => {
        expect(() => validateCreditTransfer({ ...transfer, ...change }, account)).toThrow(
            `${description} contains characters which are not supported by SEPA: ${characters}.`,
        );
    });

    test.each([
        ["Creditor name", { creditorName: "André" }],
        ["Debtor name", { debtor: { ...debit.debtor, name: "André" } }],
        ["Creditor identifier", { creditorId: "DE98ZZZ0999999999Ä" }],
        ["Mandate identifier", { mandateId: "M_1" }],
        ["Remittance information", { remittanceInformation: "A;B" }],
    ])("rejects unsupported characters of the direct debit: %s", (description, change) => {
        expect(() => validateDirectDebit({ ...debit, ...change }, account)).toThrow(`${description} contains`);
    });

    test.each(["/A", "A/", "A//B"])("rejects the slashes of the identifier %s", (endToEndId) => {
        expect(() => validateCreditTransfer({ ...transfer, endToEndId }, account)).toThrow("slash");
        expect(() => validateCreditTransfer({ ...transfer, remittanceInformation: endToEndId }, account)).not.toThrow();
    });

    test("accepts umlauts which are composed of two characters", () => {
        const creditor = { ...transfer.creditor, name: "Mu\u0308ller" };
        const { xml } = buildPain001({ ...transfer, creditor }, account, "pain.001.001.03");
        expect(xml).toContain("<Nm>M\u00fcller</Nm>");
    });
});

describe("toSepaText()", () => {
    test.each([
        ["Café – Zoë", "Cafe - Zoe"],
        ["Łukasz Ørsted ŞİMŞEK Đorđe", "Lukasz Orsted SIMSEK Dorde"],
        [" Rechnung\r\n\t4711\u00a0", "Rechnung 4711"],
        ["„5 €“ … [a_b]; c\\d", "'5 EUR' ... (a-b), c/d"],
        ["Jörg Müller & Söhne", "Jörg Müller & Söhne"],
        ["Mu\u0308ller", "Müller"],
        ["a@b 😀 李", "a.b . ."],
    ])("converts %j", (text, expected) => {
        expect(toSepaText(text)).toBe(expected);
        expect(() => validateCreditTransfer({ ...transfer, remittanceInformation: expected }, account)).not.toThrow();
    });
});
