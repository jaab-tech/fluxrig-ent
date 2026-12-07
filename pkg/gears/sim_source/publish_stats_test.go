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
	"testing"

	"github.com/stretchr/testify/require"

	"github.com/jaab-tech/fluxrig/pkg/runstats"
)

// capReports keeps every report a gear publishes.
type capReports struct {
	subjects []string
	bodies   [][]byte
}

func (c *capReports) Publish(subject string, data []byte) error {
	c.subjects = append(c.subjects, subject)
	c.bodies = append(c.bodies, data)
	return nil
}

func newReportingGear(rack string) (*Gear, *capReports) {
	reports := &capReports{}
	return &Gear{name: "src-1", logger: slog.Default(), reports: reports, rack: rack}, reports
}

// A stopped run reports its count once, to the gear that started it, on the
// subject of the Rack it runs on.
func TestPublishStatsReportsOnceOnItsRacksSubject(t *testing.T) {
	g, reports := newReportingGear("rack-a")
	rc := &sourceRun{id: "run-1", started: 1, controller: "sim-load"}
	rc.sent.Store(7)

	g.publishStats("sim-load", rc, nil)
	g.publishStats("sim-load", rc, nil)

	require.Equal(t, []string{"flux.runstats.sim-load.rack-a"}, reports.subjects, "the same run reports once")
	rack, got, err := runstats.Decode("sim-load", reports.subjects[0], reports.bodies[0])
	require.NoError(t, err)
	require.Equal(t, "rack-a", rack)
	require.Equal(t, "src-1", got.Gear)
	require.Equal(t, "run-1", got.RunID)
	require.Equal(t, uint64(7), got.Sent)
}

// A count taken for one run never reaches the next: a new run has its own
// counter, so a later start cannot zero the report of the run before it.
func TestANewRunDoesNotDisturbTheCountOfTheOneBefore(t *testing.T) {
	g, reports := newReportingGear("rack-a")
	old := &sourceRun{id: "run-1", started: 1, controller: "sim-load"}
	old.sent.Store(5)
	g.run = &sourceRun{id: "run-2", started: 2, controller: "sim-load"}

	g.publishStats("sim-load", old, nil)

	_, got, err := runstats.Decode("sim-load", reports.subjects[0], reports.bodies[0])
	require.NoError(t, err)
	require.Equal(t, "run-1", got.RunID)
	require.Equal(t, uint64(5), got.Sent)
}

// With no destination, or no Rack name to report under, nothing is published.
func TestPublishStatsWithoutADestinationOrRackPublishesNothing(t *testing.T) {
	g, reports := newReportingGear("rack-a")
	g.publishStats("", &sourceRun{id: "run-1"}, nil)
	require.Empty(t, reports.subjects)

	g, reports = newReportingGear("")
	g.publishStats("sim-load", &sourceRun{id: "run-1"}, nil)
	require.Empty(t, reports.subjects)
}
