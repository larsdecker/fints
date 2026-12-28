import { createServer, Server } from "http";
import { AddressInfo } from "net";
import { XMLParser } from "fast-xml-parser";
import { FINTS_NAMESPACES } from "../constants";
import { FinTS4Connection } from "../types";
import { childrenOf, find, has, parseXml, textOf, XmlNode } from "../xml";
import { validate } from "./schema";

const b64 = (value: string) => Buffer.from(value, "utf8").toString("base64");
const bankId = "<t:CountryCode>280</t:CountryCode><t:BankCode>12345678</t:BankCode>";
const intlAccount =
    "<t:IntlAcctInfo><t:IBAN>DE02120300000000202051</t:IBAN><t:BIC>BYLADEM1001</t:BIC></t:IntlAcctInfo>";
const amount = (value: string) => `<t:Value>${value}</t:Value><t:Currency>EUR</t:Currency>`;
const balance = (flag: string, value: string) =>
    `<t:DebitCreditFlag>${flag}</t:DebitCreditFlag><t:Amount>${amount(value)}</t:Amount><t:Date>2026-12-01</t:Date>`;

export const camt = (id: string, value: string) => `<?xml version="1.0" encoding="UTF-8"?>
<Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.052.001.02"><BkToCstmrAcctRpt><Rpt><Id>${id}</Id>
<Acct><Id><IBAN>DE02120300000000202051</IBAN></Id></Acct>
<Ntry><Amt Ccy="EUR">${value}</Amt><CdtDbtInd>CRDT</CdtDbtInd><BookgDt><Dt>2026-12-01</Dt></BookgDt>
<ValDt><Dt>2026-12-01</Dt></ValDt><NtryDtls><TxDtls><RltdPties><Dbtr><Nm>Jörg Müller</Nm></Dbtr></RltdPties>
<RmtInf><Ustrd>Miete</Ustrd></RmtInf></TxDtls></NtryDtls></Ntry></Rpt></BkToCstmrAcctRpt></Document>`;

const mt940 = [
    "",
    ":20:STARTUMS",
    ":25:12030000/202051",
    ":28C:0",
    ":60F:C261201EUR0,00",
    ":61:2612011201CR12,50N062NONREF",
    ":86:166?00GUTSCHRIFT?20SVWZ+Test?32Erika Mustermann",
    ":62F:C261201EUR12,50",
    "-",
].join("\r\n");

const mt535 = [
    ":16R:FIN",
    ":35B:ISIN DE0005140008",
    "/DE/514000",
    "DEUTSCHE BANK AG",
    ":90B::MRKT//ACTU/EUR10,5",
    ":93B::AGGR//UNIT/100,",
    ":19A::HOLD//EUR1050,",
    ":16S:FIN",
].join("\r\n");

type State = [code: string, text: string, ...parameters: string[]];

interface Answer {
    states: State[];
    data?: string;
}

export interface TestBankOptions {
    /** Whether the login needs strong authentication: 0 unsupported, 1 optional, 2 required. */
    scaRequired: "0" | "1" | "2";
    /** The bank does not require a TAN because of an exemption. */
    isExempt: boolean;
    /** Orders listed in the bank parameters. */
    orders: string[];
    /** Orders listed with their need for a TAN. */
    sca: Record<string, boolean>;
    mediumNameRequired: "0" | "1" | "2";
    allowedOptions: string[];
    camtFormats: string[];
    pages: number;
    /** Answer to payments. */
    paymentAnswer: Answer;
    /** Changes the answer before it is sent, afterwards it is not validated. */
    transform?: (xml: string, request: string) => string;
}

/**
 * A bank for tests, which validates every request and every answer against the schemas and additionally checks the rules
 * of the specification which can't be expressed by them. See `takeViolations()`.
 */
export class TestBank implements FinTS4Connection {
    public readonly pin = "12345";
    public readonly tan = "123456";
    public readonly requests: string[] = [];
    public readonly executed: string[] = [];
    public readonly contentTypes: string[] = [];
    public readonly options: TestBankOptions;

    private readonly dialogs = new Map<string, { userRef: string; msgNo: number; option: string; approved: boolean }>();
    private readonly pending = new Map<string, XmlNode | "login">();
    private readonly violations: string[] = [];
    private readonly unchecked: { fileName: string; contents: string }[] = [];
    private counter = 0;
    private server?: Server;

    constructor(options: Partial<TestBankOptions> = {}) {
        this.options = {
            scaRequired: "2",
            isExempt: false,
            orders: ["AcctBal_2", "AcctMvmtsSpecifiedPeriodCamt_1", "AcctMvmtsSpecifiedPeriod_2", "PortfList_1"].concat(
                "SEPASingRemitt_1",
                "SubmitPostdatedSEPASingRemitt_1",
                "SubmitPostdatedSEPASingDirDeb_1",
                "SubmitPostdatedSEPASingDirDeb_2",
                "SubmitPostdatedSEPAB2BSingDirDeb_1",
            ),
            sca: { SEPASingRemitt_1: true, AcctBal_2: false },
            mediumNameRequired: "1",
            allowedOptions: ["912", "920"],
            camtFormats: ["urn:iso:std:iso:20022:tech:xsd:camt.052.001.02"],
            pages: 1,
            paymentAnswer: { states: [["0010", "Auftrag entgegengenommen"]] },
            ...options,
        };
    }

    public async send(xml: string): Promise<string> {
        this.requests.push(xml);
        const answer = this.respond(xml);
        const number = this.requests.length;
        this.unchecked.push({ fileName: `request-${number}.xml`, contents: xml });
        this.unchecked.push({ fileName: `answer-${number}.xml`, contents: answer });
        return this.options.transform?.(answer, xml) ?? answer;
    }

    /**
     * Returns all violations of the specification since the last call.
     */
    public async takeViolations(): Promise<string[]> {
        return [...this.violations.splice(0), ...(await validate(this.unchecked.splice(0)))];
    }

    /** Makes the bank available by HTTP and returns its URL. */
    public async listen(): Promise<string> {
        this.server = createServer((request, response) => {
            const chunks: Buffer[] = [];
            request.on("data", (chunk) => chunks.push(chunk));
            request.on("end", async () => {
                this.contentTypes.push(request.headers["content-type"]);
                response.end(await this.send(Buffer.concat(chunks).toString("utf8")));
            });
        });
        await new Promise<void>((resolve) => this.server.listen(0, "127.0.0.1", resolve));
        return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}/fints`;
    }

    public async close(): Promise<void> {
        this.server?.closeAllConnections();
        await new Promise((resolve) => (this.server ? this.server.close(resolve) : resolve(undefined)));
    }

    /** The names of the orders of all requests, `init` and `end`. */
    public get steps(): string[] {
        return this.requests.map((xml) => {
            const content = childrenOf(find(parseXml(xml).ReqMsg, "ReqMsgBody")).find(([name]) => name.endsWith("Req"));
            const [name, request] = content;
            const orders = childrenOf(find(request, "RequestList", "Orders")).map(([order]) => order);
            return [
                name === "AnonymousReq" ? "anonymous" : "",
                has(request, "InitReq") ? "init" : "",
                ...orders,
                has(request, "TermSession") ? "end" : "",
            ]
                .filter(Boolean)
                .join("+");
        });
    }

    private check(condition: boolean, message: string): void {
        if (!condition) this.violations.push(message);
    }

    private respond(xml: string): string {
        const message = parseXml(xml).ReqMsg;
        const header = find(message, "ReqMsgHeader");
        const body = find(message, "ReqMsgBody");
        const userRef = textOf(header, "UserRef");
        const msgNo = Number(textOf(header, "MsgNo"));
        const anonymous = find(body, "AnonymousReq");
        if (anonymous !== undefined) {
            this.check(msgNo === 1, "The first message must have the number 1.");
            const content = `${this.states([["0010", "Nachricht entgegengenommen"]])}<m:InitResp>${this.bankParameters()}</m:InitResp><m:TermSession/>`;
            return this.message(userRef, `B${++this.counter}`, 1, `<m:AnonymousResp>${content}</m:AnonymousResp>`);
        }

        const request = find(body, "StandardReq");
        const signature = find(body, "MessengerSig", "OneTimePassword");
        const option = textOf(signature, "Option");
        const init = find(request, "InitReq");
        let bankRef = textOf(header, "BankRef");
        if (init !== undefined) {
            this.check(bankRef === undefined && msgNo === 1, "A login must start a new dialog.");
            bankRef = `B${++this.counter}`;
            this.dialogs.set(bankRef, { userRef, msgNo: 0, option, approved: this.options.scaRequired === "0" });
        }
        const dialog = this.dialogs.get(bankRef);
        if (!dialog) {
            this.violations.push(`Unknown dialog ${bankRef}`);
            return this.reject(userRef, bankRef, msgNo, [["9800", "Dialog abgebrochen"]]);
        }
        this.check(userRef === dialog.userRef, "The user reference must not change.");
        this.check(msgNo === ++dialog.msgNo, `Unexpected message number ${msgNo}.`);
        this.check(option === dialog.option, "The security function must not change.");
        const isEnd = has(request, "TermSession");
        if (isEnd) this.dialogs.delete(bankRef);

        if (textOf(signature, "PIN") !== this.pin) {
            return this.reject(userRef, bankRef, msgNo, [["9942", "PIN ungültig"]]);
        }

        const challengeFor = textOf(signature, "ChallengeRequest", "XPath");
        this.check(
            (textOf(signature, "SCARequested") === "true") === (challengeFor !== undefined),
            "SCARequested must match the request for a challenge.",
        );
        const [orderName, order] = childrenOf(find(request, "RequestList", "Orders"))[0] ?? [];
        if (challengeFor !== undefined) {
            const expected = orderName ?? "PersonalizedIdentification";
            const target = resolve(xml, challengeFor);
            this.check(target === expected, `The challenge refers to ${target} instead of ${expected}.`);
        }

        const states: State[] = [["0010", "Nachricht entgegengenommen"]];
        let content = "";
        let reply = "";
        if (init !== undefined) {
            if (option === "999") {
                this.check(isEnd && !orderName, "The one-step procedure must only be used to ask for the procedures.");
                states.push(["3920", "Zugelassene Verfahren", ...this.options.allowedOptions]);
                content = "<m:InitResp/>";
            } else if (!this.options.allowedOptions.includes(option)) {
                states.push(["9800", "Dialog abgebrochen"]);
                states.push(["3920", "Zugelassene Verfahren", ...this.options.allowedOptions]);
                return this.reject(userRef, bankRef, msgNo, states);
            } else if (this.options.scaRequired !== "0" && !this.options.isExempt && !orderName) {
                this.check(challengeFor !== undefined, "The login must request a challenge.");
                this.pending.set("LOGIN1", "login");
                states.push(["0030", "Auftrag empfangen - Sicherheitsfreigabe erforderlich"]);
                reply = this.challenge("LOGIN1", challengeFor, "Bitte Anmeldung freigeben");
                content = "<m:InitResp/>";
            } else {
                dialog.approved = true;
                if (challengeFor) {
                    states.push(["3076", "Keine starke Authentifizierung erforderlich"]);
                    reply = this.challenge("noref", challengeFor, "nochallenge");
                }
                content = `<m:InitResp>${this.bankParameters()}${this.userParameters()}</m:InitResp>`;
            }
        }
        if (isEnd) {
            content += "<m:TermSession/>";
            states.push(["0100", "Dialog beendet"]);
        }
        if (orderName) {
            const result = this.execute(orderName, order, signature, dialog, xml, challengeFor);
            reply ||= result.reply ?? "";
            if (result.login) {
                dialog.approved = true;
                content = `<m:InitResp>${this.bankParameters()}${this.userParameters()}</m:InitResp>${content}`;
            }
            const isRejected = result.states.some(([code]) => code.startsWith("9"));
            content += `<m:ResponseList><m:ReqListTotalState><m:RespCode>${isRejected ? "9050" : "0010"}</m:RespCode><m:RespText>Gesamt</m:RespText></m:ReqListTotalState><m:Response><m:RequestRef>fintsmsg:Orders/*[1]</m:RequestRef>${result.states
                .map((state) => this.state("RequestRespState", state))
                .join("")}${result.data ?? ""}</m:Response></m:ResponseList>`;
        }
        const signatureReply = `<m:MessengerSig><m:OneTimePasswordReply><m:FinTSProperty><m:SignerRole>ISS</m:SignerRole></m:FinTSProperty>${reply}</m:OneTimePasswordReply></m:MessengerSig>`;
        return this.message(
            userRef,
            bankRef,
            msgNo,
            `${signatureReply}<m:StandardResp>${this.states(states)}${content}</m:StandardResp>`,
        );
    }

    private execute(
        name: string,
        order: XmlNode,
        signature: XmlNode,
        dialog: { approved: boolean },
        xml: string,
        challengeFor?: string,
    ): Answer & { reply?: string; login?: boolean } {
        if (name === "DistSigsSign_2_Req") {
            const id = textOf(order, "DistSigsID");
            this.check(!has(order, "SigsNotComplete"), "The only signature must be marked as complete.");
            const tanXPath = textOf(signature, "TANRef", "XPath") ?? "";
            this.check(resolve(xml, tanXPath) === "ReqMsgBody", "The TAN must refer to the body of the message.");
            const pending = this.pending.get(id);
            this.pending.delete(id);
            if (pending === undefined) {
                return { states: [["9210", "Auftrag abgelehnt - Auftragsreferenz ist unbekannt"]] };
            }
            if (textOf(signature, "TANRef", "TAN") !== this.tan) {
                return { states: [["9941", "TAN ungültig"]] };
            }
            if (pending === "login") {
                return {
                    login: true,
                    states: [["0900", "TAN gültig"]],
                    data: "<a:DistSigsSign_2_Resp><a:SigsComplete/></a:DistSigsSign_2_Resp>",
                };
            }
            const [[wrappedName, wrapped]] = childrenOf(pending);
            const { states, data } = this.executeOrder(wrappedName, wrapped);
            const content = data ? `<a:ResponseData>${data}</a:ResponseData>` : "<a:SigsComplete/>";
            return {
                states: [["0900", "TAN gültig"], ...states],
                data: `<a:DistSigsSign_2_Resp>${content}</a:DistSigsSign_2_Resp>`,
            };
        }
        if (name === "DisplayTANGeneratorList_5_Req") {
            return this.executeOrder(name, order);
        }
        this.check(dialog.approved, "The login has to be approved before sending orders.");
        if (name === "DistSigsSubmit_2_Req") {
            this.check(challengeFor !== undefined, "The approval requires a challenge.");
            this.check(has(order, "SignerInfo", "SigsNotComplete"), "The TAN is still missing.");
            const wrapped = find(order, "BusinessTransData");
            const id = `ORDER${++this.counter}`;
            const envelope = (content: string) =>
                `<a:DistSigsSubmit_2_Resp><a:DistSigsID>${id}</a:DistSigsID><a:TextRef>x</a:TextRef>${content}</a:DistSigsSubmit_2_Resp>`;
            if (this.options.isExempt) {
                const [[wrappedName, content]] = childrenOf(wrapped);
                const { states, data } = this.executeOrder(wrappedName, content);
                return {
                    states: [["3076", "Keine starke Authentifizierung erforderlich"], ...states],
                    data: envelope(data ? `<a:ResponseData>${data}</a:ResponseData>` : ""),
                };
            }
            this.pending.set(id, wrapped);
            return {
                states: [["0030", "Auftrag empfangen - Sicherheitsfreigabe erforderlich"]],
                reply: this.challenge(id, challengeFor, "Überweisung <b>freigeben</b>"),
                data: envelope(""),
            };
        }
        const isTanRequired = this.options.sca[name.replace(/_Req$/, "")] ?? /Remitt|DirDeb/.test(name);
        return isTanRequired ? { states: [["9075", "TAN erforderlich"]] } : this.executeOrder(name, order);
    }

    private executeOrder(requestName: string, order: XmlNode): Answer {
        const name = requestName.replace(/_Req$/, "");
        const page = Number(textOf(order, "ScrollRef")?.slice(1) ?? 1);
        const states: State[] = [["0020", "Auftrag ausgeführt"]];
        if (page < this.options.pages) states.push(["3040", "Es liegen weitere Informationen vor", `P${page + 1}`]);
        this.executed.push(name);
        switch (name) {
            case "AcctBal_2":
                return {
                    states,
                    data: `<b:AcctBal_2_Resp><b:RespRec><b:OrderingCustIntlAcct>${intlAccount}</b:OrderingCustIntlAcct><b:AcctName>Girokonto</b:AcctName><b:AcctCcy>EUR</b:AcctCcy><b:Current_ValutaBal>${balance("D", "12.5")}</b:Current_ValutaBal><b:IncludingPendingTrans_Bal>${balance("C", "3.")}</b:IncludingPendingTrans_Bal><b:OverdraftLim>${amount("1000.")}</b:OverdraftLim><b:AvailableFunds>${amount("987.5")}</b:AvailableFunds></b:RespRec></b:AcctBal_2_Resp>`,
                };
            case "AcctMvmtsSpecifiedPeriodCamt_1":
                return {
                    states,
                    data: `<b:AcctMvmtsSpecifiedPeriodCamt_1_Resp><b:RespRec><b:OrderingCustIntlAcct>${intlAccount}</b:OrderingCustIntlAcct><b:CamtDescriptor>${this.options.camtFormats[0]}</b:CamtDescriptor><b:BookedTrans_Camt>${b64(camt(`S${page}`, `${page}.25`))}</b:BookedTrans_Camt></b:RespRec></b:AcctMvmtsSpecifiedPeriodCamt_1_Resp>`,
                };
            case "AcctMvmtsSpecifiedPeriod_2":
                return {
                    states,
                    data: `<b:AcctMvmtsSpecifiedPeriod_2_Resp><b:RespRec><b:BookedTrans>${b64(mt940)}</b:BookedTrans></b:RespRec></b:AcctMvmtsSpecifiedPeriod_2_Resp>`,
                };
            case "PortfList_1":
                return {
                    states,
                    data: `<b:PortfList_1_Resp><b:PortfSecurities_List>${b64(mt535)}</b:PortfSecurities_List></b:PortfList_1_Resp>`,
                };
            case "DisplayTANGeneratorList_5":
                return {
                    states,
                    data: `<a:DisplayTANGeneratorList_5_Resp><a:TANOption>1</a:TANOption><a:TANMedium><a:TANMediumClass>M</a:TANMediumClass><a:State>1</a:State><a:TANMediumName>Handy</a:TANMediumName><a:CoveredMobilePhoneNumber>***12</a:CoveredMobilePhoneNumber></a:TANMedium><a:TANMedium><a:TANMediumClass>G</a:TANMediumClass><a:State>2</a:State><a:CardNo>4711</a:CardNo></a:TANMedium></a:DisplayTANGeneratorList_5_Resp>`,
                };
            default: {
                const document = find(order, "SEPAPainMsg", "Document");
                this.check(document !== undefined, "The pain message is missing.");
                const date = textOf(document, "CstmrCdtTrfInitn", "PmtInf", "ReqdExctnDt");
                this.check(
                    (name === "SEPASingRemitt_1") === (date === "1999-01-01"),
                    `Unexpected execution date ${date}.`,
                );
                return this.options.paymentAnswer;
            }
        }
    }

    private challenge(id: string, xpath: string, text: string): string {
        const escaped = text.replace(/</g, "&lt;");
        const isPlaceholder = id === "noref";
        const details = isPlaceholder
            ? ""
            : `<m:ChallengeHHD>${b64("11048813833205")}</m:ChallengeHHD><m:ChallengeValidTil><t:Date>2026-12-28</t:Date><t:Time>12:30:00</t:Time></m:ChallengeValidTil>`;
        return `<m:TANRequest><m:XPath>${xpath}</m:XPath><m:Challenge>${escaped}</m:Challenge>${details}<m:SCARef>${id}</m:SCARef></m:TANRequest>`;
    }

    private state(element: string, [code, text, ...parameters]: State): string {
        const params = parameters.map((parameter) => `<m:RespParam>${parameter}</m:RespParam>`).join("");
        return `<m:${element}><m:RespCode>${code}</m:RespCode><m:RespText>${text}</m:RespText>${params}</m:${element}>`;
    }

    private states([total, ...states]: State[]): string {
        return this.state("MsgTotalState", total) + states.map((state) => this.state("MsgRespState", state)).join("");
    }

    private reject(userRef: string, bankRef: string | undefined, msgNo: number, states: State[]): string {
        const content = `${this.states([["9050", "Teilweise fehlerhaft"], ...states])}<m:TermSession/>`;
        this.dialogs.delete(bankRef);
        return this.message(userRef, bankRef ?? "B0", msgNo, `<m:StandardResp>${content}</m:StandardResp>`);
    }

    private message(userRef: string, bankRef: string, msgNo: number, body: string): string {
        const { fintsmsg, fintstype, fintsadmin, fintstrans } = FINTS_NAMESPACES;
        return `<?xml version="1.0" encoding="UTF-8"?><m:RespMsg xmlns:m="${fintsmsg}" xmlns:t="${fintstype}" xmlns:a="${fintsadmin}" xmlns:b="${fintstrans}"><m:RespMsgHeader><m:UserRef>${userRef}</m:UserRef><m:BankRef>${bankRef}</m:BankRef><m:MsgNo>${msgNo}</m:MsgNo></m:RespMsgHeader><m:RespMsgBody>${body}</m:RespMsgBody></m:RespMsg>`;
    }

    private bankParameters(): string {
        const { orders, sca, mediumNameRequired, scaRequired, camtFormats } = this.options;
        const ids = (names: string[]) => names.map((name) => `<m:BusinessTrans><m:ID>${name}</m:ID></m:BusinessTrans>`);
        const namespace = `<m:NamespaceURI>${FINTS_NAMESPACES.fintstrans}</m:NamespaceURI>`;
        const method = (option: string, mode: string) =>
            `<m:SupportedMethod><m:OTP><m:Option>${option}</m:Option><m:BusinessTransAllowed>${namespace}${ids(orders).join("")}</m:BusinessTransAllowed><m:OneTimePasswordParam><m:TwoStepProcess><m:LenChallenge>999</m:LenChallenge><m:LenInpChallenge>6</m:LenInpChallenge><m:TANMediumNameRequired>${mediumNameRequired}</m:TANMediumNameRequired><m:ZkaTANMode>${mode}</m:ZkaTANMode></m:TwoStepProcess><m:TechnicalId>${mode}</m:TechnicalId><m:MinLenPIN>5</m:MinLenPIN><m:MaxLenPIN>20</m:MaxLenPIN><m:MaxLenTAN>6</m:MaxLenTAN></m:OneTimePasswordParam></m:OTP></m:SupportedMethod>`;
        const transactions = orders.map((name) => {
            const flag = name in sca ? `<m:SCA>${sca[name]}</m:SCA>` : "";
            return `<m:BusinessTrans><m:ID>${name}</m:ID>${flag}</m:BusinessTrans>`;
        });
        return `<m:BankParamData><m:GenericBankParam><m:BpdVersion>7</m:BpdVersion><m:BankID>${bankId}</m:BankID><m:BIC>BYLADEM1001</m:BIC><m:BankName>Testbank</m:BankName><m:SupportedLanguages><m:SupportedLang>de</m:SupportedLang></m:SupportedLanguages><m:SupportedVersions><m:Version>4.1</m:Version></m:SupportedVersions></m:GenericBankParam><m:SecurityMethodParam>${method("911", "HHD")}${method("912", "HHDUC")}${method("920", "mobileTAN")}<m:OTPTransactions><m:BusinessTransAllowed>${namespace}${transactions.join("")}</m:BusinessTransAllowed></m:OTPTransactions><m:SCARequired>${scaRequired}</m:SCARequired></m:SecurityMethodParam><m:BusinessTransParams>${orders
            .map((name) => this.orderParameters(name, camtFormats))
            .join("")}</m:BusinessTransParams></m:BankParamData>`;
    }

    private orderParameters(name: string, camtFormats: string[]): string {
        const limits =
            "<b:AcctMvmtData_Cutoff>90</b:AcctMvmtData_Cutoff><b:Max_Entries_Allowed>false</b:Max_Entries_Allowed><b:All_Acct_Allowed>false</b:All_Acct_Allowed>";
        const formats = camtFormats
            .map((format) => `<b:Supported_Camt_DataFormats>${format}</b:Supported_Camt_DataFormats>`)
            .join("");
        const specific: Record<string, string> = {
            AcctBal_2: "",
            AcctMvmtsSpecifiedPeriodCamt_1: `<b:AcctMvmtsSpecifiedPeriodCamt_Param>${limits}${formats}</b:AcctMvmtsSpecifiedPeriodCamt_Param>`,
            AcctMvmtsSpecifiedPeriod_2: `<b:AcctMvmtsSpecifiedPeriod_Param>${limits}</b:AcctMvmtsSpecifiedPeriod_Param>`,
            PortfList_1:
                "<b:PortfList_Param><b:Max_Entries_Allowed>false</b:Max_Entries_Allowed><b:PortfolioSecList_CcyAvail>false</b:PortfolioSecList_CcyAvail><b:ExchRateQuality_Available>false</b:ExchRateQuality_Available></b:PortfList_Param>",
        };
        const parameters = specific[name] ?? `<b:${name.replace(/_\d$/, "")}_Param/>`;
        return `<b:${name}_Par><m:MaxNoOrders>1</m:MaxNoOrders><m:MinNoSig>1</m:MinNoSig>${parameters}</b:${name}_Par>`;
    }

    private userParameters(): string {
        const account = (details: string, type: number, name: string) =>
            `<m:AcctInfo><m:Acct>${details}</m:Acct><m:CustID>max</m:CustID><m:AcctType>${type}</m:AcctType><m:AcctCcy>EUR</m:AcctCcy><m:AcctHolder_Name_1>Max</m:AcctHolder_Name_1><m:AcctHolder_Name_2>Mustermann</m:AcctHolder_Name_2><m:AcctName>${name}</m:AcctName><m:BusinessTransAllowed><m:NamespaceURI>${FINTS_NAMESPACES.fintstrans}</m:NamespaceURI><m:BusinessTrans><m:Name>AcctBal</m:Name><m:MinNoSig>1</m:MinNoSig></m:BusinessTrans></m:BusinessTransAllowed></m:AcctInfo>`;
        return `<m:UserParamData><m:GenericUserParam><m:UserID>max</m:UserID><m:UpdVersion>3</m:UpdVersion><m:UpdUsage>0</m:UpdUsage></m:GenericUserParam>${account(
            `<t:CompleteAcctInfo><t:IBAN>DE02120300000000202051</t:IBAN><t:BIC>BYLADEM1001</t:BIC><t:AcctNo>202051</t:AcctNo><t:SubAcctCharacteristic>EUR</t:SubAcctCharacteristic><t:BankID>${bankId}</t:BankID></t:CompleteAcctInfo>`,
            1,
            "Girokonto",
        )}${account(intlAccount, 10, "Sparkonto")}${account(
            `<t:NationalAcctInfo><t:AcctNo>4711</t:AcctNo><t:BankID>${bankId}</t:BankID></t:NationalAcctInfo>`,
            30,
            "Depot",
        )}</m:UserParamData>`;
    }
}

/**
 * Evaluate an absolute location path and return the local name of the selected element. The prefixes have to be the ones
 * used in the document, which is stricter than necessary.
 */
export function resolve(xml: string, xpath: string): string | undefined {
    const parser = new XMLParser({ ignoreAttributes: true, parseTagValue: false });
    if (!xpath.startsWith("/")) return undefined;
    let nodes: [string, unknown][] = [["", parser.parse(xml)]];
    for (const step of xpath.slice(1).split("/")) {
        const [, name, position] = /^([\w:*]+?)(?:\[(\d+)\])?$/.exec(step) ?? [];
        const selected = nodes.flatMap(([, node]) =>
            childrenOf(node as XmlNode).filter(([child]) => name === "*" || child === name),
        );
        nodes = position ? selected.slice(Number(position) - 1, Number(position)) : selected;
    }
    return nodes.length === 1 ? nodes[0][0].replace(/^.*:/, "") : undefined;
}
