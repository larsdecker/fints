import { logger } from "fints-lib";

/**
 * Print the messages of the library. They are written to stderr, as stdout only contains the results.
 */
export function setLevel(isVerbose: boolean) {
    logger.silent = false;
    logger.output = (level, message) => {
        if (level === "verbose" && !isVerbose) {
            return;
        }
        // The Swedish format equals ISO 8601, but in the local time zone.
        const timestamp = new Date().toLocaleString("sv-SE").replace(" ", "T");
        console.error(`${timestamp} - ${level}: ${message}`);
    };
}
