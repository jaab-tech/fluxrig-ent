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
	"bufio"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	natsserver "github.com/nats-io/nats-server/v2/server"
	"github.com/nats-io/nats.go"
	"github.com/nats-io/nats.go/jetstream"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/jaab-tech/fluxrig/pkg/mixer/api"
	"github.com/jaab-tech/fluxrig/pkg/record"

	"github.com/jaab-tech/fluxrig-ent/pkg/robot/wire"
)

// waitLimit bounds every wait of the tests. It is long so that a slow
// machine passes, and a test that works never waits for it.
const waitLimit = 10 * time.Second

func testBus(t *testing.T) *nats.Conn {
	t.Helper()
	srv, err := natsserver.NewServer(&natsserver.Options{
		Host: "127.0.0.1", Port: -1, NoLog: true, NoSigs: true, JetStream: true, StoreDir: t.TempDir(),
	})
	require.NoError(t, err)
	go srv.Start()
	require.True(t, srv.ReadyForConnections(waitLimit))
	t.Cleanup(srv.Shutdown)
	nc, err := nats.Connect(srv.ClientURL())
	require.NoError(t, err)
	t.Cleanup(nc.Close)
	return nc
}

func waitFor(t *testing.T, what string, cond func() bool) {
	t.Helper()
	deadline := time.Now().Add(waitLimit)
	for !cond() {
		if time.Now().After(deadline) {
			t.Fatalf("timed out waiting for %s", what)
		}
		time.Sleep(5 * time.Millisecond)
	}
}

// fakeAPI is the Mixer's API as the extension calls it in process.
type fakeAPI struct {
	mu      sync.Mutex
	racks   []map[string]any
	health  string
	healths int // how many times the health was read
	records string
	queries []url.Values
}

func (f *fakeAPI) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	f.mu.Lock()
	defer f.mu.Unlock()
	switch r.URL.Path {
	case "/api/v1/racks":
		kept := []map[string]any{}
		for _, rack := range f.racks {
			if rack["kind"] == r.URL.Query().Get("kind") {
				kept = append(kept, rack)
			}
		}
		_ = json.NewEncoder(w).Encode(kept)
	case "/api/v1/health":
		f.healths++
		_, _ = io.WriteString(w, f.health)
	case "/api/v1/records":
		f.queries = append(f.queries, r.URL.Query())
		_, _ = io.WriteString(w, f.records)
	default:
		http.NotFound(w, r)
	}
}

// events collects the records the extension writes.
type events struct {
	mu   sync.Mutex
	list []record.Event
}

func (e *events) emit(_ context.Context, ev record.Event) {
	e.mu.Lock()
	defer e.mu.Unlock()
	e.list = append(e.list, ev)
}

func (e *events) all() []record.Event {
	e.mu.Lock()
	defer e.mu.Unlock()
	return append([]record.Event(nil), e.list...)
}

type rig struct {
	nc   *nats.Conn
	api  *fakeAPI
	ev   *events
	m    *Mixer
	http *httptest.Server
}

// newRig starts the extension on a bus with one active runner, runner-a, and
// one pending runner, runner-p. The routes are served without their
// authentication, which the Mixer adds.
func newRig(t *testing.T, opts Options) *rig {
	t.Helper()
	opts, err := opts.withDefaults()
	require.NoError(t, err)
	r := &rig{nc: testBus(t), ev: &events{}, api: &fakeAPI{
		health: `{"status":"ok"}`,
		racks: []map[string]any{
			{"name": "runner-a", "status": "active", "online": true, "kind": "robot-runner", "version": "v1"},
			{"name": "runner-p", "status": "pending", "kind": "robot-runner"},
			{"name": "rack-a", "status": "active", "kind": ""},
		},
	}}
	r.m = newMixer(opts, api.ExtensionDeps{Bus: r.nc, API: r.api, Emit: r.ev.emit})
	r.m.start()
	t.Cleanup(r.m.Close)
	mux := http.NewServeMux()
	for _, rt := range r.m.routes() {
		mux.Handle(rt.Pattern, rt.Handler)
	}
	r.http = httptest.NewServer(mux)
	t.Cleanup(r.http.Close)
	return r
}

// runner answers the control requests of runner-a with reply.
func (r *rig) runner(t *testing.T, reply func(wire.Request) wire.Reply) {
	t.Helper()
	sub, err := r.nc.Subscribe(wire.CtrlSubject("runner-a"), func(msg *nats.Msg) {
		var req wire.Request
		_ = json.Unmarshal(msg.Data, &req)
		data, _ := json.Marshal(reply(req))
		_ = msg.Respond(data)
	})
	require.NoError(t, err)
	t.Cleanup(func() { _ = sub.Unsubscribe() })
	require.NoError(t, r.nc.Flush())
}

func (r *rig) do(t *testing.T, method, path, body string) (int, string, http.Header) {
	t.Helper()
	req, err := http.NewRequest(method, r.http.URL+path, strings.NewReader(body))
	require.NoError(t, err)
	resp, err := http.DefaultClient.Do(req)
	require.NoError(t, err)
	defer resp.Body.Close()
	data, err := io.ReadAll(resp.Body)
	require.NoError(t, err)
	return resp.StatusCode, string(data), resp.Header
}

func TestOptions(t *testing.T) {
	o, err := Options{}.withDefaults()
	require.NoError(t, err)
	assert.Equal(t, wire.DefaultReportsBucket, o.Bucket)
	assert.Equal(t, DefaultReplicas, o.Replicas)
	assert.Equal(t, DefaultMaxAge, o.MaxAge)
	assert.Equal(t, DefaultMaxBytes, o.MaxBytes)
	assert.Equal(t, DefaultRequestTimeout, o.RequestTimeout)
	assert.Equal(t, DefaultCatchUpInterval, o.CatchUpInterval)
	assert.Equal(t, DefaultCatchUpGrace, o.CatchUpGrace)

	_, err = Options{Replicas: -1}.withDefaults()
	assert.Error(t, err)
	_, err = Options{MaxAge: -time.Second}.withDefaults()
	assert.Error(t, err)
	_, err = Options{CatchUpGrace: -time.Second}.withDefaults()
	assert.Error(t, err)

	t.Setenv(EnvBucket, "reports_x")
	t.Setenv(EnvReplicas, "3")
	t.Setenv(EnvMaxAge, "48h")
	t.Setenv(EnvMaxBytes, "1048576")
	t.Setenv(EnvRequestTimeout, "2s")
	t.Setenv(EnvCatchUpInterval, "10m")
	t.Setenv(EnvCatchUpGrace, "4m")
	o, err = OptionsFromEnv()
	require.NoError(t, err)
	assert.Equal(t, Options{
		Bucket: "reports_x", Replicas: 3, MaxAge: 48 * time.Hour, MaxBytes: 1 << 20, RequestTimeout: 2 * time.Second,
		CatchUpInterval: 10 * time.Minute, CatchUpGrace: 4 * time.Minute,
	}, o)

	t.Setenv(EnvMaxAge, "two days")
	_, err = OptionsFromEnv()
	assert.ErrorContains(t, err, EnvMaxAge)
	t.Setenv(EnvMaxAge, "")
	t.Setenv(EnvReplicas, "many")
	_, err = OptionsFromEnv()
	assert.ErrorContains(t, err, EnvReplicas)
}

// A read session reaches the routes that only look. The routes that start or
// stop a run, and the history that reads the audit trail, need more.
func TestRoutes_WhoReachesThem(t *testing.T) {
	m := newMixer(Options{}, api.ExtensionDeps{})
	read := map[string]bool{}
	for _, rt := range m.routes() {
		assert.Equal(t, api.AuthSession, rt.Auth, rt.Pattern)
		assert.True(t, strings.Contains(rt.Pattern, " "+Prefix), rt.Pattern)
		read[rt.Pattern] = rt.Read
	}
	assert.Equal(t, map[string]bool{
		"GET /robot/api/runners":                        true,
		"GET /robot/api/runners/{runner}/catalog":       true,
		"GET /robot/api/runners/{runner}/runs":          true,
		"POST /robot/api/runners/{runner}/runs":         false,
		"DELETE /robot/api/runners/{runner}/runs/{run}": false,
		"GET /robot/api/runners/{runner}/events":        true,
		"GET /robot/api/reports/{hash}":                 true,
		"GET /robot/api/runs":                           false,
	}, read)
}

func TestRunners_ListsOnlyTheRunners(t *testing.T) {
	r := newRig(t, Options{})
	status, body, _ := r.do(t, http.MethodGet, "/robot/api/runners", "")
	require.Equal(t, http.StatusOK, status, body)
	var got struct {
		Runners []Runner `json:"runners"`
	}
	require.NoError(t, json.Unmarshal([]byte(body), &got))
	assert.Equal(t, []Runner{
		{Name: "runner-a", Status: "active", Online: true, Version: "v1"},
		{Name: "runner-p", Status: "pending"},
	}, got.Runners)
}

func TestCatalogAndRuns(t *testing.T) {
	r := newRig(t, Options{})
	started := time.Date(2026, 12, 16, 12, 0, 0, 0, time.UTC)
	r.runner(t, func(req wire.Request) wire.Reply {
		switch req.Op {
		case wire.OpCatalog:
			return wire.Reply{Code: wire.CodeOK, Suites: []wire.Suite{{Name: "smoke", Repo: "fluxrig", Target: "test-robot-smoke", Class: wire.ClassFunctional}}}
		case wire.OpRuns:
			return wire.Reply{Code: wire.CodeOK, Runs: []wire.RunInfo{{ID: "r1", Suite: "smoke", Commit: "abc", Offset: 2000, Started: started}}}
		}
		return wire.Reply{Code: wire.CodeBadRequest}
	})

	status, body, _ := r.do(t, http.MethodGet, "/robot/api/runners/runner-a/catalog", "")
	require.Equal(t, http.StatusOK, status, body)
	assert.JSONEq(t, `{"runner":"runner-a","suites":[{"name":"smoke","repo":"fluxrig","target":"test-robot-smoke","class":"functional"}]}`, body)

	status, body, _ = r.do(t, http.MethodGet, "/robot/api/runners/runner-a/runs", "")
	require.Equal(t, http.StatusOK, status, body)
	assert.JSONEq(t, `{"runner":"runner-a","runs":[{"id":"r1","suite":"smoke","class":"","commit":"abc","port_offset":2000,"started":"2026-12-16T12:00:00Z"}]}`, body)

	// A name that is not a runner is not asked on the bus.
	status, _, _ = r.do(t, http.MethodGet, "/robot/api/runners/rack-a/catalog", "")
	assert.Equal(t, http.StatusNotFound, status)
	// A runner that is enrolled and does not listen.
	status, body, _ = r.do(t, http.MethodGet, "/robot/api/runners/runner-p/catalog", "")
	assert.Equal(t, http.StatusServiceUnavailable, status, body)
}

func TestStart_RecordsTheRun(t *testing.T) {
	r := newRig(t, Options{})
	var got wire.Request
	r.runner(t, func(req wire.Request) wire.Reply {
		got = req
		return wire.Reply{Code: wire.CodeOK, Run: &wire.RunInfo{ID: "r7", Suite: req.Suite, Commit: req.Commit}, Subject: wire.EventsSubject("runner-a", "r7")}
	})
	status, body, _ := r.do(t, http.MethodPost, "/robot/api/runners/runner-a/runs", `{"suite":"smoke","commit":"abc123"}`)
	require.Equal(t, http.StatusAccepted, status, body)
	assert.Equal(t, wire.Request{Op: wire.OpStart, Suite: "smoke", Commit: "abc123"}, got)
	var started Started
	require.NoError(t, json.Unmarshal([]byte(body), &started))
	assert.Equal(t, "r7", started.Run.ID)
	assert.Equal(t, "/robot/api/runners/runner-a/events?run=r7", started.Events)

	evs := r.ev.all()
	require.Len(t, evs, 1)
	assert.Equal(t, ActionRunStart, evs[0].Action)
	assert.Equal(t, "runner-a", evs[0].Object)
	assert.Empty(t, evs[0].Outcome, "the Mixer names an empty outcome ok")
	assert.Empty(t, evs[0].Actor, "the Mixer names the actor from the session")
	assert.Equal(t, map[string]string{"suite": "smoke", "commit": "abc123", "run": "r7"}, evs[0].Attrs)
}

func TestStart_RecordsARefusal(t *testing.T) {
	r := newRig(t, Options{})
	r.runner(t, func(req wire.Request) wire.Reply {
		switch req.Suite {
		case "load":
			return wire.Reply{Code: wire.CodeBusy, Error: "a load suite runs alone"}
		case "chaos":
			return wire.Reply{Code: wire.CodeNoToxiproxy, Error: "no toxiproxy"}
		}
		return wire.Reply{Code: wire.CodeUnknownSuite, Error: "no suite " + req.Suite}
	})
	for _, tc := range []struct {
		path, body string
		status     int
		reason     string
	}{
		{"runner-a", `{"suite":"load","commit":"abc"}`, http.StatusConflict, "a load suite runs alone"},
		{"runner-a", `{"suite":"chaos","commit":"abc"}`, http.StatusConflict, "no toxiproxy"},
		{"runner-a", `{"suite":"nope","commit":"abc"}`, http.StatusNotFound, "no suite nope"},
		{"runner-a", `{"commit":"abc"}`, http.StatusBadRequest, "the body must name a suite"},
		{"runner-p", `{"suite":"smoke","commit":"abc"}`, http.StatusConflict, `the runner "runner-p" is pending, not active`},
	} {
		before := len(r.ev.all())
		status, body, _ := r.do(t, http.MethodPost, "/robot/api/runners/"+tc.path+"/runs", tc.body)
		assert.Equal(t, tc.status, status, tc.body)
		assert.Contains(t, body, tc.reason)
		evs := r.ev.all()
		require.Len(t, evs, before+1, tc.body)
		ev := evs[before]
		assert.Equal(t, ActionRunStart, ev.Action)
		assert.Equal(t, "refused", ev.Outcome)
		assert.Equal(t, tc.reason, ev.Reason)
		assert.Equal(t, tc.path, ev.Object)
	}

	// A body that is not the request, or that carries more than a suite and a
	// commit, is refused before a record: nothing was asked of a runner.
	before := len(r.ev.all())
	status, _, _ := r.do(t, http.MethodPost, "/robot/api/runners/runner-a/runs", `{"suite":"smoke","commit":"abc","args":"--include x"}`)
	assert.Equal(t, http.StatusBadRequest, status)
	status, _, _ = r.do(t, http.MethodPost, "/robot/api/runners/nobody/runs", `{"suite":"smoke","commit":"abc"}`)
	assert.Equal(t, http.StatusNotFound, status)
	assert.Len(t, r.ev.all(), before)
}

func TestStop_RecordsIt(t *testing.T) {
	r := newRig(t, Options{})
	r.runner(t, func(req wire.Request) wire.Reply {
		if req.Op == wire.OpStop && req.Run == "r7" {
			return wire.Reply{Code: wire.CodeOK}
		}
		return wire.Reply{Code: wire.CodeUnknownRun, Error: "no run " + req.Run}
	})
	status, body, _ := r.do(t, http.MethodDelete, "/robot/api/runners/runner-a/runs/r7", "")
	require.Equal(t, http.StatusNoContent, status, body)
	status, _, _ = r.do(t, http.MethodDelete, "/robot/api/runners/runner-a/runs/r8", "")
	require.Equal(t, http.StatusNotFound, status)

	evs := r.ev.all()
	require.Len(t, evs, 2)
	assert.Equal(t, record.Event{Action: ActionRunStop, Object: "runner-a", Attrs: map[string]string{"run": "r7"}}, evs[0])
	assert.Equal(t, record.Event{Action: ActionRunStop, Object: "runner-a", Outcome: "refused", Reason: "no run r8", Attrs: map[string]string{"run": "r8"}}, evs[1])
}

// A runner that does not answer in the request timeout is a 504, and the
// timeout is the one of the options.
func TestAsk_Timeout(t *testing.T) {
	r := newRig(t, Options{RequestTimeout: 50 * time.Millisecond})
	sub, err := r.nc.Subscribe(wire.CtrlSubject("runner-a"), func(*nats.Msg) {})
	require.NoError(t, err)
	t.Cleanup(func() { _ = sub.Unsubscribe() })
	require.NoError(t, r.nc.Flush())
	status, body, _ := r.do(t, http.MethodGet, "/robot/api/runners/runner-a/catalog", "")
	assert.Equal(t, http.StatusGatewayTimeout, status, body)
	assert.Contains(t, body, "50ms")
}

const hashA = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"

func endOf(run string) []byte {
	data, _ := json.Marshal(map[string]any{
		"event": wire.EventEnd, "runner": "runner-a", "run": run, "suite": "smoke", "class": "functional",
		"commit": "abc123", "outcome": wire.OutcomeFailed, "host": "box", "port_offset": 2000, "exit_code": 2,
		"elapsed_ms": 61000, "reports": map[string]string{"log": hashA, "report": "not-a-hash"},
		"reports_error": "output: too big",
	})
	return data
}

func TestRecorder_WritesTheEndOfARun(t *testing.T) {
	r := newRig(t, Options{})
	// A line of the Robot listener and a start are not the end of a run.
	require.NoError(t, r.nc.Publish(wire.EventsSubject("runner-a", "r7"), []byte(`{"event":"run.start","runner":"runner-a","run":"r7"}`)))
	require.NoError(t, r.nc.Publish(wire.EventsSubject("runner-a", "r7"), []byte(`not json`)))
	require.NoError(t, r.nc.Publish(wire.EventsSubject("runner-a", "r7"), endOf("r7")))
	waitFor(t, "the record of the run", func() bool { return len(r.ev.all()) == 1 })
	ev := r.ev.all()[0]
	assert.Equal(t, ActionRunEnd, ev.Action)
	assert.Equal(t, ActorSystem, ev.Actor)
	assert.Equal(t, "runner-a", ev.Object)
	assert.Equal(t, map[string]string{
		"run": "r7", "suite": "smoke", "class": "functional", "commit": "abc123", "result": "failed", "host": "box",
		"port_offset": "2000", "exit_code": "2", "elapsed_ms": "61000", "report.log": hashA,
		"reports_error": "output: too big",
	}, ev.Attrs)
}

// In a cluster every Mixer receives the end of a run. Only the holder of the
// write lease writes the record.
func TestRecorder_OnlyTheLeaseHolderWrites(t *testing.T) {
	r := newRig(t, Options{})
	r.api.mu.Lock()
	r.api.health = `{"status":"ok","lease":{"held":false,"holder":"other"}}`
	r.api.mu.Unlock()
	require.NoError(t, r.nc.Publish(wire.EventsSubject("runner-a", "r1"), endOf("r1")))
	waitFor(t, "the Mixer to read its lease for r1", func() bool {
		r.api.mu.Lock()
		defer r.api.mu.Unlock()
		return r.api.healths == 1
	})

	r.api.mu.Lock()
	r.api.health = `{"status":"ok","lease":{"held":true}}`
	r.api.mu.Unlock()
	require.NoError(t, r.nc.Publish(wire.EventsSubject("runner-a", "r2"), endOf("r2")))
	waitFor(t, "the record of r2", func() bool { return len(r.ev.all()) > 0 })
	evs := r.ev.all()
	require.Len(t, evs, 1)
	assert.Equal(t, "r2", evs[0].Attrs["run"])
}

type sseEvent struct{ name, data string }

// openStream opens the event stream and reads its "open" event.
func openStream(t *testing.T, r *rig, path string) (func() sseEvent, context.CancelFunc) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), waitLimit)
	t.Cleanup(cancel)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, r.http.URL+path, nil)
	require.NoError(t, err)
	resp, err := http.DefaultClient.Do(req)
	require.NoError(t, err)
	t.Cleanup(func() { _ = resp.Body.Close() })
	require.Equal(t, http.StatusOK, resp.StatusCode)
	require.Equal(t, "text/event-stream", resp.Header.Get("Content-Type"))
	br := bufio.NewReader(resp.Body)
	next := func() sseEvent {
		var ev sseEvent
		for {
			line, err := br.ReadString('\n')
			if err != nil {
				return sseEvent{name: "closed", data: err.Error()}
			}
			line = strings.TrimRight(line, "\n")
			switch {
			case strings.HasPrefix(line, "event: "):
				ev.name = strings.TrimPrefix(line, "event: ")
			case strings.HasPrefix(line, "data: "):
				ev.data = strings.TrimPrefix(line, "data: ")
			case line == "" && ev.name != "":
				return ev
			}
		}
	}
	open := next()
	require.Equal(t, "open", open.name)
	return next, cancel
}

func TestEvents_StreamOfARunEndsWithIt(t *testing.T) {
	r := newRig(t, Options{})
	next, _ := openStream(t, r, "/robot/api/runners/runner-a/events?run=r7")
	// The stream is open: its subscription was made before the "open" event.
	require.NoError(t, r.nc.Publish(wire.EventsSubject("runner-a", "other"), []byte(`{"event":"run.start","run":"other"}`)))
	require.NoError(t, r.nc.Publish(wire.EventsSubject("runner-a", "r7"), []byte(`{"event":"run.start","run":"r7"}`)))
	require.NoError(t, r.nc.Publish(wire.EventsSubject("runner-a", "r7"), []byte(`not json`)))
	require.NoError(t, r.nc.Publish(wire.EventsSubject("runner-a", "r7"), []byte(`{"type":"end_test","name":"T1","status":"PASS"}`)))
	require.NoError(t, r.nc.Publish(wire.EventsSubject("runner-a", "r7"), endOf("r7")))

	assert.Equal(t, sseEvent{"run", `{"event":"run.start","run":"r7"}`}, next())
	assert.Equal(t, sseEvent{"run", `{"type":"end_test","name":"T1","status":"PASS"}`}, next())
	last := next()
	assert.Equal(t, "run", last.name)
	assert.JSONEq(t, string(endOf("r7")), last.data)
	assert.Equal(t, "closed", next().name, "the stream of one run ends after its run.end")
}

func TestEvents_StreamOfARunnerFollowsEveryRun(t *testing.T) {
	r := newRig(t, Options{KeepAlive: 20 * time.Millisecond})
	next, cancel := openStream(t, r, "/robot/api/runners/runner-a/events")
	require.NoError(t, r.nc.Publish(wire.EventsSubject("runner-a", "r1"), endOf("r1")))
	require.NoError(t, r.nc.Publish(wire.EventsSubject("runner-b", "r9"), endOf("r9")))
	require.NoError(t, r.nc.Publish(wire.EventsSubject("runner-a", "r2"), []byte(`{"event":"run.start","run":"r2"}`)))
	first := next()
	assert.JSONEq(t, string(endOf("r1")), first.data)
	assert.Equal(t, sseEvent{"run", `{"event":"run.start","run":"r2"}`}, next(), "the end of a run does not end the stream of a runner")
	cancel()

	status, _, _ := r.do(t, http.MethodGet, "/robot/api/runners/nobody/events", "")
	assert.Equal(t, http.StatusNotFound, status)
}

func TestQueue_LosesTheOldestAndCountsIt(t *testing.T) {
	q := &queue{events: make(chan []byte, 2)}
	q.push([]byte("1"))
	q.push([]byte("2"))
	q.push([]byte("3"))
	assert.Equal(t, 1, q.takeDropped())
	assert.Equal(t, 0, q.takeDropped())
	assert.Equal(t, "2", string(<-q.events))
	assert.Equal(t, "3", string(<-q.events))
}

func TestReports_ServedFromTheBucketInASandbox(t *testing.T) {
	r := newRig(t, Options{Bucket: "reports_test", MaxAge: time.Hour, MaxBytes: 1 << 20})
	js, err := jetstream.New(r.nc)
	require.NoError(t, err)
	ctx, cancel := context.WithTimeout(context.Background(), waitLimit)
	defer cancel()

	// The extension creates the bucket, with the limits of the options.
	var store jetstream.ObjectStore
	waitFor(t, "the bucket", func() bool {
		store, err = js.ObjectStore(ctx, "reports_test")
		return err == nil
	})
	st, err := store.Status(ctx)
	require.NoError(t, err)
	assert.Equal(t, time.Hour, st.TTL())
	info := st.(*jetstream.ObjectBucketStatus).StreamInfo()
	assert.Equal(t, int64(1<<20), info.Config.MaxBytes)

	put := func(content, ctype string) string {
		sum := sha256.Sum256([]byte(content))
		hash := hex.EncodeToString(sum[:])
		_, err := store.Put(ctx, jetstream.ObjectMeta{Name: hash, Headers: nats.Header{wire.HeaderContentType: []string{ctype}}}, bytes.NewReader([]byte(content)))
		require.NoError(t, err)
		return hash
	}
	page := "<html><script>alert(1)</script></html>"
	hash := put(page, wire.ContentType("log.html"))

	status, body, h := r.do(t, http.MethodGet, "/robot/api/reports/"+hash, "")
	require.Equal(t, http.StatusOK, status, body)
	assert.Equal(t, page, body)
	assert.Equal(t, "text/html; charset=utf-8", h.Get("Content-Type"))
	assert.Equal(t, ReportCSP, h.Get("Content-Security-Policy"))
	assert.True(t, strings.HasPrefix(ReportCSP, "sandbox allow-scripts;"))
	assert.NotContains(t, ReportCSP, "allow-same-origin")
	assert.Equal(t, "nosniff", h.Get("X-Content-Type-Options"))
	assert.Contains(t, h.Get("Cache-Control"), "immutable")

	// A report that claims a type the extension does not know is a download.
	odd := put("MZ...", "application/x-msdownload")
	status, _, h = r.do(t, http.MethodGet, "/robot/api/reports/"+odd, "")
	require.Equal(t, http.StatusOK, status)
	assert.Equal(t, "application/octet-stream", h.Get("Content-Type"))
	assert.Contains(t, h.Get("Content-Disposition"), "attachment")

	status, _, _ = r.do(t, http.MethodGet, "/robot/api/reports/"+hashA, "")
	assert.Equal(t, http.StatusNotFound, status)
	for _, bad := range []string{"abc", strings.ToUpper(hashA), strings.Repeat("g", 64), hashA + "0"} {
		status, _, _ = r.do(t, http.MethodGet, "/robot/api/reports/"+bad, "")
		assert.Equal(t, http.StatusBadRequest, status, bad)
	}
}

func TestHistory_FromTheTrailNewestFirst(t *testing.T) {
	r := newRig(t, Options{HistoryLimit: 50})
	rec := func(run string) string {
		ev := endRecord(endEvent{Event: wire.EventEnd, Runner: "runner-a", Run: run, Suite: "smoke", Commit: "abc", Outcome: "passed", Reports: map[string]string{"log": hashA}})
		ev.At = time.Date(2026, 12, 16, 12, 0, 0, 0, time.UTC)
		data, _ := json.Marshal(ev)
		return string(data)
	}
	r.api.records = `{"entries":[
		{"seq":4,"subject":"flux.record.mixer","time":"2026-12-16T12:00:01Z","record":` + rec("r1") + `},
		{"seq":9,"subject":"flux.record.mixer","time":"2026-12-16T12:00:02Z","record":` + rec("r2") + `},
		{"seq":10,"subject":"flux.record.mixer","time":"2026-12-16T12:00:03Z","record":{"action":"rack.approve"}}
	]}`
	status, body, _ := r.do(t, http.MethodGet, "/robot/api/runs?runner=runner-a&limit=500", "")
	require.Equal(t, http.StatusOK, status, body)
	var got struct {
		Runs []EndedRun `json:"runs"`
	}
	require.NoError(t, json.Unmarshal([]byte(body), &got))
	require.Len(t, got.Runs, 2)
	assert.Equal(t, "r2", got.Runs[0].Run)
	assert.Equal(t, uint64(9), got.Runs[0].Seq)
	assert.Equal(t, "r1", got.Runs[1].Run)
	assert.Equal(t, "passed", got.Runs[1].Result)
	assert.Equal(t, map[string]string{"log": hashA}, got.Runs[1].Reports)

	require.Len(t, r.api.queries, 1)
	q := r.api.queries[0]
	assert.Equal(t, []string{"action=" + ActionRunEnd, "object=runner-a"}, q["attr"])
	assert.Equal(t, "50", q.Get("limit"), "a caller cannot read more than the limit of the options")
	assert.Equal(t, "true", q.Get("latest"))

	status, _, _ = r.do(t, http.MethodGet, "/robot/api/runs?limit=0", "")
	assert.Equal(t, http.StatusBadRequest, status)
}

// Without a bus the routes answer, and say that the runners are out of reach.
func TestNoBus(t *testing.T) {
	fake := &fakeAPI{racks: []map[string]any{{"name": "runner-a", "status": "active", "kind": "robot-runner"}}}
	m := newMixer(Options{RequestTimeout: time.Second, KeepAlive: time.Second, EventBuffer: 1}, api.ExtensionDeps{API: fake})
	m.start()
	mux := http.NewServeMux()
	for _, rt := range m.routes() {
		mux.Handle(rt.Pattern, rt.Handler)
	}
	for _, path := range []string{"/robot/api/runners/runner-a/catalog", "/robot/api/runners/runner-a/events", "/robot/api/reports/" + hashA} {
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, httptest.NewRequest(http.MethodGet, path, nil))
		assert.Equal(t, http.StatusServiceUnavailable, w.Code, path)
	}
}

func TestExtension_RejectsBadOptions(t *testing.T) {
	_, err := Extension(Options{Replicas: -2})
	assert.Error(t, err)
	ext, err := Extension(Options{})
	require.NoError(t, err)
	assert.Len(t, ext(api.ExtensionDeps{}), 8)
}

// endAt is the end of run as a runner keeps it, stamped at.
func endAt(run string, at time.Time) json.RawMessage {
	var m map[string]any
	_ = json.Unmarshal(endOf(run), &m)
	m["at"] = at.UTC().Format(time.RFC3339Nano)
	data, _ := json.Marshal(m)
	return data
}

// trailWith is the answer of the trail with the run.end records of runs.
func trailWith(runs ...string) string {
	entries := make([]string, 0, len(runs))
	for i, run := range runs {
		data, _ := json.Marshal(endRecord(endEvent{Event: wire.EventEnd, Runner: "runner-a", Run: run}))
		entries = append(entries, `{"seq":`+strconv.Itoa(i+1)+`,"subject":"flux.record.mixer","time":"2026-12-16T12:00:00Z","record":`+string(data)+`}`)
	}
	return `{"entries":[` + strings.Join(entries, ",") + `]}`
}

// catchUpMixer is a Mixer of the extension that is not started, so that
// only the test runs its catch-up, on the bus and the API of r.
func catchUpMixer(t *testing.T, r *rig, now time.Time) *Mixer {
	t.Helper()
	opts, err := Options{CatchUpGrace: time.Minute}.withDefaults()
	require.NoError(t, err)
	m := newMixer(opts, api.ExtensionDeps{Bus: r.nc, API: r.api, Emit: r.ev.emit})
	m.now = func() time.Time { return now }
	return m
}

func TestCatchUp_WritesTheEndsTheTrailLacks(t *testing.T) {
	r := newRig(t, Options{})
	now := time.Now()
	old := now.Add(-10 * time.Minute)
	// r1 is in the trail. r2 ended while no Mixer heard it. r3 ended inside
	// the grace: its record may not be sealed yet.
	r.runner(t, func(req wire.Request) wire.Reply {
		if req.Op != wire.OpEnded {
			return wire.Reply{Code: wire.CodeBadRequest}
		}
		return wire.Reply{Code: wire.CodeOK, Ended: []json.RawMessage{endAt("r1", old), endAt("r2", old.Add(time.Second)), endAt("r3", now)}}
	})
	r.api.mu.Lock()
	r.api.records = trailWith("r1")
	r.api.queries = nil
	r.api.mu.Unlock()

	m := catchUpMixer(t, r, now)
	before := len(r.ev.all())
	assert.Equal(t, 1, m.catchUp(context.Background()))
	evs := r.ev.all()[before:]
	require.Len(t, evs, 1)
	assert.Equal(t, ActionRunEnd, evs[0].Action)
	assert.Equal(t, "runner-a", evs[0].Object)
	assert.Equal(t, "r2", evs[0].Attrs["run"])
	assert.Equal(t, "true", evs[0].Attrs[AttrCaughtUp])
	assert.Equal(t, old.Add(time.Second).UTC().Format(time.RFC3339Nano), evs[0].Attrs["ended_at"])

	r.api.mu.Lock()
	require.Len(t, r.api.queries, 1)
	q := r.api.queries[0]
	r.api.mu.Unlock()
	assert.Equal(t, []string{"action=" + ActionRunEnd}, q["attr"])
	assert.Equal(t, old.Add(-time.Minute).UTC().Format(time.RFC3339), q.Get("from"), "one grace before the oldest end")

	// The same Mixer does not read the trail again for runs it knows.
	assert.Equal(t, 0, m.catchUp(context.Background()))
	r.api.mu.Lock()
	assert.Len(t, r.api.queries, 1)
	r.api.mu.Unlock()

	// A Mixer that starts now finds r2 in the trail and writes nothing.
	r.api.mu.Lock()
	r.api.records = trailWith("r1", "r2")
	r.api.mu.Unlock()
	assert.Equal(t, 0, catchUpMixer(t, r, now).catchUp(context.Background()))
	assert.Len(t, r.ev.all(), before+1)
}

// The catch-up writes nothing when it is not the Mixer that writes the
// records, or when it cannot read the whole answer of the trail.
func TestCatchUp_WritesNothingWhenItCannotKnow(t *testing.T) {
	r := newRig(t, Options{})
	now := time.Now()
	r.runner(t, func(wire.Request) wire.Reply {
		return wire.Reply{Code: wire.CodeOK, Ended: []json.RawMessage{endAt("r1", now.Add(-time.Hour))}}
	})
	before := len(r.ev.all())

	r.api.mu.Lock()
	r.api.health = `{"status":"ok","lease":{"held":false,"holder":"other"}}`
	r.api.mu.Unlock()
	assert.Equal(t, 0, catchUpMixer(t, r, now).catchUp(context.Background()), "another Mixer holds the lease")

	r.api.mu.Lock()
	r.api.health = `{"status":"ok"}`
	r.api.records = `{"entries":[],"truncated":true}`
	r.api.mu.Unlock()
	assert.Equal(t, 0, catchUpMixer(t, r, now).catchUp(context.Background()), "the answer of the trail was cut")

	r.api.mu.Lock()
	r.api.records = `not json`
	r.api.mu.Unlock()
	assert.Equal(t, 0, catchUpMixer(t, r, now).catchUp(context.Background()), "the trail answered something else")
	assert.Len(t, r.ev.all(), before)
}

// The live path notes what it wrote, so the catch-up does not read the
// trail for it.
func TestCatchUp_SkipsWhatTheLivePathWrote(t *testing.T) {
	r := newRig(t, Options{})
	now := time.Now()
	r.runner(t, func(wire.Request) wire.Reply {
		return wire.Reply{Code: wire.CodeOK, Ended: []json.RawMessage{endAt("r9", now.Add(-time.Hour))}}
	})
	m := catchUpMixer(t, r, now)
	sub, err := r.nc.Subscribe(wire.AllEvents, m.onEvent)
	require.NoError(t, err)
	t.Cleanup(func() { _ = sub.Unsubscribe() })
	before := len(r.ev.all())
	require.NoError(t, r.nc.Publish(wire.EventsSubject("runner-a", "r9"), endOf("r9")))
	// The rig's own Mixer writes it too: count the records of r9.
	waitFor(t, "the live record of r9", func() bool { return len(r.ev.all()) >= before+2 })
	r.api.mu.Lock()
	r.api.queries = nil
	r.api.mu.Unlock()
	assert.Equal(t, 0, m.catchUp(context.Background()))
	r.api.mu.Lock()
	assert.Empty(t, r.api.queries)
	r.api.mu.Unlock()
}
