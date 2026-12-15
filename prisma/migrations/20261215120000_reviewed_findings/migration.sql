CREATE TABLE "ReviewedFinding" (
    "appRequestId" TEXT NOT NULL,
    "fingerprint" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "repository" TEXT NOT NULL,
    "findingKey" TEXT NOT NULL,
    "reviewedBy" TEXT NOT NULL,
    "reviewedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ReviewedFinding_pkey" PRIMARY KEY ("appRequestId", "fingerprint"),
    CONSTRAINT "ReviewedFinding_appRequestId_fkey" FOREIGN KEY ("appRequestId")
      REFERENCES "AppRequest"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
