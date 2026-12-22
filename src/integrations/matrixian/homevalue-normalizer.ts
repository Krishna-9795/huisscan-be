import { z } from "zod";

import type { PaidMarketSnapshot } from "../../types/property-data-provider";

const homevalueResponseSchema = z.object({
  data: z
    .object({
      postalCode: z.string(),
      houseNumber: z.union([z.string(), z.number()]),
    })
    .passthrough(),
});

type UnknownRecord = Record<string, unknown>;

export class MatrixianPayloadError extends Error {
  readonly statusCode = 502;

  constructor(message: string) {
    super(message);
    this.name = "MatrixianPayloadError";
  }
}

function asRecord(value: unknown): UnknownRecord | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as UnknownRecord)
    : null;
}

function asString(value: unknown): string | null {
  if (typeof value === "string" && value.trim()) return value.trim();
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return null;
}

function asNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function asBoolean(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}

function addressFrom(reference: UnknownRecord) {
  const street = asString(reference.street);
  const houseNumber = asString(reference.houseNumber);
  const extension = asString(reference.houseNumberExt);
  const address = [street, houseNumber ? `${houseNumber}${extension ?? ""}` : null]
    .filter(Boolean)
    .join(" ");

  return address || null;
}

/**
 * Converts a documented Matrixian Homevalue response into our stable paid
 * market contract. It is intentionally pure: no credentials, fetch calls, or
 * cache writes happen here.
 */
export function normalizeMatrixianHomevalue(raw: unknown): PaidMarketSnapshot {
  const parsed = homevalueResponseSchema.safeParse(raw);
  if (!parsed.success) {
    throw new MatrixianPayloadError(
      "Matrixian Homevalue response did not contain a usable property address.",
    );
  }

  const data = parsed.data.data as UnknownRecord;
  const references = Array.isArray(data.references)
    ? data.references
        .map(asRecord)
        .filter((reference): reference is UnknownRecord => reference !== null)
    : [];

  return {
    source: "matrixian",
    address: {
      street: asString(data.street),
      houseNumber: asString(data.houseNumber),
      houseLetter: asString(data.houseLetter),
      houseNumberExtension: asString(data.houseNumberExt),
      postalCode: asString(data.postalCode),
      city: asString(data.city),
      municipality: asString(data.municipality),
      province: asString(data.state),
      // Matrixian calls this `bagId`, but the supplied samples match BAG's
      // number-designation identifier (039420...), not the dwelling/VBO ID.
      bagNumberDesignationId: asString(data.bagId),
    },
    property: {
      buildType: asString(data.buildType),
      buildYear: asNumber(data.buildYear),
      livingArea: asNumber(data.useSurface),
      parcelArea: asNumber(data.parcelSurface),
      volume: asNumber(data.volume),
      rooms: asNumber(data.rooms),
      energyLabel: asString(data.energyLabel),
      isMonument: asBoolean(data.monument),
    },
    valuation: {
      valueDate: asString(data.valueDate),
      predictedValue: asNumber(data.predictedValue),
      weightedValue: asNumber(data.weightedValue),
      indexedPrice: asNumber(data.indexedPrice),
      accuracy: asNumber(data.accuracy),
      confidenceClass: asNumber(data.confidenceClass),
    },
    latestTransaction: {
      price: asNumber(data.histTransactionPrice),
      date: asString(data.histTransactionDate),
    },
    comparables: references.map((reference) => ({
      address: addressFrom(reference),
      bagNumberDesignationId: asString(reference.bagId),
      city: asString(reference.city),
      postalCode: asString(reference.postalCode),
      price: asNumber(reference.amount),
      indexedPrice: asNumber(reference.indexedPrice),
      saleDate: asString(reference.date),
      distanceMeters: asNumber(reference.distance),
      buildType: asString(reference.buildType),
      buildYear: asNumber(reference.buildYear),
      livingArea: asNumber(reference.useSurface),
      parcelArea: asNumber(reference.parcelSurface),
      volume: asNumber(reference.volume),
    })),
    marketStats: {
      postcodeAllTypesMedian: asNumber(data.medZipAllTypes),
      postcodeSameTypeMedian: asNumber(data.medZipSameType),
      streetAllTypesMedian: asNumber(data.medStrAllTypes),
      streetSameTypeMedian: asNumber(data.medStrSameType),
    },
  };
}
