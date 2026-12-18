# Design

## Context

See proposal.md - Why. Current state: this workspace contains `web-tools-server` (Node/TS, multi-stage Dockerfile, port 8123, bind-mounted `./data` volume, `/healthz` healthcheck) and `image-utils-mcp` (Python/uv monorepo with `packages/core`, `packages/http-server`, `packages/mcp-server`; no Dockerfile). There is no deployment infrastructure yet. Research (Dec 2026) selected Dokku for lowest idle footprint, smallest attack surface (SSH-only, no dashboard daemon), MIT license, and native support of all needed deploy modes; Coolify/Dokploy/CapRover/Dockge were rejected on resource cost, advisory volume, or maintenance health. The host is a role across several candidate machines (Ubuntu Desktop or Server); the first intended active host is a Gigabyte Z97-UDH5 desktop (quad-core 4th-gen i7, 32 GB DDR3, SATA storage) - well above the platform's documented needs (4C/8T builds fine for Node/Python projects; idle overhead is nginx-only). Key security findings that shape this design: Dokku advisory CVE-2026-45405 (<0.38.2), a batch of eval-injection advisories fixed by late-2026 releases, `git:auth` storing netrc world-readable, Docker-published ports bypassing ufw, and all Dokku attacks requiring an SSH deploy key.

## Goals / Non-Goals

**Goals:**
- One Linux box running latest Dokku, reachable only from the LAN/VPN segment, serving all project workloads.
- Both pilot apps live and healthy via two different deploy modes, proving all four documented modes.
- Docs layout in this repo that a future agent can follow cold: human setup runbook, agent deploy runbook, onboarding checklist, app inventory.

**Non-Goals:**
- No public-internet exposure, no ACME/Let's Encrypt, no multi-node.
- No CI/CD service (GitHub Actions etc.) - deploys are issued from the laptop or an agent directly.
- No HTTP deploy-trigger daemon in this change (documented as a phase-2 option; SSH commands already satisfy the "send a request" model).
- No native-MacOS/MPS runtime (deferred).

## Decisions

**D1. Dokku ≥ current stable (≥0.38.2 floor) on Ubuntu 22.04/24.04 LTS (Server or Desktop; Debian stable acceptable), installed via the official apt package.** Ubuntu Desktop adds two setup items: disable suspend/hibernate (logind `IdleAction`/`HandleLidSwitch` + GNOME power settings) and a pre-install check that ports 80/443 are unclaimed (desktop images can ship apache2/minidlna-style listeners).
Alternative: Coolify (2 GB control plane, fast-moving), Dokploy (50 advisories in 2026, dashboard attack surface). Dokku's only daemon cost is nginx; everything else is ephemeral. Patching: `unattended-upgrades` for the OS + a documented monthly `apt-get install dokku` bump with post-upgrade `dokku ps:report` + health checks.

**D2. Exactly one Dokku SSH key named `deploy-laptop`, without `admin`; dedicated keypair (`~/.ssh/dokku_deploy_ed25519`), plus an SSH config alias `Host dokku` → `dokku@<host>` in the runbook.**
All 2026 Dokku advisories assume a key holder; shrinking the key list to one is the primary mitigation. Per-app scoping isn't built into Dokku (community `user-auth` plugins only) and isn't needed for a single-owner host.

**D3. Addressing: wildcard LAN DNS `*.srv.<private-domain>` (router/Pi-hole/dnsmasq record to the host IP) with Dokku VHOST; plain HTTP, ports 80/44 only from the trusted range.**
Alternatives: per-app ports (`proxy` off + checks exposed) - kept as a fallback for agents that can't use DNS; internal CA (step-ca/mkcert) - deferred, staging traffic on a private segment. DNS gives stable per-app names that survive redeploys (spec: stable addressing).

**D4. Firewall: ufw default-deny inbound; allow 22/80/443 from LAN/VPN subnets only; never publish app ports directly.**
Because Docker-published ports bypass ufw via iptables, the rule is: all apps go through the Dokku nginx proxy; anything that truly needs a raw port is bound to the VPN interface IP (e.g., `-s <vpn-cidr>` iptables constraint or VPN-only host route), documented in the runbook.

**D5. Deploy mode per pilot:**
- `web-tools-server`: mode 1, `git push dokku main:master` with the dockerfile builder. Its `./data` volume becomes `dokku storage:mount web-tools-server /var/lib/dokku/data/storage/web-tools-server:/data` (Dokku-managed storage path instead of a repo-relative bind mount).
- `image-utils-mcp`: mode 2 (builder = Nixpacks, which detects uv), with a small `nixpacks.toml` added at the repo root declaring build `uv sync` and start command for `packages/http-server`. Alternative considered: write a Dockerfile (then it would be mode 1); Nixpacks is chosen to prove the no-Dockerfile path future interpreted projects will use, and it is one file.
- Modes 3 (`git:from-image` with `@sha256:` digest) and 4 (static) are validated during this change too: mode 3 by redeploying a `docker build`-and-push to ghcr or by `git:load-image` streaming (no registry needed for single-box use - decided: `git:load-image` is the documented local-build path; ghcr pull-only PAT is the documented remote path when a registry is actually wanted); mode 4 with a sample staging site.

**D6. Server-side pulls use per-repo read-only deploy keys**: `dokku git:generate-deploy-key` per app that needs `git:sync`, public half registered on GitHub with write access off. `git:auth` is banned in the runbook (world-readable netrc advisory). This is the mechanism behind "send the host a repo and it serves it" without any standing token.

**D7. Static sites are mode 4 = a 3-line `Dockerfile` (`FROM nginx:alpine` + `COPY . /usr/share/nginx/html`) deployed via `git push` (or `git:sync` for pull mode).**
Alternatives: host-directory nginx outside Dokku (rejected: splits the inventory in two), `dokku-static` plugin (rejected: extra plugin dependency; the Dockerfile pattern is self-contained and ~5 MB/site).

**D8. Resource limits set at creation for every app**: `dokku resource:limit --memory <cap> app` (default 512 MB unless stated); recorded per app in the inventory.

**D9. Repo layout for docs and helpers (this is what future agents read):**
```
dokku-host/
  SETUP.md        # human-only steps: provision, keys, DNS, firewall, registry login
  AGENTS.md       # agent runbook: per-app deploy/log/config/rollback + onboarding checklist
  apps.md         # inventory: one table row per app (mode, ref, URL, limits, config keys)
  onboarding.md   # the fixed new-project checklist (referenced from AGENTS.md)
  scripts/
    deploy-laptop.example.sh   # copy-pasteable deploy commands per mode
    healthcheck.sh             # verify all inventory apps respond
```
Alternatives: single README (rejected - humans and agents need different docs); separate repo (rejected - onboarding docs must travel with the projects that use them).

**D10. Backups: `dokku config:export` per app + tar of `/home/dokku` and `/var/lib/dokku/data/storage` to a scheduled copy on the laptop/NAS.** Dokku state is small and fully file-based; this replaces plugin-based backups.

**D11. The host is a parameterized fleet role, not a fixed machine.** `dokku-host/hosts.md` lists every candidate machine (name, address, VPN identity, trusted CIDR, wildcard DNS zone `*.<name>.<PRIVATE_DOMAIN>`, status: candidate | active | retired); the first active host is the Z97-UDH5 desktop (32 GB RAM, quad-core Haswell - ample headroom for Dokku plus staging apps plus on-host builds). Laptop SSH config uses per-host aliases (`Host dokku-<name>`); helper scripts take a host argument defaulting to the single active host; the app inventory binds each app to its host so a second active host never creates ambiguity. Alternatives considered: one hard-coded machine (rejected - the user owns several machines to rotate through; docs would need rework) and Ansible-style fleet automation (rejected - overkill for staging and hides the exact commands agents must see).

## Risks / Trade-offs

- [Dokku CLI has eval-injection CVE history] → single SSH key; host VPN-only; current version floor + unattended OS patches; never run `git:from-archive`/`certs:add` on untrusted archives; read release notes on upgrade.
- [One SSH key = full platform control (can destroy any app)] → accepted for single-owner host; key is passphrase-protected and dedicated; rotation documented.
- [Docker socket access ≈ root on host] → staging-only host; secrets on it are staging-grade; no prod credentials stored.
- [Nixpacks build assumptions for `image-utils-mcp` (monorepo start command, native deps)] → validated in tasks; fallback is a 6-line Dockerfile (switch to mode 1, documented per app).
- [Builds on a small box OOM] → documented remedies: add swap, or build locally and `git:load-image` over SSH.
- [Mutable tags cause stale deploys] → runbook mandates `@sha256` digests for `git:from-image`, and `--force` where tags must be re-pulled.
- [Desktop host suspends, taking all apps down] → conformance check verifies suspend/hibernate are disabled; laptops are only registered as candidates after lid-close behavior is configured.
- [Same app name drifting onto two hosts] → inventory binds app→host; `healthcheck.sh` runs per host; onboarding checklist checks app names across all active hosts before creation.
- [Older hardware (Haswell, DDR3, SATA) slows large image builds] → acceptable for Node/Python projects at 4C/8T + 32 GB; heavier builds route to `git:load-image` from the laptop; per-host limits already in place.
- [Wildcard DNS requires LAN DNS control] → port-based addressing fallback documented per app; decision recorded in inventory.
- [No HTTP API (Dokku is SSH-first)] → the "send a request" UX is `ssh dokku@host ...`/`git push`; phase-2 webhook noted in docs but not built.

## Migration Plan

New host, nothing to migrate. Sequence on the first active host (the Z97 desktop, registered in `hosts.md`): provision (human, SETUP.md) → Dokku install + VHOST + ufw → key registration → create both pilot apps → deploy + verify → record inventory → docs complete. Rollback = wipe the machine and rebuild from SETUP.md on any candidate (state is trivial to recreate by design, D10/D11).

## Open Questions

- Exact VPN technology/subnets (Tailscale vs WireGuard vs LAN VLAN) - SETUP.md parameterizes `<TRUSTED_CIDR>`; user fills at setup time.
- Which candidate machine(s) become second/third active hosts, and when.
- Whether the Z97 host runs Ubuntu Server vs Desktop image - either satisfies D1; record the choice in `hosts.md` at setup; its IP/VPN identity are filled in by the human during setup.
- Whether `image-utils-mcp`'s MCP server needs streamable-HTTP port exposure beyond the proxy (if stdio-only MCP clients connect over SSH, `dokku run` usage will be documented during pilot).
