/**
 * Provider-neutral contracts used by property-report integrations.
 *
 * Keep these contracts independent of Matrixian/Kadaster response shapes. A
 * provider adapter is responsible for converting its response into these
 * values, so the report and frontend do not need to change when a source is
 * replaced.
 */
export type PropertyDataProviderName = "matrixian" | "kadaster";

export type PaidMarketLookup = {
  postalCode: string;
  houseNumber: string;
  houseLetter?: string | null;
  houseNumberExtension?: string | null;
};

export type PaidMarketSnapshot = {
  source: PropertyDataProviderName;
  address: {
    street: string | null;
    houseNumber: string | null;
    houseLetter: string | null;
    houseNumberExtension: string | null;
    postalCode: string | null;
    city: string | null;
    municipality: string | null;
    province: string | null;
    bagNumberDesignationId: string | null;
  };
  property: {
    buildType: string | null;
    buildYear: number | null;
    livingArea: number | null;
    parcelArea: number | null;
    volume: number | null;
    rooms: number | null;
    energyLabel: string | null;
    isMonument: boolean | null;
  };
  valuation: {
    valueDate: string | null;
    predictedValue: number | null;
    weightedValue: number | null;
    indexedPrice: number | null;
    accuracy: number | null;
    confidenceClass: number | null;
  };
  latestTransaction: {
    price: number | null;
    date: string | null;
  };
  comparables: Array<{
    address: string | null;
    bagNumberDesignationId: string | null;
    city: string | null;
    postalCode: string | null;
    price: number | null;
    indexedPrice: number | null;
    saleDate: string | null;
    distanceMeters: number | null;
    buildType: string | null;
    buildYear: number | null;
    livingArea: number | null;
    parcelArea: number | null;
    volume: number | null;
  }>;
  marketStats: {
    postcodeAllTypesMedian: number | null;
    postcodeSameTypeMedian: number | null;
    streetAllTypesMedian: number | null;
    streetSameTypeMedian: number | null;
  };
};

export type PropertyDataProviderReadiness = {
  provider: PropertyDataProviderName;
  liveCallsEnabled: boolean;
  configured: boolean;
  readyForLiveCalls: boolean;
  paidMarketEndpoint: "homevalue" | null;
  message: string;
};

/** Each commercial/public data source implements this small adapter contract. */
export interface PaidMarketDataProvider {
  readonly name: PropertyDataProviderName;
  getPaidMarketSnapshot(input: PaidMarketLookup): Promise<PaidMarketSnapshot>;
}
