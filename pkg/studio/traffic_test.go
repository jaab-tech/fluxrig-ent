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
	"bufio"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/nats-io/nats.go"
	"github.com/stretchr/testify/require"

	"github.com/jaab-tech/fluxrig/pkg/manager"
	"github.com/jaab-tech/fluxrig/pkg/mixer/api"
	"github.com/jaab-tech/fluxrig/pkg/tap"
)

const tinySpec = `spec:
  id: tiny
  version: 1.0.0
  messages:
    catalog:
      "0100": {name: "Authorization Request", flow: request, pairs_with: "0110"}
      "0110": {name: "Authorization Response", flow: response, pairs_with: "0100"}
  enums:
    txn_type:
      closed: true
      values:
        "01": {name: "Cash withdrawal"}
    response_code:
      closed: true
      values:
        "00": {name: "Approved"}
        "05": {name: "Do not honor"}
  fields:
    2:
      name: "Primary Account Number"
      meaning: "The card number."
      sensitivity: pan
    3:
      name: "Processing Code"
      subfields:
        layout: positional
        parts:
          - name: Transaction type
            values_ref: txn_type
          - name: Account type, from
          - name: Account type, to
    39:
      name: "Response Code"
      meaning: "The decision of the issuer."
      values_ref: response_code
`

// specStore is a store of protocol specs with one spec in it.
type specStore struct {
	manager.Manager
	content []byte
	hash    string
	lists   int
	mu      sync.Mutex
}

func newSpecStore(content string) *specStore {
	sum := sha256.Sum256([]byte(content))
	return &specStore{content: []byte(content), hash: hex.EncodeToString(sum[:])}
}

func (s *specStore) List(context.Context) ([]manager.ArtifactInfo, error) {
	s.mu.Lock()
	s.lists++
	s.mu.Unlock()
	return []manager.ArtifactInfo{
		{Kind: manager.KindScenario, Name: "a-scenario", Hash: "ffff" + s.hash[4:]},
		{Kind: manager.KindSpec, Name: "tiny", Tag: "1.0.0", Hash: s.hash},
	}, nil
}

func (s *specStore) Load(_ context.Context, urn string) ([]byte, error) {
	if urn != s.hash {
		return nil, errors.New("not found")
	}
	return s.content, nil
}

// tapAPI stands in for the Mixer's tap route: it records the opens it gets
// and refuses the gears in refuse, as the Mixer refuses a port it does not
// know.
type tapAPI struct {
	mu      sync.Mutex
	opens   []string
	bodies  []string
	refuse  map[string]int
	clearOK bool
}

func (a *tapAPI) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	raw, _ := io.ReadAll(r.Body)
	var body struct {
		TTL   string `json:"ttl"`
		Clear bool   `json:"clear"`
	}
	_ = json.Unmarshal(raw, &body)
	a.mu.Lock()
	if r.Method == http.MethodDelete {
		a.opens = append(a.opens, r.Method+" "+r.URL.Path+"?"+r.URL.RawQuery)
	} else {
		a.opens = append(a.opens, r.Method+" "+r.URL.Path+" ttl="+body.TTL)
	}
	a.bodies = append(a.bodies, string(raw))
	a.mu.Unlock()
	w.Header().Set("Content-Type", "application/json")
	for gear, status := range a.refuse {
		if strings.Contains(r.URL.Path, "/gears/"+gear+"/") {
			w.WriteHeader(status)
			_, _ = w.Write([]byte(`{"code":"unknown_port","error":"gear ` + gear + ` has no such port"}`))
			return
		}
	}
	if body.Clear && !a.clearOK {
		w.WriteHeader(http.StatusForbidden)
		_, _ = w.Write([]byte(`{"code":"clear_not_allowed","error":"no clear taps here"}`))
		return
	}
	_, _ = w.Write([]byte(`{"rack":"rack-1","taps":[]}`))
}

func (a *tapAPI) body(i int) string {
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.bodies[i]
}

func (a *tapAPI) list() []string {
	a.mu.Lock()
	defer a.mu.Unlock()
	return append([]string(nil), a.opens...)
}

func (a *tapAPI) count() int {
	a.mu.Lock()
	defer a.mu.Unlock()
	return len(a.opens)
}

type trafficOpen struct {
	Rack      string       `json:"rack"`
	Ports     []string     `json:"ports"`
	Clear     bool         `json:"clear"`
	OpensTaps bool         `json:"opens_taps"`
	Refused   []TapRefusal `json:"refused"`
}

func openTraffic(t *testing.T, srv *httptest.Server, query string) (*sseReader, trafficOpen, context.CancelFunc) {
	t.Helper()
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, srv.URL+"?"+query, nil)
	require.NoError(t, err)
	resp, err := http.DefaultClient.Do(req)
	require.NoError(t, err)
	t.Cleanup(func() { _ = resp.Body.Close() })
	require.Equal(t, http.StatusOK, resp.StatusCode)
	rd := &sseReader{t: t, br: bufio.NewReader(resp.Body)}
	ev, data := rd.next()
	require.Equal(t, "open", ev)
	var open trafficOpen
	require.NoError(t, json.Unmarshal([]byte(data), &open))
	return rd, open, cancel
}

func publishRecord(t *testing.T, nc *nats.Conn, rec tap.Record) {
	t.Helper()
	b, err := json.Marshal(rec)
	require.NoError(t, err)
	require.NoError(t, nc.Publish(tap.Subject(rec.Rack, rec.Gear, rec.Port), b))
	require.NoError(t, nc.Flush())
}

func readRecord(t *testing.T, rd *sseReader) TrafficRecord {
	t.Helper()
	ev, data := rd.next()
	require.Equal(t, "record", ev, data)
	var rec TrafficRecord
	require.NoError(t, json.Unmarshal([]byte(data), &rec))
	return rec
}

func TestTrafficNeedsTheBus(t *testing.T) {
	rec := httptest.NewRecorder()
	NewTraffic(nil, nil, nil, nil).Stream(rec, httptest.NewRequest(http.MethodGet, "/?rack=r&port=g.in", nil))
	require.Equal(t, http.StatusServiceUnavailable, rec.Code)
}

func TestTrafficRefusesABadQuery(t *testing.T) {
	tr := NewTraffic(testBus(t), &tapAPI{}, nil, nil)
	many := "rack=r"
	for i := range TrafficMaxPorts + 1 {
		many += "&port=g.p" + strconv.Itoa(i)
	}
	for _, q := range []string{"", "rack=r", "port=g.in", "rack=r&port=g", "rack=r&port=g.", "rack=r&port=.in", "rack=r&port=g.a.b",
		"rack=r&port=g.in&clear=maybe", "port=/g.in", "port=r/g", "port=r/g/x.in", "rack=r&port=r/g.a.b", "rack=r&port=g.in&keep=soon", "rack=r&port=g.in&keep=-1h", many} {
		rec := httptest.NewRecorder()
		tr.Stream(rec, httptest.NewRequest(http.MethodGet, "/?"+q, nil))
		require.Equal(t, http.StatusBadRequest, rec.Code, q)
	}
	require.Zero(t, tr.following(), "a refused browser opens no subscription")
}

// Studio opens the taps of the gears it follows, sends their records with
// the fields named from the spec, and leaves the bus when the browser goes.
func TestTrafficOpensTheTapsAndNamesTheFields(t *testing.T) {
	nc := testBus(t)
	store := newSpecStore(tinySpec)
	api := &tapAPI{}
	tr := NewTraffic(nc, api, store, nil)
	srv := httptest.NewServer(http.HandlerFunc(tr.Stream))
	t.Cleanup(srv.Close)

	rd, open, cancel := openTraffic(t, srv, "rack=rack-1&port=decode-request.in&port=decode-reply.in")
	require.Equal(t, []string{"decode-request.in", "decode-reply.in"}, open.Ports)
	require.Empty(t, open.Refused)
	require.Equal(t, []string{
		"POST /api/v1/racks/rack-1/gears/decode-request/ports/in/tap ttl=1m0s",
		"POST /api/v1/racks/rack-1/gears/decode-reply/ports/in/tap ttl=1m0s",
	}, api.opens)
	require.Equal(t, 2, tr.following())

	publishRecord(t, nc, tap.Record{Rack: "rack-1", Gear: "decode-reply", Port: "in", MTI: "0110", SpecHash: store.hash[:12],
		Fields:    []tap.Field{{ID: 2, Value: "411111******1111", Masked: true}, {ID: 39, Value: "05"}, {ID: 99, Value: "x"}},
		RequestID: "req-1", RoundTripMicros: 1200})
	got := readRecord(t, rd)
	require.True(t, got.Named)
	require.Equal(t, "Authorization Response", got.MTIName)
	require.Equal(t, "req-1", got.RequestID)
	require.Len(t, got.Fields, 3)
	require.Equal(t, "Primary Account Number", got.Fields[0].Name)
	require.True(t, got.Fields[0].Masked)
	require.Empty(t, got.Fields[0].ValueName)
	require.Equal(t, "Response Code", got.Fields[1].Name)
	require.Equal(t, "The decision of the issuer.", got.Fields[1].Meaning)
	require.Equal(t, "Do not honor", got.Fields[1].ValueName)
	require.Empty(t, got.Fields[2].Name, "a field the spec does not name keeps its number only")

	// A gear nobody follows reaches nobody.
	publishRecord(t, nc, tap.Record{Rack: "rack-1", Gear: "router", Port: "in", MTI: "0100"})
	publishRecord(t, nc, tap.Record{Rack: "rack-1", Gear: "decode-request", Port: "in", MTI: "0100", SpecHash: store.hash[:12]})
	got = readRecord(t, rd)
	require.Equal(t, "decode-request", got.Gear)
	require.Equal(t, "Authorization Request", got.MTIName)

	cancel()
	waitFor(t, "Studio leaves the bus when the browser goes", func() bool { return tr.following() == 0 })
}

// A stream that names each port with its Rack follows ports on several
// Racks at once, opens each tap on its own Rack, and names each port back as
// it was asked.
func TestTrafficFollowsPortsOnSeveralRacks(t *testing.T) {
	nc := testBus(t)
	api := &tapAPI{}
	tr := NewTraffic(nc, api, newSpecStore(tinySpec), nil)
	srv := httptest.NewServer(http.HandlerFunc(tr.Stream))
	t.Cleanup(srv.Close)

	rd, open, _ := openTraffic(t, srv, "port=rack-1/decode-request.in&port=rack-2/decode-reply.in")
	require.Empty(t, open.Rack)
	require.Equal(t, []string{"rack-1/decode-request.in", "rack-2/decode-reply.in"}, open.Ports)
	require.Equal(t, []string{
		"POST /api/v1/racks/rack-1/gears/decode-request/ports/in/tap ttl=1m0s",
		"POST /api/v1/racks/rack-2/gears/decode-reply/ports/in/tap ttl=1m0s",
	}, api.opens)

	// The same port on a Rack nobody follows reaches nobody.
	publishRecord(t, nc, tap.Record{Rack: "rack-2", Gear: "decode-request", Port: "in", MTI: "0100"})
	publishRecord(t, nc, tap.Record{Rack: "rack-2", Gear: "decode-reply", Port: "in", MTI: "0110"})
	publishRecord(t, nc, tap.Record{Rack: "rack-1", Gear: "decode-request", Port: "in", MTI: "0100"})
	// Each Rack is its own subscription, so the two records may arrive in
	// either order.
	var seen []string
	for range 2 {
		got := readRecord(t, rd)
		seen = append(seen, got.Rack+"/"+got.Gear)
	}
	require.ElementsMatch(t, []string{"rack-2/decode-reply", "rack-1/decode-request"}, seen)
}

// A spec the store does not have leaves the fields unnamed, and Studio
// does not ask the store again for each record.
func TestTrafficWithoutTheSpecKeepsTheNumbers(t *testing.T) {
	nc := testBus(t)
	store := newSpecStore(tinySpec)
	tr := NewTraffic(nc, &tapAPI{}, store, nil)
	srv := httptest.NewServer(http.HandlerFunc(tr.Stream))
	t.Cleanup(srv.Close)
	rd, _, _ := openTraffic(t, srv, "rack=rack-1&port=codec.in")

	for range 3 {
		publishRecord(t, nc, tap.Record{Rack: "rack-1", Gear: "codec", Port: "in", MTI: "0100", SpecHash: "000000000000",
			Fields: []tap.Field{{ID: 39, Value: "00"}}})
		got := readRecord(t, rd)
		require.False(t, got.Named)
		require.Empty(t, got.Fields[0].Name)
		require.Equal(t, "00", got.Fields[0].Value)
	}
	require.Equal(t, 1, store.lists, "the store was asked again for a spec it does not have")
}

// A port the Rack refuses is named in the open event, and Studio still
// follows the others.
func TestTrafficReportsTheRefusedTaps(t *testing.T) {
	nc := testBus(t)
	api := &tapAPI{refuse: map[string]int{"router": http.StatusNotFound}}
	tr := NewTraffic(nc, api, nil, nil)
	srv := httptest.NewServer(http.HandlerFunc(tr.Stream))
	t.Cleanup(srv.Close)

	rd, open, _ := openTraffic(t, srv, "rack=rack-1&port=router.in&port=codec.in")
	require.Equal(t, []TapRefusal{{Rack: "rack-1", Gear: "router", Port: "in", Status: http.StatusNotFound, Code: "unknown_port", Error: "gear router has no such port"}}, open.Refused)

	publishRecord(t, nc, tap.Record{Rack: "rack-1", Gear: "codec", Port: "in", MTI: "0100"})
	require.Equal(t, "codec", readRecord(t, rd).Gear)
}

// clear=true asks the Rack for clear values.
func TestTrafficAsksForClearValues(t *testing.T) {
	nc := testBus(t)
	tr := NewTraffic(nc, &tapAPI{}, nil, nil)
	srv := httptest.NewServer(http.HandlerFunc(tr.Stream))
	t.Cleanup(srv.Close)
	_, open, _ := openTraffic(t, srv, "rack=rack-1&port=codec.in&clear=true")
	require.True(t, open.Clear)
	require.Len(t, open.Refused, 1)
	require.Equal(t, "clear_not_allowed", open.Refused[0].Code)
}

// With OpenTaps off Studio only follows: it opens no tap.
func TestTrafficCanOnlyFollow(t *testing.T) {
	nc := testBus(t)
	api := &tapAPI{}
	tr := NewTraffic(nc, api, nil, nil)
	tr.OpenTaps = false
	srv := httptest.NewServer(http.HandlerFunc(tr.Stream))
	t.Cleanup(srv.Close)
	rd, _, _ := openTraffic(t, srv, "rack=rack-1&port=codec.in")
	publishRecord(t, nc, tap.Record{Rack: "rack-1", Gear: "codec", Port: "in", MTI: "0100"})
	require.Equal(t, "codec", readRecord(t, rd).Gear)
	require.Zero(t, api.count())
}

// A read session follows the taps that are open: Studio opens, renews
// and clears none for it, and says so.
func TestTrafficOpensNoTapForAReader(t *testing.T) {
	nc := testBus(t)
	taps := &tapAPI{}
	tr := NewTraffic(nc, taps, nil, nil)
	tr.Renew = 10 * time.Millisecond
	tr.ScopeOf = func(context.Context) (api.Scope, bool) { return api.ScopeRead, true }
	srv := httptest.NewServer(http.HandlerFunc(tr.Stream))
	t.Cleanup(srv.Close)
	rd, open, _ := openTraffic(t, srv, "rack=rack-1&port=codec.in&clear=true")
	require.False(t, open.Clear)
	require.False(t, open.OpensTaps)
	publishRecord(t, nc, tap.Record{Rack: "rack-1", Gear: "codec", Port: "in", MTI: "0100"})
	require.Equal(t, "codec", readRecord(t, rd).Gear)
	// Five renewal periods pass with no open and no renewal.
	require.Never(t, func() bool { return taps.count() > 0 }, 5*tr.Renew, tr.Renew, "no tap is opened or renewed for a reader")
}

// A writer may open a clear tap on a gear that a reader also follows. The
// reader gets no clear record, and is told once why; the masked records still
// reach it. A writer on the same gear gets every record. With
// ReadersSeeClear the reader gets the clear records too.
func TestTrafficKeepsClearRecordsFromAReader(t *testing.T) {
	for _, readersSeeClear := range []bool{false, true} {
		t.Run(fmt.Sprintf("ReadersSeeClear=%v", readersSeeClear), func(t *testing.T) {
			nc := testBus(t)
			tr := NewTraffic(nc, &tapAPI{clearOK: true}, nil, nil)
			tr.ReadersSeeClear = readersSeeClear
			tr.ScopeOf = func(ctx context.Context) (api.Scope, bool) {
				if r, _ := ctx.Value(readerKey{}).(bool); r {
					return api.ScopeRead, true
				}
				return api.ScopeWrite, true
			}
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Query().Get("as") == "reader" {
					r = r.WithContext(context.WithValue(r.Context(), readerKey{}, true))
				}
				tr.Stream(w, r)
			}))
			t.Cleanup(srv.Close)
			writer, _, _ := openTraffic(t, srv, "rack=rack-1&port=codec.in&clear=true")
			reader, _, _ := openTraffic(t, srv, "rack=rack-1&port=codec.in&as=reader")

			publishRecord(t, nc, tap.Record{Rack: "rack-1", Gear: "codec", Port: "in", MTI: "0100", MsgID: "clear-1", Clear: true})
			publishRecord(t, nc, tap.Record{Rack: "rack-1", Gear: "codec", Port: "in", MTI: "0100", MsgID: "clear-2", Clear: true})
			publishRecord(t, nc, tap.Record{Rack: "rack-1", Gear: "codec", Port: "in", MTI: "0100", MsgID: "masked-1"})

			for _, want := range []string{"clear-1", "clear-2", "masked-1"} {
				require.Equal(t, want, readRecord(t, writer).MsgID, "the writer gets every record")
			}
			if readersSeeClear {
				for _, want := range []string{"clear-1", "clear-2", "masked-1"} {
					require.Equal(t, want, readRecord(t, reader).MsgID, "the binary lets readers see clear records")
				}
				return
			}
			ev, data := reader.next()
			require.Equal(t, "withheld", ev, data)
			require.Contains(t, data, "masked records only")
			require.Equal(t, "masked-1", readRecord(t, reader).MsgID, "one withheld event, then the masked record")
		})
	}
}

// readerKey marks a request of the test as made by a read session.
type readerKey struct{}

// While the browser follows, Studio renews the taps.
func TestTrafficRenewsTheTaps(t *testing.T) {
	nc := testBus(t)
	api := &tapAPI{}
	tr := NewTraffic(nc, api, nil, nil)
	tr.Renew = 20 * time.Millisecond
	srv := httptest.NewServer(http.HandlerFunc(tr.Stream))
	t.Cleanup(srv.Close)
	_, _, _ = openTraffic(t, srv, "rack=rack-1&port=codec.in&keep=2h")
	waitFor(t, "Studio renews the tap", func() bool { return api.count() >= 3 })
	var first, renewal map[string]any
	require.NoError(t, json.Unmarshal([]byte(api.body(0)), &first))
	require.NoError(t, json.Unmarshal([]byte(api.body(1)), &renewal))
	viewer, _ := first["viewer"].(string)
	require.True(t, strings.HasPrefix(viewer, "studio-"), "the stream names itself as the viewer")
	require.Equal(t, map[string]any{"ttl": tr.TTL.String(), "clear": false, "keep": "2h", "viewer": viewer}, first, "the first open sends the settings")
	require.Equal(t, map[string]any{"ttl": tr.TTL.String(), "viewer": viewer}, renewal, "a renewal sends the ttl alone, as the same viewer")
}

// When the browser stops following, Studio ends its part of each tap it opened.
func TestTrafficClosesItsPartWhenTheBrowserLeaves(t *testing.T) {
	nc := testBus(t)
	api := &tapAPI{}
	tr := NewTraffic(nc, api, nil, nil)
	srv := httptest.NewServer(http.HandlerFunc(tr.Stream))
	t.Cleanup(srv.Close)
	_, _, cancel := openTraffic(t, srv, "rack=rack-1&port=codec.in&port=codec.out")
	var first map[string]any
	require.NoError(t, json.Unmarshal([]byte(api.body(0)), &first))
	viewer, _ := first["viewer"].(string)
	cancel()
	waitFor(t, "Studio closes its part", func() bool { return api.count() >= 4 })
	opens := api.list()
	require.Contains(t, opens, "DELETE /api/v1/racks/rack-1/gears/codec/ports/in/tap?viewer="+viewer)
	require.Contains(t, opens, "DELETE /api/v1/racks/rack-1/gears/codec/ports/out/tap?viewer="+viewer)
}

// The parts of a divided field are named from the spec, with their values.
func TestTrafficNamesTheParts(t *testing.T) {
	store := newSpecStore(tinySpec)
	tr := NewTraffic(nil, nil, store, nil)
	got := tr.name(tap.Record{MTI: "0100", SpecHash: store.hash[:12], Fields: []tap.Field{
		{ID: 3, Value: "011020"}, {ID: 3, Sub: "1", Value: "01"}, {ID: 3, Sub: "2", Value: "10"},
	}})
	require.Equal(t, "Processing Code", got.Fields[0].Name)
	require.Equal(t, "Transaction type", got.Fields[1].Name)
	require.Equal(t, "Cash withdrawal", got.Fields[1].ValueName)
	require.Equal(t, "Account type, from", got.Fields[2].Name)
}

// A binary that holds a spec outside the store names a record the same way.
func TestARecordIsNamedFromTheContentOfASpec(t *testing.T) {
	sem, err := SemanticsOf([]byte(tinySpec), "sha256:abc")
	require.NoError(t, err)
	require.Equal(t, "abc", sem.Hash)
	got := NameRecord(sem, tap.Record{MTI: "0100", Fields: []tap.Field{{ID: 3, Sub: "1", Value: "01"}}})
	require.True(t, got.Named)
	require.Equal(t, "Transaction type", got.Fields[0].Name)
	require.Equal(t, "Cash withdrawal", got.Fields[0].ValueName)

	plain := NameRecord(nil, tap.Record{MTI: "0100", Fields: []tap.Field{{ID: 3, Value: "011020"}}})
	require.False(t, plain.Named)
	require.Empty(t, plain.Fields[0].Name)
}

// The spec route gives everything the spec says, by the hash a record carries.
func TestTrafficServesTheSemanticsOfASpec(t *testing.T) {
	store := newSpecStore(tinySpec)
	tr := NewTraffic(nil, nil, store, nil)
	mux := http.NewServeMux()
	mux.HandleFunc("GET /spec/{hash}", tr.Spec)

	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/spec/"+store.hash[:12], nil))
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	var sem SpecSemantics
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &sem))
	require.Equal(t, store.hash, sem.Hash)
	require.Equal(t, "0110", sem.Messages["0100"].PairsWith)
	require.Equal(t, "request", sem.Messages["0100"].Flow)
	de39 := sem.Fields["39"]
	require.Equal(t, "Response Code", de39.Name)
	require.NotNil(t, de39.Values)
	require.True(t, de39.Values.Closed)
	require.Equal(t, []ValueSemantic{{Code: "00", Name: "Approved"}, {Code: "05", Name: "Do not honor"}}, de39.Values.Values)
	require.Equal(t, "pan", sem.Fields["2"].Sensitivity)
	require.Len(t, sem.Fields["3"].Parts, 3)
	require.Equal(t, "txn_type", sem.Fields["3"].Parts[0].Values.Name)

	rec = httptest.NewRecorder()
	mux.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/spec/000000000000", nil))
	require.Equal(t, http.StatusNotFound, rec.Code)
	rec = httptest.NewRecorder()
	mux.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/spec/abc", nil))
	require.Equal(t, http.StatusBadRequest, rec.Code)
}
