# Authorization matrix

Transcribed from the Lovable build's 23 Supabase migrations. Those migrations
contain 71 `CREATE POLICY` and 19 `DROP POLICY` statements — policies were
repeatedly dropped and rebuilt as holes were found. **This document records the
final effective state**, not the sum of everything ever written.

Why this exists: in the Lovable build, Postgres refused to return another user's
rows regardless of what the application code did. After the port there is no
database-side backstop. A missing `where` clause is a data leak. Every rule
below must be enforced in Nest, and every rule below needs a test.

Legend for the actor column:

| Actor | Meaning |
| --- | --- |
| `anon` | No session. Public booking pages. |
| `self` | The authenticated user, matched on the row's owner column. |
| `admin` | Platform-wide `admin` role in `user_roles`. |
| `owner` | Platform-wide `owner` role in `user_roles`. Superset of admin in practice. |
| `ws:owner` / `ws:admin` / `ws:member` | Per-workspace role from `workspace_members`. |
| `service` | Server-side only. No client can reach it. |

---

## Helper predicates → Nest guards

The four SQL helpers are `SECURITY DEFINER` and were revoked from `anon` and
`authenticated`, so they were only ever callable from inside a policy.

| SQL helper | Replaced by |
| --- | --- |
| `has_role(uid, role)` | `RolesGuard` + `@Roles('owner' \| 'admin' \| ...)` |
| `is_workspace_member(ws, uid)` | `WorkspaceGuard` — membership check |
| `workspace_role_of(ws, uid)` | `WorkspaceGuard` — returns role for `@WorkspaceRoles(...)` |
| `get_my_profile()` | Dropped in the final migration. Plain scoped query. |

Trigger functions that become service-layer logic:

| Trigger | Behaviour to reimplement |
| --- | --- |
| `handle_new_user` | On registration, in one transaction: create `profile` (username lowercased/trimmed, nulled if taken; display_name falls back to `full_name` → `name` → email local-part), create `subscription` (`trial`/`trialing`), grant `member`. Grant `owner`+`admin` if the email matches the platform-owner address. |
| `tg_workspace_add_owner` | On workspace create, insert the creator as a `ws:owner` member, idempotently. |
| `tg_role_requests_user_update_guard` | Non-admins may change **only** `status`, and only `pending` → `cancelled`. Any edit to `user_id`, `requested_role`, `reason`, `decided_by`, `decided_at`, `decision_note` is rejected. |
| `tg_set_updated_at` | Prisma `@updatedAt`. |

---

## Matrix

### profiles

| Op | Actor | Rule |
| --- | --- | --- |
| SELECT | `self` | `id = uid` — own row only, including `phone`. |
| SELECT | `anon`, others | Only via the `public_profiles` projection: `id, username, display_name, avatar_url, persona, timezone` where `username IS NOT NULL`. **`phone` is never exposed.** |
| INSERT | `self` | `id = uid`. In practice done by the registration transaction. |
| UPDATE | `self` | `id = uid`. |
| DELETE | — | No policy. Cascade from user deletion only. |

### user_roles

| Op | Actor | Rule |
| --- | --- | --- |
| SELECT | `self` | `user_id = uid`. |
| INSERT/UPDATE/DELETE | `service` | No client policy existed. Role changes happen only through the approved role-request flow or owner tooling. |

### subscriptions

| Op | Actor | Rule |
| --- | --- | --- |
| SELECT | `self` | `user_id = uid`. |
| INSERT/UPDATE/DELETE | `service` | No client policy. Billing writes are server-side only. |

### schedules

| Op | Actor | Rule |
| --- | --- | --- |
| SELECT / INSERT / UPDATE / DELETE | `self` | `user_id = uid` on all four. |

> `confidential` is **not** an access-control boundary. The original policy read
> `uid = user_id AND (NOT confidential OR has_role(...) OR uid = user_id)` — the
> final disjunct makes the parenthetical always true, so the flag never
> restricted anything. It was simplified away in a later migration. Treat it as
> a UI hint unless you intend to give it real meaning.

### followups

| Op | Actor | Rule |
| --- | --- | --- |
| ALL | `self` | `user_id = uid`. |

### booking_requests

| Op | Actor | Rule |
| --- | --- | --- |
| SELECT / UPDATE / DELETE | `self` (host) | `host_id = uid`. |
| INSERT | `anon` | Host must exist **and have a non-null username**; `guest_name` length 1–120; `guest_email` length 3–200 and contains `@`. Validate all four in the DTO. |

### role_requests

| Op | Actor | Rule |
| --- | --- | --- |
| SELECT | `self` or `admin` | `user_id = uid OR admin`. |
| INSERT | `self` | `user_id = uid`. |
| UPDATE | `self` | Only while `status = 'pending'`, only to `cancelled`, and only the `status` column (see trigger guard above). |
| UPDATE | `admin` | Unrestricted. |

### workspaces

| Op | Actor | Rule |
| --- | --- | --- |
| SELECT | `ws:member` | `owner_id = uid OR is_member(id, uid)`. |
| INSERT | authenticated | `owner_id = uid` — cannot create a workspace owned by someone else. |
| UPDATE / DELETE | `ws:owner` | `owner_id = uid`. Note: the **workspace's `owner_id` column**, not the member role. |

### workspace_members

| Op | Actor | Rule |
| --- | --- | --- |
| SELECT | `ws:member` | `user_id = uid OR is_member(workspace_id, uid)`. |
| INSERT | `ws:owner`, `ws:admin` | Admins may not grant `owner`; only a `ws:owner` may. |
| UPDATE | `ws:owner`, `ws:admin` | Target row must **not** be the workspace's `owner_id` row. Only `ws:owner` may write the `owner` role; `ws:admin` may only write `admin` or `member`. |
| DELETE | `ws:owner`, `ws:admin`, or the member themselves | Self-removal is always allowed. |

> The final UPDATE policy applies `NOT EXISTS (workspace owner's row)` to the
> owner path as well as the admin path, so **not even the workspace owner can
> update the owner membership row**. This looks like an oversight from four
> successive tightening passes rather than a deliberate rule. Flagged — see
> Decisions below.

### workspace_invites

| Op | Actor | Rule |
| --- | --- | --- |
| SELECT | `ws:owner`, `ws:admin` | |
| INSERT | `ws:owner`, `ws:admin` | `invited_by = uid`, and only `ws:owner` may invite at `owner` role. |
| UPDATE | `ws:owner`, `ws:admin` | Only `ws:owner` may set role to `owner`. |
| DELETE | — | No policy. |

### event_types

| Op | Actor | Rule |
| --- | --- | --- |
| SELECT | `anon` | `is_active = true AND is_hidden = false`. |
| ALL | `self` (owner) | `owner_id = uid`. |

### event_questions

| Op | Actor | Rule |
| --- | --- | --- |
| SELECT | `anon` | Parent event type is active and not hidden. |
| ALL | `self` (owner) | `owner_id = uid`. |

### availability_schedules / availability_rules

| Op | Actor | Rule |
| --- | --- | --- |
| SELECT | `anon` | Only if the owner has **at least one** active, non-hidden event type. |
| ALL | `self` (owner) | `owner_id = uid`. |

### date_overrides

| Op | Actor | Rule |
| --- | --- | --- |
| SELECT | `anon` | `the_date >= today (UTC)` **and** owner has an active, non-hidden event type. Past overrides are never exposed. |
| ALL | `self` (owner) | `owner_id = uid`. |

### bookings

| Op | Actor | Rule |
| --- | --- | --- |
| SELECT / UPDATE / DELETE | `self` (host) | `host_id = uid`. |
| INSERT | `anon` | Target event type must be active, non-hidden, and its `owner_id` must equal the submitted `host_id`. |

> **No policy grants the invitee read access to their own booking.** The
> `/bookings/{token}` view and cancel/reschedule flows therefore had no
> RLS-legal path and only worked server-side. In the port, `cancel_token`
> becomes an explicit unguarded-but-token-scoped route: look the booking up
> **by token alone**, never by an id supplied alongside it.

### booking_answers

| Op | Actor | Rule |
| --- | --- | --- |
| SELECT | `self` (host) | Via parent booking's `host_id`. |
| INSERT | `anon` | Parent booking's event type must be active and non-hidden. |

### platform_settings (single row, `id = 1`)

| Op | Actor | Rule |
| --- | --- | --- |
| SELECT | everyone incl. `anon` | Maintenance mode and broadcast must be readable while logged out. |
| UPDATE | `owner` | |

### feature_flags

| Op | Actor | Rule |
| --- | --- | --- |
| SELECT | `owner` | Tightened in the final migration — was previously readable by any signed-in user. |
| ALL | `owner` | |

### announcements

| Op | Actor | Rule |
| --- | --- | --- |
| SELECT | authenticated | `active = true AND (ends_at IS NULL OR ends_at > now())`. |
| ALL | `owner` | |

### owner_audit_log

| Op | Actor | Rule |
| --- | --- | --- |
| SELECT | `owner` | |
| INSERT | `service` | Written by the server on privileged actions. Never client-writable. |

---

## Decisions needed

Three places where the source is broken or self-contradictory, so a faithful
port has to choose. Current intent is marked; all three are cheap to flip.

1. **`public_profiles` is unreachable by `anon` in the final schema.** The view
   is `security_invoker = true`, which applies the *caller's* RLS to the base
   table — but the last migration dropped the `anon` row policy that made that
   work. As written, an anonymous visitor gets zero rows, which breaks
   `/book/{username}`. **Porting as intended, not as written**: public profile
   lookup by username returns the six safe columns.

2. **Nobody can update the workspace owner's membership row.** Reads like an
   oversight from repeated tightening. **Porting as intended**: a `ws:owner`
   may update the owner row; `ws:admin` may not.

   *Resolved in `WorkspacesService.updateMemberRole`.* Worth recording that the
   permitted half turned out to be cosmetic: `WorkspaceGuard` derives the
   effective role from the `owner_id` column, so demoting the owner's membership
   row does not remove their access. Only the prohibition on `ws:admin` has teeth,
   and that is the half enforced with a test.

3. **Platform-owner bootstrap was a hardcoded email** in `handle_new_user`
   (`youbox1media@gmail.com`). **Porting as config**: a `PLATFORM_OWNER_EMAIL`
   env var, so it isn't baked into a migration.

## Follow-ups: the original never saved them

The Lovable schedule detail page drafted a check-in, rendered it, offered quick
replies, showed Laterr's response — and wrote none of it. Nothing on that page
touched the `followups` table, even though it has `message`, `quick_replies`,
`user_reply` and `ai_reply` columns for exactly this.

The port persists the whole exchange, which is what makes the AI tools and the UI
agree: `list_followups` and `reply_to_followup` read and write the same rows the
detail page does. `ai_reply` was additionally dead on the API side — nothing
supplied it — so `ReplyFollowupDto` now accepts it, written only when present so
the tool path does not blank a stored reply.

## Routes not ported

Two owner-console functions from the original have no equivalent, both for the
same reason — there is no email delivery in this build:

- `generateImpersonateLink` minted a Supabase magic link for an arbitrary
  address. Reimplementing it means issuing a bearer credential for someone
  else's account with nowhere safe to deliver it. Revisit with Mailjet.
- `inviteOwner` emailed a hardcoded address to bootstrap the owner account.
  `PLATFORM_OWNER_EMAIL` does that at registration, so the route is redundant.

`forceSignOut` *was* ported and is now exact rather than approximate: owning auth
means it revokes every refresh token for the user directly. The outstanding
access token stays valid for its remaining lifetime, the same window Supabase's
global sign-out left open.

## The AI tools inherit authorization; they do not re-implement it

`AiToolsService.build(actorId)` closes over the acting user and calls the same
domain services the REST routes call. No tool takes a user id, so the model has
no parameter through which to name another account — not even by hallucinating
one. Ownership is enforced once, in the services.

The source did the reverse: it handed the tools a Supabase client and let RLS
scope the queries, and **11 of the 30 tools passed no owner filter at all**
(`get_schedule`, `update_schedule`, `delete_schedule`, `search_schedules`,
`list_upcoming`, `set_schedule_status`, `list_followups`, `mark_followup_sent`,
`create_followup`, `update_event_type`, `add_date_override`).

`invite_to_workspace` is the one tool that needed a per-resource check with no
HTTP request to hang a guard off. It calls
`WorkspacesService.requireManagerContext`, which reproduces `WorkspaceGuard` —
including the 404-for-non-members rule — rather than re-deriving the rule inline.

### Source tools that could not have worked

Written against a stale schema. Corrected in the port, and each correction is
pinned by a test in `ai-tools.service.spec.ts`:

| Tool | Source wrote | Reality |
|---|---|---|
| `create_schedule` | `logistics` for flight/delivery/logistics | not a `schedule_category` value |
| `set_schedule_status` | `completed` | the value is `done` |
| `list_upcoming` | `logistics` in its filter enum | same |
| `create_event_type`, `update_event_type` | `buffer_before_minutes` | columns are `buffer_before_min` / `buffer_after_min` |
| `create_followup`, `list_followups`, `mark_followup_sent` | `channel`, `send_at`, `status` | none are columns on `followups` |
| `list_workspaces`, `create_workspace` | `type` | the column is `kind` |
| `list_booking_requests` | `requester_name`, `requester_email`, `proposed_time` | `guest_name`, `guest_email`, `preferred_at` |
| `request_role` | `moderator` | not an `app_role` value |
| `update_profile` | `other`, and no `individual` | `individual` is the default persona |

`mark_followup_sent` had no possible meaning against the real table, so it is
`reply_to_followup` — the operation the schema and the UI actually have.

`web_search` scraped DuckDuckGo's HTML and `fetch_url` used a hand-rolled SSRF
allowlist that checked the hostname **without resolving it**, so a public name
pointing at `127.0.0.1` passed. Both are replaced by Anthropic's server-side
`web_search_20260209` / `web_fetch_20260209`.

## Uploads: the signature is the boundary

There was no upload path in the original — `avatar_url` was a column it only ever
read — so this is new work rather than a port, per the brief's "for image upload,
use cloudflare".

The browser PUTs straight to R2, so the API never sees the bytes and the signed
URL has to carry every constraint. Three properties, each pinned by a test in
`uploads.service.spec.ts`:

- **The key is server-built** and includes the caller's user id, so a URL cannot
  be pointed at another user's object. No request field influences the prefix.
- **`content-type` and `content-length` are in `X-Amz-SignedHeaders`.** They are
  not there by default: the presigner signs only `host` plus what it cannot hoist
  into the query string, which left the content type unsigned — a holder of the
  URL could have uploaded `text/html` at the declared length, and anything served
  from the bucket's domain would execute it. `signableHeaders` fixes it.
- **The URL expires** (5 minutes), so a leaked one is not a standing write grant.

SVG is rejected despite being an image: it can carry script and would be served
from the same origin as every other avatar. The picker's `accept` list and the
server's allowlist are asserted to match.

Deletion of a replaced avatar checks that the key sits under the caller's own
prefix before issuing the delete, so even a tampered `avatar_url` row cannot
reach another user's object — and a storage failure is logged, never fatal,
because the profile row is the source of truth.

One operational note that is not a security property: the SDK attaches
`x-amz-checksum-crc32` to presigned PUTs by default, computed over the empty body
it holds at signing time. R2 then rejects the real upload for not matching.
`requestChecksumCalculation: 'WHEN_REQUIRED'` suppresses it.

## Privileged reads are checked twice

`RolesGuard` reads roles from the access token, so a revoked platform role stays
effective for up to 15 minutes. That trade is acceptable on ordinary routes and
not on the admin and owner consoles, which therefore gate twice: the token check
on the controller, then `PlatformRoleService` re-reading `user_roles` inside every
service method. This is also what the original did — `assertAdmin` / `assertOwner`
hit the table on each call. A test deletes an admin's role by SQL and asserts the
very next request with the still-valid token is refused.

## Test obligation

Every row above becomes an e2e test asserting both directions — the permitted
actor succeeds *and* an adjacent actor gets 403/404. "Adjacent" means a second
seeded user, not an anonymous one: the failure mode that matters is user A
reading user B's data, and an anon-only test will not catch a query that
scopes to "any authenticated user".
