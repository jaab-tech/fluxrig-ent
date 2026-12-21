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
	"sort"
	"strconv"
	"time"

	"github.com/nats-io/nats.go"

	"github.com/jaab-tech/fluxrig/pkg/record"

	"github.com/jaab-tech/fluxrig-ent/pkg/robot/wire"
)

// endEvent is what the record of a run takes from its run.end event.
type endEvent struct {
	Event        string            `json:"event"`
	At           time.Time         `json:"at"`
	Runner       string            `json:"runner"`
	Run          string            `json:"run"`
	Suite        string            `json:"suite"`
	Class        string            `json:"class"`
	Commit       string            `json:"commit"`
	Outcome      string            `json:"outcome"`
	Host         string            `json:"host"`
	PortOffset   *int              `json:"port_offset"`
	ExitCode     *int              `json:"exit_code"`
	ElapsedMs    *int64            `json:"elapsed_ms"`
	Error        string            `json:"error"`
	Reports      map[string]string `json:"reports"`
	ReportsError string            `json:"reports_error"`
}

// ReportAttr is the prefix of the attributes that name the reports of a run
// in its record: report.log, report.report, report.output.
const ReportAttr = "report."

// onEvent writes the record of a run that ends. In a cluster every Mixer
// receives the event, and only the holder of the write lease writes it.
func (m *Mixer) onEvent(msg *nats.Msg) {
	var ev endEvent
	if json.Unmarshal(msg.Data, &ev) != nil || ev.Event != wire.EventEnd || ev.Runner == "" || ev.Run == "" {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), m.opts.RequestTimeout)
	defer cancel()
	if !m.writesRecords(ctx) {
		return
	}
	m.emit(ctx, endRecord(ev))
	m.markRecorded(ev.Runner, ev.Run)
}

// endRecord is the record of a run that ended.
func endRecord(ev endEvent) record.Event {
	attrs := map[string]string{"run": ev.Run, "suite": ev.Suite, "commit": ev.Commit, "result": ev.Outcome}
	set := func(k, v string) {
		if v != "" {
			attrs[k] = v
		}
	}
	set("class", ev.Class)
	set("host", ev.Host)
	set("error", ev.Error)
	set("reports_error", ev.ReportsError)
	if !ev.At.IsZero() {
		attrs["ended_at"] = ev.At.UTC().Format(time.RFC3339Nano)
	}
	if ev.PortOffset != nil {
		attrs["port_offset"] = strconv.Itoa(*ev.PortOffset)
	}
	if ev.ExitCode != nil {
		attrs["exit_code"] = strconv.Itoa(*ev.ExitCode)
	}
	if ev.ElapsedMs != nil {
		attrs["elapsed_ms"] = strconv.FormatInt(*ev.ElapsedMs, 10)
	}
	kinds := make([]string, 0, len(ev.Reports))
	for k := range ev.Reports {
		kinds = append(kinds, k)
	}
	sort.Strings(kinds)
	for _, k := range kinds {
		if validHash(ev.Reports[k]) {
			attrs[ReportAttr+k] = ev.Reports[k]
		}
	}
	return record.Event{Action: ActionRunEnd, Actor: ActorSystem, Object: ev.Runner, Attrs: attrs}
}

// ActorSystem is the actor of a record that no caller asked for.
const ActorSystem = "system"

// writesRecords reports whether this Mixer writes the records of the runs: a
// Mixer with no write lease does, and in a cluster only the holder does. A
// Mixer that cannot read its health writes the record: a record written twice
// is better than a record lost.
func (m *Mixer) writesRecords(ctx context.Context) bool {
	rec := m.callAPI(ctx, "/api/v1/health")
	if rec.Code != http.StatusOK {
		m.log.Warn("robot: cannot read the lease before recording a run, recording it", "status", rec.Code)
		return true
	}
	var body struct {
		Lease *struct {
			Held bool `json:"held"`
		} `json:"lease"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		m.log.Warn("robot: cannot read the lease before recording a run, recording it", "error", err)
		return true
	}
	return body.Lease == nil || body.Lease.Held
}
