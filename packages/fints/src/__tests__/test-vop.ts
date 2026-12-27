import { DecoupledTanState } from "../decoupled-tan";
import { ResponseError } from "../errors/response-error";
import { TanRequiredError } from "../errors/tan-required-error";
import { TransferOutcomeUnknownError } from "../errors/transfer-outcome-unknown-error";
import { VopConfirmationRequiredError } from "../errors/vop-confirmation-required-error";
import { PinTanClient, PinTanClientConfig } from "../pin-tan-client";
import { Request } from "../request";
import { Response } from "../response";
import { HIVPP, HIVPPS, HKVPP } from "../segments";
import { BankSession } from "../session";
import { encodeXml } from "../utils";
import { VopCheck } from "../vop";

const config: PinTanClientConfig = { blz: "12030000", name: "user", pin: "pin", url: "http://127.0.0.1:1" };
const account = {
    iban: "DE02120300000000202051",
    bic: "BYLADEM1001",
    accountNumber: "202051",
    subAccount: "",
    blz: "12030000",
};
const transfer = {
    debtorName: "Max",
    creditor: { name: "Jörg Müller", iban: "DE89370400440532013000" },
    amount: 1,
    remittanceInformation: "Test",
};

const message = (...segments: string[]) =>
    `HNHBK:1:3+000000000100+300+D1+1'HIRMG:2:2+0010::ok'${segments.join("")}HNHBS:9:1+1'`;
const binary = (content: string) => `@${content.length}@${content}`;
/** HKVPP is segment 3, HKCCS 4 and HKTAN 5. */
const code = (segment: number, ...codes: string[]) =>
    `HIRMS:3:2:${segment}+${codes.map((value) => `${value}::Text`).join("+")}'`;
const vopId = "VOP+'1";
const single = (result: string, name = "", reason = "") =>
    `HIVPP:5:1:3+${binary(vopId)}+++++${transfer.creditor.iban}::${name}::${result}:${reason}+Bitte pr?+fen'`;
const pending = `HIVPP:5:1:3+++${binary("POLL?1")}+++++0'`;
const touchdown = "HIRMS:3:2:3+3040::Weitere Daten:next?+1'";
const hitan = "HITAN:6:7:5+4++REF+Bitte freigeben'";
const needsConfirmation = message(code(3, "3090"), code(5, "3945"), single("RVMC", "Jörg Möller"));

const method = (decoupled: boolean) =>
    `921:2:T921:${decoupled ? "Decoupled" : ""}::TAN:::TAN:2048:N:1:N:0:0:N:N:00:0:N:1` +
    (decoupled ? ":180:0:0:J:J" : "");
const bpd = (vop: string, decoupled: boolean) =>
    message(
        "HIRMS:3:2:4+3920::Verfahren:921'",
        "HIBPA:4:3:4+5+280:12030000+Bank+1+1+300+0'HICCSS:5:1:4+1+1+0'HICSES:5:1:4+1+1+0'",
        "HISPAS:5:1:4+1+1+0+J:N:N:urn?:iso?:std?:iso?:20022?:tech?:xsd?:pain.001.001.03'",
        vop,
        `HITANS:6:7:4+1+1+0+J:N:0:${method(decoupled)}'`,
        "HIUPA:7:4:4+user+3+0'HISYN:8:4:5+SYS1'",
    );
const hivpps = "HIVPPS:5:1:4+1+1+0+0:J:V:N:N:urn?:pain.002.001.10:HKCCS:HKCSE'";
const sessions = new Map<string, BankSession>();

/** Replies to all messages after the login. An `Error` simulates an interrupted connection. */
async function setup(replies: (string | Error)[], { vop = hivpps, decoupled = false } = {}) {
    const connect = (client: PinTanClient, answers: (string | Error)[]) => {
        const sent: string[] = [];
        (client as any).connection = {
            send: async (request: Request) => {
                sent.push(String(request));
                const answer = answers.shift() ?? message();
                if (answer instanceof Error) {
                    throw answer;
                }
                return new Response(answer);
            },
        };
        return sent;
    };
    const key = `${vop}${decoupled}`;
    if (!sessions.has(key)) {
        const first = new PinTanClient(config);
        connect(first, [bpd(vop, decoupled)]);
        sessions.set(key, await first.synchronize());
    }
    const client = new PinTanClient({ ...config, session: sessions.get(key) });
    const sent = connect(client, [message(), ...replies]);
    /** The segments of all messages after the login. */
    const orders = () => sent.slice(1).map((request) => request.match(/HK[A-Z]{3}(?=:\d+:\d\+)/g).join("+"));
    return { client, sent, orders };
}

async function failure<T extends Error>(promise: Promise<unknown>, type: new (...args: any[]) => T): Promise<T> {
    const error = await promise.then(
        (): undefined => undefined,
        (e) => e,
    );
    expect(error).toBeInstanceOf(type);
    return error;
}

describe("creditTransfer() with Verification of Payee", () => {
    test("is not checked if the bank does not require it", async () => {
        const { client, orders } = await setup([message(code(3, "0020"))], { vop: hivpps.replace("HKCCS", "HKCCM") });
        const submission = await client.creditTransfer(account, transfer);
        expect(orders()).toEqual(["HKCCS+HKTAN", "HKEND"]);
        expect(submission.status).toBe("executed");
        expect(submission.vopResult).toBeUndefined();
    });

    test("goes on with the TAN if the name matches and no confirmation is needed (3091)", async () => {
        const { client, orders } = await setup([
            message(code(3, "0025", "3091"), code(5, "0030"), single("RCVC"), hitan),
            message(code(3, "0020")),
        ]);
        const error = await failure(client.creditTransfer(account, transfer), TanRequiredError);
        expect(error).toMatchObject({ triggeringSegment: "HKCCS", vopResult: { result: "match" } });
        const { dialog, transactionReference, creditTransferSubmission } = error;
        const done = await client.completeCreditTransfer(dialog, transactionReference, "1", creditTransferSubmission);
        expect(done.status).toBe("executed");
        expect(orders()).toEqual(["HKVPP+HKCCS+HKTAN", "HKTAN", "HKEND"]);
    });

    test("confirms a match together with the TAN without 3091, even after storing the dialog", async () => {
        const { client, sent, orders } = await setup([
            message(code(5, "0030"), single("RCVC"), hitan),
            message(code(4, "0020")),
        ]);
        const error = await failure(client.creditTransfer(account, transfer), TanRequiredError);
        const { connection: _connection, ...rest } = error.dialog as any;
        const stored = JSON.parse(JSON.stringify(rest));
        await client.completeCreditTransfer(stored, error.transactionReference, "1", error.creditTransferSubmission);
        expect(orders()).toEqual(["HKVPP+HKCCS+HKTAN", "HKVPA+HKTAN", "HKEND"]);
        expect(sent[2]).toContain(`HKVPA:3:1+${binary(vopId)}'HKTAN:4:7+2`);
    });

    test("confirms a match with the first status request of a decoupled TAN only", async () => {
        const { client, orders } = await setup(
            [
                message(code(5, "3955"), single("RCVC"), hitan),
                message(code(4, "3956")),
                message(code(3, "0020"), "HICCS:4:1:3+TASK'", "HITAN:5:7:3+S++REF'"),
            ],
            { decoupled: true },
        );
        const error = await failure(client.creditTransfer(account, transfer), TanRequiredError);
        await client.handleDecoupledTanChallenge(error);
        expect(orders()).toEqual(["HKVPP+HKCCS+HKTAN", "HKVPA+HKTAN", "HKTAN"]);
        expect(error.creditTransferSubmission).toMatchObject({ taskId: "TASK", status: "executed" });
    });

    test("does not take a refused approval for a confirmation", async () => {
        const { client } = await setup([message(code(5, "3955"), single("RCVC"), hitan), message(code(4, "3945"))], {
            decoupled: true,
        });
        const error = await failure(client.creditTransfer(account, transfer), TanRequiredError);
        const states: DecoupledTanState[] = [];
        await expect(
            client.handleDecoupledTanChallenge(error, (status) => void states.push(status.state)),
        ).rejects.toThrow("3945");
        expect(states).not.toContain(DecoupledTanState.CONFIRMED);
        expect(error.creditTransferSubmission.status).toBeUndefined();
    });

    test("needs neither a confirmation nor a TAN if the bank waives both (3091 and 3076)", async () => {
        const { client, orders } = await setup([
            message(code(3, "3091"), code(5, "3076"), code(4, "0020"), single("RCVC"), "HITAN:6:7:5+4++noref+x'"),
        ]);
        expect((await client.creditTransfer(account, transfer)).status).toBe("executed");
        expect(orders()).toEqual(["HKVPP+HKCCS+HKTAN", "HKEND"]);
    });

    test("only sends the confirmation if the bank keeps a matching order and needs no TAN", async () => {
        const { client, orders } = await setup([message(code(5, "3076"), single("RCVC")), message(code(3, "0020"))]);
        // The bank only acknowledges the confirmation, not the execution.
        expect((await client.creditTransfer(account, transfer)).status).toBe("received");
        expect(orders()).toEqual(["HKVPP+HKCCS+HKTAN", "HKVPA", "HKEND"]);
    });

    test("asks for a confirmation if the name deviates and sends the identical order again", async () => {
        const { client, sent, orders } = await setup([needsConfirmation, message(code(4, "0020"))]);
        const error = await failure(client.creditTransfer(account, transfer), VopConfirmationRequiredError);
        expect(error.vopResult).toEqual({
            result: "closeMatch",
            suggestedName: "Jörg Möller",
            notice: "Bitte pr+fen",
            isNoticeHtml: true,
        });
        expect(orders()).toEqual(["HKVPP+HKCCS+HKTAN"]);
        const { dialog, creditTransferSubmission } = error;
        const done = await client.confirmCreditTransfer(dialog, creditTransferSubmission);
        expect(done.status).toBe("executed");
        expect(orders()).toEqual(["HKVPP+HKCCS+HKTAN", "HKVPA+HKCCS+HKTAN", "HKEND"]);
        const order = (request: string) => request.match(/HKCCS:4:1[^]*<\/Document>/)[0];
        expect(order(sent[2])).toBe(order(sent[1]));
        await expect(client.confirmCreditTransfer(dialog, creditTransferSubmission)).rejects.toThrow(
            "no transfer awaiting",
        );
        expect(sent).toHaveLength(4);
    });

    test("does not use a challenge for a deviating name unless no confirmation is needed", async () => {
        const reply = (...codes: string[]) =>
            message(code(3, "3090", ...codes), code(5, "0030"), single("RVNM"), hitan);
        const first = await setup([reply()]);
        await failure(first.client.creditTransfer(account, transfer), VopConfirmationRequiredError);
        const second = await setup([reply("3091")]);
        const error = await failure(second.client.creditTransfer(account, transfer), TanRequiredError);
        expect(error.vopResult.result).toBe("noMatch");
    });

    test("asks again until the result is available and sends a matching order again (3945)", async () => {
        const { client, sent, orders } = await setup([
            message(touchdown, code(5, "3945"), pending),
            message(touchdown, "HIVPP:5:1:3++++++++0'"),
            message(code(3, "0020", "0025"), single("RCVC")),
            message(code(5, "0030"), hitan),
        ]);
        const error = await failure(client.creditTransfer(account, transfer), TanRequiredError);
        expect(error.vopResult.result).toBe("match");
        expect(orders()).toEqual(["HKVPP+HKCCS+HKTAN", "HKVPP", "HKVPP", "HKVPA+HKCCS+HKTAN"]);
        expect(sent[2]).toContain("HKVPP:3:1+urn?:pain.002.001.10+@6@POLL?1++next?+1'");
        expect(sent[3]).toContain("+@6@POLL?1++next?+1'");
    });

    test("accepts a challenge without a return code after asking again", async () => {
        const { client, orders } = await setup(
            [message(touchdown, code(5, "3945"), pending), message(code(3, "3091"), single("RCVC"), hitan)],
            { decoupled: true },
        );
        const error = await failure(client.creditTransfer(account, transfer), TanRequiredError);
        expect(error.isDecoupledTan()).toBe(true);
        expect(orders()).toEqual(["HKVPP+HKCCS+HKTAN", "HKVPP"]);
    });

    test("requests the bank parameters again if a stored session does not contain the required orders", async () => {
        const { client, sent } = await setup([], { vop: "" });
        const session = JSON.parse(JSON.stringify(client.session));
        await client.creditTransfer(account, transfer);
        expect(sent[0]).toMatch(/HKVVB:4:3\+5\+/);
        delete session.parameters.vopOrders;
        const old = new PinTanClient({ ...config, session });
        const requests: string[] = [];
        (old as any).connection = {
            send: async (request: Request) => {
                requests.push(String(request));
                return new Response(requests.length === 1 ? bpd(hivpps, false) : needsConfirmation);
            },
        };
        await failure(old.creditTransfer(account, transfer), VopConfirmationRequiredError);
        expect(requests[0]).toMatch(/HKVVB:4:3\+0\+/);
    });

    test("supports scheduled transfers", async () => {
        const { client, orders } = await setup([needsConfirmation, message(code(4, "0010"), "HICSE:5:1:4+TASK'")]);
        const request = { ...transfer, executionDate: new Date(Date.now() + 5 * 86400000) };
        const { dialog, creditTransferSubmission } = await failure(
            client.scheduledCreditTransfer(account, request),
            VopConfirmationRequiredError,
        );
        const done = await client.confirmCreditTransfer(dialog, creditTransferSubmission);
        expect(done).toMatchObject({ taskId: "TASK", status: "received" });
        expect(orders()).toEqual(["HKVPP+HKCSE+HKTAN", "HKVPA+HKCSE+HKTAN", "HKEND"]);
    });
});

describe("outcome of a transfer", () => {
    test.each([
        ["submitting", [new Error("reset")]],
        ["checking the payee", [message(touchdown, pending), new Error("reset")]],
        ["checking the payee without a result", [message(code(3, "0020"))]],
        ["the bank reports an indifferent status", [message(code(4, "9000"))]],
    ])("is unknown after a failure while %s", async (_, replies) => {
        const { client } = await setup(replies);
        const error = await failure(client.creditTransfer(account, transfer), TransferOutcomeUnknownError);
        expect(error.creditTransferSubmission.endToEndId).toBeTruthy();
    });

    test("is unknown if the connection is interrupted while sending the TAN", async () => {
        const { client } = await setup([message(code(4, "0030"), hitan), new Error("reset")], { vop: "" });
        const { dialog, transactionReference, creditTransferSubmission } = await failure(
            client.creditTransfer(account, transfer),
            TanRequiredError,
        );
        await failure(
            client.completeCreditTransfer(dialog, transactionReference, "1", creditTransferSubmission),
            TransferOutcomeUnknownError,
        );
    });

    test.each([
        ["9010", ResponseError],
        ["9210", TransferOutcomeUnknownError],
    ])("considers that %s may mean that the confirmed order was already executed", async (value, type) => {
        const { client } = await setup([needsConfirmation, message(code(3, value))]);
        const { dialog, creditTransferSubmission } = await failure(
            client.creditTransfer(account, transfer),
            VopConfirmationRequiredError,
        );
        await failure(
            client.confirmCreditTransfer(dialog, creditTransferSubmission),
            type as new (...args: any[]) => Error,
        );
    });

    test.each([
        ["executed", [code(4, "0020")]],
        ["received", [code(4, "0020", "0010")]],
        ["received", [code(3, "0020"), code(4, "0010")]],
        ["received", [code(3, "0020")]],
    ])("is %s only depending on the codes for the approval (%#)", async (status, codes) => {
        const { client } = await setup([message(code(5, "0030"), single("RCVC"), hitan), message(...codes)]);
        const error = await failure(client.creditTransfer(account, transfer), TanRequiredError);
        const { dialog, transactionReference, creditTransferSubmission } = error;
        const done = await client.completeCreditTransfer(dialog, transactionReference, "1", creditTransferSubmission);
        expect(done.status).toBe(status);
    });

    test("is a rejection if the bank reports an error", async () => {
        const { client } = await setup([message(code(4, "9210"))]);
        await failure(client.creditTransfer(account, transfer), ResponseError);
    });

    test("is a success even if closing the dialog fails", async () => {
        const { client } = await setup([message(code(3, "0010")), new Error("reset")], { vop: "" });
        expect((await client.creditTransfer(account, transfer)).status).toBe("received");
    });
});

describe("result of the check", () => {
    const report = (group: string, payment = "") =>
        `<?xml version="1.0"?><p:Document xmlns:p="x"><p:CstmrPmtStsRpt><p:OrgnlGrpInfAndSts>${group}` +
        `</p:OrgnlGrpInfAndSts><p:OrgnlPmtInfAndSts>${payment}</p:OrgnlPmtInfAndSts></p:CstmrPmtStsRpt></p:Document>`;
    const transaction = (status: string, ...lines: string[]) =>
        `<TxInfAndSts><TxSts>${status}</TxSts><StsRsnInf>${lines
            .map((line) => `<AddtlInf>${line}</AddtlInf>`)
            .join("")}</StsRsnInf></TxInfAndSts>`;
    const count = (status: string, value: number) =>
        `<NbOfTxsPerSts><DtldNbOfTxs>${value}</DtldNbOfTxs><DtldSts>${status}</DtldSts></NbOfTxsPerSts>`;
    const check = (...reports: string[]) => {
        const result = new VopCheck();
        reports.forEach((part) => result.add(new HIVPP(`HIVPP:5:1:3+@1@X+++pain+${binary(encodeXml(part))}'`)));
        return result.getResult(false);
    };

    test.each([
        ["match", report("<GrpSts>RCVC</GrpSts>")],
        ["match", report(count("RCVC", 1) + count("RVNM", 0))],
        ["noMatch", report("<GrpSts>RVCM</GrpSts>")],
        ["noMatch", report("<GrpSts>RCVC</GrpSts>", transaction("RVNM"))],
        ["closeMatch", report("<GrpSts>RVCM</GrpSts>", transaction("RVMC"))],
        ["notApplicable", report("<GrpSts>RVCM</GrpSts>", transaction("RVNA"))],
        ["notApplicable", report("<GrpSts>PDNG</GrpSts>")],
        ["notApplicable", report("<GrpSts>ACCP</GrpSts>")],
        ["notApplicable", report("")],
        ["notApplicable", "<Document><Cstmr"],
    ])("is %s for %s", (expected, xml) => {
        expect(check(xml).result).toBe(expected);
    });

    test("contains the suggested name of a report", () => {
        expect(check(report("", transaction("RVMC", "Jörg &amp; Söhne"))).suggestedName).toBe("Jörg & Söhne");
        expect(check(report("", transaction("RVMC", "Sehr langer ", "“Name"))).suggestedName).toBe("Sehr langer Name");
    });

    test("combines a report which was cut into pieces or updated", () => {
        const xml = report("", transaction("RVMC", "Jörg"));
        expect(check(xml.slice(0, 60), xml.slice(60))).toMatchObject({ result: "closeMatch", suggestedName: "Jörg" });
        expect(check(xml, report(count("RVMC", 1)))).toMatchObject({ result: "closeMatch", suggestedName: "Jörg" });
        expect(check(report(count("PDNG", 1)), report(count("RCVC", 1))).result).toBe("match");
    });

    test("is not a match if there is none", () => {
        const result = new VopCheck();
        result.add(new HIVPP("HIVPP:5:1:3+@11@notprovided++++++Hinweis'"));
        expect(result.vopId).toBe("notprovided");
        expect(result.getResult(false)).toMatchObject({ result: "notApplicable", notice: "Hinweis" });
    });
});

describe("segments", () => {
    test("HIVPPS", () => {
        const segment = new HIVPPS("HIVPPS:5:1:4+1+1+0+0:N:V:N:N:urn?:a;urn?:b:HKCCS:HKCSE'");
        expect(segment).toMatchObject({
            noticeStructured: false,
            reportFormats: ["urn:a", "urn:b"],
            orders: ["HKCCS", "HKCSE"],
        });
        expect(String(new HKVPP({ segNo: 3, reportFormats: segment.reportFormats }))).toBe("HKVPP:3:1+urn?:a:urn?:b'");
    });
});
