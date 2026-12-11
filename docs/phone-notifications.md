# Phone notifications for new customer replies

**Flow:** customer replies → Microsoft 365 → Make NRR 06 → relay → reply captured and routed to a client → push alert to each owner/admin device → tap → Replies & Leads opens that reply.

## How it works
- **Trigger:** a reply that `nrr_capture_inbound_reply` has just stored and routed to a client. The alert runs after the capture response (Next `after()`), so it can never delay, fail or lose a captured reply.
- **Who is alerted:** `nrr_inbound_push_targets` (gated by the capture secret and switch, like the other capture functions) picks active owners/admins who can view that client and haven't turned off "New customer replies". It creates one notification event per person per message (`reply:inbound:<message id>`) and returns their enabled devices.
- **No duplicates:** a reprocessed email, retry or second call returns no devices.
- **No alerts for:** unrouted mail, ordinary inbox mail (no route token), auto-replies, dismissed messages, or replies captured more than 15 minutes earlier. So nothing fires for replies that existed before launch.
- **Delivery:** standard Web Push signed with the VAPID keys (`NEXT_PUBLIC_VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`). The private key stays on the server. `nrr_inbound_push_results` then records the outcomes:
  - delivered: the device's success time is updated;
  - expired: the device is removed;
  - failed: the failure is counted, and the device is turned off after 5 failures in a row.
- **Lock screen:** title "Nexai Revenue Recovery — New Reply"; body "A customer has replied to a campaign for *Client*. Tap to view." No customer name, address or message is shown.
- **Tap:** opens `/replies-leads?inbound=<id>`. That shows the lead once NRR 04 has classified the reply, otherwise the client's captured reply, highlighted. If you're signed out, you sign in first and come straight back to the reply.
- **Settings → Phone Notifications:** enable or disable this device, permission and device status, Send Test Notification, your device list, alert types, and Android and iPhone install steps. The browser's permission prompt appears only when you press Enable.

## Operations
- **Turn alerts off for everyone at once:** switch reply capture off (`scripts/db/deactivate-reply-tracking.sql`). Per device: Settings → Turn off or Remove.
- **Rollback:** run `supabase/rollbacks/20261212120000_nrr_reply_push.rollback.sql`. It removes only the two alert functions and keeps capture, devices and events.
- **Logs:** `[reply-alert]` lines contain counts and status codes only.
