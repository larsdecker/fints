import { SegmentClass } from "./segment";
import { SEPAAccount } from "../types";
import { Parse } from "../parse";

export class HISALProps {
    public segNo: number;
    public account: SEPAAccount;
    public productName: string;
    public currency: string;
    public bookedBalance: number;
    public pendingBalance: number;
    public creditLimit: number;
    public availableBalance: number;
}

/**
 * An omitted or empty amount is unknown and must not be mistaken for zero.
 */
function optionalAmount(amount: string): number {
    return amount ? Parse.num(amount) : undefined;
}

/**
 * The amount itself is unsigned, the debit/credit mark ("D" or "C") is the only indicator for a debit balance.
 */
function signedAmount(mark: string, amount: string): number {
    const value = optionalAmount(amount);
    return mark === "D" && value ? -value : value;
}

/**
 * HISAL (Saldenrückmeldung)
 * Section C.2.1.2.2
 */
export class HISAL extends SegmentClass(HISALProps) {
    public type = "HISAL";

    protected serialize(): string[][] {
        throw new Error("Not implemented.");
    }

    protected deserialize(input: string[][]) {
        const [
            account,
            // Banks may omit trailing groups, some even the mandatory booked balance.
            [productName] = [],
            [currency] = [],
            [bookedMark, booked] = [],
            [pendingMark, pending] = [],
            [dispo] = [],
            [available] = [],
        ] = input;
        // Version 7 specifies the international account format (KTI: IBAN, BIC, number, sub account, country, blz), but
        // some banks still send the national one (number, sub account, country, blz). Hence look at the content.
        const isInternational = account.length > 4 || /^[A-Z]{2}\d{2}/i.test(account[0]);
        if (isInternational) {
            const [iban, bic, accountNumber, subAccount, _country, blz] = account;
            this.account = { accountNumber, subAccount, blz, iban: iban || null, bic: bic || null };
        } else {
            const [accountNumber, subAccount, _country, blz] = account;
            this.account = { accountNumber, subAccount, blz, iban: null, bic: null };
        }
        this.productName = productName;
        this.currency = currency;
        this.bookedBalance = signedAmount(bookedMark, booked);
        this.pendingBalance = signedAmount(pendingMark, pending);
        this.creditLimit = optionalAmount(dispo);
        this.availableBalance = optionalAmount(available);
    }
}
