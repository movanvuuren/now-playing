// Cuts a release: node release.js 0.1.1 [--no-push]
// Bumps manifest.json and versions.json, rebuilds main.js, commits, tags and pushes.
// Pushing the tag triggers .github/workflows/release.yml, which publishes the GitHub release.
const fs = require("fs");
const { execSync } = require("child_process");

const version = process.argv[2];
const noPush = process.argv.includes("--no-push");
const die = (msg) => { console.error("Error: " + msg); process.exit(1); };
const run = (cmd) => execSync(cmd, { stdio: "inherit" });
const out = (cmd) => execSync(cmd).toString().trim();

if (!/^\d+\.\d+\.\d+$/.test(version || "")) die("usage: node release.js <major.minor.patch> [--no-push]  (no leading v)");
if (out("git status --porcelain")) die("uncommitted changes. Commit or stash them first.");
if (out(`git tag -l ${version}`)) die(`tag ${version} already exists`);
if (out("git rev-parse --abbrev-ref HEAD") !== "main") die("switch to the main branch first");

const manifest = JSON.parse(fs.readFileSync("manifest.json", "utf8"));
manifest.version = version;
fs.writeFileSync("manifest.json", JSON.stringify(manifest, null, 2) + "\n");

const versions = JSON.parse(fs.readFileSync("versions.json", "utf8"));
versions[version] = manifest.minAppVersion;
fs.writeFileSync("versions.json", JSON.stringify(versions, null, 2) + "\n");

run("node build.js");
run("node --check main.js");

run("git add -A");
if (out("git status --porcelain")) run(`git commit -m "Release ${version}"`);
run(`git tag ${version}`);

if (noPush) {
  console.log(`\nTagged ${version} locally. Push with: git push origin main ${version}`);
} else {
  run(`git push origin main ${version}`);
  console.log(`\nPushed. Watch the release build at https://github.com/movanvuuren/now-playing/actions`);
}
