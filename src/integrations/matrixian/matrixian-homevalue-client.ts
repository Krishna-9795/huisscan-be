import { env } from "../../config/env";
import type { PaidMarketLookup } from "../../types/property-data-provider";

export class MatrixianRequestError extends Error {
  readonly statusCode: number;

  constructor(message: string, statusCode = 502) {
    super(message);
    this.name = "MatrixianRequestError";
    this.statusCode = statusCode;
  }
}

export type MatrixianHomevalueResponse = {
  rawResponse: unknown;
  latencyMs: number;
  providerRequestId: string | null;
};

/** Server-only Matrixian transport. It is never imported by frontend code. */
export class MatrixianHomevalueClient {
  async getHomevalue(input: PaidMarketLookup): Promise<MatrixianHomevalueResponse> {
    if (!env.MATRIXIAN_LIVE_CALLS_ENABLED) {
      throw new MatrixianRequestError("Matrixian live calls are disabled.", 503);
    }
    if (!env.MATRIXIAN_API_KEY) {
      throw new MatrixianRequestError("Matrixian API key is not configured.", 503);
    }

    const url = new URL("/v1/homevalue", env.MATRIXIAN_API_BASE_URL);
    url.searchParams.set("postalCode", input.postalCode.replace(/\s/g, "").toUpperCase());
    url.searchParams.set("houseNumber", input.houseNumber);
    if (input.houseLetter) url.searchParams.set("houseLetter", input.houseLetter);
    if (input.houseNumberExtension) {
      url.searchParams.set("houseNumberExt", input.houseNumberExtension);
    }

    const startedAt = Date.now();
    let response: Response;
    try {
      response = await fetch(url, {
        headers: {
          Accept: "application/json",
          Authorization: `Bearer ${env.MATRIXIAN_API_KEY}`,
        },
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      throw new MatrixianRequestError("Matrixian Homevalue could not be reached.");
    }

    const rawResponse = await response.json().catch(() => null);
    if (!response.ok) {
      throw new MatrixianRequestError(
        matrixianErrorMessage(rawResponse) ?? `Matrixian Homevalue returned HTTP ${response.status}.`,
        response.status === 401 || response.status === 403 ? 502 : response.status,
      );
    }

    const providerRequestId = getStringField(rawResponse, "id");
    return {
      rawResponse,
      latencyMs: Date.now() - startedAt,
      providerRequestId,
    };
  }
}

function matrixianErrorMessage(value: unknown): string | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const error = (value as Record<string, unknown>).error;
  if (!error || typeof error !== "object" || Array.isArray(error)) return null;
  return getStringField(error, "message");
}

function getStringField(value: unknown, field: string): string | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const candidate = (value as Record<string, unknown>)[field];
  return typeof candidate === "string" && candidate.trim() ? candidate.trim() : null;
}
