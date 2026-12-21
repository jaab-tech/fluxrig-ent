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

package sim_source

import (
	"log/slog"
	"runtime"
	"sync"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/jaab-tech/fluxrig/pkg/runstats"
)

// liveReports keeps every report a gear publishes, for a gear that publishes
// from a goroutine of its own.
type liveReports struct {
	mu       sync.Mutex
	subjects []string
	bodies   [][]byte
}

func (c *liveReports) Publish(subject string, data []byte) error {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.subjects = append(c.subjects, subject)
	c.bodies = append(c.bodies, data)
	return nil
}

func (c *liveReports) count() int {
	c.mu.Lock()
	defer c.mu.Unlock()
	return len(c.subjects)
}

func (c *liveReports) decode(t *testing.T, i int) runstats.Report {
	t.Helper()
	c.mu.Lock()
	defer c.mu.Unlock()
	_, r, err := runstats.Decode("sim-load", c.subjects[i], c.bodies[i])
	require.NoError(t, err)
	return r
}

func waitForReports(t *testing.T, c *liveReports, n int) {
	t.Helper()
	deadline := time.Now().Add(10 * time.Second)
	for c.count() < n {
		require.True(t, time.Now().Before(deadline), "no report %d arrived", n)
		runtime.Gosched()
	}
}

// A run that asked for progress reports its count so far, marked interim, until
// it ends; the count it sends is the one at that moment.
func TestAnInterimReportCarriesTheCountSoFarUntilTheRunEnds(t *testing.T) {
	reports := &liveReports{}
	g := &Gear{name: "src-1", logger: slog.Default(), reports: reports, rack: "rack-a"}
	rc := &sourceRun{id: "run-1", started: 1, controller: "sim-load"}
	rc.sent.Store(3)

	g.startProgress(rc, map[string]string{runstats.ProgressKey: "100ms"})
	waitForReports(t, reports, 1)
	first := reports.decode(t, 0)
	require.True(t, first.Interim)
	require.Equal(t, runstats.RoleSource, first.Role)
	require.Equal(t, "run-1", first.RunID)
	require.GreaterOrEqual(t, first.Sent, uint64(3))

	rc.sent.Store(40)
	waitForReports(t, reports, reports.count()+2)
	last := reports.decode(t, reports.count()-1)
	require.Equal(t, uint64(40), last.Sent, "each report counts what has been sent by then")

	rc.endProgress()
	after := reports.count()
	rc.endProgress() // idempotent
	require.Equal(t, after, reports.count(), "nothing is sent once the run has ended")
	require.Equal(t, "flux.runstats.sim-load.rack-a", reports.subjects[0])
}

// Progress is sent only to a controller that asked, and only when there is
// someone and something to send it with.
func TestNoProgressUnlessAskedAndAbleToSend(t *testing.T) {
	for name, tc := range map[string]struct {
		args       map[string]string
		controller string
		rack       string
	}{
		"not asked":     {map[string]string{}, "sim-load", "rack-a"},
		"not a number":  {map[string]string{runstats.ProgressKey: "soon"}, "sim-load", "rack-a"},
		"no controller": {map[string]string{runstats.ProgressKey: "100ms"}, "", "rack-a"},
		"no rack":       {map[string]string{runstats.ProgressKey: "100ms"}, "sim-load", ""},
	} {
		t.Run(name, func(t *testing.T) {
			reports := &liveReports{}
			g := &Gear{name: "src-1", logger: slog.Default(), reports: reports, rack: tc.rack}
			rc := &sourceRun{id: "run-1", controller: tc.controller}
			g.startProgress(rc, tc.args)
			require.Nil(t, rc.stopProgress)
			g.startProgress(nil, map[string]string{runstats.ProgressKey: "100ms"}) // a nil run is harmless
			rc.endProgress()
			require.Zero(t, reports.count())
		})
	}
}
