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
	"strconv"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/jaab-tech/fluxrig/pkg/tap"
)

// recordsAPI stands in for the Mixer's records route: it answers each gear
// with the records it holds, newest first, seen before to.
type recordsAPI struct {
	byGear map[string][]tap.Record
	status int
	asked  []string
}

func (a *recordsAPI) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	a.asked = append(a.asked, r.URL.String())
	if a.status != 0 {
		http.Error(w, "tap.store.enabled is off", a.status)
		return
	}
	q := r.URL.Query()
	limit, _ := strconv.Atoi(q.Get("limit"))
	var to time.Time
	if v := q.Get("to"); v != "" {
		to, _ = time.Parse(time.RFC3339Nano, v)
	}
	var out []tap.Record
	for _, rec := range a.byGear[q.Get("gear")+"."+q.Get("port")] {
		if to.IsZero() || rec.Time.Before(to) {
			out = append(out, rec)
		}
	}
	total := len(out)
	if len(out) > limit {
		out = out[:limit]
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]any{"records": out, "total": total})
}

func stored(t *testing.T, tr *Traffic, query string) (int, StoredPage) {
	t.Helper()
	rec := httptest.NewRecorder()
	tr.Stored(rec, httptest.NewRequest(http.MethodGet, "/?"+query, nil))
	var page StoredPage
	if rec.Code == http.StatusOK {
		require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &page))
	}
	return rec.Code, page
}

// The records of several ports come newest first, in one page, and More says
// the Mixer has older ones.
func TestStoredMergesTheGearsNewestFirst(t *testing.T) {
	at := time.Date(2026, 12, 18, 2, 0, 0, 0, time.UTC)
	rec := func(gear string, s int) tap.Record {
		return tap.Record{Time: at.Add(time.Duration(s) * time.Second), Rack: "rack-1", Gear: gear, MsgID: gear + strconv.Itoa(s), MTI: "0100"}
	}
	api := &recordsAPI{byGear: map[string][]tap.Record{
		"decode-request.in": {rec("decode-request", 5), rec("decode-request", 3), rec("decode-request", 1)},
		"decode-reply.in":   {rec("decode-reply", 4), rec("decode-reply", 2)},
	}}
	tr := NewTraffic(nil, api, nil, nil)

	code, page := stored(t, tr, "rack=rack-1&port=decode-request.in&port=decode-reply.in&limit=3")
	require.Equal(t, http.StatusOK, code)
	var ids []string
	for _, r := range page.Records {
		ids = append(ids, r.MsgID)
	}
	require.Equal(t, []string{"decode-request5", "decode-reply4", "decode-request3"}, ids)
	require.True(t, page.More)

	code, page = stored(t, tr, "rack=rack-1&port=decode-request.in&port=decode-reply.in&limit=3&to="+at.Add(3*time.Second).Format(time.RFC3339Nano))
	require.Equal(t, http.StatusOK, code)
	require.Len(t, page.Records, 2)
	require.Equal(t, "decode-reply2", page.Records[0].MsgID)
	require.False(t, page.More)
}

// Ports named with their Rack are read from each Rack.
func TestStoredReadsPortsOnSeveralRacks(t *testing.T) {
	api := &recordsAPI{byGear: map[string][]tap.Record{"decode-request.in": {{Rack: "rack-1", Gear: "decode-request", Port: "in", MsgID: "m-1"}}}}
	tr := NewTraffic(nil, api, nil, nil)
	code, _ := stored(t, tr, "port=rack-1/decode-request.in&port=rack-2/decode-reply.in")
	require.Equal(t, http.StatusOK, code)
	require.Len(t, api.asked, 2)
	require.Contains(t, api.asked[0], "rack=rack-1")
	require.Contains(t, api.asked[1], "rack=rack-2")
}

// A Mixer that stores no records answers 501, and Studio passes it on.
func TestStoredPassesOnTheMixersRefusal(t *testing.T) {
	tr := NewTraffic(nil, &recordsAPI{status: http.StatusNotImplemented}, nil, nil)
	code, _ := stored(t, tr, "rack=rack-1&port=g.in")
	require.Equal(t, http.StatusNotImplemented, code)
}

func TestStoredRefusesABadQuery(t *testing.T) {
	tr := NewTraffic(nil, &recordsAPI{}, nil, nil)
	for _, q := range []string{"", "rack=r", "port=g.in", "rack=r&port=g", "rack=r&port=g.in&to=yesterday", "rack=r&port=g.in&limit=0", "rack=r&port=g.in&limit=5000"} {
		code, _ := stored(t, tr, q)
		require.Equal(t, http.StatusBadRequest, code, q)
	}
	code, _ := stored(t, NewTraffic(nil, nil, nil, nil), "rack=r&port=g.in")
	require.Equal(t, http.StatusServiceUnavailable, code)
}
