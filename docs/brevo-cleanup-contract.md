# Brevo Clean-up: webhook contract (optional)

> Renamed from "the Brevo clean-up scenario – Brevo Clean-up". **NRR 07 is the Make SMS Campaign Sender (scenario 9285739)**; this optional Brevo clean-up scenario has no NRR number and has never been built. Its webhook variable is now `MAKE_BREVO_CLEANUP_WEBHOOK_URL` (the old `MAKE_NRR07_WEBHOOK_URL` is still read as a fallback).

**Status:**
- The dashboard side is built.
- The Make.com scenario does not exist yet.
- Until `MAKE_BREVO_CLEANUP_WEBHOOK_URL` is set, a deleted client's Brevo items are listed on the Clients page for you to remove by hand.

## Purpose

Deleting a client in Revenue Recovery removes every NRR record in one database transaction. That never touches Brevo.

The Brevo clean-up is the optional second step. It removes the Brevo assets **NRR itself created for that client**, and only those:
- the client's campaign contact lists recorded by NRR 05;
- the unsent draft campaigns recorded by NRR 03;
- the client's NRR folder, only if it is then empty.

**The scenario must never:**
- delete, unsubscribe or blocklist Brevo **contacts**, which are shared across the whole Brevo account;
- delete a campaign that has been **sent or scheduled**;
- touch any list, campaign or folder that isn't named in the request;
- pass anything to an AI module.

**When it runs:**
1. The owner ticks "Also ask Brevo clean-up (the Brevo clean-up scenario)…" in the Delete Client confirmation.
2. Only **after** the NRR deletion has committed, the dashboard sends one request.

## Request (dashboard server → Make.com)

`POST MAKE_NRR07_WEBHOOK_URL`, `Content-Type: application/json`.

The `x-make-apikey` header is sent when `MAKE_WEBHOOK_API_KEY` is set, as for NRR 01–05. Only `https://*.make.com` URLs are accepted, and the dashboard waits up to 50 seconds.

```json
{
  "contract": "nrr07.brevo_cleanup.v1",
  "cleanup_id": "uuid",
  "folder_name": "NRR | Example Client Ltd",
  "lists": [{ "list_id": "41" }],
  "draft_campaigns": [{ "brevo_campaign_id": "57" }],
  "delete_contacts": false,
  "delete_sent_or_scheduled_campaigns": false,
  "delete_folder_only_if_empty": true
}
```

## What the scenario should do

1. **Check the request.**
   - `contract` must be `nrr07.brevo_cleanup.v1`.
   - `delete_contacts` and `delete_sent_or_scheduled_campaigns` must both be `false`.
   - Otherwise return HTTP 400 and touch nothing.
2. **For each list:** `DELETE /contacts/lists/{list_id}`. Deleting a list doesn't delete its contacts.
   - 404 → `not_found`.
   - Any other error → `failed`.
3. **For each draft campaign:**
   1. `GET /emailCampaigns/{id}`.
   2. Only if its status is `draft`: `DELETE /emailCampaigns/{id}`.
   3. Results:
      - any other status (`sent`, `queued`, `suspended`, scheduled…) → `skipped`, not deleted;
      - 404 → `not_found`;
      - any other error → `failed`.
4. **Folder (optional):** find the folder named `folder_name`. If it now has no lists, delete it. Never delete a non-empty folder.
5. **Respond.**

## Response (Make.com → dashboard)

HTTP 200, JSON:

```json
{
  "ok": true,
  "cleanup_id": "uuid",
  "results": [
    { "type": "list", "id": "41", "outcome": "deleted" },
    { "type": "draft_campaign", "id": "57", "outcome": "skipped", "detail": "status is sent" }
  ]
}
```

- `outcome` is one of `deleted`, `not_found`, `skipped`, `failed`.
- `detail` is optional (max 200 characters).
- If `cleanup_id` is present, it must match the request.

## How the dashboard reports it

- Each item shows exactly what Make.com confirmed.
- Any item missing from `results` is shown as "Not confirmed: check in Brevo".
- If Make.com fails or answers incorrectly, nothing is marked deleted, and every item is listed for manual removal.
- The dashboard never claims a Brevo item was deleted without a `deleted` result for it.
