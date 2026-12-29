#!/usr/bin/env bun
import { $ } from "bun";
import { createHash } from "node:crypto";
import {
  chmodSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { DIST_OUT_DIR, DISTRIBUTION_PKG_JSON } from "./lib/paths.ts";
import { readDistributionPackage } from "./lib/package.ts";

const NODE_VERSION = "22.14.0";

// Git Bash can shadow the Windows tar that supports zip archives.
const windowsTar = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe");

const PLATFORMS: Record<string, Record<string, { node: string; rust: string }>> = {
  darwin: { arm64: { node: "darwin-arm64", rust: "aarch64-apple-darwin" }, x86_64: { node: "darwin-x64", rust: "x86_64-apple-darwin" } },
  linux: { x86_64: { node: "linux-x64", rust: "x86_64-unknown-linux-gnu" }, arm64: { node: "linux-arm64", rust: "aarch64-unknown-linux-gnu" } },
  windows: { x86_64: { node: "win-x64", rust: "x86_64-pc-windows-msvc" }, arm64: { node: "win-arm64", rust: "aarch64-pc-windows-msvc" } },
};

const STAGING_DIR = join(DIST_OUT_DIR, "platform-staging");
const TARBALLS_DIR = join(DIST_OUT_DIR, "platform-tarballs");

function log(m: string) { console.log("[platform-tarballs] " + m); }

function tripleName(os: string, arch: string): string {
  const m: Record<string, Record<string, string>> = {
    darwin: { arm64: "darwin-arm64", x86_64: "darwin-x64" },
    linux: { x86_64: "linux-x64", arm64: "linux-arm64" },
    windows: { x86_64: "win-x64", arm64: "win-arm64" },
  };
  return m[os]?.[arch] ?? (() => { throw new Error("Unknown " + os + " " + arch); })();
}

async function downloadNode(stagingDir: string, nodeTriple: string) {
  mkdirSync(stagingDir, { recursive: true });
  const d = join(stagingDir, "node");
  if (existsSync(d)) rmSync(d, { recursive: true, force: true });
  const isWin = nodeTriple.startsWith("win-");
  const ext = isWin ? "zip" : "tar.gz";
  const url = "https://nodejs.org/dist/v" + NODE_VERSION + "/node-v" + NODE_VERSION + "-" + nodeTriple + "." + ext;
  const archive = join(stagingDir, "node." + ext);
  log("Downloading Node.js " + NODE_VERSION + " for " + nodeTriple + "...");
  await $`curl -fsSL ${url} -o ${archive}`;
  mkdirSync(d, { recursive: true });
  const e = join(stagingDir, "node-v" + NODE_VERSION + "-" + nodeTriple);
  if (isWin) {
    if (process.platform === "win32") await $`${windowsTar} -xf ${archive} -C ${stagingDir}`;
    else await $`unzip -o ${archive} -d ${stagingDir}`.quiet();
    if (existsSync(e)) {
      const binDir = join(d, "bin");
      mkdirSync(binDir, { recursive: true });
      if (existsSync(join(e, "node.exe"))) {
        cpSync(join(e, "node.exe"), join(binDir, "node.exe"));
      }
      // Copy npm/npx wrapper scripts so the CLI launchers work.
      for (const script of ["npm", "npm.cmd", "npx", "npx.cmd"]) {
        const s = join(e, script);
        if (existsSync(s)) cpSync(s, join(binDir, script));
      }
      // Windows Node.js zip has a flat layout: node_modules/ at the root
      // (no lib/ prefix like the Unix tarball).  Copy into lib/ so that
      // installNative() can find npm at lib/node_modules/npm/bin/npm-cli.js.
      const nm = join(e, "node_modules");
      if (existsSync(nm)) {
        const libDir = join(d, "lib");
        cpSync(nm, join(libDir, "node_modules"), { recursive: true });
      }
      chmodSync(join(binDir, "node.exe"), 0o755);
      rmSync(e, { recursive: true, force: true });
    }
  } else {
    await $`tar xzf ${archive} -C ${stagingDir}`;
    if (existsSync(e)) {
      for (const sub of ["bin", "lib"]) { const s = join(e, sub); if (existsSync(s)) cpSync(s, join(d, sub), { recursive: true, verbatimSymlinks: true }); }
      chmodSync(join(d, "bin", "node"), 0o755);
      rmSync(e, { recursive: true, force: true });
    }
  }
  if (!existsSync(join(d, "bin", isWin ? "node.exe" : "node"))) throw new Error("No Node.js program in " + url);
  rmSync(archive, { force: true });
  log("Node.js vendored at " + d);
}

/** `cli/` repeats the npm layout, so the CLI finds its runtime the same way in both. */
export function copyArtifacts(stagingDir: string, rustTriple: string, distDir = DIST_OUT_DIR) {
  const u = join(stagingDir, "ujima");
  for (const entry of ["cli.js", "manifest.json", "runtime"]) {
    cpSync(join(distDir, entry), join(u, "cli", entry), { recursive: true });
  }
  // The npm package carries rg and fd for every platform. A bundle needs one.
  for (const tool of ["rg", "fd"]) {
    const dir = join(u, "cli/runtime/api/bin", tool);
    if (!existsSync(join(dir, rustTriple))) throw new Error("No " + tool + " for " + rustTriple + " in the API runtime");
    for (const triple of readdirSync(dir)) {
      if (triple !== rustTriple) rmSync(join(dir, triple), { recursive: true });
    }
  }
  // The helper to use Mac apps exists for Macs only.
  const helper = join(u, "cli/runtime/api/bin/computer");
  if (rustTriple.includes("darwin")) {
    if (!existsSync(join(helper, rustTriple))) throw new Error("No computer helper for " + rustTriple + " in the API runtime");
    for (const triple of readdirSync(helper)) if (triple !== rustTriple) rmSync(join(helper, triple), { recursive: true });
  } else {
    rmSync(helper, { recursive: true, force: true });
  }
  // The launchers must not set UJIMA_HOME: that is the user's data folder.
  if (rustTriple.includes("windows")) {
    writeFileSync(join(u, "ujima.bat"), "@echo off\r\nsetlocal\r\nset \"UJIMA_ROOT=%~dp0\"\r\nset \"PATH=%UJIMA_ROOT%node\\bin;%PATH%\"\r\n\"%UJIMA_ROOT%node\\bin\\node.exe\" \"%UJIMA_ROOT%cli\\cli.js\" %*\r\n");
    writeFileSync(join(u, "ujima.ps1"), "$root = $PSScriptRoot\r\n$env:PATH = \"$root\\node\\bin;$env:PATH\"\r\n& \"$root\\node\\bin\\node.exe\" \"$root\\cli\\cli.js\" @args\r\n");
  } else {
    // Homebrew and Docker start this through a link, so resolve it first.
    writeFileSync(join(u, "ujima"), "#!/usr/bin/env bash\nset -euo pipefail\nroot=\"$(dirname \"$(readlink -f \"$0\")\")\"\nexport PATH=\"$root/node/bin:$PATH\"\nexec \"$root/node/bin/node\" \"$root/cli/cli.js\" \"$@\"\n", { mode: 0o755 });
  }
}

/** Installs the npm package's native modules for the target, which may not be this machine's platform. */
async function installNative(ujimaDir: string, nodeTriple: string) {
  const [platform, arch] = nodeTriple.replace("win-", "win32-").split("-");
  const npm = join(ujimaDir, "node/lib/node_modules/npm/bin/npm-cli.js");
  log("Installing native modules for " + nodeTriple + "...");
  await $`node ${npm} install --omit=dev --no-package-lock --no-audit --no-fund --os=${platform} --cpu=${arch}`
    .cwd(ujimaDir)
    // prebuild-install, which better-sqlite3 uses, reads the target from these.
    .env({ ...process.env, npm_config_platform: platform, npm_config_arch: arch, npm_config_target: NODE_VERSION });
}

async function makeArchive(stagingDir: string, triple: string, version: string, isWin: boolean) {
  mkdirSync(TARBALLS_DIR, { recursive: true });
  const ext = isWin ? "zip" : "tar.gz";
  const name = "ujima-" + version + "-" + triple + "." + ext;
  const p = join(TARBALLS_DIR, name);
  log("Creating " + name + "...");
  if (isWin) {
    if (process.platform === "win32") await $`${windowsTar} -a -cf ${p} -C ${stagingDir} ujima`;
    else await $`zip -qr ${p} ujima`.cwd(stagingDir);
  } else {
    await $`tar czf ${p} -C ${stagingDir} ujima`;
  }
  writeFileSync(p + ".sha256", createHash("sha256").update(readFileSync(p)).digest("hex"));
  log("Created " + name + " (" + (statSync(p).size / 1024 / 1024).toFixed(1) + " MB)");
}

async function assemble(os: string, arch: string, version: string) {
  const cfg = PLATFORMS[os]?.[arch];
  if (!cfg) throw new Error("Unsupported: " + os + " " + arch);
  const triple = tripleName(os, arch);
  const sd = join(STAGING_DIR, triple);
  if (existsSync(sd)) rmSync(sd, { recursive: true, force: true });
  mkdirSync(sd, { recursive: true });
  log("Assembling " + triple + "...");
  await downloadNode(join(sd, "ujima"), cfg.node);
  copyArtifacts(sd, cfg.rust);
  const { dependencies } = JSON.parse(readFileSync(DISTRIBUTION_PKG_JSON, "utf8"));
  writeFileSync(join(sd, "ujima", "package.json"), JSON.stringify({ name: "ujima-agents", version, private: true, dependencies }, null, 2) + "\n");
  await installNative(join(sd, "ujima"), cfg.node);
  await makeArchive(sd, triple, version, os === "windows");
}

async function main() {
  const version = readDistributionPackage().version;
  if (!existsSync(DIST_OUT_DIR)) { console.error("Run release:dist first"); process.exit(1); }
  const args = process.argv.slice(2);
  const platforms: [string, string][] = args.length >= 2 ? [[args[0], args[1]]] : [["darwin", "arm64"], ["darwin", "x86_64"], ["linux", "x86_64"], ["linux", "arm64"], ["windows", "x86_64"], ["windows", "arm64"]];
  for (const [os, arch] of platforms) await assemble(os, arch, version);
}

if (import.meta.main) await main();
