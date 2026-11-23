-- Profile photos of Instagram and Messenger identities (Meta User Profile API).
-- Additive: a new table and enum; no existing column or row changes.

-- CreateEnum
CREATE TYPE "ContactPhotoStatus" AS ENUM ('PENDING', 'AVAILABLE', 'NO_PHOTO', 'EXPIRED', 'UNAVAILABLE', 'FAILED');

-- CreateTable
CREATE TABLE "contact_profile_photos" (
    "customerId" TEXT NOT NULL,
    "channel" "ContactChannel" NOT NULL,
    "providerAccountId" VARCHAR(80) NOT NULL,
    "externalContactId" VARCHAR(80) NOT NULL,
    "url" VARCHAR(2048),
    "expiresAt" TIMESTAMPTZ(3),
    "status" "ContactPhotoStatus" NOT NULL DEFAULT 'PENDING',
    "errorCode" VARCHAR(40),
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "fetchedAt" TIMESTAMPTZ(3),
    "nextSyncAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "leaseUntil" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "contact_profile_photos_pkey" PRIMARY KEY ("customerId"),
    -- Only provider identities have a photo; WhatsApp gives none through the official API.
    CONSTRAINT "contact_profile_photos_channel_check" CHECK ("channel" IN ('INSTAGRAM', 'FACEBOOK')),
    -- A URL is kept only while it is usable: an HTTPS link with its expiry, status AVAILABLE.
    CONSTRAINT "contact_profile_photos_url_check" CHECK (
      ("url" IS NULL) = ("status" <> 'AVAILABLE')
      AND ("url" IS NULL OR ("url" LIKE 'https://%' AND "expiresAt" IS NOT NULL))
    ),
    CONSTRAINT "contact_profile_photos_attempts_check" CHECK ("attempts" >= 0)
);

-- CreateIndex
CREATE INDEX "contact_profile_photos_nextSyncAt_idx" ON "contact_profile_photos"("nextSyncAt");

-- CreateIndex
CREATE UNIQUE INDEX "contact_profile_photos_channel_providerAccountId_externalCo_key" ON "contact_profile_photos"("channel", "providerAccountId", "externalContactId");

-- AddForeignKey
ALTER TABLE "contact_profile_photos" ADD CONSTRAINT "contact_profile_photos_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "customers"("id") ON DELETE CASCADE ON UPDATE CASCADE;
