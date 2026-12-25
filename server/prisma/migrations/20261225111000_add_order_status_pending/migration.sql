-- AlterEnum: add PENDING status to OrderStatus for all-out-of-stock orders moved directly to Master Pending
ALTER TYPE "OrderStatus" ADD VALUE IF NOT EXISTS 'PENDING';
