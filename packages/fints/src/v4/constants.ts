/**
 * Constants of the FinTS 4.1 protocol.
 *
 * The comments of this directory refer to the documents of the German Banking Industry Committee:
 * [Syntax] XML-Syntax 4.1 FV (2018-02-23), [Formals] (2017-10-06), [PINTAN] Security PIN/TAN and
 * [Messages] Multibankfähige Geschäftsvorfälle (2016-07-25), see https://www.fints.org.
 */
export const FINTS_VERSION = "4.1";

/**
 * The namespaces of [Syntax] II.4 together with the prefixes recommended there. An element belongs to the schema which
 * declares it, hence a structure declared by one schema can contain elements of another one.
 */
export const FINTS_NAMESPACES = {
    /** Structure of the messages. */
    fintsmsg: "http://www.fints.org/spec/xmlschema/4.1.1/messages",
    /** Reused data structures, e.g. accounts and amounts. */
    fintstype: "http://www.fints.org/spec/xmlschema/4.1.1/types",
    /** Administrative orders, e.g. distributed signatures. */
    fintsadmin: "http://www.fints.org/spec/xmlschema/4.1.1/admintransactions",
    /** Business transactions. */
    fintstrans: "http://www.fints.org/spec/xmlschema/4.1.1/transactions",
} as const;

/** [Syntax] II.2 */
export const FINTS_CONTENT_TYPE = 'application/vnd.fints; charset="UTF-8"';

export const COUNTRY_CODE = "280";

export const LANG_DE = "de";

export const CAMT_052_NAMESPACE = "urn:iso:std:iso:20022:tech:xsd:camt.052.001.02";
export const CAMT_053_NAMESPACE = "urn:iso:std:iso:20022:tech:xsd:camt.053.001.02";

/** Used unless the bank lists the supported formats. */
export const DEFAULT_PAIN_001 = "urn:iso:std:iso:20022:tech:xsd:pain.001.001.03";
export const DEFAULT_PAIN_008 = "urn:iso:std:iso:20022:tech:xsd:pain.008.001.02";

/**
 * The security function of the one-step procedure. Only used to ask for the procedures the user may use, as described
 * in [PINTAN] II.4.2.1.
 */
export const ONE_STEP_OPTION = "999";

/** Return codes with a special meaning, see [Formals] II.11 and [PINTAN] II.5. */
export const CODE_APPROVAL_REQUIRED = "0030";
export const CODE_NO_ENTRIES = "3010";
export const CODE_MORE_ENTRIES = "3040";
export const CODE_NO_APPROVAL_REQUIRED = "3076";
export const CODE_ALLOWED_OPTIONS = "3920";
export const CODE_STATUS_UNKNOWN = "9000";
export const CODE_PARTIALLY_FAULTY = "9050";
export const CODE_DIALOG_ABORTED = "9800";
export const CODE_ONE_STEP_NOT_ALLOWED = "9955";
