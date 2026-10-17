// The local harness supplies the owned Anvil manifest, local R2 and SQLite
// bindings. Production's entrypoint and deployment exports remain separate.
export { default } from "./index.js";
export { PublicationDiscoveryJob } from "./publication-job.js";
