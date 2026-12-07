// Copyright (c) 2026 JAAB Tech SAS, Uruguay
// SPDX-License-Identifier: BSL-1.1
//
// This file is part of fluxrig Enterprise Gears.
// Licensed under the Business Source License 1.1 (BSL-1.1).
// See https://mariadb.com/bsl11/ for the full license text.
//
// Additional Use Grant: none. Production use requires a commercial licence.
// Change Date: Four years after release.
// Change License: Apache-2.0.

/*
Package sim_load implements the sim_load enterprise gear: a protocol-agnostic
load orchestrator for the ISO 8583 simulator.

sim_load complements sim_source and sim_responder. It does not generate
messages and does not import the ISO 8583 codec. sim_source is the gear that
understands specs, macros, defaults and traffic mixes and actually generates
the fluxMsg transactions; sim_responder answers them. sim_load drives both
through the control plane (flux.ctrl.<gearName>), one command per target gear,
across one or more racks.

Ports:

	out  audit-trail evidence events (test.started / test.closing), emitted as
	     JSON payloads with metadata flux.source=sim_load and
	     sim.load.audit=true

Control plane:

	sim_load subscribes to flux.ctrl.<its-gear-name> and forwards commands to
	each configured target:

	sim.start   start every target (source gears begin generating per their
	            own spec/mix; responder gears resume processing)
	sim.stop    stop every target and emit the closing audit event
	sim.rate    re-pace every source target at a target TPS
	sim.reset   reset every target's sequence counters

Configuration keys (GearContext.Config) include: run_id, duration, warmup,
report, active_test_case, test_cases (named profiles with spec/seed/rate/mix/
defaults/templates) and targets (list of {name, gear_name, rack, kind,
test_case, rate_tps}).

Evidence:

	On sim.start a test.started event is emitted, and the run id goes to every
	target. A run ends in two phases. The sources stop first and report their
	counts (package runstats of the engine) once their generation loop has
	exited. Every report arrives on flux.runstats.<this gear>.<rack>, and is
	kept only when that Rack is the one the target is declared on: with
	per-Rack NATS permissions a Rack can publish there only under its own
	name, so the subject, not the report body, says who sent it. A target must
	name its rack for that reason. After drain, so requests in transit arrive and
	their replies come back, the observers and the responders stop and report.
	Each phase waits at most stats_timeout.

	The test.closing event then carries every target's report, counts scoped
	by role so no message is counted twice (sent from the sources, received and
	answered from the responders, observed and the pairing from the observers),
	the result codes of the replies, the rate achieved over the sources'
	window, the observers' round trip and the responders' service time, the
	targets that did not report, and the status: complete, incomplete,
	gear_stopped or no_control_plane.

	The verdict comes from the criteria of the active test case: pass when
	every criterion is measured and met, fail when one is not met, and
	inconclusive when a target did not report or a criterion cannot be
	measured. Each criterion appears with its threshold, what was measured and
	its result. Without criteria the verdict is not_evaluated: a run never
	reads as passed without a criterion that passed it.

	Each event is published on <record_subject>.<rack>.<run_id> through the
	Rack's bus, where the Mixer seals it in the audit trail (record_subject "none"
	turns this off). The out port emits the same events.
*/
package sim_load
