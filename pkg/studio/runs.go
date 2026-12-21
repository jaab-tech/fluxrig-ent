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

package studio

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/jaab-tech/fluxrig/pkg/runstats"

	"github.com/jaab-tech/fluxrig-ent/pkg/gears/sim_load"
)

// RunsSubject is the prefix that sim_load files its evidence under by default:
// <prefix>.<rack>.<run_id>. A run filed under another record_subject is not
// listed here.
const RunsSubject = "flux.record.test"

// RunsReadLimit bounds how many records of the trail one reading takes. The
// Mixer keeps the latest at the limit.
const RunsReadLimit = 2000

// RunState says how far a run got in the trail.
const (
	// StateClosed: the trail holds the closing event, with the verdict.
	StateClosed = "closed"
	// StateOpen: the trail holds the start and no closing yet. The run is still
	// going, or it ended and the Mixer has not sealed its closing event, or the
	// gear stopped before it could write one.
	StateOpen = "open"
)

// Run is one load run as the audit trail tells it.
type Run struct {
	// ID is the sequence of the first record of the run in the trail, which does
	// not change once the run is closed. A run id can be used again, so it does
	// not name a run on its own.
	ID      uint64 `json:"id"`
	RunID   string `json:"run_id"`
	Rack    string `json:"rack"`
	Subject string `json:"subject"`
	State   string `json:"state"`

	StartedAt *time.Time `json:"started_at,omitempty"`
	ClosedAt  *time.Time `json:"closed_at,omitempty"`

	TestCase     string `json:"test_case,omitempty"`
	ScenarioURN  string `json:"scenario_urn,omitempty"`
	ScenarioHash string `json:"scenario_hash,omitempty"`

	Verdict string `json:"verdict,omitempty"`
	Status  string `json:"status,omitempty"`

	Sent    uint64  `json:"sent"`
	Matched uint64  `json:"matched"`
	SentTPS float64 `json:"sent_tps"`
	P50Ms   float64 `json:"round_trip_p50_ms"`
	P90Ms   float64 `json:"round_trip_p90_ms"`
	P99Ms   float64 `json:"round_trip_p99_ms"`
}

// Bucket is one bar of a latency histogram: how many round trips took at most
// UpToMs.
type Bucket struct {
	UpToMs float64 `json:"up_to_ms"`
	Count  uint64  `json:"count"`
}

// RunDetail is a closed run with all its closing event holds.
type RunDetail struct {
	Run
	Duration   string                     `json:"duration,omitempty"`
	WindowSec  float64                    `json:"window_sec"`
	Targets    int                        `json:"targets"`
	Received   uint64                     `json:"received"`
	Answered   uint64                     `json:"answered"`
	Observed   uint64                     `json:"observed"`
	Unmatched  uint64                     `json:"unmatched"`
	Expired    uint64                     `json:"expired"`
	InFlight   uint64                     `json:"in_flight"`
	Duplicates uint64                     `json:"duplicates"`
	Dropped    uint64                     `json:"dropped"`
	Errors     uint64                     `json:"errors"`
	Codes      map[string]uint64          `json:"codes,omitempty"`
	Criteria   []sim_load.CriterionResult `json:"criteria,omitempty"`
	Missing    []string                   `json:"missing,omitempty"`
	RoundTrip  []Bucket                   `json:"round_trip"`
	Service    []Bucket                   `json:"service"`
	Reports    []runstats.Report          `json:"reports"`
}

// trailRun is a run with the events it was made from.
type trailRun struct {
	Run
	closing *sim_load.ClosingEvent
}

// record is one entry of the trail as the Mixer answers a query.
type record struct {
	Subject string          `json:"subject"`
	Seq     uint64          `json:"seq"`
	Time    time.Time       `json:"time"`
	Record  json.RawMessage `json:"record"`
}

// rackOf and runOf read the Rack and the run id out of the subject an event was
// filed under, <prefix>.<rack>.<run_id>.
func rackAndRun(subject string) (rack, run string) {
	rest := strings.TrimPrefix(subject, RunsSubject+".")
	rack, run, _ = strings.Cut(rest, ".")
	return rack, run
}

// readTrail asks the Mixer for the evidence of runs, in process and past its
// authentication, so the chain is verified and the read is recorded as any other.
// A status other than 200 comes back with the Mixer's own words.
func readTrail(api http.Handler, r *http.Request, from string) (records []record, status int, msg string) {
	q := url.Values{"subject": {RunsSubject}, "limit": {strconv.Itoa(RunsReadLimit)}, "latest": {"true"}}
	if from != "" {
		q.Set("from", from)
	}
	req := httptest.NewRequest(http.MethodGet, "/api/v1/records?"+q.Encode(), nil).WithContext(r.Context())
	rec := httptest.NewRecorder()
	api.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		return nil, rec.Code, strings.TrimSpace(rec.Body.String())
	}
	var body struct {
		Entries []record `json:"entries"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		return nil, http.StatusBadGateway, "the trail answered something this Studio cannot read"
	}
	return body.Entries, http.StatusOK, ""
}

// buildRuns makes runs of the evidence events, oldest first as the trail holds
// them. A start opens a run on its subject, and the next closing on that
// subject ends it: a run id used again is another run. A closing with no start
// before it (the start fell outside what was read) is a run of its own.
func buildRuns(records []record) []trailRun {
	sort.SliceStable(records, func(i, j int) bool { return records[i].Seq < records[j].Seq })
	var runs []*trailRun
	open := map[string]*trailRun{}
	for _, e := range records {
		var head struct {
			Type string `json:"type"`
		}
		if json.Unmarshal(e.Record, &head) != nil {
			continue
		}
		rack, runID := rackAndRun(e.Subject)
		at := e.Time
		switch head.Type {
		case "test.started":
			var ev sim_load.AuditEvent
			if json.Unmarshal(e.Record, &ev) != nil {
				continue
			}
			tr := &trailRun{Run: Run{
				ID: e.Seq, RunID: firstNonEmpty(ev.RunID, runID), Rack: rack, Subject: e.Subject, State: StateOpen,
				StartedAt: &at, TestCase: ev.TestCase, ScenarioURN: ev.ScenarioURN, ScenarioHash: ev.ScenarioHash,
			}}
			open[e.Subject] = tr
			runs = append(runs, tr)
		case "test.closing":
			var ev sim_load.ClosingEvent
			if json.Unmarshal(e.Record, &ev) != nil {
				continue
			}
			tr := open[e.Subject]
			if tr == nil {
				tr = &trailRun{Run: Run{ID: e.Seq, RunID: firstNonEmpty(ev.RunID, runID), Rack: rack, Subject: e.Subject}}
				runs = append(runs, tr)
			}
			delete(open, e.Subject)
			closedAt := at
			tr.ClosedAt, tr.State, tr.closing = &closedAt, StateClosed, &ev
			tr.TestCase = firstNonEmpty(ev.TestCase, tr.TestCase)
			tr.ScenarioURN = firstNonEmpty(ev.ScenarioURN, tr.ScenarioURN)
			tr.ScenarioHash = firstNonEmpty(ev.ScenarioHash, tr.ScenarioHash)
			tr.Verdict, tr.Status = ev.Verdict, ev.Status
			tr.Sent, tr.Matched, tr.SentTPS = ev.Sent, ev.Matched, ev.SentTPS
			tr.P50Ms, tr.P90Ms, tr.P99Ms = ev.RoundTripP50Ms, ev.RoundTripP90Ms, ev.RoundTripP99Ms
		}
	}
	out := make([]trailRun, len(runs))
	for i, r := range runs {
		out[i] = *r
	}
	return out
}

func firstNonEmpty(values ...string) string {
	for _, v := range values {
		if v != "" {
			return v
		}
	}
	return ""
}

// detail is the closing event of a run made readable: the histograms behind its
// quantiles are rebuilt from the reports of the observers and the responders.
func detail(tr trailRun) RunDetail {
	d := RunDetail{Run: tr.Run, RoundTrip: []Bucket{}, Service: []Bucket{}, Reports: []runstats.Report{}}
	ev := tr.closing
	if ev == nil {
		return d
	}
	d.Duration, d.WindowSec, d.Targets = ev.Duration, ev.WindowSec, ev.Targets
	d.Received, d.Answered, d.Observed = ev.Received, ev.Answered, ev.Observed
	d.Unmatched, d.Expired, d.InFlight, d.Duplicates = ev.Unmatched, ev.Expired, ev.InFlight, ev.Duplicates
	d.Dropped, d.Errors = ev.Dropped, ev.Errors
	d.Codes, d.Criteria, d.Missing = ev.Codes, ev.Criteria, ev.Missing
	if ev.Reports != nil {
		d.Reports = ev.Reports
	}
	var roundTrip, service runstats.Histogram
	for _, rep := range ev.Reports {
		if rep.Latency == nil {
			continue
		}
		switch rep.Role {
		case runstats.RoleObserver:
			roundTrip.Merge(*rep.Latency)
		case runstats.RoleResponder:
			service.Merge(*rep.Latency)
		}
	}
	d.RoundTrip, d.Service = buckets(roundTrip), buckets(service)
	return d
}

func buckets(h runstats.Histogram) []Bucket {
	out := []Bucket{}
	for i, n := range h.Buckets {
		if n > 0 {
			out = append(out, Bucket{UpToMs: float64(runstats.UpperBound(i)) / float64(time.Millisecond), Count: n})
		}
	}
	return out
}

// Runs serves what Studio shows of load runs.
type Runs struct {
	// API is the Mixer's own API past its authentication: the trail is read
	// through it.
	API http.Handler
}

func writeJSON(w http.ResponseWriter, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	_ = json.NewEncoder(w).Encode(v)
}

// trailFailure says why the trail could not be read, with the Mixer's status.
func trailFailure(w http.ResponseWriter, status int, msg string) {
	if msg == "" {
		msg = http.StatusText(status)
	}
	http.Error(w, msg, status)
}

// List answers the runs of the trail, newest first.
func (rs *Runs) List(w http.ResponseWriter, r *http.Request) {
	records, status, msg := readTrail(rs.API, r, r.URL.Query().Get("from"))
	if status != http.StatusOK {
		trailFailure(w, status, msg)
		return
	}
	runs := buildRuns(records)
	out := make([]Run, 0, len(runs))
	for i := len(runs) - 1; i >= 0; i-- {
		out = append(out, runs[i].Run)
	}
	writeJSON(w, out)
}

// One answers a run with all its closing event holds.
func (rs *Runs) One(w http.ResponseWriter, r *http.Request) {
	id, err := strconv.ParseUint(r.PathValue("id"), 10, 64)
	if err != nil {
		http.Error(w, "a run is named by the number the list gave it", http.StatusBadRequest)
		return
	}
	records, status, msg := readTrail(rs.API, r, "")
	if status != http.StatusOK {
		trailFailure(w, status, msg)
		return
	}
	for _, tr := range buildRuns(records) {
		if tr.ID == id {
			writeJSON(w, detail(tr))
			return
		}
	}
	http.Error(w, "no run with this number in the trail: it may be older than what Studio reads", http.StatusNotFound)
}
