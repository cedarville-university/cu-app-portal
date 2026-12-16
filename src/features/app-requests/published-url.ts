export function publishedUrl(app: {
  publishStatus: string;
  publishUrl: string | null;
  primaryPublishUrl: string | null;
  lastPublishedAt?: Date | null;
  publishedAt?: Date | null;
}) {
  if (app.publishStatus === "DELETED" || app.publishStatus === "NOT_STARTED") return null;
  if (app.publishStatus !== "SUCCEEDED" && !app.lastPublishedAt && !app.publishedAt) return null;
  return app.publishUrl ?? app.primaryPublishUrl;
}
