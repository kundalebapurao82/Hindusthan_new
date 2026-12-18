-- Module 9 (RBAC): new SUPER_ADMIN role. Kept in its own migration because PostgreSQL
-- cannot use a newly added enum value inside the same transaction.
ALTER TYPE "Role" ADD VALUE IF NOT EXISTS 'SUPER_ADMIN' BEFORE 'ADMIN';
