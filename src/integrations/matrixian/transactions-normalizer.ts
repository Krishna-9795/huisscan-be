import { z } from "zod";

import type {
  MatrixianTransactionListItem,
  MatrixianTransactionSnapshot,
  MatrixianTransactionLookup,
} from "../../types/matrixian-transaction";

const listItemSchema = z.object({
  transactionId: z.string().min(1),
  transportDate: z.string().min(1),
  postalCode: z.union([z.string(), z.number()]).optional(),
  houseNumber: z.union([z.string(), z.number()]).optional(),
  houseLetter: z.string().nullable().optional(),
  houseNumberExt: z.string().nullable().optional(),
  streetName: z.string().nullable().optional(),
  cityName: z.string().nullable().optional(),
  municipalityName: z.string().nullable().optional(),
}).passthrough();

const listResponseSchema = z.object({
  data: z.object({ items: z.array(listItemSchema) }).passthrough(),
});

const detailResponseSchema = z.object({
  data: z.object({
    transactionId: z.string().min(1),
    postalCode: z.union([z.string(), z.number()]),
    houseNumber: z.union([z.string(), z.number()]),
    houseLetter: z.string().nullable().optional(),
    houseNumberExt: z.string().nullable().optional(),
    transportDate: z.string().nullable().optional(),
    transactionPrice: z.union([z.string(), z.number()]).nullable().optional(),
    transactionPriceIndexed: z.union([z.string(), z.number()]).nullable().optional(),
    ownershipSituation: z.string().nullable().optional(),
    isFamilyTransaction: z.boolean().nullable().optional(),
    hasTenant: z.boolean().nullable().optional(),
    isErfpacht: z.boolean().nullable().optional(),
    hasAdditionalParcels: z.boolean().nullable().optional(),
  }).passthrough(),
});

export class MatrixianTransactionsPayloadError extends Error {
  readonly statusCode = 502;

  constructor(message: string) {
    super(message);
    this.name = "MatrixianTransactionsPayloadError";
  }
}

function text(value: unknown): string | null {
  if (typeof value === "string" && value.trim()) return value.trim();
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return null;
}

function number(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) return value;
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  }
  return null;
}

function dateTime(value: string): number | null {
  const normalized = value.replace(/^(\d{4})(\d{2})(\d{2})$/, "$1-$2-$3");
  const parsed = Date.parse(normalized);
  return Number.isNaN(parsed) ? null : parsed;
}

function normalizedDate(value: string): string | null {
  const timestamp = dateTime(value);
  return timestamp === null ? null : new Date(timestamp).toISOString().slice(0, 10);
}

export function assertTransactionAddress(snapshot: MatrixianTransactionSnapshot, lookup: MatrixianTransactionLookup) {
  const canonical = (value: string | null | undefined) => (value ?? "").replace(/\s/g, "").toUpperCase();
  if (canonical(snapshot.address.postalCode) !== canonical(lookup.postalCode) ||
      canonical(snapshot.address.houseNumber) !== canonical(lookup.houseNumber) ||
      canonical(snapshot.address.houseLetter) !== canonical(lookup.houseLetter) ||
      canonical(snapshot.address.houseNumberExtension) !== canonical(lookup.houseNumberExtension)) {
    throw new MatrixianTransactionsPayloadError("Matrixian transaction address did not match the requested property.");
  }
}

const snapshotSchema = z.object({
  source: z.literal("matrixian"),
  address: z.object({
    postalCode: z.string().min(1), houseNumber: z.string().min(1),
    houseLetter: z.string().nullable(), houseNumberExtension: z.string().nullable(),
  }),
  transaction: z.object({
    transactionId: z.string().min(1),
    transportDate: z.string().refine(value => dateTime(value) !== null).nullable(),
    price: z.number().finite().positive().nullable(), indexedPrice: z.number().finite().positive().nullable(),
    ownershipSituation: z.string().nullable(), isFamilyTransaction: z.boolean().nullable(),
    hasTenant: z.boolean().nullable(), isErfpacht: z.boolean().nullable(), hasAdditionalParcels: z.boolean().nullable(),
  }),
});

export function parseTransactionSnapshot(value: unknown): MatrixianTransactionSnapshot | null {
  const parsed = snapshotSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/** Selects locally, so only this one transaction is ever sent to the detail API. */
export function selectLatestMatrixianTransaction(raw: unknown): MatrixianTransactionListItem {
  const parsed = listResponseSchema.safeParse(raw);
  if (!parsed.success) {
    throw new MatrixianTransactionsPayloadError(
      "Matrixian transaction list did not contain usable transactions.",
    );
  }

  const candidates = parsed.data.data.items
    .map((item) => ({ item, timestamp: dateTime(item.transportDate) }))
    .filter((candidate): candidate is { item: z.infer<typeof listItemSchema>; timestamp: number } =>
      candidate.timestamp !== null,
    )
    .sort((left, right) => right.timestamp - left.timestamp);
  const latest = candidates[0]?.item;
  if (!latest) {
    throw new MatrixianTransactionsPayloadError(
      "Matrixian transaction list did not contain a transaction with a valid transport date.",
    );
  }

  return {
    transactionId: latest.transactionId,
    transportDate: normalizedDate(latest.transportDate)!,
    postalCode: text(latest.postalCode),
    houseNumber: text(latest.houseNumber),
    houseLetter: text(latest.houseLetter),
    houseNumberExtension: text(latest.houseNumberExt),
    streetName: text(latest.streetName),
    cityName: text(latest.cityName),
    municipalityName: text(latest.municipalityName),
  };
}

export function normalizeMatrixianTransactionDetail(
  listItem: MatrixianTransactionListItem,
  rawDetail: unknown,
): MatrixianTransactionSnapshot {
  const parsed = detailResponseSchema.safeParse(rawDetail);
  if (!parsed.success || parsed.data.data.transactionId !== listItem.transactionId) {
    throw new MatrixianTransactionsPayloadError(
      "Matrixian transaction detail did not match the selected latest transaction.",
    );
  }
  const detail = parsed.data.data;
  const transportDate = text(detail.transportDate) ?? listItem.transportDate;
  if (!normalizedDate(transportDate)) {
    throw new MatrixianTransactionsPayloadError("Matrixian transaction detail contained an invalid transport date.");
  }

  return {
    source: "matrixian",
    address: {
      postalCode: (text(detail.postalCode) ?? listItem.postalCode ?? "").replace(/\s/g, "").toUpperCase(),
      houseNumber: text(detail.houseNumber) ?? listItem.houseNumber ?? "",
      houseLetter: text(detail.houseLetter) ?? listItem.houseLetter,
      houseNumberExtension: text(detail.houseNumberExt) ?? listItem.houseNumberExtension,
    },
    transaction: {
      transactionId: detail.transactionId,
      transportDate: normalizedDate(transportDate),
      price: number(detail.transactionPrice),
      indexedPrice: number(detail.transactionPriceIndexed),
      ownershipSituation: text(detail.ownershipSituation),
      isFamilyTransaction: detail.isFamilyTransaction ?? null,
      hasTenant: detail.hasTenant ?? null,
      isErfpacht: detail.isErfpacht ?? null,
      hasAdditionalParcels: detail.hasAdditionalParcels ?? null,
    },
  };
}
