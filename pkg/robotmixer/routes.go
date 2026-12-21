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
	"errors"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/nats-io/nats.go"

	"github.com/jaab-tech/fluxrig/pkg/mixer/api"
	"github.com/jaab-tech/fluxrig/pkg/record"
	"github.com/jaab-tech/fluxrig/pkg/registry"

	"github.com/jaab-tech/fluxrig-ent/pkg/robot/wire"
)

// MaxStartBody is the largest body that a start request can have.
const MaxStartBody = 4 << 10

func (m *Mixer) routes() []api.Route {
	h := func(f http.HandlerFunc) http.Handler { return f }
	return []api.Route{
		{Pattern: "GET " + Prefix + "runners", Auth: api.AuthSession, Read: true, Handler: h(m.listRunners)},
		{Pattern: "GET " + Prefix + "runners/{runner}/catalog", Auth: api.AuthSession, Read: true, Handler: h(m.catalog)},
		{Pattern: "GET " + Prefix + "runners/{runner}/runs", Auth: api.AuthSession, Read: true, Handler: h(m.runningRuns)},
		{Pattern: "POST " + Prefix + "runners/{runner}/runs", Auth: api.AuthSession, Handler: h(m.startRun)},
		{Pattern: "DELETE " + Prefix + "runners/{runner}/runs/{run}", Auth: api.AuthSession, Handler: h(m.stopRun)},
		{Pattern: "GET " + Prefix + "runners/{runner}/events", Auth: api.AuthSession, Read: true, Handler: h(m.events)},
		{Pattern: "GET " + Prefix + "reports/{hash}", Auth: api.AuthSession, Read: true, Handler: h(m.report)},
		// The history reads the audit trail, so a read session does not reach it.
		{Pattern: "GET " + Prefix + "runs", Auth: api.AuthSession, Handler: h(m.history)},
	}
}

// Runner is a runner as the routes show it.
type Runner struct {
	Name    string `json:"name"`
	Status  string `json:"status"`
	Online  bool   `json:"online"`
	Version string `json:"version,omitempty"`
}

// runners lists the Racks of kind robot-runner.
func (m *Mixer) runners(ctx context.Context) ([]Runner, int, string) {
	rec := m.callAPI(ctx, "/api/v1/racks?kind="+url.QueryEscape(registry.KindRobotRunner))
	if rec.Code != http.StatusOK {
		return nil, rec.Code, "cannot list the runners: " + strings.TrimSpace(rec.Body.String())
	}
	var list []Runner
	if err := json.Unmarshal(rec.Body.Bytes(), &list); err != nil {
		return nil, http.StatusBadGateway, "the Mixer listed the runners in a form this extension cannot read"
	}
	return list, http.StatusOK, ""
}

// runner finds the runner that the path names, or writes the error.
func (m *Mixer) runner(w http.ResponseWriter, r *http.Request) (Runner, bool) {
	name := r.PathValue("runner")
	list, status, msg := m.runners(r.Context())
	if status != http.StatusOK {
		http.Error(w, msg, status)
		return Runner{}, false
	}
	for _, rn := range list {
		if rn.Name == name {
			return rn, true
		}
	}
	http.Error(w, "no runner is enrolled with the name "+strconv.Quote(name), http.StatusNotFound)
	return Runner{}, false
}

func (m *Mixer) listRunners(w http.ResponseWriter, r *http.Request) {
	list, status, msg := m.runners(r.Context())
	if status != http.StatusOK {
		http.Error(w, msg, status)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"runners": list})
}

// ask sends a control request to a runner and waits for its reply. A status
// other than 200 comes with the message for the caller.
func (m *Mixer) ask(ctx context.Context, runner string, req wire.Request) (wire.Reply, int, string) {
	if m.nc == nil {
		return wire.Reply{}, http.StatusServiceUnavailable, "the Mixer has no bus to reach the runners"
	}
	data, err := json.Marshal(req)
	if err != nil {
		return wire.Reply{}, http.StatusInternalServerError, "cannot encode the request"
	}
	ctx, cancel := context.WithTimeout(ctx, m.opts.RequestTimeout)
	defer cancel()
	msg, err := m.nc.RequestWithContext(ctx, wire.CtrlSubject(runner), data)
	switch {
	case errors.Is(err, nats.ErrNoResponders):
		return wire.Reply{}, http.StatusServiceUnavailable, "the runner " + strconv.Quote(runner) + " does not answer on the bus"
	case errors.Is(err, context.DeadlineExceeded), errors.Is(err, nats.ErrTimeout):
		return wire.Reply{}, http.StatusGatewayTimeout, "the runner " + strconv.Quote(runner) + " did not answer in " + m.opts.RequestTimeout.String()
	case err != nil:
		return wire.Reply{}, http.StatusBadGateway, "cannot reach the runner: " + err.Error()
	}
	var reply wire.Reply
	if err := json.Unmarshal(msg.Data, &reply); err != nil {
		return wire.Reply{}, http.StatusBadGateway, "the runner answered something this Mixer cannot read"
	}
	if reply.Code != wire.CodeOK {
		return reply, replyStatus(reply.Code), reply.Error
	}
	return reply, http.StatusOK, ""
}

// replyStatus is the HTTP status of a reply code that is not ok.
func replyStatus(code string) int {
	switch code {
	case wire.CodeBadRequest:
		return http.StatusBadRequest
	case wire.CodeUnknownSuite, wire.CodeUnknownRun:
		return http.StatusNotFound
	case wire.CodeBusy, wire.CodeNoToxiproxy:
		return http.StatusConflict
	default:
		return http.StatusBadGateway
	}
}

func (m *Mixer) catalog(w http.ResponseWriter, r *http.Request) {
	rn, ok := m.runner(w, r)
	if !ok {
		return
	}
	reply, status, msg := m.ask(r.Context(), rn.Name, wire.Request{Op: wire.OpCatalog})
	if status != http.StatusOK {
		http.Error(w, msg, status)
		return
	}
	suites := reply.Suites
	if suites == nil {
		suites = []wire.Suite{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"runner": rn.Name, "suites": suites})
}

func (m *Mixer) runningRuns(w http.ResponseWriter, r *http.Request) {
	rn, ok := m.runner(w, r)
	if !ok {
		return
	}
	reply, status, msg := m.ask(r.Context(), rn.Name, wire.Request{Op: wire.OpRuns})
	if status != http.StatusOK {
		http.Error(w, msg, status)
		return
	}
	runs := reply.Runs
	if runs == nil {
		runs = []wire.RunInfo{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"runner": rn.Name, "runs": runs})
}

// StartRequest is the body of a start: a suite of the runner's catalog and
// the commit to test.
type StartRequest struct {
	Suite  string `json:"suite"`
	Commit string `json:"commit"`
}

// Started answers a start that the runner took.
type Started struct {
	Runner string        `json:"runner"`
	Run    *wire.RunInfo `json:"run"`
	// Events is the path of the event stream of the run.
	Events string `json:"events"`
}

func (m *Mixer) startRun(w http.ResponseWriter, r *http.Request) {
	rn, ok := m.runner(w, r)
	if !ok {
		return
	}
	var req StartRequest
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, MaxStartBody))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&req); err != nil {
		http.Error(w, "the body must be a JSON object with suite and commit", http.StatusBadRequest)
		return
	}
	attrs := map[string]string{"suite": req.Suite, "commit": req.Commit}
	refuse := func(status int, msg string) {
		m.emit(r.Context(), record.Event{Action: ActionRunStart, Object: rn.Name, Outcome: "refused", Reason: msg, Attrs: attrs})
		http.Error(w, msg, status)
	}
	if req.Suite == "" {
		refuse(http.StatusBadRequest, "the body must name a suite")
		return
	}
	if rn.Status != StatusActive {
		refuse(http.StatusConflict, "the runner "+strconv.Quote(rn.Name)+" is "+rn.Status+", not active")
		return
	}
	reply, status, msg := m.ask(r.Context(), rn.Name, wire.Request{Op: wire.OpStart, Suite: req.Suite, Commit: req.Commit})
	if status != http.StatusOK {
		refuse(status, msg)
		return
	}
	if reply.Run == nil {
		refuse(http.StatusBadGateway, "the runner took the run and did not say which")
		return
	}
	attrs["run"] = reply.Run.ID
	m.emit(r.Context(), record.Event{Action: ActionRunStart, Object: rn.Name, Attrs: attrs})
	writeJSON(w, http.StatusAccepted, Started{
		Runner: rn.Name,
		Run:    reply.Run,
		Events: Prefix + "runners/" + url.PathEscape(rn.Name) + "/events?run=" + url.QueryEscape(reply.Run.ID),
	})
}

func (m *Mixer) stopRun(w http.ResponseWriter, r *http.Request) {
	rn, ok := m.runner(w, r)
	if !ok {
		return
	}
	run := r.PathValue("run")
	attrs := map[string]string{"run": run}
	_, status, msg := m.ask(r.Context(), rn.Name, wire.Request{Op: wire.OpStop, Run: run})
	if status != http.StatusOK {
		m.emit(r.Context(), record.Event{Action: ActionRunStop, Object: rn.Name, Outcome: "refused", Reason: msg, Attrs: attrs})
		http.Error(w, msg, status)
		return
	}
	m.emit(r.Context(), record.Event{Action: ActionRunStop, Object: rn.Name, Attrs: attrs})
	w.WriteHeader(http.StatusNoContent)
}

// EndedRun is a run in the history, from its record in the audit trail.
type EndedRun struct {
	Seq          uint64            `json:"seq"`
	At           time.Time         `json:"at"`
	Runner       string            `json:"runner"`
	Run          string            `json:"run"`
	Suite        string            `json:"suite"`
	Class        string            `json:"class,omitempty"`
	Commit       string            `json:"commit"`
	Result       string            `json:"result"`
	Host         string            `json:"host,omitempty"`
	PortOffset   string            `json:"port_offset,omitempty"`
	ExitCode     string            `json:"exit_code,omitempty"`
	ElapsedMs    string            `json:"elapsed_ms,omitempty"`
	Error        string            `json:"error,omitempty"`
	ReportsError string            `json:"reports_error,omitempty"`
	Reports      map[string]string `json:"reports"`
}

// history lists the runs that ended, newest first, from their records in the
// audit trail. The trail answers only what it sealed, so a run that ended a
// moment ago can be missing.
func (m *Mixer) history(w http.ResponseWriter, r *http.Request) {
	limit := m.opts.HistoryLimit
	if v := r.URL.Query().Get("limit"); v != "" {
		n, err := strconv.Atoi(v)
		if err != nil || n < 1 {
			http.Error(w, "limit must be a number of 1 or more", http.StatusBadRequest)
			return
		}
		limit = min(n, limit)
	}
	q := url.Values{"attr": {"action=" + ActionRunEnd}, "limit": {strconv.Itoa(limit)}, "latest": {"true"}}
	if rn := r.URL.Query().Get("runner"); rn != "" {
		q.Add("attr", "object="+rn)
	}
	rec := m.callAPI(r.Context(), "/api/v1/records?"+q.Encode())
	if rec.Code != http.StatusOK {
		http.Error(w, strings.TrimSpace(rec.Body.String()), rec.Code)
		return
	}
	var body struct {
		Entries []struct {
			Seq    uint64          `json:"seq"`
			Time   time.Time       `json:"time"`
			Record json.RawMessage `json:"record"`
		} `json:"entries"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		http.Error(w, "the trail answered something this extension cannot read", http.StatusBadGateway)
		return
	}
	runs := make([]EndedRun, 0, len(body.Entries))
	for i := len(body.Entries) - 1; i >= 0; i-- {
		e := body.Entries[i]
		var ev record.Event
		if json.Unmarshal(e.Record, &ev) != nil || ev.Action != ActionRunEnd {
			continue
		}
		run := EndedRun{
			Seq: e.Seq, At: ev.At, Runner: ev.Object, Run: ev.Attrs["run"], Suite: ev.Attrs["suite"],
			Class: ev.Attrs["class"], Commit: ev.Attrs["commit"], Result: ev.Attrs["result"], Host: ev.Attrs["host"],
			PortOffset: ev.Attrs["port_offset"], ExitCode: ev.Attrs["exit_code"], ElapsedMs: ev.Attrs["elapsed_ms"],
			Error: ev.Attrs["error"], ReportsError: ev.Attrs["reports_error"], Reports: map[string]string{},
		}
		// A record that the catch-up wrote is later than the end of its run.
		if t, err := time.Parse(time.RFC3339Nano, ev.Attrs["ended_at"]); err == nil {
			run.At = t
		}
		if run.At.IsZero() {
			run.At = e.Time
		}
		for k, v := range ev.Attrs {
			if kind, ok := strings.CutPrefix(k, ReportAttr); ok {
				run.Reports[kind] = v
			}
		}
		runs = append(runs, run)
	}
	writeJSON(w, http.StatusOK, map[string]any{"runs": runs})
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	body, err := json.Marshal(v)
	if err != nil {
		http.Error(w, "cannot encode the answer", http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_, _ = w.Write(append(body, '\n'))
}

// StatusActive is the status of an approved runner in the registry. A start
// goes only to an active runner.
const StatusActive = "active"
