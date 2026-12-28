import { readFileSync } from "fs";
import { join } from "path";
import { validateXML } from "xmllint-wasm";

const load = (fileName: string) => ({ fileName, contents: readFileSync(join(__dirname, "schemas", fileName), "utf8") });

const schema = load("fints.xsd");
const imports = ["types.xsd", "messages.xsd", "admintransactions.xsd", "transactions.xsd"].map(load);

/** Returns the violations of the schemas. */
export async function validate(xml: string): Promise<string[]> {
    const { errors, valid, rawOutput } = await validateXML({
        xml: { fileName: "message.xml", contents: xml },
        schema,
        preload: imports,
    });
    if (valid) return [];
    return errors.length > 0 ? errors.map(({ message }) => message) : [rawOutput];
}
