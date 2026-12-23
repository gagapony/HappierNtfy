import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

export function buildAcpBackendDefinition({ worker, bridgePath, nowMs = Date.now() }) {
  return {
    id: `worker-${worker.id}`,
    name: `worker-${worker.id}`,
    title: worker.title,
    command: process.execPath,
    args: [bridgePath, "--worker", worker.id],
    env: {},
    capabilities: {
      supportsLoadSession: false,
      supportsModes: "no",
      supportsModels: "no",
      supportsConfigOptions: "no",
      promptImageSupport: "no"
    },
    transportProfile: "generic",
    createdAt: nowMs,
    updatedAt: nowMs
  };
}

export function mergeBackends(rawSettings, definitions, nowMs = Date.now()) {
  const raw = rawSettings && typeof rawSettings === "object" && !Array.isArray(rawSettings) ? rawSettings : {};
  const current = raw.acpCatalogSettingsV1 && typeof raw.acpCatalogSettingsV1 === "object" && !Array.isArray(raw.acpCatalogSettingsV1)
    ? raw.acpCatalogSettingsV1
    : {};
  const existingBackends = Array.isArray(current.backends) ? current.backends : [];
  const nextBackends = existingBackends.map((b) => (b && typeof b === "object" ? { ...b } : b));
  for (const def of definitions) {
    const idx = nextBackends.findIndex((b) => b && b.id === def.id);
    const next = {
      ...def,
      createdAt: idx >= 0 ? nextBackends[idx].createdAt ?? nowMs : def.createdAt ?? nowMs,
      updatedAt: nowMs
    };
    if (idx >= 0) nextBackends[idx] = next;
    else nextBackends.push(next);
  }
  return {
    ...raw,
    acpCatalogSettingsV1: { ...current, v: 2, backends: nextBackends }
  };
}

function findExportAlias(source, localName) {
  const idx = source.lastIndexOf("export {");
  if (idx < 0) return null;
  const block = source.slice(idx);
  const m = block.match(new RegExp(`\\b${localName} as ([A-Za-z0-9_$]+)`));
  return m ? m[1] : null;
}

async function loadHappierCliUpdater(distDir) {
  const entries = await fs.readdir(distDir);
  const apiFile = entries.find((n) => /^api-.*\.mjs$/.test(n));
  const persistenceFile = entries.find((n) => /^persistence-.*\.mjs$/.test(n));
  if (!apiFile) {
    throw new Error(`Unable to locate Happier CLI api bundle in ${distDir}; add backends manually in Happier settings (see README)`);
  }
  const apiPath = path.join(distDir, apiFile);
  const apiSource = await fs.readFile(apiPath, "utf8");
  const updateAlias = findExportAlias(apiSource, "updateAccountSettingsV2WithRetry");
  if (!updateAlias) {
    throw new Error(`Unable to locate updateAccountSettingsV2WithRetry export in Happier CLI at ${distDir}; add backends manually in Happier settings (see README)`);
  }
  const apiMod = await import(pathToFileURL(apiPath).href);
  const updateAccountSettingsV2WithRetry = apiMod[updateAlias];
  if (typeof updateAccountSettingsV2WithRetry !== "function") {
    throw new Error(`Happier CLI export ${updateAlias} is not a function; add backends manually in Happier settings (see README)`);
  }
  let readCredentials = null;
  if (persistenceFile) {
    const pPath = path.join(distDir, persistenceFile);
    const pSource = await fs.readFile(pPath, "utf8");
    const credAlias = findExportAlias(pSource, "readCredentials");
    if (credAlias) {
      const pMod = await import(pathToFileURL(pPath).href);
      readCredentials = pMod[credAlias];
    }
  }
  return { updateAccountSettingsV2WithRetry, readCredentials };
}

export async function upsertAcpBackends({ definitions, deps = {} }) {
  const updateFn = deps.updateAccountSettings ?? (async ({ mutate }) => {
    const distDir = deps.cliDistDir ?? process.env.HAPPIER_CLI_DIST_DIR ?? path.join(os.homedir(), ".happier", "cli", "current", "package-dist");
    const { updateAccountSettingsV2WithRetry, readCredentials } = await loadHappierCliUpdater(distDir);
    const readCreds = deps.readCredentials ?? readCredentials;
    if (typeof readCreds !== "function") {
      throw new Error(`Unable to locate readCredentials export in Happier CLI at ${distDir}; add backends manually in Happier settings (see README)`);
    }
    const credentials = await readCreds();
    if (!credentials) {
      throw new Error("Not signed in to Happier; run `happier auth login` first, or add backends manually in Happier settings");
    }
    await updateAccountSettingsV2WithRetry({ credentials, mutate: (raw) => mergeBackends(raw, definitions) });
  });
  await updateFn({ mutate: (raw) => mergeBackends(raw, definitions) });
  return { updated: true };
}
