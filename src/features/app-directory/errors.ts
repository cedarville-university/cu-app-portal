export type DirectoryLookupCode = "DIRECTORY_INVALID_INPUT" | "DIRECTORY_NOT_AUTHORIZED" | "DIRECTORY_NOT_FOUND" | "DIRECTORY_CONFLICT" | "DIRECTORY_RATE_LIMITED" | "DIRECTORY_UNAVAILABLE";
export class DirectoryLookupError extends Error {
  constructor(public status: number, public code: DirectoryLookupCode, message: string, public retryAfter?: number) {
    super(message); this.name = "DirectoryLookupError";
  }
}
export const directoryUnavailable = () => new DirectoryLookupError(503, "DIRECTORY_UNAVAILABLE", "Directory lookup is temporarily unavailable. Try again later.");
export const directoryDenied = (status = 401) => new DirectoryLookupError(status, "DIRECTORY_NOT_AUTHORIZED", "This app is not authorized for directory lookup.");
export const directoryInvalid = () => new DirectoryLookupError(400, "DIRECTORY_INVALID_INPUT", "Enter an exact Cedarville email address or between 2 and 100 characters of a group name.");
