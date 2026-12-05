import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const script = path.join(root, 'scripts', 'check-internal-refs')
const cases = JSON.parse(fs.readFileSync(path.join(root, 'tests', 'internal-refs', 'cases.json'), 'utf8'))

function run(args) {
  return spawnSync('bash', [script, ...args], { cwd: root, encoding: 'utf8' })
}

function scan(file) {
  const result = run(['--json', '--file', file])
  assert.notEqual(result.status, 2, result.stderr)
  let body
  try {
    body = JSON.parse(result.stdout)
  } catch {
    assert.fail(`expected JSON from the scanner\n${result.stderr}\n${result.stdout}`)
  }
  return { result, body }
}

function rulesOf(body, rule) {
  return body.findings.filter((finding) => finding.rule === rule)
}

test('blocked fixtures trip the matching rule', () => {
  for (const item of cases.blocked) {
    const file = `tests/internal-refs/fixtures/blocked/${item.file}`
    const { result, body } = scan(file)
    const hits = rulesOf(body, item.rule)
    assert.equal(result.status, 1, `${file} should fail\n${result.stderr}`)
    assert.ok(
      hits.length >= item.min,
      `${file} expected at least ${item.min} ${item.rule} finding(s), got ${hits.length}: ${body.findings.map((finding) => finding.rule).join(', ')}`,
    )
  }
})

test('allowlisted fixtures pass', () => {
  for (const name of cases.allowed) {
    const file = `tests/internal-refs/fixtures/allowed/${name}`
    const { result, body } = scan(file)
    assert.equal(result.status, 0, `${file} should pass\n${result.stderr}`)
    assert.deepEqual(
      body.findings.map((finding) => `${finding.rule}:${finding.line}`),
      [],
      file,
    )
  }
})

test('json output redacts the raw account id', () => {
  const file = 'tests/internal-refs/fixtures/blocked/aws-account-id.txt'
  const raw = fs.readFileSync(path.join(root, file), 'utf8')
  const id = raw.match(/\d{12}/)[0]
  const { result } = scan(file)
  assert.equal(result.stdout.includes(id), false)
  assert.equal(result.stderr.includes(id), false)
})

test('a normal scan skips the fixtures directory', () => {
  const listed = run(['--list'])
  assert.equal(listed.status, 0, listed.stderr)
  assert.equal(listed.stdout.includes('tests/internal-refs/fixtures/'), false)
  const { result, body } = scanListedRepo()
  assert.equal(result.status, 0, result.stderr)
  assert.equal(body.findings.some((finding) => finding.path.includes('tests/internal-refs/fixtures/')), false)
})

test('the repository itself passes', () => {
  const { result, body } = scanListedRepo()
  assert.equal(result.status, 0, `${result.stderr}\n${result.stdout}`)
  assert.equal(body.findings.length, 0)
  assert.ok(body.scannedFiles > 0)
})

test('the fixture exclusion is written down next to the samples and in the policy', () => {
  const config = JSON.parse(fs.readFileSync(path.join(root, 'scripts', 'internal-refs.config.json'), 'utf8'))
  assert.ok(config.excludePathPrefixes.includes('tests/internal-refs/fixtures/'))
  const contributing = fs.readFileSync(path.join(root, 'CONTRIBUTING.md'), 'utf8')
  const readme = fs.readFileSync(path.join(root, 'tests', 'internal-refs', 'README.md'), 'utf8')
  assert.match(contributing, /tests\/internal-refs\/fixtures\//)
  assert.match(contributing, /excluded/i)
  assert.match(readme, /excludePathPrefixes/)
  assert.match(readme, /excluded/i)
})

test('the allowlist names the public hosts', () => {
  const config = JSON.parse(fs.readFileSync(path.join(root, 'scripts', 'internal-refs.config.json'), 'utf8'))
  assert.equal(config.allowlist.githubOrganizationPath, '/MyContentZone')
  for (const host of ['github.com', 'developer.mozilla.org', 'docs.github.com', 'docs.aws.amazon.com', 'nodejs.org']) {
    assert.ok(config.allowlist.hosts.includes(host), host)
  }
  const suffixes = config.allowlist.hostSuffixes.map((item) => item.parts.join('.')).sort()
  assert.deepEqual(suffixes, ['example.com', 'example.net', 'example.org'])
  const app = config.productDomains[0].restrictedHosts[0]
  assert.deepEqual(app.pathPrefixes, ['/api/public/v1', '/mcp', '/oauth', '/.well-known', '/developers'])
  assert.equal(app.allowBareHost, true)
})

test('the workflow is pull_request and main, read-only, and pins checkout and gitleaks', () => {
  const yaml = fs.readFileSync(path.join(root, '.github', 'workflows', 'ci.yml'), 'utf8')
  assert.match(yaml, /pull_request:/)
  assert.match(yaml, /push:/)
  assert.match(yaml, /branches:\s*\[main\]/)
  assert.match(yaml, /contents:\s*read/)
  assert.match(yaml, /uses:\s*actions\/checkout@[0-9a-f]{40}/)
  assert.match(yaml, /sha256sum -c -/)
  assert.match(yaml, /gitleaks detect/)
  assert.match(yaml, /scripts\/check-internal-refs/)
  assert.doesNotMatch(yaml, /secrets\./)
  assert.doesNotMatch(yaml, /contents:\s*write/)
})

function scanListedRepo() {
  const result = run(['--json'])
  assert.notEqual(result.status, 2, result.stderr)
  return { result, body: JSON.parse(result.stdout) }
}
