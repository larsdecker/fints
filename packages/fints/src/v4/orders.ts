/**
 * The orders ([Messages] III and [Syntax] III.7).
 *
 * The namespace of an element depends on the schema which declares it: the fields of an order belong to the order, but
 * the fields of a reused structure like an account belong to the types.
 */
import { SEPAAccount } from "../types";
import { bankId, formatDate } from "./request-message";
import { element, embedDocument, optional, Xml, XmlName } from "./xml";

export interface Order {
    /** Name including the version, e.g. "AcctBal_2". */
    name: string;
    xml: Xml;
    /** Whether the order must not be sent twice. */
    isPayment?: boolean;
}

/** The type `acct`. */
function nationalAccount({ accountNumber, subAccount, blz }: SEPAAccount): Xml[] {
    return [
        element("fintstype:AcctNo", accountNumber),
        optional("fintstype:SubAcctCharacteristic", subAccount),
        element("fintstype:BankID", bankId(blz)),
    ];
}

/** The type `intlacct`. */
function internationalAccount(account: SEPAAccount): Xml {
    if (account.iban && account.bic) {
        const iban = account.iban.replace(/\s/g, "").toUpperCase();
        return element(
            "fintstype:IntlAcctInfo",
            element("fintstype:IBAN", iban),
            element("fintstype:BIC", account.bic),
        );
    }
    return element("fintstype:NationalAcctInfo", nationalAccount(account));
}

const orderingAccount = (account: SEPAAccount) =>
    element("fintstrans:OrderingCustIntlAcct", internationalAccount(account));

export interface PageOptions {
    /** The position to continue at, provided by the bank. */
    scrollReference?: string;
}

export interface PeriodOptions extends PageOptions {
    startDate?: Date;
    endDate?: Date;
}

const period = ({ startDate, endDate, scrollReference }: PeriodOptions) => [
    optional("fintstrans:StartDate", startDate && formatDate(startDate)),
    optional("fintstrans:EndDate", endDate && formatDate(endDate)),
    optional("fintstrans:ScrollRef", scrollReference),
];

export function balanceOrder(account: SEPAAccount, { scrollReference }: PageOptions = {}): Order {
    return {
        name: "AcctBal_2",
        xml: element(
            "fintstrans:AcctBal_2_Req",
            orderingAccount(account),
            element("fintstrans:All_Acct", false),
            optional("fintstrans:ScrollRef", scrollReference),
        ),
    };
}

export function camtOrder(account: SEPAAccount, camtFormat: string, options: PeriodOptions = {}): Order {
    return {
        name: "AcctMvmtsSpecifiedPeriodCamt_1",
        xml: element(
            "fintstrans:AcctMvmtsSpecifiedPeriodCamt_1_Req",
            orderingAccount(account),
            element("fintstrans:CamtDescriptor", camtFormat),
            element("fintstrans:All_Acct", false),
            period(options),
        ),
    };
}

export function mt940Order(account: SEPAAccount, options: PeriodOptions = {}): Order {
    return {
        name: "AcctMvmtsSpecifiedPeriod_2",
        xml: element(
            "fintstrans:AcctMvmtsSpecifiedPeriod_2_Req",
            orderingAccount(account),
            element("fintstrans:All_Acct", false),
            period(options),
        ),
    };
}

export function holdingsOrder(account: SEPAAccount, { scrollReference }: PageOptions = {}): Order {
    return {
        name: "PortfList_1",
        xml: element(
            "fintstrans:PortfList_1_Req",
            element("fintstrans:Portf", nationalAccount(account)),
            optional("fintstrans:ScrollRef", scrollReference),
        ),
    };
}

export type PaymentOrderName =
    | "SEPASingRemitt_1"
    | "SubmitPostdatedSEPASingRemitt_1"
    | `SubmitPostdatedSEPA${"" | "B2B" | "COR1"}SingDirDeb_${1 | 2}`;

export function paymentOrder(name: PaymentOrderName, account: SEPAAccount, pain: string): Order {
    return {
        name,
        isPayment: true,
        xml: element(
            `fintstrans:${name}_Req` as XmlName,
            orderingAccount(account),
            element("fintstrans:SEPAPainMsg", embedDocument(pain)),
        ),
    };
}

/** All media of all classes, including those which are not activated yet. */
export function tanMediaOrder(): Order {
    return {
        name: "DisplayTANGeneratorList_5",
        xml: element(
            "fintsadmin:DisplayTANGeneratorList_5_Req",
            element("fintsadmin:TANMediumType", "0"),
            element("fintsadmin:TANMediumClass", "A"),
        ),
    };
}

/**
 * First step to approve an order by a TAN: submit it without TAN and request a challenge ([PINTAN] II.4.1.1).
 */
export function submitForApproval(order: Order): Xml {
    return element(
        "fintsadmin:DistSigsSubmit_2_Req",
        element("fintsadmin:SignerInfo", element("fintsadmin:SigsNotComplete")),
        element("fintsadmin:TextRef", order.name),
        element("fintsadmin:BusinessTransData", order.xml),
    );
}

/**
 * Second step to approve an order or the login: the message with this order contains the TAN.
 */
export function approve(orderReference: string): Xml {
    return element("fintsadmin:DistSigsSign_2_Req", element("fintsadmin:DistSigsID", orderReference));
}
