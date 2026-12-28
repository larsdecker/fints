import { verbose, warn } from "fints-lib";
import { setLevel } from "../logger";

test.each([
    [true, ["verbose: details", "warn: problem"]],
    [false, ["warn: problem"]],
])("with verbose = %s", (isVerbose, expected) => {
    const consoleError = jest.spyOn(console, "error").mockImplementation();
    setLevel(isVerbose);
    verbose("details");
    warn("problem");
    const messages = consoleError.mock.calls.map(([message]) => message);
    consoleError.mockRestore();
    expect(messages.map((message) => message.replace(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d - /, ""))).toEqual(expected);
});
