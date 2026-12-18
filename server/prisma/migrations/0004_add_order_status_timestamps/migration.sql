-- AlterTable: add milestone timestamp columns to orders
ALTER TABLE "orders"
    ADD COLUMN "accepted_at" TIMESTAMP(3),
    ADD COLUMN "dispatched_at" TIMESTAMP(3),
    ADD COLUMN "completed_at" TIMESTAMP(3),
    ADD COLUMN "rejected_at" TIMESTAMP(3),
    ADD COLUMN "cancelled_at" TIMESTAMP(3);
