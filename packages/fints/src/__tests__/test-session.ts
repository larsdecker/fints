import { PinTanClient, PinTanClientConfig } from "../pin-tan-client";
import { Request } from "../request";
import { Response } from "../response";
import { BankSession } from "../session";

const config: PinTanClientConfig = { blz: "12030000", name: "user", pin: "secret-pin", url: "http://127.0.0.1:1" };

const message = (...segments: string[]) =>
    `HNHBK:1:3+000000000100+300+D1+1'HIRMG:2:2+0010::ok'${segments.join("")}HNHBS:9:1+1'`;
const method = (id: string, name: string) =>
    `${id}:2:T${id}:Decoupled::${name}:::${name}:2048:N:1:N:0:0:N:N:00:0:N:1:180:5:2:J:J`;
const allowed = (...ids: string[]) => `HIRMS:3:2:4+3920::Verfahren:${ids.join(":")}'`;
const bpd = (version: number, hikazs = 7) =>
    [
        `HIBPA:4:3:4+${version}+280:12030000+Bank+1+1+300+0'`,
        `HIKAZS:5:${hikazs}:4+1+1+0+365:N:N'`,
        "HITABS:5:4:4+1+1+0'HITABS:5:5:4+1+1+0'HITABS:5:9:4+1+1+0'",
        `HITANS:6:7:4+1+1+0+J:N:0:${method("921", "pushTAN")}:${method("922", "appTAN")}'`,
    ].join("");
const upd = (version: number, name: string) =>
    `HIUPA:7:4:4+user+${version}+0'HIUPD:8:6:4+1::280:12030000+DE111+user+1+EUR+${name}++Giro'`;
const sync = message(allowed("921", "922"), bpd(5), upd(3, "Max"), "HISYN:8:4:5+SYS?+1'");

function setup(replies: string[], options: Partial<PinTanClientConfig> = {}) {
    const client = new PinTanClient({ ...config, ...options });
    const sent: string[] = [];
    (client as any).connection = {
        send: async (request: Request) => {
            sent.push(String(request));
            return new Response(replies.shift() ?? message());
        },
    };
    return { client, sent };
}

async function createSession(): Promise<BankSession> {
    const { client } = setup([sync]);
    return JSON.parse(JSON.stringify(await client.synchronize()));
}

describe("stored session", () => {
    test("is unavailable before the first contact and contains no PIN", async () => {
        const { client } = setup([sync]);
        expect(client.session).toBeUndefined();
        await client.capabilities();
        expect(client.session).toMatchObject({
            blz: "12030000",
            name: "user",
            systemId: "SYS?+1",
            bpdVersion: 5,
            updVersion: 3,
            allowedTanMethodIds: ["921", "922"],
        });
        expect(JSON.stringify(client.session)).not.toContain("secret-pin");
    });

    test("replaces the synchronisation and sends the known versions", async () => {
        const { client, sent } = setup([], { session: await createSession() });
        await client.createDialog().init();
        expect(sent).toHaveLength(1);
        expect(sent[0]).toContain("+user+SYS?+1+1'HKVVB:4:3+5+3+0+");
        expect(sent[0]).toContain("PIN:2+921+");
        expect((await client.capabilities()).supportsTransactions).toBe(true);
        expect(sent).toHaveLength(1);
    });

    test("is used by later dialogs of the same client", async () => {
        const { client, sent } = setup([sync]);
        await client.tanMethods();
        await client.tanMethods();
        expect(sent.filter((request) => request.includes("HKSYN"))).toHaveLength(1);
    });

    test("is updated if the bank sends newer parameters", async () => {
        const { client } = setup([message(allowed("922"), bpd(6, 6), upd(4, "Moritz"))], {
            session: await createSession(),
        });
        await client.createDialog().init();
        expect(client.session).toMatchObject({ bpdVersion: 6, updVersion: 4, allowedTanMethodIds: ["922"] });
        expect(client.session.parameters.hikazsVersion).toBe(6);
        expect(client.session.accounts[0].accountOwnerName1).toBe("Moritz");
        expect(client.session.systemId).toBe("SYS?+1");
    });

    test("keeps the allowed TAN methods if new parameters arrive without them", async () => {
        const { client } = setup([message(bpd(6))], { session: await createSession() });
        await client.createDialog().init();
        expect(client.session).toMatchObject({ bpdVersion: 6, updVersion: 3, allowedTanMethodIds: ["921", "922"] });
    });

    test("does not fail an order because the selected TAN method is missing in the response", async () => {
        const { client } = setup([message(allowed("921"))], { session: await createSession(), tanMethodId: "922" });
        const dialog = client.createDialog();
        await dialog.init();
        expect(dialog.tanMethods[0].securityFunction).toBe("922");
    });

    test("does not change with the object passed by the caller", async () => {
        const session = await createSession();
        const { client } = setup([message(bpd(6))], { session });
        await client.createDialog().init();
        expect(session.bpdVersion).toBe(5);
    });

    test("is rejected for a different bank, user or format", async () => {
        const session = await createSession();
        expect(() => setup([], { session, blz: "1" }).client.createDialog()).toThrow("different bank or user");
        expect(() => setup([], { session, name: "other" }).client.createDialog()).toThrow("different bank or user");
        const unknown = { ...session, formatVersion: 2 } as any;
        expect(() => setup([], { session: unknown }).client.createDialog()).toThrow("Unsupported session format 2");
    });

    test("is replaced if the selected TAN method was activated later", async () => {
        const session = { ...(await createSession()), allowedTanMethodIds: ["921"] };
        const { client, sent } = setup([sync], { session, tanMethodId: "922" });
        expect((await client.tanMethods())[0].securityFunction).toBe("922");
        expect(sent[0]).toContain("HKSYN");
    });

    test("is replaced by synchronize()", async () => {
        const { client, sent } = setup([sync.replace("SYS?+1", "SYS2")], { session: await createSession() });
        expect((await client.synchronize()).systemId).toBe("SYS2");
        expect(sent[0]).toContain("+user+0+1'HKVVB:4:3+0+0+0+");
        expect(client.session.systemId).toBe("SYS2");
    });
});

describe("tanMedia()", () => {
    const v5 =
        "HITAB:4:5:3+0+B:1:921:::::::::::My phone::::::::+M:2::::::::::::Old ?+ phone:***89:::::::" +
        "+G:3::4711:1::1::280:12030000::::Card'";

    test("queries the media in a dialog opened for HKTAB", async () => {
        const { client, sent } = setup([message(), message(v5)], {
            session: await createSession(),
            tanMedium: "Outdated",
        });
        expect(await client.tanMedia()).toEqual([
            { name: "My phone", mediumClass: "B", isActive: true, securityFunction: "921" },
            { name: "Old + phone", mediumClass: "M", isActive: false, phoneNumber: "***89" },
            { name: "Card", mediumClass: "G", isActive: true, cardNumber: "4711" },
        ]);
        expect(sent[0]).toContain("HKTAN:5:7+4+HKTAB'");
        expect(sent[1]).toContain("HKTAB:3:5+0+A'");
        expect(sent[1]).not.toContain("HKTAN");
        expect(sent[2]).toContain("HKEND");
    });

    test("understands version 4", async () => {
        const session = await createSession();
        session.parameters.hktabVersion = 4;
        const v4 = "HITAB:5:4:3+0+M:1:::::::::::Media1:***12:::::::'";
        const { client, sent } = setup([message(), message(v4)], { session });
        expect(await client.tanMedia()).toEqual([
            { name: "Media1", mediumClass: "M", isActive: true, phoneNumber: "***12" },
        ]);
        expect(sent[1]).toContain("HKTAB:3:4+0+A'");
    });

    test("returns an empty list if there are no media", async () => {
        const { client } = setup([message(), message("HITAB:4:5:3+0'")], { session: await createSession() });
        expect(await client.tanMedia()).toEqual([]);
    });

    test("fails without contacting the bank if it is not supported", async () => {
        const session = await createSession();
        session.parameters.hktabVersion = 0;
        const { client, sent } = setup([], { session });
        await expect(client.tanMedia()).rejects.toThrow("not supported");
        expect(sent).toHaveLength(0);
    });
});
