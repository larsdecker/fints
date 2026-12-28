import { RequestListener } from "http";
import { createServer, Server } from "https";
import { AddressInfo } from "net";
import { brotliCompressSync, deflateSync, gzipSync } from "zlib";
import { FinTS4Client } from "../v4/client";
import { createTlsAgent, FinTS4HttpConnection } from "../v4/connection";
import { certificate, privateKey } from "./tls-certificate";

let server: Server;
let url: string;
let requests: { method: string; headers: Record<string, unknown>; body: string }[];
let respond: RequestListener;

beforeEach(async () => {
    requests = [];
    respond = (_, response) => response.end("<Antwort>Grüße</Antwort>");
    server = createServer({ cert: certificate, key: privateKey }, (request, response) => {
        const chunks: Buffer[] = [];
        request.on("data", (chunk) => chunks.push(chunk));
        request.on("end", () => {
            const { method, headers } = request;
            requests.push({ method, headers, body: Buffer.concat(chunks).toString("utf8") });
            respond(request, response);
        });
    });
    await new Promise<void>((resolve) => server.listen(0, resolve));
    url = `https://localhost:${(server.address() as AddressInfo).port}/fints`;
});

afterEach(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
});

const connect = (agent?: unknown, options = {}) =>
    new FinTS4HttpConnection({ url, maxRetries: 0, fetchOptions: { agent }, ...options });

test("the certificate of an unknown authority is rejected", async () => {
    await expect(connect().send("<Anfrage/>")).rejects.toThrow("Request failed");
    await expect(connect(createTlsAgent({})).send("<Anfrage/>")).rejects.toThrow("self-signed certificate");
    expect(requests).toEqual([]);
});

test("the certificate is accepted if its authority is configured", async () => {
    const response = await connect(createTlsAgent({ ca: certificate })).send("<Anfrage>ä</Anfrage>");
    expect(response).toBe("<Antwort>Grüße</Antwort>");
    expect(requests).toMatchObject([
        {
            method: "POST",
            body: "<Anfrage>ä</Anfrage>",
            headers: { "content-type": 'application/vnd.fints; charset="UTF-8"', "content-length": "21" },
        },
    ]);
});

test("the certificate still has to match the host", async () => {
    url = url.replace("localhost", "127.0.0.1");
    await expect(connect(createTlsAgent({ ca: certificate })).send("<Anfrage/>")).rejects.toThrow("does not match");
    expect(requests).toEqual([]);
});

test("the verification can be disabled", async () => {
    const response = await connect(createTlsAgent({ rejectUnauthorized: false })).send("<Anfrage/>");
    expect(response).toBe("<Antwort>Grüße</Antwort>");
});

test("the client uses its tlsOptions", async () => {
    const config = { url, name: "max", pin: "12345", blz: "12345678", maxRetries: 0 };
    const client = new FinTS4Client({ ...config, tlsOptions: { ca: certificate } });
    await expect(client.accounts()).rejects.toThrow("no FinTS 4.1 message");
    expect(requests.length).toBeGreaterThan(0);
});

test("redirects are not followed", async () => {
    respond = (_, response) => response.writeHead(307, { location: "/other" }).end();
    await expect(connect(createTlsAgent({ ca: certificate })).send("<Anfrage/>")).rejects.toThrow(
        `${url.slice(0, -6)}/other`,
    );
    expect(requests).toHaveLength(1);
});

test.each([500, 204, 304])("the status %s is reported or has no content", async (status) => {
    respond = (_, response) => response.writeHead(status).end();
    const result = connect(createTlsAgent({ ca: certificate })).send("<Anfrage/>");
    await (status === 204 ? expect(result).resolves.toBe("") : expect(result).rejects.toThrow());
});

test.each([
    ["before", () => undefined],
    ["during", (_: unknown, response: any) => response.write("<Ant")],
])("the timeout applies %s the response", async (_, listener) => {
    respond = listener as RequestListener;
    const connection = connect(createTlsAgent({ ca: certificate }), { timeout: 200 });
    await expect(connection.send("<Anfrage/>")).rejects.toThrow("Request timed out");
});

test("a failed request is repeated", async () => {
    respond = (_, response) => response.writeHead(requests.length === 1 ? 503 : 200).end("<x/>");
    const connection = connect(createTlsAgent({ ca: certificate }), { maxRetries: 1, retryDelay: 1 });
    await expect(connection.send("<Anfrage/>")).resolves.toBe("<x/>");
});

test.each([
    ["gzip", gzipSync],
    ["deflate", deflateSync],
    ["br", brotliCompressSync],
    ["identity", (content: Buffer) => content],
    ["deflate, gzip", (content: Buffer) => gzipSync(deflateSync(content))],
])("a response compressed by %s is decompressed", async (encoding, compress) => {
    respond = (_, response) =>
        response.writeHead(200, { "content-encoding": encoding }).end(compress(Buffer.from("<Antwort>ä</Antwort>")));
    const connection = connect(createTlsAgent({ ca: certificate }));
    await expect(connection.send("<Anfrage/>")).resolves.toBe("<Antwort>ä</Antwort>");
});

test("a damaged compressed response is reported", async () => {
    respond = (_, response) => response.writeHead(200, { "content-encoding": "gzip" }).end("<x/>");
    await expect(connect(createTlsAgent({ ca: certificate })).send("<Anfrage/>")).rejects.toThrow("incorrect header");
});
