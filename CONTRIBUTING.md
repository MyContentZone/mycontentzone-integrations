# Contributing

## Internal reference check

This repository is public. Two checks run on every pull request and on every push to `main`.

The internal-reference check fails if a tracked file contains a cloud account id, an Amazon resource name, an object-storage location, a private network address, or a hostname that is not on the public allowlist. The gitleaks job fails if a generic secret is found. Neither job needs a repository secret or a token. GitHub secret scanning still runs on its own.

### Run the internal-reference check locally

From the repository root, with Node.js 20 or newer. The script does not install anything and does not use the network.

```bash
bash scripts/check-internal-refs
node --test tests/internal-refs/check.test.mjs
```

The first command scans tracked files, plus untracked files that are not gitignored, and exits non-zero when it finds something. Add `--json` for a machine-readable report. The second command checks that each blocked category is detected and that allowlisted URLs pass.

`./scripts/check-internal-refs` is the same command.

### Change what is blocked or allowed

Patterns, private address ranges, blocked host suffixes, and the allowlist all live in one file:

`scripts/internal-refs.config.json`

Edit that file and run the commands above. The scanner reads the config when it starts.

### What is blocked

- A 12-digit number within 160 characters of an AWS-related word (`aws`, `account`, `arn`, or `iam`). `account` also matches longer names such as an account id field. `aws`, `arn`, and `iam` match only as whole tokens, so a word like "diamond" does not count.
- Amazon resource names, including the commercial partition and the other AWS partitions.
- Object-storage URIs, virtual-hosted and path-style storage hostnames (global, regional, and the legacy dash form), and bucket assignments such as a bucket name setting.
- Hostnames on the AWS service-endpoint domain, the compute internal DNS suffix, any hostname that ends in `.internal` or `.local`, and CloudFront hostnames.
- Private IPv4 addresses in 10/8, 172.16/12, and 192.168/16.
- Any hostname under `mycontentzone.io` that is not on the allowlist below.
- Any hostname containing `socialmediahub`, including one that also sits under an otherwise allowlisted domain.

`localhost` and `127.0.0.1` are allowed, with or without a port. A 12-digit number that is not near an AWS-related word is allowed. An address outside the private ranges is allowed.

### Allowlist

These are allowed:

- `https://mycontentzone.io` and `https://www.mycontentzone.io`, with any path
- `https://app.mycontentzone.io` with no path
- `https://app.mycontentzone.io/api/public/v1` and pages under it
- `https://app.mycontentzone.io/mcp`
- `https://app.mycontentzone.io/oauth/authorize`
- `https://app.mycontentzone.io/.well-known/openid-configuration`
- `https://app.mycontentzone.io/developers`
- `https://github.com/MyContentZone/mycontentzone-integrations` and other `github.com` URLs
- `https://example.com`, `https://example.org`, `https://example.net`, and their subdomains
- Documentation hosts listed in the config, including Mozilla, Node.js, GitHub Docs, the public AWS documentation site, RFCs, and similar references

A path on the app host is allowed only when it equals one of those prefixes or continues with a slash. `/api/public/v1evil` is not allowed. Other product subdomains are not allowed, even when the path looks public.

An allowlisted page does not make an account id, a resource name, a storage URI, or a private address acceptable.

### Fixtures are excluded

`tests/internal-refs/fixtures/` is excluded from this scan. The directory holds obviously fake samples so the tests can prove each rule fires. The exclusion is `excludePathPrefixes` in `scripts/internal-refs.config.json`. [`tests/internal-refs/README.md`](tests/internal-refs/README.md) describes the layout. The samples use placeholders such as the well-known documentation account number, not real infrastructure.

Do not put real internal values in the fixtures. Do not widen the exclusion to hide a finding.

Gitleaks does not use that exclusion. It still scans the fixture directory. CI installs gitleaks 8.30.1, checks the checksum pinned in [`.github/workflows/ci.yml`](.github/workflows/ci.yml), and runs:

```bash
gitleaks detect --source . --redact=100 --no-banner --no-color --exit-code 1
```

### What this does not cover

The check does not understand nicknames, internal repository names that are not hosts, or customer data. A bucket name written as ordinary prose, with no storage URI, hostname, or assignment, is not detected. The internal-reference scan reads the current tree, not older commits. Gitleaks reads git history, which is a separate pass for generic secrets, not for every hostname pattern above. People still need to read the change.
