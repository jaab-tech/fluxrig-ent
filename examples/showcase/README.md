<!-- Copyright (c) 2026 JAAB Tech SAS, Uruguay All Rights Reserved -->

# The fluxrig showcase: Bitcoin settlement

The spec and the scenario that the public showcase at
[demo.fluxrig.org](https://demo.fluxrig.org) runs, as they are.

Each new transaction of the public Bitcoin network is a settlement
instruction of a payment switch, priced in US dollars. The switch sends it as
an ISO 8583 0200 message over TCP to a responder, which approves it up to a
single-payment limit of 10,000.00 US dollars and declines it above, with
response code 61. The transactions and the price come from the public API of
[mempool.space](https://mempool.space/docs/api). The account number is a test
number.

| File | Content |
|---|---|
| `specs/showcase.yaml` | The ISO 8583 dialect: the two messages, every field with a name and a meaning, DE 3 and DE 48 in parts, the value sets, and when DE 38 is allowed |
| `scenarios/showcase.yaml` | Two Racks. `rack-switch` runs the source that reads the mempool, the request encoder, the TCP client, the reply decoder and a sink. `rack-issuer` runs the TCP listener, the request decoder, the responder with its limit rule and the reply encoder. The three codecs are tapped on their frame side |
| `showcase_test.go` | The scenario's own mapping, the engine's codec and `sim_responder`, run together on sample transactions |

The three codec gears declare a tap with `keep: "1h"`. The Mixer then
stores their messages for an hour, masked by the sensitivity that the spec
gives each field, and Studio shows them before a viewer opens a tap. The
Mixer stores them only when `tap.store.enabled` is on, which is the default.

The comments in both files explain each choice. fluxrig Studio draws the
topology from the scenario and names every field from the spec.

## Test

```bash
go test ./examples/showcase/
```

The test checks the amount and the fee band of sample transactions, the
decision at and above the limit, the echo of each field in the decision, that
a transaction with no price makes no instruction, that the whole source
configuration builds, and that every field and part has a name and a meaning.

## Before you run it

- The switch connects to the issuer at `rack-issuer:18583`. Give the
  issuer's host that name, or change `connect` in `send-request`.
- The codec gears read `specs/showcase.yaml` relative to the working
  directory of the Rack. The responder names the spec as `showcase:v2.0.0`
  in the Mixer's store, so the spec must be filed there.
- The source sends `User-Agent: (fluxrig-showcase, https://demo.fluxrig.org)`.
  Put your own name and address there.
- Read the [terms](https://mempool.space/terms-of-service) and the rate
  limits of mempool.space before you point a deployment at it.
