# Internal reference fixtures

`fixtures/` holds obviously fake samples for the local scanner (`scripts/check-internal-refs`). Values such as the well-known twelve-digit documentation account number belong only in that directory.

`fixtures/` is excluded from the real scan. The exclusion is the `excludePathPrefixes` entry in [`scripts/internal-refs.config.json`](../../scripts/internal-refs.config.json). The samples are the blocked values, so leaving them in the scan would fail the check. This README sits outside `fixtures/` and is scanned.

Do not put real internal values in the fixtures. Do not add another excluded directory to silence a finding. Widen a rule or the allowlist in the config instead, and add a fixture that shows the new behavior.

`fixtures/blocked/` must produce a finding for each rule named in [`cases.json`](cases.json). `fixtures/allowed/` must produce none. That includes public product URLs, documentation hosts, localhost with a port, twelve-digit numbers that are not next to an AWS-related word, and addresses outside the private ranges.
