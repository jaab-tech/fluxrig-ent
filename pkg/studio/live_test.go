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
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"

	natsserver "github.com/nats-io/nats-server/v2/server"
	"github.com/nats-io/nats.go"
	"github.com/stretchr/testify/require"

	"github.com/jaab-tech/fluxrig/pkg/runstats"
)

// capture keeps the reports a gear would publish, as the bus would deliver them.
type capture struct {
	subject string
	data    []byte
}

func (c *capture) Publish(subject string, data []byte) error {
	c.subject, c.data = subject, data
	return nil
}

// clock is a time the test moves.
type clock struct {
	mu sync.Mutex
	t  time.Time
}

func (c *clock) now() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.t
}

func (c *clock) advance(d time.Duration) {
	c.mu.Lock()
	c.t = c.t.Add(d)
	c.mu.Unlock()
}

func newLive(t *testing.T) (*Live, *clock) {
	t.Helper()
	l, err := NewLive(nil, nil)
	require.NoError(t, err)
	clk := &clock{t: t0}
	l.now = clk.now
	return l, clk
}

// feed delivers a report from a gear on a Rack to the controller sim-load.
func feed(t *testing.T, l *Live, rack string, rep runstats.Report) {
	t.Helper()
	var c capture
	require.NoError(t, runstats.Send(&c, "sim-load", rack, rep))
	l.ingest(c.subject, c.data)
}

func hist(latencies ...time.Duration) *runstats.Histogram {
	h := &runstats.Histogram{}
	for _, d := range latencies {
		h.Observe(d)
	}
	return h
}

func only(t *testing.T, l *Live) LiveRun {
	t.Helper()
	runs := l.Snapshot()
	require.Len(t, runs, 1)
	return runs[0]
}

func TestTheLiveViewSumsARunOverItsGearsAndMeasuresItsRates(t *testing.T) {
	l, clk := newLive(t)
	start := t0.UnixNano()
	feed(t, l, "rack-a", runstats.Report{Gear: "src", Role: runstats.RoleSource, RunID: "r1", StartedAt: start, StoppedAt: start, Sent: 0, Interim: true})
	feed(t, l, "rack-a", runstats.Report{Gear: "watch", Role: runstats.RoleObserver, RunID: "r1", StartedAt: start, StoppedAt: start, Interim: true})

	clk.advance(2 * time.Second)
	now := clk.now().UnixNano()
	feed(t, l, "rack-a", runstats.Report{Gear: "src", Role: runstats.RoleSource, RunID: "r1", StartedAt: start, StoppedAt: now, Sent: 100, Interim: true})
	feed(t, l, "rack-a", runstats.Report{
		Gear: "watch", Role: runstats.RoleObserver, RunID: "r1", StartedAt: start, StoppedAt: now, Interim: true,
		Received: 98, Matched: 90, Unmatched: 1, Expired: 2, InFlight: 5, Errors: 1,
		Codes: map[string]uint64{"00": 88, "05": 2}, Latency: hist(2*time.Millisecond, 2*time.Millisecond, 40*time.Millisecond),
	})
	feed(t, l, "rack-b", runstats.Report{Gear: "issuer", Role: runstats.RoleResponder, RunID: "r1", StartedAt: start, StoppedAt: now, Answered: 97, Interim: true})

	v := only(t, l)
	require.Equal(t, "sim-load", v.Controller)
	require.Equal(t, "r1", v.RunID)
	require.Equal(t, LiveRunning, v.State)
	require.Equal(t, uint64(100), v.Sent)
	require.Equal(t, uint64(98), v.Observed)
	require.Equal(t, uint64(90), v.Matched)
	require.Equal(t, uint64(97), v.Answered)
	require.Equal(t, uint64(2), v.Expired)
	require.Equal(t, uint64(1), v.Unmatched)
	require.Equal(t, uint64(5), v.InFlight)
	require.Equal(t, uint64(1), v.Errors)
	require.Equal(t, map[string]uint64{"00": 88, "05": 2}, v.Codes)
	require.InDelta(t, 2.0, v.ElapsedSec, 0.001)
	require.Equal(t, t0.UnixMilli(), v.StartedAt)
	require.Len(t, v.Gears, 3)
	require.Equal(t, []string{"issuer", "src", "watch"}, []string{v.Gears[0].Gear, v.Gears[1].Gear, v.Gears[2].Gear}, "gears are listed by name")
	require.Equal(t, "rack-b", v.Gears[0].Rack, "each with its Rack")
	require.Equal(t, "rack-a", v.Gears[1].Rack)

	// 100 sent over the 2 s since the first sample, and 90 matched.
	require.InDelta(t, 50.0, v.SentTPS, 0.01)
	require.InDelta(t, 45.0, v.MatchedTPS, 0.01)
	require.NotEmpty(t, v.History)
	require.InDelta(t, 50.0, v.History[len(v.History)-1].SentTPS, 0.01)

	// The quantiles are those of the round trips so far.
	require.Equal(t, "round_trip", v.LatencySource)
	require.InDelta(t, 2.5, v.P50Ms, 0.5)
	require.GreaterOrEqual(t, v.P99Ms, 40.0)
}

func TestWithNoObserverTheLatencyIsTheRespondersService(t *testing.T) {
	l, _ := newLive(t)
	feed(t, l, "rack-a", runstats.Report{Gear: "issuer", Role: runstats.RoleResponder, RunID: "r1", StartedAt: 1, StoppedAt: 2, Interim: true,
		Latency: hist(time.Millisecond), Codes: map[string]uint64{"00": 1}})
	v := only(t, l)
	require.Equal(t, "service", v.LatencySource)
	require.NotZero(t, v.P50Ms)
	require.Equal(t, map[string]uint64{"00": 1}, v.Codes)
}

// A run is running while it reports, stalled when it goes quiet, stopping once
// some gears have sent their final report, and ended when all have.
func TestARunIsRunningStalledStoppingOrEnded(t *testing.T) {
	l, clk := newLive(t)
	rep := func(gear, role string, interim bool) runstats.Report {
		return runstats.Report{Gear: gear, Role: role, RunID: "r1", StartedAt: 1, StoppedAt: 2, Interim: interim}
	}
	feed(t, l, "rack-a", rep("src", runstats.RoleSource, true))
	feed(t, l, "rack-a", rep("watch", runstats.RoleObserver, true))
	require.Equal(t, LiveRunning, only(t, l).State)

	clk.advance(LiveStallAfter + time.Second)
	require.Equal(t, LiveStalled, only(t, l).State)

	feed(t, l, "rack-a", rep("src", runstats.RoleSource, false))
	require.Equal(t, LiveStopping, only(t, l).State, "one gear has ended its run")

	feed(t, l, "rack-a", rep("watch", runstats.RoleObserver, false))
	require.Equal(t, LiveEnded, only(t, l).State)
}

// A report that ends a run stays: an interim that arrives late does not undo it.
func TestALateInterimDoesNotUndoAFinalReport(t *testing.T) {
	l, _ := newLive(t)
	feed(t, l, "rack-a", runstats.Report{Gear: "src", Role: runstats.RoleSource, RunID: "r1", StartedAt: 1, StoppedAt: 9, Sent: 500})
	feed(t, l, "rack-a", runstats.Report{Gear: "src", Role: runstats.RoleSource, RunID: "r1", StartedAt: 1, StoppedAt: 5, Sent: 300, Interim: true})
	v := only(t, l)
	require.Equal(t, uint64(500), v.Sent)
	require.Equal(t, LiveEnded, v.State)
}

// Two runs are two entries, even with the same run id on two controllers.
func TestRunsAreKeptApartByControllerAndRunID(t *testing.T) {
	l, _ := newLive(t)
	var c capture
	for _, ctl := range []string{"load-a", "load-b"} {
		require.NoError(t, runstats.Send(&c, ctl, "rack-a", runstats.Report{Gear: "src", Role: runstats.RoleSource, RunID: "r1", StartedAt: 1, StoppedAt: 2, Interim: true}))
		l.ingest(c.subject, c.data)
	}
	feed(t, l, "rack-a", runstats.Report{Gear: "src", Role: runstats.RoleSource, RunID: "r2", StartedAt: 1, StoppedAt: 2, Interim: true})
	require.Len(t, l.Snapshot(), 3)
}

// What the subject does not vouch for is refused, and a run that went quiet long
// ago is forgotten.
func TestBadReportsAreRefusedAndOldRunsForgotten(t *testing.T) {
	l, clk := newLive(t)
	good := runstats.Report{Gear: "src", Role: runstats.RoleSource, RunID: "r1", StartedAt: 1, StoppedAt: 2, Interim: true}
	body, err := json.Marshal(map[string]any{"v": 1, "gear": "src", "run_id": "r1"})
	require.NoError(t, err)
	for name, subject := range map[string]string{
		"no rack":         "flux.runstats.sim-load",
		"too many tokens": "flux.runstats.sim-load.rack-a.extra",
		"another root":    "flux.other.sim-load.rack-a",
	} {
		l.ingest(subject, body)
		require.Empty(t, l.Snapshot(), name)
	}
	l.ingest("flux.runstats.sim-load.rack-a", []byte("not json"))
	l.ingest("flux.runstats.sim-load.rack-a", []byte(`{"v":99,"gear":"g","run_id":"r"}`))
	l.ingest("flux.runstats.sim-load.rack-a", []byte(`{"v":1,"run_id":"r"}`))
	require.Empty(t, l.Snapshot())

	feed(t, l, "rack-a", good)
	require.Len(t, l.Snapshot(), 1)
	clk.advance(LiveRetention + time.Second)
	require.Empty(t, l.Snapshot())
}

// A browser that does not keep up loses its oldest events, and is told how many;
// the newest are kept.
func TestASlowBrowserLosesTheOldestEventsAndIsTold(t *testing.T) {
	s := &subscriber{events: make(chan []byte, LiveSubscriberBuffer)}
	total := LiveSubscriberBuffer + 36
	for i := 0; i < total; i++ {
		s.push([]byte{byte(i)})
	}
	require.Equal(t, 36, s.takeDropped())
	require.Zero(t, s.takeDropped(), "it is told once")
	require.Len(t, s.events, LiveSubscriberBuffer)
	require.Equal(t, byte(36), (<-s.events)[0], "the oldest that are left are the 37th on")
}

// sseReader reads the events of a stream, each with a deadline.
type sseReader struct {
	t  *testing.T
	br *bufio.Reader
}

func (r *sseReader) next() (event string, data string) {
	r.t.Helper()
	type res struct{ ev, data string }
	ch := make(chan res, 1)
	go func() {
		var ev, d string
		for {
			line, err := r.br.ReadString('\n')
			if err != nil {
				ch <- res{"EOF", ""}
				return
			}
			line = strings.TrimRight(line, "\n")
			switch {
			case strings.HasPrefix(line, "event: "):
				ev = strings.TrimPrefix(line, "event: ")
			case strings.HasPrefix(line, "data: "):
				d = strings.TrimPrefix(line, "data: ")
			case line == "" && ev != "":
				ch <- res{ev, d}
				return
			}
		}
	}()
	select {
	case got := <-ch:
		return got.ev, got.data
	case <-time.After(10 * time.Second):
		r.t.Fatal("no event arrived")
		return "", ""
	}
}

// A browser gets a snapshot of what is going on, then each change.
func TestTheStreamSendsASnapshotThenEachChange(t *testing.T) {
	l, _ := newLive(t)
	feed(t, l, "rack-a", runstats.Report{Gear: "src", Role: runstats.RoleSource, RunID: "early", StartedAt: 1, StoppedAt: 2, Sent: 4, Interim: true})
	srv := httptest.NewServer(http.HandlerFunc(l.Stream))
	t.Cleanup(srv.Close)

	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, srv.URL, nil)
	require.NoError(t, err)
	resp, err := http.DefaultClient.Do(req)
	require.NoError(t, err)
	t.Cleanup(func() { _ = resp.Body.Close() })
	require.Equal(t, "text/event-stream", resp.Header.Get("Content-Type"))
	require.Equal(t, "no-store", resp.Header.Get("Cache-Control"))
	rd := &sseReader{t: t, br: bufio.NewReader(resp.Body)}

	ev, data := rd.next()
	require.Equal(t, "snapshot", ev)
	var snap []LiveRun
	require.NoError(t, json.Unmarshal([]byte(data), &snap))
	require.Len(t, snap, 1)
	require.Equal(t, "early", snap[0].RunID)

	// The subscriber is registered once the snapshot is out: a change now reaches it.
	deadline := time.Now().Add(10 * time.Second)
	for {
		l.mu.Lock()
		n := len(l.subs)
		l.mu.Unlock()
		if n == 1 {
			break
		}
		require.True(t, time.Now().Before(deadline), "the browser was not registered")
		runtime.Gosched()
	}
	feed(t, l, "rack-a", runstats.Report{Gear: "src", Role: runstats.RoleSource, RunID: "later", StartedAt: 1, StoppedAt: 2, Sent: 9, Interim: true})
	ev, data = rd.next()
	require.Equal(t, "run", ev)
	var run LiveRun
	require.NoError(t, json.Unmarshal([]byte(data), &run))
	require.Equal(t, "later", run.RunID)
	require.Equal(t, uint64(9), run.Sent)

	// A browser that leaves is forgotten.
	cancel()
	for {
		l.mu.Lock()
		n := len(l.subs)
		l.mu.Unlock()
		if n == 0 {
			break
		}
		require.True(t, time.Now().Before(deadline), "the browser was not forgotten")
		runtime.Gosched()
	}
	_, _ = io.Copy(io.Discard, resp.Body)
}

// With a real bus, the reports that the gears publish reach the view, with the
// Rack their subject names.
func TestTheViewFollowsTheReportsOnTheBus(t *testing.T) {
	srv, err := natsserver.NewServer(&natsserver.Options{Host: "127.0.0.1", Port: -1, NoLog: true, NoSigs: true})
	require.NoError(t, err)
	go srv.Start()
	require.True(t, srv.ReadyForConnections(10*time.Second))
	t.Cleanup(srv.Shutdown)
	nc, err := nats.Connect(srv.ClientURL())
	require.NoError(t, err)
	t.Cleanup(nc.Close)

	l, err := NewLive(nc, nil)
	require.NoError(t, err)
	t.Cleanup(l.Close)

	require.NoError(t, runstats.Send(nc, "sim-load", "rack-west", runstats.Report{Gear: "src", Role: runstats.RoleSource, RunID: "wire-1", StartedAt: 1, StoppedAt: 2, Sent: 12, Interim: true}))
	require.NoError(t, nc.Flush())
	deadline := time.Now().Add(10 * time.Second)
	for {
		if runs := l.Snapshot(); len(runs) == 1 {
			require.Equal(t, "wire-1", runs[0].RunID)
			require.Equal(t, uint64(12), runs[0].Sent)
			require.Equal(t, "rack-west", runs[0].Gears[0].Rack)
			return
		}
		require.True(t, time.Now().Before(deadline), "the report never reached the view")
		runtime.Gosched()
	}
}
