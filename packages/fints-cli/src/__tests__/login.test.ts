jest.mock("../logger", () => ({ setLevel: jest.fn() }));

const question = jest.fn();
jest.mock("readline", () => ({
    createInterface: () => ({
        question: (text: string, cb: (answer: string) => void) => cb(question(text)),
        close: jest.fn(),
    }),
}));

const mockClient = {
    accounts: jest.fn(),
    balance: jest.fn(),
    holdings: jest.fn(),
    statements: jest.fn(),
    creditTransfer: jest.fn(),
    completeCreditTransfer: jest.fn(),
    directDebit: jest.fn(),
    completeLogin: jest.fn(),
    handleDecoupledTanChallenge: jest.fn(),
};

jest.mock(
    "fints-lib",
    () => ({
        __esModule: true,
        PinTanClient: function () {
            return mockClient;
        },
        TanRequiredError: class extends Error {},
        VopConfirmationRequiredError: class extends Error {},
    }),
    { virtual: true },
);

import { TanRequiredError } from "fints-lib";
import FetchTransactionsCommand from "../commands/fetch-transactions";
import GetBalanceCommand from "../commands/get-balance";
import ListAccountsCommand from "../commands/list-accounts";
import ListHoldingsCommand from "../commands/list-holdings";
import SubmitCreditTransferCommand from "../commands/submit-credit-transfer";
import SubmitDirectDebitCommand from "../commands/submit-direct-debit";

const account = { iban: "DE1" };
const commands = {
    "list-accounts": ListAccountsCommand,
    "get-balance": GetBalanceCommand,
    "list-holdings": ListHoldingsCommand,
    "fetch-transactions": FetchTransactionsCommand,
    "submit-credit-transfer": SubmitCreditTransferCommand,
    "submit-direct-debit": SubmitDirectDebitCommand,
};
const run = (name: keyof typeof commands) =>
    new commands[name]().execute({
        serializer: (value: unknown) => JSON.stringify(value),
        iban: "DE1",
        accountIban: "DE1",
        debtorName: "Max",
        creditorName: "Erika",
        creditorIban: "DE2",
        amount: "1",
        mandateDate: "2026-01-02",
        collectionDate: "2026-02-02",
    } as any);

describe("a login which requires an approval", () => {
    let dialog: any;
    let info: jest.SpyInstance;
    let error: jest.SpyInstance;
    const challenge = (isDecoupled: boolean, properties = {}) =>
        Object.assign(Object.create(TanRequiredError.prototype), {
            dialog,
            transactionReference: "REF",
            isDecoupledTan: () => isDecoupled,
            ...properties,
        });

    beforeEach(() => {
        jest.resetAllMocks();
        dialog = {
            dialogId: "D1",
            end: jest.fn(async () => {
                dialog.dialogId = "0";
            }),
        };
        mockClient.accounts.mockImplementation(async (existing) => {
            if (!existing) {
                throw challenge(true);
            }
            return [account];
        });
        mockClient.balance.mockResolvedValue("RESULT");
        mockClient.holdings.mockResolvedValue("RESULT");
        mockClient.statements.mockResolvedValue([{ transactions: ["RESULT"] }]);
        mockClient.creditTransfer.mockResolvedValue("RESULT");
        mockClient.directDebit.mockResolvedValue("RESULT");
        info = jest.spyOn(console, "info").mockImplementation(() => undefined);
        error = jest.spyOn(console, "error").mockImplementation(() => undefined);
    });

    afterEach(() => {
        info.mockRestore();
        error.mockRestore();
    });

    test.each([
        ["list-accounts", mockClient.accounts],
        ["get-balance", mockClient.balance],
        ["list-holdings", mockClient.holdings],
        ["fetch-transactions", mockClient.statements],
        ["submit-credit-transfer", mockClient.creditTransfer],
        ["submit-direct-debit", mockClient.directDebit],
    ] as [keyof typeof commands, jest.Mock][])("is continued by %s in the same dialog", async (name, method) => {
        await run(name);
        expect(mockClient.handleDecoupledTanChallenge).toHaveBeenCalledTimes(1);
        expect(method.mock.calls.pop().pop()).toBe(dialog);
        expect(dialog.end).toHaveBeenCalledTimes(1);
        // Only the result, so that it can be processed by other programs.
        expect(info).toHaveBeenCalledTimes(1);
    });

    test("continues with the dialog returned after a TAN was entered", async () => {
        const authenticated = { dialogId: "D1", end: jest.fn() };
        mockClient.accounts.mockReset().mockRejectedValueOnce(challenge(false)).mockResolvedValueOnce([account]);
        mockClient.completeLogin.mockResolvedValue(authenticated);
        question.mockReturnValue("123456");
        await run("get-balance");
        expect(mockClient.completeLogin).toHaveBeenCalledWith(dialog, "REF", "123456");
        expect(mockClient.balance).toHaveBeenCalledWith(account, authenticated);
    });

    test("fails if no TAN was entered", async () => {
        mockClient.accounts.mockReset().mockRejectedValue(challenge(false));
        question.mockReturnValue("");
        await expect(run("get-balance")).rejects.toThrow("A TAN is required for the login.");
        expect(mockClient.completeLogin).not.toHaveBeenCalled();
    });

    test("does not end the dialog again after the TAN of a transfer", async () => {
        const submission = { endToEndId: "E2E" };
        mockClient.creditTransfer.mockRejectedValue(challenge(false, { creditTransferSubmission: submission }));
        mockClient.completeCreditTransfer.mockResolvedValue(submission);
        question.mockReturnValue("123456");
        await run("submit-credit-transfer");
        expect(mockClient.completeCreditTransfer).toHaveBeenCalledWith(dialog, "REF", "123456", submission);
        expect(dialog.end).not.toHaveBeenCalled();
    });

    test("shows the result even if ending the dialog fails", async () => {
        dialog.end.mockRejectedValue(new Error("reset"));
        await run("submit-credit-transfer");
        expect(info).toHaveBeenLastCalledWith('"RESULT"');
    });
});
