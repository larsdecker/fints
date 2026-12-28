import { NegotiatingClient } from "../../negotiating-client";
import { FinTS4Client } from "../client";
import { FinTS4ResponseError } from "../errors";
import { TestBank } from "./bank";

const bank = new TestBank({ isExempt: true });
let config: ConstructorParameters<typeof NegotiatingClient>[0];

beforeAll(async () => {
    const v4Url = await bank.listen();
    // Nothing listens on the port used for FinTS 3.0.
    const url = "http://127.0.0.1:1/fints";
    config = { blz: "12030000", name: "max", pin: bank.pin, url, v4Url, preferredVersion: "4.1", maxRetries: 0 };
});
afterEach(async () => expect(await bank.takeViolations()).toEqual([]));
afterAll(() => bank.close());

test("uses FinTS 4.1 by HTTP if the bank supports it", async () => {
    const client = new NegotiatingClient(config);
    expect(client.protocolVersion).toBeNull();
    const [account] = await client.accounts();
    expect(client.protocolVersion).toBe("4.1");
    expect(account.iban).toBe("DE02120300000000202051");
    expect(await client.balance(account)).toMatchObject({ bookedBalance: -12.5 });
    expect(await client.statements(account)).toHaveLength(1);
    expect(await client.capabilities()).toMatchObject({ supportsBalance: true });
    expect(new Set(bank.contentTypes)).toEqual(new Set(['application/vnd.fints; charset="UTF-8"']));
});

test("falls back to FinTS 3.0 if the server does not support FinTS 4.1", async () => {
    const client = new NegotiatingClient({ ...config, v4Url: config.url });
    expect(await client.detectVersion()).toBe("3.0");
    await expect(client.accounts()).rejects.toThrow("FinTS request failed");
});

test("does not hide errors of a bank which supports FinTS 4.1", async () => {
    bank.options.transform = (xml) => xml.replace("<m:RespCode>0010", "<m:RespCode>9010");
    const client = new NegotiatingClient(config);
    await expect(client.detectVersion()).rejects.toBeInstanceOf(FinTS4ResponseError);
    bank.options.transform = undefined;
});

test("only uses FinTS 3.0 by default", async () => {
    const client = new NegotiatingClient({ ...config, preferredVersion: undefined });
    expect(await client.detectVersion()).toBe("3.0");
    expect(client.getV4Client()).toBeNull();
    client.forceVersion("4.1");
    expect(client.protocolVersion).toBe("4.1");
    const v4Client = client.getV4Client();
    expect(v4Client).toBeInstanceOf(FinTS4Client);
    client.forceVersion("4.1");
    expect(client.getV4Client()).toBe(v4Client);
});
