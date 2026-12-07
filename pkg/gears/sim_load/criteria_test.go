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
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/jaab-tech/fluxrig/pkg/runstats"
)

func f(v float64) *float64 { return &v }

// judgedRun builds a run of one source (requested at 50 TPS), one observer and
// one responder, gives it criteria, adds the given reports and closes it.
func judgedRun(t *testing.T, crit *Criteria, reports ...runstats.Report) ClosingEvent {
	t.Helper()
	g, got := newTestGear(t, true, 10*time.Millisecond, "src-1", "obs-1", "resp-1")
	g.cfg.Targets[0].Kind = "source"
	g.cfg.Targets[1].Kind = "observer"
	g.cfg.Targets[2].Kind = "responder"
	g.cfg.TestCases = map[string]TestCase{"smoke": {RateTPS: 50, Criteria: crit}}
	g.cfg.ActiveTestCase = "smoke"
	r := newRun("run-1", g.cfg.Targets)
	g.current = r
	for _, rep := range reports {
		r.add(rep)
	}
	g.finishRun(r)
	return closing(t, *got)
}

// A run of 300 requests over 6s: 297 paired, 1 expired, 2 still in flight,
// every reply approved, round trips of 4ms.
func healthyReports() []runstats.Report {
	const second = int64(time.Second)
	rt := runstats.Histogram{}
	for i := 0; i < 297; i++ {
		rt.Observe(4 * time.Millisecond)
	}
	return []runstats.Report{
		{Gear: "src-1", Role: runstats.RoleSource, RunID: "run-1", StartedAt: 1, StoppedAt: 1 + 6*second, Sent: 300},
		{Gear: "obs-1", Role: runstats.RoleObserver, RunID: "run-1", StartedAt: 1, StoppedAt: 1 + 6*second,
			Received: 300, Matched: 297, Expired: 1, InFlight: 2, Codes: map[string]uint64{"00": 297}, Latency: &rt},
		{Gear: "resp-1", Role: runstats.RoleResponder, RunID: "run-1", StartedAt: 1, StoppedAt: 1 + 6*second,
			Received: 300, Answered: 300},
	}
}

func allCriteria() *Criteria {
	return &Criteria{MaxErrorRate: f(0.01), MinMatchedRate: f(0.98), MaxP99Ms: f(10),
		MinTPSRatio: f(0.9), AllowedCodes: []string{"00"}}
}

func TestARunThatMeetsEveryCriterionPasses(t *testing.T) {
	evt := judgedRun(t, allCriteria(), healthyReports()...)
	require.Equal(t, VerdictPass, evt.Verdict)
	require.Len(t, evt.Criteria, 5)
	for _, c := range evt.Criteria {
		require.Equal(t, CriterionPass, c.Result, c.Name)
		require.NotNil(t, c.Measured, c.Name)
	}
}

func TestARunThatMissesOneCriterionFailsAndSaysWhich(t *testing.T) {
	crit := allCriteria()
	crit.MaxP99Ms = f(2) // round trips are 4ms
	crit.AllowedCodes = []string{"05"}
	evt := judgedRun(t, crit, healthyReports()...)
	require.Equal(t, VerdictFail, evt.Verdict)
	results := map[string]CriterionResult{}
	for _, c := range evt.Criteria {
		results[c.Name] = c
	}
	require.Equal(t, CriterionFail, results["max_p99_ms"].Result)
	require.Equal(t, CriterionFail, results["allowed_codes"].Result)
	require.Contains(t, results["allowed_codes"].Note, "00")
	require.Equal(t, CriterionPass, results["max_error_rate"].Result)
}

func TestARunWithASilentTargetIsInconclusiveEvenIfItsNumbersFail(t *testing.T) {
	crit := allCriteria()
	crit.MaxP99Ms = f(2)
	reports := healthyReports()[:2] // the responder never reports
	evt := judgedRun(t, crit, reports...)
	require.Equal(t, StatusIncomplete, evt.Status)
	require.Equal(t, VerdictInconclusive, evt.Verdict)
	require.Equal(t, []string{"resp-1"}, evt.Missing)
}

func TestACriterionThatCannotBeMeasuredMakesTheRunInconclusive(t *testing.T) {
	reports := healthyReports()
	reports[1].Latency = nil // the observer measured no round trip
	evt := judgedRun(t, &Criteria{MaxP99Ms: f(10)}, reports...)
	require.Equal(t, VerdictInconclusive, evt.Verdict)
	require.Equal(t, CriterionNotMeasurable, evt.Criteria[0].Result)
	require.NotEmpty(t, evt.Criteria[0].Note)
}

func TestARunWithoutCriteriaIsNotEvaluated(t *testing.T) {
	evt := judgedRun(t, nil, healthyReports()...)
	require.Equal(t, VerdictNotEvaluated, evt.Verdict)
	require.Empty(t, evt.Criteria)
}

func TestCriteriaAreParsedAndCheckedOnLoad(t *testing.T) {
	c, err := ParseConfig(map[string]any{
		"run_id": "r1", "active_test_case": "smoke",
		"test_cases": map[string]any{"smoke": map[string]any{
			"rate_tps": 50,
			"criteria": map[string]any{"max_error_rate": 0.01, "max_p99_ms": 20, "allowed_codes": []any{"00", 5}},
		}},
	})
	require.NoError(t, err)
	c.ApplyDefaults()
	require.NoError(t, c.Validate())
	crit := c.TestCases["smoke"].Criteria
	require.Equal(t, 0.01, *crit.MaxErrorRate)
	require.Equal(t, 20.0, *crit.MaxP99Ms)
	require.Equal(t, []string{"00", "5"}, crit.AllowedCodes)

	_, err = ParseConfig(map[string]any{"run_id": "r1", "test_cases": map[string]any{
		"smoke": map[string]any{"criteria": map[string]any{"max_latency": 5}}}})
	require.Error(t, err, "an unknown criterion is refused, not ignored")

	c, err = ParseConfig(map[string]any{"run_id": "r1", "test_cases": map[string]any{
		"smoke": map[string]any{"criteria": map[string]any{"max_error_rate": 2}}}})
	require.NoError(t, err)
	c.ApplyDefaults()
	require.Error(t, c.Validate(), "a rate above 1 is refused")
}
