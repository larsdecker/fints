# Publishing to NPM

This document describes the process for publishing the `fints-lib` and `fints-lib-cli` packages to npm.

## Prerequisites

The GitHub Action authenticates with npm by [trusted publishing](https://docs.npmjs.com/trusted-publishers), so there is no
npm token to store or renew. It has to be set up once for **each** of the two packages:

1. Open the settings of the package on npmjs.com, e.g. https://www.npmjs.com/package/fints-lib/access
2. Add a trusted publisher for GitHub Actions:
    - Organization or user: `larsdecker`
    - Repository: `fints`
    - Workflow filename: `publish.yml`
    - Environment name: leave empty
    - Allowed actions: select `npm publish`

npm does not check the values when saving them, and a new configuration expires unless a version is published with it within
two days. Set it up right before a release.

Once a release succeeded, delete the former `NPM_TOKEN` secret and the token on npmjs.com, and select "Require two-factor
authentication and disallow tokens" in the publishing access of both packages.

## Publishing Methods

### Method 1: Automatic Publishing via GitHub Release

The recommended way to publish is through GitHub Releases:

1. Update the version in both package.json files:
    - `packages/fints/package.json`
    - `packages/fints-cli/package.json`

2. Commit and push the version changes

3. Create a new GitHub Release:
    - Go to the repository's Releases page
    - Click "Draft a new release"
    - Create a new tag (e.g., `v0.5.1`)
    - Add release notes describing the changes
    - Click "Publish release"

4. The GitHub Action will automatically:
    - Build both packages
    - Publish `fints-lib` to npm
    - Publish `fints-lib-cli` to npm

### Method 2: Manual Publishing via Workflow Dispatch

You can also trigger publishing manually:

1. Go to the "Actions" tab in GitHub
2. Select the "Publish to NPM" workflow
3. Click "Run workflow"
4. Choose which package to publish:
    - `all` - Publish both packages
    - `fints-lib` - Publish only the library
    - `fints-lib-cli` - Publish only the CLI
5. Click "Run workflow"

## Version Numbering

Follow semantic versioning (semver):

- **MAJOR** version for incompatible API changes
- **MINOR** version for backwards-compatible functionality additions
- **PATCH** version for backwards-compatible bug fixes

Example: `0.5.0` → `0.5.1` (patch) or `0.6.0` (minor) or `1.0.0` (major)

## Pre-Publishing Checklist

Before publishing, ensure:

- [ ] All tests pass (`yarn test` in both packages or `make test` from root)
- [ ] Linting passes (`yarn lint` at root)
- [ ] Both packages build successfully (`yarn build` in both packages or `make build` from root)
- [ ] Version numbers are updated in both package.json files
- [ ] CHANGELOG is updated (if exists)
- [ ] README files are up to date
- [ ] Dependencies are up to date

**Note:** This project uses Yarn as the package manager for development.

## Post-Publishing Verification

After publishing:

1. Verify packages on npm:
    - https://www.npmjs.com/package/fints-lib
    - https://www.npmjs.com/package/fints-lib-cli

2. Test installation:

    ```bash
    npm install fints-lib
    npm install -g fints-lib-cli
    # or
    yarn add fints-lib
    yarn global add fints-lib-cli
    ```

3. Verify the CLI works:
    ```bash
    fints-lib --help
    ```

## Troubleshooting

### Publishing Fails with an Authentication Error or "404 Not Found"

npm does not accept the workflow as trusted publisher. Check for the affected package that:

- the trusted publisher is configured, not expired, and its values are spelled exactly as above
- `npm publish` is selected as allowed action
- `repository.url` in its `package.json` matches the GitHub repository

If only one of the packages was published, fix the configuration and run the workflow manually for the other one.

### Version Already Exists

If a version is already published, you cannot republish it. You must increment the version number.

## Resources

- [npm Publishing Documentation](https://docs.npmjs.com/cli/v9/commands/npm-publish)
- [Semantic Versioning](https://semver.org/)
- [GitHub Actions Documentation](https://docs.github.com/en/actions)
