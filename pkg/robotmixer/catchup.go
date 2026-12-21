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

package robotmixer

import (
	"context"
	"encoding/json"
	"net/http"
	"net/url"
	"sort"
	"strings"
	"time"

	"github.com/jaab-tech/fluxrig/pkg/record"

	"github.com/jaab-tech/fluxrig-ent/pkg/robot/wire"
)

// The end of a run goes on core NATS, and the Mixer that holds the write
// lease writes its record when the event arrives. A Mixer that was down, or a
// runner that had no bus at that moment, loses the event. The catch-up is
// what makes the record safe: the runners keep the ends of their runs
// (ended_keep), and the Mixer that writes the records asks for them, finds
// the ones the trail does not have, and writes those.

// runKey names one run of one runner.
type runKey struct{ runner, run string }

// AttrCaughtUp marks a record that the catch-up wrote, after the end of its
// run, and not when the end arrived.
const AttrCaughtUp = "caught_up"

// markRecorded notes that the record of a run is in the trail.
func (m *Mixer) markRecorded(runner, run string) {
	m.recMu.Lock()
	m.recorded[runKey{runner, run}] = true
	m.recMu.Unlock()
}

// catchUpLoop runs the first catch-up one CatchUpGrace after the start, when
// the runners have had time to connect again, and then each CatchUpInterval,
// until the extension closes or the bus closes.
func (m *Mixer) catchUpLoop() {
	wait := time.NewTimer(m.opts.CatchUpGrace)
	defer wait.Stop()
	select {
	case <-m.stopped:
		return
	case <-wait.C:
	}
	t := time.NewTicker(m.opts.CatchUpInterval)
	defer t.Stop()
	for !m.nc.IsClosed() {
		m.catchUp(context.Background())
		select {
		case <-m.stopped:
			return
		case <-t.C:
		}
	}
}

// catchUp writes the record of each run that ended at least CatchUpGrace ago
// and that the trail does not have. It returns how many it wrote. When it
// cannot read the trail, it writes nothing: a record written at each start
// of a Mixer would fill the trail with copies.
func (m *Mixer) catchUp(ctx context.Context) int {
	ends, kept := m.endsToCheck(ctx)
	m.recMu.Lock()
	for k := range m.recorded {
		if !kept[k] {
			delete(m.recorded, k)
		}
	}
	m.recMu.Unlock()
	if len(ends) == 0 {
		return 0
	}
	if !m.writesRecords(ctx) {
		return 0
	}
	// The trail stamps a record with the Mixer's clock and the runner stamps
	// the end with its own. The search starts one grace earlier, so a runner
	// clock that runs ahead does not hide a record.
	inTrail, ok := m.endsInTrail(ctx, ends[0].At.Add(-m.opts.CatchUpGrace))
	if !ok {
		return 0
	}
	wrote := 0
	for _, ev := range ends {
		k := runKey{ev.Runner, ev.Run}
		if !inTrail[k] {
			rec := endRecord(ev)
			rec.Attrs[AttrCaughtUp] = "true"
			m.emit(ctx, rec)
			wrote++
			m.log.Info("robot: wrote the record of a run whose end was not recorded", "runner", ev.Runner, "run", ev.Run)
		}
		m.markRecorded(ev.Runner, ev.Run)
	}
	return wrote
}

// endsToCheck asks every runner that is online for the ends it keeps. It
// returns the ends older than CatchUpGrace whose record this Mixer has not
// seen, oldest first, and every run that a runner still keeps.
func (m *Mixer) endsToCheck(ctx context.Context) ([]endEvent, map[runKey]bool) {
	kept := map[runKey]bool{}
	list, status, msg := m.runners(ctx)
	if status != http.StatusOK {
		m.log.Warn("robot: the catch-up cannot list the runners", "error", msg)
		return nil, kept
	}
	cut := m.now().Add(-m.opts.CatchUpGrace)
	var ends []endEvent
	for _, rn := range list {
		if !rn.Online {
			continue
		}
		reply, status, msg := m.ask(ctx, rn.Name, wire.Request{Op: wire.OpEnded})
		if status != http.StatusOK {
			// A runner older than the catch-up refuses the op: it keeps nothing.
			m.log.Debug("robot: a runner gave no ended runs", "runner", rn.Name, "error", msg)
			continue
		}
		for _, raw := range reply.Ended {
			var ev endEvent
			if json.Unmarshal(raw, &ev) != nil || ev.Event != wire.EventEnd || ev.Run == "" || ev.At.IsZero() {
				continue
			}
			// A runner answers for its own runs only.
			ev.Runner = rn.Name
			k := runKey{ev.Runner, ev.Run}
			kept[k] = true
			m.recMu.Lock()
			seen := m.recorded[k]
			m.recMu.Unlock()
			if !seen && ev.At.Before(cut) {
				ends = append(ends, ev)
			}
		}
	}
	sort.Slice(ends, func(i, j int) bool { return ends[i].At.Before(ends[j].At) })
	return ends, kept
}

// endsInTrail reads the run.end records written since from, and returns the
// runs they name. It reports false when the trail cannot answer, or when the
// answer was cut at its limit.
func (m *Mixer) endsInTrail(ctx context.Context, from time.Time) (map[runKey]bool, bool) {
	q := url.Values{"attr": {"action=" + ActionRunEnd}, "from": {from.UTC().Format(time.RFC3339)}}
	rec := m.callAPI(ctx, "/api/v1/records?"+q.Encode())
	if rec.Code == http.StatusNotImplemented {
		// The trail is off: there is no record to write.
		return nil, false
	}
	if rec.Code != http.StatusOK {
		m.log.Warn("robot: the catch-up cannot read the trail", "status", rec.Code, "error", strings.TrimSpace(rec.Body.String()))
		return nil, false
	}
	var body struct {
		Entries []struct {
			Record json.RawMessage `json:"record"`
		} `json:"entries"`
		Truncated bool `json:"truncated"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		m.log.Warn("robot: the catch-up cannot read the answer of the trail", "error", err)
		return nil, false
	}
	if body.Truncated {
		m.log.Warn("robot: the catch-up read more records than the trail answers at once; it writes nothing this time", "from", from)
		return nil, false
	}
	in := make(map[runKey]bool, len(body.Entries))
	for _, e := range body.Entries {
		var ev record.Event
		if json.Unmarshal(e.Record, &ev) == nil && ev.Action == ActionRunEnd {
			in[runKey{ev.Object, ev.Attrs["run"]}] = true
		}
	}
	return in, true
}
