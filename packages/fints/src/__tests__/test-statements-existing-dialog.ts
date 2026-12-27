import { Client } from "../client";
import { Dialog } from "../dialog";
import { Request } from "../request";
import { Response } from "../response";
import { TanRequiredError } from "../errors/tan-required-error";
import { SEPAAccount } from "../types";

class TestClient extends Client {
    protected createDialog(): Dialog {
        throw new Error("Not expected.");
    }

    protected createRequest(dialog: Dialog, segments: any[]): Request {
        return new Request({ blz: dialog.blz, name: dialog.name, pin: dialog.pin, systemId: "1", segments });
    }
}

const account: SEPAAccount = {
    iban: "DE02120300000000202051",
    bic: "BYLADEM1001",
    accountNumber: "202051",
    subAccount: "",
    blz: "12030000",
};

function setup(hktanVersion: number, tanMethods: any[], answer = "") {
    const sent: string[][] = [];
    const dialog = new Dialog({ blz: "12030000", name: "user", pin: "pin", systemId: "1" } as any, {
        send: async (request: Request) => {
            sent.push(request.segments.map((segment) => String(segment)));
            return new Response(`HNHBK:1:3+000000000000+300+DIA+1'${answer}`);
        },
    });
    dialog.supportsTransactions = true;
    dialog.hktanVersion = hktanVersion;
    dialog.tanMethods = tanMethods;
    return { dialog, sent };
}

describe("Client.statements with an existing dialog", () => {
    test.each([6, 7])("sends HKTAN version %i along with HKKAZ and keeps the dialog open", async (version) => {
        const { dialog, sent } = setup(version, [{ name: "pushTAN" }]);
        await new TestClient().statements(account, undefined, undefined, dialog);
        expect(sent).toHaveLength(1);
        expect(sent[0]).toHaveLength(2);
        expect(sent[0][0]).toMatch(/^HKKAZ:3:/);
        expect(sent[0][1]).toBe(`HKTAN:4:${version}+4+HKKAZ+++++++++pushTAN'`);
    });

    test("references HKKAZ if no TAN method is known", async () => {
        const { dialog, sent } = setup(7, []);
        await new TestClient().statements(account, undefined, undefined, dialog);
        expect(sent[0][1]).toBe("HKTAN:4:7+4+HKKAZ'");
    });

    test("does not send HKTAN if the bank does not support version 6", async () => {
        const { dialog, sent } = setup(5, [{ name: "pushTAN" }]);
        await new TestClient().statements(account, undefined, undefined, dialog);
        expect(sent[0]).toHaveLength(1);
    });

    test("reports a requested TAN", async () => {
        const { dialog } = setup(
            7,
            [{ name: "pushTAN" }],
            "HIRMS:3:2:4+0030::Auftrag empfangen'HITAN:4:7:4+4++REF123+Bitte bestaetigen'",
        );
        const error = await new TestClient().statements(account, undefined, undefined, dialog).catch((e) => e);
        expect(error).toBeInstanceOf(TanRequiredError);
        expect(error.transactionReference).toBe("REF123");
    });
});
