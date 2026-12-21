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
	"fmt"
	"log/slog"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/fxamacker/cbor/v2"
	"github.com/nats-io/nats.go"

	"github.com/jaab-tech/fluxrig/pkg/fluxmsg"
	"github.com/jaab-tech/fluxrig/pkg/ingest"
)

// TailSubscriberBuffer is how many log lines one browser may have waiting. A
// browser that does not keep up loses the oldest lines and is told how many.
const TailSubscriberBuffer = 512

// TailLine is one log line as the tail sends it. Its fields are those of a
// line read from the Mixer's logs API, so the browser shows both the same way.
type TailLine struct {
	Timestamp  time.Time      `json:"timestamp"`
	EntityName string         `json:"entity_name"`
	EntityType string         `json:"entity_type,omitempty"`
	Severity   string         `json:"severity"`
	Body       string         `json:"body"`
	SourceFile string         `json:"source_file,omitempty"`
	SourceLine int            `json:"source_line,omitempty"`
	Attributes map[string]any `json:"attributes"`
}

// levelRanks orders the levels as the Mixer's log store orders them. A
// severity that is not a level ranks with INFO.
var levelRanks = map[string]int{"TRACE": 1, "DEBUG": 5, "INFO": 9, "WARN": 13, "WARNING": 13, "ERROR": 17, "FATAL": 21}

func severityRank(sev string) int {
	if r, ok := levelRanks[strings.ToUpper(sev)]; ok {
		return r
	}
	return levelRanks["INFO"]
}

// tailSub is one browser following the logs, with its filters.
type tailSub struct {
	subscriber
	entity  string
	minRank int
}

func (s *tailSub) wants(l *TailLine) bool {
	return (s.entity == "" || l.EntityName == s.entity) && severityRank(l.Severity) >= s.minRank
}

// LogTail follows the log lines that the Racks and the Mixer publish on the
// bus. It subscribes only while a browser follows, so the Mixer decodes no
// lines for a tail that nobody reads.
type LogTail struct {
	nc     *nats.Conn
	prefix string
	log    *slog.Logger

	mu   sync.Mutex
	subs map[*tailSub]struct{}
	bus  []*nats.Subscription
}

// NewLogTail follows the lines published under the telemetry subject prefix
// on nc. With no connection or no prefix there is nothing to follow, and
// Stream answers that the tail is unavailable.
func NewLogTail(nc *nats.Conn, prefix string, log *slog.Logger) *LogTail {
	if log == nil {
		log = slog.Default()
	}
	return &LogTail{nc: nc, prefix: strings.TrimSuffix(prefix, "."), log: log, subs: map[*tailSub]struct{}{}}
}

// subjects are where the lines arrive: a Rack ships its lines on
// <prefix>.logs, the Mixer writes its own on <prefix>.<name>.logs.json, and an
// OpenTelemetry exporter sends batches on <prefix>.<name>.logs.
func (t *LogTail) subjects() []string {
	return []string{t.prefix + ".logs", t.prefix + ".*.logs.json", t.prefix + ".*.logs"}
}

// add registers a browser. The first one opens the subscriptions.
func (t *LogTail) add(s *tailSub) error {
	t.mu.Lock()
	defer t.mu.Unlock()
	if len(t.subs) == 0 {
		for _, subj := range t.subjects() {
			sub, err := t.nc.Subscribe(subj, t.ingest)
			if err != nil {
				t.closeBus()
				return fmt.Errorf("studio: follow the logs on %s: %w", subj, err)
			}
			t.bus = append(t.bus, sub)
		}
	}
	t.subs[s] = struct{}{}
	return nil
}

// remove forgets a browser. The last one closes the subscriptions.
func (t *LogTail) remove(s *tailSub) {
	t.mu.Lock()
	defer t.mu.Unlock()
	delete(t.subs, s)
	if len(t.subs) == 0 {
		t.closeBus()
	}
}

// closeBus closes the subscriptions. The caller holds the lock.
func (t *LogTail) closeBus() {
	for _, sub := range t.bus {
		_ = sub.Unsubscribe()
	}
	t.bus = nil
}

// following says whether the tail is subscribed to the bus.
func (t *LogTail) following() bool {
	t.mu.Lock()
	defer t.mu.Unlock()
	return len(t.bus) > 0
}

func (t *LogTail) ingest(m *nats.Msg) {
	var fm fluxmsg.FluxMsg
	if err := cbor.Unmarshal(m.Data, &fm); err != nil {
		t.log.Debug("studio: a log message was not read", "subject", m.Subject, "error", err)
		return
	}
	// The handshake probes share the subject of the batches and carry no lines.
	if fm.Flags&fluxmsg.FlagSyncProbe != 0 || !ingest.IsLogType(fm.Metadata["type"]) {
		return
	}
	recs, err := ingest.DecodeLogs(&fm)
	if err != nil {
		t.log.Debug("studio: a log message was not read", "subject", m.Subject, "error", err)
		return
	}

	t.mu.Lock()
	subs := make([]*tailSub, 0, len(t.subs))
	for s := range t.subs {
		subs = append(subs, s)
	}
	t.mu.Unlock()

	for _, r := range recs {
		line := TailLine{
			EntityName: r.EntityName, EntityType: r.EntityType, Severity: r.Severity, Body: r.Body,
			SourceFile: r.SourceFile, SourceLine: r.SourceLine, Attributes: r.Attributes,
		}
		if r.TimestampMicros != 0 {
			line.Timestamp = time.UnixMicro(r.TimestampMicros).UTC()
		}
		var ev []byte
		for _, s := range subs {
			if !s.wants(&line) {
				continue
			}
			if ev == nil {
				ev = encode("line", line)
			}
			s.push(ev)
		}
	}
}

// Stream sends the log lines as server-sent events, from the moment the
// browser connects: an "open" event, then one "line" event for each line
// that passes the filters. The query parameter entity keeps the lines of one
// entity, and min_level keeps a level and the levels above it. A browser that
// falls behind loses its oldest lines and is told how many.
func (t *LogTail) Stream(w http.ResponseWriter, r *http.Request) {
	if t.nc == nil || t.prefix == "" {
		http.Error(w, "the live log tail needs the Mixer's connection to the bus", http.StatusServiceUnavailable)
		return
	}
	fl, ok := w.(http.Flusher)
	if !ok {
		http.Error(w, "this connection cannot stream", http.StatusInternalServerError)
		return
	}
	s := &tailSub{subscriber: subscriber{events: make(chan []byte, TailSubscriberBuffer)}, entity: r.URL.Query().Get("entity")}
	if lvl := r.URL.Query().Get("min_level"); lvl != "" {
		rank, ok := levelRanks[strings.ToUpper(lvl)]
		if !ok {
			http.Error(w, "unknown log level: use TRACE, DEBUG, INFO, WARN or ERROR", http.StatusBadRequest)
			return
		}
		s.minRank = rank
	}
	if err := t.add(s); err != nil {
		t.log.Error("studio: the live log tail is off", "error", err)
		http.Error(w, "the live log tail cannot follow the bus", http.StatusServiceUnavailable)
		return
	}
	defer t.remove(s)

	h := w.Header()
	h.Set("Content-Type", "text/event-stream")
	h.Set("Cache-Control", "no-store")
	h.Set("X-Accel-Buffering", "no")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(encode("open", map[string]string{"entity": s.entity, "min_level": strings.ToUpper(r.URL.Query().Get("min_level"))}))
	fl.Flush()

	keepAlive := time.NewTicker(LiveKeepAlive)
	defer keepAlive.Stop()
	for {
		select {
		case <-r.Context().Done():
			return
		case ev := <-s.events:
			if n := s.takeDropped(); n > 0 {
				_, _ = w.Write(encode("dropped", map[string]int{"count": n}))
			}
			if _, err := w.Write(ev); err != nil {
				return
			}
			// Write what else is waiting before the flush, so a burst of lines
			// costs one flush and not one each.
			for drained := false; !drained; {
				select {
				case ev := <-s.events:
					if _, err := w.Write(ev); err != nil {
						return
					}
				default:
					drained = true
				}
			}
			fl.Flush()
		case <-keepAlive.C:
			if _, err := w.Write([]byte(": keep-alive\n\n")); err != nil {
				return
			}
			fl.Flush()
		}
	}
}
