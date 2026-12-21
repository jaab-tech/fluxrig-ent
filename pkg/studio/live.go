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
	"fmt"
	"log/slog"
	"net/http"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/nats-io/nats.go"

	"github.com/jaab-tech/fluxrig/pkg/runstats"
)

// What the live view keeps and how it behaves. They are properties of the
// Studio, not of a deployment.
const (
	// LiveRetention is how long a run that stopped reporting stays in the live
	// view, so an operator who looks up a moment late still sees how it ended.
	LiveRetention = 10 * time.Minute
	// LiveStallAfter is how long a running run may be silent before it is shown
	// as stalled: its gears should report every second or so.
	LiveStallAfter = 5 * time.Second
	// LiveSubscriberBuffer is how many events one browser may have waiting. A
	// browser that does not keep up loses the oldest and is told how many.
	LiveSubscriberBuffer = 64
	// LiveKeepAlive is how often an idle stream sends a comment, so a proxy does
	// not close it.
	LiveKeepAlive = 15 * time.Second
	// LiveHistory is how many points of the rate a run keeps for its chart.
	LiveHistory = 120
	// liveRateWindow is the shortest span a rate is measured over.
	liveRateWindow = 500 * time.Millisecond
)

// The states of a run that is followed live.
const (
	LiveRunning  = "running"
	LiveStalled  = "stalled"
	LiveStopping = "stopping"
	LiveEnded    = "ended"
)

// LiveGear is what one gear of a run last reported.
type LiveGear struct {
	Gear     string `json:"gear"`
	Role     string `json:"role"`
	Rack     string `json:"rack"`
	Final    bool   `json:"final"`
	Sent     uint64 `json:"sent,omitempty"`
	Received uint64 `json:"received,omitempty"`
	Answered uint64 `json:"answered,omitempty"`
	Matched  uint64 `json:"matched,omitempty"`
	Errors   uint64 `json:"errors,omitempty"`
}

// RatePoint is the rate of a run at one moment.
type RatePoint struct {
	At      int64   `json:"at"` // Unix milliseconds
	SentTPS float64 `json:"sent_tps"`
}

// LiveRun is a run followed while it goes on, summed over its gears.
type LiveRun struct {
	// Controller is the gear that controls the run: the one that was started.
	Controller string  `json:"controller"`
	RunID      string  `json:"run_id"`
	State      string  `json:"state"`
	StartedAt  int64   `json:"started_at"` // Unix milliseconds
	UpdatedAt  int64   `json:"updated_at"` // Unix milliseconds
	ElapsedSec float64 `json:"elapsed_sec"`

	Sent       uint64  `json:"sent"`
	Observed   uint64  `json:"observed"`
	Matched    uint64  `json:"matched"`
	Unmatched  uint64  `json:"unmatched"`
	Expired    uint64  `json:"expired"`
	InFlight   uint64  `json:"in_flight"`
	Answered   uint64  `json:"answered"`
	Errors     uint64  `json:"errors"`
	SentTPS    float64 `json:"sent_tps"`
	MatchedTPS float64 `json:"matched_tps"`
	// The quantiles are those of the round trips so far, as the observers measure
	// them; with no observer, of the service times of the responders. Zero when
	// nothing was measured yet.
	P50Ms         float64           `json:"p50_ms"`
	P90Ms         float64           `json:"p90_ms"`
	P99Ms         float64           `json:"p99_ms"`
	LatencySource string            `json:"latency_source,omitempty"`
	Codes         map[string]uint64 `json:"codes,omitempty"`
	Gears         []LiveGear        `json:"gears"`
	History       []RatePoint       `json:"history"`
}

type liveKey struct{ controller, run string }

type liveGear struct {
	rep   runstats.Report
	rack  string
	final bool
	// The rate of the gear, over the span between two of its own reports, by the
	// time the gear took each count: the arrival of a report says nothing of when
	// it was counted, and the gears of a run report a few milliseconds apart.
	prev runstats.Report
	rate float64 // sent per second for a source, matched per second for an observer
}

type liveRun struct {
	key     liveKey
	gears   map[string]*liveGear
	updated time.Time
	history []RatePoint
}

// subscriber is one browser following the runs.
type subscriber struct {
	mu      sync.Mutex
	events  chan []byte
	dropped int
}

// push queues an event. A subscriber whose buffer is full loses its oldest
// event and counts it, so the browser can say that it missed some.
func (s *subscriber) push(ev []byte) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for {
		select {
		case s.events <- ev:
			return
		default:
		}
		select {
		case <-s.events:
			s.dropped++
		default:
		}
	}
}

// takeDropped returns how many events were lost since it was last asked.
func (s *subscriber) takeDropped() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	n := s.dropped
	s.dropped = 0
	return n
}

// Live follows the runs through the reports that their gears publish while they
// go on. One subscription to the bus serves every browser.
type Live struct {
	log *slog.Logger
	now func() time.Time

	mu   sync.Mutex
	runs map[liveKey]*liveRun
	subs map[*subscriber]struct{}
	sub  *nats.Subscription
}

// NewLive follows the reports that arrive on nc. A nil connection follows
// nothing: the view stays empty.
func NewLive(nc *nats.Conn, log *slog.Logger) (*Live, error) {
	if log == nil {
		log = slog.Default()
	}
	l := &Live{log: log, now: time.Now, runs: map[liveKey]*liveRun{}, subs: map[*subscriber]struct{}{}}
	if nc == nil {
		return l, nil
	}
	sub, err := nc.Subscribe(runstats.ReportRoot+".>", func(m *nats.Msg) { l.ingest(m.Subject, m.Data) })
	if err != nil {
		return nil, fmt.Errorf("studio: follow the run reports: %w", err)
	}
	l.sub = sub
	return l, nil
}

// Close stops following.
func (l *Live) Close() {
	if l.sub != nil {
		_ = l.sub.Unsubscribe()
	}
}

// ingest takes one report: the controller and the Rack come from its subject,
// which is what the bus's permissions vouch for.
func (l *Live) ingest(subject string, data []byte) {
	rest, ok := strings.CutPrefix(subject, runstats.ReportRoot+".")
	if !ok {
		return
	}
	controller, rack, ok := strings.Cut(rest, ".")
	if !ok || rack == "" || strings.Contains(rack, ".") {
		return
	}
	// Decode checks the report against the subject it is read for.
	_, rep, err := runstats.Decode(controller, subject, data)
	if err != nil {
		l.log.Debug("studio: a run report was refused", "subject", subject, "error", err)
		return
	}
	now := l.now()

	l.mu.Lock()
	k := liveKey{controller, rep.RunID}
	lr := l.runs[k]
	if lr == nil {
		lr = &liveRun{key: k, gears: map[string]*liveGear{}}
		l.runs[k] = lr
	}
	g := lr.gears[rep.Gear]
	if g == nil {
		g = &liveGear{}
		lr.gears[rep.Gear] = g
	}
	// A report that ends the run is final, and a late interim does not undo it.
	if !g.final || !rep.Interim {
		g.advance(rep)
		g.rack, g.final = rack, g.final || !rep.Interim
	}
	lr.updated = now
	if rep.Interim && (rep.Role == runstats.RoleSource) {
		sent, _ := lr.rates()
		lr.history = append(lr.history, RatePoint{At: now.UnixMilli(), SentTPS: sent})
		if len(lr.history) > LiveHistory {
			lr.history = lr.history[len(lr.history)-LiveHistory:]
		}
	}
	l.sweep(now)
	view := lr.view(now)
	subs := make([]*subscriber, 0, len(l.subs))
	for s := range l.subs {
		subs = append(subs, s)
	}
	l.mu.Unlock()

	ev := encode("run", view)
	for _, s := range subs {
		s.push(ev)
	}
}

// advance takes a report of the gear, and measures its rate against the report
// before it when they are at least liveRateWindow apart by the gear's own clock.
func (g *liveGear) advance(rep runstats.Report) {
	if g.prev.StoppedAt != 0 {
		if dt := time.Duration(rep.StoppedAt - g.prev.StoppedAt); dt >= liveRateWindow {
			var now, before uint64
			switch rep.Role {
			case runstats.RoleSource:
				now, before = rep.Sent, g.prev.Sent
			case runstats.RoleObserver:
				now, before = rep.Matched, g.prev.Matched
			}
			g.rate = float64(now-min(now, before)) / dt.Seconds()
			g.prev = rep
		}
	} else {
		g.prev = rep
	}
	g.rep = rep
}

// rates sums the rates of the gears: what the sources sent and what the
// observers matched, per second.
func (lr *liveRun) rates() (sent, matched float64) {
	for _, g := range lr.gears {
		switch g.rep.Role {
		case runstats.RoleSource:
			sent += g.rate
		case runstats.RoleObserver:
			matched += g.rate
		}
	}
	return sent, matched
}

// sweep forgets the runs that have been silent for LiveRetention. The caller
// holds the lock.
func (l *Live) sweep(now time.Time) {
	for k, lr := range l.runs {
		if now.Sub(lr.updated) > LiveRetention {
			delete(l.runs, k)
		}
	}
}

// view sums the run over its gears.
func (lr *liveRun) view(now time.Time) LiveRun {
	v := LiveRun{
		Controller: lr.key.controller, RunID: lr.key.run, UpdatedAt: lr.updated.UnixMilli(),
		Gears: []LiveGear{}, History: append([]RatePoint{}, lr.history...),
	}
	v.SentTPS, v.MatchedTPS = lr.rates()
	var first, last int64
	var roundTrip, service runstats.Histogram
	codes := map[string]uint64{}
	final := 0
	names := make([]string, 0, len(lr.gears))
	for n := range lr.gears {
		names = append(names, n)
	}
	sort.Strings(names)
	for _, n := range names {
		g := lr.gears[n]
		r := g.rep
		if first == 0 || (r.StartedAt != 0 && r.StartedAt < first) {
			first = r.StartedAt
		}
		last = max(last, r.StoppedAt)
		if g.final {
			final++
		}
		v.Errors += r.Errors
		switch r.Role {
		case runstats.RoleSource:
			v.Sent += r.Sent
		case runstats.RoleResponder:
			v.Answered += r.Answered
			if r.Latency != nil {
				service.Merge(*r.Latency)
			}
			if r.Codes != nil && !hasRole(lr, runstats.RoleObserver) {
				addInto(codes, r.Codes)
			}
		case runstats.RoleObserver:
			v.Observed += r.Received
			v.Matched += r.Matched
			v.Unmatched += r.Unmatched
			v.Expired += r.Expired
			v.InFlight += r.InFlight
			if r.Latency != nil {
				roundTrip.Merge(*r.Latency)
			}
			addInto(codes, r.Codes)
		}
		v.Gears = append(v.Gears, LiveGear{
			Gear: r.Gear, Role: r.Role, Rack: g.rack, Final: g.final,
			Sent: r.Sent, Received: r.Received, Answered: r.Answered, Matched: r.Matched, Errors: r.Errors,
		})
	}
	h, src := roundTrip, "round_trip"
	if h.Count == 0 && service.Count > 0 {
		h, src = service, "service"
	}
	if h.Count > 0 {
		v.P50Ms, v.P90Ms, v.P99Ms, v.LatencySource = ms(h.Quantile(0.50)), ms(h.Quantile(0.90)), ms(h.Quantile(0.99)), src
	}
	if len(codes) > 0 {
		v.Codes = codes
	}
	v.StartedAt = first / int64(time.Millisecond)
	if last > first && first > 0 {
		v.ElapsedSec = float64(last-first) / float64(time.Second)
	}
	switch {
	case len(lr.gears) > 0 && final == len(lr.gears):
		v.State = LiveEnded
	case final > 0:
		v.State = LiveStopping
	case now.Sub(lr.updated) > LiveStallAfter:
		v.State = LiveStalled
	default:
		v.State = LiveRunning
	}
	return v
}

func hasRole(lr *liveRun, role string) bool {
	for _, g := range lr.gears {
		if g.rep.Role == role {
			return true
		}
	}
	return false
}

func addInto(dst, src map[string]uint64) {
	for k, v := range src {
		dst[k] += v
	}
}

func ms(d time.Duration) float64 { return float64(d) / float64(time.Millisecond) }

// Snapshot lists the runs that are in the live view, newest report first.
func (l *Live) Snapshot() []LiveRun {
	now := l.now()
	l.mu.Lock()
	defer l.mu.Unlock()
	l.sweep(now)
	out := make([]LiveRun, 0, len(l.runs))
	for _, lr := range l.runs {
		out = append(out, lr.view(now))
	}
	sort.Slice(out, func(i, j int) bool { return out[i].UpdatedAt > out[j].UpdatedAt })
	return out
}

func encode(event string, v any) []byte {
	b, err := json.Marshal(v)
	if err != nil {
		b = []byte(`{}`)
	}
	return []byte("event: " + event + "\ndata: " + string(b) + "\n\n")
}

// Stream sends the runs as server-sent events: a snapshot of what is going on,
// then each change. A browser that falls behind loses its oldest events and is
// told how many.
func (l *Live) Stream(w http.ResponseWriter, r *http.Request) {
	fl, ok := w.(http.Flusher)
	if !ok {
		http.Error(w, "this connection cannot stream", http.StatusInternalServerError)
		return
	}
	s := &subscriber{events: make(chan []byte, LiveSubscriberBuffer)}
	l.mu.Lock()
	l.subs[s] = struct{}{}
	l.mu.Unlock()
	defer func() {
		l.mu.Lock()
		delete(l.subs, s)
		l.mu.Unlock()
	}()

	h := w.Header()
	h.Set("Content-Type", "text/event-stream")
	h.Set("Cache-Control", "no-store")
	h.Set("X-Accel-Buffering", "no")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(encode("snapshot", l.Snapshot()))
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
			fl.Flush()
		case <-keepAlive.C:
			if _, err := w.Write([]byte(": keep-alive\n\n")); err != nil {
				return
			}
			fl.Flush()
		}
	}
}
