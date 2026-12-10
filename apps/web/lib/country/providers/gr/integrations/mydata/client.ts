import { mydataBaseUrl } from "./base-url";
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
import type { MyDataConfig, MyDataInvoice, SendInvoiceResult } from "./types";
import { buildInvoicesDoc } from "./xml-builder";
import { parseResponse } from "./xml-parser";
import { createLogger } from "@/lib/logging";
import { safeFetch } from "@/lib/net-safety";
import {
  classifyTransportError,
  MyDataTransportError,
} from "./transport-error";

const log = createLogger("mydata-client");

/**
 * Generous on purpose: a request the authority already accepted must not be
 * reported as failed (and then sent again) because the answer was slow. It is
 * one limit for the whole call, set to the longest single wait the calls had
 * before they used `safeFetch`.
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
  private aadeUserId: string;
  private subscriptionKey: string;

  constructor(config: MyDataConfig) {
    this.config = config;
    try {
      this.baseUrl = mydataBaseUrl(config.environment);
    } catch (error) {
      log.warn("base url refused", { code: classifyTransportError(error) });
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
   * One call through `safeFetch`: https only (or a listed override), the
   * resolved address is pinned, and a redirect is an error, so the two key
   * headers go to the one origin they were built for.
   */
  private async call(
    endpoint: string,
    method: "GET" | "POST",
    body?: string,
  ): Promise<MyDataReply> {
    let res: Awaited<ReturnType<typeof safeFetch>>;
    try {
      res = await safeFetch(endpoint, {
        method,
        headers: { ...this.getHeaders(), "Accept-Encoding": "identity" },
        body,
        maxRedirects: 0,
        allowListedHosts: true,
        timeoutMs: REQUEST_TIMEOUT_MS,
        maxBytes: REQUEST_LIMITS.maxBytes,
      });
    } catch (error) {
      // The original text can name a host or an address: keep only a code.
      const code = classifyTransportError(error);
      log.warn("call failed", { method, code });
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
    const done = log.time("sendInvoicesDoc");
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
    const done = log.time("checkCredentials");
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
    return requestPage(this.config, "RequestDocs", query, options);
  }

  /** Documents transmitted by this entity (read-only). */
  requestTransmittedDocs(
    query: RequestDocsQuery,
    options?: RequestOptions,
  ): Promise<RequestedDocPage> {
    return requestPage(this.config, "RequestTransmittedDocs", query, options);
  }

  /** Pages of one read operation, one at a time; see `iteratePages`. */
  pages(
    operation: "RequestDocs" | "RequestTransmittedDocs",
    query: RequestDocsQuery,
    options?: PageIteratorOptions,
  ): AsyncGenerator<RequestedDocPage> {
    return iteratePages(this.config, operation, query, options);
  }

  async cancelInvoice(mark: string): Promise<{
    result: SendInvoiceResult;
    responseXml: string;
  }> {
    const endpoint = `${this.baseUrl}/CancelInvoice?mark=${encodeURIComponent(mark)}`;
    const done = log.time("cancelInvoice");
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

  // responseBody can contain VAT IDs and invoice internals; keep it out of
  // JSON.stringify / structured clone output so future log aggregators or
  // error reporters don't ship it unintentionally.
  toJSON() {
    return {
      name: this.name,
      message: this.message,
      statusCode: this.statusCode,
    };
  }
}
