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

package sim_load

import (
	"encoding/json"
	"log/slog"
	"testing"
	"time"

	"github.com/jaab-tech/fluxrig/pkg/bus"
	"github.com/jaab-tech/fluxrig/pkg/fluxmsg"
	"github.com/jaab-tech/fluxrig/pkg/sdk"
	"github.com/stretchr/testify/require"

	"github.com/jaab-tech/fluxrig/pkg/runstats"
)

// closing decodes the closing event a gear emitted.
func closing(t *testing.T, got []*fluxmsg.FluxMsg) ClosingEvent {
	t.Helper()
	require.Len(t, got, 1, "exactly one closing event")
	var evt ClosingEvent
	require.NoError(t, json.Unmarshal(got[0].RawPayload, &evt))
	return evt
}

// newTestGear wires a gear the way Init and Start would, without a control
// plane, and captures what it emits.
func newTestGear(t *testing.T, hasControlPlane bool, timeout time.Duration, targets ...string) (*Gear, *[]*fluxmsg.FluxMsg) {
	t.Helper()
	g := New()
	g.log = slog.Default()
	var ts []Target
	for _, name := range targets {
		ts = append(ts, Target{GearName: name, Kind: "source", Rack: "rack-a"})
	}
	g.cfg = &Config{RunID: "run-1", Targets: ts, StatsTimeout: Duration(timeout), Duration: Duration(time.Minute)}
	g.hasControlPlane = hasControlPlane
	g.ctx = &namedCtx{GearContext: sdk.NewMockGearContext(nil), name: "sim-load"}
	g.rack = "rack-a"
	var got []*fluxmsg.FluxMsg
	g.emit = func(m *fluxmsg.FluxMsg) { got = append(got, m) }
	return g, &got
}

func TestClosingSumsEveryTargetAndIsNotEvaluated(t *testing.T) {
	g, got := newTestGear(t, true, time.Minute, "src-1", "resp-1")
	r := newRun("run-1", g.cfg.Targets)
	g.current = r
	r.add(runstats.Report{Gear: "src-1", Role: runstats.RoleSource, Sent: 10})
	r.add(runstats.Report{Gear: "resp-1", Role: runstats.RoleResponder, Received: 10, Answered: 9, Dropped: 1,
		Codes: map[string]uint64{"00": 8, "05": 1}})

	g.finishRun(r)

	evt := closing(t, *got)
	require.Equal(t, StatusComplete, evt.Status)
	require.Equal(t, VerdictNotEvaluated, evt.Verdict, "no criteria exist, so no run passes")
	require.Equal(t, uint64(10), evt.Sent)
	require.Equal(t, uint64(10), evt.Received)
	require.Equal(t, uint64(9), evt.Answered)
	require.Equal(t, uint64(1), evt.Dropped)
	require.Equal(t, map[string]uint64{"00": 8, "05": 1}, evt.Codes)
	require.Empty(t, evt.Missing)
	require.Len(t, evt.Reports, 2)
}

func TestSilentTargetMakesTheRunIncompleteAndIsNamed(t *testing.T) {
	g, got := newTestGear(t, true, 10*time.Millisecond, "src-1", "resp-1")
	r := newRun("run-1", g.cfg.Targets)
	g.current = r
	r.add(runstats.Report{Gear: "src-1", Role: runstats.RoleSource, Sent: 4})

	g.finishRun(r)

	evt := closing(t, *got)
	require.Equal(t, StatusIncomplete, evt.Status)
	require.Equal(t, []string{"resp-1"}, evt.Missing)
	require.Equal(t, uint64(4), evt.Sent, "what did report is still counted")
}

func TestWithoutAControlPlaneTheRunClosesAsSuchAndDoesNotWait(t *testing.T) {
	g, got := newTestGear(t, false, time.Hour, "src-1")
	r := newRun("run-1", g.cfg.Targets)
	g.current = r

	g.finishRun(r)

	evt := closing(t, *got)
	require.Equal(t, StatusNoControlPlane, evt.Status)
	require.Equal(t, []string{"src-1"}, evt.Missing)
}

func TestCountsFromAGearOutsideTheRunAreIgnored(t *testing.T) {
	r := newRun("run-1", []Target{{GearName: "src-1"}})
	r.add(runstats.Report{Gear: "stranger", Sent: 99})
	r.add(runstats.Report{Gear: "src-1", Sent: 3})
	r.add(runstats.Report{Gear: "src-1", Sent: 7}) // a second report from the same gear

	reports, missing := r.snapshot()
	require.Empty(t, missing)
	require.Len(t, reports, 1)
	require.Equal(t, uint64(3), reports[0].Sent)
}

func TestStatsTimeoutDefaultsAndMustBePositive(t *testing.T) {
	var c Config
	c.ApplyDefaults()
	require.Equal(t, 15*time.Second, time.Duration(c.StatsTimeout))

	c.RunID = "r"
	c.StatsTimeout = Duration(-time.Second)
	require.Error(t, c.Validate())
}

// A gear that stops while a run waits for its counters closes the run as
// gear_stopped, and does not wait out the stats timeout.
func TestAStoppedGearClosesTheRunWithoutWaiting(t *testing.T) {
	g, got := newTestGear(t, true, time.Hour, "src-1", "resp-1")
	r := newRun("run-1", g.cfg.Targets)
	g.current = r
	g.doneOnce.Do(func() { close(g.done) })

	g.finishRun(r)

	evt := closing(t, *got)
	require.Equal(t, StatusGearStopped, evt.Status)
	require.ElementsMatch(t, []string{"src-1", "resp-1"}, evt.Missing)
}

// Reports for a run other than the current one are not counted in it.
// namedCtx gives the gear its name, which the report subjects are built from.
type namedCtx struct {
	sdk.GearContext
	name string
}

func (c *namedCtx) GearName() string { return c.name }
func (c *namedCtx) Bus() bus.Bus     { return nil }

// report publishes rep as a target on rack would, and hands the message to the
// gear as the bus would deliver it.
func report(t *testing.T, g *Gear, rack string, rep runstats.Report) {
	t.Helper()
	p := &capReport{}
	require.NoError(t, runstats.Send(p, "sim-load", rack, rep))
	g.recordReport(p.subject, p.data)
}

type capReport struct {
	subject string
	data    []byte
}

func (c *capReport) Publish(subject string, data []byte) error {
	c.subject, c.data = subject, data
	return nil
}

func TestALateReportForAnotherRunIsNotCounted(t *testing.T) {
	g, _ := newTestGear(t, true, time.Minute, "src-1")
	r := newRun("run-2", g.cfg.Targets)
	g.current = r

	report(t, g, "rack-a", runstats.Report{Gear: "src-1", Role: runstats.RoleSource, RunID: "run-1", Sent: 99})

	reports, missing := r.snapshot()
	require.Empty(t, reports)
	require.Equal(t, []string{"src-1"}, missing)
}

// The bus lets a Rack publish reports only under its own name. A report that
// arrives under another Rack than the one its target is declared on is
// refused, whatever its body claims, and so is one from a gear that is no
// target at all.
func TestAReportFromTheWrongRackOrGearIsRefused(t *testing.T) {
	g, _ := newTestGear(t, true, time.Minute, "src-1")
	r := newRun("run-1", g.cfg.Targets)
	g.current = r

	report(t, g, "rack-b", runstats.Report{Gear: "src-1", Role: runstats.RoleSource, RunID: "run-1", Sent: 999})
	report(t, g, "rack-a", runstats.Report{Gear: "intruder", Role: runstats.RoleSource, RunID: "run-1", Sent: 999})
	reports, _ := r.snapshot()
	require.Empty(t, reports, "neither report is counted")

	report(t, g, "rack-a", runstats.Report{Gear: "src-1", Role: runstats.RoleSource, RunID: "run-1", Sent: 7})
	reports, missing := r.snapshot()
	require.Empty(t, missing)
	require.Equal(t, uint64(7), reports[0].Sent, "the report from the declared Rack is the one kept")
}

// The closing event reports the rate the run achieved, the round trip the
// observer measured and the service time the responder measured, each kept
// apart, and the observer's counts.
func TestClosingReportsRateRoundTripAndServiceApart(t *testing.T) {
	g, got := newTestGear(t, true, time.Minute, "src-1", "resp-1", "obs-1")
	r := newRun("run-1", g.cfg.Targets)
	g.current = r

	const second = int64(time.Second)
	service := runstats.Histogram{}
	service.Observe(100 * time.Microsecond)
	roundTrip := runstats.Histogram{}
	roundTrip.Observe(40 * time.Millisecond)
	r.add(runstats.Report{Gear: "src-1", Role: runstats.RoleSource, RunID: "run-1",
		StartedAt: 1, StoppedAt: 1 + 2*second, Sent: 200})
	r.add(runstats.Report{Gear: "resp-1", Role: runstats.RoleResponder, RunID: "run-1",
		StartedAt: 1, StoppedAt: 1 + 2*second, Received: 200, Answered: 200, Latency: &service})
	r.add(runstats.Report{Gear: "obs-1", Role: runstats.RoleObserver, RunID: "run-1",
		StartedAt: 1, StoppedAt: 1 + 2*second, Received: 200, Matched: 197, Expired: 2, InFlight: 1,
		Latency: &roundTrip})

	g.finishRun(r)

	evt := closing(t, *got)
	require.Equal(t, StatusComplete, evt.Status)
	require.InDelta(t, 2.0, evt.WindowSec, 1e-9)
	require.InDelta(t, 100.0, evt.SentTPS, 1e-9)
	require.Equal(t, uint64(197), evt.Matched)
	require.Equal(t, uint64(2), evt.Expired)
	require.Equal(t, uint64(1), evt.InFlight)

	require.Equal(t, uint64(1), evt.ServiceCount)
	require.LessOrEqual(t, evt.ServiceP50Ms, 0.2)
	require.Equal(t, uint64(1), evt.RoundTripCount)
	require.GreaterOrEqual(t, evt.RoundTripP50Ms, 40.0)
	require.LessOrEqual(t, evt.RoundTripP50Ms, 80.0)
}

// An observer and a responder see the same requests and the same replies.
// The closing counts each message once: received from the responder, observed
// from the observer, and the codes of the replies as the observer saw them.
func TestClosingCountsEachMessageOnceAcrossRoles(t *testing.T) {
	g, got := newTestGear(t, true, time.Minute, "src-1", "resp-1", "obs-1")
	r := newRun("run-1", g.cfg.Targets)
	g.current = r
	r.add(runstats.Report{Gear: "src-1", Role: runstats.RoleSource, RunID: "run-1", Sent: 300})
	r.add(runstats.Report{Gear: "resp-1", Role: runstats.RoleResponder, RunID: "run-1",
		Received: 300, Answered: 299, Codes: map[string]uint64{"00": 299}})
	r.add(runstats.Report{Gear: "obs-1", Role: runstats.RoleObserver, RunID: "run-1",
		Received: 300, Matched: 299, InFlight: 1, Codes: map[string]uint64{"00": 299}})

	g.finishRun(r)

	evt := closing(t, *got)
	require.Equal(t, uint64(300), evt.Sent)
	require.Equal(t, uint64(300), evt.Received, "from the responder only")
	require.Equal(t, uint64(300), evt.Observed, "from the observer only")
	require.Equal(t, map[string]uint64{"00": 299}, evt.Codes, "the replies, counted once")
}

// The achieved rate is measured over the sources' window. Observers and
// responders stop after the drain, so their longer windows must not dilute it.
func TestAchievedRateIsOverTheSourcesWindow(t *testing.T) {
	g, got := newTestGear(t, true, time.Minute, "src-1", "obs-1")
	r := newRun("run-1", g.cfg.Targets)
	g.current = r
	const second = int64(time.Second)
	r.add(runstats.Report{Gear: "src-1", Role: runstats.RoleSource, RunID: "run-1", StartedAt: 1, StoppedAt: 1 + 6*second, Sent: 300})
	r.add(runstats.Report{Gear: "obs-1", Role: runstats.RoleObserver, RunID: "run-1", StartedAt: 1, StoppedAt: 1 + 7*second, Received: 300, Matched: 300})

	g.finishRun(r)

	evt := closing(t, *got)
	require.InDelta(t, 6.0, evt.WindowSec, 1e-9)
	require.InDelta(t, 50.0, evt.SentTPS, 1e-9)
}
