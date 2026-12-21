import type { HostFetchResponse, HostLogger } from "@opentab/country-kit";
import type {
  PageIteratorOptions,
  RequestOptions,
} from "./inbound/request-docs";
import {
  iteratePages,
  REQUEST_LIMITS,
  requestPage,
} from "./inbound/request-docs";
import type { RequestDocsQuery } from "./inbound/request-query";
import type { RequestedDocPage } from "./inbound/types";
import type {
  MyDataConfig,
  MyDataInvoice,
  MyDataTransport,
  SendInvoiceResult,
} from "./types";
import { buildInvoicesDoc } from "./xml-builder";
import { parseResponse } from "./xml-parser";
import {
  classifyTransportError,
  MyDataTransportError,
} from "./transport-error";

/**
 * A request the authority already accepted must not be reported failed and
 * resent just because the answer was slow.
 */
const REQUEST_TIMEOUT_MS = 300_000;

/** Reply of one call: status and text body. */
interface MyDataReply {
  status: number;
  text: string;
}

export class MyDataClient {
  private baseUrl: string;
  private config: MyDataConfig;
  private transport: MyDataTransport;
  private log: HostLogger;
  private aadeUserId: string;
  private subscriptionKey: string;

  constructor(config: MyDataConfig, transport: MyDataTransport) {
    this.config = config;
    this.transport = transport;
    this.log = transport.host.log("mydata-client");
    try {
      this.baseUrl = transport.baseUrl(config.environment);
    } catch (error) {
      this.log.warn("base url refused", {
        code: classifyTransportError(error),
      });
      throw new MyDataTransportError(classifyTransportError(error));
    }
    this.aadeUserId = config.aadeUserId;
    this.subscriptionKey = config.subscriptionKey;
  }

  private getHeaders(): Record<string, string> {
    return {
      "aade-user-id": this.aadeUserId,
      "ocp-Apim-Subscription-Key": this.subscriptionKey,
      "Content-Type": "application/xml",
    };
  }

  /**
   * The host port enforces https (or a listed override) and rejects redirects, so the key headers only reach the origin they were
   * built for.
   */
  private async call(
    endpoint: string,
    method: "GET" | "POST",
    body?: string,
  ): Promise<MyDataReply> {
    let res: HostFetchResponse;
    try {
      res = await this.transport.host.fetch(endpoint, {
        method,
        headers: { ...this.getHeaders(), "Accept-Encoding": "identity" },
        body,
        maxRedirects: 0,
        timeoutMs: REQUEST_TIMEOUT_MS,
        maxBytes: REQUEST_LIMITS.maxBytes,
      });
    } catch (error) {
      // The original text can name a host or an address: keep only a code.
      const code = classifyTransportError(error);
      this.log.warn("call failed", { method, code });
      throw new MyDataTransportError(code);
    }
    return { status: res.status, text: res.body.toString("utf8") };
  }

  private failure(reply: MyDataReply): MyDataApiError {
    return new MyDataApiError(
      `myDATA API error: ${reply.status}`,
      reply.status,
      reply.text,
    );
  }

  async sendInvoices(invoices: MyDataInvoice[]): Promise<{
    results: SendInvoiceResult[];
    requestXml: string;
    responseXml: string;
  }> {
    const requestXml = buildInvoicesDoc(invoices);

    const endpoint = `${this.baseUrl}/SendInvoicesDoc`;
    const done = this.log.time("sendInvoicesDoc");
    const response = await this.call(endpoint, "POST", requestXml);

    const responseXml = response.text;
    done("SendInvoicesDoc response", {
      endpoint,
      status: response.status,
      invoiceCount: invoices.length,
    });

    if (!isOk(response)) throw this.failure(response);

    const results = parseResponse(responseXml);
    return { results, requestXml, responseXml };
  }

  async checkCredentials(): Promise<void> {
    const endpoint = `${this.baseUrl}/RequestTransmittedDocs?mark=0`;
    const done = this.log.time("checkCredentials");
    const response = await this.call(endpoint, "GET");
    done("RequestTransmittedDocs response", {
      endpoint,
      status: response.status,
    });

    if (!isOk(response)) throw this.failure(response);
  }

  /** Documents received by this entity (read-only). */
  requestDocs(
    query: RequestDocsQuery,
    options?: RequestOptions,
  ): Promise<RequestedDocPage> {
    return requestPage(
      this.transport,
      this.config,
      "RequestDocs",
      query,
      options,
    );
  }

  /** Documents transmitted by this entity (read-only). */
  requestTransmittedDocs(
    query: RequestDocsQuery,
    options?: RequestOptions,
  ): Promise<RequestedDocPage> {
    return requestPage(
      this.transport,
      this.config,
      "RequestTransmittedDocs",
      query,
      options,
    );
  }

  /** Pages of one read operation, one at a time; see `iteratePages`. */
  pages(
    operation: "RequestDocs" | "RequestTransmittedDocs",
    query: RequestDocsQuery,
    options?: PageIteratorOptions,
  ): AsyncGenerator<RequestedDocPage> {
    return iteratePages(this.transport, this.config, operation, query, options);
  }

  async cancelInvoice(mark: string): Promise<{
    result: SendInvoiceResult;
    responseXml: string;
  }> {
    const endpoint = `${this.baseUrl}/CancelInvoice?mark=${encodeURIComponent(mark)}`;
    const done = this.log.time("cancelInvoice");
    const response = await this.call(endpoint, "POST");

    const responseXml = response.text;
    done("CancelInvoice response", { endpoint, status: response.status });

    if (!isOk(response)) throw this.failure(response);

    const results = parseResponse(responseXml);
    return { result: results[0], responseXml };
  }
}

function isOk(reply: MyDataReply): boolean {
  return reply.status >= 200 && reply.status < 300;
}

export class MyDataApiError extends Error {
  constructor(
    message: string,
    public statusCode: number,
    public responseBody: string,
  ) {
    super(message);
    this.name = "MyDataApiError";
  }

  // Body can hold VAT IDs and invoice internals; toJSON keeps it out of logs
  // and error reporters.
  toJSON() {
    return {
      name: this.name,
      message: this.message,
      statusCode: this.statusCode,
    };
  }
}
