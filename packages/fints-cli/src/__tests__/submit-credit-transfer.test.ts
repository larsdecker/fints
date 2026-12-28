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
    creditTransfer: jest.fn(),
    confirmCreditTransfer: jest.fn(),
    completeCreditTransfer: jest.fn(),
    handleDecoupledTanChallenge: jest.fn(),
};

jest.mock(
    "fints-lib",
    () => ({
        __esModule: true,
        PinTanClient: jest.fn().mockImplementation(() => mockClient),
        TanRequiredError: class extends Error {},
        VopConfirmationRequiredError: class extends Error {},
    }),
    { virtual: true },
);

import { TanRequiredError, VopConfirmationRequiredError } from "fints-lib";
import SubmitCreditTransferCommand from "../commands/submit-credit-transfer";

const submission = { endToEndId: "E2E" };
const dialog = { end: jest.fn() };
const deviation = Object.assign(Object.create(VopConfirmationRequiredError.prototype), {
    dialog,
    creditTransferSubmission: submission,
    vopResult: {
        result: "closeMatch",
        suggestedName: "Erika Musterfrau",
        notice: "<p>Achtung<br><b>Haftung</b> bei Betrag < 5</p>",
        isNoticeHtml: true,
    },
});
const challenge = (isDecoupled: boolean) =>
    Object.assign(Object.create(TanRequiredError.prototype), {
        dialog,
        transactionReference: "REF",
        creditTransferSubmission: submission,
        isDecoupledTan: () => isDecoupled,
    });

describe("submit-credit-transfer command", () => {
    let info: jest.SpyInstance;
    let error: jest.SpyInstance;
    const run = () =>
        new SubmitCreditTransferCommand().execute({
            serializer: (value: unknown) => JSON.stringify(value),
            accountIban: "DE1",
            debtorName: "Max",
            creditorName: "Erik Musterfrau",
            creditorIban: "DE2",
            amount: "1",
        } as any);
    const output = () => info.mock.calls.flat().join("\n");

    beforeEach(() => {
        jest.resetAllMocks();
        mockClient.accounts.mockResolvedValue([{ iban: "DE1" }]);
        const { PinTanClient } = jest.requireMock("fints-lib");
        PinTanClient.mockImplementation(() => mockClient);
        info = jest.spyOn(console, "info").mockImplementation(() => undefined);
        error = jest.spyOn(console, "error").mockImplementation(() => undefined);
    });

    afterEach(() => {
        info.mockRestore();
        error.mockRestore();
    });

    test.each(["", "y", "no"])("discards a deviating transfer if the user answers '%s'", async (answer) => {
        mockClient.creditTransfer.mockRejectedValue(deviation);
        question.mockReturnValue(answer);
        await run();
        expect(mockClient.confirmCreditTransfer).not.toHaveBeenCalled();
        expect(dialog.end).toHaveBeenCalled();
        expect(output()).toContain("Erika Musterfrau");
        expect(output()).toContain("Achtung\nHaftung bei Betrag  5");
        expect(error).toHaveBeenCalledWith("The transfer was not executed.");
    });

    test("confirms a deviating transfer and asks for the TAN afterwards", async () => {
        mockClient.creditTransfer.mockRejectedValue(deviation);
        mockClient.confirmCreditTransfer.mockRejectedValue(challenge(false));
        mockClient.completeCreditTransfer.mockResolvedValue({ ...submission, status: "executed" });
        question.mockReturnValueOnce("yes").mockReturnValueOnce("123456");
        await run();
        expect(mockClient.confirmCreditTransfer).toHaveBeenCalledWith(dialog, submission);
        expect(mockClient.completeCreditTransfer).toHaveBeenCalledWith(dialog, "REF", "123456", submission);
        expect(output()).toContain('"status":"executed"');
    });

    test("waits for the approval in the app instead of asking for a TAN", async () => {
        const decoupled = challenge(true);
        mockClient.creditTransfer.mockRejectedValue(decoupled);
        await run();
        expect(mockClient.handleDecoupledTanChallenge).toHaveBeenCalledWith(decoupled);
        expect(question).not.toHaveBeenCalled();
        expect(output()).toContain("E2E");
    });
});
