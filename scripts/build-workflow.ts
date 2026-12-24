import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { BROWSERS } from "../config/browsers.ts";

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DIST_DIR = path.join(ROOT_DIR, "dist");
const OUT_FILE = path.join(DIST_DIR, "Chrome-Command-Bar.alfredworkflow");

function copyDir(src: string, dest: string): void {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      copyDir(srcPath, destPath);
    } else {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

/**
 * Syncs `relatedApps` (from config/browsers.ts) and workflow `version`
 * (from package.json) into the staged info.plist so config never drifts.
 */
function renderSyncedPlist(rawPlist: string, version: string): string {
  const allBundleXml = BROWSERS.map(
    (b) => `\t\t\t\t\t<string>${escapeXml(b.bundleId)}</string>`,
  ).join("\n");
  // Exclude Brave from the Opt+S sidebar hotkey so Brave's native shortcut mapping stays untouched
  const chromeOnlyBundleXml = BROWSERS.filter((b) => b.id !== "brave")
    .map((b) => `\t\t\t\t\t<string>${escapeXml(b.bundleId)}</string>`)
    .join("\n");

  let synced = rawPlist.replace(
    /(<key>relatedApps<\/key>\s*<array>)[\s\S]*?(<\/array>[\s\S]*?<key>uid<\/key>\s*<string>([^<]+)<\/string>)/g,
    (_match, open, tail, uid) => {
      const items =
        uid === "A1B2C3D4-1000-4000-8000-000000000010" ? chromeOnlyBundleXml : allBundleXml;
      return `${open}\n${items}\n\t\t\t\t${tail}`;
    },
  );
  synced = synced.replace(
    /(<key>variablesdontexport<\/key>\s*<array\/>\s*<key>version<\/key>\s*<string>)[^<]+(<\/string>)/,
    `$1${escapeXml(version)}$2`,
  );
  return synced;
}

function main(): void {
  const plistPath = path.join(ROOT_DIR, "workflow", "info.plist");
  const pkg = JSON.parse(
    fs.readFileSync(path.join(ROOT_DIR, "package.json"), "utf8"),
  ) as { version: string };

  fs.mkdirSync(DIST_DIR, { recursive: true });
  if (fs.existsSync(OUT_FILE)) {
    fs.unlinkSync(OUT_FILE);
  }

  const stageDir = fs.mkdtempSync(path.join(os.tmpdir(), "ccb-stage-"));
  try {
    const stagedPlist = path.join(stageDir, "info.plist");
    const syncedXml = renderSyncedPlist(fs.readFileSync(plistPath, "utf8"), pkg.version);
    fs.writeFileSync(stagedPlist, syncedXml, "utf8");

    // Validate generated plist syntax using macOS plutil
    execFileSync("/usr/bin/plutil", ["-lint", stagedPlist], { stdio: "inherit" });

    fs.copyFileSync(path.join(ROOT_DIR, "package.json"), path.join(stageDir, "package.json"));

    const workflowIcon = path.join(ROOT_DIR, "assets", "icons", "workflow-icon.png");
    if (fs.existsSync(workflowIcon)) {
      fs.copyFileSync(workflowIcon, path.join(stageDir, "icon.png"));
    }

    copyDir(path.join(ROOT_DIR, "config"), path.join(stageDir, "config"));
    copyDir(path.join(ROOT_DIR, "src"), path.join(stageDir, "src"));
    copyDir(path.join(ROOT_DIR, "assets"), path.join(stageDir, "assets"));
    copyDir(path.join(ROOT_DIR, "ui"), path.join(stageDir, "ui"));

    const stagedScriptsDir = path.join(stageDir, "scripts");
    fs.mkdirSync(stagedScriptsDir, { recursive: true });
    const launchSrc = path.join(ROOT_DIR, "scripts", "launch-panel.sh");
    const launchDest = path.join(stagedScriptsDir, "launch-panel.sh");
    fs.copyFileSync(launchSrc, launchDest);
    fs.chmodSync(launchDest, 0o755);

    const noBinary = process.argv.includes("--no-binary");
    if (!noBinary) {
      const binDir = path.join(ROOT_DIR, "bin");
      const binPath = path.join(binDir, "command-bar");
      const swiftSrc = path.join(ROOT_DIR, "ui", "command-bar.swift");
      const moduleCacheDir = path.join(os.tmpdir(), `ccb-swift-module-cache-${os.userInfo().uid}`);
      fs.mkdirSync(binDir, { recursive: true });
      fs.mkdirSync(moduleCacheDir, { recursive: true, mode: 0o700 });
      const swiftArgs = [
        "-O",
        "-module-cache-path",
        moduleCacheDir,
        swiftSrc,
        "-o",
        binPath,
        "-framework",
        "AppKit",
      ];
      execFileSync("/usr/bin/swiftc", swiftArgs, { stdio: "inherit" });
      const stagedBinDir = path.join(stageDir, "bin");
      fs.mkdirSync(stagedBinDir, { recursive: true });
      const stagedBin = path.join(stagedBinDir, "command-bar");
      fs.copyFileSync(binPath, stagedBin);
      fs.chmodSync(stagedBin, 0o755);
    }

    execFileSync("/usr/bin/zip", ["-qr", OUT_FILE, "."], {
      cwd: stageDir,
      stdio: "inherit",
    });

    const stat = fs.statSync(OUT_FILE);
    console.log(`Built ${OUT_FILE} v${pkg.version} (${Math.round(stat.size / 1024)} KB)`);
  } finally {
    fs.rmSync(stageDir, { recursive: true, force: true });
  }
}

main();
