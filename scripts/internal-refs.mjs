#!/usr/bin/env node
// Internal-reference scanner. No network. No dependencies.
// Edit scripts/internal-refs.config.json to change patterns or the allowlist.
// This file is scanned with everything else, so it must not contain a literal
// blocked value. Sample values live only under tests/internal-refs/fixtures/,
// which the config excludes from a normal scan.

import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const USAGE = `Usage: scripts/check-internal-refs [--json] [--list] [--file <path> ...]

Scan tracked files (and untracked files that are not gitignored) for
internal-only references. Does not use the network.

  --list   Print the files a normal scan would read
  --file   Scan this path even if it sits under an excluded prefix
  --json   Print a JSON report on stdout
  --help   Show this help

Exit 0 when nothing is found, 1 when something is found, 2 on a usage or runtime error.
`

function main() {
  let opts
  try {
    opts = parseArgs(process.argv.slice(2))
  } catch (error) {
    console.error(error.message)
    console.error(USAGE)
    process.exitCode = 2
    return
  }
  if (opts.help) {
    process.stdout.write(USAGE)
    return
  }

  const root = repoRoot()
  const compiled = compileConfig(loadConfig(root))
  if (opts.list) {
    for (const file of normalScanFiles(root, compiled)) process.stdout.write(`${file}\n`)
    return
  }

  const files = opts.files.length > 0
    ? opts.files.map((file) => resolveRequestedFile(root, file))
    : normalScanFiles(root, compiled).map((rel) => ({ rel, abs: path.join(root, rel) }))

  const report = scanFileList(files, compiled)
  if (opts.json) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`)
    if (report.findings.length > 0) writeHuman(report, process.stderr)
  } else {
    writeHuman(report, process.stdout)
  }
  process.exitCode = report.findings.length > 0 ? 1 : 0
}

function parseArgs(argv) {
  const opts = { json: false, list: false, files: [], help: false }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--json') opts.json = true
    else if (arg === '--list') opts.list = true
    else if (arg === '--help' || arg === '-h') opts.help = true
    else if (arg === '--file') {
      const value = argv[i + 1]
      if (!value || value.startsWith('--')) throw new Error('--file needs a path')
      opts.files.push(value)
      i += 1
    } else {
      throw new Error(`unknown argument: ${arg}`)
    }
  }
  return opts
}

function repoRoot() {
  const result = spawnSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' })
  if (result.status !== 0) {
    throw new Error('internal-reference check: run it from inside the git repository')
  }
  return result.stdout.trim()
}

function loadConfig(root) {
  const configPath = path.join(root, 'scripts', 'internal-refs.config.json')
  let text
  try {
    text = fs.readFileSync(configPath, 'utf8')
  } catch (error) {
    throw new Error(`cannot read ${configPath}: ${error.message}`)
  }
  try {
    return JSON.parse(text)
  } catch (error) {
    throw new Error(`cannot parse ${configPath}: ${error.message}`)
  }
}

function compileConfig(config) {
  const excludePathPrefixes = stringList(config.excludePathPrefixes, 'excludePathPrefixes')
  const regexRules = (config.regexRules || []).map((rule, index) => {
    const label = `regexRules[${index}]`
    return {
      ...ruleMeta(rule, label),
      regex: new RegExp(joinParts(rule.parts, label), 'gi'),
    }
  })

  const account = config.awsAccountId
  if (!account || !Number.isInteger(account.digits) || account.digits < 4) {
    throw new Error('awsAccountId.digits must be an integer >= 4')
  }
  const contextWords = (account.contextWords || []).map((word, index) => {
    if (!word || typeof word.word !== 'string' || !word.word) {
      throw new Error(`awsAccountId.contextWords[${index}] needs a word`)
    }
    if (word.mode !== 'token' && word.mode !== 'prefix') {
      throw new Error(`awsAccountId.contextWords[${index}].mode must be token or prefix`)
    }
    return { word: word.word, mode: word.mode }
  })

  const privateIpv4 = config.privateIpv4
  const ranges = (privateIpv4?.ranges || []).map((range, index) => {
    if (!Number.isInteger(range.first)) throw new Error(`privateIpv4.ranges[${index}].first is required`)
    return range
  })

  const ignoredHosts = new Set((config.ignoredHosts || []).map((host) => String(host).toLowerCase()))
  const ignoredIps = new Set(config.ignoredIps || [])

  const blockedSubstrings = (config.blockedHostSubstrings || []).map((item, index) => ({
    ...ruleMeta(item, `blockedHostSubstrings[${index}]`),
    value: joinParts(item.parts, `blockedHostSubstrings[${index}].parts`).toLowerCase(),
  }))

  const blockedSuffixes = (config.blockedHostSuffixes || []).map((item, index) => ({
    ...ruleMeta(item, `blockedHostSuffixes[${index}]`),
    suffix: joinDot(item.parts, `blockedHostSuffixes[${index}].parts`).toLowerCase(),
  }))
  blockedSuffixes.sort((a, b) => b.suffix.length - a.suffix.length)

  const productDomains = (config.productDomains || []).map((item, index) => {
    const label = `productDomains[${index}]`
    const domain = joinDot(item.domain, `${label}.domain`).toLowerCase()
    const allowExact = new Set((item.allowExactHosts || []).map((parts, hostIndex) => (
      joinDot(parts, `${label}.allowExactHosts[${hostIndex}]`).toLowerCase()
    )))
    const restricted = new Map()
    for (const [hostIndex, host] of (item.restrictedHosts || []).entries()) {
      const name = joinDot(host.host, `${label}.restrictedHosts[${hostIndex}].host`).toLowerCase()
      restricted.set(name, {
        allowBareHost: host.allowBareHost !== false,
        pathPrefixes: stringList(host.pathPrefixes, `${label}.restrictedHosts[${hostIndex}].pathPrefixes`),
      })
    }
    return { ...ruleMeta(item, label), domain, allowExact, restricted }
  })

  const allowlist = config.allowlist || {}
  const allowSuffixes = (allowlist.hostSuffixes || []).map((item, index) => (
    joinDot(item.parts, `allowlist.hostSuffixes[${index}].parts`).toLowerCase()
  ))
  const allowHosts = new Set((allowlist.hosts || []).map((host) => String(host).toLowerCase()))
  if (allowlist.githubOrganizationPath !== undefined && typeof allowlist.githubOrganizationPath !== 'string') {
    throw new Error('allowlist.githubOrganizationPath must be a string')
  }

  const compiled = {
    excludePathPrefixes,
    regexRules,
    awsAccountId: { ...ruleMeta(account, 'awsAccountId'), digits: account.digits, contextRadius: account.contextRadius ?? 160, contextWords },
    privateIpv4: { ...ruleMeta(privateIpv4, 'privateIpv4'), ranges },
    ignoredHosts,
    ignoredIps,
    blockedSubstrings,
    blockedSuffixes,
    productDomains,
    allowSuffixes,
    allowHosts,
  }
  compiled.hostRegex = buildHostRegex(compiled)
  return compiled
}

function ruleMeta(rule, label) {
  if (!rule || typeof rule.rule !== 'string' || typeof rule.category !== 'string') {
    throw new Error(`${label} needs rule and category`)
  }
  return {
    rule: rule.rule,
    category: rule.category,
    message: typeof rule.message === 'string' ? rule.message : rule.rule,
  }
}

function stringList(value, label) {
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string' || item.length === 0)) {
    throw new Error(`${label} must be a list of non-empty strings`)
  }
  return value
}

function joinParts(parts, label) {
  if (!Array.isArray(parts) || parts.length === 0 || parts.some((part) => typeof part !== 'string' || part.length === 0)) {
    throw new Error(`${label} must be a list of non-empty strings`)
  }
  return parts.join('')
}

function joinDot(parts, label) {
  if (!Array.isArray(parts) || parts.length === 0 || parts.some((part) => typeof part !== 'string' || part.length === 0 || part.includes('.'))) {
    throw new Error(`${label} must be a list of non-empty strings without dots`)
  }
  return parts.join('.')
}

function buildHostRegex(compiled) {
  const label = '[a-z0-9](?:[a-z0-9_-]{0,61}[a-z0-9])?'
  const dotted = compiled.blockedSuffixes
    .map((item) => item.suffix)
    .filter((suffix) => suffix.includes('.'))
    .concat(compiled.productDomains.map((item) => item.domain))
  const single = compiled.blockedSuffixes
    .map((item) => item.suffix)
    .filter((suffix) => !suffix.includes('.'))
  const alts = []
  if (dotted.length > 0) alts.push(`(?:${label}\\.)*(?:${dotted.map(escapeReg).join('|')})`)
  if (single.length > 0) alts.push(`(?:${label}\\.)+(?:${single.map(escapeReg).join('|')})`)
  for (const item of compiled.blockedSubstrings) {
    const sub = escapeReg(item.value)
    // A label may be exactly the substring. Do not consume its first character separately.
    alts.push(`(?:${label}\\.)*(?=[a-z0-9])[a-z0-9_-]*${sub}[a-z0-9_-]*(?:\\.${label})+`)
  }
  if (alts.length === 0) throw new Error('no hostname rules are configured')
  return new RegExp(`(?<![A-Za-z0-9.-])(${alts.join('|')})(?![A-Za-z0-9_-])`, 'gi')
}

function escapeReg(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function normalScanFiles(root, compiled) {
  const result = spawnSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
    cwd: root,
    encoding: 'utf8',
  })
  if (result.status !== 0) {
    throw new Error(`git ls-files failed: ${result.stderr || ''}`.trim())
  }
  return result.stdout
    .split('\0')
    .filter(Boolean)
    .map((rel) => rel.split('\\').join('/'))
    .filter((rel) => !isExcluded(rel, compiled.excludePathPrefixes))
    .sort()
}

function isExcluded(rel, prefixes) {
  return prefixes.some((prefix) => {
    const normalized = prefix.split('\\').join('/')
    const withSlash = normalized.endsWith('/') ? normalized : `${normalized}/`
    const bare = normalized.replace(/\/$/, '')
    return rel === bare || rel.startsWith(withSlash)
  })
}

function resolveRequestedFile(root, file) {
  const abs = path.resolve(root, file)
  if (!inside(root, abs)) throw new Error(`file is outside the repository: ${file}`)
  let real = abs
  try {
    real = fs.realpathSync(abs)
  } catch (error) {
    throw new Error(`cannot read ${file}: ${error.message}`)
  }
  if (!inside(root, real)) throw new Error(`file is outside the repository: ${file}`)
  return { rel: path.relative(root, abs).split(path.sep).join('/'), abs: real }
}

function inside(root, abs) {
  const resolvedRoot = path.resolve(root)
  const resolved = path.resolve(abs)
  return resolved === resolvedRoot || resolved.startsWith(`${resolvedRoot}${path.sep}`)
}

function scanFileList(files, compiled) {
  const findings = []
  let scannedFiles = 0
  let skippedBinary = 0
  for (const file of files) {
    const buf = fs.readFileSync(file.abs)
    if (buf.includes(0)) {
      skippedBinary += 1
      continue
    }
    scannedFiles += 1
    const text = buf.toString('utf8').replace(/\r\n/g, '\n').replace(/\r/g, '\n')
    for (const finding of scanText(text, compiled)) {
      const pos = position(text, finding.start)
      findings.push({
        path: file.rel,
        line: pos.line,
        column: pos.column,
        category: finding.category,
        rule: finding.rule,
        message: finding.message,
      })
    }
  }
  return { scannedFiles, skippedBinary, findings }
}

function scanText(text, compiled) {
  const findings = []
  for (const rule of compiled.regexRules) {
    for (const match of allMatches(text, rule.regex)) {
      findings.push(makeFinding(match.index, match.index + match[0].length, rule))
    }
  }
  scanAccountIds(text, compiled, findings)
  scanPrivateIps(text, compiled, findings)
  scanHosts(text, compiled, findings)
  findings.sort((a, b) => a.start - b.start || a.rule.localeCompare(b.rule))
  return findings
}

function makeFinding(start, end, rule) {
  return { start, end, rule: rule.rule, category: rule.category, message: rule.message }
}

function allMatches(text, regex) {
  const flags = regex.flags.includes('g') ? regex.flags : `${regex.flags}g`
  return [...text.matchAll(new RegExp(regex.source, flags))]
}

function scanAccountIds(text, compiled, findings) {
  const spec = compiled.awsAccountId
  const regex = new RegExp(`(?<![0-9])(\\d{${spec.digits}})(?![0-9])`, 'g')
  for (const match of allMatches(text, regex)) {
    const start = match.index
    const end = start + match[0].length
    const from = Math.max(0, start - spec.contextRadius)
    const to = Math.min(text.length, end + spec.contextRadius)
    const window = text.slice(from, to)
    if (!spec.contextWords.some((word) => contextWordPresent(window, word))) continue
    findings.push(makeFinding(start, end, spec))
  }
}

function contextWordPresent(window, spec) {
  const word = escapeReg(spec.word)
  const regex = spec.mode === 'prefix'
    ? new RegExp(`(?:^|[^a-z0-9])${word}`, 'i')
    : new RegExp(`(?:^|[^a-z0-9])${word}(?:[^a-z0-9]|$)`, 'i')
  return regex.test(window)
}

function scanPrivateIps(text, compiled, findings) {
  const regex = /(?<![0-9.])(\d{1,3}(?:\.\d{1,3}){3})(?![0-9.])/g
  for (const match of allMatches(text, regex)) {
    const ip = match[1]
    if (compiled.ignoredIps.has(ip)) continue
    const octets = ip.split('.').map((part) => Number(part))
    if (octets.some((octet) => !Number.isInteger(octet) || octet > 255)) continue
    if (!inPrivateRange(octets, compiled.privateIpv4.ranges)) continue
    findings.push(makeFinding(match.index, match.index + ip.length, compiled.privateIpv4))
  }
}

function inPrivateRange(octets, ranges) {
  const [first, second] = octets
  return ranges.some((range) => {
    if (first !== range.first) return false
    if (range.second !== undefined && second !== range.second) return false
    if (range.secondMin !== undefined && (second < range.secondMin || second > range.secondMax)) return false
    return true
  })
}

// Final labels that are source or document extensions. A token such as
// "notes.txt" is a filename, not a hostname, unless it is inside a URL.
const FILENAME_EXTENSIONS = new Set([
  'bash', 'cjs', 'css', 'csv', 'html', 'js', 'json', 'map', 'md', 'mjs',
  'png', 'sh', 'svg', 'toml', 'txt', 'xml', 'yaml', 'yml',
])

function scanHosts(text, compiled, findings) {
  for (const match of allMatches(text, compiled.hostRegex)) {
    const host = match[1]
    const start = match.index
    const hostEnd = start + host.length
    if (isFilenameToken(text, start, host)) continue
    if (coveredByStorageFinding(findings, start, hostEnd)) continue
    const decoration = decorationAfter(text, hostEnd)
    const pathName = resolvedPath(text, start, decoration.path)
    const rule = classifyHost(host, pathName, compiled)
    if (!rule) continue
    if (coveredByStorageFinding(findings, start, hostEnd)) continue
    findings.push(makeFinding(start, hostEnd, rule))
  }
}

function isFilenameToken(text, start, host) {
  const labels = host.toLowerCase().split('.')
  const last = labels[labels.length - 1]
  if (!FILENAME_EXTENSIONS.has(last)) return false
  const before = text.slice(Math.max(0, start - 80), start)
  if (/(?:https?|wss?):\/\/(?:[^\s/?#@]+@)?$/i.test(before)) return false
  if (/\/\/(?:[^\s/?#@]+@)?$/.test(before)) return false
  return true
}

function coveredByStorageFinding(findings, start, end) {
  return findings.some((finding) => finding.category === 's3' && overlaps(finding.start, finding.end, start, end))
}

function overlaps(aStart, aEnd, bStart, bEnd) {
  return aStart < bEnd && bStart < aEnd
}

function decorationAfter(text, end) {
  let index = end
  const port = /^:\d{1,5}/.exec(text.slice(index))
  if (port) index += port[0].length
  if (text[index] !== '/') return { path: '/' }
  const rest = /^\/[^\s<>'")\]?#`]*/.exec(text.slice(index))
  return { path: rest ? rest[0] : '/' }
}

function resolvedPath(text, hostStart, fallbackPath) {
  const before = text.slice(Math.max(0, hostStart - 300), hostStart)
  const scheme = /(?:https?|wss?):\/\/(?:[^\s/?#@]+@)?$/i.exec(before)
  const relative = /\/\/(?:[^\s/?#@]+@)?$/.exec(before)
  if (!scheme && !relative) return fallbackPath || '/'
  const marker = scheme ? scheme[0] : relative[0]
  const urlStart = hostStart - marker.length
  const token = /^[^\s<>'")\]`]+/.exec(text.slice(urlStart))
  if (!token) return fallbackPath || '/'
  let raw = token[0].replace(/[.,;:)>`]+$/g, '')
  if (!scheme) raw = `https:${raw}`
  try {
    return new URL(raw).pathname || '/'
  } catch {
    return fallbackPath || '/'
  }
}

function classifyHost(host, pathName, compiled) {
  const name = host.toLowerCase().replace(/\.$/, '')
  if (!name || compiled.ignoredHosts.has(name) || compiled.ignoredIps.has(name)) return null
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(name)) return null

  for (const item of compiled.blockedSubstrings) {
    if (name.includes(item.value)) return item
  }

  for (const product of compiled.productDomains) {
    if (name !== product.domain && !name.endsWith(`.${product.domain}`)) continue
    if (product.allowExact.has(name)) return null
    const restricted = product.restricted.get(name)
    if (!restricted) return product
    const normalized = normalizePath(pathName || '/')
    if (normalized === '/' && restricted.allowBareHost) return null
    if (restricted.pathPrefixes.some((prefix) => prefixMatches(normalized, prefix))) return null
    return product
  }

  if (compiled.allowHosts.has(name)) return null
  for (const suffix of compiled.allowSuffixes) {
    if (name === suffix || name.endsWith(`.${suffix}`)) return null
  }
  for (const item of compiled.blockedSuffixes) {
    if (hostMatchesSuffix(name, item.suffix)) return item
  }
  return null
}

function hostMatchesSuffix(host, suffix) {
  if (suffix.includes('.')) return host === suffix || host.endsWith(`.${suffix}`)
  return host.endsWith(`.${suffix}`)
}

function normalizePath(pathName) {
  if (!pathName || pathName === '/') return '/'
  const bare = pathName.endsWith('/') ? pathName.slice(0, -1) : pathName
  return bare.startsWith('/') ? bare : `/${bare}`
}

function prefixMatches(pathName, prefix) {
  const normalized = normalizePath(pathName)
  const base = normalizePath(prefix)
  return normalized === base || normalized.startsWith(`${base}/`)
}

function position(text, index) {
  let line = 1
  let column = 1
  for (let i = 0; i < index && i < text.length; i += 1) {
    if (text[i] === '\n') {
      line += 1
      column = 1
    } else {
      column += 1
    }
  }
  return { line, column }
}

function writeHuman(report, stream) {
  if (report.findings.length === 0) {
    stream.write(`Internal reference check passed (${report.scannedFiles} files scanned).\n`)
    return
  }
  stream.write(`Internal reference check failed (${report.findings.length} finding${report.findings.length === 1 ? '' : 's'}).\n\n`)
  for (const finding of report.findings) {
    stream.write(`${finding.path}:${finding.line}:${finding.column} ${finding.category} [${finding.rule}] ${finding.message}\n`)
  }
  stream.write('\nEdit scripts/internal-refs.config.json to change patterns or the allowlist.\n')
  stream.write('tests/internal-refs/fixtures/ is excluded from a normal scan; see CONTRIBUTING.md.\n')
}

try {
  main()
} catch (error) {
  console.error(error.message)
  process.exitCode = 2
}
