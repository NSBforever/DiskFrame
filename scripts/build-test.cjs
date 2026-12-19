/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/explicit-function-return-type -- plain CommonJS run by Node, not TypeScript */
// A test build of DiskFrame (installer + win-unpacked) that cannot touch an
// installed DiskFrame. electron-builder derives each name from a different
// setting, so every one is overridden:
//   install folder, .exe, uninstaller   <- win.executableName (productFilename)
//   uninstall registry key              <- appId
//   profile folder %APPDATA%\<name>     <- package name/productName (extraMetadata)
// The app is built with DF_TEST_BUILD=1: it refuses to open a real profile
// and never reads the production update feed (appProfile.ts, updater.ts). The
// installer does not start the app when it finishes and adds no desktop icon.
// The finished build is checked; a mismatch fails the script.
//
//   npm run build:test [-- <outputDir>]      (default dist-test)
const { execFileSync } = require('child_process')
const fs = require('fs')
const path = require('path')
const asar = require('@electron/asar')

const ID = 'diskframe-inttest'
const root = path.join(__dirname, '..')
const out = process.argv[2] || 'dist-test'
const env = { ...process.env, DF_TEST_BUILD: '1' }
const run = (script, args) =>
  execFileSync(process.execPath, [path.join(root, 'node_modules', script), ...args], {
    cwd: root,
    env,
    stdio: 'inherit'
  })

run('electron-vite/bin/electron-vite.js', ['build'])
run('electron-builder/cli.js', [
  '--win',
  'nsis',
  '--publish',
  'never',
  `--config.directories.output=${out}`,
  '--config.appId=com.diskframe.inttest',
  `--config.productName=${ID}`,
  `--config.win.executableName=${ID}`,
  `--config.extraMetadata.name=${ID}`,
  `--config.extraMetadata.productName=${ID}`,
  `--config.nsis.artifactName=${ID}-\${version}-setup.\${ext}`,
  '--config.nsis.runAfterFinish=false',
  '--config.nsis.createDesktopShortcut=false'
])

const unpacked = path.join(root, out, 'win-unpacked')
const app = path.join(unpacked, 'resources', 'app.asar')
const pkg = JSON.parse(asar.extractFile(app, 'package.json').toString())
const main = asar.extractFile(app, path.join('out', 'main', 'index.js')).toString()
const problems = [
  [fs.existsSync(path.join(unpacked, `${ID}.exe`)), `${ID}.exe (sets the install folder)`],
  [!fs.existsSync(path.join(unpacked, 'diskframe.exe')), 'no diskframe.exe'],
  [
    pkg.name === ID && pkg.productName === ID,
    `package name/productName ${ID} (sets the profile folder)`
  ],
  [main.includes('This is a test build'), 'the real-profile guard compiled in (DF_TEST_BUILD)']
].filter(([ok]) => !ok)
if (problems.length) {
  console.error(
    `build-test: NOT ISOLATED, do not install. Missing: ${problems.map(([, m]) => m).join('; ')}`
  )
  process.exit(1)
}
console.log(
  `build-test: isolated. Installs to %LOCALAPPDATA%\\Programs\\${ID}, profile %APPDATA%\\${ID}, ` +
    `refuses %APPDATA%\\diskframe, no production updates. Output: ${out}`
)
