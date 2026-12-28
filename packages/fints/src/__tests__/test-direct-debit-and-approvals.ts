import { createServer, IncomingMessage, ServerResponse } from "http";
import { AddressInfo } from "net";
import { DirectDebitOutcomeUnknownError } from "../errors/direct-debit-outcome-unknown-error";
import { ResponseError } from "../errors/response-error";
import { TanRequiredError } from "../errors/tan-required-error";
import { RedirectError } from "../http-redirect";
import { PinTanClient, PinTanClientConfig } from "../pin-tan-client";
import { Request } from "../request";
import { Response } from "../response";
import { TanMethod } from "../tan-method";
import { FinTS4HttpConnection } from "../v4/connection";

const config: PinTanClientConfig = { blz: "12030000", name: "user", pin: "pin", url: "http://127.0.0.1:1" };
const account = {
    iban: "DE02120300000000202051",
    bic: "BYLADEM1001",
    accountNumber: "202051",
    subAccount: "",
    blz: "12030000",
};
const message = (...segments: string[]) =>
    `HNHBK:1:3+000000000100+300+D1+1'HIRMG:2:2+0010::ok'${segments.join("")}HNHBS:9:1+1'`;
const code = (segment: number, ...codes: string[]) =>
    `HIRMS:3:2:${segment}+${codes.map((value) => `${value}::Text`).join("+")}'`;
const more = (touchdown: string) => `HIRMS:3:2:3+3040::Weitere Daten:${touchdown}'`;
const hitan = "HITAN:4:7:4+4++REF+Bitte freigeben'";
const page = (amount: string) => {
    const mt940 = [
        "",
        ":20:STARTUMS",
        ":25:12030000/202051",
        ":28C:0",
        ":60F:C261201EUR0,00",
        `:61:2612011201CR${amount}N062NONREF`,
        ":86:166?00GUTSCHRIFT?20SVWZ+Test",
        `:62F:C261201EUR${amount}`,
        "-",
        "",
    ].join("\r\n");
    return `HIKAZ:4:7:3+@${mt940.length}@${mt940}'`;
};

/** An `Error` simulates an interrupted connection. */
function setup(replies: (string | Error)[], isDecoupled = true) {
    const client = new PinTanClient(config);
    const sent: string[] = [];
    (client as any).connection = {
        send: async (request: Request) => {
            sent.push(String(request));
            const reply = replies.shift() ?? message();
            if (reply instanceof Error) {
                throw reply;
            }
            return new Response(reply);
        },
    };
    const tanMethod = Object.assign(new TanMethod(7), {
        securityFunction: "921",
        name: "pushTAN",
        ...(isDecoupled
            ? {
                  decoupledMaxStatusRequests: 5,
                  decoupledWaitBeforeFirstStatusRequest: 0,
                  decoupledWaitBetweenStatusRequests: 0,
              }
            : {}),
    });
    const createDialog = client.createDialog.bind(client);
    client.createDialog = (options?: any) => {
        const dialog = createDialog(options);
        if (!options) {
            Object.assign(dialog, {
                dialogId: "D1",
                systemId: "SYS1",
                hktanVersion: 7,
                hikazsVersion: 7,
                supportsTransactions: true,
                painFormats: ["urn:iso:std:iso:20022:tech:xsd:pain.008.001.02"],
                tanMethods: [tanMethod],
                hiupd: [],
                isSynchronized: true,
            });
            jest.spyOn(dialog, "init").mockResolvedValue(undefined);
        }
        return dialog;
    };
    const orders = () => sent.map((request) => request.match(/HK[A-Z]{3}(?=:\d+:\d\+)/g).join("+"));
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

describe("redirects", () => {
    async function withServer(status: number, run: (url: string) => Promise<void>) {
        const requests: string[] = [];
        const server = createServer((request: IncomingMessage, response: ServerResponse) => {
            requests.push(request.url);
            request.resume().on("end", () => {
                response.writeHead(status, { location: "/other?user=1" });
                response.end();
            });
        });
        await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
        try {
            await run(`http://127.0.0.1:${(server.address() as AddressInfo).port}/fints`);
        } finally {
            await new Promise((resolve) => server.close(resolve));
        }
        return requests;
    }

    test.each([301, 302, 307, 308])("does not pass the PIN on for status %i", async (status) => {
        const requests = await withServer(status, async (url) => {
            const client = new PinTanClient({ ...config, url, retryDelay: 1 });
            const error = await failure(client.accounts(), RedirectError);
            expect(error.message).toContain(`${url.replace("/fints", "/other")})`);
            const connection = new FinTS4HttpConnection({ url, retryDelay: 1, fetchOptions: { redirect: "follow" } });
            await failure(connection.send("<PIN>1</PIN>"), RedirectError);
        });
        expect(requests).toEqual(["/fints", "/fints"]);
    });
});

describe("completeDecoupledStatements()", () => {
    const amounts = (statements: any[]) => statements.flatMap((s) => s.transactions).map((t: any) => t.amount);

    test("returns all pages, even if every page needs an approval", async () => {
        const { client, sent, orders } = setup([
            message(code(4, "3955"), hitan),
            message(code(3, "3956")),
            message(more("P2"), page("1,00")),
            message(code(4, "3955"), hitan),
            message(more("P3"), page("2,00")),
            message(page("3,00")),
        ]);
        const first = await failure(client.statements(account, new Date(2026, 0, 2)), TanRequiredError);
        const second = await failure(client.completeDecoupledStatements(first), TanRequiredError);
        expect(amounts(await client.completeDecoupledStatements(second))).toEqual([1, 2, 3]);
        expect(orders()).toEqual(["HKKAZ+HKTAN", "HKTAN", "HKTAN", "HKKAZ+HKTAN", "HKTAN", "HKKAZ+HKTAN", "HKEND"]);
        expect(sent[3]).toMatch(/HKKAZ:3:7\+[^']*\+N\+20260102\+\+\+P2'/);
        expect(sent[5]).toMatch(/\+P3'/);
    });

    test("can be repeated if the approval was not given in time", async () => {
        const { client } = setup([message(code(4, "3955"), hitan), new Error("reset"), message(page("1,00"))]);
        const error = await failure(client.statements(account), TanRequiredError);
        await expect(client.completeDecoupledStatements(error)).rejects.toThrow("reset");
        expect(amounts(await client.completeDecoupledStatements(error))).toEqual([1]);
    });

    test("rejects the challenge of another order before contacting the bank", async () => {
        const { client, sent } = setup([message(code(4, "3955"), hitan)]);
        const error = await failure(client.directDebit(account, debit), TanRequiredError);
        await expect(client.completeDecoupledStatements(error)).rejects.toThrow("no query for statements");
        expect(sent).toHaveLength(1);
    });
});

const debit = {
    creditorName: "ACME",
    creditorId: "DE98ZZZ09999999999",
    debtor: { name: "Max", iban: "DE89370400440532013000" },
    amount: 1,
    mandateId: "M1",
    mandateSignatureDate: new Date(2026, 0, 2),
    requestedCollectionDate: new Date(2026, 1, 2),
};

describe("outcome of a direct debit", () => {
    test.each([
        ["executed", ["0020"]],
        ["received", ["0010"]],
        ["received", ["0020", "0010"]],
    ])("is %s for %j", async (status, codes) => {
        const { client } = setup([message(code(3, ...codes), "HIDSE:4:1:3+TASK'")]);
        expect(await client.directDebit(account, debit)).toMatchObject({ status, taskId: "TASK" });
    });

    test("is available after a TAN", async () => {
        const { client, orders } = setup(
            [message(code(4, "0030"), hitan), message(code(3, "0020"), "HIDSE:4:1:3+TASK'")],
            false,
        );
        const error = await failure(client.directDebit(account, debit), TanRequiredError);
        expect(error.directDebitSubmission.status).toBeUndefined();
        const { dialog, transactionReference, directDebitSubmission } = error;
        const done = await client.completeDirectDebit(dialog, transactionReference, "1", directDebitSubmission);
        expect(done).toMatchObject({ status: "executed", taskId: "TASK" });
        expect(orders()).toEqual(["HKDSE+HKTAN", "HKTAN", "HKEND"]);
    });

    test("is available after an approval in an app", async () => {
        const { client } = setup([
            message(code(4, "3955"), hitan),
            message(code(3, "0010"), "HIDSE:4:1:3+TASK'", "HITAN:5:7:3+S++REF'"),
        ]);
        const error = await failure(client.directDebit(account, debit), TanRequiredError);
        await client.handleDecoupledTanChallenge(error);
        expect(error.directDebitSubmission).toMatchObject({ status: "received", taskId: "TASK" });
    });

    test.each([
        ["the connection is interrupted", new Error("reset")],
        ["the status is indifferent", message(code(3, "9000"))],
        ["the approval is refused", message(code(4, "3945"))],
        ["the challenge is missing", message(code(4, "0030"))],
    ])("is unknown if %s", async (_, reply) => {
        const { client } = setup([reply]);
        const error = await failure(client.directDebit(account, debit), DirectDebitOutcomeUnknownError);
        expect(error.directDebitSubmission.messageId).toBeTruthy();
    });

    test("is unknown if the connection is interrupted while sending the TAN", async () => {
        const { client } = setup([message(code(4, "0030"), hitan), new Error("reset")], false);
        const { dialog, transactionReference, directDebitSubmission } = await failure(
            client.directDebit(account, debit),
            TanRequiredError,
        );
        await failure(
            client.completeDirectDebit(dialog, transactionReference, "1", directDebitSubmission),
            DirectDebitOutcomeUnknownError,
        );
    });

    test("is a rejection if the bank reports an error", async () => {
        const { client } = setup([message(code(3, "9210"))]);
        await failure(client.directDebit(account, debit), ResponseError);
    });

    test("is a success even if closing the dialog fails", async () => {
        const { client } = setup([message(code(3, "0010")), new Error("reset")]);
        expect((await client.directDebit(account, debit)).status).toBe("received");
    });
});

describe("orders in an authenticated dialog", () => {
    const transfer = { debtorName: "Max", creditor: { name: "ACME", iban: debit.debtor.iban }, amount: 1 };
    const authenticated = (client: PinTanClient) => {
        const dialog = client.createDialog();
        Object.assign(dialog, {
            painFormats: [
                "urn:iso:std:iso:20022:tech:xsd:pain.001.001.03",
                "urn:iso:std:iso:20022:tech:xsd:pain.008.001.02",
            ],
            supportsScheduledCreditTransfer: true,
        });
        client.createDialog = jest.fn(client.createDialog);
        return dialog;
    };

    test.each(["creditTransfer", "scheduledCreditTransfer", "directDebit"] as const)(
        "%s() neither logs in again nor ends the dialog",
        async (method) => {
            const { client, orders } = setup([message(code(3, "0020")), message(code(3, "0020"))]);
            const dialog = authenticated(client);
            const request: any =
                method === "directDebit" ? debit : { ...transfer, executionDate: new Date(2030, 0, 2) };
            for (let i = 0; i < 2; i++) {
                expect((await client[method](account, request, dialog)).status).toBe("executed");
            }
            const order = { creditTransfer: "HKCCS", scheduledCreditTransfer: "HKCSE", directDebit: "HKDSE" }[method];
            expect(orders()).toEqual([`${order}+HKTAN`, `${order}+HKTAN`]);
            expect(dialog.init).not.toHaveBeenCalled();
            expect(client.createDialog).not.toHaveBeenCalled();
        },
    );

    test("a matching payee is confirmed without ending the dialog", async () => {
        const { client, orders } = setup([
            message(code(3, "3090"), "HIVPP:5:1:3+@2@ID+++++DE89370400440532013000::::RCVC:'", code(5, "3076")),
            message(code(4, "0020")),
        ]);
        const dialog = authenticated(client);
        dialog.vopOrders = ["HKCCS"];
        expect((await client.creditTransfer(account, transfer, dialog)).status).toBe("received");
        expect(orders()).toEqual(["HKVPP+HKCCS+HKTAN", "HKVPA"]);
    });

    test("the dialog is ended after the TAN of the order", async () => {
        const { client, orders } = setup([message(code(4, "0030"), hitan), message(code(3, "0020"))], false);
        const error = await failure(client.creditTransfer(account, transfer, authenticated(client)), TanRequiredError);
        const { dialog, transactionReference, creditTransferSubmission } = error;
        await client.completeCreditTransfer(dialog, transactionReference, "1", creditTransferSubmission);
        expect(orders()).toEqual(["HKCCS+HKTAN", "HKTAN", "HKEND"]);
    });
});
