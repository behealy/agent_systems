# Proposal

## Why

We need a local applications host on the LAN/VPN where services from this workspace (MCP servers, HTTP services like `web-tools-server` and `image-utils-mcp`), future services/apps, and occasional static staging sites can be deployed and served with minimal overhead. After evaluating Coolify, Dokploy, CapRover, Dockge, and Windlass (security advisories, maintenance health, idle resource cost), Dokku on a plain Linux box is the leanest, lowest-attack-surface fit: ~zero idle footprint, SSH-key-only access, native deploy-from-git-repo and deploy-from-docker-image workflows, and MIT-licensed, decade-stable code. The host is a **role**, not a fixed machine: any of several LAN/VPN machines (Ubuntu Desktop or Server) can take it. The first intended host is a 2014-era desktop (Gigabyte Z97-UDH5, quad-core 4th-gen i7, 32 GB DDR3), which comfortably exceeds every workload estimate in this research.

## What Changes

- Stand up the Dokku deploy host as a parameterized role: SETUP steps run per machine on Ubuntu LTS Desktop or Server, with documented, human-performed sensitive steps (OS provisioning, SSH deploy keys, registry login, firewall/VPN scoping, unattended security patching).
- Maintain a host registry (`hosts.md`) of candidate/active machines with per-host parameters (address, VPN identity, trusted CIDR, DNS zone), plus a scripted conformance check every active host must pass (including Desktop-specific items like suspend-disabled). First active host: the Z97 desktop.
- Establish deployment conventions covering the three workload types: git-repo apps that build from their Dockerfile (e.g., `web-tools-server`), interpreted/source repos built via buildpacks/Nixpacks (e.g., `image-utils-mcp`), docker images deployed by digest/tag (ghcr.io or local registry), and static staging sites served from nginx/caddy containers.
- Add agent-facing documentation (a runbook in this repo) telling an agent exactly how to deploy, redeploy, configure env vars, view logs, and onboard a **new** project/service/site to the host, so future projects adopt the same path without re-research.
- Pilot-deploy `web-tools-server` and `image-utils-mcp` as the first two apps to validate and document each flow; provide a per-app onboarding checklist/template reused by all future projects.
- Out of scope: multi-node clustering, Kubernetes, CI providers, TLS for public internet (host stays LAN/VPN-only), and the MPS/native-macOS requirement (deferred by user decision).

## Capabilities

### New Capabilities
- `dokku-host`: The LAN/VPN application host itself - a hardened single-node Dokku installation with SSH-key access control, network exposure rules, registry credentials, security patching policy, and per-app resource limits.
- `application-deployment`: How projects get onto the host - the supported deployment modes (git push of a Dockerfile repo, buildpack/Nixpacks build from source, image reference by digest, static site container), per-app configuration (env, domains, process), the new-project onboarding procedure, and the agent-facing deploy runbook.

### Modified Capabilities
(none - no existing specs in this project)

## Impact

- New directory in this repo containing the Dokku runbook (human setup steps), agent usage docs, onboarding template, and small helper scripts for the common deploy commands.
- `web-tools-server` and `image-utils-mcp` gain deployment documentation; `web-tools-server`'s Dockerfile is used as-is; `image-utils-mcp` gains whatever build config its chosen builder requires (no application code changes).
- One or more external LAN/VPN machines become part of the operating footprint; each active host holds one registry pull credential and its own Dokku SSH access.
- No changes to existing service code, APIs, or tests.
