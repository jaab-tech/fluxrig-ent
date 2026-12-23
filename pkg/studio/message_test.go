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
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	"github.com/jaab-tech/fluxrig/pkg/tap"
)

// idAPI stands in for the Mixer's records route searched by message_id or
// request_id, on every Rack.
type idAPI struct {
	recs   []tap.Record
	status int
}

func (a *idAPI) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if a.status != 0 {
		http.Error(w, "tap.store.enabled is off", a.status)
		return
	}
	q := r.URL.Query()
	var out []tap.Record
	for _, rec := range a.recs {
		if (q.Has("message_id") && rec.MsgID == q.Get("message_id")) || (q.Has("request_id") && rec.RequestID == q.Get("request_id")) {
			out = append(out, rec)
		}
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]any{"records": out, "total": len(out)})
}

func message(t *testing.T, tr *Traffic, query string) (int, MessageRecords) {
	t.Helper()
	rec := httptest.NewRecorder()
	tr.Message(rec, httptest.NewRequest(http.MethodGet, "/?"+query, nil))
	var page MessageRecords
	if rec.Code == http.StatusOK {
		require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &page))
	}
	return rec.Code, page
}

// A message is found by its id alone: every port that saw it, on any Rack,
// with the replies that answer it, oldest first.
func TestMessageFindsEverySightingAndTheReplies(t *testing.T) {
	at := time.Date(2026, 12, 18, 12, 0, 0, 0, time.UTC)
	req, reply, other := uuid.NewString(), uuid.NewString(), uuid.NewString()
	api := &idAPI{recs: []tap.Record{
		{Time: at.Add(2 * time.Millisecond), Rack: "rack-b", Gear: "decode-request", Port: "in", Direction: tap.In, MsgID: req},
		{Time: at, Rack: "rack-a", Gear: "encode-request", Port: "out", Direction: tap.Out, MsgID: req},
		{Time: at.Add(30 * time.Millisecond), Rack: "rack-a", Gear: "decode-reply", Port: "in", Direction: tap.In, MsgID: reply, RequestID: req},
		{Time: at, Rack: "rack-a", Gear: "encode-request", Port: "out", Direction: tap.Out, MsgID: other},
	}}
	tr := NewTraffic(nil, api, nil, nil)

	code, page := message(t, tr, "id="+req)
	require.Equal(t, http.StatusOK, code)
	var got []string
	for _, r := range page.Records {
		got = append(got, r.Rack+" "+r.Gear+"."+r.Port)
	}
	require.Equal(t, []string{"rack-a encode-request.out", "rack-b decode-request.in", "rack-a decode-reply.in"}, got)

	// From the reply, the request it answers comes too.
	code, page = message(t, tr, "id="+reply)
	require.Equal(t, http.StatusOK, code)
	require.Len(t, page.Records, 3)
	require.Equal(t, req, page.Records[0].MsgID)
}

func TestMessageRefusesWhatIsNotAnID(t *testing.T) {
	tr := NewTraffic(nil, &idAPI{}, nil, nil)
	for _, q := range []string{"", "id=", "id=01a289c2"} {
		code, _ := message(t, tr, q)
		require.Equal(t, http.StatusBadRequest, code, q)
	}
	code, _ := message(t, NewTraffic(nil, &idAPI{status: http.StatusNotImplemented}, nil, nil), "id="+uuid.NewString())
	require.Equal(t, http.StatusNotImplemented, code)
	code, _ = message(t, NewTraffic(nil, nil, nil, nil), "id="+uuid.NewString())
	require.Equal(t, http.StatusServiceUnavailable, code)
}
