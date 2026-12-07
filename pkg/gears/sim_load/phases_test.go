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
	"sync"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/jaab-tech/fluxrig/pkg/ctrl"
	"github.com/jaab-tech/fluxrig/pkg/fluxmsg"
	"github.com/jaab-tech/fluxrig/pkg/runstats"
	"github.com/jaab-tech/fluxrig/pkg/sdk"
)

// stopsCP records which gears were sent sim.stop, in order.
type stopsCP struct {
	mu    sync.Mutex
	stops []string
}

func (c *stopsCP) Publish(target string, cmd ctrl.Command) error {
	if cmd.Cmd == ctrl.CmdSimStop {
		c.mu.Lock()
		c.stops = append(c.stops, target)
		c.mu.Unlock()
	}
	return nil
}

func (c *stopsCP) Subscribe(string) (<-chan ctrl.Command, error) { return nil, nil }

func (c *stopsCP) seen() []string {
	c.mu.Lock()
	defer c.mu.Unlock()
	return append([]string(nil), c.stops...)
}

type cpCtx struct {
	sdk.GearContext
	cp ctrl.ControlPlane
}

func (c *cpCtx) ControlPlane() any { return c.cp }

// A run stops its sources first. The observers and the responders stop only
// after every source has reported and the drain has passed, so they see every
// request a source counted.
func TestARunStopsItsSourcesFirstThenDrainsThenTheRest(t *testing.T) {
	g, _ := newTestGear(t, true, time.Minute, "src-1", "obs-1", "resp-1")
	// The closing is written from finishRun's goroutine while the test polls,
	// so the capture is locked.
	var mu sync.Mutex
	var got []*fluxmsg.FluxMsg
	g.emit = func(m *fluxmsg.FluxMsg) { mu.Lock(); got = append(got, m); mu.Unlock() }
	emitted := func() []*fluxmsg.FluxMsg {
		mu.Lock()
		defer mu.Unlock()
		return append([]*fluxmsg.FluxMsg(nil), got...)
	}
	g.cfg.Targets[1].Kind = "observer"
	g.cfg.Targets[2].Kind = "responder"
	g.cfg.Drain = Duration(20 * time.Millisecond)
	cp := &stopsCP{}
	g.ctx = &cpCtx{GearContext: sdk.NewMockGearContext(nil), cp: cp}
	r := newRun("run-1", g.cfg.Targets)
	g.current = r
	g.started.Store(true)

	g.stopLoad()
	require.Equal(t, []string{"src-1"}, cp.seen(), "only the source stops at once")

	r.add(runstats.Report{Gear: "src-1", Role: runstats.RoleSource, RunID: "run-1", Sent: 10})
	require.Eventually(t, func() bool { return len(cp.seen()) == 3 }, 5*time.Second, 5*time.Millisecond,
		"the observer and the responder stop once the source has reported and the run has drained")
	require.ElementsMatch(t, []string{"src-1", "obs-1", "resp-1"}, cp.seen())

	r.add(runstats.Report{Gear: "obs-1", Role: runstats.RoleObserver, RunID: "run-1", Received: 10, Matched: 10})
	r.add(runstats.Report{Gear: "resp-1", Role: runstats.RoleResponder, RunID: "run-1", Received: 10, Answered: 10})
	require.Eventually(t, func() bool { return len(emitted()) == 1 }, 5*time.Second, 5*time.Millisecond)
	evt := closing(t, emitted())
	require.Equal(t, StatusComplete, evt.Status)
	require.Equal(t, uint64(10), evt.Observed)
}
