# SMS gateway availability: handover (January 2027)

Migration `20270105120000_nrr_sms_gateway_availability`. It covers SMS campaigns, individual SMS replies and automated SMS follow-ups. Nothing in this change sends a message, changes a Make scenario, changes the phone or turns on automatic sending.

## 1. Root cause

1. **NRR's rule did not fit the phone's heartbeat.**
   - Live SMS needed the phone's own last heartbeat (`last_seen`) to be at most **10 minutes** old.
   - The Samsung SM-S901B reports every **30 minutes**, which is Textbee's default.
   - So a connected, working phone was refused for about two-thirds of every half hour. This is the `stale_heartbeat` block.
2. **Textbee's "Online / Connected" is not a live connection test.**
   - Textbee's dashboard reads the same `lastHeartbeat` NRR reads. It shows "Online" while that heartbeat is less than `max(65, 2 × interval + 5)` minutes old: 65 minutes at a 30-minute interval.
   - "Connected with …" on the device page is the sign-in/API-key link, not connectivity.
   - Textbee has **no real-time probe endpoint**. `GET /gateway/devices/:id` returns the stored state from the last heartbeat. Only the phone can send a heartbeat (`POST …/heartbeat`). Textbee's own hourly job pushes stale phones and raises an offline alert after interval + 15 minutes.
   - So the dashboard and the API agree. They use different windows over the same data.
3. **The three SMS paths used different checks.**
   - Campaigns used NRR 09B pre-send checks, which required connectivity `wifi`/`mobile`. Production reports `unknown`, so campaigns were always refused.
   - Replies and follow-ups used NRR 09C with the 10-minute heartbeat rule.
4. **Production has no recorded pre-send check** (0 rows). NRR 09C results only count when NRR runs the scenario and records the answer. A run started inside Make alone isn't recorded.
5. **The Production phone `6b293bfdb564f338ccd7460f` is not authorised in NRR** (`authorised = false`). Every SMS path refuses it until an owner clicks **Authorise for sending** on SMS Health.

Important: Textbee queues a text to an offline phone for up to 72 hours and re-dispatches it. It does not fail fast. A lax check could therefore deliver a text hours late, in quiet hours, or after the customer replied STOP somewhere else. That is why the rule stays strict about evidence and only widens to match the phone's *reported* interval.

## 2. What changed

### Database

- **`nrr_private.sms_gateway_state(device, now)`** is one classifier with four outcomes:

  | State | Meaning | Examples (`code`) |
  |---|---|---|
  | **ready** | Connected and ready. The only state that sends. | `ok` (may carry `warnings`: battery ≤25%, power saving, confirmed by a forwarded text or delivery report) |
  | **restricted** | Connected, but something stops sending. | `not_authorised`, `paused`, `emergency_shutdown`, `sending_paused`, `gateway_disabled`, `disconnected`, `sms_permission`, `no_delivery_route`, `low_battery` (≤10% and not charging), `failures` (≥5 in the last hour), `unavailable`, `unhealthy` |
  | **offline** | Reported offline, or not seen for longer than Textbee's own offline limit. | `offline` (online false, no network, or open Textbee offline alert), `not_seen` |
  | **unknown** | Not enough trustworthy information. | `no_check`, `stale_check` (older than 10 min), `simulated`, `not_live_check`, `no_heartbeat`, `stale_heartbeat` (overdue but not yet offline), `contradictory`, `incomplete`, `inconsistent` |

- **Evidence windows:**
  - Ready needs evidence within **interval + 15 minutes**, where the interval is the one the phone reports (accepted only for 1–60 minutes and when heartbeats are on).
  - With a 30-minute interval, that is **45 minutes**.
  - Without a usable interval, the old strict **10 minutes** applies. An NRR 09C that hasn't been updated therefore behaves exactly as before.
  - Offline after `max(65, 2 × interval + 5)` minutes, the same as Textbee's dashboard.
  - Between the two, the state is unknown ("heartbeat overdue").
- **Independent evidence**, already recorded by NRR, at no extra cost or polling:
  - a text the phone forwarded (`nrr_inbound_sms`, not simulated);
  - a `sent`/`delivered` report for a live campaign text through that phone.
  
  Either can stand in for a stale heartbeat. Registration, "enabled" and past online status never count on their own.
- **Contradictions are unknown, never ready.** Examples: "online" but silent for more than 65 minutes, or "offline" but seen in the last window.
- **Existing functions now delegate to the classifier:**
  - `presend_state`, used by `nrr_reply_dispatch_begin` and `nrr_followup_dispatch_begin`;
  - `sms_device_available`, used by `nrr_sms_prepare_batch`.
  
  All three paths now give the same answer. SMS emergency shutdown and "sending paused" now also block replies and follow-ups, not only campaigns.
- **`nrr_sms_record_presend`** also stores Textbee's fields in new columns on `nrr_sms_device_checks`:
  - `heartbeat_interval_minutes`, `heartbeat_enabled`, `gateway_enabled`, `sms_permission`;
  - `delivery_mode`, `account_connected`, `provider_offline`, `power_save`;
  - battery, charging and connectivity.
  
  Malformed or out-of-range values are dropped, never guessed. Duplicate request IDs are stored once.
- **Two secret-gated reads** for the server: `nrr_sms_service_gateway_state` and `nrr_service_send_channel`. Anon gets them only because it already had the pre-send recorder, which is true in Production.
- **Unchanged:** authorisation, consent, suppression, quiet hours, daily and plan limits, campaign approvals, duplicate prevention, emergency stops, the 10-minute freshness of the check itself, and the 12-hour NRR 09B monitor. 09B still never authorises a send.

### App

- **Before every SMS** the server reads the state. This covers campaign batches, approved replies and follow-up steps. It runs **NRR 09C once** only if a fresh check could change the answer (`no_check`, `stale_check`, `not_live_check`), and at most once per 5 minutes per server instance.
  - Offline, restricted and contradictory states are not re-checked: they need the phone or an owner.
  - Email sends do no phone check.
  - The database re-checks at send time and is authoritative.
- **SMS Health:**
  - shows **Ready to send?** with the state and reason, the last pre-send check and when the phone was last seen;
  - **Check availability now** runs NRR 09C (not 09B) and reports what it found.
- **Composer:** shows the same state. **Send reply** is enabled when the only problem is a missing or old check, because sending checks first. **Recheck phone** still works.
- **Control Centre:** the device card and SMS line show the same state.
- **`parseNrr09c`** reads the new flat fields, or Textbee's raw device JSON (with or without `{ data: … }`) passed in `health_json`:
  - `lastHeartbeat`, `heartbeatIntervalMinutes`, `heartbeatEnabled`, `enabled`;
  - `batteryInfo`, `networkInfo.networkType` (cellular → mobile), `appStateInfo.hasSendSmsPermission`;
  - `powerInfo.isPowerSaveMode`, `deliveryMode`, `apiKeyRevoked`, `disconnectedAt`, `offlineAlert`.

## 3. Test results (local, simulated providers only)

- **New SQL suite** `scripts/db/nrr-sms-gateway-availability-test.sql`: **57/57**. It covers:
  - healthy fresh telemetry;
  - a 30-minute heartbeat seen 29 and 44 minutes ago (ready), 50 minutes ago (unknown) and 70 minutes ago (offline);
  - no interval reported, heartbeats off, or an implausible interval (strict 10 minutes);
  - a stale heartbeat plus a forwarded text or a delivery report (ready, with a note). Simulated or future-dated evidence is ignored;
  - disconnected: offline, no network, Textbee offline alert, key revoked, no delivery route;
  - SMS permission revoked;
  - disabled: gateway off in the app, paused in NRR, not authorised in NRR;
  - battery: 8% (restricted), 8% charging (ready), 20% with power saving (ready with warnings), impossible readings dropped;
  - provider API unavailable: no check, a check with no time, a check for another phone;
  - unknown or contradictory: online but silent, offline but just seen, no or unreadable heartbeat, simulated, not live, incomplete, stale check;
  - emergency shutdown and sending paused;
  - duplicate 09C answers;
  - secrets and grants.
- **New vitest** `tests/sms-gateway-availability.test.ts`: **15/15**. It covers parsing (flat and raw Textbee), state labels, check once only when useful, no Make run when ready, offline or restricted, provider API failure with the 5-minute throttle, pre-send checks disabled, an unreadable state, a follow-up SMS blocked with nothing sent, a follow-up email with no phone check, and a reply refreshed before `begin` with duplicates preserved.
- **Other gates:**
  - full vitest: 1377 passed, 16 skipped;
  - `tsc` and `eslint` clean; `next build` OK;
  - `verify-migrations.sh`: all suites pass;
  - `rehearse-rollbacks.sh`: the rollback restores the old functions and the replies, SMS and follow-up suites pass on them.
  
  The updated older fixtures (`nrr-sms-foundations`, `nrr-sms-controls`) now record a live 09C-style answer (heartbeat and `simulation_mode: false`).
- **Not tested:** a real Textbee phone, the real Make scenario and any live send. Those are for the controlled retest below.

## 4. Required Make change: NRR 09C only (scenario 9339212)

NRR 09B, 07, 08 and 11S need no change. Make these changes to **NRR 09C** in Make. I have not modified Make.

1. Keep the module that reads the device from Textbee (`GET …/gateway/devices/{{device_id}}`, the one ChatGPT added for pre-send device info). Its API key stays in Make. If it reads the device list instead, filter to `_id = device_id` and use that item as `data.data` below.
2. In the scenario outputs, **add** these fields. Existing outputs stay as they are. Paths assume the HTTP module parsed the response (`data.data.*`); adjust the module number.

   | Output | Type | Mapping |
   |---|---|---|
   | `device_id` | text | the input `device_id` (unchanged) |
   | `check_kind` | text | `pre_send` (unchanged) |
   | `checked_at` | text (ISO) | `{{now}}` formatted ISO 8601 (unchanged) |
   | `simulation_mode` | boolean | **`false`** for the live module path (unchanged; `true` only in the simulated branch) |
   | `last_seen` | text (ISO) | `{{N.data.data.lastHeartbeat}}` |
   | `heartbeat_interval_minutes` | **number** | `{{N.data.data.heartbeatIntervalMinutes}}` |
   | `heartbeat_enabled` | boolean | `{{N.data.data.heartbeatEnabled}}` |
   | `gateway_enabled` | boolean | `{{N.data.data.enabled}}` |
   | `sms_permission` | boolean | `{{N.data.data.appStateInfo.hasSendSmsPermission}}` |
   | `delivery_mode` | text | `{{N.data.data.deliveryMode}}` (`push`, `poll` or `none`) |
   | `battery_percent` | **number** | `{{N.data.data.batteryInfo.percentage}}` |
   | `charging` | boolean | `{{N.data.data.batteryInfo.isCharging}}` |
   | `connectivity` | text | `{{N.data.data.networkInfo.networkType}}` (`cellular` is read as mobile) |
   | `power_save` | boolean | `{{N.data.data.powerInfo.isPowerSaveMode}}` |
   | `provider_offline` | boolean | `true` if `{{N.data.data.offlineAlert}}` exists, otherwise leave empty |
   | `online` / `sending_available` / `health_status` | as now | leave as the scenario computes them today. **Do not** set `online: true` just because the device is enabled or registered. If unsure, leave it empty. |

   An alternative that needs no per-field mapping is to put the whole HTTP response body in `health_json` as text (`{{toString(N.data)}}`). NRR reads Textbee's raw fields from it. Flat fields, where present, win.
3. Leave a field **empty** rather than guessing. NRR treats empty as unknown, and never as healthy.
4. 09C must be run **by NRR**: the reply composer's **Recheck phone**, SMS Health **Check availability now**, or automatically before a text. A run started in Make alone is not recorded and doesn't count.

## 5. Required configuration

**Vercel (Production).** I can't read these values. Check each in the Vercel project settings:

- `NRR_PRESEND_CHECK_ENABLED=true`, `MAKE_API_ZONE`, `MAKE_API_TOKEN`, `NRR_INTEGRATION_DB_SECRET` (needed to run 09C);
- `NRR_SMS_DEVICE_ID=6b293bfdb564f338ccd7460f`;
- for the reply test: `NRR_SMS_ENABLED`, `NRR_SMS_MAKE_ENABLED`, `NRR_SMS_SEND_ENABLED`, `NRR_SMS_REPLIES_ENABLED`, `NRR_MAKE_SMS_SEND_WEBHOOK_URL`;
- for follow-ups: `NRR_FOLLOWUP_DISPATCH_ENABLED`.

**Supabase (Production):**

- the migration is applied (see the commit report); no secrets are added;
- Textbee plan limits are set (50/day, 300/period);
- SMS ingest is on;
- SMS emergency shutdown and pause are off.

Still off, **by design, until the owner decides**:

- device `authorised` (false);
- live SMS replies (`reply_send_config.sms_enabled = false`);
- follow-up dispatch and automatic mode (both false).

## 6. Controlled live retest (owner's internal test contact only)

Run it at a time outside the client's quiet hours. Stop at the first unexpected result.

1. **Owner:** SMS Health → device `6b293bfdb564f338ccd7460f` → **Authorise for sending**. Nothing is sent.
2. **Owner:** open the Textbee app on the phone once, so the heartbeat is fresh. No settings change.
3. SMS Health → **Check availability now**. Expected: one NRR 09C run in Make history, and **Ready to send? Connected and ready** with "Heartbeat every 30 minutes".
   - If it says "Without its heartbeat interval from NRR 09C…", the §4 mapping isn't in place yet.
   - Record the reason shown for any other state.
4. Wait 35 minutes without opening the app, then check again. Expected: still **ready** (seen < 45 minutes). Under the old rule this was refused.
5. Optional negative checks:
   - Turn **SMS emergency shutdown** on. Expected: **Connected, but can't send: SMS emergency shutdown is on**. Turn it off again.
   - Pause the device in NRR. Expected: restricted / paused. Unpause it.
6. **Reply test:**
   - Owner turns on live SMS replies (Control Centre).
   - Send one approved reply in the internal test contact's SMS conversation.
   - Expected: at most one 09C run (only if the check was older than 10 minutes), one NRR 07 send, a delivery update, then the reply captured by NRR 08.
7. **Campaign test:**
   - Use the internal SMS test campaign, restricted to the owner's mobile.
   - Approve it and run one batch.
   - Expected: the same readiness check, then one text.
8. **Follow-up test:**
   - Use an SMS follow-up step for the internal contact only, with dispatch switched on briefly.
   - Run NRR 11S once (manual).
   - Expected: one 09C run at most for the whole run, then one text. Switch dispatch off again afterwards.
9. After each step, check:
   - `nrr_sms_device_checks` (a new `pre_send` row with `heartbeat_interval_minutes = 30`);
   - the dispatch records;
   - that no other contact received anything.

## 7. Remaining limitations and risks

- **No live probe exists.** "Ready" means recently seen within the phone's own heartbeat window, plus Textbee's current view of permission, gateway state, push route and battery. A phone that lost signal 20 minutes ago can still read ready for up to 45 minutes.
  - If that happens, the text is queued by Textbee and delivered when the phone reconnects, possibly late (Textbee keeps it up to 72 hours). It is not lost, but it can't be recalled from NRR.
  - Keep controlled tests and sends outside the edges of quiet hours.
- **The check is as good as NRR 09C's mapping.** Until §4 is done, NRR falls back to the strict 10-minute rule: safe, but it refuses often.
- **Partial Textbee data.** `apiKeyRevoked` and `disconnectedAt` appear in Textbee's device **list**, not always in the single-device response, so `account_connected` may stay unknown. Unknown never blocks on its own, but it doesn't help either.
- **Automatic 09C runs cost Make operations.** There is at most one run per 5 minutes per server instance, and only when an SMS is about to go and the check isn't fresh. The 12-hour NRR 09B monitor is unchanged, and there's no new polling.
- **The old on-demand 09B path** (`src/lib/sms/availability.ts`) is no longer called. It is kept for now with its tests.
- **Rollback:** `supabase/rollbacks/20270105120000_nrr_sms_gateway_availability.rollback.sql` restores the previous rules. The new columns stay.
