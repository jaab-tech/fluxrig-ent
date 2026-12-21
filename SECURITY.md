# Security policy

## Supported versions

| Version | Supported |
| ------- | --------- |
| The latest release | Yes |
| Any earlier release | No. Upgrade to the latest release. |

fluxrig-ent is before 1.0 and has one line of releases. A fix comes in the
next release and is not applied to earlier ones. Each release names the
fluxrig engine it builds on, in `go.mod`. A fix in the engine comes to
fluxrig-ent in the release that moves to the fixed engine.

## Reporting a vulnerability

Do not disclose a vulnerability in a public issue, a pull request or a
discussion.

Report it through the private vulnerability reporting of GitHub:

1. Open the [Security tab](https://github.com/jaab-tech/fluxrig-ent/security) of this repository.
2. Select **Report a vulnerability**.

You can also write to **security@jaab.tech**.

A vulnerability in the fluxrig engine itself (the Mixer, the Racks, the
gears, the management API) goes to the
[fluxrig repository](https://github.com/jaab-tech/fluxrig/security). When you
are not sure which of the two it is, report it here.

### What to include

- What the vulnerability is, and the version where you found it.
- The steps that reproduce it.
- What an attacker can do with it.
- A fix, if you have one.

JAAB acknowledges a report within 48 hours and gives a date for the fix.
