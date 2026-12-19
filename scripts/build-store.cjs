/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/explicit-function-return-type -- plain CommonJS run by Node/electron-builder, not TypeScript */
// Builds the Microsoft Store package (MSIX/.appx) from electron-builder.store.yml.
// Run after `npm run build` (npm run build:store does both).
//
// The package identity must match the app's Product identity in Partner Center
// exactly, or the upload is refused. It comes from environment variables so no
// account-specific value is committed:
//   MSSTORE_IDENTITY_NAME   Package/Identity/Name
//   MSSTORE_PUBLISHER       Package/Identity/Publisher   (CN=...)
//   MSSTORE_PUBLISHER_NAME  Package/Properties/PublisherDisplayName
// The package is left unsigned: Microsoft signs it after certification.
const { build } = require('electron-builder')

const need = ['MSSTORE_IDENTITY_NAME', 'MSSTORE_PUBLISHER', 'MSSTORE_PUBLISHER_NAME']
const missing = need.filter((k) => !process.env[k])
if (missing.length) {
  console.error(
    `Set ${missing.join(', ')} (Partner Center -> Product identity) before building the Store package.`
  )
  process.exit(1)
}
const {
  MSSTORE_IDENTITY_NAME: identityName,
  MSSTORE_PUBLISHER: publisher,
  MSSTORE_PUBLISHER_NAME: publisherDisplayName
} = process.env
if (!/^[A-Za-z0-9.-]{3,50}$/.test(identityName)) {
  console.error(
    'MSSTORE_IDENTITY_NAME may hold only letters, digits, "." and "-" (3-50 characters).'
  )
  process.exit(1)
}
if (!/^CN=/.test(publisher)) {
  console.error(
    'MSSTORE_PUBLISHER must be the full publisher string from Partner Center, starting with CN=.'
  )
  process.exit(1)
}

build({
  win: ['appx'],
  publish: 'never',
  config: {
    extends: './electron-builder.store.yml',
    appx: { identityName, publisher, publisherDisplayName }
  }
}).then(
  (files) => console.log(files.filter((f) => /\.(appx|msix)$/i.test(f)).join('\n')),
  (err) => {
    console.error(err)
    process.exit(1)
  }
)
