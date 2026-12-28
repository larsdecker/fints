// Ende-zu-Ende-Tests: der echte PinTanClient spricht über HTTP mit dem Testserver.
// Voraussetzung: "go build" hier und "tsc -p tsconfig-build.json" in packages/fints.
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const { PinTanClient, TanRequiredError, VopConfirmationRequiredError } = require("../../packages/fints/dist");

let server, base;
before(async () => {
    server = spawn(fileURLToPath(new URL("../fints-testserver", import.meta.url)), ["-addr", "127.0.0.1:0"]);
    base = await new Promise((resolve, reject) => {
        let out = "";
        server.stdout.on("data", (d) => {
            const m = /Oberfläche: (http:\S+)\//.exec((out += d));
            if (m) resolve(m[1]);
        });
        server.on("error", reject);
        server.on("exit", (code) => reject(new Error(`Server beendet: ${code}`)));
    });
});
after(() => server.kill());
beforeEach(() => api("POST", "/api/reset"));

async function api(method, path) {
    const r = await fetch(base + path, { method });
    if (!r.ok) throw new Error(`${path}: ${r.status}`);
    return r.json();
}
const client = (scenario, extra = {}) =>
    new PinTanClient({
        url: `${base}/fints/${scenario}`,
        blz: "12345678",
        name: "max",
        pin: "12345",
        maxRetries: 0,
        ...extra,
    });
async function tanError(promise) {
    try {
        await promise;
    } catch (e) {
        assert.ok(e instanceof TanRequiredError, `TanRequiredError erwartet, war: ${e}`);
        return e;
    }
    assert.fail("TanRequiredError erwartet");
}
const daysAgo = (n) => new Date(Date.now() - n * 86400000);
const transfer = {
    debtorName: "Max Mustermann",
    creditor: { name: "Erika Musterfrau", iban: "" },
    amount: 12.5,
    remittanceInformation: "Test",
};
async function erikaIban() {
    return (await api("GET", "/api/state")).accounts.find((a) => a.user === "erika").iban;
}
const balanceOf = async (user) => (await api("GET", "/api/state")).accounts.find((a) => a.user === user).balance;

test("ohne-tan: Konten, Saldo, Umsätze, Daueraufträge, Depot", async () => {
    const c = client("ohne-tan");
    const [giro, , depot] = await c.accounts();
    assert.equal((await c.balance(giro)).bookedBalance, 3482.17);
    const [st] = await c.statements(giro, daysAgo(60), new Date());
    assert.equal(st.transactions.length, 8);
    assert.equal(st.closingBalance.value, 3482.17);
    const sum = st.transactions.reduce((s, t) => s + (t.isCredit ? t.amount : -t.amount), st.openingBalance.value);
    assert.ok(Math.abs(sum - st.closingBalance.value) < 0.005);
    assert.ok(st.transactions.some((t) => t.descriptionStructured.name === "Bäckerei Müller"));
    assert.equal((await c.standingOrders(giro)).length, 2);
    const holdings = await c.holdings(depot);
    assert.deepEqual(
        holdings.map((h) => [h.name, h.pieces, h.acquisitionPrice]),
        [
            ["MUSTER AG", 10, 70.25],
            ["BEISPIEL ETF WELT", 25.5, 95],
        ],
    );
});

test("push-login: wartet auf die Freigabe und arbeitet danach im selben Dialog weiter", async () => {
    const c = client("push-login");
    const err = await tanError(c.accounts());
    assert.ok(err.isDecoupledTan());
    const states = [];
    const polling = c.handleDecoupledTanChallenge(err, (s) => void states.push(s.state));
    await new Promise((r) => setTimeout(r, 1500));
    assert.equal((await api("GET", "/api/state")).challenges[0].status, "pending");
    assert.equal((await api("POST", `/api/challenges/${err.transactionReference}/approve`)).decided, 1);
    await polling;
    assert.equal(states.at(-1), "confirmed");
    assert.equal((await c.accounts(err.dialog)).length, 3);
});

test("push-login-auto und push-mit-0030 bestätigen selbst", async () => {
    await Promise.all(
        ["push-login-auto", "push-mit-0030"].map(async (s) => {
            const c = client(s);
            const err = await tanError(c.accounts());
            await c.handleDecoupledTanChallenge(err);
            assert.equal((await c.accounts(err.dialog)).length, 3);
        }),
    );
});

test("push-abgelehnt und push-timeout enden mit einem Fehler", async () => {
    await Promise.all(
        [
            ["push-abgelehnt", /9210/],
            ["push-timeout", /9951/],
        ].map(async ([s, code]) => {
            const c = client(s);
            const err = await tanError(c.accounts());
            await assert.rejects(c.handleDecoupledTanChallenge(err), code);
        }),
    );
});

test("push-ueberweisung-auto: gebucht wird erst nach der Freigabe", async () => {
    const c = client("push-ueberweisung-auto");
    const [giro] = await c.accounts();
    const err = await tanError(
        c.creditTransfer(giro, { ...transfer, creditor: { name: "Erika Musterfrau", iban: await erikaIban() } }),
    );
    assert.match(err.challengeText, /12,50 EUR an Erika Musterfrau/);
    assert.equal(await balanceOf("max"), 3482.17);
    await c.handleDecoupledTanChallenge(err);
    assert.equal(await balanceOf("max"), 3469.67);
    assert.equal(await balanceOf("erika"), 993);
});

test("tan-login: falsche TAN wird abgelehnt, richtige angenommen", async () => {
    const c = client("tan-login");
    const wrong = await tanError(c.accounts());
    assert.ok(!wrong.isDecoupledTan());
    await assert.rejects(c.completeLogin(wrong.dialog, wrong.transactionReference, "000000"), /9941/);
    const err = await tanError(c.accounts());
    const dialog = await c.completeLogin(err.dialog, err.transactionReference, "123456");
    assert.equal((await c.accounts(dialog)).length, 3);
});

test("tan-ueberweisung und photo-tan", async () => {
    for (const s of ["tan-ueberweisung", "photo-tan"]) {
        const c = client(s);
        const [giro] = await c.accounts();
        const err = await tanError(
            c.creditTransfer(giro, { ...transfer, creditor: { name: "Erika Musterfrau", iban: await erikaIban() } }),
        );
        if (s === "photo-tan") assert.equal(err.challengeMedia.subarray(1, 4).toString(), "PNG");
        const done = await c.completeCreditTransfer(
            err.dialog,
            err.transactionReference,
            "123456",
            err.creditTransferSubmission,
        );
        assert.match(done.taskId, /^AUFTRAG-/);
    }
    assert.equal(await balanceOf("max"), 3457.17);
});

test("umsaetze-90-tage: nur alte Umsätze brauchen eine TAN", async () => {
    const c = client("umsaetze-90-tage");
    const [giro] = await c.accounts();
    assert.equal((await c.statements(giro, daysAgo(60), new Date())).length, 1);
    const err = await tanError(c.statements(giro, daysAgo(150), new Date()));
    const [st] = await c.completeStatements(err.dialog, err.transactionReference, "123456");
    assert.ok(st.transactions.length > 12);
});

test("nur-camt", async () => {
    const c = client("nur-camt");
    const [giro] = await c.accounts();
    const [st] = await c.statements(giro, daysAgo(60), new Date());
    assert.equal(st.transactions.length, 8);
    assert.equal(st.closingBalance.value, 3482.17);
});

test("Störungen: HTTP 500, Verbindungsabbruch, Wartung, Sperre, Dialogabbruch", async () => {
    await assert.rejects(client("http-500").accounts(), /500/);
    await api("POST", "/api/reset");
    assert.equal((await client("http-500", { maxRetries: 2, retryDelay: 10 }).accounts()).length, 3);
    await assert.rejects(client("wartung").accounts(), /9997/);
    await assert.rejects(client("gesperrt").accounts(), /9931/);
    const [giro] = await client("ohne-tan").accounts();
    await assert.rejects(client("verbindungsabbruch").balance(giro));
    await assert.rejects(client("dialogabbruch").balance(giro), /9800/);
});

test("falsche PIN sperrt nach drei Versuchen", async () => {
    for (let i = 0; i < 3; i++) await assert.rejects(client("ohne-tan", { pin: "falsch" }).accounts(), /9942/);
    await assert.rejects(client("ohne-tan").accounts(), /9930/);
    assert.deepEqual((await api("GET", "/api/state")).locked, ["max"]);
    const log = JSON.stringify(await api("GET", "/api/messages"));
    assert.ok(!log.includes("falsch'") && !log.includes("12345'"), "PIN steht im Protokoll");
});

test("streng: Login und Saldo nach Spezifikation", async () => {
    const c = client("streng");
    const err = await tanError(c.accounts());
    await c.handleDecoupledTanChallenge(err);
    const accounts = await c.accounts(err.dialog);
    assert.equal(accounts.length, 3);
    // Zwei Konten: Der Saldo muss dem richtigen Konto zugeordnet sein.
    for (const account of accounts.slice(0, 2)) {
        const { bookedBalance } = await c.balance(account, err.dialog);
        const state = await api("GET", "/api/state");
        const expected = state.accounts.find((a) => a.iban === account.iban);
        assert.equal(bookedBalance, expected.balance);
    }
});

test("Login mit Freigabe: Aufträge laufen im selben Dialog weiter", async () => {
    const iban = await erikaIban();
    const order = { ...transfer, creditor: { ...transfer.creditor, iban } };
    const debit = {
        creditorName: "Max Mustermann",
        creditorId: "DE98ZZZ09999999999",
        debtor: { name: "Erika Musterfrau", iban },
        amount: 5,
        mandateId: "M1",
        mandateSignatureDate: daysAgo(10),
        requestedCollectionDate: daysAgo(-5),
    };
    const before = await balanceOf("erika");
    const push = client("push-login-auto");
    const tan = client("tan-login");
    const login = await tanError(push.creditTransfer({ iban: "DE69123456781000000001", bic: "FAKEDE00XXX" }, order));
    assert.equal(login.creditTransferSubmission, undefined);
    assert.equal(await balanceOf("erika"), before);
    await push.handleDecoupledTanChallenge(login);
    const err = await tanError(tan.accounts());
    for (const [c, dialog] of [
        [push, login.dialog],
        [tan, await tan.completeLogin(err.dialog, err.transactionReference, "123456")],
    ]) {
        const [giro] = await c.accounts(dialog);
        for (let i = 0; i < 2; i++) assert.ok((await c.creditTransfer(giro, order, dialog)).taskId);
        assert.match((await c.directDebit(giro, debit, dialog)).taskId, /^AUFTRAG-/);
        await dialog.end();
    }
    assert.ok(Math.abs((await balanceOf("erika")) - before - 4 * order.amount) < 0.005);
    const hints = (await api("GET", "/api/messages")).flatMap((m) => m.hints);
    assert.deepEqual(hints, []);
});

test("push-login-auto: Nachrichtennummern sind lückenlos", async () => {
    const c = client("push-login-auto");
    await c.handleDecoupledTanChallenge(await tanError(c.accounts()));
    const hints = (await api("GET", "/api/messages")).flatMap((m) => m.hints);
    assert.deepEqual(hints, []);
});

test("photo-tan-v7: Bild aus HITAN 7", async () => {
    const c = client("photo-tan-v7");
    const [giro] = await c.accounts();
    const err = await tanError(
        c.creditTransfer(giro, { ...transfer, creditor: { name: "Erika Musterfrau", iban: await erikaIban() } }),
    );
    assert.equal(err.challengeMedia.subarray(1, 4).toString(), "PNG");
});

for (const [name, disable] of [
    ["MT940", false],
    ["CAMT", true],
])
    test(`viele-seiten: ${name} über mehrere Seiten`, async () => {
        const c = client("viele-seiten");
        const [giro] = await c.accounts();
        if (disable) {
            // CAMT erzwingen, obwohl die Bank auch MT940 anbietet.
            const create = c.createDialog.bind(c);
            c.createDialog = (config) =>
                Object.defineProperty(create(config), "supportsTransactions", { get: () => false, set: () => {} });
        }
        // Notbremse gegen eine Endlosschleife.
        const send = c.connection.send.bind(c.connection);
        let left = 20;
        c.connection.send = (r) => (left-- > 0 ? send(r) : Promise.reject(new Error("Endlosschleife")));
        const list = await c.statements(giro, daysAgo(100), new Date());
        assert.equal(list.flatMap((s) => s.transactions).length, 15);
    });

test("push-umsaetze-seiten: alle Seiten trotz Freigabe je Seite", async () => {
    const c = client("push-umsaetze-seiten");
    const [giro] = await c.accounts();
    let promise = c.statements(giro, daysAgo(100), new Date());
    for (let page = 1; page <= 3; page++) promise = c.completeDecoupledStatements(await tanError(promise));
    assert.equal((await promise).flatMap((s) => s.transactions).length, 15);
});

test("Lastschrift: angenommen, aber nicht als ausgeführt gemeldet", async () => {
    const c = client("push-ueberweisung-auto");
    const [giro] = await c.accounts();
    const err = await tanError(
        c.directDebit(giro, {
            creditorName: "Max Mustermann",
            creditorId: "DE98ZZZ09999999999",
            debtor: { name: "Erika Musterfrau", iban: await erikaIban() },
            amount: 5,
            mandateId: "M1",
            mandateSignatureDate: daysAgo(10),
            requestedCollectionDate: daysAgo(-5),
        }),
    );
    await c.handleDecoupledTanChallenge(err);
    assert.equal(err.directDebitSubmission.status, "received");
    assert.match(err.directDebitSubmission.taskId, /^AUFTRAG-/);
});

test("isExpense ist bei MT940 und CAMT das Gegenteil von isCredit", async () => {
    for (const scenario of ["ohne-tan", "nur-camt"]) {
        const c = client(scenario);
        const [giro] = await c.accounts();
        const transactions = (await c.statements(giro, daysAgo(60), new Date())).flatMap((s) => s.transactions);
        assert.deepEqual([...new Set(transactions.map((t) => t.isCredit))].sort(), [false, true]);
        for (const t of transactions) assert.equal(t.isExpense, !t.isCredit, `${scenario}: ${t.description}`);
    }
});

test("nur-camt: Umlaute", async () => {
    const c = client("nur-camt");
    const [giro] = await c.accounts();
    const [st] = await c.statements(giro, daysAgo(3), new Date());
    assert.equal(st.transactions[0].name, "Bäckerei Müller");
});

test("Umlaute in Überweisungen kommen als gültiges UTF-8 an", async () => {
    const c = client("ohne-tan");
    const [giro] = await c.accounts();
    await c.creditTransfer(giro, {
        ...transfer,
        creditor: { name: "Jörg Müller", iban: await erikaIban() },
        remittanceInformation: "Grüße",
    });
    const log = await api("GET", "/api/messages");
    assert.deepEqual(
        log.flatMap((m) => m.hints),
        [],
    );
    const [st] = await c.statements(giro, daysAgo(1), new Date());
    const booked = st.transactions.at(-1).descriptionStructured;
    assert.equal(booked.name, "Jörg Müller");
    assert.equal(booked.reference.text, "Grüße");
});

function record(c) {
    const requests = [];
    const send = c.connection.send.bind(c.connection);
    c.connection.send = (request) => {
        requests.push(request.segments.map((s) => s.type).join("+"));
        return send(request);
    };
    return requests;
}

test("Sitzung: ein zweiter Client arbeitet ohne Synchronisierung mit derselben System-ID weiter", async () => {
    const first = client("ohne-tan");
    const [giro] = await first.accounts();
    const stored = JSON.stringify(first.session);
    assert.ok(!stored.includes('12345"'), "Die PIN darf nicht in der Sitzung stehen");

    const second = client("ohne-tan", { session: JSON.parse(stored) });
    const requests = record(second);
    assert.equal((await second.balance(giro)).bookedBalance, 3482.17);
    assert.deepEqual(await second.accounts(), await first.accounts());
    assert.ok(!requests.some((r) => r.includes("HKSYN")), requests.join(", "));
    assert.equal(second.session.systemId, first.session.systemId);
});

test("Sitzung: veraltete Bankdaten werden beim nächsten Login ersetzt", async () => {
    const old = client("ohne-tan");
    await old.accounts();
    const session = old.session;
    Object.assign(session, { bpdVersion: 1, updVersion: 0, accounts: [] });
    session.parameters.hikazsVersion = 5;
    const c = client("ohne-tan", { session });
    const accounts = await c.accounts();
    assert.equal(c.session.bpdVersion, 42);
    assert.equal(c.session.parameters.hikazsVersion, 7);
    assert.ok(accounts[0].accountOwnerName);
});

test("Sitzung: bleibt nach einem Login mit Push nutzbar", async () => {
    const c = client("push-login-auto");
    const err = await tanError(c.accounts());
    await c.handleDecoupledTanChallenge(err);
    await c.accounts(err.dialog);
    const next = client("push-login-auto", { session: JSON.parse(JSON.stringify(c.session)) });
    const requests = record(next);
    const again = await tanError(next.accounts());
    assert.deepEqual(requests, ["HKIDN+HKVVB+HKTAN"]);
    await next.handleDecoupledTanChallenge(again);
    assert.equal((await next.accounts(again.dialog)).length, 3);
});

test("TAN-Medien und TAN-Verfahren lassen sich ohne Freigabe abfragen", async () => {
    const c = client("streng");
    assert.deepEqual(
        (await c.tanMethods()).map((m) => m.securityFunction),
        (await c.tanMedia()).length === 2 ? c.session.allowedTanMethodIds : [],
    );
    const [push] = await c.tanMedia();
    assert.deepEqual([push.name, push.mediumClass, push.isActive], ["Handy von Max", "B", true]);
    assert.equal(push.securityFunction, c.session.allowedTanMethodIds[0]);
});

async function vopTransfer(scenario, name) {
    const c = client(scenario);
    const [giro] = await c.accounts();
    const requests = record(c);
    const promise = c.creditTransfer(giro, { ...transfer, creditor: { name, iban: await erikaIban() } });
    return { c, requests, promise };
}
async function vopError(promise) {
    try {
        await promise;
    } catch (e) {
        assert.ok(e instanceof VopConfirmationRequiredError, `VopConfirmationRequiredError erwartet, war: ${e}`);
        return e;
    }
    assert.fail("VopConfirmationRequiredError erwartet");
}

for (const scenario of ["namensabgleich", "namensabgleich-hkvpa"])
    test(`${scenario}: bei passendem Namen genügt die TAN`, async () => {
        const { c, promise } = await vopTransfer(scenario, "Erika Musterfrau");
        const err = await tanError(promise);
        assert.equal(err.vopResult.result, "match");
        const { dialog, transactionReference, creditTransferSubmission } = err;
        const done = await c.completeCreditTransfer(dialog, transactionReference, "123456", creditTransferSubmission);
        assert.match(done.taskId, /^AUFTRAG-/);
        assert.equal(done.status, "received"); // 0010, die Bank bestätigt die Ausführung nicht
        assert.equal(await balanceOf("max"), 3469.67);
    });

test("namensabgleich: abweichender Name braucht eine Bestätigung und geht nur einmal raus", async () => {
    const { c, promise } = await vopTransfer("namensabgleich", "Erik Musterfrau");
    const { vopResult, dialog, creditTransferSubmission } = await vopError(promise);
    assert.equal(vopResult.result, "closeMatch");
    assert.equal(vopResult.suggestedName, "Erika Musterfrau");
    assert.match(vopResult.notice, /haftet die Bank nicht/);
    assert.equal(await balanceOf("max"), 3482.17);
    const err = await tanError(c.confirmCreditTransfer(dialog, creditTransferSubmission));
    await assert.rejects(c.confirmCreditTransfer(dialog, creditTransferSubmission), /no transfer awaiting/);
    await c.completeCreditTransfer(err.dialog, err.transactionReference, "123456", err.creditTransferSubmission);
    assert.equal(await balanceOf("max"), 3469.67);
});

test("namensabgleich: falscher Name und fremde IBAN", async () => {
    const { promise } = await vopTransfer("namensabgleich", "ACME GmbH");
    assert.equal((await vopError(promise)).vopResult.result, "noMatch");
    const c = client("namensabgleich-hkvpa");
    const [giro] = await c.accounts();
    const creditor = { name: "ACME GmbH", iban: "DE02120300000000202051" };
    const { vopResult } = await vopError(c.creditTransfer(giro, { ...transfer, creditor }));
    assert.deepEqual([vopResult.result, vopResult.reason], ["notApplicable", "AB11"]);
    assert.equal(await balanceOf("max"), 3482.17);
});

test("namensabgleich-push: fragt nach, reicht erneut ein und wartet auf die App", async () => {
    const { c, requests, promise } = await vopTransfer("namensabgleich-push", "Erika Musterfrau");
    const err = await tanError(promise);
    assert.deepEqual(requests, ["HKIDN+HKVVB+HKTAN", "HKVPP+HKCCS+HKTAN", "HKVPP", "HKVPP", "HKVPA+HKCCS+HKTAN"]);
    assert.equal(err.vopResult.result, "match");
    await c.handleDecoupledTanChallenge(err);
    assert.match(err.creditTransferSubmission.taskId, /^AUFTRAG-/);
    assert.equal(err.creditTransferSubmission.status, "received");
    assert.equal(await balanceOf("max"), 3469.67);
});

test("namensabgleich-ohne-tan: passender Name wird direkt ausgeführt", async () => {
    const { requests, promise } = await vopTransfer("namensabgleich-ohne-tan", "Erika Musterfrau");
    const done = await promise;
    assert.equal(done.vopResult.result, "match");
    assert.equal(done.status, "received");
    assert.deepEqual(requests.slice(1), ["HKVPP+HKCCS+HKTAN", "HKVPA", "HKEND"]);
    assert.equal(await balanceOf("max"), 3469.67);
});
