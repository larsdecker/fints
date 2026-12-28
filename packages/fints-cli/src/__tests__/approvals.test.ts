jest.mock("../logger", () => ({ setLevel: jest.fn() }));

const mockClient = {
    accounts: jest.fn(),
    statements: jest.fn(),
    completeDecoupledStatements: jest.fn(),
    directDebit: jest.fn(),
    completeDirectDebit: jest.fn(),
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
    }),
    { virtual: true },
);

import { TanRequiredError } from "fints-lib";
import FetchTransactionsCommand from "../commands/fetch-transactions";
import SubmitDirectDebitCommand from "../commands/submit-direct-debit";

const submission = { endToEndId: "E2E" };
const challenge = (isDecoupled: boolean) =>
    Object.assign(Object.create(TanRequiredError.prototype), {
        directDebitSubmission: submission,
        isDecoupledTan: () => isDecoupled,
    });
const serializer = (value: unknown) => JSON.stringify(value);

describe("approvals in an app", () => {
    let info: jest.SpyInstance;
    let error: jest.SpyInstance;

    beforeEach(() => {
        jest.resetAllMocks();
        mockClient.accounts.mockResolvedValue([{ iban: "DE1" }]);
        info = jest.spyOn(console, "info").mockImplementation(() => undefined);
        error = jest.spyOn(console, "error").mockImplementation(() => undefined);
    });

    afterEach(() => {
        info.mockRestore();
        error.mockRestore();
    });

    test("fetch-transactions waits for every approval and only prints the transactions", async () => {
        const [first, second] = [challenge(true), challenge(true)];
        mockClient.statements.mockRejectedValue(first);
        mockClient.completeDecoupledStatements
            .mockRejectedValueOnce(second)
            .mockResolvedValueOnce([{ transactions: [1] }, { transactions: [2] }]);
        await new FetchTransactionsCommand().execute({ serializer, iban: "DE1" } as any);
        expect(mockClient.statements).toHaveBeenCalledTimes(1);
        expect(mockClient.completeDecoupledStatements.mock.calls).toEqual([[first], [second]]);
        expect(info.mock.calls).toEqual([["[1,2]"]]);
        expect(error).toHaveBeenCalledTimes(2);
    });

    test("fetch-transactions fails if a TAN needs to be entered", async () => {
        const tan = challenge(false);
        mockClient.statements.mockRejectedValue(tan);
        await expect(new FetchTransactionsCommand().execute({ serializer, iban: "DE1" } as any)).rejects.toBe(tan);
    });

    test("submit-direct-debit waits for the approval instead of asking for a TAN", async () => {
        const decoupled = challenge(true);
        mockClient.directDebit.mockRejectedValue(decoupled);
        await new SubmitDirectDebitCommand().execute({
            serializer,
            accountIban: "DE1",
            amount: "1",
            mandateDate: "2026-01-02",
            collectionDate: "2026-02-02",
        } as any);
        expect(mockClient.handleDecoupledTanChallenge).toHaveBeenCalledWith(decoupled);
        expect(mockClient.completeDirectDebit).not.toHaveBeenCalled();
        expect(info).toHaveBeenLastCalledWith('{"endToEndId":"E2E"}');
    });
});
