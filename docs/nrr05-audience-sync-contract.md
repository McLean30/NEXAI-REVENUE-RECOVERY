# NRR 05 – Brevo Audience Sync: webhook contract

**Status:**
- The dashboard side is built (Phase 6).
- The Make.com scenario hasn't been created yet; ChatGPT will build it.
- Until `MAKE_NRR05_WEBHOOK_URL` is set, the dashboard offers only the CSV export.

## Purpose

Puts the reviewed recipients of **one** segment campaign into that campaign's **own** Brevo contact list. That's the whole job. The scenario must:
- **never send or schedule an email**;
- **never create, change or attach recipients to a Brevo campaign**;
- **never pass contact data to an AI module** (OpenAI or similar).

NRR 01 and NRR 02 remain aggregate-only. NRR 05 is the only NRR call that carries names and email addresses.

**When it runs.** The owner (or an admin):
1. opens a segment campaign in Campaign Studio;
2. reviews the counts and overlaps;
3. ticks the confirmation;
4. presses **Sync audience to Brevo**, or **Update the Brevo list** if the list already exists.

One request covers one campaign. Nothing runs automatically.

## Request (dashboard server → Make.com)

`POST MAKE_NRR05_WEBHOOK_URL`, `Content-Type: application/json`.

**Authentication:**
- The `x-make-apikey` header is sent when `MAKE_WEBHOOK_API_KEY` is set, as for NRR 01–04.
- Turn on "API key authentication" on the webhook.
- Only `https://*.make.com` URLs are accepted.
- Redirects are refused, and the dashboard waits up to 50 seconds.

```json
{
  "contract": "nrr05.audience_sync.v1",
  "sync_id": "6f1c…-uuid",
  "list_action": "create_list",
  "brevo_list_id": null,
  "list_name": "NRR | Nexai Digital | Website refresh | Professional Website customers | 3f2a9c1b",
  "folder_name": "NRR | Nexai Digital",
  "client_id": "uuid",
  "campaign_id": "uuid",
  "segment_id": "uuid",
  "contact_count": 2,
  "contacts": [
    { "email": "person@example.com", "attributes": { "FIRSTNAME": "Ann", "LASTNAME": "Lee" } },
    { "email": "other@example.com", "attributes": { "FIRSTNAME": "", "LASTNAME": "Ray" } }
  ],
  "send_emails": false,
  "schedule_emails": false,
  "modify_campaigns": false
}
```

| Field | Meaning |
|---|---|
| `sync_id` | A new UUID for each request. Echo it back. |
| `list_action` | `create_list` on the campaign's first sync; `replace_list` afterwards. |
| `brevo_list_id` | `null` for `create_list`. For `replace_list`, the campaign's own list id, recorded from the first sync. |
| `list_name` | Unique per campaign: it ends with the first 8 characters of the campaign id. Has no `\|` inside the parts. |
| `folder_name` | One Brevo folder per client. |
| `contacts` | Already final, and shaped like Brevo's import `jsonBody`. **Don't filter, add or enrich them.** |
| `send_emails`, `schedule_emails`, `modify_campaigns` | Always `false`. If any is not `false`, stop and return an error. |

**Who is in `contacts`.** The dashboard has already applied every rule:
- only members of this campaign's segment;
- verified eligible now (never unverified, ineligible or suppressed);
- not excluded by the owner;
- people in overlapping campaigns the owner chose to skip are left out;
- one entry per email address, lower-cased.

At most 10,000 contacts, and never the whole database: a campaign without a segment can't be synced.

## What the scenario should do

1. **Check the request.** `contract` is `nrr05.audience_sync.v1`. The three safety flags are `false`. `contacts` has between 1 and 10,000 entries, and `contact_count` equals its length.
2. **Folder.** Find a Brevo folder named `folder_name` (`GET /contacts/folders`), or create it (`POST /contacts/folders`).
3. **List:**
   - `create_list`: look for a list named exactly `list_name` in that folder (`GET /contacts/folders/{folderId}/lists`).
     - **If one exists, reuse it and empty it first** (`POST /contacts/lists/{listId}/contacts/remove` with `{"all": true}`). This makes a retry after a timeout safe.
     - Otherwise create it (`POST /contacts/lists` with `name` and `folderId`).
   - `replace_list`: use `brevo_list_id`. **Never use a different list.** Empty it first (`POST /contacts/lists/{brevo_list_id}/contacts/remove` with `{"all": true}`), so people who are no longer eligible are removed.
4. **Import** with `POST /contacts/import`:
   - `listIds: [listId]`;
   - `jsonBody: contacts`;
   - `updateExistingContacts: true`;
   - `emptyContactsAttributes: false`.
   - Don't set `updateEnabled`/`emailBlacklist` in a way that re-subscribes anyone. Brevo keeps blocklisted contacts blocked.
5. **Respond.**

The scenario must not touch any other list, any campaign (including draft ID 2) or any sender settings.

## Response (Make.com → dashboard)

HTTP 200, JSON:

```json
{ "ok": true, "sync_id": "6f1c…-uuid", "brevo_list_id": 41, "list_name": "NRR | Nexai Digital | …", "contacts_received": 2 }
```

| Field | Required | Notes |
|---|---|---|
| `ok` | yes | Must be `true` |
| `brevo_list_id` | yes | A positive integer (a numeric string is accepted). For `replace_list` it **must equal** the request's `brevo_list_id`, or the dashboard records nothing. |
| `sync_id` | recommended | If present, it must match the request |
| `list_name` | optional | The name actually used |
| `contacts_received` | optional | Number of contacts submitted to the import (Brevo imports run in the background) |

On a validation problem, return HTTP 400 with a short plain-text reason, and don't touch Brevo.

## What the dashboard does with the answer

- It records **ids and counts only** on the campaign, in `nrr_campaigns.audience.brevo_sync`: list id and name, recipients, the people left out as overlaps, and the time. No personal data is stored there.
- A database rule stops two campaigns from sharing a Brevo list, so clients and campaigns never share lists.
- The record is written only if the campaign's list hasn't changed in the meantime.
- If Make.com fails or the answer is incomplete, nothing is recorded and the owner is told to check Brevo.

## After syncing (manual, in Brevo)

1. Open the unsent draft for that campaign, created by NRR 03.
2. Choose the campaign's list `NRR | … | <campaign> | <segment> | <id>` as the recipients.
3. Review everything, then send or schedule it **yourself**.
