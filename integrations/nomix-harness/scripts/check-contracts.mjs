import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { assertPluginManifest } from './plugin-manifest.mjs'

const harness = '@nomix-ai/nomix-harness'

export async function checkContracts(read) {
  const pkg = JSON.parse(read('package.json'))
  assert.equal(pkg.name, '@nomix-ai/nomix-ragflow')
  assert.notEqual(pkg.private, true)
  await assertPluginManifest(pkg, read)
  assert.equal(pkg.peerDependenciesMeta?.[harness]?.optional, true, 'The SDK must install without Harness')
  const entries = { '.': 'src/index', './client': 'src/client', './errors': 'src/errors', './types': 'src/types', './plugin': 'plugin/index' }
  for (const module of ['business-identity','service','gateway-provider','manifest','knowledge-contract']) entries['./' + module] = 'plugin/' + module
  assert.equal(pkg.exports['./knowledge-openapi.json'], './contracts/knowledge-gateway.openapi.json')
  for (const [key, file] of Object.entries(entries)) {
    assert.deepEqual(pkg.exports[key], { types: './lib/' + file + '.d.ts', default: './lib/' + file + '.js' })
  }
  assert.deepEqual(Object.keys(pkg.exports).sort(), [
    ...Object.keys(entries), './knowledge-openapi.json', './package.json', './icon', './locale/*.json', './plugin/icon', './plugin/locale/*.json',
  ].sort())
  assert.equal(pkg.nomix.bundle.patch, './plugin/cordis.patch.yml')
  const patch = read(pkg.nomix.bundle.patch).toString('utf8')
  assert.match(patch, /^\s*name:\s*['"]?@nomix-ai\/nomix-ragflow\/plugin['"]?\s*$/mu)
  assert.match(patch, /^\s*disabled:\s*true\s*$/mu)
  return pkg
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const read = path => readFileSync(new URL('../' + path, import.meta.url))
  const pkg = await checkContracts(read)
  const host = JSON.parse(read('node_modules/' + harness + '/package.json'))
  assert.equal(host.version, pkg.engines.nomix)
  console.log('SDK exports and Harness ' + host.version + ' plugin manifest verified')
}
