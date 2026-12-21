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
	"sort"
	"testing"
	"time"

	"github.com/fxamacker/cbor/v2"
	natsserver "github.com/nats-io/nats-server/v2/server"
	"github.com/nats-io/nats.go"
	"github.com/stretchr/testify/require"

	"github.com/jaab-tech/fluxrig/pkg/fluxmsg"
	"github.com/jaab-tech/fluxrig/pkg/ingest"
)

func testBus(t *testing.T) *nats.Conn {
	t.Helper()
	srv, err := natsserver.NewServer(&natsserver.Options{Host: "127.0.0.1", Port: -1, NoLog: true, NoSigs: true})
	require.NoError(t, err)
	go srv.Start()
	require.True(t, srv.ReadyForConnections(10*time.Second))
	t.Cleanup(srv.Shutdown)
	nc, err := nats.Connect(srv.ClientURL())
	require.NoError(t, err)
	t.Cleanup(nc.Close)
	return nc
}

// publishLog publishes a telemetry message as the Racks and the Mixer do.
func publishLog(t *testing.T, nc *nats.Conn, subject, msgType string, data map[string]any, flags uint32) {
	t.Helper()
	m := fluxmsg.New()
	m.Metadata["type"] = msgType
	m.Data = data
	m.Flags = flags
	b, err := cbor.Marshal(m)
	require.NoError(t, err)
	require.NoError(t, nc.Publish(subject, b))
}

// openTail opens a stream on the tail and reads its "open" event.
func openTail(t *testing.T, srv *httptest.Server, query string) (*sseReader, context.CancelFunc, *http.Response) {
	t.Helper()
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, srv.URL+"?"+query, nil)
	require.NoError(t, err)
	resp, err := http.DefaultClient.Do(req)
	require.NoError(t, err)
	t.Cleanup(func() { _ = resp.Body.Close() })
	require.Equal(t, http.StatusOK, resp.StatusCode)
	require.Equal(t, "text/event-stream", resp.Header.Get("Content-Type"))
	rd := &sseReader{t: t, br: bufio.NewReader(resp.Body)}
	ev, _ := rd.next()
	require.Equal(t, "open", ev)
	return rd, cancel, resp
}

func waitFor(t *testing.T, what string, cond func() bool) {
	t.Helper()
	deadline := time.Now().Add(10 * time.Second)
	for !cond() {
		require.True(t, time.Now().Before(deadline), what)
		runtime.Gosched()
	}
}

func readLines(t *testing.T, rd *sseReader, n int) []TailLine {
	t.Helper()
	var out []TailLine
	for len(out) < n {
		ev, data := rd.next()
		require.Equal(t, "line", ev)
		var l TailLine
		require.NoError(t, json.Unmarshal([]byte(data), &l))
		out = append(out, l)
	}
	// The three subjects are delivered apart, so their order is not kept.
	sort.Slice(out, func(i, j int) bool { return out[i].Body < out[j].Body })
	return out
}

// With no bus there is nothing to follow, and the browser is told so.
func TestTheTailNeedsTheBus(t *testing.T) {
	rec := httptest.NewRecorder()
	NewLogTail(nil, "flux.telemetry", nil).Stream(rec, httptest.NewRequest(http.MethodGet, "/", nil))
	require.Equal(t, http.StatusServiceUnavailable, rec.Code)
}

func TestTheTailRefusesAnUnknownLevel(t *testing.T) {
	tail := NewLogTail(testBus(t), "flux.telemetry", nil)
	rec := httptest.NewRecorder()
	tail.Stream(rec, httptest.NewRequest(http.MethodGet, "/?min_level=LOUD", nil))
	require.Equal(t, http.StatusBadRequest, rec.Code)
	require.False(t, tail.following(), "a refused browser opens no subscription")
}

// The lines of the Racks, of the Mixer and of an exporter reach the browsers
// that follow, each through its own filters. The tail subscribes to the bus
// only while a browser follows.
func TestTheTailFollowsTheLinesOnTheBus(t *testing.T) {
	nc := testBus(t)
	tail := NewLogTail(nc, "flux.telemetry.", nil)
	require.False(t, tail.following(), "nobody follows yet")
	srv := httptest.NewServer(http.HandlerFunc(tail.Stream))
	t.Cleanup(srv.Close)

	all, cancelAll, respAll := openTail(t, srv, "")
	warn, cancelWarn, respWarn := openTail(t, srv, "entity=rack-east&min_level=warn")
	waitFor(t, "the tail did not subscribe", tail.following)
	tail.mu.Lock()
	require.Len(t, tail.subs, 2)
	tail.mu.Unlock()
	require.NoError(t, nc.Flush())

	ts := time.Date(2026, 12, 15, 10, 0, 0, 0, time.UTC)
	rackLine := func(entity, sev, body string) map[string]any {
		return map[string]any{
			"timestamp": uint64(ts.UnixNano()), "entity_name": entity, "severity": sev, "body": body,
			"attributes": map[string]any{"component": "rack", "code.file.path": "pkg/rack/run.go", "code.line.number": 12},
		}
	}
	publishLog(t, nc, "flux.telemetry.logs", ingest.TypeLog, rackLine("rack-east", "WARN", "a east warn"), 0)
	publishLog(t, nc, "flux.telemetry.logs", ingest.TypeLog, rackLine("rack-east", "INFO", "b east info"), 0)
	publishLog(t, nc, "flux.telemetry.logs", ingest.TypeLog, rackLine("rack-west", "ERROR", "c west error"), 0)
	publishLog(t, nc, "flux.telemetry.mixer-1.logs.json", ingest.TypeLogJSON, map[string]any{
		"record": `{"time":"2026-12-15T10:00:01Z","level":"INFO","msg":"d mixer info","entity_name":"mixer-1","entity_type":"mixer"}`,
	}, 0)
	publishLog(t, nc, "flux.telemetry.rack-east.logs", ingest.TypeBatchLogs, map[string]any{"batch": []any{
		map[string]any{"entity_name": "rack-east", "severity": "ERROR", "body": "e east batch"},
	}}, 0)
	// A handshake probe shares the subject of the batches, and a metric is
	// not a line: neither reaches a browser.
	publishLog(t, nc, "flux.telemetry.rack-east.logs", "", map[string]any{}, fluxmsg.FlagSyncProbe)
	publishLog(t, nc, "flux.telemetry.logs", ingest.TypeMetric, map[string]any{"name": "m"}, 0)
	require.NoError(t, nc.Flush())

	got := readLines(t, all, 5)
	bodies := make([]string, len(got))
	for i, l := range got {
		bodies[i] = l.Body
	}
	require.Equal(t, []string{"a east warn", "b east info", "c west error", "d mixer info", "e east batch"}, bodies)
	require.Equal(t, ts, got[0].Timestamp)
	require.Equal(t, "RACK", got[0].EntityType)
	require.Equal(t, "pkg/rack/run.go", got[0].SourceFile)
	require.Equal(t, 12, got[0].SourceLine)
	require.Equal(t, "mixer-1", got[3].EntityName)
	require.Equal(t, time.Date(2026, 12, 15, 10, 0, 1, 0, time.UTC), got[3].Timestamp)

	filtered := readLines(t, warn, 2)
	require.Equal(t, "a east warn", filtered[0].Body)
	require.Equal(t, "e east batch", filtered[1].Body)

	// When the last browser leaves, the tail leaves the bus.
	cancelWarn()
	_, _ = io.Copy(io.Discard, respWarn.Body)
	waitFor(t, "the first browser was not forgotten", func() bool {
		tail.mu.Lock()
		defer tail.mu.Unlock()
		return len(tail.subs) == 1
	})
	require.True(t, tail.following(), "one browser still follows")
	cancelAll()
	_, _ = io.Copy(io.Discard, respAll.Body)
	waitFor(t, "the tail did not leave the bus", func() bool { return !tail.following() })
}

// A browser that falls behind loses the oldest lines, and the next event it
// reads says how many.
func TestASlowTailBrowserIsToldWhatItLost(t *testing.T) {
	s := &tailSub{subscriber: subscriber{events: make(chan []byte, TailSubscriberBuffer)}}
	for i := 0; i < TailSubscriberBuffer+10; i++ {
		s.push(encode("line", TailLine{Body: "x"}))
	}
	require.Equal(t, 10, s.takeDropped())
}

func TestTheFiltersOfABrowser(t *testing.T) {
	s := &tailSub{entity: "rack-east", minRank: levelRanks["WARN"]}
	require.True(t, s.wants(&TailLine{EntityName: "rack-east", Severity: "warning"}))
	require.True(t, s.wants(&TailLine{EntityName: "rack-east", Severity: "FATAL"}))
	require.False(t, s.wants(&TailLine{EntityName: "rack-east", Severity: "INFO"}))
	require.False(t, s.wants(&TailLine{EntityName: "rack-east", Severity: "chatty"}), "a severity that is not a level ranks with INFO")
	require.False(t, s.wants(&TailLine{EntityName: "rack-west", Severity: "ERROR"}))
	require.True(t, (&tailSub{}).wants(&TailLine{}), "no filter keeps every line")
}
