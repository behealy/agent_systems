# Tasks

## 1. Documentation scaffold

- [ ] 1.1 Create `dokku-host/` with `SETUP.md`, `AGENTS.md`, `apps.md`, `hosts.md`, `onboarding.md`, `scripts/` (empty inventory table header; `hosts.md` seeded with the first host - Gigabyte Z97-UDH5 / quad-core i7 / 32 GB DDR3 desktop - as `active` with `<HOST_IP>`/`<VPN_ID>`/`<TRUSTED_CIDR>`/`<PRIVATE_DOMAIN>` placeholders and any other candidate machines as `candidate`) and verify all six files exist with `ls dokku-host`
- [ ] 1.2 Write `SETUP.md` human-only steps (run once per machine; per-host parameters resolve from `hosts.md`): base OS install (Ubuntu Server or Desktop), Desktop-only items (disable suspend/hibernate via logind + GNOME power settings, check ports 80/443 are unclaimed), apt Dokku install (≥0.38.2), dedicated keypair generation + `dokku ssh-keys:add deploy-laptop`, wildcard DNS record `*.<host>.<PRIVATE_DOMAIN>` → host, ufw default-deny + allow 22/80/443 from `<TRUSTED_CIDR>` only, `unattended-upgrades` enable, `dokku config:set --global DOKKU_DOMAIN`, backup job for `dokku config:export` + `/home/dokku` tar, and verify every command in the doc is copy-pasteable and ordered top-to-bottom

## 2. Host provisioning and hardening (human executes SETUP.md; agent verifies)

- [ ] 2.1 Execute SETUP.md sections 1-2 on the first active host (the Z97 desktop per `hosts.md`) and verify `dokku version` reports ≥0.38.2 and `dpkg -l dokku` matches
- [ ] 2.2 Register the deploy key and verify from the laptop: `echo $PUB | ssh root@<host> dokku ssh-keys:add deploy-laptop` then `ssh dokku@<host> apps:list` succeeds and `ssh dokku@<host>` alone returns a Dokku usage error (no shell)
- [ ] 2.3 Apply firewall rules and verify: from a trusted machine `nc -z <host> 22 80` succeeds; from an untrusted network (e.g., phone off-VPN) TCP connects to 22/80/443 and to a test Docker-published port all fail; record both outputs in SETUP.md
- [ ] 2.4 Verify patching is live: `systemctl status unattended-upgrades` active, and document the monthly Dokku upgrade + post-upgrade health verification procedure in SETUP.md
- [ ] 2.5 Create `scripts/host-check.sh` conformance checker (Dokku ≥ 0.38.2, exactly one key in `dokku ssh-keys:list`, ufw default-deny with only trusted allows, `unattended-upgrades` active, suspend/hibernate disabled via `systemd-inhibit`/logind query, ports 80/443 served by Dokku's nginx) and run it against every machine in `hosts.md`, verifying it reports conforming output for provisioned hosts and "candidate, not provisioned" for the others

## 3. Pilot A - web-tools-server (mode 1: git push + Dockerfile)

- [ ] 3.1 Create the app and configure on the host (`dokku apps:create web-tools-server`, `dokku dockerfile:set`/builder selection, `dokku storage:mount web-tools-server /var/lib/dokku/data/storage/web-tools-server:/data`, `dokku config:set` for TAVILY_API_KEY/BRAVE_API_KEY/SEARXNG_BASE_URL, `dokku resource:limit --memory 512m`) and verify with `dokku report web-tools-server`
- [ ] 3.2 Add the `dokku` git remote to `web-tools-server/` and deploy with `git push dokku main:master`, verifying zero application-code changes and successful build
- [ ] 3.3 Verify serving: `curl http://web-tools-server.srv.<PRIVATE_DOMAIN>/healthz` returns 200 from a LAN/VPN client; confirm `/data` persistence by writing then rebuilding (`dokku ps:rebuild`) and checking the data survives
- [ ] 3.4 Record the app row in `dokku-host/apps.md` (mode, remote URL, URL, limits, config keys, health/log commands) and verify the inventory check task (6.2) would pass for it

## 4. Pilot B - image-utils-mcp (mode 2: Nixpacks from source)

- [ ] 4.1 Add `nixpacks.toml` at `image-utils-mcp/` root (uv install for the workspace, start command launching `packages/http-server`) and verify locally that `uv sync` + the start command work as declared
- [ ] 4.2 Create app, set builder to nixpacks, set memory limit, add git remote, `git push dokku main:master`, and verify build succeeds (fallback decision: if Nixpacks cannot handle the monorepo, add a minimal Dockerfile, switch the app to mode 1, and note the switch in apps.md)
- [ ] 4.3 Verify serving and health (`curl http://image-utils.srv.<PRIVATE_DOMAIN>/...` per the package's health route) and capture the exact log/config/rollback commands that worked
- [ ] 4.4 Record the app row in `dokku-host/apps.md` and verify it matches `dokku report` output

## 5. Image and static modes

- [ ] 5.1 Build any pilot image locally, stream it with `docker image save <img> | ssh dokku@<host> dokku git:load-image <app> <img>:<tag>` into a throwaway app, verify it serves, then also verify `dokku git:from-image <app> <image>@sha256:<digest>` using a digest resolved via `docker inspect --format='{{index .RepoDigests 0}}'`, and re-run it to verify the documented "no changes" early-exit; destroy the throwaway app
- [ ] 5.2 Create a minimal `static-staging` example site repo (index.html + 3-line nginx Dockerfile), deploy via git push, verify `curl` returns the page, and record the pattern (including the `git:sync` + read-only deploy-key variant, verified with `dokku git:generate-deploy-key` and one successful `git:sync` against a real private repo if available, otherwise documented as untested)
- [ ] 5.3 Document modes 3 and 4 in `AGENTS.md` with the exact verified commands from 5.1-5.2, including the digest-resolution one-liner and the `--force` caveat for mutable tags

## 6. Agent runbook, onboarding, and helper scripts

- [ ] 6.1 Write `dokku-host/AGENTS.md`: per-app deploy/log/config/rollback table (single source of truth), the four deploy modes with verified commands, secret policy (`config:set` only; ban `git:auth`; deploy-key-only server pulls), resource-limit defaults, and troubleshooting (OOM during build → swap or `git:load-image`) and verify each listed command runs verbatim against the host without editing
- [ ] 6.2 Write the fixed new-project checklist in `onboarding.md` (create → host selection → builder/mode → config → limits → domain → deploy → health verify → inventory row; the checklist checks the app name against `apps.md` across all active hosts before creation) and a machine-checkable convention: `scripts/healthcheck.sh` reads `hosts.md` + `apps.md` and curls every app URL on its bound host; verify it reports both pilot apps green and flags an intentionally broken URL
- [ ] 6.3 Write `scripts/deploy-laptop.example.sh` with one function per deploy mode using only AGENTS.md-defined commands, and verify deploying web-tools-server through it succeeds
- [ ] 6.4 Run the secret audit: grep both pilot repos for API keys and check `git ls-files` has no `.env`; verify no `~/.netrc` exists on the host; append results to SETUP.md

## 7. Integration verification

- [ ] 7.1 Cold-start doc test: with only `dokku-host/` docs, redeploy a new commit of each pilot app and onboard one brand-new trivial app (echo server) via onboarding.md, and verify all three pass `scripts/healthcheck.sh` and appear in `apps.md` with `dokku apps:list` matching the inventory exactly
- [ ] 7.2 Verify spec coverage end-to-end: single key per host (`dokku ssh-keys:list` shows only `deploy-laptop`), version floor, firewall trusted/untrusted probe re-run, per-app limits (`dokku resource:limit-report`), stable URLs after the 7.1 redeploys, and backup job produced a restorable tar
- [ ] 7.3 Portability review: run `host-check.sh` against a second candidate machine, then walk SETUP.md top-to-bottom against that machine confirming every machine-specific value comes from `hosts.md` (no other edits needed) and note the result; if a second machine is already provisioned, deploy the 7.1 trivial app to it via the host argument and verify its `*.<host>.<PRIVATE_DOMAIN>` address resolves

## Workflow follow-up

- Archive the change after the user reviews the runbook and both pilots are accepted.
- Optional phase 2 (separate change, if ever wanted): adnanh/webhook HTTP trigger wrapping the documented deploy commands.
