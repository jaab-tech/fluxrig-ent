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
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strconv"
	"sync"
	"time"

	"github.com/nats-io/nats.go"
	"github.com/nats-io/nats.go/jetstream"

	"github.com/jaab-tech/fluxrig-ent/pkg/robot/wire"
)

// queue holds the events of one stream. When it is full, it loses its oldest
// event and counts it.
type queue struct {
	mu      sync.Mutex
	events  chan []byte
	dropped int
}

func (q *queue) push(ev []byte) {
	q.mu.Lock()
	defer q.mu.Unlock()
	for {
		select {
		case q.events <- ev:
			return
		default:
		}
		select {
		case <-q.events:
			q.dropped++
		default:
		}
	}
}

func (q *queue) takeDropped() int {
	q.mu.Lock()
	defer q.mu.Unlock()
	n := q.dropped
	q.dropped = 0
	return n
}

func sse(event string, data []byte) []byte {
	return []byte("event: " + event + "\ndata: " + string(data) + "\n\n")
}

// events streams the events of a runner as server-sent events. With ?run= it
// streams the events of that run and ends after its run.end. An event that the
// runner sent before the stream opened is not sent again: open the stream
// before the start to see the whole run.
func (m *Mixer) events(w http.ResponseWriter, r *http.Request) {
	rn, ok := m.runner(w, r)
	if !ok {
		return
	}
	if m.nc == nil {
		http.Error(w, "the Mixer has no bus to reach the runners", http.StatusServiceUnavailable)
		return
	}
	fl, ok := w.(http.Flusher)
	if !ok {
		http.Error(w, "this connection cannot stream", http.StatusInternalServerError)
		return
	}
	run := r.URL.Query().Get("run")
	subject := wire.EventsOfRunner(rn.Name)
	if run != "" {
		subject = wire.EventsSubject(rn.Name, run)
	}
	q := &queue{events: make(chan []byte, m.opts.EventBuffer)}
	sub, err := m.nc.Subscribe(subject, func(msg *nats.Msg) {
		if json.Valid(msg.Data) {
			q.push(msg.Data)
		}
	})
	if err != nil {
		http.Error(w, "cannot follow the runner: "+err.Error(), http.StatusBadGateway)
		return
	}
	defer func() { _ = sub.Unsubscribe() }()

	h := w.Header()
	h.Set("Content-Type", "text/event-stream")
	h.Set("Cache-Control", "no-store")
	h.Set("X-Accel-Buffering", "no")
	w.WriteHeader(http.StatusOK)
	open, _ := json.Marshal(map[string]string{"runner": rn.Name, "run": run})
	_, _ = w.Write(sse("open", open))
	fl.Flush()

	keepAlive := time.NewTicker(m.opts.KeepAlive)
	defer keepAlive.Stop()
	for {
		select {
		case <-r.Context().Done():
			return
		case data := <-q.events:
			if n := q.takeDropped(); n > 0 {
				_, _ = w.Write(sse("dropped", []byte(`{"count":`+strconv.Itoa(n)+`}`)))
			}
			if _, err := w.Write(sse("run", data)); err != nil {
				return
			}
			fl.Flush()
			if run != "" && isEnd(data) {
				return
			}
		case <-keepAlive.C:
			if _, err := w.Write([]byte(": keep-alive\n\n")); err != nil {
				return
			}
			fl.Flush()
		}
	}
}

func isEnd(data []byte) bool {
	var head struct {
		Event string `json:"event"`
	}
	return json.Unmarshal(data, &head) == nil && head.Event == wire.EventEnd
}

// ReportCSP isolates a report from Studio. A Robot report runs its own
// scripts, so it runs them in a sandbox with no origin: it cannot read the
// session or call the Mixer.
const ReportCSP = "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; " +
	"style-src 'unsafe-inline'; img-src data:"

// reportTypes are the content types a report is served with. Any other type
// that a report claims is served as bytes.
var reportTypes = map[string]bool{
	"text/html; charset=utf-8": true,
	"application/xml":          true,
}

// validHash reports whether s is a SHA-256 in lowercase hex, as the runners
// name the reports.
func validHash(s string) bool {
	if len(s) != 64 {
		return false
	}
	for _, c := range s {
		if (c < '0' || c > '9') && (c < 'a' || c > 'f') {
			return false
		}
	}
	return true
}

// report serves one report from the bucket, by the SHA-256 of its content.
func (m *Mixer) report(w http.ResponseWriter, r *http.Request) {
	hash := r.PathValue("hash")
	if !validHash(hash) {
		http.Error(w, "a report is named by the SHA-256 of its content, in lowercase hex", http.StatusBadRequest)
		return
	}
	if m.js == nil {
		http.Error(w, "the Mixer has no bus to read the reports", http.StatusServiceUnavailable)
		return
	}
	store, err := m.js.ObjectStore(r.Context(), m.opts.Bucket)
	if err != nil {
		http.Error(w, "the bucket of the reports is not available", http.StatusServiceUnavailable)
		return
	}
	obj, err := store.Get(r.Context(), hash)
	if errors.Is(err, jetstream.ErrObjectNotFound) {
		http.Error(w, "no report has this hash: it was never filed, or it is older than the bucket keeps", http.StatusNotFound)
		return
	}
	if err != nil {
		http.Error(w, "cannot read the report: "+err.Error(), http.StatusBadGateway)
		return
	}
	defer obj.Close()
	info, err := obj.Info()
	if err != nil {
		http.Error(w, "cannot read the report: "+err.Error(), http.StatusBadGateway)
		return
	}
	ctype := "application/octet-stream"
	if info.Headers != nil && reportTypes[info.Headers.Get(wire.HeaderContentType)] {
		ctype = info.Headers.Get(wire.HeaderContentType)
	}
	h := w.Header()
	h.Set("Content-Type", ctype)
	h.Set("Content-Length", strconv.FormatUint(info.Size, 10))
	h.Set("Content-Security-Policy", ReportCSP)
	h.Set("X-Content-Type-Options", "nosniff")
	h.Set("Referrer-Policy", "no-referrer")
	// The name is the hash of the content: the content never changes.
	h.Set("Cache-Control", "private, max-age=31536000, immutable")
	if ctype == "application/octet-stream" {
		h.Set("Content-Disposition", `attachment; filename="`+hash+`"`)
	}
	w.WriteHeader(http.StatusOK)
	_, _ = io.Copy(w, obj)
}
