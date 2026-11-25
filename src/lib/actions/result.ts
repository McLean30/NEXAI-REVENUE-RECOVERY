import type { Client } from "@/lib/types/domain";

export type ActionErrorCode = "unauthenticated" | "forbidden" | "invalid" | "not_found" | "error";

export type ClientActionResult =
  | { ok: true; client: Client }
  | { ok: false; code: ActionErrorCode; message: string };

export const ACTION_MESSAGES: Record<ActionErrorCode, string> = {
  unauthenticated: "Your session has expired. Please sign in again.",
  forbidden: "You don't have permission to change this client.",
  invalid: "Some details are invalid. Please check the form and try again.",
  not_found: "This client no longer exists or you don't have access to it.",
  error: "Something went wrong while saving. Please try again.",
};
