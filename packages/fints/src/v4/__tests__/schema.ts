import { readFileSync } from "fs";
import { join } from "path";
import { validateXML } from "xmllint-wasm";

const load = (fileName: string) => ({ fileName, contents: readFileSync(join(__dirname, "schemas", fileName), "utf8") });

const schema = load("fints.xsd");
const imports = ["types.xsd", "messages.xsd", "admintransactions.xsd", "transactions.xsd"].map(load);

/** Returns the violations of the schemas. Validates all messages at once, as each start of xmllint takes a while. */
export async function validate(messages: { fileName: string; contents: string }[]): Promise<string[]> {
    if (messages.length === 0) return [];
    const { errors, valid, rawOutput } = await validateXML({ xml: messages, schema, preload: imports });
    if (valid) return [];
    return errors.length > 0 ? errors.map(({ rawMessage }) => rawMessage) : [rawOutput];
}
