// Builds resources/geo/cities.tsv (see src/main/placeNames.ts) from GeoNames.
//
//   node scripts/build-gazetteer.mjs <cities1000.txt> <admin1CodesASCII.txt> [out]
//
// Inputs: https://download.geonames.org/export/dump/cities1000.zip (unzipped)
// and admin1CodesASCII.txt from the same folder. GeoNames data is CC BY 4.0:
// keep the attribution in resources/THIRD_PARTY_NOTICES.txt when updating.
import fs from 'node:fs'
import path from 'node:path'
import readline from 'node:readline'

const [citiesPath, admin1Path, outPath = 'resources/geo/cities.tsv'] = process.argv.slice(2)
if (!citiesPath || !admin1Path) {
  console.error('usage: node scripts/build-gazetteer.mjs <cities1000.txt> <admin1CodesASCII.txt> [out]')
  process.exit(1)
}

const admin1 = new Map()
for (const line of fs.readFileSync(admin1Path, 'utf8').split('\n')) {
  const f = line.split('\t')
  if (f.length >= 2) admin1.set(f[0], f[1])
}

// Historical, abandoned or destroyed places are not where anyone took a photo.
const SKIP = new Set(['PPLH', 'PPLQ', 'PPLW', 'PPLCH'])

const out = []
const rl = readline.createInterface({ input: fs.createReadStream(citiesPath, 'utf8'), crlfDelay: Infinity })
for await (const line of rl) {
  const f = line.split('\t')
  if (f.length < 15 || SKIP.has(f[7])) continue
  const lat = Number(f[4])
  const lng = Number(f[5])
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue
  const [name, region] = [f[1], admin1.get(`${f[8]}.${f[10]}`) ?? ''].map((s) =>
    s.replace(/[\t\r\n]/g, ' ').trim()
  )
  out.push([name, region, f[8], lat.toFixed(4), lng.toFixed(4), Number(f[14]) || 0].join('\t'))
}
fs.mkdirSync(path.dirname(outPath), { recursive: true })
fs.writeFileSync(outPath, out.join('\n') + '\n')
console.log(`${out.length} places -> ${outPath} (${(fs.statSync(outPath).size / 1e6).toFixed(1)} MB)`)
