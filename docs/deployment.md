# Iarsma — Deployment Guide

Operator-facing deployment instructions for Iarsma. The architectural rationale lives in `project-brief.md` (Deployment Models section); this document is the *how*, with concrete commands.

The webmail ships as a single versioned `iarsma.zip` (static site). The same artifact deploys identically to every supported host — the choice is operational, not architectural. Two simple rules keep the bundle portable across all of them:

1. **No hardcoded server URLs in the bundle.** The JMAP endpoint and OIDC issuer come from `config.json` (or build-time env), with same-origin defaults. No domain ever appears in the source.
2. **No reliance on host-injected runtimes.** The bundle treats its host as a dumb static file server.

---

## Producing `iarsma.zip`

Two paths — the GitHub Release path is canonical for production; the local path is a one-shot for ad-hoc / air-gapped installs.

### Tag-driven GitHub Release (canonical)
1. From `main`, push a semver tag: `git tag v0.1.0 && git push --tags`.
2. The `release` workflow (`.github/workflows/release.yml`) builds the bundle reproducibly: codegen → cargo-component → jco transpile → Vite build → zip with a versioned `version.json` stamped at the bundle root.
3. The release publishes `iarsma-<version>.zip` and an `iarsma-<version>.zip.sha256` companion to the GitHub Releases page.
4. Operators consume the asset URL — the `latest` channel resolves to whatever tag was last pushed.

### Local one-shot
```bash
just package 0.1.0
# → iarsma-0.1.0.zip + a `iarsma.zip` symlink for unversioned consumers
```
Useful for testing a build before tagging, or for air-gapped operators who pull the tagged commit and build their own zip.

### Testing a signed-in build before tagging
A tag publishes to everyone pinned to the `latest` URL, so try the candidate against your real server first. Build it with your server as the issuer and serve it from `https://localhost:5173`:

```bash
export VITE_OIDC_ISSUER=https://<your-mail-server>
export VITE_OAUTH_CLIENT_ID=webmail
export VITE_OAUTH_REDIRECT_URI=https://localhost:5173/auth/callback
export VITE_TLS_CERT=/path/to/localhost.pem VITE_TLS_KEY=/path/to/localhost-key.pem   # e.g. from mkcert
VITE_BASE_PATH=/ pnpm --filter '@iarsma/shell' build
pnpm --filter '@iarsma/shell' preview
```

The redirect URI must be registered on the OAuth client, and Stalwart's CORS settings must allow `https://localhost:5173`. You are signed in to your live account, so anything you send or delete is real. This build has your server compiled in; don't publish it.

### Bundle layout
The zip's files live **at the root** — no wrapper directory. Stalwart's Web Apps fetcher serves the zip's root at the configured URL prefix; nesting under a folder would land URLs at `<prefix>/<folder>/...` (wrong).

```
index.html
version.json            # { "version": "...", "builtAt": "..." }
stalwart-app.json       # { "id": "iarsma", "version": "..." } — required by Stalwart 1.x
assets/
├─ index-<hash>.js      # Vite bundle, gzip-friendly
├─ index-<hash>.css
├─ jmap_client.core-<hash>.wasm
├─ action_log.core-<hash>.wasm
└─ ...
```

The Vite build writes `stalwart-app.json` from `IARSMA_VERSION`. Stalwart 1.x refuses a bundle without it, so a prefix that returns 404 after an upgrade to 1.x is usually running a release from before the manifest was added. Stalwart 0.16 ignores it.

The deployer drops their `config.json` alongside `index.html` (or bakes it into the zip before distribution). Schema lives in `shell/src/config.ts`.

For non-Stalwart consumers using bare `unzip`, the equivalent of "extract into a named directory" is `unzip -d iarsma/ iarsma.zip`.

### Content-Security-Policy

The bundle enforces a CSP from a `<meta http-equiv>` in `index.html` (Stalwart's Web Apps host can't add response headers, so a meta tag is the only option that works on Path A; a meta CSP can't express `frame-ancestors`, `report-uri` or `sandbox`). The policy is pinned by `shell/src/__tests__/csp.test.ts` (D-061):

| Directive | Value | Why |
|---|---|---|
| `default-src` | `'self'` | Everything not listed below is same-origin only. |
| `script-src` | `'self' 'wasm-unsafe-eval' 'sha256-…'` | Bundle chunks only; `wasm-unsafe-eval` because jco instantiates the WASM components with `WebAssembly.compile`; the hash covers the inline theme bootstrap. No `unsafe-eval`, no CDN: Monaco is bundled (`shell/src/views/monaco/`). |
| `style-src` | `'self' 'unsafe-inline'` | React `style={}` attributes, sanitized mail-body `style` attributes and Monaco's runtime `<style>` injection. CSS can't execute script; the risk accepted is CSS-based exfiltration, which the HTML sanitizer's style filter and `img-src` narrow. |
| `img-src` | `'self' data: blob: https:` | `https:` is required by the per-message **Show external images** button: a meta CSP can't be relaxed at runtime, so the policy must allow what the opt-in allows. Remote images are blocked *by default* by the WASM sanitizer, not by the CSP. Known gap: the sanitizer keeps `style="background:url(https://…)"`, which `https:` lets load without the opt-in. |
| `connect-src` | `'self' https://api.github.com` | JMAP, EventSource push, OIDC discovery/token and `version.json` are same-origin on Path A; the Files view calls the GitHub REST API. |
| `worker-src` | `'self'` | Monaco's language workers and the service worker are same-origin chunks. |
| `object-src` / `base-uri` / `form-action` | `'none'` / `'none'` / `'self'` | No plugins, no `<base>` hijack, no off-site form posts. |

Browser floor: `'wasm-unsafe-eval'` is understood by Chrome/Edge 97+, Firefox 102+ and Safari 16+; older engines treat WebAssembly compilation as eval and the shell can't start. The `es2022` build target already needs Safari 16.4, so in practice this only drops Chromium 94–96.

Plus `<meta name="referrer" content="no-referrer">`, so remote images and links opened from mail never leak the webmail URL.

**Cross-origin JMAP/OIDC (Paths B, C, E with a `config.json` pointing at another host):** `connect-src 'self'` will block those calls. Build with the extra origins, which the `iarsma-csp` Vite plugin appends to `connect-src`:

```bash
IARSMA_CSP_CONNECT_SRC="https://mail.example.com" VITE_BASE_PATH=/ pnpm --filter @iarsma/shell build
```

(`VITE_OIDC_ISSUER` / `VITE_JMAP_BASE_URL` origins are added automatically when set at build time. Entries must be http(s)/ws(s) origins; keywords and wildcards fail the build.) With a prebuilt release zip, edit the `connect-src` list in `index.html` instead. A host that also sends a CSP header (Caddy/nginx) enforces *both* policies, so the header can only tighten the meta policy, never loosen it.

The policy is stripped on the Vite dev server (its React-refresh preamble is an unhashed inline script); `vite preview` serves the built HTML with the policy, so check CSP behaviour there.

**Sourcemaps** are not emitted by release builds: the source is public and any tag rebuilds reproducibly (D-028), while the maps are ~47 MB (Monaco's ~35 MB) against ~16 MB of code in the zip and the service-worker cache. `IARSMA_SOURCEMAP=hidden` emits maps without the `sourceMappingURL` comment (for local symbolication); `IARSMA_SOURCEMAP=true` emits linked maps.

---

## Path A — Stalwart Web Application (recommended default)

Simplest path. Stalwart serves the bundle directly at a URL prefix on the same origin as JMAP, eliminating CORS and the need for a separate web server.

### Prerequisites
- A running Stalwart Mail Server with admin access.
- A published `iarsma.zip` accessible over HTTPS (a GitHub Release tag is the canonical source) or sitting on the Stalwart host's filesystem.
- An OAuth client registered for the webmail (see [`docs/stalwart-setup.md`](stalwart-setup.md) for the P-1.1 registration flow).

### Reference-deployment runbook (Phase 0 work item 13b)

This is the precise sequence that closes Phase 0's definition of done — "a user navigates to `https://<your-mail-server>/<prefix>/`, clicks Sign in, completes OAuth, and sees their email displayed." Use whichever URL prefix you prefer (this guide uses `/webmail` since that matches the canonical reference deployment, but `/iarsma`, `/mail`, etc. work identically — pick one and use it consistently in the steps below).

#### Step 1 — Cut a release
On a clean main:
```bash
git tag v0.1.0    # or whatever semver applies
git push --tags
```
The `release` workflow (`.github/workflows/release.yml`) builds + publishes the bundle for every canonical deploy prefix to a new GitHub Release. Each prefix gets two filenames — a versioned one (archival) and a stable one that operators can pin once via the `releases/latest/download/...` URL. Wait for the green check.

#### Step 2 — Register the production redirect URI on the OAuth client
In Stalwart admin → **Authentication → OAuth → OAuth Clients → webmail**, add `https://<your-mail-server>/<prefix>/auth/callback` to the **Redirect URIs** list. Keep the existing dev URIs (`http://localhost:5173/auth/callback`, `http://localhost:1420/auth/callback`). Save.

#### Step 3 — Create the Web Application entry
In Stalwart admin → **Network → Services → Web Applications → Create application**:

| Field | Value |
|---|---|
| **Resource URL** | `https://github.com/<your-org>/iarsma/releases/latest/download/iarsma-base-<prefix>.zip` (stable URL — auto-resolves to whichever release is marked Latest; pin the version explicitly only if you want frozen rollouts) |
| **Enabled** | ON |
| **Description** | `Iarsma` |
| **URL Prefix** | `/<prefix>` (e.g. `/webmail`) |
| **Update Frequency** | `30 d` for production, `1 d` for active dev |

Save. Stalwart fetches the zip and serves it at the chosen prefix.

> **Note:** Stalwart 0.16.x doesn't auto-refetch on Resource URL change or service restart alone. After bumping the URL, click **"Update applications"** in the admin to force a refresh; Stalwart's normal scheduled refetch (per Update Frequency) will keep the deploy in sync between manual updates.

#### Step 4 — `config.json` (optional)
The bundle uses **same-origin defaults** when served alongside Stalwart — no `config.json` required for the canonical Stalwart Web Apps deploy. The shell derives `oidcIssuer` from `window.location.origin`, `redirectUri` from `${origin}${import.meta.env.BASE_URL}auth/callback`, and `clientId` from a built-in default of `webmail`.

If you need to override (e.g., cross-origin Path B / C / E deploys, custom client id, additional `agentContext` fields), drop a `config.json` next to `index.html` using [`deployment/iarsma-web-app/config.json.example`](../deployment/iarsma-web-app/config.json.example) as a template:

```json
{
  "oidcIssuer": "https://<your-mail-server>",
  "clientId": "webmail",
  "redirectUri": "https://<your-mail-server>/<prefix>/auth/callback",
  "agentContext": {
    "webmailMcpUrl": "https://<your-mail-server>/<prefix>/mcp"
  }
}
```

How to deliver it depends on your Stalwart version's Web Apps fetcher: some versions serve the zip as-is (you'd bake `config.json` into the zip before publishing); others have a per-app overrides pane on the Web Application entry. Check the admin UI.

#### Step 5 — Smoke check
```bash
just verify-deployment https://<your-mail-server>/<prefix>
```
That's [`./.github/scripts/verify-deployment.sh`](../.github/scripts/verify-deployment.sh) — confirms the bundle is reachable, `version.json` parses, `config.json` (if present) has the required fields, the OIDC discovery doc is reachable, CORS is permissive enough for the deploy origin (skipped for same-origin deploys), and the JMAP endpoint resolves.

#### Step 6 — Manual sign-in
Open `https://<your-mail-server>/<prefix>/` in a browser, click **Sign in with Stalwart**, complete the OAuth round-trip, and confirm "Signed in as &lt;you@example.net&gt;" appears.

### Updating
Stalwart re-fetches the zip at the configured frequency. With the stable `releases/latest/download/...` URL pinned, every new tag-driven release auto-applies on the next refetch tick (or click **"Update applications"** to trigger immediately). Re-run `just verify-deployment` afterward to catch any version skew.

#### Upgrading to v0.17.0
Agent sends, deletes and folder moves now wait for approval in the webmail (D-062). That takes a matching webmail and MCP server, so if you run the MCP server, update both:

1. **Webmail first.** v0.16.0 and earlier can list these approvals but not run them: Approve fails with "not wired in this browser build". After "Update applications", reload open webmail tabs.
2. **Then the MCP server**, from the same tag. Before restarting it, set:
   - `IARSMA_FILES_ALLOWED_USERS` to the Stalwart usernames whose agents may use `files.*` (comma-separated). Empty means nobody.
   - `IARSMA_LOCAL_SCOPES` only if something connects over stdio or the shared `IARSMA_MCP_HTTP_TOKEN`. Empty denies those callers every tool. Per-agent Stalwart keys don't need it.

Agents may need changes too: a destructive tool called without `mode: 'commit'` now only previews, and committed mail sends, deletes and folder moves return `pending_approval` instead of a result.

To roll back the webmail, point the Resource URL at the v0.16.0 versioned zip and click "Update applications". Until the MCP server is rolled back as well, agent mail approvals can't be completed.

For a cross-prefix deploy not covered by the canonical matrix, dispatch the workflow manually:
```bash
gh workflow run release.yml -f version=0.1.3 -f base_path=/your-prefix/
```
That uploads as a workflow artifact (no Release record); attach it to a Release of your choice with `gh release create` / `gh release upload`.

### Pros and trade-offs
- Single VM, same-origin, no CORS, no Caddy.
- Lifecycle is bound to whatever runs Stalwart. If Stalwart is down, the webmail is down too — but at the JMAP level it's already down anyway, so this isn't a real loss.

---

## Path B — Separate web server (Caddy / nginx)

For operators who want the webmail on a different host than Stalwart. Adds CORS configuration on Stalwart and explicit OAuth redirect URI registration.

### Prerequisites
- Two HTTPS-capable hosts: one running Stalwart, one running the static-file server.
- The webmail OAuth client registered with the production redirect URI for this origin.
- CORS configured on Stalwart to allow the webmail origin.

### Caddy example (`Caddyfile`)
```
webmail.example.com {
    root * /var/www/webmail
    file_server
    encode gzip zstd

    # SPA fallback: any unknown path serves index.html
    try_files {path} /index.html
}
```

### Configuration
- Place the unzipped contents of `iarsma.zip` in `/var/www/webmail/`.
- Edit `/var/www/webmail/config.json`:
  ```json
  {
    "jmapEndpoint": "https://mail.example.com/.well-known/jmap",
    "oidcIssuer": "https://mail.example.com/",
    "clientId": "webmail"
  }
  ```
- Reload Caddy.

### Stalwart-side CORS
Stalwart's HTTP listener needs to accept the webmail origin. Configure under Settings → Network → Services → HTTP → CORS (or equivalent in your Stalwart version).

### nginx note
If you're using nginx, the equivalent config is `try_files $uri /index.html;` inside a `location /` block. Same approach — SPA routing requires unknown paths to fall through to `index.html`.

---

## Path C — CDN / managed static hosting (Cloudflare Pages, Netlify, Vercel)

Same shape as Path B, but the static bundle lives on a managed edge platform.

### Steps
1. Create a project on the platform pointing at your fork's `gh-pages` (or equivalent) branch, or upload `iarsma.zip`'s contents directly.
2. Configure the platform's SPA-fallback rule (Cloudflare Pages: `_redirects` file with `/* /index.html 200`; Netlify: same; Vercel: `vercel.json` with a rewrite).
3. Edit `config.json` to point at your Stalwart's JMAP endpoint and OIDC issuer.
4. Configure CORS on Stalwart for the platform-assigned origin.
5. Register the platform-assigned origin's redirect URI on the OAuth client.

Useful for public reference deployments. Same caveats as Path B about CORS and OAuth.

---

## Path D — Tauri 2 desktop and mobile

The Tauri build wraps the same bundle in a native shell. No web server is required at all.

### Steps
1. Install Tauri 2 prerequisites for your target platform (see `https://v2.tauri.app/start/prerequisites/`).
2. From the repo root: `pnpm tauri build` for the host platform, or `pnpm tauri build --target <triple>` for cross-compilation.
3. The resulting `.dmg` (macOS), `.AppImage` / `.deb` (Linux), `.msi` (Windows), `.ipa` (iOS), or `.apk` (Android) ships the bundle inside the native app.
4. On first launch, the user (or an MDM profile) configures the JMAP endpoint URL.

The bundle's CSP (see [Content-Security-Policy](#content-security-policy)) only allows same-origin `connect-src` plus explicit build-time origins, and in the Tauri webview the JMAP server is never same-origin. Until the runtime server picker exists, build the Tauri bundle with the target server: `IARSMA_CSP_CONNECT_SRC="https://mail.example.com" pnpm tauri build`.

### Code signing
- macOS: Apple Developer ID required for distribution outside the App Store.
- Windows: code signing certificate recommended to avoid SmartScreen warnings.
- Linux: optional but recommended; sign the AppImage with `gpg --detach-sign`.
- iOS: Apple Developer Program membership required.
- Android: keystore for Play Store distribution.

CI workflows in `.github/workflows/release.yml` handle signing for the platforms you've configured secrets for.

---

## Path E — Air-gapped

For operators with no public internet egress.

### Option E1 — Stalwart Web Application with `file://`
Stalwart's Web Application Resource URL accepts `file://` paths. Drop `iarsma.zip` on the Stalwart VM at, say, `/opt/webmail/iarsma.zip`, set Resource URL to `file:///opt/webmail/iarsma.zip`, and Stalwart serves it without ever hitting the internet.

### Option E2 — Caddy/nginx on the same network
Same as Path B but inside the air-gapped network. CORS still applies if Stalwart and the webmail are on different origins.

---

## OAuth Client Registration (required for all paths)

The webmail authenticates via OAuth 2.1 + PKCE against the OIDC provider on your JMAP server. Stalwart has a built-in OIDC provider; for other JMAP servers, follow their OAuth client registration process.

### Stalwart steps
1. Sign in to the admin at `https://<your-mail-server>/admin/`.
2. **Directory → OAuth Clients → Create OAuth client.**
3. Fill in:
   - **Client ID:** `webmail`
   - **Description:** `JMAP webmail — agent/human collaboration client`
   - **Contact Emails:** an admin email on the server
   - **Client Secret:** Stalwart auto-fills this regardless of input — the OAuth client is treated as a confidential client. Note the value (the eye icon reveals it); the webmail's token-exchange host (Tauri Rust glue for desktop/mobile, or a small co-deployed function for the web bundle) needs it. **Never embed it in the browser bundle.**
   - **Redirect URIs:** every origin the webmail might run from. Include all that apply:
     - `http://localhost:5173/auth/callback` (Vite dev)
     - `http://localhost:1420/auth/callback` (Tauri 2 dev)
     - `https://<your-mail-server>/webmail/auth/callback` (Stalwart Web Application)
     - `https://webmail.example.com/auth/callback` (separate web server)
     - `tauri://localhost/auth/callback` (Tauri 2 production builds; verify the actual scheme used by your build)
   - **Logo:** optional
   - **Expiration Date:** optional (leave empty for stable clients)
4. **Save.**

### What about the agent identities?
Per-agent OAuth clients are issued at runtime through the webmail's UI (Settings → Agents → Issue token), not pre-registered in Stalwart's admin. Each agent identity gets its own dynamically-created credential, scoped to the capabilities the user grants. See `project-brief.md` "Agent/Human Collaboration Model" for the full design.

---

## JMAP Capability Verification

After deployment, verify the JMAP server is advertising the capabilities the webmail expects:

```bash
curl -u 'user@example.com:<password>' \
     https://<your-mail-server>/.well-known/jmap | jq '.capabilities | keys'
```

Required URNs (will be present on any modern Stalwart):
- `urn:ietf:params:jmap:core`
- `urn:ietf:params:jmap:mail`
- `urn:ietf:params:jmap:submission`

Optional but unlocks features:
- `urn:ietf:params:jmap:calendars` (Phase 4)
- `urn:ietf:params:jmap:contacts` (Phase 4)
- `urn:ietf:params:jmap:files` (Phase 5+ if used)

The webmail will work with just the required URNs; missing optional URNs cause those features to render as disabled with a clear "not supported by your server" message rather than failing silently.

---

## SendGrid Outbound Relay (Stalwart configuration)

If your Stalwart instance can't establish a PTR record (common on cloud free tiers), configure SendGrid as the outbound relay.

1. **Settings → MTA → Outbound → Routes → Create route.**
2. Type: **Relay Host**.
3. ID: `SendGrid587`. Description: `SendGrid SMTP relay (port 587)`.
4. Configure host, port, and authentication per SendGrid's SMTP integration docs.
5. **Settings → MTA → Outbound → Strategy** — set the default outbound to use this route.

This is a Stalwart-side configuration, independent of the webmail. Once Stalwart accepts mail from the webmail's `EmailSubmission/set` calls, SendGrid handles the actual delivery.

---

## Optional: Open Brain Co-Deployment (Memory Backend Tier 2)

The webmail's memory layer is pluggable. By default, it ships with a Tier-1 structured-only store (annotations, user profile, opt-in behavior signals) that lives in the browser or Tauri filesystem with zero external dependencies. Operators who want richer agent context — vector search, free-text thoughts, cross-source memory — can opt into Tier 2 by running an [Open Brain](https://github.com/NateBJones-Projects/OB1) instance alongside the webmail.

### Architectural note

The webmail does NOT proxy memory queries through to Open Brain. Open Brain runs as an independent service with its own MCP endpoint. The webmail's role is limited to:

1. Configuration: `config.json` carries `memoryBackend.url` pointing at the OB1 endpoint.
2. Discovery: the webmail's JMAP session resource extends with the `urn:iarsma:agent-context` capability URN, advertising the OB1 MCP URL.
3. Trust delegation: the webmail's `MemoryBackend` trait wires structured-store reads/writes (annotations, profile) through to OB1 for users who want unified memory; vector search and free-text thoughts go agent-direct.

Agents discovering the URN connect to OB1's MCP independently. From the agent's perspective, mail context (webmail) and broader personal context (OB1) are two MCP endpoints under one auth identity — the agent composes them.

### Option E.1 — Co-deployed via Docker Compose (recommended for new operators)

The webmail repo ships a Docker Compose recipe at `deployment/openbrain/` that stands up:

- PostgreSQL 16 with pgvector extension
- Open Brain MCP gateway
- Volume-mounted persistent storage
- Environment config for connecting to your Stalwart's OIDC provider (so OB1 honors the same identities)

Steps:

```bash
cd deployment/openbrain/
cp .env.example .env
# edit .env: set OIDC_ISSUER, OIDC_CLIENT_ID, postgres password
docker compose up -d
```

Then in the webmail's `config.json`:
```json
{
  "memoryBackend": {
    "type": "openbrain",
    "url": "https://memory.r3motely.net/mcp"
  }
}
```

### Option E.2 — Pointing at an existing Open Brain instance

If you already run OB1 (e.g., for a separate agent harness or personal use):

1. Ensure your OB1 instance is reachable from the webmail's host and from agent platforms that will consume it.
2. Configure `memoryBackend.url` in the webmail's `config.json` to point at your existing OB1's MCP endpoint.
3. Verify the discovery URN is populated: `curl -u 'user@example.com:<password>' https://<your-mail-server>/.well-known/jmap | jq '.capabilities."urn:iarsma:agent-context"'`.

### Option E.3 — Other memory backends (Mem0, Letta, custom)

The `MemoryBackend` trait is provider-agnostic. Adapters for other systems live as small Rust→WASM components in `components/memory-backend/<provider>/`. Contributing a new adapter is a matter of implementing the WIT contract and adding a `type: "<provider>"` value in the config.

### Resource considerations

Postgres + pgvector is non-trivial on a free-tier VM. If you're running Stalwart on OCI free tier alongside the webmail and trying to host OB1 on the same VM, you may run out of memory under load. Options:

- Host OB1 on a separate small VM (cheapest cloud instance is usually fine for personal use).
- Use a managed Postgres+pgvector provider (Supabase has a free tier, Neon has a free tier).
- Stay on Tier 1 (structured-only) until you actually need vector search. The webmail works fully without OB1.

### License

Open Brain is FSL-1.1-MIT (Functional Source License → MIT after 2 years), compatible with this project's dual MIT/Apache licensing. We link to OB1 and ship a deployment recipe — we do not vendor or fork.

---

## Reference Deployment

The project author maintains a reference deployment using Path A (Stalwart Web Application) — its hostname is documented in `docs/project-brief.md` Phase -1 if you want to look. Treat it as documentation-by-example — the configuration matches what's documented above. Operators of their own Iarsma instance should substitute their own hostname throughout this guide.
