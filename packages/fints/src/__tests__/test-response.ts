import { Response } from "../response";

describe("Response", () => {
    test("returnValues evaluates every HIRMS segment", () => {
        const response = new Response(
            "HNHBK:1:3+000000000000+300+DIA+1'" +
                "HIRMG:2:2+3060::Bitte beachten Sie die Warnungen'" +
                "HIRMS:3:2:4+0020::Dialoginitialisierung erfolgreich+3920::Zugelassene Verfahren:921'" +
                "HIRMS:4:2:5+3955::Sicherheitsfreigabe erfolgt'" +
                "HIRMS:5:2:6+9010::Verarbeitung nicht möglich'",
        );
        expect(Array.from(response.returnValues().keys())).toEqual(["3060", "0020", "3920", "3955", "9010"]);
        expect(response.success).toBe(false);
        expect(response.errors).toEqual(["9010 Verarbeitung nicht möglich"]);
    });
});
