# Identity provider (Authentik) — crash course

> [!NOTE]
> This is the **plain-language introduction**. Once the concepts make sense, use:
> - [`tenancy.md`](./tenancy.md) — the operator runbook: exact resolution rules, how to test, how to inspect data
> - [`docs/setup.md`](../setup.md) "Authentik" + "Phase 1b" — the click-by-click wiring
> - [`docs/PLANNING_TENANCY.md`](../PLANNING_TENANCY.md) — the phase plan

## The one-paragraph version

Today the app is protected by a single shared nginx password (Basic Auth). It can't tell
people apart. **Authentik** is a separate program that manages **real user accounts** and
**groups**. We put it in front of the app, like a doorman. Every request has to get past the
doorman first. If you're not logged in, you get sent to Authentik's login page. Once you're
logged in, the doorman adds a name tag to each request before passing it on: *"this is alice,
she's in group tenant-revamp"*. The app reads the name tag and works out **which organisation
(tenant)** you belong to and **what role** you have. The app never sees passwords and never runs
its own login.

## The cast

| Piece | What it is, simply | Where it lives |
|---|---|---|
| **Authentik** | The user database and login screen. You create users and groups here. | `authentik-server` + `authentik-worker` containers, with their own Postgres + Redis (`docker-compose.yml`) |
| **Outpost** | The part of Authentik that answers the doorman's question *"is this person logged in, and who are they?"* We use the **embedded** outpost, which is built into `authentik-server`, so there's nothing extra to run. | `http://authentik-server:9000/outpost.goauthentik.io/…` |
| **Proxy Provider** | A setting inside Authentik that says *"protect this app using forward-auth"*. Without it the outpost doesn't know our app exists. | Configured in the Authentik admin UI |
| **Reverse proxy** (nginx in dev, Traefik in prod) | The doorman. Before passing each request to the app, it asks the outpost about it, then adds the name-tag headers. | [`config/nginx/mediator.authentik.conf`](../../config/nginx/mediator.authentik.conf), [`docker-compose.prod.authentik.yaml`](../../docker-compose.prod.authentik.yaml) |
| **The app (backend)** | Reads the name tag and turns it into `{ user, tenant, role }` | [`backend/lib/identity.ts`](../../backend/lib/identity.ts) |
| **Organisationen page** | Organisations, their sites, and which Authentik group belongs to each | *Administration → Organisationen verwalten* (seeded from `TENANT_GROUP_MAP`) |

## What happens on one request

```
 Browser                nginx / Traefik              Authentik outpost            Mediator backend
    │   GET /items           │                              │                              │
    │───────────────────────▶│  "is this cookie logged in?" │                              │
    │                        │─────────────────────────────▶│                              │
    │                        │                              │                              │
    │      ┌─ NOT logged in: 401 ──────────────────────────│                              │
    │◀─────┘  redirect to Authentik login page             │                              │
    │   (user logs in, gets a cookie, browser retries)       │                              │
    │                        │                              │                              │
    │                        │◀── 200 + X-authentik-username: alice                         │
    │                        │          X-authentik-groups: tenant-revamp                   │
    │                        │                              │                              │
    │                        │  forward request WITH those two headers (client copies       │
    │                        │  are overwritten)                                            │
    │                        │─────────────────────────────────────────────────────────────▶│
    │                        │                              │   resolveIdentity(headers)    │
    │                        │                              │   → { username: alice,        │
    │                        │                              │       tenant: revamp,         │
    │                        │                              │       role: normal }          │
    │◀───────────────────────│◀─────────────────────────────────────────────────────────────│
```

This setup is called **forward-auth**: the proxy forwards the "who is this?" question to
Authentik before letting the request through.

## Users, groups, tenants, roles

Authentik only knows about **users** and **groups**. *Organisation* (tenant) and *role* are ideas
that exist only in our app. Each organisation in the app is **linked to an Authentik group by its
name**:

| You put a user in this Authentik group… | …and the app treats them as |
|---|---|
| `tenant-revamp` | tenant `revamp`, role **normal** (an ordinary worker) |
| `tenant-revamp-admin` (the tenant's `superGroup`) | tenant `revamp`, role **super** (the tenant's admin). Enough on its own, the user group isn't needed too |
| `mediator-admin` (the `platformAdminGroup`) | role **platform-admin** (looks after every tenant) |
| `mediator-viewer` (the `viewerGroup`) | role **viewer**: a customer who only sees the item list and the customer item page of items in stock (no storage, serial numbers or staff names; request by mail to the org's contact address). Wins over every other group |
| none of the above | the `defaultTenant` from the map, if one is set |

**To add an organisation:**

1. In Authentik, create a group (e.g. `tenant-zurichrepair`) and put the org's users in it.
2. In the app, go to *Administration → Organisationen verwalten*. Create the org (ID, name) and
   enter that group name. Optionally add a contact email (for orders) and its sites (warehouse
   locations with floors).

It's live immediately, with no restart. The org's users get their org on their next request.

**To add the shared customer login:**

1. In Authentik, create the user (e.g. `kunde`) and put it in the group `mediator-viewer` **only**
   (create the group if it isn't there yet).
2. Log in as that user in a private window: only the item list, no navigation.

A user in *no* group is not a customer: with a `defaultTenant` set, they are a full operator.
Since the login is shared, block changing its password in Authentik.

**What lives where:**

- **Authentik:** users, passwords, group membership.
- **App (Organisationen page):** the org, its name, contact, sites, and which Authentik group
  belongs to it.
- **`.env`:** only the platform-admin group (`platformAdminGroup`, kept out of the UI so you can't
  lock yourself out) and the `defaultTenant` for requests without a login.

`TENANT_GROUP_MAP` in `.env` is now only the **starting point**: on first start its orgs are copied
into the app, and later edits in the page win. The full map still works on its own for a deployment
without the page, e.g. a fresh local test:

```bash
TENANT_GROUP_MAP='{"platformAdminGroup":"mediator-admin","tenants":[{"id":"revamp","label":"revamp-it","group":"tenant-revamp","superGroup":"tenant-revamp-admin"}],"defaultTenant":"revamp"}'
```

## Setup, in order

Each step ends with a check (✔). Don't start a step until the previous check passes. Do the local
run first: it's the same setup with the same clicks, minus DNS and certificates.

### Part A — try it locally (nginx)

1. **Configure.** In `.env`, set `AUTHENTIK_SECRET_KEY` (`openssl rand -base64 60`),
   `AUTHENTIK_PG_PASSWORD`, `AUTHENTIK_BOOTSTRAP_PASSWORD`, `TENANT_GROUP_MAP` (as above), and
   `INTAKE_TOKEN` if you use the intake station.
   Pick the final `AUTHENTIK_PG_PASSWORD` now. Changing it later needs an extra step (see
   *When something's off*).
2. **Start with the Authentik override:**
   `docker compose -f docker-compose.yml -f docker-compose.authentik.yml up -d --build`
   ✔ `docker compose ps` shows everything healthy. Authentik takes 1–2 minutes, and nginx waits
   for it.
3. **Already done for you (blueprints).** `docker-compose.authentik.yml` mounts
   [`config/authentik/blueprints/`](../../config/authentik/blueprints/) into Authentik, which applies it on
   every start: the groups (`mediator-admin`, `tenant-revamp`, `tenant-revamp-admin`), the Proxy Provider and
   `mediator` application, the embedded outpost's `authentik_host`, and two test logins — **`dev-admin`**
   (platform admin) and **`dev-worker`** (ordinary worker), password `AUTHENTIK_DEV_PASSWORD`, else
   `AUTHENTIK_BOOTSTRAP_PASSWORD`. Hosts follow `PUBLIC_HOSTNAME`/`AUTHENTIK_PORT`.
   ✔ *Admin → System → Blueprints* lists "Mediator - forward-auth application" and "Mediator - local test
   users" as **successful**. Then skip to step 7. Steps 4–6 below are what the blueprint does, kept for a
   setup without it (e.g. a server, where `dev-users.yaml` must never be mounted).

   To log in to Authentik itself: `http://localhost:9000/if/admin/` as `akadmin`, bootstrap password.
4. **Tell the outpost where the login page is.** Go to *Applications → Outposts → authentik
   Embedded Outpost → edit*, and under *Advanced settings* set
   `authentik_host: http://localhost:9000/`.
5. **Create the Proxy Provider.** Go to *Applications → Providers → Create → Proxy Provider* and:
   - set the mode to **Forward auth (single application)**
   - set *External host* to `https://localhost`
   - leave the authorization flow at its default

   Then go to *Applications → Create* (name it `mediator`) and link the provider. Finally, edit the
   **embedded outpost** again and add the `mediator` application to it.
6. **Create groups and users.** Create the groups `mediator-admin` and `tenant-revamp` (and
   optionally `tenant-revamp-admin`). Create a user, set a password, and add them to
   `tenant-revamp`.
7. **Log in to the app.** Open `https://localhost` in a private window and accept the self-signed
   certificate.
   ✔ You're redirected to the Authentik login page. After logging in, you land in the app.
8. **Check who the app thinks you are:** open `https://localhost/api/whoami`.
   ✔ It shows your username, `"tenant": "revamp"` and `"role": "normal"`.
9. **Spoof test:** run `curl -sk -H 'X-authentik-username: attacker' https://localhost/api/whoami`.
   ✔ You get a redirect to the login page, never `attacker`.
10. **Direct-access test:** run `docker exec mediator curl -s localhost:8080/api/whoami`.
    ✔ `401 Unauthorized`. That's `AUTH_REQUIRED` refusing a request that didn't come through the
    login.

To go back to Basic Auth, start without the override file:
`docker compose up -d`.

### Part B — put it in the cloud (host Traefik)

Same clicks as Part A, but with real domains and HTTPS. The prod setup lives in
[`docker-compose.prod.authentik.yaml`](../../docker-compose.prod.authentik.yaml), an opt-in
addition to `docker-compose.prod.yaml`.

1. **DNS:** point two names at the VM, one for the app and one for the login page (for example
   `erfassung.example.org` and `auth.example.org`). Without them, the defaults are
   `erfassung.<VM_IP>.nip.io` and `auth.<VM_IP>.nip.io`.
2. **Host `.env`:** everything from Part A step 1, plus:
   ```bash
   AUTHENTIK_ENABLED=true                 # the deploy workflow adds the Authentik override from now on
   MEDIATOR_DOMAIN=erfassung.example.org
   AUTHENTIK_DOMAIN=auth.example.org
   ADMIN_SECRET=<long random>            # emergency key, only usable from inside the server
   INTAKE_TOKEN=<long random>            # required: intake requests are rejected without it
   ```
   Use strong values for `AUTHENTIK_PG_PASSWORD` and `AUTHENTIK_BOOTSTRAP_PASSWORD`. Unlike
   locally, these are protecting something real.
3. **Start:**
   `docker compose -f docker-compose.prod.yaml -f docker-compose.prod.authentik.yaml up -d`
   ✔ `https://auth.example.org/if/admin/` shows the Authentik login.
4. **Repeat Part A steps 3–6**, with two differences:
   - the outpost's `authentik_host` is `https://auth.example.org/`
   - the provider's *External host* is `https://erfassung.example.org`
5. **Repeat the checks from Part A steps 7–9** against `https://erfassung.example.org`.
6. **Change the `akadmin` password** in Authentik. Better still, create your own admin user, put
   it in Authentik's `authentik Admins` group, and deactivate `akadmin`.

## The login page (branding)

The Authentik login comes right after the landing page (next section), so it carries the same
brand. It is branded by configuration, not by a page in the app.

- **What it sets** ([`branding.yaml`](../../config/authentik/blueprints/branding.yaml)): on the
  default brand the tab title, logo, favicon, German as default language and the login flow; plus
  its own login flow `mediator-login` ("Willkommen bei …", dark background) that reuses
  Authentik's default login steps (username, password, MFA). It is a separate flow because
  Authentik resets its own default flow on upgrades.
- **Assets:** `branding/authentik/` (`logo.svg`, `favicon.svg`, `background.svg`) in the
  installation's branch of **erfassung-configs**, not in this repo. On the host they sit in
  `./branding/authentik` next to the compose files, served at `/media/public/branding/…`. The logo
  sits on the dark background, so it needs light colours. Swapping a file needs no restart.
- **Title:** `MEDIATOR_BRAND_TITLE` in `.env` (default `revamp-IT`), used for the tab title and
  the welcome line.
- **Locally:** applied automatically by `docker-compose.authentik.yml`; copy or link an
  installation's `branding/` folder from erfassung-configs to `./branding` (gitignored) to see its images.
  ✔ *Admin → System → Blueprints* lists "Mediator - login branding" as **successful**; a private
  window on `https://localhost` shows the branded login.
- **On the server:** the deploy workflow copies `branding.yaml` to
  `config/authentik/prod-blueprints/` on the host (only this blueprint: the server's provider was set
  up by hand). The images come from the installation's branch of erfassung-configs into
  `./branding/authentik`; the workflow does not ship them. The deploy only restarts `mediator`, so
  **once**, after the first deploy with this change, recreate Authentik to pick up the mounts:
  `docker compose -f docker-compose.prod.yaml -f docker-compose.prod.authentik.yaml up -d authentik-server authentik-worker`.
  After that, later changes to the files are picked up without a restart.
- **Overrides by hand:** the blueprint re-applies the brand fields whenever the file changes, so
  change the look in the files, not in the Authentik admin UI.

### The landing page (before the login)

Anyone who isn't logged in first sees a landing page (project description, footer), at whatever
URL they opened. Its **Anmelden** button starts the login and brings them back to that URL
afterwards. One domain, no extra host.

- **The page:** `branding/landing.html` in the installation's branch of **erfassung-configs**,
  mounted at `BRANDING_DIR` (`./branding` next to the compose files → `/srv/branding`). Without one
  the backend serves the neutral [`frontend/public/landing/default.html`](../../frontend/public/landing/default.html)
  (just a sign-in button). Each page is one self-contained file (inline CSS, logo, script), served
  by the backend at `/landing`. It is public: never put internal data in it.
- **How it's shown:** the proxy swaps it in when the login check fails on a page route. The
  status stays 401 and the URL stays the same. `/api/` is unchanged: it still redirects straight
  to the login.
  - nginx: `error_page 401 /landing;` in `location /`, plus a public `location = /landing` that
    blanks the identity headers.
  - Traefik: the `ak-landing` errors middleware (401 → `/landing`) on the page router. That router
    asks the outpost's **nginx** endpoint (`ak-auth-page`), because the Traefik endpoint answers
    with a redirect, which can't be told apart from the app's own redirects. `/api/` has its own
    router with the old `ak-auth`, `/landing` its own with only `ak-strip`.
- ✔ In a private window, open `https://<host>/items`: the landing page shows, the address bar
  still says `/items`. *Anmelden* → login → you land on `/items`.
- **Abmelden ends on the landing page.** The outpost's `sign_out` runs the provider's invalidation
  flow. The default one is empty: it leaves you on Authentik's pages, still logged in there, so the
  next *Anmelden* skips the password. The dev blueprint
  ([`mediator.yaml`](../../config/authentik/blueprints/mediator.yaml)) uses its own
  `mediator-logout` flow instead: a *User Logout* stage, then a *Redirect* stage (static, to
  `MEDIATOR_EXTERNAL_URL/`). **Prod:** only `branding.yaml` is deployed, so set this by hand once:
  create that flow (designation *Invalidation*, authentication *none*) with the two stages, and pick
  it as the mediator provider's *Invalidation flow*.
- ✔ Log in, then *Abmelden*: you're back on the landing page, and *Anmelden* asks for the password.

## Guest access for customers (mini-game)

Installations that let customers browse without an account (zuerich.repair) put a "Ersatzteile
ansehen" button on the landing page. The visitor drags a laptop part into the matching slot; the
browser also solves a small proof of work meanwhile. The app then hands out a 2-minute token, and
Authentik's `mediator-guest` flow ([`guest.yaml`](../../config/authentik/blueprints/guest.yaml))
checks it and logs the visitor in as the shared read-only user `gast` (group `mediator-viewer`).
Code and reasoning: [`backend/lib/guest-access.ts`](../../backend/lib/guest-access.ts), ui changelog #1122.

Setup:
1. One random secret, e.g. `openssl rand -hex 32`, in `.env` as `GUEST_ACCESS_SECRET`.
2. App: `GUEST_ACCESS_SECRET` and `GUEST_LOGIN_URL=https://<authentik host>/if/flow/mediator-guest/`.
   Optional `GUEST_POW_BITS` (default 16; +1 doubles the visitor's wait).
3. Both Authentik containers: `MEDIATOR_GUEST_SECRET` (same value), `MEDIATOR_EXTERNAL_URL`, and
   `guest.yaml` among the mounted blueprints. Optional `MEDIATOR_GUEST_USER` (default `gast`).
4. Proxy: `/api/public/guest/` without forward-auth, identity headers stripped, rate-limited
   (`location ^~ /api/public/guest/` in nginx, router `erfassung-guest` in Traefik).
5. Landing page: `<div id="guest-access" data-label="Ersatzteile ansehen"></div>` and
   `<script src="/api/public/guest/game.js" defer></script>`; colour via `--guest-accent`.

Without the secret every `/api/public/guest/` route answers 404.

- ✔ Private window, `/items` → landing page → button → drag the part → you're on `/items` as `gast`.
- ✔ `https://<authentik host>/if/flow/mediator-guest/?token=x.y` says the guest access expired.

## The one security rule

The app **trusts the name-tag headers completely**. That's safe only if users can never set those
headers themselves, and three things guarantee it:

- **nginx** sets the headers only from the outpost's answer. On the two routes that skip the
  login (the machine route `/api/intake/`, the public stats path `/api/public/stats` and the public
  landing page `/landing`), it blanks them.
- **Traefik** first deletes any client copies (the `ak-strip` middleware, on every router
  including `/landing`), then runs the login check (`ak-auth` / `ak-auth-page`). The order matters: Traefik only overwrites headers the outpost actually
  returns.
- **The app** (`AUTH_REQUIRED=true`) refuses data requests that arrive with no identity at all,
  in case something ever reaches port 8080 directly.

Never publish the backend's port 8080, and never "simplify" those header lines away. If you do,
anyone can claim to be anyone with a single curl command.

## Admin access and user info

- **Admin panel:** members of the `mediator-admin` group (role *platform-admin*) see the
  *Administration* link and get straight in. Everyone else doesn't see the link, and calling an
  admin API returns *403 Forbidden*.
- **Emergency key (`ADMIN_SECRET`):** with Authentik on, `/api/admin/` goes through the login like
  everything else, so the password alone gets nobody in from outside. If Authentik is down, use it
  from the server itself:
  ```bash
  docker exec mediator curl -s -H "Authorization: Bearer $ADMIN_SECRET" localhost:8080/api/admin/config
  ```
- **Who did what:** when logged in, the app records the login name for every action (event log,
  prints, reviews, stubs, marks). Names typed into the browser are ignored. Click the name
  in the top-right corner to see your account, organisation and role, and to log out.
- **Without Authentik** (Basic Auth): unchanged. The name is typed in, and the admin page asks for
  the password.

## What it does — and doesn't do — yet

| Works today | Not yet (later phases) |
|---|---|
| Every request gets an identity (`/api/whoami` shows it) | Users **still see every tenant's data**. Nothing is filtered by tenant (Phase 3). |
| Every action is recorded under the real login name | Nobody is blocked from editing another tenant's items (Phase 3) |
| Admin panel by role (`mediator-admin`) | Tenant admins (*super*) have no extra powers yet; what they may do is still to be defined |
| New items and boxes are stamped with the creator's `TenantId` | Tenant/user management inside the app (Phase 4) |

So for now, logging in tells the app **who you are** and whether you're an admin, but doesn't yet
limit **which items you can see**.

## When something's off

| Symptom | Likely cause |
|---|---|
| `whoami` → `authenticated: false` behind the proxy | The proxy isn't forwarding the headers. Check the `auth_request_set` / `proxy_set_header` lines (nginx) or `authResponseHeaders` (Traefik). |
| `authenticated: true` but `tenant: null` | None of the user's groups is in the map, and there's no `defaultTenant`. Group names must match **exactly**. |
| `role: null` | The user is logged in, but no tenant was resolved (see the row above) |
| You're always redirected to the login page, even after logging in | *External host* in the Proxy Provider doesn't match the URL in the browser, so the cookie is set for the wrong domain |
| nginx 500 on every page | nginx can't reach `authentik-server:9000`. Is the container up and on the same Docker network? It also happens for about a minute after Authentik restarts. |
| `authentik-server` never gets healthy; its log says `password authentication failed for user "authentik"` | `AUTHENTIK_PG_PASSWORD` was changed in `.env` after the first start. Postgres only takes the password when it creates its data. Fix without losing your Authentik setup: `docker exec authentik-postgresql sh -c 'printf "%s\n" "ALTER USER CURRENT_USER PASSWORD :'"'"'pw'"'"';" \| psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v pw="$POSTGRES_PASSWORD"'`, then `docker restart authentik-server authentik-worker` |
| After logging in at Authentik you're bounced to `localhost:9000` or a wrong host | The embedded outpost's `authentik_host` isn't set to the browser-reachable login URL |
| `401 Unauthorized` (JSON) instead of a login redirect | The request reached the app without passing the proxy login. Check that you're using the proxy URL, and in prod that `AUTHENTIK_ENABLED=true` is in the host `.env` |
| The intake station gets 401 | `INTAKE_TOKEN` isn't set on the server, or the station sends a different one |
| An admin sees "Kein Zugriff" on the admin page | Their Authentik user isn't in the `platformAdminGroup` (default `mediator-admin`) |
| A logged-in user has `tenant: null` | Their group isn't linked to any **active** org on the Organisationen page (names must match exactly), and there's no `defaultTenant` |
| My old marks are gone after switching to Authentik | Marks are stored per username. Old ones are under the name typed before; rename them in `user_item_marks` if the login name differs |
| Login page still shows the authentik logo and "Welcome to authentik!" | The branding blueprint isn't applied. Check *System → Blueprints* for "Mediator - login branding". On the server: was Authentik recreated once after the deploy (see *The login page*)? |
| Blueprint "Mediator - login branding" fails with "Only a single brand can be set as default" | Someone made a different brand the default. Edit that brand by hand instead, or make `authentik-default` the default again |
| Broken logo image on the login page | The asset mount is missing: `docker exec authentik-server ls /media/public/branding` should list the three SVGs |
| Not logged in, but you get the Authentik login straight away instead of the landing page | Page routes still use the old setup: nginx `error_page 401` must point at `/landing`; on Traefik the page router needs `ak-landing` + `ak-auth-page` (only `/api/` uses `ak-auth`) |
| Every page shows "configuration error" (500) on Traefik | `ak-auth-page` reached the nginx endpoint without `X-Original-URI`. The `ak-orig-uri` middleware must come first in the chain |
| After *Anmelden* you land on `/` instead of the page you opened | JavaScript is off or blocked on the landing page (it adds `rd=<URL>` to the login link) |
| You changed the map and nothing happened | The map is read once and cached. Restart the app. |
