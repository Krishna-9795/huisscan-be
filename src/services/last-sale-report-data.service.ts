import { PrismaClient, PropertyDataSource, PropertySourceCallStatus, PropertySourceCallType } from "@prisma/client";

import { env } from "../config/env";
import {
  normalizeMatrixianTransactionDetail,
  selectLatestMatrixianTransaction,
  assertTransactionAddress,
  parseTransactionSnapshot,
} from "../integrations/matrixian/transactions-normalizer";
import { MatrixianTransactionsClient } from "../integrations/matrixian/matrixian-transactions-client";
import type { MatrixianTransactionLookup } from "../types/matrixian-transaction";
import { MatrixianTransactionsArchiveService } from "./matrixian-transactions-archive.service";

export type LastSaleReportLookup = MatrixianTransactionLookup;

export class LastSaleReportDataService {
  private readonly matrixian = new MatrixianTransactionsClient();
  constructor(private readonly prisma: PrismaClient) {}

  async getReportData(input: LastSaleReportLookup) {
    const transaction = await this.getLatestTransaction(input);
    const snapshot = transaction.snapshot;
    const displayAddress = `${snapshot.address.postalCode} ${snapshot.address.houseNumber}`;

    return {
      address: {
        display: displayAddress,
        municipality: input.municipality ?? null,
        province: null,
      },
      cards: {
        // Use the already persisted BAG fact. A last-sale report must never
        // need another paid Matrixian request just to calculate €/m².
        property: {
          livingArea: transaction.livingArea,
          plotArea: transaction.plotArea,
        },
        market: {
          latestPurchasePrice: snapshot.transaction.price,
          // Product decision: Matrixian transactions-detail transportDate is
          // the report's transaction date.
          latestPurchaseDate: snapshot.transaction.transportDate,
          // Matrixian has already indexed this transaction. Never index it a
          // second time with a separate regional series.
          indexedPurchasePrice: snapshot.transaction.indexedPrice,
          // This endpoint returns the indexed price but no index valuation date.
          indexedPurchaseValuationDate: null,
        },
        transaction: snapshot.transaction,
      },
      sources: {
        transactions: {
          products: ["transactions-object", "transactions-detail"],
          cacheHit: transaction.cacheHit,
          sourceCallId: transaction.sourceCallId,
          costCents: transaction.cacheHit
            ? 0
            : (env.MATRIXIAN_TRANSACTIONS_OBJECT_COST_CENTS ?? 0) +
              (env.MATRIXIAN_TRANSACTIONS_DETAIL_COST_CENTS ?? 0),
        },
      },
    };
  }

  private async getLatestTransaction(input: LastSaleReportLookup) {
    const cached = await this.getCachedTransaction(input);
    if (cached) return cached;

    const list = await this.matrixian.getTransactionList(input);
    const latest = selectLatestMatrixianTransaction(list.rawResponse);
    // Deliberately one detail call: only the locally selected newest transaction.
    const detail = await this.matrixian.getTransactionDetail(latest.transactionId);
    const snapshot = normalizeMatrixianTransactionDetail(latest, detail.rawResponse);
    assertTransactionAddress(snapshot, input);
    const archived = await new MatrixianTransactionsArchiveService(this.prisma).archive({
      lookup: input,
      rawListResponse: list.rawResponse,
      rawDetailResponse: detail.rawResponse,
      snapshot,
      listCostCents: env.MATRIXIAN_TRANSACTIONS_OBJECT_COST_CENTS ?? 0,
      detailCostCents: env.MATRIXIAN_TRANSACTIONS_DETAIL_COST_CENTS ?? 0,
      listProviderRequestId: list.providerRequestId,
      detailProviderRequestId: detail.providerRequestId,
      listLatencyMs: list.latencyMs,
      detailLatencyMs: detail.latencyMs,
    });
    return {
      snapshot,
      propertyId: archived.propertyId,
      sourceCallId: archived.sourceCallId,
      cacheHit: false,
      ...(await this.getStoredPropertyAreas(archived.propertyId)),
    };
  }

  private async getCachedTransaction(input: LastSaleReportLookup) {
    const property = await this.prisma.property.findFirst({
      where: {
        postcode: input.postalCode.replace(/\s/g, "").toUpperCase(),
        houseNumber: input.houseNumber,
        houseLetter: input.houseLetter ?? null,
        houseNumberAddition: input.houseNumberExtension ?? null,
      },
      select: { id: true },
    });
    if (!property) return null;

    const sourceCall = await this.prisma.propertySourceCall.findFirst({
      where: {
        propertyId: property.id,
        source: PropertyDataSource.MATRIXIAN,
        // Existing Transaction Finder snapshots already contain the same
        // last-sale fields needed by this report. Reuse them rather than
        // purchasing the new two-step lookup for a property we have stored.
        sourceProduct: { in: ["transactions-detail", "mx-transaction-finder"] },
        status: PropertySourceCallStatus.SUCCESS,
        // Local sample seeds are MANUAL_IMPORT and must never become live data.
        callType: PropertySourceCallType.LIVE_PAID,
        completedAt: { gte: new Date(Date.now() - env.MATRIXIAN_TRANSACTIONS_CACHE_DAYS * 86_400_000) },
        OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
        sourceSnapshot: { isNot: null },
      },
      include: { sourceSnapshot: true },
      orderBy: { completedAt: "desc" },
    });
    const snapshot = parseTransactionSnapshot(sourceCall?.sourceSnapshot?.normalizedPayload);
    if (!snapshot || !sourceCall) return null;
    assertTransactionAddress(snapshot, input);

    return {
      snapshot,
      propertyId: property.id,
      sourceCallId: sourceCall.id,
      cacheHit: true,
      ...(await this.getStoredPropertyAreas(property.id)),
    };
  }

  private async getStoredPropertyAreas(propertyId: number) {
    const property = await this.prisma.property.findUnique({
      where: { id: propertyId },
      select: {
        currentFact: { select: { livingAreaM2: true, plotAreaM2: true } },
        factSnapshots: {
          select: { livingAreaM2: true, plotAreaM2: true },
          orderBy: { fetchedAt: "desc" },
          take: 1,
        },
      },
    });

    return {
      livingArea:
        property?.currentFact?.livingAreaM2 ??
        property?.factSnapshots[0]?.livingAreaM2 ??
        null,
      plotArea:
        property?.currentFact?.plotAreaM2 ??
        property?.factSnapshots[0]?.plotAreaM2 ??
        null,
    };
  }
}
