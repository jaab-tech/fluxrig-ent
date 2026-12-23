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

package sim_responder

import (
	"context"
	"fmt"
	"log/slog"
	"sync"
	"time"

	"github.com/jaab-tech/fluxrig/pkg/bus"
	"github.com/nats-io/nats.go"

	"github.com/jaab-tech/fluxrig/pkg/ctrl"

	"github.com/jaab-tech/fluxrig/pkg/fluxmsg"
	"github.com/jaab-tech/fluxrig/pkg/gears/native/iso8583/codec/sdl"
	"github.com/jaab-tech/fluxrig/pkg/manager"
	"github.com/jaab-tech/fluxrig/pkg/runstats"
	"github.com/jaab-tech/fluxrig/pkg/sdk"
)

// Gear implements the NativeGear and PortedGear interfaces for the sim_responder gear.
//
// It is a pure logic gear: a decoded request arrives on the "in" port (from
// an io gear through a codec gear), the responder applies defaults and rules,
// and the fields-only response leaves on the "out" port for the downstream
// codec to pack. The gear never touches the wire — no listener, no framing,
// no packing. Transport (TCP/mTLS, framing, connection routing) is the io
// gear's job; bytes are the codec gear's job.
type Gear struct {
	logger *slog.Logger
	name   string
	emit   func(*fluxmsg.FluxMsg)

	cfg       Config
	spec      *sdl.Spec
	meta      *sdl.FieldMeta
	responder *Responder

	mu         sync.Mutex
	running    bool
	paused     bool
	stopCh     chan struct{}
	ctrlCh     <-chan ctrl.Command
	ctrlCancel context.CancelFunc

	idgen sdk.IDGenerator
	bus   bus.Bus
	mgr   manager.Manager
	cp    ctrl.ControlPlane
	// reports is where run reports go, and rack the Rack this gear runs on:
	// the report subject names it, and the bus's permissions vouch for it.
	reports runstats.Publisher
	// runSeq counts the runs, so an interim report knows the run it belongs to
	// is still the one going. stopProgress ends the interim reports of that run.
	runSeq       uint64
	stopProgress func()
	rack         string
	// counts is the run tally, guarded by mu, reported on sim.stop.
	counts runstats.Report

	// slots holds one token for each response waiting for its delay, and
	// bounds them to the configured concurrency. waiting counts those
	// responses, so Drain and Stop can wait for them. quit, closed by Stop,
	// ends their waits. draining is set by Drain: no new request is answered.
	slots    chan struct{}
	waiting  sync.WaitGroup
	quit     chan struct{}
	draining bool
}

// Init loads configuration and prepares the gear.
func (g *Gear) Init(ctx sdk.GearContext) error {
	g.name = ctx.GearName()
	if rn, ok := ctx.(interface{ RackName() string }); ok {
		g.rack = rn.RackName()
	}
	if b := ctx.Bus(); b != nil {
		if nc, ok := b.Core().(*nats.Conn); ok && nc != nil {
			g.reports = nc
		}
	}
	g.logger = ctx.Logger().With("type", "sim_responder")
	g.idgen = ctx.IDGen()
	g.bus = ctx.Bus()
	g.mgr = ctx.Manager()
	if cp, ok := ctx.ControlPlane().(ctrl.ControlPlane); ok {
		g.cp = cp
	}

	config := ctx.Config()

	// Parse configuration
	g.cfg = DefaultConfig()
	if spec, ok := config["spec"].(string); ok {
		g.cfg.Spec = spec
	}
	if trigger, ok := config["trigger"].(string); ok {
		g.cfg.Trigger = trigger
	}
	if delay, ok := config["delay"].(string); ok {
		g.cfg.Delay = delay
	}
	if jitter, ok := config["delay_jitter"].(string); ok {
		g.cfg.DelayJitter = jitter
	}
	if n, ok := intOf(config["concurrency"]); ok {
		g.cfg.Concurrency = n
	}
	if tz, ok := config["timezone"].(string); ok {
		g.cfg.Timezone = tz
	}
	// Seed accepts any YAML/JSON number shape (int from YAML maps, float64
	// from JSON), the same as sim_source.Config.Seed: a bare .(float64)
	// assertion would silently drop an integer seed from a YAML scenario.
	if seed, ok := config["seed"].(float64); ok {
		g.cfg.Seed = int64(seed)
	} else if seed, ok := config["seed"].(int64); ok {
		g.cfg.Seed = seed
	} else if seed, ok := config["seed"].(int); ok {
		g.cfg.Seed = int64(seed)
	}
	if det, ok := config["deterministic_clock"].(bool); ok {
		g.cfg.DeterministicClock = det
	}

	// YAML maps with numeric keys (e.g. ISO field numbers like
	// `39: "00"`) decode as map[any]any, not map[string]any: a bare
	// assertion silently drops the whole map. Normalize both shapes.
	stringMap := func(v any) map[string]string {
		out := make(map[string]string)
		switch m := v.(type) {
		case map[string]any:
			for k, val := range m {
				out[k] = fmt.Sprintf("%v", val)
			}
		case map[any]any:
			for k, val := range m {
				out[fmt.Sprintf("%v", k)] = fmt.Sprintf("%v", val)
			}
		}
		return out
	}

	// Parse default
	if defaultMap := stringMap(config["default"]); len(defaultMap) > 0 {
		g.cfg.Default = defaultMap
	}

	// Parse rules
	_, g.cfg.RulesWritten = config["rules"]
	if rulesList, ok := config["rules"].([]any); ok {
		g.cfg.Rules = nil
		for i, r := range rulesList {
			rm, ok := r.(map[string]any)
			if !ok {
				return fmt.Errorf("rule %d: expected a map with name, when and set", i+1)
			}
			rule := ResponderRule{}
			if name, ok := rm["name"].(string); ok {
				rule.Name = name
			}
			if when, ok := rm["when"].(string); ok {
				rule.When = when
			}
			if setMap := stringMap(rm["set"]); len(setMap) > 0 {
				rule.Set = setMap
			}
			if delay, ok := rm["delay"].(string); ok {
				rule.Delay = delay
			}
			// An incomplete rule is kept and reported by Validate, not dropped.
			g.cfg.Rules = append(g.cfg.Rules, rule)
		}
	}

	// Validate required fields
	if g.cfg.Spec == "" {
		return fmt.Errorf("missing 'spec' in configuration")
	}
	if g.cfg.Trigger != "on_load" && g.cfg.Trigger != "on_control" {
		return fmt.Errorf("unknown trigger %q; use on_load or on_control", g.cfg.Trigger)
	}
	// A gear that waits for sim.start answers nothing until it arrives, and that includes
	// the requests that reach it before Start has run.
	g.paused = g.cfg.Trigger == "on_control"

	// Load spec
	if err := g.loadSpec(ctx); err != nil {
		return fmt.Errorf("failed to load spec %q: %w", g.cfg.Spec, err)
	}

	// Build responder
	g.responder = NewResponder(g.spec, g.meta, g.cfg, g.idgen)
	g.responder.SetLogger(g.logger)
	if err := g.responder.Validate(); err != nil {
		return fmt.Errorf("invalid configuration: %w", err)
	}

	g.logger.Info("Initialized sim_responder",
		"spec", g.cfg.Spec,
		"spec_id", g.meta.SpecID,
		"spec_version", g.meta.SpecVersion,
		"trigger", g.cfg.Trigger,
		"delay", g.cfg.Delay,
		"delay_jitter", g.cfg.DelayJitter,
		"concurrency", g.concurrency(),
		"rules", len(g.cfg.Rules),
		"default", fmt.Sprintf("%v", g.cfg.Default),
	)

	return nil
}

// Start begins the active lifecycle of the Gear.
func (g *Gear) Start(ctx context.Context, emit func(*fluxmsg.FluxMsg)) error {
	g.mu.Lock()
	g.emit = emit
	g.stopCh = make(chan struct{})
	g.quit = make(chan struct{})
	g.slots = make(chan struct{}, g.concurrency())
	g.draining = false
	g.running = true
	g.mu.Unlock()

	g.logger.Info("Starting sim_responder",
		"flux.type", "GEAR",
		"flux.name", g.name,
		"type", "sim_responder",
	)

	// Subscribe to the control plane: sim.start/sim.stop pause and resume
	// processing, sim.reset clears the macro sequence counters. Always
	// subscribed — control works regardless of trigger.
	if cp, ok := g.getControlPlane(); ok {
		ch, err := cp.Subscribe(g.name)
		if err != nil {
			// A gear that waits for sim.start and cannot hear it would sit paused for
			// good with nothing but a log line to say so.
			if g.cfg.Trigger == "on_control" {
				return fmt.Errorf("subscribe to the control plane: %w", err)
			}
			g.logger.Error("Failed to subscribe to control plane", "error", err)
		} else {
			g.ctrlCh = ch
			g.logger.Info("Subscribed to control plane")
		}
	}
	// The paused state was set by Init, before any request or command could arrive,
	// and this loop starts after it.
	go g.controlLoop(ctx)

	return nil
}

// ProcessPort handles a message that arrived on the named input port.
// Implements PortedGear interface: decoded request in, fields-only
// response out (the downstream codec packs the bytes).
func (g *Gear) ProcessPort(ctx context.Context, port string, msg *fluxmsg.FluxMsg) error {
	if port != "in" {
		g.logger.Warn("Received message on unexpected port", "port", port)
		return nil
	}

	g.mu.Lock()
	paused := g.paused || g.draining
	emit, slots, quit := g.emit, g.slots, g.quit
	g.counts.Received++
	if paused {
		g.counts.Dropped++
	}
	g.mu.Unlock()
	if paused {
		// Paused via sim.stop or trigger=on_control before sim.start, or
		// draining. Drop rather than block: stalling here would stall the
		// pipeline.
		g.logger.Debug("Dropping request while paused", "flux.id", msg.FluxID.String())
		return nil
	}

	resp, delay, err := g.responder.Prepare(msg)
	if err != nil {
		g.logger.Error("Failed to process request", "error", err)
		g.countError()
		return err
	}
	if resp == nil {
		return nil
	}
	if emit == nil || slots == nil {
		// The gear is not started: there is nowhere to send the response.
		g.logger.Warn("Dropping a response: the gear is not started", "flux.id", msg.FluxID.String())
		return nil
	}
	if delay <= 0 {
		g.answer(emit, resp, msg)
		return nil
	}

	// Each response waits for its delay on its own, so a request does not
	// wait for the delay of the one before it. When every slot is taken, the
	// request waits here for a free one.
	select {
	case slots <- struct{}{}:
	case <-quit:
		return nil
	case <-ctx.Done():
		g.countDropped()
		return fmt.Errorf("sim_responder: wait for a free slot: %w", ctx.Err())
	}
	g.mu.Lock()
	if g.draining || closed(quit) {
		g.mu.Unlock()
		<-slots
		return nil
	}
	g.waiting.Add(1)
	g.mu.Unlock()
	go g.answerAfter(delay, emit, resp, msg, slots, quit)
	return nil
}

// answerAfter sends a response once its delay has passed, unless the gear
// stops first.
func (g *Gear) answerAfter(delay time.Duration, emit func(*fluxmsg.FluxMsg), resp, req *fluxmsg.FluxMsg, slots, quit chan struct{}) {
	defer g.waiting.Done()
	defer func() { <-slots }()
	timer := time.NewTimer(delay)
	defer timer.Stop()
	select {
	case <-timer.C:
	case <-quit:
		return
	}
	if closed(quit) {
		return
	}
	g.answer(emit, resp, req)
}

// answer counts a response and sends it on the out port.
func (g *Gear) answer(emit func(*fluxmsg.FluxMsg), resp, req *fluxmsg.FluxMsg) {
	g.countAnswered(responseCode(resp), serviceTime(req))
	emit(resp)
}

// concurrency is how many responses can wait at the same time.
func (g *Gear) concurrency() int {
	if g.cfg.Concurrency > 0 {
		return g.cfg.Concurrency
	}
	return DefaultConcurrency
}

// closed reports whether ch is closed. A nil channel is open.
func closed(ch chan struct{}) bool {
	if ch == nil {
		return false
	}
	select {
	case <-ch:
		return true
	default:
		return false
	}
}

// intOf reads an integer from any YAML or JSON number shape.
func intOf(v any) (int, bool) {
	switch n := v.(type) {
	case int:
		return n, true
	case int64:
		return int(n), true
	case uint64:
		return int(n), true
	case float64:
		return int(n), true
	}
	return 0, false
}

// Process handles an incoming message (Filter Mode).
// Not used for PortedGear but required by NativeGear interface.
func (g *Gear) Process(ctx context.Context, msg *fluxmsg.FluxMsg) (*fluxmsg.FluxMsg, error) {
	return msg, nil
}

// Drain stops answering new requests and waits for the responses still
// waiting for their delay, or for ctx to end.
func (g *Gear) Drain(ctx context.Context) error {
	g.mu.Lock()
	if g.ctrlCancel != nil {
		g.ctrlCancel()
	}
	g.closeStopLocked()
	g.running = false
	g.draining = true
	g.mu.Unlock()

	done := make(chan struct{})
	go func() {
		g.waiting.Wait()
		close(done)
	}()
	select {
	case <-done:
	case <-ctx.Done():
		return fmt.Errorf("sim_responder: drain: responses still waiting: %w", ctx.Err())
	}
	g.logger.Info("Drained sim_responder")
	return nil
}

// closeStopLocked ends the control loop. It is safe to call more than once and before
// Start: the runtime stops the gears that were never started when another gear fails to
// start. The caller holds mu.
func (g *Gear) closeStopLocked() {
	if g.stopCh == nil {
		return
	}
	select {
	case <-g.stopCh:
	default:
		close(g.stopCh)
	}
}

// Stop ends the waits of the responses not yet sent, which are dropped. No
// response is sent after Stop returns.
func (g *Gear) Stop() error {
	g.mu.Lock()
	if g.ctrlCancel != nil {
		g.ctrlCancel()
	}
	g.closeStopLocked()
	if g.quit != nil && !closed(g.quit) {
		close(g.quit)
	}
	g.running = false
	g.mu.Unlock()

	g.waiting.Wait()
	g.logger.Info("Stopped sim_responder")
	return nil
}

// loadSpec loads the spec using sdl.LoadSpecContent (like codec gear)
func (g *Gear) loadSpec(ctx sdk.GearContext) error {
	content, err := g.readSpecContent(ctx)
	if err != nil {
		return err
	}

	// Use sdl.LoadSpecContent for the field metadata (aliases, secure IDs).
	// The moov wire spec is not needed: decoding and packing are the codec
	// gear's job, this gear only works the decoded fields.
	_, meta, err := sdl.LoadSpecContent(content, "")
	if err != nil {
		return fmt.Errorf("failed to load spec content: %w", err)
	}
	g.meta = meta

	// Parse semantic layer for simulation
	spec, err := sdl.ParseSemantic(content)
	if err != nil {
		return fmt.Errorf("failed to parse semantic layer: %w", err)
	}
	g.spec = spec

	return nil
}

// readSpecContent loads the spec from the store. The spec is a store reference such as
// iso8583-v87-ascii:v3.1.2: reading one from a file path is not supported, and the error
// says why the store did not give it, not only that a file cannot be read.
func (g *Gear) readSpecContent(ctx sdk.GearContext) ([]byte, error) {
	if g.mgr == nil {
		return nil, fmt.Errorf("no spec store is available to load %q", g.cfg.Spec)
	}
	content, err := g.mgr.Load(ctx.Context(), g.cfg.Spec)
	if err != nil {
		return nil, fmt.Errorf("the spec must be a store reference (name:version), a file path is not supported: %w", err)
	}
	return content, nil
}

// extractFieldMeta is kept for compatibility but loadSpec now uses sdl.LoadSpecContent
func (g *Gear) extractFieldMeta(content []byte) (*sdl.FieldMeta, error) {
	spec, err := sdl.ParseSemantic(content)
	if err != nil {
		return nil, err
	}

	protocol := "iso8583"

	meta := &sdl.FieldMeta{
		SpecID:      spec.ID,
		SpecVersion: spec.Version,
		Protocol:    protocol,
		Aliases:     make(map[int]string),
		SubAliases:  make(map[int]map[string]string),
		IDByAlias:   make(map[string]int),
		SecureIDs:   make(map[int]bool),
	}

	for id, f := range spec.Fields {
		if f.Alias != "" {
			meta.Aliases[id] = f.Alias
			meta.IDByAlias[f.Alias] = id
		}
		if f.LogMask != nil && *f.LogMask {
			meta.SecureIDs[id] = true
		} else if isSensitive(f.Sensitivity) {
			meta.SecureIDs[id] = true
		}
		if len(f.Subfields.Parts) > 0 {
			subs := make(map[string]string)
			for i, sf := range f.Subfields.Parts {
				if sf.Name != "" {
					key := sf.Tag
					if key == "" {
						key = fmt.Sprint(i + 1)
					}
					subs[key] = sf.Name
				}
			}
			if len(subs) > 0 {
				meta.SubAliases[id] = subs
			}
		}
	}

	return meta, nil
}

func (g *Gear) getControlPlane() (ctrl.ControlPlane, bool) {
	if g.cp == nil {
		return nil, false
	}
	return g.cp, true
}

func (g *Gear) handleControlCommand(cmd ctrl.Command) {
	// What has to wait for the lock to be free runs after it: stopping the
	// interim reports waits for the one that may be reading the counts.
	var after []func()
	defer func() {
		for _, f := range after {
			f()
		}
	}()
	g.mu.Lock()
	defer g.mu.Unlock()
	switch cmd.Cmd {
	case ctrl.CmdSimStart:
		g.logger.Info("Received sim.start command, resuming")
		if stop := g.takeProgressLocked(); stop != nil {
			after = append(after, stop)
		}
		// Every sim.start opens a run, also on a responder already answering
		// (trigger on_load): the run controller names the run it reports to.
		g.counts = newCounts(g.name, cmd.Args[runstats.RunKey])
		g.paused = false
		g.running = true
		g.runSeq++
		g.startProgressLocked(cmd)
	case ctrl.CmdSimStop:
		g.logger.Info("Received sim.stop command, pausing")
		g.paused = true
		g.running = false
		g.runSeq++
		if stop := g.takeProgressLocked(); stop != nil {
			after = append(after, stop)
		}
		// The run ends here: the snapshot is taken under the lock, so a request
		// that is handled after this point is not part of the run.
		snap := g.snapshotLocked()
		// What can be decided now is decided here, so a report that cannot go
		// out is logged before the command returns, not by a goroutine later.
		switch {
		case cmd.Src == "":
		case g.reports == nil || g.rack == "":
			g.logger.Warn("No bus connection or Rack name; the run report is not sent", "controller", cmd.Src)
		default:
			go g.sendStats(cmd.Src, snap)
		}
	case ctrl.CmdSimReset:
		g.logger.Info("Received sim.reset command, clearing sequence counters")
		g.responder.ResetCounters()
	case ctrl.CmdSimRate:
		g.logger.Debug("sim.rate ignored: responder has no traffic generator")
	}
}

func (g *Gear) controlLoop(ctx context.Context) {
	if g.ctrlCh == nil {
		return
	}
	for {
		select {
		case <-ctx.Done():
			return
		case <-g.stopCh:
			return
		case cmd := <-g.ctrlCh:
			g.handleControlCommand(cmd)
		}
	}
}

// isSensitive reports whether a PCI classification implies the value must never
// reach a log or an analytics store in the clear.
func isSensitive(class string) bool {
	switch class {
	case "pan", "chd", "sad", "pii":
		return true
	default:
		return false
	}
}

// compile-time checks
var _ sdk.NativeGear = (*Gear)(nil)
var _ sdk.Manifested = (*Gear)(nil)
var _ sdk.PortedGear = (*Gear)(nil)

// newCounts starts a run's tally for the named responder.
func newCounts(name, runID string) runstats.Report {
	return runstats.Report{
		Gear:      name,
		Role:      runstats.RoleResponder,
		Protocol:  "iso8583",
		RunID:     runID,
		StartedAt: time.Now().UnixNano(),
		Codes:     map[string]uint64{},
		Latency:   &runstats.Histogram{},
	}
}

// serviceTime is how long the request has been in the Mixer's hands, measured
// from the moment the io gear received it. Zero when the request carries no
// receipt time.
func serviceTime(req *fluxmsg.FluxMsg) time.Duration {
	if req.TSInit == 0 {
		return 0
	}
	return time.Since(time.Unix(0, req.TSInit))
}

// responseCode reads the response code (DE 39) of an answer, or "" when the
// answer carries none.
func responseCode(resp *fluxmsg.FluxMsg) string {
	v, ok := resp.Get("iso8583.field.39")
	if !ok {
		return ""
	}
	code, _ := v.(string)
	return code
}

func (g *Gear) countDropped() {
	g.mu.Lock()
	g.counts.Dropped++
	g.mu.Unlock()
}

func (g *Gear) countError() {
	g.mu.Lock()
	g.counts.Errors++
	g.mu.Unlock()
}

func (g *Gear) countAnswered(code string, latency time.Duration) {
	g.mu.Lock()
	g.counts.Answered++
	if code != "" {
		if g.counts.Codes == nil {
			g.counts.Codes = map[string]uint64{}
		}
		g.counts.Codes[code]++
	}
	if latency > 0 {
		if g.counts.Latency == nil {
			g.counts.Latency = &runstats.Histogram{}
		}
		g.counts.Latency.Observe(latency)
	}
	g.mu.Unlock()
}

// takeProgressLocked hands back the function that ends the interim reports of
// the run that was going, or nil. The caller holds mu and calls it after
// releasing it.
func (g *Gear) takeProgressLocked() func() {
	stop := g.stopProgress
	g.stopProgress = nil
	return stop
}

// startProgressLocked sends the tally of the run so far to the controller every
// interval, when the start asked for progress. The caller holds mu. An interim
// report of a run that has ended, or been replaced, is not sent.
func (g *Gear) startProgressLocked(cmd ctrl.Command) {
	every := runstats.ProgressEvery(cmd.Args)
	if every <= 0 || cmd.Src == "" || g.reports == nil || g.rack == "" {
		return
	}
	seq, to := g.runSeq, cmd.Src
	g.stopProgress = runstats.Every(every, func() {
		g.mu.Lock()
		if g.runSeq != seq || !g.running {
			g.mu.Unlock()
			return
		}
		snap := g.snapshotLocked()
		g.mu.Unlock()
		snap.Interim = true
		if err := runstats.Send(g.reports, to, g.rack, snap); err != nil {
			g.logger.Warn("Cannot send an interim run report", "controller", to, "error", err)
		}
	})
}

// snapshotLocked copies the run tally. The caller holds mu.
func (g *Gear) snapshotLocked() runstats.Report {
	c := g.counts
	c.StoppedAt = time.Now().UnixNano()
	c.Codes = make(map[string]uint64, len(g.counts.Codes))
	for code, n := range g.counts.Codes {
		c.Codes[code] = n
	}
	if g.counts.Latency != nil {
		h := *g.counts.Latency
		c.Latency = &h
	}
	return c
}

// sendStats sends a run tally to the gear that stopped the run. An empty
// destination means nobody asked for the counters.
func (g *Gear) sendStats(to string, snap runstats.Report) {
	if to == "" {
		return
	}
	if g.reports == nil || g.rack == "" {
		g.logger.Warn("No bus connection or Rack name; the run report is not sent", "controller", to)
		return
	}
	if err := runstats.Send(g.reports, to, g.rack, snap); err != nil {
		g.logger.Warn("Cannot send the run report", "controller", to, "error", err)
	}
}
