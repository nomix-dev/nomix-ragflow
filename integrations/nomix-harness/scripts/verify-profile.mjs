import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { smokeInstalledProfile } from './profile-smoke.mjs'

const [input] = process.argv.slice(2)
if (!input) throw new Error('usage: node scripts/verify-profile.mjs <tarball>')
const tarball = resolve(input)
const packageRoot = fileURLToPath(new URL('..', import.meta.url))
const require = createRequire(join(packageRoot, 'package.json'))
const harnessManifestPath = require.resolve('@nomix-ai/nomix-harness/package.json')
const harnessRoot = dirname(harnessManifestPath)
const harnessManifest = JSON.parse(await readFile(harnessManifestPath, 'utf8'))
const cliEntry = typeof harnessManifest.bin === 'string' ? harnessManifest.bin : harnessManifest.bin?.nomix
if (typeof cliEntry !== 'string') throw new Error('installed Harness package does not expose the nomix CLI')
const cli = resolve(harnessRoot, cliEntry)
const home = await mkdtemp(join(tmpdir(), 'nomix-ragflow-profile-'))
const env = { ...process.env, NOMIX_HOME: home }
const runCli = args => execFileSync(process.execPath, [cli, ...args], {
  cwd: home,
  env,
  stdio: 'inherit',
  timeout: 180_000,
  killSignal: 'SIGKILL',
})

try {
  runCli(['plugin', '--profile', 'ragflow-audit', 'add', tarball])

  const profileDir = join(home, 'profiles', 'ragflow-audit')
  const manifest = JSON.parse(await readFile(join(profileDir, 'package.json'), 'utf8'))
  if (manifest.dependencies?.['@nomix-ai/nomix-ragflow'] === undefined) throw new Error('profile dependency was not installed')
  if (!manifest.nomix?.profile?.bundles?.includes('@nomix-ai/nomix-ragflow')) throw new Error('installed bundle was not added to the profile layer stack')

  const dump = execFileSync(process.execPath, [cli, '--profile', 'ragflow-audit', '--dump-default-config'], {
    cwd: home,
    env,
    encoding: 'utf8',
    timeout: 30_000,
    killSignal: 'SIGKILL',
  })
  const rows = dump.split(/\r?\n(?=- id: )/u)
  const rowFor = id => rows.find(row => row.split(/\r?\n/u, 1)[0]?.trim() === `- id: ${id}`)
  const compositionRow = rowFor('knowledge')
  if (!compositionRow) throw new Error('Missing knowledge plugin')
  if (!/name:\s*['"]?@nomix-ai\/nomix-ragflow\/plugin['"]?/.test(compositionRow)) throw new Error('composed profile does not load the plugin subpath')
  if (!/disabled:\s*true/.test(compositionRow)) throw new Error('bundle must install disabled until deployment configuration is supplied')

  await smokeInstalledProfile({ home, profileDir, cli, env, runCli, harnessVersion: harnessManifest.version })
  console.log('nomix plugin installed, activated, invoked and unloaded in the real CLI profile')
} finally {
  await rm(home, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
}
