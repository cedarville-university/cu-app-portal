"use server";

import * as handlers from "./action-handlers";
import type { AddExistingAppFormState } from "./action-handlers";

export type { AddExistingAppFormState };

// Browser callers must never supply server dependencies, repository metadata,
// installation overrides or a precomputed request identity.
export async function addExistingAppFormAction(state: AddExistingAppFormState, form: FormData) {
  return handlers.addExistingAppFormAction(state, form);
}

export async function retryLocalUploadAction(requestId: string) {
  await handlers.retryLocalUploadAction(requestId);
}

export async function retryRepositoryImportAction(requestId: string, form: FormData) {
  await handlers.retryRepositoryImportAction(requestId, form);
}

export async function prepareExistingAppAction(requestId: string, form: FormData) {
  await handlers.prepareExistingAppAction(requestId, form);
}

export async function verifyExistingAppPreparationAction(requestId: string) {
  await handlers.verifyExistingAppPreparationAction(requestId);
}
