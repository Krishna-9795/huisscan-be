import { env } from "../../config/env";
import type { MatrixianTransactionLookup } from "../../types/matrixian-transaction";
import { MatrixianRequestError, type MatrixianHomevalueResponse } from "./matrixian-homevalue-client";

/** Server-only client for Matrixian's transaction-list and transaction-detail APIs. */
export class MatrixianTransactionsClient {
  async getTransactionList(
    input: MatrixianTransactionLookup,
  ): Promise<MatrixianHomevalueResponse> {
    const url = new URL("/v1/transactions-object", env.MATRIXIAN_API_BASE_URL);
    url.searchParams.set("postalCode", input.postalCode.replace(/\s/g, "").toUpperCase());
    url.searchParams.set("houseNumber", input.houseNumber);
    if (input.houseLetter) url.searchParams.set("houseLetter", input.houseLetter);
    if (input.houseNumberExtension) url.searchParams.set("houseNumberExt", input.houseNumberExtension);
    return this.get(url, "Matrixian transaction list");
  }

  async getTransactionDetail(transactionId: string): Promise<MatrixianHomevalueResponse> {
    const url = new URL("/v1/transactions-detail", env.MATRIXIAN_API_BASE_URL);
    url.searchParams.set("transactionId", transactionId);
    return this.get(url, "Matrixian transaction detail");
  }

  private async get(url: URL, label: string): Promise<MatrixianHomevalueResponse> {
    if (!env.MATRIXIAN_LIVE_CALLS_ENABLED) {
      throw new MatrixianRequestError("Matrixian live calls are disabled.", 503);
    }
    if (!env.MATRIXIAN_API_KEY) {
      throw new MatrixianRequestError("Matrixian API key is not configured.", 503);
    }

    const startedAt = Date.now();
    let response: Response;
    try {
      response = await fetch(url, {
        headers: { Accept: "application/json", Authorization: `Bearer ${env.MATRIXIAN_API_KEY}` },
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      throw new MatrixianRequestError(`${label} could not be reached.`);
    }

    const rawResponse = await response.json().catch(() => null);
    if (!response.ok) {
      throw new MatrixianRequestError(
        `${label} returned HTTP ${response.status}.`,
        response.status === 401 || response.status === 403 ? 502 : response.status,
      );
    }

    const providerRequestId =
      rawResponse && typeof rawResponse === "object" && !Array.isArray(rawResponse) &&
      typeof (rawResponse as Record<string, unknown>).id === "string"
        ? (rawResponse as Record<string, string>).id
        : null;
    return { rawResponse, latencyMs: Date.now() - startedAt, providerRequestId };
  }
}
