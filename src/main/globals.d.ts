/** Short git commit hash, baked in at build time by electron.vite.config.ts. */
declare const __DF_COMMIT__: string
/** PostHog EU project key from the build environment (DF_POSTHOG_KEY); '' = analytics never sends. */
declare const __DF_POSTHOG_KEY__: string
/** true only in builds from scripts/build-test.cjs (DF_TEST_BUILD=1): own profile, no production updates. */
declare const __DF_TEST_BUILD__: boolean

/** A file's text, inlined by Vite at build time (driveEject.ps1). */
declare module '*.ps1?raw' {
  const text: string
  export default text
}
