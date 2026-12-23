import crypto from "node:crypto";

import {
  Prisma,
  PrismaClient,
  PropertyDataSource,
  PropertySourceCallStatus,
  PropertySourceCallType,
} from "@prisma/client";

import type {
  MatrixianTransactionLookup,
  MatrixianTransactionSnapshot,
} from "../types/matrixian-transaction";
import { env } from "../config/env";

export type ArchiveMatrixianTransactionsInput = {
  lookup: MatrixianTransactionLookup;
  rawListResponse: unknown;
  rawDetailResponse: unknown;
  snapshot: MatrixianTransactionSnapshot;
  listCostCents: number;
  detailCostCents: number;
  listProviderRequestId: string | null;
  detailProviderRequestId: string | null;
  listLatencyMs: number;
  detailLatencyMs: number;
  callType?: PropertySourceCallType;
};

function hash(value: unknown) {
  return crypto.createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function json(value: unknown): Prisma.InputJsonValue {
  return JSON.parse(JSON.stringify(value ?? null)) as Prisma.InputJsonValue;
}

function date(value: string | null): Date | null {
  if (!value) return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function integer(value: number | null) {
  return value === null ? null : Math.round(value);
}

/** Persists both paid responses and the one selected latest sale. */
export class MatrixianTransactionsArchiveService {
  constructor(private readonly prisma: PrismaClient) {}

  async archive(input: ArchiveMatrixianTransactionsInput) {
    const { address, transaction } = input.snapshot;
    const addressKey = `${address.postalCode}-${address.houseNumber}-${address.houseLetter ?? ""}-${address.houseNumberExtension ?? ""}`
      .toLowerCase()
      .replace(/[^a-z0-9]/g, "");
    const completedAt = new Date();
    const expiresAt = new Date(completedAt.getTime() + env.MATRIXIAN_TRANSACTIONS_CACHE_DAYS * 86_400_000);
    const transportDate = date(transaction.transportDate);
    const listResponseHash = hash(input.rawListResponse);
    const detailResponseHash = hash(input.rawDetailResponse);
    const normalizedHash = hash(input.snapshot);

    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.property.findFirst({
        where: {
          postcode: address.postalCode,
          houseNumber: address.houseNumber,
          houseLetter: address.houseLetter,
          houseNumberAddition: address.houseNumberExtension,
        },
      });
      const property = existing
        ? await tx.property.update({
            where: { id: existing.id },
            data: { displayAddress: existing.displayAddress || `${address.postalCode} ${address.houseNumber}` },
          })
        : await tx.property.create({
            data: {
              addressKey,
              displayAddress: `${address.postalCode} ${address.houseNumber}${address.houseLetter ?? ""}${address.houseNumberExtension ?? ""}`,
              houseNumber: address.houseNumber,
              houseLetter: address.houseLetter,
              houseNumberAddition: address.houseNumberExtension,
              postcode: address.postalCode,
              municipality: input.lookup.municipality ?? null,
            },
          });

      const listCall = await tx.propertySourceCall.create({
        data: {
          propertyId: property.id,
          source: PropertyDataSource.MATRIXIAN,
          sourceProduct: "transactions-object",
          callType: input.callType ?? PropertySourceCallType.LIVE_PAID,
          status: PropertySourceCallStatus.SUCCESS,
          costCents: input.listCostCents,
          completedAt,
          expiresAt,
          providerRequestId: input.listProviderRequestId,
          requestPayload: json(input.lookup),
          requestHash: hash(input.lookup),
          responseHash: listResponseHash,
          latencyMs: input.listLatencyMs,
          metadata: json({ endpoint: "transactions-object", selectedTransactionId: transaction.transactionId }),
        },
      });
      await tx.propertySourceSnapshot.create({
        data: {
          propertyId: property.id,
          sourceCallId: listCall.id,
          source: PropertyDataSource.MATRIXIAN,
          sourceProduct: "transactions-object",
          rawPayload: json(input.rawListResponse),
          normalizedPayload: json({ selectedTransactionId: transaction.transactionId, transportDate: transaction.transportDate }),
          responseHash: listResponseHash,
          normalizedHash: hash({ selectedTransactionId: transaction.transactionId, transportDate: transaction.transportDate }),
        },
      });

      const detailCall = await tx.propertySourceCall.create({
        data: {
          propertyId: property.id,
          source: PropertyDataSource.MATRIXIAN,
          sourceProduct: "transactions-detail",
          callType: input.callType ?? PropertySourceCallType.LIVE_PAID,
          status: PropertySourceCallStatus.SUCCESS,
          costCents: input.detailCostCents,
          completedAt,
          expiresAt,
          providerRequestId: input.detailProviderRequestId,
          requestPayload: json({ transactionId: transaction.transactionId }),
          requestHash: hash({ transactionId: transaction.transactionId }),
          responseHash: detailResponseHash,
          latencyMs: input.detailLatencyMs,
          metadata: json({ endpoint: "transactions-detail", listSourceCallId: listCall.id }),
        },
      });
      await tx.propertySourceSnapshot.create({
        data: {
          propertyId: property.id,
          sourceCallId: detailCall.id,
          source: PropertyDataSource.MATRIXIAN,
          sourceProduct: "transactions-detail",
          rawPayload: json(input.rawDetailResponse),
          normalizedPayload: json(input.snapshot),
          responseHash: detailResponseHash,
          normalizedHash,
        },
      });
      await tx.propertySaleSnapshot.create({
        data: {
          propertyId: property.id,
          sourceCallId: detailCall.id,
          saleDate: transportDate,
          saleYear: transportDate?.getFullYear() ?? null,
          salePriceEur: integer(transaction.price),
          indexedPriceEur: integer(transaction.indexedPrice),
          transactionType: "SALE",
          normalizedHash,
          fetchedAt: completedAt,
        },
      });
      await tx.propertyCurrentFact.upsert({
        where: { propertyId: property.id },
        update: {
          lastSourceCallId: detailCall.id,
          lastSalePriceEur: integer(transaction.price) ?? undefined,
          lastSaleDate: transportDate ?? undefined,
          dataHash: normalizedHash,
          lastRefreshedAt: completedAt,
        },
        create: {
          propertyId: property.id,
          lastSourceCallId: detailCall.id,
          lastSalePriceEur: integer(transaction.price),
          lastSaleDate: transportDate,
          dataHash: normalizedHash,
          lastRefreshedAt: completedAt,
        },
      });
      return { propertyId: property.id, sourceCallId: detailCall.id };
    });
  }
}
