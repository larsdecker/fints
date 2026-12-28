/**
 * Writing and reading of XML.
 */
import { XMLParser, XMLValidator } from "fast-xml-parser";
import { FINTS_NAMESPACES } from "./constants";

/**
 * XML which must not be escaped again.
 */
export class Xml {
    constructor(public readonly text: string) {}

    public toString(): string {
        return this.text;
    }
}

export type XmlContent = Xml | string | number | boolean | undefined | XmlContent[];

/** Name of an element including the prefix of its namespace. */
export type XmlName = `${keyof typeof FINTS_NAMESPACES}:${string}`;

// Characters which must not be part of an XML document, not even escaped.
// eslint-disable-next-line no-control-regex
const FORBIDDEN_CHARACTERS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/;

export function escapeXml(value: string): string {
    if (FORBIDDEN_CHARACTERS.test(value)) {
        throw new Error("Control characters are not allowed in FinTS 4.1 messages.");
    }
    return value
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&apos;");
}

function serialize(content: XmlContent): string {
    if (content === undefined) return "";
    if (content instanceof Xml) return content.text;
    if (Array.isArray(content)) return content.map(serialize).join("");
    return escapeXml(String(content));
}

/**
 * Create an element. Without any content it is empty, which is how flags are represented.
 */
export function element(name: XmlName, ...content: XmlContent[]): Xml {
    const text = serialize(content);
    return new Xml(text ? `<${name}>${text}</${name}>` : `<${name}/>`);
}

/**
 * Create an element, unless its value is missing.
 */
export function optional(name: XmlName, value: XmlContent): Xml | undefined {
    return value === undefined || value === "" ? undefined : element(name, value);
}

/**
 * Embed a document of another format, e.g. a pain message, into a message.
 */
export function embedDocument(xml: string): Xml {
    return new Xml(xml.replace(/^\uFEFF?\s*<\?xml[^>]*\?>\s*/, "").trim());
}

/** A parsed element, attributes and namespace prefixes are removed. */
export type XmlNode = string | { [name: string]: XmlNode | XmlNode[] };

const parser = new XMLParser({
    ignoreAttributes: true,
    removeNSPrefix: true,
    parseTagValue: false,
    trimValues: true,
});

/**
 * Parse a document into nested objects.
 *
 * Elements are found by their local name. The examples of the specification themselves are not consistent regarding the
 * namespaces, hence banks can't be expected to be.
 */
export function parseXml(xml: string): Record<string, XmlNode> {
    if (/<!DOCTYPE/i.test(xml)) {
        throw new Error("Document type definitions are not allowed in FinTS 4.1 messages.");
    }
    const validation = XMLValidator.validate(xml);
    if (validation !== true) {
        throw new Error(`Invalid XML: ${validation.err.msg}`);
    }
    return parser.parse(xml);
}

/** All elements at the given path, also if a part of it occurs multiple times. */
export function findAll(node: XmlNode | undefined, ...path: string[]): XmlNode[] {
    return path.reduce<XmlNode[]>(
        (nodes, name) =>
            nodes.flatMap((current): XmlNode[] => {
                const value = typeof current === "object" ? current[name] : undefined;
                if (value === undefined) return [];
                return Array.isArray(value) ? value : [value];
            }),
        node === undefined ? [] : [node],
    );
}

export function find(node: XmlNode | undefined, ...path: string[]): XmlNode | undefined {
    return findAll(node, ...path)[0];
}

export function has(node: XmlNode | undefined, ...path: string[]): boolean {
    return findAll(node, ...path).length > 0;
}

/** The text of an element, `undefined` if it is missing or empty. */
export function textOf(node: XmlNode | undefined, ...path: string[]): string | undefined {
    const value = find(node, ...path);
    return typeof value === "string" && value !== "" ? value : undefined;
}

export function textsOf(node: XmlNode | undefined, ...path: string[]): string[] {
    return findAll(node, ...path).filter((value): value is string => typeof value === "string" && value !== "");
}

export function numberOf(node: XmlNode | undefined, ...path: string[]): number | undefined {
    const value = textOf(node, ...path);
    return value === undefined || isNaN(Number(value)) ? undefined : Number(value);
}

/** The names and contents of all child elements. */
export function childrenOf(node: XmlNode | undefined): [string, XmlNode][] {
    if (typeof node !== "object") return [];
    return Object.entries(node).flatMap(([name, value]) =>
        (Array.isArray(value) ? value : [value]).map((child): [string, XmlNode] => [name, child]),
    );
}

/** All texts contained in an element. */
export function allTexts(node: XmlNode | undefined): string[] {
    if (typeof node === "string") return [node];
    return childrenOf(node).flatMap(([, child]) => allTexts(child));
}
