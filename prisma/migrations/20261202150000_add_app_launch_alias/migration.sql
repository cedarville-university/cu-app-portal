CREATE TABLE "AppLaunchAlias" (
    "alias" TEXT NOT NULL,
    "appRequestId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "AppLaunchAlias_pkey" PRIMARY KEY ("alias"),
    CONSTRAINT "AppLaunchAlias_alias_check" CHECK (
        length("alias") BETWEEN 1 AND 63 AND "alias" ~ '^[a-z0-9]+(-[a-z0-9]+)*$'
    )
);

CREATE UNIQUE INDEX "AppLaunchAlias_appRequestId_key" ON "AppLaunchAlias"("appRequestId");

ALTER TABLE "AppLaunchAlias" ADD CONSTRAINT "AppLaunchAlias_appRequestId_fkey"
    FOREIGN KEY ("appRequestId") REFERENCES "AppRequest"("id") ON DELETE SET NULL ON UPDATE CASCADE;
