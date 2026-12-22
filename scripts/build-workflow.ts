import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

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

function main(): void {
  const plistPath = path.join(ROOT_DIR, "workflow", "info.plist");

  // Validate plist syntax using macOS plutil
  execFileSync("/usr/bin/plutil", ["-lint", plistPath], { stdio: "inherit" });

  fs.mkdirSync(DIST_DIR, { recursive: true });
  if (fs.existsSync(OUT_FILE)) {
    fs.unlinkSync(OUT_FILE);
  }

  const stageDir = fs.mkdtempSync(path.join(os.tmpdir(), "ccb-stage-"));
  try {
    fs.copyFileSync(plistPath, path.join(stageDir, "info.plist"));
    fs.copyFileSync(path.join(ROOT_DIR, "package.json"), path.join(stageDir, "package.json"));

    const workflowIcon = path.join(ROOT_DIR, "assets", "icons", "workflow-icon.png");
    if (fs.existsSync(workflowIcon)) {
      fs.copyFileSync(workflowIcon, path.join(stageDir, "icon.png"));
    }

    copyDir(path.join(ROOT_DIR, "config"), path.join(stageDir, "config"));
    copyDir(path.join(ROOT_DIR, "src"), path.join(stageDir, "src"));
    copyDir(path.join(ROOT_DIR, "assets"), path.join(stageDir, "assets"));

    execFileSync("/usr/bin/zip", ["-qr", OUT_FILE, "."], {
      cwd: stageDir,
      stdio: "inherit",
    });

    const stat = fs.statSync(OUT_FILE);
    console.log(`Built ${OUT_FILE} (${Math.round(stat.size / 1024)} KB)`);
  } finally {
    fs.rmSync(stageDir, { recursive: true, force: true });
  }
}

main();
