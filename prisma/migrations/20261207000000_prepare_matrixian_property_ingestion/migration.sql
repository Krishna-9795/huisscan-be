-- Keep the source explicit so Matrixian records remain distinguishable from
-- Kadaster, PDOK, and future providers.
ALTER TYPE "PropertyDataSource" ADD VALUE IF NOT EXISTS 'MATRIXIAN';

-- Report runs are immutable audit records. They link one rendered report to
-- the exact provider calls whose persisted data was used to create it.
CREATE TYPE "PropertyReportRunStatus" AS ENUM ('PENDING', 'COMPLETED', 'FAILED');

ALTER TABLE "property_source_calls"
    ADD COLUMN "provider_request_id" TEXT,
    ADD COLUMN "request_payload" JSONB,
    ADD COLUMN "latency_ms" INTEGER,
    ADD COLUMN "expires_at" TIMESTAMP(3);

ALTER TABLE "property_source_snapshots"
    ADD COLUMN "contains_sensitive_data" BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN "redaction_version" TEXT;

ALTER TABLE "property_current_facts"
    ADD COLUMN "volume_m3" INTEGER,
    ADD COLUMN "room_count" INTEGER,
    ADD COLUMN "bedroom_count" INTEGER,
    ADD COLUMN "bathroom_count" INTEGER,
    ADD COLUMN "is_monument" BOOLEAN,
    ADD COLUMN "energy_label_valid_until" TIMESTAMP(3);

ALTER TABLE "property_fact_snapshots"
    ADD COLUMN "volume_m3" INTEGER,
    ADD COLUMN "room_count" INTEGER,
    ADD COLUMN "bedroom_count" INTEGER,
    ADD COLUMN "bathroom_count" INTEGER,
    ADD COLUMN "is_monument" BOOLEAN;

ALTER TABLE "property_sale_snapshots"
    ADD COLUMN "indexed_price_eur" INTEGER,
    ADD COLUMN "indexed_at" TIMESTAMP(3);

-- Matrixian may not return every valuation metric for every address. Fields
-- are nullable so absence is faithfully stored as absence, never invented.
ALTER TABLE "property_valuation_snapshots"
    ALTER COLUMN "estimated_value_eur" DROP NOT NULL,
    ALTER COLUMN "value_low_eur" DROP NOT NULL,
    ALTER COLUMN "value_high_eur" DROP NOT NULL,
    ALTER COLUMN "confidence" DROP NOT NULL,
    ALTER COLUMN "price_per_sqm_eur" DROP NOT NULL,
    ALTER COLUMN "methodology" DROP NOT NULL,
    ADD COLUMN "confidence_class" INTEGER,
    ADD COLUMN "accuracy_percent" DECIMAL(5,2),
    ADD COLUMN "weighted_value_eur" INTEGER,
    ADD COLUMN "indexed_price_eur" INTEGER,
    ADD COLUMN "valuation_date" TIMESTAMP(3);

ALTER TABLE "property_comparable_sale_snapshots"
    ADD COLUMN "comparable_bag_nummeraanduiding_id" TEXT,
    ADD COLUMN "postcode" TEXT,
    ADD COLUMN "city" TEXT,
    ADD COLUMN "indexed_price_eur" INTEGER,
    ADD COLUMN "plot_area_m2" INTEGER,
    ADD COLUMN "volume_m3" INTEGER,
    ADD COLUMN "property_type" TEXT,
    ADD COLUMN "energy_label" TEXT;

CREATE TABLE "property_report_runs" (
    "id" SERIAL NOT NULL,
    "property_id" INTEGER NOT NULL,
    "user_id" INTEGER,
    "report_payment_id" INTEGER,
    "report_type" TEXT NOT NULL,
    "status" "PropertyReportRunStatus" NOT NULL DEFAULT 'PENDING',
    "report_version" TEXT,
    "report_payload" JSONB,
    "requested_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "property_report_runs_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "property_market_statistic_snapshots" (
    "id" SERIAL NOT NULL,
    "property_id" INTEGER NOT NULL,
    "source_call_id" INTEGER NOT NULL,
    "postcode_all_types_median_eur" INTEGER,
    "postcode_same_type_median_eur" INTEGER,
    "street_all_types_median_eur" INTEGER,
    "street_same_type_median_eur" INTEGER,
    "normalized_hash" TEXT NOT NULL,
    "fetched_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "property_market_statistic_snapshots_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "property_report_run_source_calls" (
    "id" SERIAL NOT NULL,
    "report_run_id" INTEGER NOT NULL,
    "source_call_id" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "property_report_run_source_calls_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "property_source_calls_provider_request_id_idx" ON "property_source_calls"("provider_request_id");
CREATE INDEX "property_source_calls_expires_at_idx" ON "property_source_calls"("expires_at");
CREATE INDEX "property_report_runs_property_id_requested_at_idx" ON "property_report_runs"("property_id", "requested_at");
CREATE INDEX "property_report_runs_user_id_idx" ON "property_report_runs"("user_id");
CREATE INDEX "property_report_runs_report_payment_id_idx" ON "property_report_runs"("report_payment_id");
CREATE INDEX "property_report_runs_report_type_status_idx" ON "property_report_runs"("report_type", "status");
CREATE INDEX "property_market_statistic_snapshots_property_id_fetched_at_idx" ON "property_market_statistic_snapshots"("property_id", "fetched_at");
CREATE INDEX "property_market_statistic_snapshots_source_call_id_idx" ON "property_market_statistic_snapshots"("source_call_id");
CREATE INDEX "property_market_statistic_snapshots_normalized_hash_idx" ON "property_market_statistic_snapshots"("normalized_hash");
CREATE UNIQUE INDEX "property_report_run_source_calls_report_run_id_source_call_id_key" ON "property_report_run_source_calls"("report_run_id", "source_call_id");
CREATE INDEX "property_report_run_source_calls_source_call_id_idx" ON "property_report_run_source_calls"("source_call_id");

ALTER TABLE "property_report_runs"
    ADD CONSTRAINT "property_report_runs_property_id_fkey"
    FOREIGN KEY ("property_id") REFERENCES "properties"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    ADD CONSTRAINT "property_report_runs_user_id_fkey"
    FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE,
    ADD CONSTRAINT "property_report_runs_report_payment_id_fkey"
    FOREIGN KEY ("report_payment_id") REFERENCES "report_payments"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "property_report_run_source_calls"
    ADD CONSTRAINT "property_report_run_source_calls_report_run_id_fkey"
    FOREIGN KEY ("report_run_id") REFERENCES "property_report_runs"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    ADD CONSTRAINT "property_report_run_source_calls_source_call_id_fkey"
    FOREIGN KEY ("source_call_id") REFERENCES "property_source_calls"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "property_market_statistic_snapshots"
    ADD CONSTRAINT "property_market_statistic_snapshots_property_id_fkey"
    FOREIGN KEY ("property_id") REFERENCES "properties"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    ADD CONSTRAINT "property_market_statistic_snapshots_source_call_id_fkey"
    FOREIGN KEY ("source_call_id") REFERENCES "property_source_calls"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "property_source_calls"
    ADD CONSTRAINT "property_source_calls_latency_ms_non_negative"
    CHECK ("latency_ms" IS NULL OR "latency_ms" >= 0),
    ADD CONSTRAINT "property_source_calls_cost_cents_non_negative"
    CHECK ("cost_cents" IS NULL OR "cost_cents" >= 0);
