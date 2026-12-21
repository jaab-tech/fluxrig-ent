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

package sim_responder

import (
	"log/slog"
	"runtime"
	"sync"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/jaab-tech/fluxrig/pkg/ctrl"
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

func startCmd(run, every string) ctrl.Command {
	args := map[string]string{runstats.RunKey: run}
	if every != "" {
		args[runstats.ProgressKey] = every
	}
	return ctrl.Command{Cmd: ctrl.CmdSimStart, Src: "sim-load", Args: args}
}

// A responder in a run that asked for progress sends its tally so far, marked
// interim; the stop sends the final tally, which is not, and then nothing more.
func TestAnInterimTallyIsSentWhileTheRunGoesOnAndStopsWithIt(t *testing.T) {
	reports := &liveReports{}
	g := &Gear{name: "resp-1", logger: slog.Default(), reports: reports, rack: "rack-a"}

	g.handleControlCommand(startCmd("run-1", "100ms"))
	g.countAnswered("00", 2*time.Millisecond)
	waitForReports(t, reports, 1)
	first := reports.decode(t, 0)
	require.True(t, first.Interim)
	require.Equal(t, runstats.RoleResponder, first.Role)
	require.Equal(t, "run-1", first.RunID)

	g.countAnswered("00", 2*time.Millisecond)
	g.handleControlCommand(ctrl.Command{Cmd: ctrl.CmdSimStop, Src: "sim-load"})
	// The final tally goes out from a goroutine; wait for it by its content.
	deadline := time.Now().Add(10 * time.Second)
	var final runstats.Report
	for {
		found := false
		for i := reports.count() - 1; i >= 0; i-- {
			if r := reports.decode(t, i); !r.Interim {
				final, found = r, true
				break
			}
		}
		if found {
			break
		}
		require.True(t, time.Now().Before(deadline), "no final tally arrived")
		runtime.Gosched()
	}
	require.Equal(t, uint64(2), final.Answered)
	// The ticker was joined when the run stopped: nothing follows the final tally.
	total := reports.count()
	runtime.Gosched()
	require.Equal(t, total, reports.count(), "no interim tally is sent after the run stopped")
}

// A start with no progress asked sends no interim, and a new run ends the
// reports of the one before it.
func TestNoInterimTallyUnlessAskedAndANewRunEndsTheOldOne(t *testing.T) {
	reports := &liveReports{}
	g := &Gear{name: "resp-1", logger: slog.Default(), reports: reports, rack: "rack-a"}

	g.handleControlCommand(startCmd("run-1", ""))
	require.Nil(t, g.stopProgress)

	g.handleControlCommand(startCmd("run-2", "100ms"))
	require.NotNil(t, g.stopProgress)
	waitForReports(t, reports, 1)
	g.handleControlCommand(startCmd("run-3", ""))
	require.Nil(t, g.stopProgress, "the new run did not ask, and the old one's reports ended")
	count := reports.count()
	runtime.Gosched()
	require.Equal(t, count, reports.count())
	for i := 0; i < count; i++ {
		require.Equal(t, "run-2", reports.decode(t, i).RunID)
	}
}
