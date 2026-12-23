import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { test } from "node:test";
import {
  assertTransactionAddress, normalizeMatrixianTransactionDetail,
  parseTransactionSnapshot, selectLatestMatrixianTransaction,
} from "../src/integrations/matrixian/transactions-normalizer";

// Evaluate only the two supplied fixture literals, never the database seed.
const seed = readFileSync("scripts/seed-local-matrixian-transaction.ts", "utf8");
const fixture = vm.runInNewContext(seed.slice(seed.indexOf("const transactionsObjectResponse"), seed.indexOf("async function main")) +
  "\n({list: transactionsObjectResponse, detail: transactionsDetailResponse})");
const lookup = { postalCode: "2134SM", houseNumber: "1" };
const snapshot = () => normalizeMatrixianTransactionDetail(selectLatestMatrixianTransaction(fixture.list), fixture.detail);

test("supplied transaction response maps prices, transport date, address and false flags", () => {
  const result = snapshot();
  assert.equal(result.transaction.price, 525000);
  assert.equal(result.transaction.indexedPrice, 543154);
  assert.equal(result.transaction.transportDate, "2025-04-14");
  assert.equal(result.transaction.ownershipSituation, "Eigendom");
  for (const field of ["hasTenant", "isFamilyTransaction", "isErfpacht", "hasAdditionalParcels"] as const) {
    assert.equal(result.transaction[field], false);
  }
  assertTransactionAddress(result, lookup);
  assert.ok(parseTransactionSnapshot(result));
});

test("selects the newest transport date independently of response ordering", () => {
  const list = structuredClone(fixture.list);
  list.data.items.reverse();
  list.data.items.push({transactionId: "invalid", transportDate: "not-a-date"});
  assert.equal(selectLatestMatrixianTransaction(list).transactionId, fixture.detail.data.transactionId);
  list.data.items.push({transactionId: "compact", transportDate: "20261223"});
  assert.equal(selectLatestMatrixianTransaction(list).transportDate, "2026-12-23");
});

test("numeric strings, nulls, and missing prices remain distinct", () => {
  const detail = structuredClone(fixture.detail);
  detail.data.transactionPrice = "525000";
  detail.data.transactionPriceIndexed = "543154";
  const latest = selectLatestMatrixianTransaction(fixture.list);
  assert.equal(normalizeMatrixianTransactionDetail(latest, detail).transaction.indexedPrice, 543154);
  delete detail.data.transactionPriceIndexed;
  detail.data.transactionPrice = null;
  detail.data.hasTenant = null;
  const missing = normalizeMatrixianTransactionDetail(latest, detail);
  assert.equal(missing.transaction.price, null);
  assert.equal(missing.transaction.indexedPrice, null);
  assert.equal(missing.transaction.hasTenant, null);
});

test("rejects a different transaction or property and malformed cache records", () => {
  const detail = structuredClone(fixture.detail);
  detail.data.transactionId = "wrong-id";
  assert.throws(() => normalizeMatrixianTransactionDetail(selectLatestMatrixianTransaction(fixture.list), detail));
  assert.throws(() => assertTransactionAddress(snapshot(), {...lookup, houseNumber: "11"}));
  assert.throws(() => assertTransactionAddress(snapshot(), {...lookup, houseLetter: "A"}));
  assert.equal(parseTransactionSnapshot({source:"matrixian",transaction:{}}),null);
  assert.equal(parseTransactionSnapshot({...snapshot(), transaction:{...snapshot().transaction,indexedPrice:"543154"}}),null);
});

test("report service maps the cached contract and excludes sample or stale records", async () => {
  // Environment belongs only to this test process. No credentials or DB are used.
  process.env.DATABASE_URL = "postgresql://test:test@localhost:5432/test";
  process.env.JWT_SECRET = "offline-test-secret";
  process.env.MATRIXIAN_LIVE_CALLS_ENABLED = "false";
  const {LastSaleReportDataService} = await import("../src/services/last-sale-report-data.service");
  const {MatrixianTransactionsClient} = await import("../src/integrations/matrixian/matrixian-transactions-client");
  let query: any;
  const prisma: any = {
    property: {
      findFirst: async () => ({id:1}),
      findUnique: async () => ({currentFact:{livingAreaM2:116,plotAreaM2:138},factSnapshots:[]}),
    },
    propertySourceCall: {findFirst: async (args: any) => {
      query = args;
      return {id:2, sourceSnapshot:{normalizedPayload:snapshot()}};
    }},
  };
  const oldFetch = globalThis.fetch;
  globalThis.fetch = async () => {throw new Error("Unexpected network request");};
  try {
    const data = await new LastSaleReportDataService(prisma).getReportData(lookup);
    assert.equal(data.cards.market.indexedPurchasePrice,543154);
    assert.equal(data.cards.market.latestPurchasePrice,525000);
    assert.equal(data.cards.market.latestPurchaseDate,"2025-04-14");
    assert.equal(data.cards.property.plotArea,138);
    assert.equal(data.cards.transaction.hasTenant,false);
    assert.equal(data.sources.transactions.cacheHit,true);
    assert.equal(data.sources.transactions.costCents,0);
    assert.equal(query.where.callType,"LIVE_PAID");
    assert.ok(query.where.completedAt.gte instanceof Date);
    assert.ok(query.where.OR.some((clause: any) => clause.expiresAt?.gt instanceof Date));
    // A cache miss cannot silently bypass the live-call switch.
    prisma.propertySourceCall.findFirst = async () => null;
    await assert.rejects(new LastSaleReportDataService(prisma).getReportData(lookup), /live calls are disabled/);
    await assert.rejects(new MatrixianTransactionsClient().getTransactionDetail("test"), /live calls are disabled/);
  } finally { globalThis.fetch = oldFetch; }
});

test("cache miss follows mocked list → newest detail → archive → report without a real API call", async () => {
  const {env} = await import("../src/config/env");
  const {LastSaleReportDataService} = await import("../src/services/last-sale-report-data.service");
  const {MatrixianTransactionsArchiveService} = await import("../src/services/matrixian-transactions-archive.service");
  const oldFetch = globalThis.fetch;
  const oldArchive = MatrixianTransactionsArchiveService.prototype.archive;
  const oldEnabled = env.MATRIXIAN_LIVE_CALLS_ENABLED;
  const oldKey = env.MATRIXIAN_API_KEY;
  const urls: URL[] = [];
  let archived: any;
  env.MATRIXIAN_LIVE_CALLS_ENABLED = true;
  env.MATRIXIAN_API_KEY = "offline-test-key";
  globalThis.fetch = async (url) => {
    const target = new URL(String(url)); urls.push(target);
    const data = target.pathname === "/v1/transactions-object" ? fixture.list : fixture.detail;
    return new Response(JSON.stringify(data), {status:200,headers:{"Content-Type":"application/json"}});
  };
  MatrixianTransactionsArchiveService.prototype.archive = async (input) => {
    archived = input;
    return { propertyId:1, sourceCallId:2 } as any;
  };
  try {
    const prisma: any = {property:{findFirst:async () => null,findUnique:async () => ({currentFact:null,factSnapshots:[]})}};
    const data = await new LastSaleReportDataService(prisma).getReportData(lookup);
    assert.equal(urls.length,2);
    assert.equal(urls[0].pathname,"/v1/transactions-object");
    assert.equal(urls[0].searchParams.get("postalCode"),"2134SM");
    assert.equal(urls[1].pathname,"/v1/transactions-detail");
    assert.equal(urls[1].searchParams.get("transactionId"),fixture.detail.data.transactionId);
    assert.equal(archived.snapshot.transaction.indexedPrice,543154);
    assert.equal(data.cards.market.indexedPurchasePrice,543154);
    assert.equal(data.sources.transactions.cacheHit,false);
    assert.equal(data.cards.property.plotArea,null, "missing PDOK area is not invented");
  } finally {
    globalThis.fetch = oldFetch;
    MatrixianTransactionsArchiveService.prototype.archive = oldArchive;
    env.MATRIXIAN_LIVE_CALLS_ENABLED = oldEnabled;
    env.MATRIXIAN_API_KEY = oldKey;
  }
});
