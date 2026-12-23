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
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/nats-io/nats.go"

	"github.com/jaab-tech/fluxrig/pkg/gears/native/iso8583/codec/sdl"
	"github.com/jaab-tech/fluxrig/pkg/manager"
	"github.com/jaab-tech/fluxrig/pkg/mixer/api"
	"github.com/jaab-tech/fluxrig/pkg/tap"
	"github.com/jaab-tech/fluxrig/pkg/viz/protodoc"
)

// TrafficSubscriberBuffer is how many records one browser may have waiting. A
// browser that does not keep up loses the oldest records and is told how many.
const TrafficSubscriberBuffer = 512

// TrafficMaxPorts caps the ports one browser follows at once: both sides of
// eight gears.
const TrafficMaxPorts = 16

// Defaults of a Traffic. The tap lives DefaultTrafficTTL without a renewal,
// and Studio renews it every DefaultTrafficRenew while a browser follows,
// so a browser that goes away leaves the tap to expire soon after.
const (
	DefaultTrafficTTL   = time.Minute
	DefaultTrafficRenew = 20 * time.Second
	// DefaultDictionaryRetry is how long a spec that the store does not have
	// stays unknown before Studio looks for it again.
	DefaultDictionaryRetry = time.Minute
	// DefaultDictionaryTimeout bounds the read of a spec from the store.
	DefaultDictionaryTimeout = 5 * time.Second
)

// NamedField is one field of a record, with what the spec says about it.
type NamedField struct {
	tap.Field
	// Name and Meaning come from the spec's semantic layer. Empty when the
	// spec is not in the store.
	Name    string `json:"name,omitempty"`
	Meaning string `json:"meaning,omitempty"`
	// ValueName is the name the spec gives the value, when the field declares
	// a value set and the value is in it. Never set for a masked value.
	ValueName string `json:"value_name,omitempty"`
}

// TrafficRecord is one tap record as Studio sends it: the record, the
// name of its message, and its fields named from the spec.
type TrafficRecord struct {
	tap.Record
	MTIName string       `json:"mti_name,omitempty"`
	Fields  []NamedField `json:"fields,omitempty"`
	// Named says whether the spec of the record was found in the store.
	Named bool `json:"named"`
}

// TapRefusal is a port whose tap could not be opened.
type TapRefusal struct {
	Rack   string `json:"rack,omitempty"`
	Gear   string `json:"gear"`
	Port   string `json:"port"`
	Status int    `json:"status"`
	Code   string `json:"code,omitempty"`
	Error  string `json:"error"`
}

// Traffic follows the records that the Racks publish for their tapped ports.
// It subscribes to the subject of a port only while a browser follows it.
type Traffic struct {
	nc    *nats.Conn
	api   http.Handler
	specs manager.Manager
	log   *slog.Logger

	// OpenTaps makes Studio open and renew the taps it follows, through
	// the Mixer's API, with the rights of the browser's session. Without it
	// Studio only follows taps that are already open.
	OpenTaps bool
	// TTL and Renew are the time to live Studio asks for, and how often
	// it renews it.
	TTL, Renew time.Duration
	// DictionaryRetry is how long a spec the store does not have stays unknown.
	DictionaryRetry time.Duration
	// ReadersSeeClear lets a read session receive the records of a clear tap.
	// Off, a read session gets only masked records: a writer may open a clear
	// tap on a port, and a reader of the same port must not see its values.
	ReadersSeeClear bool

	mu   sync.Mutex
	bus  map[string]*busFollow
	subs map[*trafficSub]struct{}

	dictMu sync.Mutex
	dicts  map[string]*specEntry
	now    func() time.Time

	// ScopeOf gives the scope of the session that a request carries. It is
	// api.SessionScope; a test sets its own.
	ScopeOf func(context.Context) (api.Scope, bool)
}

type busFollow struct {
	sub  *nats.Subscription
	refs int
}

// trafficSub is one browser following some ports of one Rack.
type trafficSub struct {
	subscriber
	subjects map[string]struct{}
	// maskedOnly drops the records of a clear tap, for a read session.
	maskedOnly bool
	// withheld is set when the first clear record was dropped, so the browser
	// is told once why records do not come.
	withheld atomic.Bool
}

// sessionScope is api.SessionScope, named here because NewTraffic's api
// parameter hides the package.
func sessionScope(ctx context.Context) (api.Scope, bool) { return api.SessionScope(ctx) }

// NewTraffic follows tap records on nc, opens taps through api, and names
// fields from the specs in specs. With no connection there is nothing to
// follow, and Stream answers that the view is unavailable.
func NewTraffic(nc *nats.Conn, api http.Handler, specs manager.Manager, log *slog.Logger) *Traffic {
	if log == nil {
		log = slog.Default()
	}
	return &Traffic{
		nc: nc, api: api, specs: specs, log: log,
		OpenTaps: true, TTL: DefaultTrafficTTL, Renew: DefaultTrafficRenew, DictionaryRetry: DefaultDictionaryRetry,
		bus: map[string]*busFollow{}, subs: map[*trafficSub]struct{}{}, dicts: map[string]*specEntry{}, now: time.Now,
		ScopeOf: sessionScope,
	}
}

// add registers a browser and subscribes to the subjects nobody followed yet.
func (t *Traffic) add(s *trafficSub) error {
	t.mu.Lock()
	defer t.mu.Unlock()
	var opened []string
	for subj := range s.subjects {
		if f := t.bus[subj]; f != nil {
			f.refs++
			continue
		}
		sub, err := t.nc.Subscribe(subj, t.ingest)
		if err != nil {
			for _, o := range opened {
				t.releaseLocked(o)
			}
			return fmt.Errorf("studio: follow the tap on %s: %w", subj, err)
		}
		t.bus[subj] = &busFollow{sub: sub, refs: 1}
		opened = append(opened, subj)
	}
	t.subs[s] = struct{}{}
	return nil
}

// remove forgets a browser and closes the subscriptions nobody follows.
func (t *Traffic) remove(s *trafficSub) {
	t.mu.Lock()
	defer t.mu.Unlock()
	delete(t.subs, s)
	for subj := range s.subjects {
		t.releaseLocked(subj)
	}
}

func (t *Traffic) releaseLocked(subj string) {
	f := t.bus[subj]
	if f == nil {
		return
	}
	f.refs--
	if f.refs <= 0 {
		_ = f.sub.Unsubscribe()
		delete(t.bus, subj)
	}
}

// following says how many subjects Studio is subscribed to.
func (t *Traffic) following() int {
	t.mu.Lock()
	defer t.mu.Unlock()
	return len(t.bus)
}

func (t *Traffic) ingest(m *nats.Msg) {
	var rec tap.Record
	if err := json.Unmarshal(m.Data, &rec); err != nil {
		t.log.Debug("studio: a tap record was not read", "subject", m.Subject, "error", err)
		return
	}
	t.mu.Lock()
	subs := make([]*trafficSub, 0, len(t.subs))
	for s := range t.subs {
		if _, ok := s.subjects[m.Subject]; ok {
			subs = append(subs, s)
		}
	}
	t.mu.Unlock()
	if len(subs) == 0 {
		return
	}
	var ev []byte
	for _, s := range subs {
		if rec.Clear && s.maskedOnly {
			if s.withheld.CompareAndSwap(false, true) {
				s.push(encode("withheld", map[string]string{"reason": "a clear tap is open on a port this session follows, and a read session gets masked records only"}))
			}
			continue
		}
		if ev == nil {
			ev = encode("record", t.name(rec))
		}
		s.push(ev)
	}
}

// name names the message and the fields of a record from the spec its hash
// names in the store.
func (t *Traffic) name(rec tap.Record) TrafficRecord {
	var sem *SpecSemantics
	if e := t.entry(rec.SpecHash); e != nil {
		sem = e.semantics
	}
	return NameRecord(sem, rec)
}

// NameRecord names the message and the fields of a record from the semantics
// of its spec: the field, or the part of a divided field, and the name of its
// value. A nil sem gives the record with its fields unnamed.
func NameRecord(sem *SpecSemantics, rec tap.Record) TrafficRecord {
	out := TrafficRecord{Record: rec}
	out.Record.Fields = nil
	out.Named = sem != nil
	if sem != nil {
		out.MTIName = sem.Messages[rec.MTI].Name
	}
	for _, f := range rec.Fields {
		nf := NamedField{Field: f}
		if sem != nil {
			if fs, ok := sem.Fields[strconv.Itoa(f.ID)]; ok {
				nf.Name, nf.Meaning = fs.Name, fs.Meaning
				values := fs.Values
				if r := ruleFor(fs, rec.MTI); r != nil && r.Values != nil {
					values = r.Values
				}
				if f.Sub != "" {
					values = nil
					for _, p := range fs.Parts {
						if p.Key == f.Sub {
							nf.Name, nf.Meaning, values = p.Name, p.Meaning, p.Values
						}
					}
				}
				if !f.Masked {
					nf.ValueName = values.nameOf(f.Value)
				}
			}
		}
		out.Fields = append(out.Fields, nf)
	}
	return out
}

// ruleFor is the rule of a field that covers one MTI, or nil.
func ruleFor(fs FieldSemantics, mti string) *RuleSemantics {
	for i, r := range fs.Rules {
		for _, m := range r.MTIs {
			if m == mti {
				return &fs.Rules[i]
			}
		}
	}
	return nil
}

func (v *ValueSetSemantics) nameOf(code string) string {
	if v == nil {
		return ""
	}
	for _, val := range v.Values {
		if val.Code == code {
			return val.Name
		}
	}
	return ""
}

type specEntry struct {
	semantics *SpecSemantics
	checked   time.Time
}

// entry finds the spec whose hash starts with hash in the store, and reads its
// semantics: the same source as the protocol reference. A spec the store does
// not have gives nil, and is looked for again after DictionaryRetry.
func (t *Traffic) entry(hash string) *specEntry {
	if hash == "" || t.specs == nil {
		return nil
	}
	now := t.now()
	t.dictMu.Lock()
	defer t.dictMu.Unlock()
	if e, ok := t.dicts[hash]; ok && (e.semantics != nil || now.Sub(e.checked) < t.DictionaryRetry) {
		if e.semantics == nil {
			return nil
		}
		return e
	}
	sem, err := t.loadSemantics(hash)
	if err != nil {
		t.log.Debug("studio: the spec of a tap record is not in the store", "spec_hash", hash, "error", err)
	}
	e := &specEntry{semantics: sem, checked: now}
	t.dicts[hash] = e
	if sem == nil {
		return nil
	}
	return e
}

func (t *Traffic) loadSemantics(hash string) (*SpecSemantics, error) {
	ctx, cancel := context.WithTimeout(context.Background(), DefaultDictionaryTimeout)
	defer cancel()
	arts, err := t.specs.List(ctx)
	if err != nil {
		return nil, err
	}
	full := ""
	for _, a := range arts {
		h := strings.TrimPrefix(a.Hash, "sha256:")
		if a.Kind == manager.KindSpec && strings.HasPrefix(h, hash) {
			full = a.Hash
			break
		}
	}
	if full == "" {
		return nil, fmt.Errorf("no spec in the store has the hash %s", hash)
	}
	content, err := t.specs.Load(ctx, full)
	if err != nil {
		return nil, err
	}
	return SemanticsOf(content, full)
}

// SemanticsOf reads the semantics of a spec from its content: the same source
// as the protocol reference. hash is the hash of the content in the store,
// with or without its "sha256:" prefix.
func SemanticsOf(content []byte, hash string) (*SpecSemantics, error) {
	spec, err := sdl.ParseSemantic(content)
	if err != nil {
		return nil, err
	}
	doc := protodoc.Build(spec, protodoc.Options{Scope: protodoc.ScopeComplete})
	return buildSemantics(spec, doc, strings.TrimPrefix(hash, "sha256:")), nil
}

// tapSettings are what the browser asked for when it opened a tap. A renewal
// sends none of them, so it changes only the expiry and never undoes a change
// that another viewer or the scenario made in the meantime.
type tapSettings struct {
	Clear bool
	// Keep is how long the Mixer keeps the records of the tap. Empty leaves
	// the keep of a tap that is open as it is.
	Keep string
}

// openTap opens or renews the tap of one port through the Mixer's API, in the
// context of the browser's request, so the API sees the same session and the
// audit trail names the same actor. A nil set renews: it sends the ttl only.
func (t *Traffic) openTap(ctx context.Context, p point, set *tapSettings, viewer string) *TapRefusal {
	fields := map[string]any{"ttl": t.TTL.String()}
	if viewer != "" {
		fields["viewer"] = viewer
	}
	if set != nil {
		fields["clear"] = set.Clear
		if set.Keep != "" {
			fields["keep"] = set.Keep
		}
	}
	body, _ := json.Marshal(fields)
	path := "/api/v1/racks/" + url.PathEscape(p.Rack) + "/gears/" + url.PathEscape(p.Gear) + "/ports/" + url.PathEscape(p.Port) + "/tap"
	req := httptest.NewRequest(http.MethodPost, path, strings.NewReader(string(body))).WithContext(ctx)
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	t.api.ServeHTTP(rec, req)
	if rec.Code == http.StatusOK {
		return nil
	}
	ref := &TapRefusal{Rack: p.Rack, Gear: p.Gear, Port: p.Port, Status: rec.Code}
	var parsed struct {
		Code  string `json:"code"`
		Error string `json:"error"`
	}
	if json.Unmarshal(rec.Body.Bytes(), &parsed) == nil && parsed.Error != "" {
		ref.Code, ref.Error = parsed.Code, parsed.Error
	} else {
		ref.Error = strings.TrimSpace(rec.Body.String())
	}
	return ref
}

// closeTap ends the part of one viewer in the tap of a port. The Rack keeps
// the tap while another viewer holds it, and closes it with its last viewer.
func (t *Traffic) closeTap(ctx context.Context, p point, viewer string) {
	path := "/api/v1/racks/" + url.PathEscape(p.Rack) + "/gears/" + url.PathEscape(p.Gear) + "/ports/" + url.PathEscape(p.Port) + "/tap?viewer=" + url.QueryEscape(viewer)
	req := httptest.NewRequest(http.MethodDelete, path, nil).WithContext(ctx)
	rec := httptest.NewRecorder()
	t.api.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.log.Debug("studio: a tap was not closed; it ends with its time to live", "rack", p.Rack, "gear", p.Gear, "port", p.Port, "status", rec.Code)
	}
}

// viewerName names one stream as a viewer of the taps it opens.
func viewerName() string {
	b := make([]byte, 6)
	_, _ = rand.Read(b)
	return "studio-" + hex.EncodeToString(b)
}

// Stream sends the records of the tapped ports of one Rack or more as
// server-sent events: an "open" event, then one "record" event for each
// record. The query names the ports (port, repeated): as gear.port, the way a
// wire names them, on the Rack that rack names, or as rack/gear.port, on any
// Rack. clear=true asks
// the Rack for clear values and every raw frame, which the Rack grants only
// when rack.tap.allow_clear is on. keep (a duration) asks the Mixer to keep
// the records for that long, within tap.store.max_keep.
//
// When OpenTaps is on, Studio opens the taps and renews them while the
// browser follows. Only the first open sends clear and keep: a renewal sends
// the ttl alone. A port whose tap is refused is named in the "open" event
// and, when the refusal is a renewal, in a "refused" event. A browser that
// falls behind loses its oldest records and is told how many.
func (t *Traffic) Stream(w http.ResponseWriter, r *http.Request) {
	if t.nc == nil {
		http.Error(w, "the traffic view needs the Mixer's connection to the bus", http.StatusServiceUnavailable)
		return
	}
	fl, ok := w.(http.Flusher)
	if !ok {
		http.Error(w, "this connection cannot stream", http.StatusInternalServerError)
		return
	}
	q := r.URL.Query()
	rack := q.Get("rack")
	points, err := pointsOf(rack, q["port"])
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	clear := false
	if v := q.Get("clear"); v != "" {
		b, err := strconv.ParseBool(v)
		if err != nil {
			http.Error(w, "clear is true or false", http.StatusBadRequest)
			return
		}
		clear = b
	}
	keep := q.Get("keep")
	if keep != "" {
		if d, err := time.ParseDuration(keep); err != nil || d < 0 {
			http.Error(w, "keep is a duration such as 30m or 2h", http.StatusBadRequest)
			return
		}
	}

	// The API of the extension is past authentication, so the scope of the
	// caller is checked here: a read session follows the taps that are open
	// and never opens, renews or clears one.
	scope, _ := t.ScopeOf(r.Context())
	opens := t.OpenTaps && t.api != nil && scope != api.ScopeRead
	if !opens {
		clear, keep = false, ""
	}
	var refused []TapRefusal
	// Each stream is one viewer of the taps it opens. When the browser stops
	// following, it ends its part, so a port nobody follows any longer stops
	// being copied, and a port another viewer follows stays tapped.
	viewer := viewerName()
	if opens {
		set := &tapSettings{Clear: clear, Keep: keep}
		for _, p := range points {
			if ref := t.openTap(r.Context(), p, set, viewer); ref != nil {
				refused = append(refused, *ref)
			}
		}
		defer func() {
			ctx, cancel := context.WithTimeout(context.WithoutCancel(r.Context()), 5*time.Second)
			defer cancel()
			for _, p := range points {
				t.closeTap(ctx, p, viewer)
			}
		}()
	}

	s := &trafficSub{
		subscriber: subscriber{events: make(chan []byte, TrafficSubscriberBuffer)},
		subjects:   map[string]struct{}{},
		maskedOnly: scope == api.ScopeRead && !t.ReadersSeeClear,
	}
	for _, p := range points {
		s.subjects[tap.Subject(p.Rack, p.Gear, p.Port)] = struct{}{}
	}
	if err := t.add(s); err != nil {
		t.log.Error("studio: the traffic view is off", "error", err)
		http.Error(w, "the traffic view cannot follow the bus", http.StatusServiceUnavailable)
		return
	}
	defer t.remove(s)

	h := w.Header()
	h.Set("Content-Type", "text/event-stream")
	h.Set("Cache-Control", "no-store")
	h.Set("X-Accel-Buffering", "no")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(encode("open", map[string]any{"rack": rack, "ports": pointNames(rack, points), "clear": clear, "keep": keep, "opens_taps": opens, "refused": refused}))
	fl.Flush()

	keepAlive := time.NewTicker(LiveKeepAlive)
	defer keepAlive.Stop()
	var renew <-chan time.Time
	if opens && t.Renew > 0 {
		tk := time.NewTicker(t.Renew)
		defer tk.Stop()
		renew = tk.C
	}
	for {
		select {
		case <-r.Context().Done():
			return
		case <-renew:
			for _, p := range points {
				if ref := t.openTap(r.Context(), p, nil, viewer); ref != nil {
					_, _ = w.Write(encode("refused", ref))
				}
			}
			fl.Flush()
		case ev := <-s.events:
			if n := s.takeDropped(); n > 0 {
				_, _ = w.Write(encode("dropped", map[string]int{"count": n}))
			}
			if _, err := w.Write(ev); err != nil {
				return
			}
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

// point is a port of a gear on a Rack, written gear.port as a wire names it,
// or rack/gear.port.
type point struct{ Rack, Gear, Port string }

// pointNames writes points as the request named them: gear.port when the
// request names one Rack (rack), rack/gear.port when it does not.
func pointNames(rack string, points []point) []string {
	out := make([]string, len(points))
	for i, p := range points {
		out[i] = p.Gear + "." + p.Port
		if rack == "" {
			out[i] = p.Rack + "/" + out[i]
		}
	}
	return out
}

// pointsOf reads the ports a request names, once each: gear.port on the Rack
// that rack names, or rack/gear.port on any Rack. It refuses a request with
// no port, too many ports, a port not written so, or a port written gear.port
// when no Rack is named.
func pointsOf(rack string, in []string) ([]point, error) {
	seen := map[point]struct{}{}
	var out []point
	for _, v := range in {
		on, gp := rack, v
		if r, rest, ok := strings.Cut(v, "/"); ok {
			on, gp = r, rest
		}
		gear, port, ok := strings.Cut(gp, ".")
		if !ok || on == "" || gear == "" || port == "" || strings.Contains(port, ".") || strings.Contains(gp, "/") {
			return nil, fmt.Errorf("name each port as gear.port with a rack, or as rack/gear.port, got %q", v)
		}
		p := point{on, gear, port}
		if _, dup := seen[p]; dup {
			continue
		}
		seen[p] = struct{}{}
		out = append(out, p)
	}
	switch {
	case len(out) == 0:
		return nil, errors.New("name at least one port, as gear.port with a rack, or as rack/gear.port")
	case len(out) > TrafficMaxPorts:
		return nil, fmt.Errorf("follow at most %d ports at once", TrafficMaxPorts)
	}
	return out, nil
}
