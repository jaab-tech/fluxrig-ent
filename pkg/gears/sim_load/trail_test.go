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
	"context"
	"encoding/json"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	"github.com/jaab-tech/fluxrig/pkg/bus"
	"github.com/jaab-tech/fluxrig/pkg/sdk"
)

// capBus records raw publishes. Every other bus method is left to the nil
// embedded interface: the gear must not call them.
type capBus struct {
	bus.Bus
	subjects []string
	bodies   [][]byte
	ids      []uuid.UUID
}

func (b *capBus) PublishRaw(_ context.Context, subject string, data []byte, id uuid.UUID) error {
	b.subjects = append(b.subjects, subject)
	b.bodies = append(b.bodies, data)
	b.ids = append(b.ids, id)
	return nil
}

type busCtx struct {
	sdk.GearContext
	b bus.Bus
}

func (c *busCtx) Bus() bus.Bus { return c.b }

// Each evidence event is published, as one JSON object, on the subject of its
// Rack and its run in the trail, with an id of its own so the trail cannot drop it as a
// duplicate.
func TestEvidenceIsPublishedOnTheRunSubject(t *testing.T) {
	// Without a control plane the run closes at once, so the test does not
	// wait out a stats timeout.
	g, _ := newTestGear(t, false, time.Minute, "src-1")
	cfg := *g.cfg
	cfg.ApplyDefaults()
	g.cfg = &cfg
	b := &capBus{}
	g.ctx = &busCtx{GearContext: sdk.NewMockGearContext(nil), b: b}

	g.emitStartedEvent(newRun(g.cfg.RunID, g.cfg.Targets))
	r := newRun("run-1", g.cfg.Targets)
	g.current = r
	g.finishRun(r)

	require.Equal(t, []string{"flux.record.test.rack-a.run-1", "flux.record.test.rack-a.run-1"}, b.subjects,
		"the evidence is published under the Rack that wrote it")
	for _, body := range b.bodies {
		var obj map[string]any
		require.NoError(t, json.Unmarshal(body, &obj), "the trail keeps only JSON objects")
	}
	require.NotEqual(t, b.ids[0], b.ids[1])
	require.NotEqual(t, uuid.Nil, b.ids[0])
}

func TestRecordSubjectNonePublishesNothing(t *testing.T) {
	g, _ := newTestGear(t, true, time.Minute, "src-1")
	cfg := *g.cfg
	cfg.RecordSubject = RecordSubjectNone
	cfg.ApplyDefaults()
	g.cfg = &cfg
	b := &capBus{}
	g.ctx = &busCtx{GearContext: sdk.NewMockGearContext(nil), b: b}

	g.emitStartedEvent(newRun(g.cfg.RunID, g.cfg.Targets))

	require.Empty(t, b.subjects)
}

func TestConfigReadsTheTimeoutsAndRefusesWhatWouldBreakTheSubject(t *testing.T) {
	c, err := ParseConfig(map[string]any{"run_id": "r1", "stats_timeout": "3s", "record_timeout": "2s"})
	require.NoError(t, err)
	c.ApplyDefaults()
	require.Equal(t, 3*time.Second, time.Duration(c.StatsTimeout))
	require.Equal(t, 2*time.Second, time.Duration(c.RecordTimeout))
	require.Equal(t, DefaultRecordSubject, c.RecordSubject)
	require.NoError(t, c.Validate())

	_, err = ParseConfig(map[string]any{"run_id": "r1", "duration": "soon"})
	require.Error(t, err, "a bad duration is refused, not ignored")

	for name, raw := range map[string]map[string]any{
		"dotted run id":      {"run_id": "r.1"},
		"wildcard run id":    {"run_id": "r*"},
		"wildcard subject":   {"run_id": "r1", "record_subject": "flux.record.>"},
		"subject ending dot": {"run_id": "r1", "record_subject": "flux.record."},
	} {
		c, err := ParseConfig(raw)
		require.NoError(t, err, name)
		c.ApplyDefaults()
		require.Error(t, c.Validate(), name)
	}
}

// Without its Rack name the gear cannot publish under it, so it publishes no
// evidence rather than evidence the bus would refuse or could not attribute.
func TestNoRackNameNoEvidence(t *testing.T) {
	g, _ := newTestGear(t, false, time.Minute, "src-1")
	cfg := *g.cfg
	cfg.ApplyDefaults()
	g.cfg = &cfg
	g.rack = ""
	b := &capBus{}
	g.ctx = &busCtx{GearContext: sdk.NewMockGearContext(nil), b: b}

	g.emitStartedEvent(newRun(g.cfg.RunID, g.cfg.Targets))

	require.Empty(t, b.subjects)
}
