const pkgRoot = process.env.SEMREL_PKG_ROOT || "cli";
const pkgName = process.env.SEMREL_PKG_NAME || "acs";
const changelogFile = "CHANGELOG.md";
const assets = [`${pkgRoot}/package.json`, changelogFile];

module.exports = {
  branches: ["main"],
  tagFormat: `${pkgName}@\${version}`,
  plugins: [
    ["@semantic-release/commit-analyzer", { preset: "conventionalcommits" }],
    ["@semantic-release/release-notes-generator", { preset: "conventionalcommits" }],
    ["@semantic-release/changelog", { changelogFile }],
    // npmPublish:false — version is still bumped in package.json, but the
    // package is NOT published to the npm registry (CLI is distributed via the repo).
    ["@semantic-release/npm", { pkgRoot, npmPublish: false }],
    [
      "@semantic-release/git",
      {
        assets,
        message:
          `chore(release): ${pkgName} \${nextRelease.version} [skip ci]\n\n\${nextRelease.notes}`,
      },
    ],
    "@semantic-release/github",
  ],
};
