/**
 * The characters every German bank has to accept in names and remittance information.
 * Other characters may be replaced or lead to a rejection (DFÜ-Abkommen Anlage 3, chapter "Zeichensatz").
 */
const UNSUPPORTED_IN_TEXT = /[^A-Za-z0-9/\-?:().,'+ ÄÖÜäöüß&*$%]/gu;

/**
 * Identifiers, e.g. of a message or mandate, only support the basic character set.
 */
const UNSUPPORTED_IN_IDENTIFIER = /[^A-Za-z0-9/\-?:().,'+ ]/gu;

function ensureCharacters(value: string, unsupported: RegExp, description: string, hint = ""): void {
    // Umlauts may be composed of two characters.
    const characters = Array.from(new Set(value.normalize("NFC").match(unsupported) ?? []));
    if (characters.length > 0) {
        const list = characters.map((character) => JSON.stringify(character)).join(", ");
        throw new Error(`${description} contains characters which are not supported by SEPA: ${list}.${hint}`);
    }
}

export function ensureSepaText(value: string, description: string): void {
    ensureCharacters(value, UNSUPPORTED_IN_TEXT, description, " Use toSepaText() to replace them.");
}

export function ensureSepaIdentifier(value: string, description: string): void {
    ensureCharacters(value, UNSUPPORTED_IN_IDENTIFIER, description);
    if (/^\/|\/\/|\/$/.test(value)) {
        throw new Error(`${description} must not start or end with a slash or contain two consecutive slashes.`);
    }
}

/**
 * Mostly follows the conversion table of the European Payments Council (EPC217-08).
 */
const REPLACEMENTS: Record<string, string> = Object.fromEntries(
    [
        ['‘’‚‛`´"“”„«»', "'"],
        ["‐‑‒–—−_~", "-"],
        ["[{", "("],
        ["]}", ")"],
        ["\\|", "/"],
        [";", ","],
        ["…", "..."],
        ["€", "EUR"],
        ["Øø", "Oo"],
        ["Łł", "Ll"],
        ["Đđ", "Dd"],
        ["ı", "i"],
        ["Æ", "AE"],
        ["æ", "ae"],
        ["Œ", "OE"],
        ["œ", "oe"],
        ["ẞ", "SS"],
    ].flatMap(([from, to]) => {
        const characters = Array.from(from);
        // Letters are listed in pairs of upper and lower case.
        const isPair = characters.length === 2 && /^[A-Z][a-z]$/.test(to);
        return characters.map((character, index) => [character, isPair ? to[index] : to]);
    }),
);

/**
 * Replace all characters which are not supported in names and remittance information of SEPA orders,
 * e.g. "Café – Zoë" becomes "Cafe - Zoe". Umlauts are kept. Characters without a counterpart become a dot.
 *
 * Show the result to the user before submitting an order, as it can differ from what was entered.
 */
export function toSepaText(text: string): string {
    return text
        .normalize("NFC")
        .replace(/\s+/g, " ")
        .trim()
        .replace(UNSUPPORTED_IN_TEXT, (character) => {
            const replacement = REPLACEMENTS[character] ?? character.normalize("NFD").replace(/\p{M}/gu, "");
            return replacement.replace(UNSUPPORTED_IN_TEXT, ".");
        });
}
