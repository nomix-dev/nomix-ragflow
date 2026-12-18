import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readdirSync } from 'node:fs'
import { checkContracts } from './check-contracts.mjs'

const [tarball] = process.argv.slice(2)
if (!tarball) throw new Error('usage: node scripts/audit-tarball.mjs <tarball>')
const entries = execFileSync('tar', ['-tf', tarball], { encoding: 'utf8' }).trim().split(/\r?\n/u)
const read = path => execFileSync('tar', ['-xOf', tarball, 'package/' + path.replace(/^\.\//u, '')])
await checkContracts(read)

const required = [
  'package.json', 'LICENSE', 'README.md', 'README.zh.md', 'contracts/SERVER-SDK.md', 'contracts/GATEWAY-INTEGRATION.md', 'contracts/knowledge-gateway.openapi.json',
  'plugin/cordis.patch.yml', 'resources/icon.svg',
  'resources/locale/en.json', 'resources/locale/zh.json',
  'resources/plugin/locale/en.json', 'resources/plugin/locale/zh.json',
]
// Derive internal modules from the current source so stale build output cannot ship.
for (const dir of ['src', 'plugin']) {
  for (const file of readdirSync(new URL('../' + dir + '/', import.meta.url), { recursive: true })) {
    if (!file.endsWith('.ts') || file.endsWith('.d.ts')) continue
    const base = 'lib/' + dir + '/' + file.slice(0, -3).replaceAll('\\', '/')
    required.push(base + '.js', base + '.d.ts')
  }
}
assert.deepEqual(entries.sort(), required.map(file => 'package/' + file).sort(), 'Unexpected or missing package files')
for (const file of required.filter(file => file.startsWith('lib/'))) {
  const text = read(file).toString('utf8')
  assert.doesNotMatch(text, /ragflow-[a-z0-9]{32,}/iu, 'Possible embedded credential in ' + file)
  for (const [, specifier] of text.matchAll(/(?:from\s+|import\s*(?:\(\s*)?)['"](@nomix-ai\/[^'"]+)['"]/gu)) {
    assert.ok(file.startsWith('lib/plugin/') && /^@nomix-ai\/nomix-harness\/plugin(?:\/|$)/u.test(specifier),
      'Unexpected Nomix dependency in ' + file + ': ' + specifier)
  }
}
console.log('Audited ' + entries.length + ' packed files')
