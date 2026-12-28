import { error, logger, verbose, warn } from "../logger";

const { output } = logger;

afterEach(() => {
    logger.silent = true;
    logger.output = output;
    jest.restoreAllMocks();
});

test("nothing is logged by default", () => {
    const consoleError = jest.spyOn(console, "error").mockImplementation();
    verbose("message");
    error("message");
    expect(consoleError).not.toHaveBeenCalled();
});

test("messages are written to the standard error output", () => {
    const consoleError = jest.spyOn(console, "error").mockImplementation();
    logger.silent = false;
    verbose("some", "message", 1);
    expect(consoleError.mock.calls).toEqual([["verbose: some message 1"]]);
});

test("the output can be replaced", () => {
    logger.silent = false;
    logger.output = jest.fn();
    verbose("a");
    warn("b");
    error(new Error("c"));
    expect((logger.output as jest.Mock).mock.calls).toEqual([
        ["verbose", "a"],
        ["warn", "b"],
        ["error", "Error: c"],
    ]);
});
