import { createServer } from "http";
import { AddressInfo } from "net";
import { parseCamt052 } from "../camt052-parser";
import { Format } from "../format";
import { buildPain001 } from "../pain";
import { PinTanClient, PinTanClientConfig } from "../pin-tan-client";
import { Request } from "../request";
import { Response } from "../response";
import { HKCCS, HKSAL, HKTAN, Segment } from "../segments";
import { TanMethod } from "../tan-method";
import { TanRequiredError } from "../errors/tan-required-error";

const account = {
    iban: "DE02120300000000202051",
    bic: "BYLADEM1001",
    accountNumber: "202051",
    subAccount: "",
    blz: "12030000",
};
const config: PinTanClientConfig = { blz: "12030000", name: "user", pin: "pin", url: "http://127.0.0.1:1" };

const message = (...segments: string[]) =>
    `HNHBK:1:3+000000000100+300+D1+1'HIRMG:2:2+0010::ok'${segments.join("")}HNHBS:9:1+1'`;
const binary = (content: string) => `@${content.length}@${content}`;
const camt = (amount: number, details = "") =>
    `<Document><BkToCstmrAcctRpt><Rpt><Ntry><Amt Ccy="EUR">${amount}</Amt><CdtDbtInd>CRDT</CdtDbtInd>` +
    `${details}</Ntry></Rpt></BkToCstmrAcctRpt></Document>`;
const mt940 = (amount: string) =>
    [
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
const more = (touchdown: string) => `HIRMS:3:2:3+3040::Weitere Daten:${touchdown}'`;
const challenge = "HIRMS:3:2:4+0030::TAN noetig'HITAN:4:7:4+4++REF+Bitte TAN eingeben'";

function tanMethod(securityFunction: string, name: string, descriptionRequired = "0") {
    return Object.assign(new TanMethod(7), { securityFunction, name, descriptionRequired });
}

function setup(replies: string[], options: Partial<PinTanClientConfig> = {}) {
    const client = new PinTanClient({ ...config, ...options });
    const sent: string[] = [];
    (client as any).connection = {
        send: async (request: Request) => {
            sent.push(String(request));
            return new Response(replies.shift() ?? message());
        },
    };
    const dialog = client.createDialog();
    Object.assign(dialog, {
        dialogId: "D1",
        systemId: "SYS1",
        hktanVersion: 7,
        hikazsVersion: 7,
        supportsTransactions: true,
        tanMethods: [tanMethod("921", "pushTAN 2.0")],
        hiupd: [],
    });
    return { client, dialog, sent };
}

describe("HTTP retries", () => {
    async function countPosts(segments: Segment<any>[], tan?: string) {
        let posts = 0;
        const server = createServer((request) => {
            request.resume().on("end", () => {
                posts++;
                request.socket.destroy();
            });
        });
        await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
        const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
        const client = new PinTanClient({ ...config, url, maxRetries: 2, retryDelay: 1 });
        const dialog = client.createDialog();
        const error: Error = await dialog.send(client.createRequest(dialog, segments, tan)).then(
            () => {
                throw new Error("Expected an error.");
            },
            (e) => e,
        );
        await new Promise((resolve) => server.close(resolve));
        return { posts, error };
    }
    const hktan = (process: string) => new HKTAN({ segNo: 4, version: 7, process, aref: "REF" } as any);
    const hksal = new HKSAL({ segNo: 3, version: 7, account } as any);
    const hkccs = new HKCCS({ segNo: 3, version: 1, account, painDescriptor: "x", painMessage: "<x/>" } as any);

    test("sends an order only once and points out the unknown outcome", async () => {
        const { posts, error } = await countPosts([hkccs, hktan("4")]);
        expect(posts).toBe(1);
        expect(error.message).toContain("may have processed the order");
    });

    test("sends a TAN only once", async () => {
        expect((await countPosts([hktan("2")], "123456")).posts).toBe(1);
    });

    test("still repeats queries", async () => {
        const { posts, error } = await countPosts([hksal, hktan("4")]);
        expect(posts).toBe(3);
        expect(error.message).not.toContain("order");
    });
});

describe("statements", () => {
    test("returns the documents of all booking days", async () => {
        const { client, dialog } = setup([message(`HICAZ:4:1:3+a:b+urn+${binary(camt(1))}:${binary(camt(2))}'`)]);
        Object.assign(dialog, { supportsTransactions: false, supportsCamtTransactions: true });
        const statements = await client.statements(account, undefined, undefined, dialog);
        expect(statements.map((s) => s.transactions[0].amount)).toEqual([1, 2]);
    });

    test("does not restrict the range if no dates are given", async () => {
        const { client, dialog, sent } = setup([message()]);
        await client.statements(account, undefined, undefined, dialog);
        expect(sent[0]).toContain("::280:12030000+N++++'HKTAN");
    });

    test("continues with the original query after the TAN and keeps pages received before", async () => {
        const { client, dialog, sent } = setup([
            message(more("P2"), `HIKAZ:4:7:3+${binary(mt940("1,00"))}'`),
            message(challenge),
            message(more("P3"), `HIKAZ:4:7:3+${binary(mt940("2,00"))}'`),
            message(`HIKAZ:4:7:3+${binary(mt940("3,00"))}'`),
        ]);
        const start = new Date(2026, 0, 2);
        const error = await client.statements(account, start, undefined, dialog).catch((e) => e);
        expect(error).toBeInstanceOf(TanRequiredError);

        const statements = await client.completeStatements(error.dialog, error.transactionReference, "123456");
        expect(statements.flatMap((s) => s.transactions).map((t) => t.amount)).toEqual([1, 2, 3]);
        expect(sent).toHaveLength(5);
        expect(sent[2]).toContain("123456");
        expect(sent[3]).toMatch(/HKKAZ:3:7\+[^']*\+N\+20260102\+\+\+P3'/);
        expect(sent[3]).not.toContain("123456");
        expect(sent[4]).toContain("HKEND");
    });

    test("completes a CAMT query", async () => {
        const { client, dialog } = setup([
            message(challenge),
            message(more("P2"), `HICAZ:4:1:3+a:b+urn+${binary(camt(1))}'`),
            message(`HICAZ:4:1:3+a:b+urn+${binary(camt(2))}'`),
        ]);
        Object.assign(dialog, { supportsTransactions: false, supportsCamtTransactions: true });
        const error = await client.statements(account, undefined, undefined, dialog).catch((e) => e);
        const statements = await client.completeStatements(error.dialog, error.transactionReference, "123456");
        expect(statements.map((s) => s.transactions[0].amount)).toEqual([1, 2]);
    });

    test("fails instead of returning a part if the original query is unknown", async () => {
        const { client, dialog } = setup([message(more("P2"), `HIKAZ:4:7:3+${binary(mt940("1,00"))}'`)]);
        await expect(client.completeStatements(dialog, "REF", "123456")).rejects.toThrow("original query is unknown");
    });
});

describe("parseCamt052", () => {
    test.each(["<html>Wartung</html>", "<Document><BkToCstmrAcctRpt>", "Wartung"])("rejects %s", (xml) => {
        expect(() => parseCamt052(xml)).toThrow("Invalid CAMT document");
    });

    test("provides the single payments of a batch booking", () => {
        const details = (id: string, amount: string) =>
            `<TxDtls><Refs><EndToEndId>${id}</EndToEndId></Refs>${amount}</TxDtls>`;
        const xml = camt(30, `<NtryDtls>${details("E1", '<Amt Ccy="EUR">10</Amt>')}${details("E2", "")}</NtryDtls>`);
        const [{ transactions }] = parseCamt052(xml);
        expect(transactions).toHaveLength(1);
        expect(transactions[0].amount).toBe(30);
        expect(transactions[0].batch.map((b) => [b.amount, b.descriptionStructured.reference.endToEndRef])).toEqual([
            [10, "E1"],
            [undefined, "E2"],
        ]);
        expect(parseCamt052(camt(1))[0].transactions[0]).not.toHaveProperty("batch");
    });
});

describe("TAN method and medium", () => {
    const medium = async (dialogOptions: object, options: Partial<PinTanClientConfig> = {}) => {
        const { client, dialog, sent } = setup([message()], options);
        Object.assign(dialog, dialogOptions);
        await client.statements(account, undefined, undefined, dialog);
        return sent[0].match(/HKTAN:(?:\?.|[^'?])*'/)[0];
    };

    test("does not send the name of the TAN method as medium", async () => {
        expect(await medium({})).toBe("HKTAN:4:7+4+HKKAZ'");
    });

    test("sends the selected medium", async () => {
        expect(await medium({}, { tanMedium: "Max' iPhone" })).toBe("HKTAN:4:7+4+HKKAZ+++++++++Max?' iPhone'");
    });

    test("sends a placeholder if the bank requires a medium but none is selected", async () => {
        const tanMethods = [tanMethod("921", "pushTAN 2.0", "2")];
        expect(await medium({ tanMethods })).toBe("HKTAN:4:7+4+HKKAZ+++++++++pushTAN 2.0'");
    });

    const sync = message(
        "HIRMS:3:2:3+3920::Zugelassen:921:922'",
        "HITANS:4:6:4+1+1+0+N:N:0:921:2:a:::push:6:1:x:1:J:1:N:0:0:N:N:00:0:N:1:922:2:b:::chip:6:1:x:1:J:1:N:0:0:N:N:00:0:N:1'",
        "HISPAS:5:1:4+1+1+0+J:J:N:pain.001.001.03'",
        "HISYN:6:4:5+SYS2'",
    );

    test("uses the selected TAN method and the system id after the synchronisation", async () => {
        const { client, sent } = setup([sync], { tanMethodId: "922" });
        const dialog = client.createDialog();
        await dialog.sync();
        await dialog.init();
        expect(dialog.tanMethods.map((m) => m.securityFunction)).toEqual(["922", "921"]);
        expect(sent[2]).toContain("HKIDN:3:2+280:12030000+user+SYS2+1'");
        expect(sent[2]).toContain("HNSHK:2:4+PIN:2+922+");
    });

    test("rejects a TAN method the bank does not offer", async () => {
        const { client } = setup([sync], { tanMethodId: "999" });
        await expect(client.createDialog().sync()).rejects.toThrow("Available methods: 921 (push), 922 (chip)");
    });
});

test("accounts() adds the owner, name and limit", async () => {
    const { client, dialog } = setup([
        message(`HISPA:3:1:3+J:${account.iban}:BIC:202051::280:12030000+J:DE1:BIC:2::280:12030000'`),
    ]);
    const hiupd = { iban: account.iban, accountOwnerName1: "Max", accountName: "Giro", limitValue: "500,5" };
    Object.assign(dialog, { hiupd: [{ account: hiupd }] });
    const [known, unknown] = await client.accounts(dialog);
    expect(known).toMatchObject({ accountOwnerName: "Max", accountName: "Giro", limitValue: 500.5 });
    expect(unknown.iban).toBe("DE1");
});

test("Format.time contains the minutes", () => {
    expect(Format.time(new Date(2026, 2, 1, 10, 47, 5))).toBe("104705");
});

describe("SEPA validation", () => {
    const transfer = {
        debtorName: "Max",
        creditor: { name: "Erika", iban: "DE02 1203 0000 0000 2020 51" } as {
            name: string;
            iban: string;
            bic?: string;
        },
        amount: 1.23,
    };

    test("rejects invalid values before contacting the bank", async () => {
        const { client, sent } = setup([]);
        const submit = (change: object) => client.creditTransfer(account, { ...transfer, ...change });
        await expect(submit({ creditor: { name: "E", iban: "DE00123" } })).rejects.toThrow("Creditor IBAN");
        await expect(submit({ creditor: { name: "E", iban: "DE03120300000000202051" } })).rejects.toThrow("IBAN");
        await expect(submit({ creditor: { ...transfer.creditor, bic: "FALSCH" } })).rejects.toThrow("Creditor BIC");
        await expect(submit({ amount: 1.239 })).rejects.toThrow("two decimal places");
        await expect(submit({ amount: Infinity })).rejects.toThrow("must not exceed");
        await expect(submit({ amount: 0 })).rejects.toThrow("Credit transfer amount must be greater than zero.");
        expect(sent).toHaveLength(0);
    });

    test("accepts printed IBANs and floating point sums", () => {
        const { xml } = buildPain001({ ...transfer, amount: 0.1 + 0.2 }, account, "pain.001.001.03");
        expect(xml).toContain("<IBAN>DE02120300000000202051</IBAN>");
        expect(xml).toContain(">0.30</InstdAmt>");
    });
});
