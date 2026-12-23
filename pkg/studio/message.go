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
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"net/url"
	"sort"
	"strconv"
	"strings"

	"github.com/google/uuid"

	"github.com/jaab-tech/fluxrig/pkg/tap"
)

// MaxMessageRecords caps each read of the records of one message: the ports
// it crossed, both ways, and the replies that answer it.
const MaxMessageRecords = 200

// MessageRecords is what the Mixer stores of one message: every record of it,
// wherever a tap saw it, with the records of the replies that answer it and
// of the request it answers, oldest first.
type MessageRecords struct {
	Records []TrafficRecord `json:"records"`
}

// Message gives every stored record of one message, by its fluxID (id), on
// any Rack and port, with the messages it pairs with. Studio reads them
// through the Mixer's API with the browser's session, as Stored does.
func (t *Traffic) Message(w http.ResponseWriter, r *http.Request) {
	if t.api == nil {
		http.Error(w, "the stored records need the Mixer's API", http.StatusServiceUnavailable)
		return
	}
	id := r.URL.Query().Get("id")
	if _, err := uuid.Parse(id); err != nil {
		http.Error(w, "id is the fluxID of a message", http.StatusBadRequest)
		return
	}
	fail := func(err error) {
		if st, ok := errors.AsType[*errStoreStatus](err); ok {
			http.Error(w, st.body, st.status)
			return
		}
		http.Error(w, "the stored records were not read: "+err.Error(), http.StatusBadGateway)
	}
	recs, err := t.readByID(r.Context(), "message_id", id)
	if err != nil {
		fail(err)
		return
	}
	replies, err := t.readByID(r.Context(), "request_id", id)
	if err != nil {
		fail(err)
		return
	}
	recs = append(recs, replies...)
	asked := map[string]bool{id: true}
	for _, rec := range recs {
		if rec.RequestID == "" || asked[rec.RequestID] {
			continue
		}
		asked[rec.RequestID] = true
		requests, err := t.readByID(r.Context(), "message_id", rec.RequestID)
		if err != nil {
			fail(err)
			return
		}
		recs = append(recs, requests...)
	}

	// A reply that answers this message also names it; each sighting shows once.
	seen := map[string]bool{}
	out := MessageRecords{Records: []TrafficRecord{}}
	sort.SliceStable(recs, func(i, j int) bool { return recs[i].Time.Before(recs[j].Time) })
	for _, rec := range recs {
		k := strings.Join([]string{rec.MsgID, rec.Rack, rec.Gear, rec.Port, string(rec.Direction), rec.Time.String()}, "|")
		if seen[k] {
			continue
		}
		seen[k] = true
		out.Records = append(out.Records, t.name(rec))
	}
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	_ = json.NewEncoder(w).Encode(out)
}

// readByID reads the stored records whose message_id or request_id is id,
// oldest first, on every Rack.
func (t *Traffic) readByID(ctx context.Context, key, id string) ([]tap.Record, error) {
	q := url.Values{key: {id}, "order": {"oldest"}, "limit": {strconv.Itoa(MaxMessageRecords)}}
	req := httptest.NewRequest(http.MethodGet, "/api/v1/taps/records?"+q.Encode(), nil).WithContext(ctx)
	rec := httptest.NewRecorder()
	t.api.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		return nil, &errStoreStatus{status: rec.Code, body: strings.TrimSpace(rec.Body.String())}
	}
	var body struct {
		Records []tap.Record `json:"records"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		return nil, err
	}
	return body.Records, nil
}
