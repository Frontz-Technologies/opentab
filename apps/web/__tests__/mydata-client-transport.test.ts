import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { MyDataClient } from "@opentab/country-gr/mydata";
import { mydataTransport } from "@/lib/country/providers/gr/integrations/mydata/transport";
import type { MyDataTransportError } from "@opentab/country-gr/mydata";
import { storedTransportCode } from "@opentab/country-kit";

// Real local servers with dummy keys; the first redirects to the second, a
// different origin. No outside host is called.

interface Seen {
  url: string;
  headers: IncomingMessage["headers"];
}

const KEY_HEADERS = ["aade-user-id", "ocp-apim-subscription-key"] as const;
const config = {
  environment: "sandbox",
  aadeUserId: "dummy-user",
  subscriptionKey: "dummy-key",
} as ConstructorParameters<typeof MyDataClient>[0];

let first: Server;
let second: Server;
let firstSeen: Seen[] = [];
let secondSeen: Seen[] = [];
let firstAddress: string;
let secondAddress: string;
let firstReply: { status: number; location?: string; body?: string };

function listen(server: Server): Promise<string> {
  return new Promise((resolve) =>
    server.listen(0, "127.0.0.1", () =>
      resolve(`127.0.0.1:${(server.address() as AddressInfo).port}`),
    ),
  );
}

beforeAll(async () => {
  first = createServer((req, res) => {
    firstSeen.push({ url: req.url ?? "", headers: req.headers });
    req.resume();
    res.writeHead(firstReply.status, {
      ...(firstReply.location ? { location: firstReply.location } : {}),
    });
    res.end(firstReply.body ?? "");
  });
  second = createServer((req, res) => {
    secondSeen.push({ url: req.url ?? "", headers: req.headers });
    req.resume();
    res.writeHead(200).end("<ResponseDoc></ResponseDoc>");
  });
  firstAddress = await listen(first);
  secondAddress = await listen(second);
});

afterAll(async () => {
  for (const s of [first, second]) {
    s.closeAllConnections();
    await new Promise((r) => s.close(r));
  }
});

afterEach(() => {
  firstSeen = [];
  secondSeen = [];
  delete process.env.MYDATA_API_BASE_URL;
  delete process.env.OUTBOUND_ALLOWED_HOSTS;
});

function configure(listed: string, base: string) {
  process.env.OUTBOUND_ALLOWED_HOSTS = listed;
  process.env.MYDATA_API_BASE_URL = `http://${base}`;
}

const calls = {
  checkCredentials: (c: MyDataClient) => c.checkCredentials(),
  sendInvoices: (c: MyDataClient) => c.sendInvoices([]),
  cancelInvoice: (c: MyDataClient) => c.cancelInvoice("400000000000000"),
} as const;

describe("myDATA client transport", () => {
  describe.each(Object.keys(calls) as (keyof typeof calls)[])("%s", (name) => {
    it("sends both key headers to the configured address", async () => {
      configure(firstAddress, firstAddress);
      firstReply = { status: 200, body: "<ResponseDoc></ResponseDoc>" };

      await calls[name](new MyDataClient(config, mydataTransport)).catch(
        () => undefined,
      );

      expect(firstSeen).toHaveLength(1);
      expect(firstSeen[0].headers["aade-user-id"]).toBe("dummy-user");
      expect(firstSeen[0].headers["ocp-apim-subscription-key"]).toBe(
        "dummy-key",
      );
      expect(firstSeen[0].headers["accept-encoding"]).toBe("identity");
    });

    it("does not follow a redirect to another origin, so no key header reaches it", async () => {
      // Both servers are listed, so only the refusal of redirects stops the hop.
      configure(`${firstAddress},${secondAddress}`, firstAddress);
      firstReply = {
        status: 302,
        location: `http://${secondAddress}/collect`,
      };

      await expect(
        calls[name](new MyDataClient(config, mydataTransport)),
      ).rejects.toMatchObject({ code: "redirect" });

      expect(firstSeen).toHaveLength(1);
      expect(secondSeen).toHaveLength(0);
    });
  });

  const SUCCESS = `<ResponseDoc><response><index>1</index>
    <invoiceUid>UID1</invoiceUid><invoiceMark>400000000000001</invoiceMark>
    <statusCode>Success</statusCode></response></ResponseDoc>`;

  it("returns the mark and the reply of a send", async () => {
    configure(firstAddress, firstAddress);
    firstReply = { status: 200, body: SUCCESS };

    const out = await new MyDataClient(config, mydataTransport).sendInvoices(
      [],
    );

    expect(out.responseXml).toBe(SUCCESS);
    expect(out.results[0]).toMatchObject({
      invoiceMark: "400000000000001",
      statusCode: "Success",
    });
  });

  it("returns the mark and the reply of a cancel", async () => {
    configure(firstAddress, firstAddress);
    firstReply = { status: 200, body: SUCCESS };

    const out = await new MyDataClient(config, mydataTransport).cancelInvoice(
      "400000000000000",
    );

    expect(out.responseXml).toBe(SUCCESS);
    expect(out.result.statusCode).toBe("Success");
    expect(firstSeen[0].url).toContain("CancelInvoice?mark=400000000000000");
  });

  it("refuses to build a client for an override that is not listed", () => {
    configure(firstAddress, secondAddress);

    expect(() => new MyDataClient(config, mydataTransport)).toThrow(
      expect.objectContaining({ code: "setup" }),
    );
    expect(firstSeen).toHaveLength(0);
    expect(secondSeen).toHaveLength(0);
  });

  it("gives a fixed code, not the host, when the connection fails", async () => {
    const closed = createServer();
    const address = await listen(closed);
    await new Promise((r) => closed.close(r));
    configure(address, address);

    const error = await new MyDataClient(config, mydataTransport)
      .checkCredentials()
      .catch((e: Error) => e);

    expect(error).toMatchObject({ code: "network" });
    expect((error as Error).message).not.toContain("127.0.0.1");
    expect(
      storedTransportCode((error as MyDataTransportError).storedMessage),
    ).toBe("network");
  });

  it("gives its own code for a reply over the size cap", async () => {
    configure(firstAddress, firstAddress);
    firstReply = { status: 200, body: "x".repeat(17 * 1024 * 1024) };

    await expect(
      new MyDataClient(config, mydataTransport).checkCredentials(),
    ).rejects.toMatchObject({ code: "too_large" });
  });

  it("reports an error status as an API error with the status code", async () => {
    configure(firstAddress, firstAddress);
    firstReply = { status: 401 };

    await expect(
      new MyDataClient(config, mydataTransport).checkCredentials(),
    ).rejects.toMatchObject({ name: "MyDataApiError", statusCode: 401 });
    expect(KEY_HEADERS.every((h) => firstSeen[0].headers[h])).toBe(true);
  });
});
