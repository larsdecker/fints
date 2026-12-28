import { SegmentClass } from "./segment";
import { TanMedium } from "../types";

export class HITABProps {
    public segNo: number;
    public tanMedia: TanMedium[];
}

/**
 * HITAB (Verfügbare TAN-Medien)
 * Section C.2.1.2
 */
export class HITAB extends SegmentClass(HITABProps) {
    public type = "HITAB";

    protected serialize(): string[][] {
        throw new Error("Not implemented.");
    }

    protected deserialize(input: string[][]) {
        if (![4, 5].includes(this.version)) {
            throw new Error(`Unsupported HITAB version ${this.version}.`);
        }
        const [, ...media] = input;
        this.tanMedia = media
            .filter(([mediumClass]) => !!mediumClass)
            .map(([mediumClass, status, ...rest]) => {
                // Only version 5 contains the security function.
                const securityFunction = this.version === 5 ? rest.shift() : undefined;
                // [card, card sequence, card type, account (4 elements), valid from, valid to, list number, ...]
                const [cardNumber, , , , , , , , , , name, obfuscatedPhoneNumber, phoneNumber] = rest;
                return {
                    name: name || undefined,
                    mediumClass,
                    // 1: active, 2: available, 3: active follow-up card, 4: available follow-up card
                    isActive: status === "1" || status === "3",
                    securityFunction: securityFunction || undefined,
                    phoneNumber: obfuscatedPhoneNumber || phoneNumber || undefined,
                    cardNumber: cardNumber || undefined,
                };
            });
    }
}
