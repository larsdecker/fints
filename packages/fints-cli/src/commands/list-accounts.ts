import { PinTanClient } from "fints-lib";
import { login, logout } from "../login";
import { setLevel } from "../logger";
import { Command, command, metadata } from "clime";
import { BaseConfig } from "../config";

@command({ description: "List the accounts available for the specified user." })
export default class extends Command {
    @metadata
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    public async execute({ verbose, json, serializer, ...config }: BaseConfig) {
        setLevel(verbose);
        const client = new PinTanClient(config);
        const session = await login(client);
        await logout(session);
        console.info(serializer(session.accounts));
    }
}
