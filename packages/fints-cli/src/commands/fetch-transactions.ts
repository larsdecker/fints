import { subMonths } from "date-fns";
import { Dialog, PinTanClient, SEPAAccount, Statement, TanRequiredError } from "fints-lib";
import { login, logout } from "../login";
import { setLevel } from "../logger";
import { Command, command, metadata, option } from "clime";
import { BaseConfig } from "../config";
import { Transaction } from "mt940-js";

export class FetchStatementOptions extends BaseConfig {
    @option({ required: true, flag: "i", description: "IBAN of the account to fetch." })
    public iban: string;

    @option({ flag: "s", description: "Date of earliest transaction to fetch." })
    public start: string;

    @option({ flag: "e", description: "Date of latest transaction to fetch." })
    public end: string;
}

async function fetchStatements(
    client: PinTanClient,
    account: SEPAAccount,
    startDate: Date,
    endDate: Date,
    dialog?: Dialog,
): Promise<Statement[]> {
    let challenge: TanRequiredError | undefined;
    while (true) {
        try {
            return await (challenge
                ? client.completeDecoupledStatements(challenge)
                : client.statements(account, startDate, endDate, dialog));
        } catch (error) {
            if (!(error instanceof TanRequiredError) || !error.isDecoupledTan()) {
                throw error;
            }
            // Not on stdout, which only contains the transactions.
            console.error("Please approve the request in your banking app.");
            challenge = error;
        }
    }
}

@command({ description: "Fetch the statements for a specified account." })
export default class extends Command {
    @metadata
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    public async execute({ verbose, json, serializer, iban, start, end, ...config }: FetchStatementOptions) {
        const endDate = end ? new Date(end) : new Date();
        if (isNaN(endDate.getTime())) {
            console.error("Invalid start date specified.");
            return;
        }
        const startDate = start ? new Date(start) : subMonths(endDate, 1);
        if (isNaN(startDate.getTime())) {
            console.error("Invalid end date specified.");
            return;
        }
        if (endDate < startDate) {
            console.error("The end date must be after the start date.");
            return;
        }
        setLevel(verbose);
        const client = new PinTanClient(config);
        const session = await login(client);
        const { accounts, dialog } = session;
        const account = accounts.find((current: any) => current.iban === iban);
        if (!account) {
            console.error("No account with specified iban found.");
            return;
        }
        const statements = await fetchStatements(client, account, startDate, endDate, dialog);
        await logout(session);
        console.info(
            serializer(
                statements.reduce((result: Transaction[], statement: any) => {
                    result.push(...statement.transactions);
                    return result;
                }, []),
            ),
        );
    }
}
