export const uploadFailureMessages = {
  bootstrap: "GitHub setup was interrupted. Resume this upload.",
  "record-import": "GitHub setup finished but saving the import failed. Resume this upload.",
};

export function localUploadFailurePhase(message: string | null) {
  if (message === uploadFailureMessages.bootstrap) return "bootstrap";
  if (message === uploadFailureMessages["record-import"]) return "record-import";
  return null;
}
