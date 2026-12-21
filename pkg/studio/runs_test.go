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
	"strconv"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/jaab-tech/fluxrig/pkg/runstats"

	"github.com/jaab-tech/fluxrig-ent/pkg/gears/sim_load"
)

func entry(t *testing.T, seq uint64, subject string, at time.Time, v any) record {
	t.Helper()
	b, err := json.Marshal(v)
	require.NoError(t, err)
	return record{Subject: subject, Seq: seq, Time: at, Record: b}
}

var t0 = time.Date(2026, 12, 9, 12, 0, 0, 0, time.UTC)

func started(runID, testCase, urn string) sim_load.AuditEvent {
	return sim_load.AuditEvent{Type: "test.started", RunID: runID, TestCase: testCase, ScenarioURN: urn, ScenarioHash: "h-" + runID}
}

func closed(runID, verdict string, sent uint64) sim_load.ClosingEvent {
	var rt runstats.Histogram
	for i := 0; i < 90; i++ {
		rt.Observe(2 * time.Millisecond)
	}
	for i := 0; i < 10; i++ {
		rt.Observe(40 * time.Millisecond)
	}
	var svc runstats.Histogram
	svc.Observe(time.Millisecond)
	return sim_load.ClosingEvent{
		Type: "test.closing", RunID: runID, Verdict: verdict, Status: sim_load.StatusComplete,
		TestCase: "smoke", ScenarioURN: "switch:v1.0.0", ScenarioHash: "h-" + runID,
		Sent: sent, Matched: sent - 1, SentTPS: 50.5, RoundTripP50Ms: 2.5, RoundTripP90Ms: 3, RoundTripP99Ms: 41,
		Criteria: []sim_load.CriterionResult{{Name: "max_p99_ms", Threshold: 50.0, Measured: 41.0, Result: sim_load.CriterionPass}},
		Reports: []runstats.Report{
			{Gear: "src", Role: runstats.RoleSource, Sent: sent},
			{Gear: "watch", Role: runstats.RoleObserver, Latency: &rt},
			{Gear: "issuer", Role: runstats.RoleResponder, Latency: &svc},
		},
	}
}

const subjA = "flux.record.test.rack-a.smoke-1"

func TestRunsAreBuiltFromTheStartAndTheClosingOfTheTrail(t *testing.T) {
	runs := buildRuns([]record{
		entry(t, 2, subjA, t0, started("smoke-1", "smoke", "switch:v1.0.0")),
		entry(t, 5, subjA, t0.Add(10*time.Second), closed("smoke-1", sim_load.VerdictPass, 500)),
	})
	require.Len(t, runs, 1)
	r := runs[0]
	require.Equal(t, uint64(2), r.ID, "the run is named by its first record")
	require.Equal(t, "smoke-1", r.RunID)
	require.Equal(t, "rack-a", r.Rack)
	require.Equal(t, StateClosed, r.State)
	require.Equal(t, sim_load.VerdictPass, r.Verdict)
	require.Equal(t, "smoke", r.TestCase)
	require.Equal(t, "switch:v1.0.0", r.ScenarioURN)
	require.Equal(t, "h-smoke-1", r.ScenarioHash)
	require.Equal(t, uint64(500), r.Sent)
	require.Equal(t, t0, *r.StartedAt)
	require.Equal(t, t0.Add(10*time.Second), *r.ClosedAt)
}

// A run id used again is another run, and a start with no closing is open.
func TestARunIDUsedAgainIsAnotherRunAndAStartWithNoClosingIsOpen(t *testing.T) {
	runs := buildRuns([]record{
		// Out of order on purpose: the trail is read by sequence.
		entry(t, 7, subjA, t0.Add(40*time.Second), started("smoke-1", "smoke", "")),
		entry(t, 1, subjA, t0, started("smoke-1", "smoke", "")),
		entry(t, 3, subjA, t0.Add(10*time.Second), closed("smoke-1", sim_load.VerdictFail, 100)),
	})
	require.Len(t, runs, 2)
	require.Equal(t, uint64(1), runs[0].ID)
	require.Equal(t, StateClosed, runs[0].State)
	require.Equal(t, sim_load.VerdictFail, runs[0].Verdict)
	require.Equal(t, uint64(7), runs[1].ID)
	require.Equal(t, StateOpen, runs[1].State)
	require.Empty(t, runs[1].Verdict, "an open run has no verdict")
}

// Two Racks with the same run id are two runs, not one.
func TestTheSameRunIDOnTwoRacksAreTwoRuns(t *testing.T) {
	runs := buildRuns([]record{
		entry(t, 1, "flux.record.test.rack-a.r1", t0, started("r1", "smoke", "")),
		entry(t, 2, "flux.record.test.rack-b.r1", t0, started("r1", "smoke", "")),
		entry(t, 3, "flux.record.test.rack-b.r1", t0, closed("r1", sim_load.VerdictPass, 5)),
	})
	require.Len(t, runs, 2)
	require.Equal(t, StateOpen, runs[0].State)
	require.Equal(t, "rack-a", runs[0].Rack)
	require.Equal(t, StateClosed, runs[1].State)
	require.Equal(t, "rack-b", runs[1].Rack)
}

// What is not a run record is left out, and a closing whose start fell outside
// what was read is a run of its own.
func TestOtherRecordsAreIgnoredAndALoneClosingIsARun(t *testing.T) {
	runs := buildRuns([]record{
		entry(t, 1, "flux.record.test.rack-a.x", t0, map[string]any{"type": "something.else"}),
		{Subject: "flux.record.test.rack-a.x", Seq: 2, Time: t0, Record: json.RawMessage(`"not an object"`)},
		entry(t, 3, subjA, t0, closed("smoke-1", sim_load.VerdictPass, 9)),
	})
	require.Len(t, runs, 1)
	require.Equal(t, uint64(3), runs[0].ID)
	require.Equal(t, StateClosed, runs[0].State)
	require.Nil(t, runs[0].StartedAt)
}

// The histograms behind the quantiles are rebuilt from the reports.
func TestTheDetailRebuildsTheHistogramsOfARun(t *testing.T) {
	runs := buildRuns([]record{
		entry(t, 1, subjA, t0, started("smoke-1", "smoke", "switch:v1.0.0")),
		entry(t, 2, subjA, t0, closed("smoke-1", sim_load.VerdictPass, 100)),
	})
	d := detail(runs[0])
	require.Len(t, d.Criteria, 1)
	require.Equal(t, "max_p99_ms", d.Criteria[0].Name)
	require.Len(t, d.Reports, 3)
	var total uint64
	for _, b := range d.RoundTrip {
		total += b.Count
	}
	require.Equal(t, uint64(100), total)
	require.GreaterOrEqual(t, len(d.RoundTrip), 2, "the fast and the slow round trips are in different bars")
	for i := 1; i < len(d.RoundTrip); i++ {
		require.Greater(t, d.RoundTrip[i].UpToMs, d.RoundTrip[i-1].UpToMs)
	}
	require.Len(t, d.Service, 1)

	// An open run has nothing but what the start said, and never nil lists.
	open := detail(buildRuns([]record{entry(t, 1, subjA, t0, started("smoke-1", "smoke", ""))})[0])
	require.Equal(t, StateOpen, open.State)
	require.NotNil(t, open.RoundTrip)
	require.NotNil(t, open.Reports)
}

// fakeTrail answers what the Mixer's records route answers.
func fakeTrail(t *testing.T, status int, body string, seen *url.Values) http.Handler {
	t.Helper()
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		require.Equal(t, "/api/v1/records", r.URL.Path)
		if seen != nil {
			*seen = r.URL.Query()
		}
		w.WriteHeader(status)
		_, _ = w.Write([]byte(body))
	})
}

func entriesBody(t *testing.T, records ...record) string {
	t.Helper()
	b, err := json.Marshal(map[string]any{"entries": records})
	require.NoError(t, err)
	return string(b)
}

func TestListAnswersTheRunsNewestFirstAndAsksTheTrailForTheLatest(t *testing.T) {
	var q url.Values
	body := entriesBody(t,
		entry(t, 1, "flux.record.test.rack-a.old", t0, started("old", "smoke", "")),
		entry(t, 2, "flux.record.test.rack-a.old", t0, closed("old", sim_load.VerdictPass, 1)),
		entry(t, 3, "flux.record.test.rack-a.new", t0.Add(time.Hour), started("new", "soak", "")),
	)
	rs := &Runs{API: fakeTrail(t, http.StatusOK, body, &q)}
	rec := httptest.NewRecorder()
	rs.List(rec, httptest.NewRequest(http.MethodGet, "/studio/api/runs?from=2026-12-09T00:00:00Z", nil))

	require.Equal(t, http.StatusOK, rec.Code)
	require.Equal(t, "no-store", rec.Header().Get("Cache-Control"))
	var got []Run
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &got))
	require.Len(t, got, 2)
	require.Equal(t, "new", got[0].RunID)
	require.Equal(t, "old", got[1].RunID)
	require.Equal(t, RunsSubject, q.Get("subject"))
	require.Equal(t, "true", q.Get("latest"))
	require.Equal(t, strconv.Itoa(RunsReadLimit), q.Get("limit"))
	require.Equal(t, "2026-12-09T00:00:00Z", q.Get("from"))
}

func TestOneAnswersARunByItsNumberAndSaysWhenThereIsNone(t *testing.T) {
	body := entriesBody(t,
		entry(t, 4, subjA, t0, started("smoke-1", "smoke", "switch:v1.0.0")),
		entry(t, 6, subjA, t0, closed("smoke-1", sim_load.VerdictPass, 100)),
	)
	rs := &Runs{API: fakeTrail(t, http.StatusOK, body, nil)}
	ask := func(id string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodGet, "/studio/api/runs/"+id, nil)
		req.SetPathValue("id", id)
		rec := httptest.NewRecorder()
		rs.One(rec, req)
		return rec
	}
	ok := ask("4")
	require.Equal(t, http.StatusOK, ok.Code)
	var d RunDetail
	require.NoError(t, json.Unmarshal(ok.Body.Bytes(), &d))
	require.Equal(t, "smoke-1", d.RunID)
	require.NotEmpty(t, d.RoundTrip)
	require.Equal(t, http.StatusNotFound, ask("99").Code)
	require.Equal(t, http.StatusBadRequest, ask("smoke-1").Code)
}

// The trail's own refusals reach the browser with the Mixer's words and status:
// off, and a chain that does not verify, are not "no runs".
func TestTheTrailsRefusalsAreNotTurnedIntoNoRuns(t *testing.T) {
	for status, msg := range map[int]string{
		http.StatusNotImplemented:     "the audit trail is off",
		http.StatusConflict:           "seal 3 does not verify",
		http.StatusServiceUnavailable: "the store does not answer",
	} {
		rs := &Runs{API: fakeTrail(t, status, msg+"\n", nil)}
		rec := httptest.NewRecorder()
		rs.List(rec, httptest.NewRequest(http.MethodGet, "/studio/api/runs", nil))
		require.Equal(t, status, rec.Code)
		require.Contains(t, rec.Body.String(), msg)
	}
	rs := &Runs{API: fakeTrail(t, http.StatusOK, "<html>", nil)}
	rec := httptest.NewRecorder()
	rs.List(rec, httptest.NewRequest(http.MethodGet, "/studio/api/runs", nil))
	require.Equal(t, http.StatusBadGateway, rec.Code)
}
