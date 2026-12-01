ALTER TABLE "NotificationPreference" ADD COLUMN "securityEmailsEnabled" BOOLEAN NOT NULL DEFAULT true;

ALTER TYPE "NotificationCategory" ADD VALUE 'SECURITY';
ALTER TYPE "NotificationEventKey" ADD VALUE 'SECURITY_REVIEW_DIGEST';
