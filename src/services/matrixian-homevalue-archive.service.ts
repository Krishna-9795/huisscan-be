import crypto from "node:crypto";

import {
  Prisma,
  PrismaClient,
  PropertyDataSource,
  PropertySourceCallStatus,
  PropertySourceCallType,
} from "@prisma/client";

import { env } from "../config/env";
import type {
  PaidMarketLookup,
  PaidMarketSnapshot,
} from "../types/property-data-provider";

type JsonRecord = Record<string, unknown>;

export type ArchiveMatrixianHomevalueInput = {
  lookup: PaidMarketLookup;
  rawResponse: unknown;
  snapshot: PaidMarketSnapshot;
  costCents?: number | null;
  providerRequestId?: string | null;
  latencyMs?: number | null;
  requestedAt?: Date;
  completedAt?: Date;
};

export type ArchiveMatrixianHomevalueResult = {
  propertyId: number;
  sourceCallId: number;
  inserted: {
    sourceSnapshot: true;
    factSnapshot: true;
    saleSnapshot: boolean;
    valuationSnapshot: boolean;
    marketStatisticSnapshot: boolean;
    comparableSaleSnapshots: number;
  };
};

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;

  const record = value as JsonRecord;
  return `{${Object.keys(record)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`)
    .join(",")}}`;
}

function hashJson(value: unknown): string {
  return crypto.createHash("sha256").update(stableStringify(value)).digest("hex");
}

function jsonInput(value: unknown): Prisma.InputJsonValue {
  return JSON.parse(JSON.stringify(value ?? null)) as Prisma.InputJsonValue;
}

function asInt(value: number | null): number | null {
  return value === null || !Number.isFinite(value) ? null : Math.round(value);
}

function asDate(value: string | null): Date | null {
  if (!value) return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function hasValue(values: Array<number | null>): boolean {
  return values.some((value) => value !== null);
}

function addressKey(displayAddress: string): string {
  return displayAddress.toLowerCase().replace(/[^a-z0-9]/g, "");
}

/**
 * Persists a successful Matrixian Homevalue result without knowing anything
 * about HTTP, credentials, retries, or report UI. The caller is responsible
 * for obtaining and normalizing the response first.
 */
export class MatrixianHomevalueArchiveService {
  constructor(private readonly prisma: PrismaClient) {}

  async archive(
    input: ArchiveMatrixianHomevalueInput,
  ): Promise<ArchiveMatrixianHomevalueResult> {
    if (input.snapshot.source !== "matrixian") {
      throw new Error("Matrixian archive received a snapshot from another provider.");
    }
    if (input.costCents !== undefined && input.costCents !== null && input.costCents < 0) {
      throw new Error("Matrixian call cost cannot be negative.");
    }
    if (input.latencyMs !== undefined && input.latencyMs !== null && input.latencyMs < 0) {
      throw new Error("Matrixian call latency cannot be negative.");
    }

    const { address, property, valuation, latestTransaction, comparables, marketStats } =
      input.snapshot;
    const displayAddress = [
      address.street,
      address.houseNumber
        ? `${address.houseNumber}${address.houseNumberExtension ?? ""}`
        : null,
    ]
      .filter(Boolean)
      .join(" ") || `${input.lookup.postalCode} ${input.lookup.houseNumber}`;
    const normalizedAddressKey = addressKey(
      `${displayAddress} ${address.postalCode ?? input.lookup.postalCode}`,
    );
    const rawPayload = input.rawResponse;
    const normalizedPayload = input.snapshot;
    const responseHash = hashJson(rawPayload);
    const normalizedHash = hashJson(normalizedPayload);
    const completedAt = input.completedAt ?? new Date();
    const expiresAt = new Date(
      completedAt.getTime() + env.MATRIXIAN_HOMEVALUE_CACHE_DAYS * 24 * 60 * 60 * 1000,
    );
    const latestTransactionDate = asDate(latestTransaction.date);
    const valuationDate = asDate(valuation.valueDate);

    return this.prisma.$transaction(async (tx) => {
      const existingProperty = await tx.property.findFirst({
        where: {
          OR: [
            { addressKey: normalizedAddressKey },
            ...(address.bagNumberDesignationId
              ? [{ bagNummeraanduidingId: address.bagNumberDesignationId }]
              : []),
          ],
        },
      });
      const propertyData = {
        displayAddress,
        street: address.street,
        houseNumber: address.houseNumber,
        houseLetter: address.houseLetter,
        houseNumberAddition: address.houseNumberExtension,
        postcode: address.postalCode ?? input.lookup.postalCode,
        city: address.city,
        municipality: address.municipality,
        bagNummeraanduidingId: address.bagNumberDesignationId,
      };
      const archivedProperty = existingProperty
        ? await tx.property.update({
            where: { id: existingProperty.id },
            data: {
              ...propertyData,
              addressKey: existingProperty.addressKey,
            },
          })
        : await tx.property.create({
            data: { addressKey: normalizedAddressKey, ...propertyData },
          });

      const sourceCall = await tx.propertySourceCall.create({
        data: {
          propertyId: archivedProperty.id,
          source: PropertyDataSource.MATRIXIAN,
          sourceProduct: "homevalue",
          callType: PropertySourceCallType.LIVE_PAID,
          status: PropertySourceCallStatus.SUCCESS,
          costCents: input.costCents ?? null,
          requestedAt: input.requestedAt ?? completedAt,
          completedAt,
          providerRequestId: input.providerRequestId ?? null,
          requestPayload: jsonInput(input.lookup),
          requestHash: hashJson(input.lookup),
          responseHash,
          latencyMs: input.latencyMs ?? null,
          expiresAt,
          metadata: jsonInput({ endpoint: "homevalue" }),
        },
      });

      await tx.propertySourceSnapshot.create({
        data: {
          propertyId: archivedProperty.id,
          sourceCallId: sourceCall.id,
          source: PropertyDataSource.MATRIXIAN,
          sourceProduct: "homevalue",
          rawPayload: jsonInput(rawPayload),
          normalizedPayload: jsonInput(normalizedPayload),
          responseHash,
          normalizedHash,
        },
      });

      await tx.propertyCurrentFact.upsert({
        where: { propertyId: archivedProperty.id },
        update: {
          lastSourceCallId: sourceCall.id,
          livingAreaM2: asInt(property.livingArea) ?? undefined,
          plotAreaM2: asInt(property.parcelArea) ?? undefined,
          volumeM3: asInt(property.volume) ?? undefined,
          buildYear: asInt(property.buildYear) ?? undefined,
          propertyType: property.buildType ?? undefined,
          roomCount: asInt(property.rooms) ?? undefined,
          isMonument: property.isMonument ?? undefined,
          energyLabel: property.energyLabel ?? undefined,
          lastSalePriceEur: asInt(latestTransaction.price) ?? undefined,
          lastSaleDate: latestTransactionDate ?? undefined,
          estimatedValueEur: asInt(valuation.predictedValue) ?? undefined,
          dataHash: normalizedHash,
          lastRefreshedAt: completedAt,
        },
        create: {
          propertyId: archivedProperty.id,
          lastSourceCallId: sourceCall.id,
          livingAreaM2: asInt(property.livingArea),
          plotAreaM2: asInt(property.parcelArea),
          volumeM3: asInt(property.volume),
          buildYear: asInt(property.buildYear),
          propertyType: property.buildType,
          roomCount: asInt(property.rooms),
          isMonument: property.isMonument,
          energyLabel: property.energyLabel,
          lastSalePriceEur: asInt(latestTransaction.price),
          lastSaleDate: latestTransactionDate,
          estimatedValueEur: asInt(valuation.predictedValue),
          dataHash: normalizedHash,
          lastRefreshedAt: completedAt,
        },
      });

      await tx.propertyFactSnapshot.create({
        data: {
          propertyId: archivedProperty.id,
          sourceCallId: sourceCall.id,
          livingAreaM2: asInt(property.livingArea),
          plotAreaM2: asInt(property.parcelArea),
          volumeM3: asInt(property.volume),
          buildYear: asInt(property.buildYear),
          propertyType: property.buildType,
          roomCount: asInt(property.rooms),
          isMonument: property.isMonument,
          normalizedHash,
          fetchedAt: completedAt,
        },
      });

      const saleSnapshot =
        latestTransaction.price !== null || latestTransactionDate !== null
          ? await tx.propertySaleSnapshot.create({
              data: {
                propertyId: archivedProperty.id,
                sourceCallId: sourceCall.id,
                saleDate: latestTransactionDate,
                saleYear: latestTransactionDate?.getFullYear() ?? null,
                salePriceEur: asInt(latestTransaction.price),
                indexedPriceEur: asInt(valuation.indexedPrice),
                surfaceAreaM2: asInt(property.livingArea),
                fetchedAt: completedAt,
                normalizedHash: hashJson({
                  price: latestTransaction.price,
                  date: latestTransaction.date,
                  indexedPrice: valuation.indexedPrice,
                }),
              },
            })
          : null;

      const valuationSnapshot = hasValue([
        valuation.predictedValue,
        valuation.weightedValue,
        valuation.indexedPrice,
        valuation.accuracy,
        valuation.confidenceClass,
      ])
        ? await tx.propertyValuationSnapshot.create({
            data: {
              propertyId: archivedProperty.id,
              sourceCallId: sourceCall.id,
              estimatedValueEur: asInt(valuation.predictedValue),
              weightedValueEur: asInt(valuation.weightedValue),
              indexedPriceEur: asInt(valuation.indexedPrice),
              accuracyPercent: valuation.accuracy,
              confidenceClass: asInt(valuation.confidenceClass),
              valuationDate,
              methodology: "matrixian-homevalue",
              comparablesUsed: comparables.length,
              normalizedHash: hashJson(valuation),
              calculatedAt: completedAt,
            },
          })
        : null;

      const marketStatisticSnapshot = hasValue([
        marketStats.postcodeAllTypesMedian,
        marketStats.postcodeSameTypeMedian,
        marketStats.streetAllTypesMedian,
        marketStats.streetSameTypeMedian,
      ])
        ? await tx.propertyMarketStatisticSnapshot.create({
            data: {
              propertyId: archivedProperty.id,
              sourceCallId: sourceCall.id,
              postcodeAllTypesMedianEur: asInt(marketStats.postcodeAllTypesMedian),
              postcodeSameTypeMedianEur: asInt(marketStats.postcodeSameTypeMedian),
              streetAllTypesMedianEur: asInt(marketStats.streetAllTypesMedian),
              streetSameTypeMedianEur: asInt(marketStats.streetSameTypeMedian),
              normalizedHash: hashJson(marketStats),
              fetchedAt: completedAt,
            },
          })
        : null;

      let comparableSaleSnapshots = 0;
      for (const comparable of comparables) {
        if (!comparable.address) continue;
        await tx.propertyComparableSaleSnapshot.create({
          data: {
            propertyId: archivedProperty.id,
            sourceCallId: sourceCall.id,
            valuationSnapshotId: valuationSnapshot?.id,
            address: comparable.address,
            comparableBagNummeraanduidingId: comparable.bagNumberDesignationId,
            postcode: comparable.postalCode,
            city: comparable.city,
            distanceMeters: asInt(comparable.distanceMeters),
            saleDate: asDate(comparable.saleDate),
            salePriceEur: asInt(comparable.price),
            indexedPriceEur: asInt(comparable.indexedPrice),
            surfaceAreaM2: asInt(comparable.livingArea),
            plotAreaM2: asInt(comparable.parcelArea),
            volumeM3: asInt(comparable.volume),
            buildYear: asInt(comparable.buildYear),
            propertyType: comparable.buildType,
            normalizedHash: hashJson(comparable),
            fetchedAt: completedAt,
          },
        });
        comparableSaleSnapshots += 1;
      }

      return {
        propertyId: archivedProperty.id,
        sourceCallId: sourceCall.id,
        inserted: {
          sourceSnapshot: true,
          factSnapshot: true,
          saleSnapshot: saleSnapshot !== null,
          valuationSnapshot: valuationSnapshot !== null,
          marketStatisticSnapshot: marketStatisticSnapshot !== null,
          comparableSaleSnapshots,
        },
      };
    });
  }
}
