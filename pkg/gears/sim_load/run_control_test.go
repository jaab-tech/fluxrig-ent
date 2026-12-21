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
	"io"
	"log/slog"
	"sync"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/jaab-tech/fluxrig/pkg/bus"
	"github.com/jaab-tech/fluxrig/pkg/ctrl"
	"github.com/jaab-tech/fluxrig/pkg/gears"
	"github.com/jaab-tech/fluxrig/pkg/runstats"
	"github.com/jaab-tech/fluxrig/pkg/sdk"
)

// sentCP keeps what the gear sends its targets.
type sentCP struct {
	mu   sync.Mutex
	sent map[string][]ctrl.Command
}

func (c *sentCP) Publish(target string, cmd ctrl.Command) error {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.sent == nil {
		c.sent = map[string][]ctrl.Command{}
	}
	c.sent[target] = append(c.sent[target], cmd)
	return nil
}

func (c *sentCP) Subscribe(string) (<-chan ctrl.Command, error) { return nil, nil }

type runCtx struct {
	sdk.GearContext
	cp *sentCP
	b  bus.Bus
}

func (c *runCtx) GearName() string  { return "sim-load" }
func (c *runCtx) ControlPlane() any { return c.cp }
func (c *runCtx) Bus() bus.Bus      { return c.b }

// twoCases is a configuration with a quick case and a hard one, each with
// criteria of its own, and a source that names no case.
func twoCases(extra map[string]any) map[string]any {
	cfg := map[string]any{
		"run_id":           "configured",
		"active_test_case": "smoke",
		"test_cases": map[string]any{
			"smoke": map[string]any{"rate_tps": 10, "seed": 1, "criteria": map[string]any{"max_p99_ms": 100}},
			"soak":  map[string]any{"rate_tps": 200, "seed": 2, "criteria": map[string]any{"max_error_rate": 0.5}},
		},
		"targets": []any{map[string]any{"name": "src", "gear_name": "src-1", "rack": "rack-a", "kind": "source"}},
	}
	for k, v := range extra {
		cfg[k] = v
	}
	return cfg
}

func gearFor(t *testing.T, raw map[string]any) (*Gear, *sentCP, *capBus) {
	t.Helper()
	cfg, err := ParseConfig(raw)
	require.NoError(t, err)
	cfg.ApplyDefaults()
	require.NoError(t, cfg.Validate())
	g := New()
	g.cfg = cfg
	g.log = newDiscardLogger()
	cp, b := &sentCP{}, &capBus{}
	g.ctx = &runCtx{GearContext: sdk.NewMockGearContext(nil), cp: cp, b: b}
	g.rack = "rack-a"
	g.hasControlPlane = true
	return g, cp, b
}

func (c *sentCP) startOf(t *testing.T, target string) ctrl.Command {
	t.Helper()
	c.mu.Lock()
	defer c.mu.Unlock()
	for _, cmd := range c.sent[target] {
		if cmd.Cmd == ctrl.CmdSimStart {
			return cmd
		}
	}
	t.Fatalf("no sim.start reached %s", target)
	return ctrl.Command{}
}

// A start with nothing in it runs as the configuration says.
func TestAPlainStartRunsAsConfigured(t *testing.T) {
	g, cp, _ := gearFor(t, twoCases(nil))
	g.startLoad(nil)
	require.True(t, g.started.Load())
	require.Equal(t, "configured", g.current.id)
	cmd := cp.startOf(t, "src-1")
	require.Equal(t, "configured", cmd.Args[runstats.RunKey])
	require.Equal(t, "10.000000", cmd.Args["tps"], "the active test case sets the rate")
	require.Equal(t, "1", cmd.Args["seed"])
	require.Equal(t, "sim-load", cmd.Src)
}

// A start that names the run and the test case runs that case under that name,
// judges by its criteria, and says which scenario it was made against.
func TestAStartThatNamesTheRunAndTheTestCaseRunsThem(t *testing.T) {
	g, cp, b := gearFor(t, twoCases(nil))
	g.startLoad(map[string]string{
		runstats.RunKey:          "soak-1",
		runstats.TestCaseKey:     "soak",
		runstats.ScenarioURNKey:  "switch:v1.2.0",
		runstats.ScenarioHashKey: "abc123",
	})
	require.Equal(t, "soak-1", g.current.id)
	cmd := cp.startOf(t, "src-1")
	require.Equal(t, "soak-1", cmd.Args[runstats.RunKey])
	require.Equal(t, "200.000000", cmd.Args["tps"], "the chosen case sets the rate")
	require.Equal(t, "2", cmd.Args["seed"])

	// The evidence is filed under the run, and says what ran.
	require.Equal(t, []string{"flux.record.test.rack-a.soak-1"}, b.subjects)
	started := decodeObj(t, b.bodies[0])
	require.Equal(t, "test.started", started["type"])
	require.Equal(t, "soak", started["test_case"])
	require.Equal(t, "switch:v1.2.0", started["scenario_urn"])
	require.Equal(t, "abc123", started["scenario_hash"])

	// The run is judged by the criteria of its own case, not the active one's.
	g.current.add(runstats.Report{Gear: "src-1", Role: runstats.RoleSource, Sent: 5, StartedAt: 1, StoppedAt: int64(time.Second)})
	g.finishRun(g.current)
	closed := decodeObj(t, b.bodies[1])
	require.Equal(t, "test.closing", closed["type"])
	require.Equal(t, "soak-1", closed["run_id"])
	require.Equal(t, "soak", closed["test_case"])
	require.Equal(t, "switch:v1.2.0", closed["scenario_urn"])
	require.Equal(t, "abc123", closed["scenario_hash"])
	crit := closed["criteria"].([]any)
	require.Len(t, crit, 1)
	require.Equal(t, "max_error_rate", crit[0].(map[string]any)["name"], "soak's criterion, not smoke's max_p99_ms")
}

// A name that cannot be used is refused and the run does not start, rather than
// a run going under another name than the one asked.
func TestAStartWithANameItCannotUseIsRefused(t *testing.T) {
	for name, args := range map[string]map[string]string{
		"a dotted run id":     {runstats.RunKey: "a.b"},
		"a wildcard run id":   {runstats.RunKey: "a*"},
		"a test case unknown": {runstats.TestCaseKey: "nothing"},
		"a good id, bad case": {runstats.RunKey: "ok", runstats.TestCaseKey: "nothing"},
	} {
		t.Run(name, func(t *testing.T) {
			g, cp, b := gearFor(t, twoCases(nil))
			g.startLoad(args)
			require.False(t, g.started.Load())
			require.Nil(t, g.current)
			require.Empty(t, cp.sent, "nothing reached a target")
			require.Empty(t, b.subjects, "no evidence of a run that did not start")
		})
	}
}

// Progress is asked of the targets at the interval of the configuration, and not
// at all when it is off, so a target that is not asked never sends an interim.
func TestTheStartAsksTheTargetsForProgress(t *testing.T) {
	g, cp, _ := gearFor(t, twoCases(nil))
	g.startLoad(nil)
	require.Equal(t, "1s", cp.startOf(t, "src-1").Args[runstats.ProgressKey])

	g2, cp2, _ := gearFor(t, twoCases(map[string]any{"progress_interval": "250ms"}))
	g2.startLoad(nil)
	require.Equal(t, "250ms", cp2.startOf(t, "src-1").Args[runstats.ProgressKey])

	g3, cp3, _ := gearFor(t, twoCases(map[string]any{"progress_interval": "none"}))
	g3.startLoad(nil)
	require.NotContains(t, cp3.startOf(t, "src-1").Args, runstats.ProgressKey)
}

func TestProgressIntervalDefaultsAndIsBounded(t *testing.T) {
	c, err := ParseConfig(map[string]any{"run_id": "r"})
	require.NoError(t, err)
	c.ApplyDefaults()
	require.Equal(t, time.Second, c.progressEvery())
	require.NoError(t, c.Validate())

	none, err := ParseConfig(map[string]any{"run_id": "r", "progress_interval": "none"})
	require.NoError(t, err)
	none.ApplyDefaults()
	require.Zero(t, none.progressEvery())
	require.NoError(t, none.Validate())

	for name, v := range map[string]any{"under the floor": "10ms", "negative": "-1s"} {
		c, err := ParseConfig(map[string]any{"run_id": "r", "progress_interval": v})
		require.NoError(t, err, name)
		c.ApplyDefaults()
		require.Error(t, c.Validate(), name)
	}
	_, err = ParseConfig(map[string]any{"run_id": "r", "progress_interval": "often"})
	require.Error(t, err, "a value that is not a duration is refused, not ignored")

	// The raw configuration is read, not changed.
	raw := map[string]any{"run_id": "r", "progress_interval": "none"}
	_, err = ParseConfig(raw)
	require.NoError(t, err)
	require.Equal(t, "none", raw["progress_interval"])
}

// The schema the Mixer checks a scenario with accepts the key.
func TestTheSchemaTakesTheProgressInterval(t *testing.T) {
	f := gears.NewFactory()
	f.Register("sim_load", func() sdk.NativeGear { return New() })
	cfg := twoCases(map[string]any{"progress_interval": "none"})
	require.NoError(t, f.ValidateConfig("sim_load", cfg))
	cfg["progress_interval"] = "2s"
	require.NoError(t, f.ValidateConfig("sim_load", cfg))
}

// An interim report is not the report that ends a run: it must not take the
// place of the final one, or the run is judged on the counts of its first second.
func TestAnInterimReportDoesNotCountAsTheRunsReport(t *testing.T) {
	g, _ := newTestGear(t, true, time.Minute, "src-1")
	r := newRun("run-1", g.cfg.Targets)
	g.current = r

	report(t, g, "rack-a", runstats.Report{Gear: "src-1", Role: runstats.RoleSource, RunID: "run-1", Sent: 3, Interim: true})
	reports, missing := r.snapshot()
	require.Empty(t, reports)
	require.Equal(t, []string{"src-1"}, missing)

	report(t, g, "rack-a", runstats.Report{Gear: "src-1", Role: runstats.RoleSource, RunID: "run-1", Sent: 40})
	reports, missing = r.snapshot()
	require.Empty(t, missing)
	require.Equal(t, uint64(40), reports[0].Sent, "the report that ends the run is the one kept")
}

func newDiscardLogger() *slog.Logger { return slog.New(slog.NewTextHandler(io.Discard, nil)) }

func decodeObj(t *testing.T, body []byte) map[string]any {
	t.Helper()
	var obj map[string]any
	require.NoError(t, json.Unmarshal(body, &obj))
	return obj
}
