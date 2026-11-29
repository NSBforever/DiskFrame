/** Short git commit hash, baked in at build time by electron.vite.config.ts. */
declare const __DF_COMMIT__: string

/** A file's text, inlined by Vite at build time (driveEject.ps1). */
declare module '*.ps1?raw' {
  const text: string
  export default text
}
