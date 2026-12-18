# Spec Delta

## Purpose

Defines how projects - services, MCP/HTTP apps, and static sites - are deployed to and operated on the Dokku host, covering supported deployment modes, per-app configuration, new-project onboarding, and the documentation an agent uses to perform deployments.

## ADDED Requirements

### Requirement: Supported deployment modes
The system SHALL support four deployment modes and every project SHALL be deployed via exactly one of them: (1) `git push dokku main` for repos with a Dockerfile; (2) `git push dokku main` with an auto-detected buildpack/Nixpacks build for plain interpreted source; (3) `dokku git:from-image <app> <image>@sha256:<digest>` for pre-built images; (4) a static-site deployment that serves a git checkout via an nginx-family container.

#### Scenario: Dockerfile repo deploy
- **WHEN** a repository containing a Dockerfile is pushed to its Dokku app remote
- **THEN** Dokku builds the image and starts the app, and the previously running version keeps serving until the new one passes health checks

#### Scenario: Source repo deploy without a Dockerfile
- **WHEN** a Python or JavaScript repo with no Dockerfile is pushed to its Dokku app remote
- **THEN** Dokku builds it with the configured builder and starts the app with no repository changes required beyond the builder selection

#### Scenario: Image deploy pinned by digest
- **WHEN** `git:from-image` is run with an `image@sha256:...` reference
- **THEN** the app runs exactly that image and a report command shows the deployed digest

#### Scenario: Repeated deploy of the same reference
- **WHEN** a deploy is triggered with a reference identical to the currently deployed one
- **THEN** Dokku exits without a rebuild and reports no changes

### Requirement: Stable per-app addressing
Each deployed app SHALL be reachable at a stable, documented address that includes which active host it runs on (a VHOST name within that host's registered DNS zone and/or a dedicated port), and that address SHALL not change across redeploys or rebuilds.

#### Scenario: Address survives redeploy
- **WHEN** an app is redeployed via any supported mode
- **THEN** its documented URL/port from the LAN/VPN continues to serve the new version

#### Scenario: Two active hosts do not collide
- **WHEN** apps run on two simultaneously active hosts registered with distinct DNS zones
- **THEN** every app's documented address resolves to the correct host without ambiguity

### Requirement: Per-app configuration management
Runtime configuration and secrets for an app SHALL be managed with `dokku config:set` and SHALL never be committed to the app repository or baked into images.

#### Scenario: Rotate a service secret
- **WHEN** an operator runs `dokku config:set <app> KEY=value` for an app
- **THEN** the app is restarted (or marked for restart) and the new value is visible in the app environment while the repository is unchanged

#### Scenario: Secret audit
- **WHEN** an app repository and its image are inspected
- **THEN** no API keys or secrets are present in tracked files or image layers

### Requirement: New-project onboarding procedure
A new service, app, or site SHALL be onboarded by a fixed checklist: create the app, set builder and deploy mode, set config, set resource limits, set domain/port, choose and record the deploy reference flow, deploy, and verify health. The checklist SHALL be documented once and reused unchanged for future projects.

#### Scenario: Onboard a hypothetical third service
- **WHEN** the onboarding checklist is followed for a project that has never been deployed
- **THEN** the project ends up deployed, health-verified, and registered in the host's app inventory without any step not present in the checklist

#### Scenario: Missing required step is detectable
- **WHEN** an app is created but its resource limit is not set
- **THEN** the onboarding verification step flags the app as non-conforming

### Requirement: Agent deploy runbook
The repository SHALL contain a runbook, written for AI agents, that specifies for every deployed app: its name, deploy mode, exact deploy commands (including how to resolve the current image digest), config keys, URL, health-check command, log command, and rollback procedure. The runbook SHALL be the sole place these commands are defined.

#### Scenario: Agent redeploys an app from docs alone
- **WHEN** an agent with no prior knowledge reads the runbook and is asked to deploy a new version of a registered app
- **THEN** the agent can execute the documented commands and the new version becomes live without consulting any other source

#### Scenario: Agent onboards a new project from docs alone
- **WHEN** an agent is asked to deploy a newly created project to the host
- **THEN** the runbook's onboarding checklist yields a conforming app and adds its entry to the app inventory section

### Requirement: App inventory record
The project SHALL maintain an inventory listing every app with its host, deploy mode, reference (repo/digest/site source), URL, limits, and owner doc, and every completed onboarding or mode change SHALL update it in the same change.

#### Scenario: Inventory reflects the hosts
- **WHEN** `dokku apps:list` output on each active host is compared with the inventory
- **THEN** every app appears in the inventory on the correct host with a correct deploy mode and address
