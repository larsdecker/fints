import { PinTanClient } from "fints-lib";
import { login, logout } from "../login";
import { setLevel } from "../logger";
import { Command, command, metadata, option } from "clime";
import { BaseConfig } from "../config";

export class ListHoldingsOptions extends BaseConfig {
    @option({ required: true, flag: "i", description: "IBAN of the account to fetch." })
    public iban: string;
}

@command({ description: "List the holdings for a specified depot account." })
export default class extends Command {
    @metadata
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    public async execute({ verbose, json, serializer, iban, ...config }: ListHoldingsOptions) {
        setLevel(verbose);
        const client = new PinTanClient(config);
        const session = await login(client);
        const { accounts, dialog } = session;
        const account = accounts.find((current: any) => current.iban === iban);
        if (!account) {
            console.error("No account with specified iban found.");
            return;
        }
        try {
            const holdings = await (client as any).holdings(account, dialog);
            await logout(session);
            console.info(serializer(holdings));
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            console.error(message);
        }
    }
}
