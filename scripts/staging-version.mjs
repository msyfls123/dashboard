#!/usr/bin/env node
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const ACCOUNT_ID = "5cecff15026e2563fb5be47dece0997f";
const ZONE_ID = "5414916e0e1e9f0b97473a545378fe87";
const WORKER_NAME = "dashboard";
const STAGING_HOST = "dashboard-staging.ebichu.cc";
const RULE_ID = "bd244be0b54d4429813817247e93dcce";
const RULESET_PHASE = "http_request_late_transform";
const VERSION_OVERRIDE_HEADER = "Cloudflare-Workers-Version-Overrides";
const API_BASE = "https://api.cloudflare.com/client/v4";
const VERSION_ID_RE =
	/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function usage() {
	console.log(`Usage: ./scripts/staging-version.sh <VERSION_ID> [--dry-run]

Deploy a historical Worker version to staging (0% production traffic) and
point the staging Transform Rule at it.

Arguments:
  VERSION_ID   Worker version ID to serve on ${STAGING_HOST}

Options:
  --dry-run    Print planned changes without modifying production or rules
  -h, --help   Show this help

Authentication:
  Uses CLOUDFLARE_API_TOKEN if set, otherwise the OAuth token stored by
  "wrangler login" in the local Wrangler config.

  Transform Rules use CLOUDFLARE_RULESET_TOKEN if set, else the same token
  as above. Updating Transform Rules requires a token with Zone Rulesets /
  Transform Rules edit permission, which Wrangler OAuth may not grant.
`);
}

function parseArgs(argv) {
	let dryRun = false;
	let versionId = null;

	for (const arg of argv) {
		if (arg === "--dry-run") {
			dryRun = true;
		} else if (arg === "-h" || arg === "--help") {
			usage();
			process.exit(0);
		} else if (arg.startsWith("-")) {
			throw new Error(`Unknown option: ${arg}`);
		} else if (versionId) {
			throw new Error(`Unexpected extra argument: ${arg}`);
		} else {
			versionId = arg;
		}
	}

	if (!versionId) {
		usage();
		throw new Error("Missing VERSION_ID");
	}
	if (!VERSION_ID_RE.test(versionId)) {
		throw new Error(`Invalid VERSION_ID: ${versionId}`);
	}

	return { versionId: versionId.toLowerCase(), dryRun };
}

function wranglerConfigCandidates() {
	const candidates = [];
	if (process.env.WRANGLER_HOME) {
		candidates.push(join(process.env.WRANGLER_HOME, "config", "default.toml"));
	}
	if (process.env.XDG_CONFIG_HOME) {
		candidates.push(
			join(process.env.XDG_CONFIG_HOME, ".wrangler", "config", "default.toml"),
		);
	}
	if (process.platform === "darwin") {
		candidates.push(
			join(
				homedir(),
				"Library",
				"Preferences",
				".wrangler",
				"config",
				"default.toml",
			),
		);
	}
	candidates.push(
		join(homedir(), ".config", ".wrangler", "config", "default.toml"),
		join(homedir(), ".wrangler", "config", "default.toml"),
	);
	return candidates;
}

function readWranglerOAuthToken() {
	const configPath = wranglerConfigCandidates().find((p) => existsSync(p));
	if (!configPath) {
		throw new Error(
			"No Wrangler config found. Run `npx wrangler login` or set CLOUDFLARE_API_TOKEN.",
		);
	}

	const content = readFileSync(configPath, "utf8");
	const readString = (key) => {
		const match = content.match(
			new RegExp(`^\\s*${key}\\s*=\\s*"((?:\\\\.|[^"])*)"`, "m"),
		);
		return match?.[1]?.replace(/\\"/g, '"');
	};

	const token = readString("oauth_token");
	if (!token) {
		throw new Error(
			`No oauth_token in ${configPath}. Run \`npx wrangler login\` or set CLOUDFLARE_API_TOKEN.`,
		);
	}

	const expiration = readString("expiration_time");
	if (expiration) {
		const expiresAt = Date.parse(expiration);
		if (Number.isFinite(expiresAt) && expiresAt <= Date.now() + 30_000) {
			throw new Error(
				`Wrangler OAuth token expired at ${expiration}. Run \`npx wrangler whoami\` (or \`npx wrangler login\`) to refresh it, or set CLOUDFLARE_API_TOKEN.`,
			);
		}
	}

	return { token, source: configPath };
}

function resolveAuth() {
	const envToken = process.env.CLOUDFLARE_API_TOKEN?.trim();
	if (envToken) return { token: envToken, source: "CLOUDFLARE_API_TOKEN" };
	return readWranglerOAuthToken();
}

class CloudflareApiError extends Error {
	constructor(method, path, status, errors) {
		const details = (errors ?? [])
			.map((e) => [e.code, e.message].filter(Boolean).join(": "))
			.filter(Boolean)
			.join("; ");
		super(
			`Cloudflare API ${method} ${path} failed (${status})${details ? `: ${details}` : ""}`,
		);
		this.name = "CloudflareApiError";
		this.method = method;
		this.path = path;
		this.status = status;
		this.errors = errors;
	}
}

async function api(token, method, path, body) {
	const response = await fetch(`${API_BASE}${path}`, {
		method,
		headers: {
			Authorization: `Bearer ${token}`,
			...(body ? { "Content-Type": "application/json" } : {}),
		},
		body: body ? JSON.stringify(body) : undefined,
	});

	const payload = await response.json().catch(() => null);
	if (!response.ok || !payload?.success) {
		throw new CloudflareApiError(
			method,
			path,
			response.status,
			payload?.errors,
		);
	}
	return payload.result;
}

function updateVersionOverrideHeaderValue(existing, workerName, versionId) {
	const fresh = `${workerName}="${versionId}"`;
	if (typeof existing !== "string" || existing.trim() === "") return fresh;

	const pairPattern =
		/^\s*([A-Za-z0-9!#$%&'*+.^_`|~-]+)\s*=\s*"((?:[^"\\]|\\.)*)"\s*(?:,\s*|$)/;
	const pairs = [];
	let remainder = existing.trim();

	while (remainder.length > 0) {
		const match = remainder.match(pairPattern);
		if (!match) return fresh;
		pairs.push([match[1], match[2].replace(/\\"/g, '"')]);
		remainder = remainder.slice(match[0].length);
	}
	if (pairs.length === 0) return fresh;

	const index = pairs.findIndex(
		([key]) => key.toLowerCase() === workerName.toLowerCase(),
	);
	if (index >= 0) {
		pairs[index] = [pairs[index][0], versionId];
	} else {
		pairs.unshift([workerName, versionId]);
	}

	return pairs.map(([key, value]) => `${key}="${value}"`).join(", ");
}

function buildUpdatedRule(rule, versionId) {
	const actionParameters = structuredClone(rule.action_parameters ?? {});
	if (!actionParameters.headers) actionParameters.headers = {};

	const headers = actionParameters.headers;
	const existingKey = Object.keys(headers).find(
		(key) => key.toLowerCase() === VERSION_OVERRIDE_HEADER.toLowerCase(),
	);
	const headerKey = existingKey ?? VERSION_OVERRIDE_HEADER;
	const existingEntry =
		existingKey && headers[existingKey] && typeof headers[existingKey] === "object"
			? headers[existingKey]
			: {};
	const oldValue = existingEntry.value;

	headers[headerKey] = {
		...existingEntry,
		operation: "set",
		value: updateVersionOverrideHeaderValue(
			typeof oldValue === "string" ? oldValue : "",
			WORKER_NAME,
			versionId,
		),
	};

	const updatedRule = {
		action: rule.action,
		action_parameters: actionParameters,
		expression: rule.expression,
	};
	for (const key of [
		"id",
		"version",
		"last_updated",
		"description",
		"enabled",
		"ref",
		"logging",
	]) {
		if (rule[key] !== undefined) updatedRule[key] = rule[key];
	}

	return {
		rule: updatedRule,
		headerKey,
		oldValue: typeof oldValue === "string" ? oldValue : null,
		newValue: headers[headerKey].value,
	};
}

function sameVersions(currentVersions, desiredVersions) {
	if (currentVersions.length !== desiredVersions.length) return false;
	const current = new Map(
		currentVersions.map((v) => [v.version_id, v.percentage]),
	);
	return desiredVersions.every(
		(v) => current.get(v.version_id) === v.percentage,
	);
}

function printDeploymentSummary(deployment) {
	if (!deployment) {
		console.log("  (no current deployment)");
		return;
	}
	for (const version of deployment.versions ?? []) {
		console.log(`  ${version.version_id}  ${version.percentage}%`);
	}
}

async function main() {
	const { versionId, dryRun } = parseArgs(process.argv.slice(2));
	const { token, source } = resolveAuth();
	const rulesetToken =
		process.env.CLOUDFLARE_RULESET_TOKEN?.trim() || token;

	console.log(`Worker: ${WORKER_NAME}`);
	console.log(`Target version: ${versionId}`);
	console.log(`Staging host: ${STAGING_HOST}`);
	console.log(`Auth source: ${source}`);
	if (rulesetToken !== token) {
		console.log("Transform Rule auth source: CLOUDFLARE_RULESET_TOKEN");
	}
	if (dryRun) console.log("Mode: dry-run (no changes will be made)");
	console.log("");

	const scriptPath = `/accounts/${ACCOUNT_ID}/workers/scripts/${WORKER_NAME}`;
	const zonePath = `/zones/${ZONE_ID}`;

	// 1. Validate the target version exists.
	let targetVersion;
	try {
		targetVersion = await api(
			token,
			"GET",
			`${scriptPath}/versions/${versionId}`,
		);
	} catch (error) {
		if (error instanceof CloudflareApiError && error.status === 404) {
			throw new Error(
				`Version ${versionId} was not found for Worker ${WORKER_NAME}.`,
			);
		}
		throw error;
	}

	console.log(
		`Target version details: #${targetVersion.number ?? "?"} from ${targetVersion.metadata?.created_on ?? "unknown date"}`,
	);

	// 2. Read the current production deployment.
	const deployments = await api(token, "GET", `${scriptPath}/deployments`);
	const currentDeployment = deployments?.deployments?.[0] ?? deployments?.[0];
	const currentVersions = currentDeployment?.versions ?? [];
	const productionVersions = currentVersions.filter((v) => v.percentage > 0);

	if (productionVersions.length === 0) {
		throw new Error("Could not determine the current production version.");
	}
	if (productionVersions.length > 1) {
		throw new Error(
			"Current deployment already splits production traffic across multiple versions; refusing to modify it automatically.",
		);
	}
	const productionVersion = productionVersions[0];
	const productionTotal = productionVersions.reduce(
		(sum, v) => sum + v.percentage,
		0,
	);
	if (productionTotal !== 100) {
		throw new Error(
			`Current production deployment totals ${productionTotal}%, expected 100%.`,
		);
	}
	if (productionVersion.version_id === versionId) {
		throw new Error(
			`Version ${versionId} is already the production version. Pick a different historical version.`,
		);
	}

	const desiredVersions = [
		{
			version_id: productionVersion.version_id,
			percentage: productionVersion.percentage,
		},
		{ version_id: versionId, percentage: 0 },
	];

	console.log("Current production deployment:");
	printDeploymentSummary(currentDeployment);
	console.log(
		`Production version: ${productionVersion.version_id} (${productionVersion.percentage}%)`,
	);

	const needsDeployment = !sameVersions(currentVersions, desiredVersions);

	// 3. Read and prepare the staging Transform Rule before mutating deployment.
	const rulesetPath = `${zonePath}/rulesets/phases/${RULESET_PHASE}/entrypoint`;
	let ruleset;
	try {
		ruleset = await api(rulesetToken, "GET", rulesetPath);
	} catch (error) {
		if (error instanceof CloudflareApiError && error.status === 403) {
			throw new Error(
				`Cannot read the Transform Rule: the current token lacks Zone Rulesets permission.\n` +
					`Set CLOUDFLARE_RULESET_TOKEN (or CLOUDFLARE_API_TOKEN) to an API token with "Zone > Transform Rules > Edit" and retry.\n` +
					`Original error: ${error.message}`,
			);
		}
		throw error;
	}

	const rule = ruleset?.rules?.find((r) => r.id === RULE_ID);
	if (!rule) {
		const known = (ruleset?.rules ?? []).map((r) => r.id).join(", ") || "(none)";
		throw new Error(
			`Transform Rule ${RULE_ID} was not found in phase ${RULESET_PHASE}. Available rules: ${known}`,
		);
	}

	const updated = buildUpdatedRule(rule, versionId);
	console.log("");
	console.log(`Transform Rule: ${RULE_ID}`);
	console.log(`Rule expression: ${rule.expression}`);
	console.log(
		`Header ${updated.headerKey}: ${updated.oldValue ?? "(unset)"} -> ${updated.newValue}`,
	);

	if (needsDeployment) {
		console.log("");
		console.log("Deployment to create:");
		for (const version of desiredVersions) {
			console.log(`  ${version.version_id}  ${version.percentage}%`);
		}
	} else {
		console.log("");
		console.log("Deployment already includes target at 0%; no deployment change needed.");
	}

	if (dryRun) {
		console.log("");
		console.log("Dry-run complete; nothing was changed.");
		return;
	}

	// 4. Deploy target version at 0% while keeping production at 100%.
	if (needsDeployment) {
		await api(token, "POST", `${scriptPath}/deployments`, {
			strategy: "percentage",
			versions: desiredVersions,
			annotations: {
				"workers/message": `Stage version ${versionId} on ${STAGING_HOST}`,
				"workers/triggered_by": "deployment",
			},
		});
		console.log("Deployment updated.");
	}

	// 5. Update the Transform Rule to point staging at the target version.
	await api(
		rulesetToken,
		"PATCH",
		`${zonePath}/rulesets/${ruleset.id}/rules/${RULE_ID}`,
		updated.rule,
	);
	console.log("Transform Rule updated.");
	console.log("");
	console.log(
		`Done. ${STAGING_HOST} now routes to version ${versionId} (production remains on ${productionVersion.version_id}).`,
	);
}

main().catch((error) => {
	console.error("");
	console.error(`Error: ${error.message}`);
	if (error instanceof CloudflareApiError && error.status === 403) {
		console.error(
			"Hint: ensure the token has Account > Workers Scripts > Edit and Zone > Transform Rules > Edit permissions.",
		);
	}
	process.exitCode = 1;
});
