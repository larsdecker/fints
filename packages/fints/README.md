# fints-lib

[![npm](https://img.shields.io/npm/v/fints-lib.svg)](https://www.npmjs.com/package/fints-lib)
[![CI](https://github.com/larsdecker/fints/actions/workflows/ci.yml/badge.svg)](https://github.com/larsdecker/fints/actions/workflows/ci.yml)

A client library for communicating with [FinTS servers](https://www.hbci-zka.de/).

> **Note:** This is a fork and continuation of [Prior99/fints](https://github.com/Prior99/fints). Published as `fints-lib` on npm.

---

## ⚠️ FinTS 4.1 – Experimental Support

The library implements the XML-based protocol **FinTS 4.1** (`FinTS4Client`) according to the public specification. It is
**experimental**, as it has not been tested with a real bank yet:

- **Most German banks only offer FinTS 3.0.** No public list of banks with FinTS 4.1 is known. If in doubt, use `PinTanClient`.
- **The official schemas of FinTS 4.1 are not public.** The messages were derived from the documents of the specification
  and are checked against [own schemas](https://github.com/larsdecker/fints/blob/master/packages/fints/src/v4/__tests__/schemas/README.md), which also list the assumptions made.
- **Supported:** accounts, balances, statements (camt.052 or MT940), holdings, SEPA transfers (also scheduled), SEPA
  direct debits, TAN methods and media, two-step TAN by `tanCallback`.
- **Not supported:** signature cards and key files (RAH), encrypted messages, collective orders, standing orders, approval
  in an app without a TAN (not part of the specification used).

If your bank offers FinTS 4.1, feedback is very welcome.

### Upgrading from 0.17

The implementation of FinTS 4.1 up to version 0.17 used a message format no bank understands and was replaced:

- The functions to build and parse single messages (`buildMessage()`, `buildSegment()`, `parseResponse()`, …) were removed.
- `accounts()` returns the accounts of the user parameters, some of them may not have an IBAN.
- `balance()` throws an error instead of returning zeros if the bank does not provide a balance.
- Errors of the bank are thrown as `FinTS4ResponseError`, failed connections as `FinTS4ConnectionError`.
- `TanChallenge` contains `validUntil` instead of `challengeValidSeconds`, `tanMethodId` instead of `tanMethodName`.
- `preferredHbciVersion` has no effect any longer, as the version can't be negotiated in FinTS 4.1.

---

## Installation

```bash
npm install fints-lib
# or
yarn add fints-lib
```

## Quick Start Examples

### FinTS 3.0 — Stable (recommended)

```typescript
import { PinTanClient } from "fints-lib";

const client = new PinTanClient({
    url: "https://banking.example.com/fints",
    name: "username",
    pin: "12345",
    blz: "12345678",
});

const accounts = await client.accounts();
const balance = await client.balance(accounts[0]);
console.log(`Balance: ${balance.value.value} ${balance.value.currency}`);
```

### FinTS 4.1 — Experimental (XML-based)

```typescript
import { FinTS4Client } from "fints-lib";

// ⚠️ Experimental. Most banks still use FinTS 3.0.
const client = new FinTS4Client({
    url: "https://banking.example.com/fints41",
    name: "username",
    pin: "12345",
    blz: "12345678",
});

const accounts = await client.accounts();
const balance = await client.balance(accounts[0]);
const statements = await client.camtStatements(accounts[0]);
```

### Fetching Transactions (FinTS 3.0)

```typescript
import { PinTanClient } from "fints-lib";

const client = new PinTanClient({
    /* ... */
});
const accounts = await client.accounts();

const startDate = new Date("2024-01-01");
const endDate = new Date("2024-12-31");
const statements = await client.statements(accounts[0], startDate, endDate);

statements.forEach((statement) => {
    statement.transactions.forEach((tx) => {
        console.log(`  ${tx.descriptionStructured?.bookingText}: ${tx.amount} ${tx.currency}`);
    });
});
```

If the bank asks for an approval in an app, use `completeDecoupledStatements()`. It waits for the approval and fetches all
pages. The bank may ask for another approval in between:

```typescript
import { Statement, TanRequiredError } from "fints-lib";

async function fetchStatements(query: () => Promise<Statement[]>): Promise<Statement[]> {
    try {
        return await query();
    } catch (error) {
        if (!(error instanceof TanRequiredError) || !error.isDecoupledTan()) {
            throw error;
        }
        console.log("Please approve the request in your banking app.");
        return fetchStatements(() => client.completeDecoupledStatements(error));
    }
}

const statements = await fetchStatements(() => client.statements(accounts[0], startDate, endDate));
```

For a TAN which the user has to enter, use `completeStatements()` instead. `handleDecoupledTanChallenge()` only returns the
raw response, which contains the first page at most.

### Handling login TAN challenges (FinTS 3.0)

Some banks require a TAN as part of the login dialog. When that happens the library raises a `TanRequiredError`:

```typescript
import { TanRequiredError, TanProcessStep } from "fints-lib";

try {
    const accounts = await client.accounts();
} catch (error) {
    if (error instanceof TanRequiredError) {
        console.log("TAN Challenge:", error.challengeText);
        console.log("Process Step:", error.getStepDescription());

        const dialog = await client.completeLogin(error.dialog, error.transactionReference, "123456");
        const accounts = await client.accounts(dialog);
        await dialog.end();
    }
}
```

If the user approves the login in an app, wait for the approval and continue with `error.dialog`. Pass the dialog to all
further calls, as the bank would ask for another approval otherwise. This also applies to orders:

```typescript
if (error instanceof TanRequiredError && error.isDecoupledTan()) {
    await client.handleDecoupledTanChallenge(error);
    const { dialog } = error;
    const [account] = await client.accounts(dialog);
    const submission = await client.creditTransfer(account, transfer, dialog);
    await dialog.end();
}
```

`creditTransfer()`, `scheduledCreditTransfer()` and `directDebit()` may ask for the login themselves. Nothing was submitted if
the `TanRequiredError` contains neither a `creditTransferSubmission` nor a `directDebitSubmission`: Complete the login and
call the method again with the dialog. The dialog stays open, unless the order itself requires a TAN or a confirmation. In
this case continue with the dialog of the new error; `completeCreditTransfer()` and the like end it.

### Interactive TAN via callback (FinTS 4.1 — Experimental)

```typescript
import { FinTS4Client } from "fints-lib";
import * as readline from "readline";

async function promptTan(challenge: { challengeText?: string; transactionReference: string }): Promise<string> {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    return new Promise((resolve) => {
        rl.question(`TAN: ${challenge.challengeText ?? ""}\nEnter TAN: `, (tan) => {
            rl.close();
            resolve(tan.trim());
        });
    });
}

const client = new FinTS4Client({
    url: "https://banking.example.com/fints41",
    name: "username",
    pin: "12345",
    blz: "12345678",
    tanCallback: promptTan, // invoked automatically when the bank issues a challenge
});

const accounts = await client.accounts();
const statements = await client.camtStatements(accounts[0]);
```

[Submitting SEPA credit transfers](#submitting-a-credit-transfer)
[Submitting SEPA direct debits](#submitting-a-direct-debit)

[Further code examples](README_advanced_usage.md)

## Features

- **FinTS 3.0 (Stable)**: Full support for FinTS 3.0 (HBCI 300) — accounts, balances, statements, credit transfers, direct debits
- **FinTS 4.1 (Experimental)**: XML-based protocol — accounts, balances, statements, holdings, transfers, direct debits, interactive TAN
- **Enhanced Error Handling**: Comprehensive error code mapping with specific exception types
- **Timeout & Retry**: Configurable HTTP timeouts and automatic retry with exponential backoff
- **Multi-Step TAN Flows**: Enhanced support for complex TAN authentication flows
- Parse MT940, camt.052, camt.053 statement formats
- Extract SEPA reference tags from transaction descriptions

## Configuration Options

### FinTS 3.0 (PinTanClient)

```typescript
const client = new PinTanClient({
    url: "https://example.com/fints",
    name: "username",
    pin: "12345",
    blz: "12345678",
    timeout: 45000, // ms, default 30000
    maxRetries: 5, // default 3; transfers, other orders and TANs are never sent twice
    retryDelay: 2000, // ms, default 1000
    tanMethodId: "923", // security function of the TAN method, default: first one allowed by the bank
    tanMedium: "My phone", // name of the TAN medium, if the bank asks for one
    session: storedSession, // see "Reusing a Session"
    debug: true, // logs XML – disable in production
});
```

### FinTS 4.1 (FinTS4Client — Experimental)

```typescript
import { FinTS4Client, createTlsAgent } from "fints-lib";
import fs from "fs";

const client = new FinTS4Client({
    url: "https://example.com/fints41",
    name: "username",
    pin: "12345",
    blz: "12345678",
    timeout: 45000,
    maxRetries: 3,
    debug: false,
    // Interactive TAN callback (invoked automatically on 0030 challenges):
    tanCallback: async (challenge) => promptUser(challenge.challengeText),
    tanMethodId: "912", // see client.tanMethods(), default: first one allowed by the bank
    tanMedium: "My phone", // see client.tanMedia(), if the bank asks for one
    // Custom TLS agent for banks with private CA certificates (Node.js only):
    fetchOptions: {
        agent: createTlsAgent({
            ca: fs.readFileSync("/path/to/bank-ca.pem", "utf8"),
        }),
    },
});
```

## Reusing a Session (FinTS 3.0)

A client synchronizes with the bank once and reuses the result for all further calls. Store the session to also reuse it
in later clients. The bank then recognizes them as the same system, which may save TAN requests as well:

```typescript
const client = new PinTanClient({ ...config, session: stored ? JSON.parse(stored) : undefined });
const accounts = await client.accounts();
stored = JSON.stringify(client.session); // the bank may have updated it
```

The session contains no PIN, but the username and account numbers, so protect it accordingly. It is only valid for the
same `blz` and `name`. If the bank rejects it (e.g. after months without use), call `await client.synchronize()` to
obtain a new one. This is not done automatically, as repeated logins may lock the account.

## Choosing the TAN Method and Medium (FinTS 3.0)

```typescript
const methods = await client.tanMethods(); // pass `securityFunction` as `tanMethodId`
const media = await client.tanMedia(); // pass `name` as `tanMedium`, e.g. for the active ones (`isActive`)
```

`tanMedia()` throws an error if the bank does not support the query (`HKTAB`).

## Error Handling

```typescript
import { FinTSError, AuthenticationError, PinError, StrongAuthenticationRequiredError } from "fints-lib";

try {
    const accounts = await client.accounts();
} catch (error) {
    if (error instanceof PinError) {
        console.error("PIN is incorrect:", error.message);
    } else if (error instanceof AuthenticationError) {
        console.error("Authentication failed:", error.message);
    } else if (error instanceof StrongAuthenticationRequiredError) {
        console.error("PSD2 strong customer authentication required:", error.message);
    } else if (error instanceof FinTSError) {
        console.error("FinTS error:", error.code, error.message);
    }
}
```

### FinTS 4.1 TAN errors

When a FinTS 4.1 server requires a TAN but no `tanCallback` is configured, a `FinTS4TanRequiredError` is thrown:

```typescript
import { FinTS4Client, FinTS4TanRequiredError } from "fints-lib";

try {
    const statements = await client.camtStatements(accounts[0]);
} catch (error) {
    if (error instanceof FinTS4TanRequiredError) {
        console.error("TAN required:", error.challenge.challengeText);
        // Solution: configure tanCallback in FinTS4Client
    }
}
```

### Redirects

Redirects are not followed, as every request contains the PIN. A `RedirectError` names the new address, so that you can check
it and update the configured `url`.

## Common Use Cases

### Check Account Balance

```typescript
const accounts = await client.accounts();
const balance = await client.balance(accounts[0]);
console.log(`Current Balance: ${balance.value.value} ${balance.value.currency}`);
```

### Fetch Recent Transactions

```typescript
const endDate = new Date();
const startDate = new Date(endDate.getTime() - 30 * 24 * 60 * 60 * 1000);
const statements = await client.statements(accounts[0], startDate, endDate);

statements.forEach((statement) => {
    statement.transactions.forEach((tx) => {
        console.log(`${tx.amount} ${tx.currency} — ${tx.purpose || ""}`);
    });
});
```

### Working with Environment Variables (Recommended)

```typescript
if (!process.env.FINTS_URL || !process.env.FINTS_USERNAME || !process.env.FINTS_PIN || !process.env.FINTS_BLZ) {
    throw new Error("Required environment variables are not set");
}
const client = new PinTanClient({
    url: process.env.FINTS_URL,
    name: process.env.FINTS_USERNAME,
    pin: process.env.FINTS_PIN,
    blz: process.env.FINTS_BLZ,
    debug: process.env.NODE_ENV === "development",
});
```

## Submitting a credit transfer

```typescript
import {
    PinTanClient,
    CreditTransferRequest,
    TanRequiredError,
    TransferOutcomeUnknownError,
    VopConfirmationRequiredError,
} from "fints-lib";

const transfer: CreditTransferRequest = {
    debtorName: "John Doe",
    creditor: { name: "ACME GmbH", iban: "DE44500105175407324931", bic: "INGDDEFFXXX" },
    amount: 100.0,
    remittanceInformation: "Invoice 0815",
};

async function submit() {
    try {
        return await client.creditTransfer(account, transfer);
    } catch (error) {
        if (!(error instanceof VopConfirmationRequiredError)) {
            throw error;
        }
        // The name does not match the IBAN. Show the result and the bank's notice before asking the user.
        const { result, suggestedName, notice } = error.vopResult;
        if (!(await askUser(result, suggestedName, notice))) {
            await error.dialog.end();
            return undefined; // not executed
        }
        return client.confirmCreditTransfer(error.dialog, error.creditTransferSubmission);
    }
}

try {
    const submission = await submit();
    console.log(submission?.status, submission?.taskId);
} catch (error) {
    if (!(error instanceof TanRequiredError)) {
        throw error;
    }
    const completed = await client.completeCreditTransfer(
        error.dialog,
        error.transactionReference,
        "123456",
        error.creditTransferSubmission!,
    );
    console.log(completed.status, completed.taskId);
}
```

### Verification of Payee

If the bank requires it, the payee's name is compared with the IBAN before the transfer is executed. This applies to
`creditTransfer()` and `scheduledCreditTransfer()`:

- **Match:** nothing to do. The result is available as `vopResult` of the submission or `TanRequiredError`.
- **Close match, no match or check not possible:** a `VopConfirmationRequiredError` is thrown. Nothing is executed until
  you call `confirmCreditTransfer()`. You have to show `notice` to the user before. If `isNoticeHtml` is set, it contains
  simple HTML tags, so sanitize it before rendering.

Some banks ask for the TAN although the name deviates and need no separate confirmation. The deviation is only reported
as `vopResult` of the `TanRequiredError` then, so always show it together with the challenge.

### Was the transfer executed?

| Outcome                              | Meaning                                                                        |
| ------------------------------------ | ------------------------------------------------------------------------------ |
| Submission with `status: "executed"` | The bank confirmed the execution.                                              |
| Submission with `status: "received"` | The bank accepted the transfer without confirming the execution yet.           |
| `ResponseError`                      | The bank rejected the request, the transfer was not executed.                  |
| `TransferOutcomeUnknownError`        | Unknown, e.g. the connection was interrupted. Check the statements first.      |
| `DecoupledTanError`                  | The approval was not observed. It may still be given, so check the statements. |

## Changing the PIN

```typescript
import { TanRequiredError } from "fints-lib";

try {
    await client.changePin(newPin);
} catch (error) {
    if (!(error instanceof TanRequiredError)) {
        throw error;
    }
    await client.completeChangePin(error.dialog, error.transactionReference, "123456", newPin);
}
```

Once the bank confirmed the change, the client uses the new PIN for all further requests. The config object passed to
the constructor is not modified, so remember to update the PIN wherever you store it.

## Submitting a direct debit

```typescript
import { PinTanClient, TanRequiredError, DirectDebitRequest } from "fints-lib";

const debit: DirectDebitRequest = {
    creditorName: "ACME GmbH",
    creditorId: "DE98ZZZ09999999999",
    debtor: { name: "John Doe", iban: "DE02120300000000202051" },
    amount: 42.5,
    mandateId: "MANDATE-123",
    mandateSignatureDate: new Date("2022-01-10"),
    requestedCollectionDate: new Date(),
    remittanceInformation: "Invoice 0815",
};

try {
    const submission = await client.directDebit(account, debit);
    console.log(submission.status, submission.taskId);
} catch (error) {
    if (error instanceof TanRequiredError) {
        const submission = error.directDebitSubmission!;
        const completed = await client.completeDirectDebit(
            error.dialog,
            error.transactionReference,
            "123456",
            submission,
        );
        console.log(completed.status, completed.taskId);
    }
}
```

The `status` is `executed` if the bank confirmed that it processed the order, and `received` if it only accepted the order.
In both cases the amount is collected on the requested date. A `ResponseError` means that the bank rejected the order. After
a `DirectDebitOutcomeUnknownError`, e.g. because the connection was interrupted, check with the bank before submitting the
direct debit again.

## Characters in SEPA orders

Names and the remittance information may only contain `a-z A-Z 0-9 / - ? : ( ) . , ' + Ä Ö Ü ä ö ü ß & * $ %` and spaces.
Banks may replace other characters or reject the order, so the library throws an error before contacting the bank. Use
`toSepaText()` to replace them, and show the result to the user before submitting the order:

```typescript
import { toSepaText } from "fints-lib";

toSepaText("Café – Zoë"); // "Cafe - Zoe"
```

Identifiers (message, payment information, end-to-end, mandate and creditor) support neither umlauts nor `& * $ %`. They must
not start or end with a slash or contain `//`.

## Resources

- [API Reference](https://prior99.gitlab.io/fints)
- [Official specification](https://www.hbci-zka.de/spec/3_0.htm)
- [Database of banks with their URLs](https://github.com/jhermsmeier/fints-institute-db)

## Installation

```bash
npm install fints-lib
# or
yarn add fints-lib
```

## Quick Start Examples

### Basic Account Information

```typescript
import { PinTanClient } from "fints-lib";

// Initialize client with minimal configuration
const client = new PinTanClient({
    url: "https://banking.example.com/fints",
    name: "username",
    pin: "12345",
    blz: "12345678",
});

// Fetch all accounts
const accounts = await client.accounts();
console.log(accounts); // List of all accounts

// Get balance for first account
const balance = await client.balance(accounts[0]);
console.log(`Balance: ${balance.value.value} ${balance.value.currency}`);
```

### Fetching Transactions

```typescript
import { PinTanClient } from "fints-lib";

const client = new PinTanClient({
    url: "https://banking.example.com/fints",
    name: "username",
    pin: "12345",
    blz: "12345678",
});

const accounts = await client.accounts();

// Fetch transactions for a date range
const startDate = new Date("2024-01-01");
const endDate = new Date("2024-12-31");
const statements = await client.statements(accounts[0], startDate, endDate);

// Process transactions
statements.forEach((statement) => {
    console.log(`Statement from ${statement.date}`);
    statement.transactions.forEach((tx) => {
        console.log(`  ${tx.descriptionStructured?.bookingText}: ${tx.amount} ${tx.currency}`);
    });
});
```

### Handling login TAN challenges

Some banks require a TAN as part of the login dialog. When that happens the library raises a `TanRequiredError`. The error now includes enhanced information about the TAN process state and context. You can complete the login by submitting the TAN and continue working with the returned dialog:

```typescript
import { TanRequiredError, TanProcessStep } from "fints-lib";

try {
    const accounts = await client.accounts();
} catch (error) {
    if (error instanceof TanRequiredError) {
        // Enhanced error information
        console.log("TAN Challenge:", error.challengeText);
        console.log("Process Step:", error.getStepDescription());
        console.log("Triggering Segment:", error.triggeringSegment);
        console.log("Is Multi-Step:", error.isMultiStep());

        // Complete the login with TAN
        const dialog = await client.completeLogin(error.dialog, error.transactionReference, "123456");
        const accounts = await client.accounts(dialog);
        await dialog.end();
    }
}
```

[Submitting SEPA credit transfers](#submitting-a-credit-transfer)
[Submitting SEPA direct debits](#submitting-a-direct-debit)

[Further code examples](README_advanced_usage.md)

## Features

- **FinTS 3.0 Compatibility**: Full support for FinTS 3.0 (HBCI version 300) protocol
- **Enhanced Error Handling**: Comprehensive error code mapping with specific exception types
- **Timeout & Retry**: Configurable HTTP timeouts and automatic retry with exponential backoff
- **Multi-Step TAN Flows**: Enhanced support for complex TAN authentication flows
- Load list of accounts.
- Load list of statements and transactions in specified range.
- Fetch current account balances.
- List depot holdings.
- Initiate SEPA credit transfers (pain.001) with TAN handling.
- Submit SEPA direct debit orders (pain.008) with TAN handling.
- Parse statement [MT940](https://en.wikipedia.org/wiki/MT940) format.
- Parse transaction descriptions.
- Extract [reference tags](https://www.dzbank.de/content/dam/dzbank_de/de/home/produkte_services/Firmenkunden/PDF-Dokumente/transaction%20banking/elektronicBanking/SEPA-Belegungsregeln_MT940-DK_082016.~644b217ec96b35dfffcaf18dc2df800a.pdf) from transactions.
- List supported TAN methods.
- Parse basic metadata.

## Configuration Options

### Basic Configuration

```typescript
const client = new PinTanClient({
    url: "https://example.com/fints",
    name: "username",
    pin: 12345,
    blz: 12345678,
});
```

### Advanced Configuration with Timeout & Retry

```typescript
const client = new PinTanClient({
    url: "https://example.com/fints",
    name: "username",
    pin: 12345,
    blz: 12345678,
    // Optional: Configure HTTP timeout (default: 30000ms)
    timeout: 45000,
    // Optional: Configure max retry attempts (default: 3)
    maxRetries: 5,
    // Optional: Configure retry delay for exponential backoff (default: 1000ms)
    retryDelay: 2000,
    // Optional: Enable debug mode
    debug: true,
});
```

## Error Handling

The library now provides comprehensive error handling with specific exception types:

```typescript
import {
    FinTSError,
    AuthenticationError,
    PinError,
    OrderRejectedError,
    DialogAbortedError,
    StrongAuthenticationRequiredError,
} from "fints-lib";

try {
    const accounts = await client.accounts();
} catch (error) {
    if (error instanceof PinError) {
        console.error("PIN is incorrect:", error.message);
    } else if (error instanceof AuthenticationError) {
        console.error("Authentication failed:", error.message);
    } else if (error instanceof StrongAuthenticationRequiredError) {
        console.error("Strong customer authentication (PSD2) required:", error.message);
    } else if (error instanceof FinTSError) {
        console.error("FinTS error:", error.code, error.message);
    }
}
```

### Error Code Mapping

All FinTS error codes are now mapped to descriptive messages:

```typescript
import { formatErrorCode, getErrorCodeInfo } from "fints-lib";

// Get detailed information about an error code
const info = getErrorCodeInfo("9942"); // PIN incorrect
console.log(info.category); // "error"
console.log(info.message); // "PIN falsch"

// Format error code with message
const formatted = formatErrorCode("9942", "Custom message");
// Output: "[9942] PIN falsch - Custom message"
```

## Common Use Cases

### Check Account Balance

```typescript
import { PinTanClient } from "fints-lib";

const client = new PinTanClient({
    url: process.env.FINTS_URL,
    name: process.env.FINTS_USERNAME,
    pin: process.env.FINTS_PIN,
    blz: process.env.FINTS_BLZ,
});

const accounts = await client.accounts();

// Get balance for a specific account
const balance = await client.balance(accounts[0]);
console.log(`Current Balance: ${balance.value.value} ${balance.value.currency}`);
console.log(`Available: ${balance.availableBalance?.value || "N/A"}`);
```

### Fetch Recent Transactions

```typescript
import { PinTanClient } from "fints-lib";

const client = new PinTanClient({
    url: process.env.FINTS_URL,
    name: process.env.FINTS_USERNAME,
    pin: process.env.FINTS_PIN,
    blz: process.env.FINTS_BLZ,
});

const accounts = await client.accounts();

// Get transactions from the last 30 days
const endDate = new Date();
const startDate = new Date(endDate.getTime() - 30 * 24 * 60 * 60 * 1000);

const statements = await client.statements(accounts[0], startDate, endDate);

statements.forEach((statement) => {
    console.log(`\nStatement: ${statement.date}`);
    statement.transactions.forEach((tx) => {
        const booking = tx.descriptionStructured?.bookingText || "Transaction";
        const purpose = tx.purpose || "";
        console.log(`  ${booking}: ${tx.amount} ${tx.currency}`);
        if (purpose) console.log(`    Purpose: ${purpose}`);
    });
});
```

### List All Accounts with Details

```typescript
import { PinTanClient } from "fints-lib";

const client = new PinTanClient({
    url: process.env.FINTS_URL,
    name: process.env.FINTS_USERNAME,
    pin: process.env.FINTS_PIN,
    blz: process.env.FINTS_BLZ,
});

const accounts = await client.accounts();

console.log(`Found ${accounts.length} account(s):\n`);

for (const account of accounts) {
    console.log(`Account: ${account.accountName || "Unnamed"}`);
    console.log(`  IBAN: ${account.iban}`);
    console.log(`  Type: ${account.accountType || "N/A"}`);
    console.log(`  Number: ${account.accountNumber || "N/A"}`);

    try {
        const balance = await client.balance(account);
        console.log(`  Balance: ${balance.value.value} ${balance.value.currency}`);
    } catch (error) {
        console.log(`  Balance: Unable to retrieve`);
    }
    console.log();
}
```

### Working with Environment Variables (Recommended)

```typescript
import { PinTanClient } from "fints-lib";

// Create client using environment variables for credentials
// Ensure environment variables are set before running
if (!process.env.FINTS_URL || !process.env.FINTS_USERNAME || !process.env.FINTS_PIN || !process.env.FINTS_BLZ) {
    throw new Error("Required environment variables are not set");
}

const client = new PinTanClient({
    url: process.env.FINTS_URL,
    name: process.env.FINTS_USERNAME,
    pin: process.env.FINTS_PIN,
    blz: process.env.FINTS_BLZ,
    debug: process.env.NODE_ENV === "development",
});

// Example .env file:
// FINTS_URL=https://banking.example.com/fints
// FINTS_USERNAME=myusername
// FINTS_PIN=mypin
// FINTS_BLZ=12345678
// NODE_ENV=development
```

The messages are only printed after enabling the logger. They go to stderr, unless another output is set:

```typescript
import { logger } from "fints-lib";

logger.silent = false;
// Optional, e.g. to use winston:
logger.output = (level, message) => winstonLogger.log(level, message);
```

## Missing

## Submitting a credit transfer

```typescript
import { PinTanClient, TanRequiredError, CreditTransferRequest } from "fints-lib";

const client = new PinTanClient({
    url: "https://example.com/fints",
    name: "username",
    pin: 12345,
    blz: 12345678,
});

const accounts = await client.accounts();
const account = accounts[0];

const transfer: CreditTransferRequest = {
    debtorName: "John Doe",
    creditor: {
        name: "ACME GmbH",
        iban: "DE44500105175407324931",
        bic: "INGDDEFFXXX",
    },
    amount: 100.0,
    remittanceInformation: "Invoice 0815",
};

try {
    const submission = await client.creditTransfer(account, transfer);
    console.log(submission.taskId);
} catch (error) {
    if (error instanceof TanRequiredError) {
        const submission = error.creditTransferSubmission!;
        const completed = await client.completeCreditTransfer(
            error.dialog,
            error.transactionReference,
            "123456",
            submission,
        );
        console.log(completed.taskId);
    }
}
```

## Submitting a direct debit

```typescript
import { PinTanClient, TanRequiredError, DirectDebitRequest } from "fints-lib";

const client = new PinTanClient({
    url: "https://example.com/fints",
    name: "username",
    pin: 12345,
    blz: 12345678,
});

const accounts = await client.accounts();
const account = accounts[0];

const debit: DirectDebitRequest = {
    creditorName: "ACME GmbH",
    creditorId: "DE98ZZZ09999999999",
    debtor: {
        name: "John Doe",
        iban: "DE02120300000000202051",
    },
    amount: 42.5,
    mandateId: "MANDATE-123",
    mandateSignatureDate: new Date("2022-01-10"),
    requestedCollectionDate: new Date(),
    remittanceInformation: "Invoice 0815",
};

try {
    const submission = await client.directDebit(account, debit);
    console.log(submission.taskId);
} catch (error) {
    if (error instanceof TanRequiredError) {
        const submission = error.directDebitSubmission!;
        const completed = await client.completeDirectDebit(
            error.dialog,
            error.transactionReference,
            "123456",
            submission,
        );
        console.log(completed.taskId);
    }
}
```

## Resources

- [API Reference](https://prior99.gitlab.io/fints)
- [Official specification](https://www.hbci-zka.de/spec/3_0.htm)
- [Database of banks with their URLs](https://github.com/jhermsmeier/fints-institute-db)
