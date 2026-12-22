import { PrismaClient, PropertySourceCallStatus } from "@prisma/client";

import {
  normalizeMatrixianTransactionDetail,
  selectLatestMatrixianTransaction,
} from "../src/integrations/matrixian/transactions-normalizer";
import { MatrixianTransactionsArchiveService } from "../src/services/matrixian-transactions-archive.service";

// Supplied Matrixian examples only. This script makes no network request.
const transactionsObjectResponse = {
  id: "f638e97c-ad6a-4e85-8767-6464cbd9d9f9",
  params: { houseNumber: "1", postalCode: "2134SM" },
  data: {
    page: 1,
    nTransactions: 3,
    totalTransactions: 3,
    items: [
      {
        transactionId: "e57c208397c55392d65112c7ef6d3ba9",
        bagNumber: "0394200000040050",
        bagObject: "0394010000306442",
        bagBuilding: "0394100000228600",
        postalCode: "2134SM",
        houseNumber: 1,
        houseLetter: null,
        houseNumberExt: null,
        streetName: "Muiderbos",
        cityName: "Hoofddorp",
        municipalityName: "Haarlemmermeer",
        hasMultipleCadastralObjects: false,
        hasTenant: false,
        isFamilyTransaction: false,
        isErfdienstbaarheid: false,
        isErfpacht: false,
        isApartmentRight: false,
        hasAdditionalParcels: false,
        transportDate: "2025-04-14",
      },
      {
        transactionId: "5ac5a9e89c6d40cdb0c29e30782a0c64",
        bagNumber: "0394200000040050",
        bagObject: "0394010000306442",
        bagBuilding: "0394100000228600",
        postalCode: "2134SM",
        houseNumber: 1,
        houseLetter: null,
        houseNumberExt: null,
        streetName: "Muiderbos",
        cityName: "Hoofddorp",
        municipalityName: "Haarlemmermeer",
        hasMultipleCadastralObjects: false,
        hasTenant: false,
        isFamilyTransaction: false,
        isErfdienstbaarheid: false,
        isErfpacht: false,
        isApartmentRight: false,
        hasAdditionalParcels: false,
        transportDate: "2020-02-21",
      },
      {
        transactionId: "9852d040a6d972c05968ef64a5933cd9",
        bagNumber: "0394200000040050",
        bagObject: "0394010000306442",
        bagBuilding: "0394100000228600",
        postalCode: "2134SM",
        houseNumber: 1,
        houseLetter: null,
        houseNumberExt: null,
        streetName: "Muiderbos",
        cityName: "Hoofddorp",
        municipalityName: "Haarlemmermeer",
        hasMultipleCadastralObjects: false,
        hasTenant: false,
        isFamilyTransaction: false,
        isErfdienstbaarheid: false,
        isErfpacht: false,
        isApartmentRight: false,
        hasAdditionalParcels: false,
        transportDate: "2005-11-02",
      },
    ],
  },
  error: {},
  meta: {},
  status: "success",
};

const transactionsDetailResponse = {
  id: "e5a722ba-7120-4b03-a2ee-38fb22bafe5a",
  params: { transactionId: "e57c208397c55392d65112c7ef6d3ba9" },
  data: {
    transactionId: "e57c208397c55392d65112c7ef6d3ba9",
    bagNumber: "0394200000040050",
    bagObject: "0394010000306442",
    bagBuilding: "0394100000228600",
    postalCode: "2134SM",
    houseNumber: 1,
    houseLetter: null,
    transportDate: "2025-04-14",
    transactionPrice: 525000,
    transactionPriceIndexed: 543154,
    multipleCadastralObjects: false,
    ownershipSituation: "Eigendom",
    mutationTypeCode: "606",
    mutationType: "Noemen lastgever voorbehouden",
    propertyRightTypeCode: "VE",
    objectEncumbranceCode: "67",
    objectEncumbrance: null,
    hasTenant: false,
    isFamilyTransaction: false,
    isErfdienstbaarheid: false,
    isErfpacht: false,
    isApartmentRight: false,
    hasAdditionalParcels: false,
    nonNaturalPersonFirstAcquirer: null,
    nonNaturalPersonFirstTransferor: null,
  },
  error: {},
  meta: {},
  status: "success",
};

async function main() {
  const prisma = new PrismaClient();
  try {
    const latest = selectLatestMatrixianTransaction(transactionsObjectResponse);
    const snapshot = normalizeMatrixianTransactionDetail(latest, transactionsDetailResponse);
    const existing = await prisma.property.findFirst({
      where: { postcode: "2134SM", houseNumber: "1", houseLetter: null, houseNumberAddition: null },
      select: {
        sourceCalls: {
          where: { sourceProduct: "transactions-detail", status: PropertySourceCallStatus.SUCCESS },
          take: 1,
          select: { id: true },
        },
      },
    });

    if (existing?.sourceCalls.length) {
      console.log("Matrixian local fixture already exists; no duplicate cache record was created.");
      return;
    }

    const archived = await new MatrixianTransactionsArchiveService(prisma).archive({
      lookup: { postalCode: "2134SM", houseNumber: "1", municipality: "Haarlemmermeer" },
      rawListResponse: transactionsObjectResponse,
      rawDetailResponse: transactionsDetailResponse,
      snapshot,
      listCostCents: 0,
      detailCostCents: 0,
      listProviderRequestId: transactionsObjectResponse.id,
      detailProviderRequestId: transactionsDetailResponse.id,
      listLatencyMs: 0,
      detailLatencyMs: 0,
      callType: "MANUAL_IMPORT",
    });
    console.log(`Saved local Matrixian fixture for 2134SM 1 (property ${archived.propertyId}).`);
  } finally {
    await prisma.$disconnect();
  }
}

void main();
