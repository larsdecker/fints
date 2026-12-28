import { TransferOutcomeUnknownError } from "../../errors/transfer-outcome-unknown-error";
import { DirectDebitOutcomeUnknownError } from "../../errors/direct-debit-outcome-unknown-error";
import { FinTS4Client } from "../client";
import { FinTS4ConnectionError, FinTS4ResponseError, FinTS4TanRequiredError } from "../errors";
import { FinTS4ClientConfig, FinTS4Connection, TanChallenge } from "../types";
import { TestBank, TestBankOptions } from "./bank";

const account = {
    iban: "DE02 1203 0000 0000 2020 51",
    bic: "BYLADEM1001",
    accountNumber: "202051",
    blz: "12030000",
};
const depot = { iban: "", bic: "", accountNumber: "4711", subAccount: "01", blz: "12030000" };
const transfer = {
    debtorName: "Max Mustermann",
    creditor: { name: "Müller & Söhne", iban: "DE02120300000000202051" },
    amount: 12.5,
    remittanceInformation: "Rechnung 4711 & 4712",
};
const directDebit = {
    creditorName: "Verein",
    creditorId: "DE98ZZZ09999999999",
    debtor: { name: "Max Mustermann", iban: "DE02120300000000202051" },
    amount: 10,
    mandateId: "M-1",
    mandateSignatureDate: new Date(2026, 0, 1),
    requestedCollectionDate: new Date(2027, 0, 15),
};

let bank: TestBank;
let banks: TestBank[] = [];
let challenges: TanChallenge[];

function setup(
    options: Partial<TestBankOptions> = {},
    config: Partial<FinTS4ClientConfig> = {},
    connection?: (bank: TestBank) => FinTS4Connection,
) {
    bank = new TestBank(options);
    banks.push(bank);
    challenges = [];
    return new FinTS4Client(
        {
            url: "http://127.0.0.1:1",
            blz: "12030000",
            name: "max",
            pin: bank.pin,
            productId: "9FA6681DEC0CF3046BFC2F8A6",
            tanCallback: async (challenge) => {
                challenges.push(challenge);
                return bank.tan;
            },
            ...config,
        },
        connection?.(bank) ?? bank,
    );
}

async function failure<T extends Error>(promise: Promise<unknown>, type: new (...args: any[]) => T): Promise<T> {
    let error: any;
    await promise.catch((reason) => (error = reason));
    expect(error).toBeInstanceOf(type);
    return error;
}

// Every message of every test has to comply with the specification.
afterEach(async () => {
    const violations = await Promise.all(banks.map((used) => used.takeViolations()));
    banks = [];
    expect(violations.flat()).toEqual([]);
});

const LOGIN = ["anonymous+init+end", "init+end", "init", "DistSigsSign_2_Req"];

describe("login", () => {
    test("fetches the bank parameters and TAN methods, then asks for a TAN", async () => {
        const client = setup();
        const accounts = await client.accounts();
        expect(bank.steps).toEqual([...LOGIN, "end"]);
        expect(challenges).toEqual([
            {
                challengeText: "Bitte Anmeldung freigeben",
                challengeHhd: "11048813833205",
                validUntil: new Date(2026, 11, 28, 12, 30),
                transactionReference: "LOGIN1",
                tanMethodId: "912",
                tanMedium: undefined,
            },
        ]);
        expect(accounts).toEqual([
            {
                iban: "DE02120300000000202051",
                bic: "BYLADEM1001",
                accountNumber: "202051",
                subAccount: "EUR",
                blz: "12345678",
                accountOwnerName: "Max Mustermann",
                accountName: "Girokonto",
                accountType: 1,
                currency: "EUR",
                customerId: "max",
                allowedOrders: ["AcctBal"],
            },
            expect.objectContaining({ accountNumber: "0000202051", blz: "12030000", accountName: "Sparkonto" }),
            expect.objectContaining({ iban: "", bic: "", accountNumber: "4711", accountType: 30 }),
        ]);
    });

    test("only fetches the parameters once", async () => {
        const client = setup();
        await client.accounts();
        await client.balance(account);
        expect(bank.steps.slice(5)).toEqual(["init", "DistSigsSign_2_Req", "AcctBal_2_Req", "end"]);
        expect(bank.requests[0]).not.toContain("BpdVersion");
        expect(bank.requests[5]).toContain("<fintsmsg:BpdVersion>7</fintsmsg:BpdVersion>");
    });

    test("does not ask for a TAN if the bank does not require one", async () => {
        const client = setup({ isExempt: true });
        expect(await client.accounts()).toHaveLength(3);
        expect(bank.steps).toEqual([...LOGIN.slice(0, 3), "end"]);
        expect(challenges).toEqual([]);
    });

    test("does not request a challenge if the bank does not support it", async () => {
        const client = setup({ scaRequired: "0" });
        expect(await client.accounts()).toHaveLength(3);
        expect(bank.requests[2]).toContain("<fintsmsg:SCARequested>false</fintsmsg:SCARequested>");
        expect(bank.requests[2]).not.toContain("ChallengeRequest");
    });

    test("reports a wrong PIN and does not send it again", async () => {
        const client = setup({}, { pin: "falsch", tanMethodId: "912" });
        const error = await failure(client.accounts(), FinTS4ResponseError);
        expect(error.message).toContain("PIN ungültig");
        expect(error.hasCode("9942")).toBe(true);
        expect(bank.steps).toEqual(["anonymous+init+end", "init"]);
    });

    test.each(["9942", "9930"])("does not send the PIN again if the TAN methods come with error %s", async (code) => {
        const error = `<m:MsgRespState><m:RespCode>${code}</m:RespCode><m:RespText>Fehler</m:RespText></m:MsgRespState>`;
        const transform = (xml: string) => xml.replace("<m:MsgRespState><m:RespCode>3920", `${error}$&`);
        const rejection = await failure(setup({ transform }).accounts(), FinTS4ResponseError);
        expect(rejection.hasCode(code)).toBe(true);
        expect(bank.steps).toEqual(LOGIN.slice(0, 2));
    });

    test("uses the TAN methods if only the one-step procedure is rejected", async () => {
        const errors = ["9050", "9800", "9955"]
            .map(
                (code) => `<m:MsgRespState><m:RespCode>${code}</m:RespCode><m:RespText>x</m:RespText></m:MsgRespState>`,
            )
            .join("");
        const transform = (xml: string, request: string) =>
            request.includes("Option>999<") ? xml.replace("<m:MsgRespState>", `${errors}$&`) : xml;
        expect(await setup({ transform }).accounts()).toHaveLength(3);
    });

    test("reports a wrong TAN", async () => {
        const client = setup({}, { tanCallback: async () => "000000" });
        const error = await failure(client.accounts(), FinTS4ResponseError);
        expect(error.errors.map(({ code }) => code)).toEqual(["9050", "9941"]);
    });

    test("ends the dialog if the TAN is missing", async () => {
        const error = await failure(setup({}, { tanCallback: undefined }).accounts(), FinTS4TanRequiredError);
        expect(error.challenge.challengeText).toBe("Bitte Anmeldung freigeben");
        expect(bank.steps).toEqual([...LOGIN.slice(0, 3), "end"]);
        await failure(setup({}, { tanCallback: async () => " " }).accounts(), FinTS4TanRequiredError);
        const cancelled = setup({}, { tanCallback: () => Promise.reject(new RangeError("Abbruch")) });
        await failure(cancelled.accounts(), RangeError);
        expect(bank.steps[3]).toBe("end");
    });

    test("special characters of the credentials are escaped", async () => {
        const client = setup({}, { name: `a<b>&"c"`, customerId: "K 1" });
        await client.accounts();
        expect(bank.requests[2]).toContain("<fintsmsg:UserID>a&lt;b&gt;&amp;&quot;c&quot;</fintsmsg:UserID>");
        expect(bank.requests[2]).toContain("<fintsmsg:CustID>K 1</fintsmsg:CustID>");
        await expect(setup({}, { pin: "1\u0000" }).accounts()).rejects.toThrow("Control characters");
    });
});

describe("TAN methods and media", () => {
    test("lists the methods the user may use", async () => {
        const client = setup();
        expect(await client.tanMethods()).toEqual([
            { id: "912", technicalId: "HHDUC", zkaTanMode: "HHDUC", maxTanLength: 6, mediumName: "optional" },
            expect.objectContaining({ id: "920", zkaTanMode: "mobileTAN" }),
        ]);
        expect(bank.steps).toEqual(["anonymous+init+end", "init+end"]);
    });

    test("uses the configured method and medium", async () => {
        const client = setup({}, { tanMethodId: "920", tanMedium: "Handy" });
        await client.accounts();
        expect(bank.steps).toEqual(["anonymous+init+end", "init", "DistSigsSign_2_Req", "end"]);
        expect(bank.requests[1]).toContain("<fintsmsg:Option>920</fintsmsg:Option>");
        expect(bank.requests[1]).toContain("<fintsmsg:NameTANMedium>Handy</fintsmsg:NameTANMedium>");
        expect(challenges[0]).toMatchObject({ tanMethodId: "920", tanMedium: "Handy" });
    });

    test("reports the allowed methods if the configured one is not allowed", async () => {
        const error = await failure(setup({}, { tanMethodId: "911" }).accounts(), FinTS4ResponseError);
        const allowed = error.response.returnValues.find(({ code }) => code === "3920");
        expect(allowed.parameters).toEqual(["912", "920"]);
    });

    test("the name of the medium is only sent if allowed and demanded if required", async () => {
        await setup({ mediumNameRequired: "0" }, { tanMedium: "Handy" }).accounts();
        expect(bank.requests.join()).not.toContain("NameTANMedium");
        await expect(setup({ mediumNameRequired: "2" }).accounts()).rejects.toThrow("tanMedia()");
    });

    test("lists the media without a TAN", async () => {
        const client = setup({ mediumNameRequired: "2" });
        expect(await client.tanMedia()).toEqual([
            { name: "Handy", mediumClass: "M", isActive: true, phoneNumber: "***12", cardNumber: undefined },
            { name: undefined, mediumClass: "G", isActive: false, phoneNumber: undefined, cardNumber: "4711" },
        ]);
        expect(bank.steps).toEqual([...LOGIN.slice(0, 2), "init+DisplayTANGeneratorList_5_Req+end"]);
    });
});

describe("queries", () => {
    test("capabilities do not require a login", async () => {
        const client = setup({ orders: ["AcctBal_2", "AcctMvmtsSpecifiedPeriod_2", "SEPASingRemitt_1"] });
        expect(await client.capabilities()).toEqual({
            supportsAccounts: true,
            supportsBalance: true,
            supportsTransactions: true,
            supportsHoldings: false,
            supportsStandingOrders: false,
            supportsCreditTransfer: true,
            supportsDirectDebit: false,
            supportsScheduledCreditTransfer: false,
            requiresTanForTransactions: false,
            requiresTanForBalance: false,
        });
        expect(bank.steps).toEqual(["anonymous+init+end"]);
    });

    test("balance", async () => {
        expect(await setup().balance(account)).toEqual({
            account,
            productName: "Girokonto",
            currency: "EUR",
            bookedBalance: -12.5,
            pendingBalance: 3,
            creditLimit: 1000,
            availableBalance: 987.5,
        });
    });

    test("statements of all pages as camt.052", async () => {
        const client = setup({ pages: 3 });
        const statements = await client.statements(account, new Date(2026, 10, 1), new Date(2026, 11, 1));
        expect(statements.flatMap(({ transactions }) => transactions)).toMatchObject([
            { amount: 1.25, isCredit: true, description: "Miete", descriptionStructured: { name: "Jörg Müller" } },
            { amount: 2.25 },
            { amount: 3.25 },
        ]);
        const queries = bank.requests.filter((xml) => xml.includes("PeriodCamt_1_Req"));
        expect(queries).toHaveLength(3);
        expect(queries[0]).toContain("<fintstrans:StartDate>2026-11-01</fintstrans:StartDate>");
        expect(queries[0]).toContain("<fintstrans:EndDate>2026-12-01</fintstrans:EndDate>");
        expect(queries[0]).not.toContain("ScrollRef");
        expect(queries[2]).toContain("<fintstrans:ScrollRef>P3</fintstrans:ScrollRef>");

        expect(await client.camtStatements(account)).toMatchObject([{ id: "S1" }, { id: "S2" }, { id: "S3" }]);
    });

    test.each<[string, Partial<TestBankOptions>]>([
        ["the bank does not support camt", { orders: ["AcctMvmtsSpecifiedPeriod_2"] }],
        ["the bank does not support camt.052", { camtFormats: ["urn:iso:std:iso:20022:tech:xsd:camt.053.001.02"] }],
    ])("statements as MT940 if %s", async (_, options) => {
        const client = setup(options);
        const [statement] = await client.statements(account);
        expect(statement.transactions).toMatchObject([
            { amount: 12.5, isCredit: true, descriptionStructured: { name: "Erika Mustermann" } },
        ]);
        await expect(client.camtStatements(account)).rejects.toThrow("camt.052");
    });

    test("holdings of a depot without IBAN", async () => {
        const holdings = await setup().holdings(depot);
        expect(holdings).toMatchObject([{ isin: "DE0005140008", pieces: 100, totalValue: 1050 }]);
        const client = setup({ orders: ["AcctBal_2"] });
        await expect(client.holdings(depot)).rejects.toThrow("does not support this order (PortfList_1)");
        await expect(client.statements(account)).rejects.toThrow("does not support");
    });

    test("a query is approved by a TAN if the bank requires it", async () => {
        const client = setup({ sca: { AcctBal_2: true } });
        expect(await client.balance(account)).toMatchObject({ bookedBalance: -12.5 });
        expect(bank.steps.slice(4)).toEqual(["DistSigsSubmit_2_Req", "DistSigsSign_2_Req", "end"]);
        expect(challenges).toHaveLength(2);
    });

    test("a page repeated by the bank does not lead to an endless loop", async () => {
        const client = setup({ pages: 2, transform: (xml) => xml.replace(/(3040<.*?<m:RespParam>)P\d/, "$1P1") });
        await expect(client.statements(account)).rejects.toThrow("repeats the same page");
    });
});

describe("payments", () => {
    test("a transfer is submitted, approved by a TAN and executed once", async () => {
        const submission = await setup().creditTransfer(account, transfer);
        expect(bank.steps).toEqual([...LOGIN, "DistSigsSubmit_2_Req", "DistSigsSign_2_Req", "end"]);
        expect(bank.executed).toEqual(["SEPASingRemitt_1"]);
        expect(challenges[1].challengeText).toBe("Überweisung <b>freigeben</b>");
        expect(submission).toMatchObject({ status: "received", painDescriptor: expect.stringContaining("pain.001") });
        expect(bank.requests[4]).toContain("<Ustrd>Rechnung 4711 &amp; 4712</Ustrd>");
        expect(bank.requests[4]).not.toContain(bank.tan);
        expect(bank.requests[5]).not.toContain("SEPAPainMsg");
    });

    test("a transfer without TAN is executed at once", async () => {
        const answer = { states: [["0020", "Ausgeführt"]] } as TestBankOptions["paymentAnswer"];
        const submission = await setup({ isExempt: true, paymentAnswer: answer }).creditTransfer(account, transfer);
        expect(submission.status).toBe("executed");
        expect(bank.executed).toHaveLength(1);
        expect(challenges).toEqual([]);
    });

    test("scheduled transfers and direct debits return the id of the order", async () => {
        const respond = (name: string): TestBankOptions["paymentAnswer"] => ({
            states: [["0010", "Entgegengenommen"]],
            data: `<b:${name}_Resp><b:OrderID>4711</b:OrderID></b:${name}_Resp>`,
        });
        const scheduled = setup({ paymentAnswer: respond("SubmitPostdatedSEPASingRemitt_1") });
        const executionDate = new Date(2027, 0, 15);
        const submission = await scheduled.scheduledCreditTransfer(account, { ...transfer, executionDate });
        expect(submission).toMatchObject({ taskId: "4711", status: "received" });

        const debit = setup({ paymentAnswer: respond("SubmitPostdatedSEPASingDirDeb_2") });
        expect(await debit.directDebit(account, directDebit)).toMatchObject({ taskId: "4711" });
        expect(bank.executed).toEqual(["SubmitPostdatedSEPASingDirDeb_2"]);

        const b2b = setup({ paymentAnswer: respond("SubmitPostdatedSEPAB2BSingDirDeb_1") });
        await b2b.directDebit(account, { ...directDebit, localInstrument: "B2B" });
        expect(bank.executed).toEqual(["SubmitPostdatedSEPAB2BSingDirDeb_1"]);
        await expect(b2b.directDebit(account, { ...directDebit, localInstrument: "COR1" })).rejects.toThrow("COR1");
    });

    test("invalid orders are not sent", async () => {
        const client = setup();
        await expect(client.creditTransfer(account, { ...transfer, amount: -1 })).rejects.toThrow("amount");
        await expect(client.directDebit(account, { ...directDebit, mandateId: "" })).rejects.toThrow("Mandate");
        expect(bank.requests).toEqual([]);
    });

    test("a rejected transfer is reported as such", async () => {
        const client = setup({ paymentAnswer: { states: [["9210", "Betrag zu groß"]] } });
        const error = await failure(client.creditTransfer(account, transfer), FinTS4ResponseError);
        expect(error.message).toContain("Betrag zu groß");
        const cancelled = setup({ scaRequired: "0" }, { tanCallback: undefined });
        await failure(cancelled.creditTransfer(account, transfer), FinTS4TanRequiredError);
        expect(bank.executed).toEqual([]);
    });

    test.each<[string, Partial<TestBankOptions>]>([
        ["is not acknowledged", { paymentAnswer: { states: [["3070", "Referenz"]] } }],
        ["has an unknown status", { paymentAnswer: { states: [["9000", "Status unbekannt"]] } }],
        ["requires another person", { paymentAnswer: { states: [["3918", "Weitere TAN erforderlich"]] } }],
        ["is answered incorrectly", { transform: (xml, request) => (/TANRef>.*ORDER/.test(request) ? "x" : xml) }],
    ])("the outcome is unknown if a payment %s", async (_, options) => {
        const error = await failure(setup(options).creditTransfer(account, transfer), TransferOutcomeUnknownError);
        expect(error.creditTransferSubmission.endToEndId).toBe("NOTPROVIDED");
        await failure(setup(options).directDebit(account, directDebit), DirectDebitOutcomeUnknownError);
    });

    test("payments and TANs are marked as not repeatable", async () => {
        const repeatable: [string, boolean][] = [];
        const client = setup({}, {}, (target) => ({
            send: async (xml, options) => {
                const answer = await target.send(xml);
                repeatable.push([target.steps[target.steps.length - 1], options.isRepeatable]);
                return answer;
            },
        }));
        await client.creditTransfer(account, transfer);
        expect(repeatable).toEqual([
            ["anonymous+init+end", true],
            ["init+end", true],
            ["init", true],
            ["DistSigsSign_2_Req", false],
            ["DistSigsSubmit_2_Req", false],
            ["DistSigsSign_2_Req", false],
            ["end", true],
        ]);
    });
});

describe("answers", () => {
    test("elements are found regardless of their namespace", async () => {
        // The examples of the specification assign some elements to different namespaces.
        const transform = (xml: string) =>
            xml.replace(/<(\/?)[mtab]:/g, "<$1").replace("<RespMsg ", '<RespMsg xmlns="urn:x" ');
        const client = setup({ transform });
        expect(await client.accounts()).toHaveLength(3);
        expect(await client.balance(account)).toMatchObject({ bookedBalance: -12.5 });
        expect(await client.creditTransfer(account, transfer)).toMatchObject({ status: "received" });
    });

    test.each([
        ["", "FinTS 4.1: "],
        ["<html><body>Wartung</body></html>", "no FinTS 4.1 message"],
        ["<RespMsg><RespMsgHeader/>", "Invalid XML"],
        ['<!DOCTYPE x [<!ENTITY a "b">]><RespMsg/>', "Document type definitions"],
        ["<RespMsg><RespMsgHeader/><EncryptedData/></RespMsg>", "Encrypted"],
        ["<RespMsg><RespMsgHeader/><RespMsgBody><StandardResp/></RespMsgBody></RespMsg>", "any status"],
    ])("the answer %j is reported", async (answer, message) => {
        const error = await failure(setup({ transform: () => answer }).accounts(), FinTS4ConnectionError);
        expect(error.message).toContain(message);
    });

    test("a failure to end the dialog does not affect the result", async () => {
        const client = setup({ transform: (xml, request) => (/StandardReq><fintsmsg:Term/.test(request) ? "" : xml) });
        expect(await client.accounts()).toHaveLength(3);
        expect(bank.steps[4]).toBe("end");
    });
});

describe("the bank for tests", () => {
    test.each<[string, RegExp, string]>([
        ["a missing element", /<fintsmsg:SCARequested>.*?<\/fintsmsg:SCARequested>/, "PIN"],
        ["a wrong namespace", /fintstype:BankCode/g, "BankCode"],
        ["a wrong order", /(<fintsmsg:UserID>.*?)(<fintsmsg:Option>.*?<\/fintsmsg:Option>)/, "Option"],
        ["a reference to nothing", /fintsmsg:InitReq\/fintsmsg:PersonalizedIdentification</, "undefined"],
    ])("detects %s", async (_, pattern, message) => {
        const replacements = ["", "fintsmsg:BankCode", "$2$1", "fintsmsg:Init<"];
        const replacement = replacements[["PIN", "BankCode", "Option", "undefined"].indexOf(message)];
        const client = setup({}, { tanMethodId: "912" }, (target) => ({
            send: (xml) => target.send(xml.replace(pattern, replacement)),
        }));
        await client.accounts().catch((): void => undefined);
        expect((await bank.takeViolations()).join()).toContain(message);
    });
});
