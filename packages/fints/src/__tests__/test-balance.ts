import { Client } from "../client";
import { Dialog } from "../dialog";
import { Request } from "../request";
import { Response } from "../response";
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

function balance(...hisal: string[]) {
    const dialog = new Dialog(
        { blz: "12030000", name: "user", pin: "pin", systemId: "1" } as any,
        {
            send: async () => new Response(`HNHBK:1:3+000000000000+300+DIA+1'${hisal.join("")}`),
        } as any,
    );
    dialog.hisalsVersion = 7;
    return new TestClient().balance(account, dialog);
}

describe("Client.balance", () => {
    const amounts = "+Giro+EUR+C:10,5:EUR:20260101'";

    test("selects the account by IBAN", async () => {
        const result = await balance(
            `HISAL:3:7:3+DE99999999999999999999${amounts.replace("10,5", "99,")}`,
            `HISAL:4:7:3+${account.iban}${amounts}`,
        );
        expect(result.bookedBalance).toBe(10.5);
    });

    test("selects the account by number for older versions", async () => {
        const result = await balance(`HISAL:3:6:3+202051::280:12030000${amounts}`);
        expect(result.bookedBalance).toBe(10.5);
    });

    test("reports a missing balance", async () => {
        await expect(balance()).rejects.toThrow("did not return a balance");
    });
});
