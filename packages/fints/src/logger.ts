export type LogLevel = "verbose" | "warn" | "error";

/**
 * Receives the messages of the library.
 */
export type LogOutput = (level: LogLevel, message: string) => void;

export interface Logger {
    /**
     * Nothing is logged unless this is set to `false`.
     */
    silent: boolean;
    /**
     * Where to write the messages to, the standard error output by default. Can be replaced to use another logger, e.g.
     * `logger.output = (level, message) => winstonLogger.log(level, message)`.
     */
    output: LogOutput;
}

export const logger: Logger = {
    silent: true,
    output: (level, message) => console.error(`${level}: ${message}`),
};

function log(level: LogLevel, args: unknown[]): void {
    if (!logger.silent) {
        logger.output(level, args.map(String).join(" "));
    }
}

export const verbose = (...args: unknown[]) => log("verbose", args);
export const warn = (...args: unknown[]) => log("warn", args);
export const error = (...args: unknown[]) => log("error", args);
