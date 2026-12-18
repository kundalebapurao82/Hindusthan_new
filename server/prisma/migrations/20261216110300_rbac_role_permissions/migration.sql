-- Module 9 (RBAC): configurable per-role permission overrides (defaults live in code).
CREATE TABLE "role_permissions" (
    "role" "Role" NOT NULL,
    "permission" TEXT NOT NULL,
    "allowed" BOOLEAN NOT NULL,
    "updated_by" TEXT,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "role_permissions_pkey" PRIMARY KEY ("role","permission")
);

-- Safe user migration: the existing shop-owner Admin account(s) keep full control as Super Admin.
-- Their sessions stay valid (token_version unchanged); Admins created later get the narrower ADMIN role.
UPDATE "users" SET "role" = 'SUPER_ADMIN' WHERE "role" = 'ADMIN';
