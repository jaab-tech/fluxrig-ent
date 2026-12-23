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
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/jaab-tech/fluxrig/pkg/tap"
)

// The page of stored records Studio reads when the browser does not name one,
// and the most it reads at once.
const (
	DefaultStoredPage = 200
	MaxStoredPage     = 1000
)

// StoredPage is a page of the records the Mixer stores for some ports, newest
// first, named as the live records are.
type StoredPage struct {
	Records []TrafficRecord `json:"records"`
	// More says the Mixer stores more records before the oldest of the page.
	More bool `json:"more"`
}

// errStoreStatus is an answer of the Mixer's records route that is not 200.
type errStoreStatus struct {
	status int
	body   string
}

func (e *errStoreStatus) Error() string { return e.body }

// Stored gives the records that the Mixer stores for some ports of one Rack
// or more, newest first. The query names the ports as the live stream does
// (port, repeated, gear.port on the Rack that rack names, or rack/gear.port),
// the time before which the records were seen (to, RFC 3339, exclusive; empty
// is now) and the page size (limit).
//
// Studio reads them through the Mixer's API with the browser's session, so a
// read session gets the masked records only, and a read of clear records is in
// the audit trail.
func (t *Traffic) Stored(w http.ResponseWriter, r *http.Request) {
	if t.api == nil {
		http.Error(w, "the stored records need the Mixer's API", http.StatusServiceUnavailable)
		return
	}
	q := r.URL.Query()
	rack := q.Get("rack")
	points, err := pointsOf(rack, q["port"])
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	to := q.Get("to")
	if to != "" {
		if _, err := time.Parse(time.RFC3339Nano, to); err != nil {
			http.Error(w, "to is an RFC 3339 time", http.StatusBadRequest)
			return
		}
	}
	limit := DefaultStoredPage
	if v := q.Get("limit"); v != "" {
		n, err := strconv.Atoi(v)
		if err != nil || n < 1 || n > MaxStoredPage {
			http.Error(w, fmt.Sprintf("limit is a number from 1 to %d", MaxStoredPage), http.StatusBadRequest)
			return
		}
		limit = n
	}

	page := StoredPage{Records: []TrafficRecord{}}
	var recs []tap.Record
	for _, p := range points {
		got, total, err := t.readStored(r.Context(), p, to, limit)
		if err != nil {
			if st, ok := errors.AsType[*errStoreStatus](err); ok {
				http.Error(w, st.body, st.status)
				return
			}
			http.Error(w, "the stored records were not read: "+err.Error(), http.StatusBadGateway)
			return
		}
		if total > int64(len(got)) {
			page.More = true
		}
		recs = append(recs, got...)
	}
	// Each port gave its newest; the page is the newest of them all.
	sort.SliceStable(recs, func(i, j int) bool { return recs[i].Time.After(recs[j].Time) })
	if len(recs) > limit {
		recs, page.More = recs[:limit], true
	}
	for _, rec := range recs {
		page.Records = append(page.Records, t.name(rec))
	}
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	_ = json.NewEncoder(w).Encode(page)
}

// readStored reads the newest stored records of one port seen before to.
func (t *Traffic) readStored(ctx context.Context, p point, to string, limit int) ([]tap.Record, int64, error) {
	q := url.Values{"rack": {p.Rack}, "gear": {p.Gear}, "port": {p.Port}, "limit": {strconv.Itoa(limit)}}
	if to != "" {
		q.Set("to", to)
	}
	req := httptest.NewRequest(http.MethodGet, "/api/v1/taps/records?"+q.Encode(), nil).WithContext(ctx)
	rec := httptest.NewRecorder()
	t.api.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		return nil, 0, &errStoreStatus{status: rec.Code, body: strings.TrimSpace(rec.Body.String())}
	}
	var body struct {
		Records []tap.Record `json:"records"`
		Total   int64        `json:"total"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		return nil, 0, err
	}
	return body.Records, body.Total, nil
}
