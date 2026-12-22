import { z } from "zod";

import type {
  MatrixianTransactionListItem,
  MatrixianTransactionSnapshot,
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
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function dateTime(value: string): number | null {
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? null : parsed;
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
    transportDate: latest.transportDate,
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

  return {
    source: "matrixian",
    address: {
      postalCode: text(detail.postalCode) ?? listItem.postalCode ?? "",
      houseNumber: text(detail.houseNumber) ?? listItem.houseNumber ?? "",
      houseLetter: text(detail.houseLetter) ?? listItem.houseLetter,
      houseNumberExtension: listItem.houseNumberExtension,
    },
    transaction: {
      transactionId: detail.transactionId,
      transportDate: text(detail.transportDate) ?? listItem.transportDate,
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
