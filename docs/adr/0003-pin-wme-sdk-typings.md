# Pin WME SDK typings by versioned URL

- Status: Superseded by the theme ADR 0001 in homerepo:
  [`repos/wme/docs/adr/0001-pin-wme-sdk-typings.md`](../../../docs/adr/0001-pin-wme-sdk-typings.md)
  The body below stays as the historical record of this repo's decision.

Waze publishes `wme-sdk-typings` only as a tarball URL, not on npm. The `latest` URL changes content without notice, so a lockfile hash written for one version fails against the next. We pin one version by its immutable versioned URL (`.../production/<version>/wme-sdk-typings.tgz`) and move the pin only with `npm run update-sdk`, a script that this repo carries at `scripts/update-wme-sdk-typings.mjs`.

Considered options: `latest` URL with periodic lock refresh (breaks cold installs between refreshes); vendored `index.d.ts` committed in the repo (no network or hash, but copies Waze's UNLICENSED file into every clone and updates by hand).

The update script deletes the stale `node_modules/wme-sdk-typings` lock entry before `npm install`. Without that step npm fails with `Invalid Version: v...`, because Waze version strings such as `v2.382-8-g2fdf5cd1cc` are not valid semver. The same script file lives in every WME repo in this setup; a future shared theme folder may later replace the copies with one shared script behind the same `update-sdk` command.
