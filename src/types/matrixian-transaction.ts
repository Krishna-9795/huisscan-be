export type MatrixianTransactionLookup = {
  postalCode: string;
  houseNumber: string;
  houseLetter?: string | null;
  houseNumberExtension?: string | null;
  municipality?: string | null;
};

export type MatrixianTransactionSnapshot = {
  source: "matrixian";
  address: {
    postalCode: string;
    houseNumber: string;
    houseLetter: string | null;
    houseNumberExtension: string | null;
  };
  transaction: {
    /** The latest transportDate is the product-defined Last Sale Report date. */
    transactionId: string;
    transportDate: string | null;
    price: number | null;
    indexedPrice: number | null;
    ownershipSituation: string | null;
    isFamilyTransaction: boolean | null;
    hasTenant: boolean | null;
    isErfpacht: boolean | null;
    hasAdditionalParcels: boolean | null;
  };
};

export type MatrixianTransactionListItem = {
  transactionId: string;
  transportDate: string;
  postalCode: string | null;
  houseNumber: string | null;
  houseLetter: string | null;
  houseNumberExtension: string | null;
  streetName: string | null;
  cityName: string | null;
  municipalityName: string | null;
};
