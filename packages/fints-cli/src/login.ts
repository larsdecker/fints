import { Dialog, PinTanClient, SEPAAccount, TanRequiredError } from "fints-lib";
import * as readline from "readline";
import { Writable } from "stream";

export function prompt(question: string, output: Writable = process.stdout): Promise<string> {
    const rl = readline.createInterface({ input: process.stdin, output });
    return new Promise((resolve) => {
        rl.question(question, (answer) => {
            rl.close();
            resolve(answer.trim());
        });
    });
}

export interface Login {
    accounts: SEPAAccount[];
    /**
     * Only set if the bank required a TAN or an approval for the login. It needs to be passed to all further calls then,
     * as the bank would ask for another one otherwise.
     */
    dialog?: Dialog;
}

/**
 * Fetch the accounts. Everything is written to stderr, as stdout only contains the result of the command.
 */
export async function login(client: PinTanClient): Promise<Login> {
    try {
        return { accounts: await client.accounts() };
    } catch (error) {
        if (!(error instanceof TanRequiredError)) {
            throw error;
        }
        console.error(error.challengeText || error.message);
        let { dialog } = error;
        if (error.isDecoupledTan()) {
            console.error("Please approve the login in your banking app.");
            await client.handleDecoupledTanChallenge(error);
        } else {
            const tan = await prompt("Please enter TAN for the login: ", process.stderr);
            if (!tan) {
                throw new Error("A TAN is required for the login.");
            }
            dialog = await client.completeLogin(dialog, error.transactionReference, tan);
        }
        return { accounts: await client.accounts(dialog), dialog };
    }
}

/**
 * End the dialog of a login if it is still open.
 */
export async function logout({ dialog }: Login): Promise<void> {
    if (!dialog || dialog.dialogId === "0") {
        return;
    }
    try {
        await dialog.end();
    } catch {
        // The result was received already, this must not look like a failure.
    }
}
