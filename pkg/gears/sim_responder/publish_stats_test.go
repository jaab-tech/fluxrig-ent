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

// A stopped responder reports its tally to the gear that stopped it, on the
// subject of the Rack it runs on.
func TestSendStatsReportsOnItsRacksSubject(t *testing.T) {
	reports := &capReports{}
	g := &Gear{name: "resp-1", logger: slog.Default(), reports: reports, rack: "rack-a"}
	g.counts = newCounts(g.name, "run-1")
	g.counts.Answered = 3
	g.counts.Codes["00"] = 3

	g.sendStats("sim-load", g.snapshotLocked())

	require.Equal(t, []string{"flux.runstats.sim-load.rack-a"}, reports.subjects)
	rack, got, err := runstats.Decode("sim-load", reports.subjects[0], reports.bodies[0])
	require.NoError(t, err)
	require.Equal(t, "rack-a", rack)
	require.Equal(t, "resp-1", got.Gear)
	require.Equal(t, "run-1", got.RunID)
	require.Equal(t, uint64(3), got.Answered)
}

// With no destination, or no Rack name to report under, nothing is published.
func TestSendStatsWithoutADestinationOrRackPublishesNothing(t *testing.T) {
	reports := &capReports{}
	g := &Gear{name: "resp-1", logger: slog.Default(), reports: reports, rack: "rack-a"}
	g.counts = newCounts(g.name, "run-1")
	g.sendStats("", g.snapshotLocked())
	g.rack = ""
	g.sendStats("sim-load", g.snapshotLocked())
	require.Empty(t, reports.subjects)
}
