# Materialize bundled Client packages for profile resolution

DSH discovers Client plugins by resolving each Host entry's package name relative to the profile. A file URL can load a Host entry, but it cannot be resolved as `<package>/package.json` and is therefore omitted from the Client graph. Desktop composition must retain the bundled provider and update plugin's package names.

Before starting the published CLI, Desktop copies the two verified bundles' `package.json`, Host entry and Client bundle into Desktop-owned package directories under `Harness Home/node_modules/@cyunlab/`. Standard profile resolution can find these ancestor packages without npm publication, network installation or changes to the user's profile manifest. A fixed ownership marker distinguishes these generated caches from user-owned packages; Desktop refreshes only its own files and rejects symlinked paths or unowned conflicting directories. The installation's Runtime closure remains the source of truth.

The native launcher and packaged-CLI smoke path implement the same contract. Acceptance checks must inspect the actual Web boot manifest for both package names, as successful HTML delivery alone does not establish that the Client services are loaded.
