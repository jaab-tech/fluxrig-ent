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

package sim_load

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/google/uuid"
	"github.com/nats-io/nats.go"

	"github.com/jaab-tech/fluxrig/pkg/ctrl"

	"github.com/jaab-tech/fluxrig/pkg/fluxmsg"
	"github.com/jaab-tech/fluxrig/pkg/runstats"
	"github.com/jaab-tech/fluxrig/pkg/sdk"
)

// Gear is the sim_load orchestrator. It does not generate messages and does
// not know the wire protocol. It drives sim_source gears (which understand
// specs, macros, defaults and traffic mixes) and sim_responder gears (which
// answer) through the control plane, one command per target gear, across one
// or more racks. It emits audit-trail evidence events on its "out" port.
//
// sim_load is an active (source) gear: Process is a no-op. Load is driven
// entirely by control-plane commands (sim.start / sim.stop / sim.rate /
// sim.reset) addressed to this gear.
type Gear struct {
	ctx   sdk.GearContext
	log   *slog.Logger
	emit  func(*fluxmsg.FluxMsg)
	idGen sdk.IDGenerator
	cfg   *Config

	started      atomic.Bool
	startTime    time.Time
	mu           sync.Mutex
	commandsSent map[string]int // gear_name -> number of control commands published

	// hasControlPlane is set in Init. Without a control plane no target can
	// report its counters, so a stopped run closes without waiting for them.
	hasControlPlane bool
	// rack is the Rack this gear runs on; its evidence is published under it.
	rack string
	// reportSub receives the run reports of the targets.
	reportSub *nats.Subscription
	// runTimer stops the run when its duration passes. Nil without a duration.
	runTimer *time.Timer
	// done is closed by Stop, so a closing event still waiting for counters
	// gives up instead of outliving the gear.
	done     chan struct{}
	doneOnce sync.Once
	// current is the run the counters of each target are reported to. It is
	// replaced by the next sim.start, so a stopped run keeps collecting until
	// then.
	current *run
}

// Ensure interface compliance.
var _ sdk.NativeGear = (*Gear)(nil)

// New creates an unconfigured sim_load gear.
func New() *Gear {
	return &Gear{
		commandsSent: map[string]int{},
		done:         make(chan struct{}),
	}
}

func (g *Gear) Manifest() sdk.Manifest {
	return sdk.Manifest{
		Type:     "sim_load",
		Category: sdk.CategoryLogic,
		Status:   sdk.StatusExperimental,
		Summary:  "Load orchestrator: drives sim_source, sim_responder and observer gears through the control plane, and seals the evidence of each run in the audit trail.",
		DocSlug:  "sim_load",
		Ports: []sdk.Port{
			{Name: "out", Dir: sdk.PortOut, Role: "message", Summary: "Audit-trail evidence events (test.started / test.closing) emitted as JSON payloads."},
		},
		ConfigSchema: SchemaJSON(),
		BusNeeds:     busNeeds,
	}
}

// Init loads configuration and subscribes to the control plane
// (flux.ctrl.<gearName>) so an operator or Studio can start/stop/re-pace the
// load run.
func (g *Gear) Init(ctx sdk.GearContext) error {
	g.ctx = ctx
	g.log = ctx.Logger().With("type", "sim_load")
	g.idGen = ctx.IDGen()

	cfg, err := ParseConfig(ctx.Config())
	if err != nil {
		return fmt.Errorf("sim_load: invalid config: %w", err)
	}
	if err := cfg.Validate(); err != nil {
		return fmt.Errorf("sim_load: validation failed: %w", err)
	}
	g.cfg = cfg

	if rn, ok := ctx.(interface{ RackName() string }); ok {
		g.rack = rn.RackName()
	}

	// The reports of its runs arrive on flux.runstats.<gear>.<rack>: the Rack
	// in the subject is the one the bus let publish there, and recordReport
	// checks it against the Rack each target is declared on.
	var reportsReady bool
	if b := ctx.Bus(); b != nil {
		if nc, ok := b.Core().(*nats.Conn); ok && nc != nil {
			sub, err := nc.Subscribe(runstats.ReportPattern(ctx.GearName()), func(m *nats.Msg) {
				g.recordReport(m.Subject, m.Data)
			})
			if err != nil {
				g.log.Error("failed to subscribe to run reports", "error", err)
			} else {
				g.reportSub = sub
				reportsReady = true
			}
		}
	}

	// Subscribe to the control plane: flux.ctrl.<gearName> receives
	// sim.start / sim.stop / sim.rate / sim.reset from the operator or the
	// Studio.
	if cp, ok := g.ctx.ControlPlane().(ctrl.ControlPlane); ok && cp != nil {
		cmdChan, err := cp.Subscribe(g.ctx.GearName())
		if err != nil {
			g.log.Error("failed to subscribe to control plane", "error", err)
		} else {
			// A run is reported only when commands go out and reports come back.
			g.hasControlPlane = reportsReady
			go g.handleControlPlane(cmdChan)
		}
	}

	g.log.Info("initialized",
		"run_id", cfg.RunID,
		"targets", len(cfg.Targets),
		"test_cases", len(cfg.TestCases),
	)
	return nil
}

// Start prepares the gear. A load run does not begin until a sim.start
// command arrives on the control plane.
func (g *Gear) Start(_ context.Context, emit func(*fluxmsg.FluxMsg)) error {
	g.emit = emit
	g.log.Info("started", "running", g.started.Load())
	return nil
}

// handleControlPlane processes sim.start / sim.stop / sim.rate / sim.reset and
// translates them into commands for each configured target gear.
func (g *Gear) handleControlPlane(cmds <-chan ctrl.Command) {
	for cmd := range cmds {
		switch cmd.Cmd {
		case ctrl.CmdSimStart:
			g.startLoad(cmd.Args)
		case ctrl.CmdSimStop:
			g.stopLoad()
		case ctrl.CmdSimRate:
			g.setRate(cmd.Args)
		case ctrl.CmdSimReset:
			g.resetLoad()
		default:
			g.log.Debug("received unknown control command", "cmd", cmd.Cmd)
		}
	}
}

// newRunFor opens the run that a start asks for. The start may name the run
// and the test case to run, instead of the run id and the active test case of the
// configuration, and may say which scenario was active; Studio starts each
// run so. A name that cannot be used is refused, and the run does not start,
// rather than a run going under another name than the one asked.
func (g *Gear) newRunFor(args map[string]string) (*run, error) {
	id := g.cfg.RunID
	if v := args[runstats.RunKey]; v != "" {
		if strings.ContainsAny(v, ". *>\t\n") {
			return nil, fmt.Errorf("run_id %q must be one subject token: no dots, wildcards or spaces", v)
		}
		id = v
	}
	testCase := g.cfg.ActiveTestCase
	if v := args[runstats.TestCaseKey]; v != "" {
		if _, ok := g.cfg.TestCases[v]; !ok {
			return nil, fmt.Errorf("test_case %q is not defined", v)
		}
		testCase = v
	}
	r := newRun(id, g.cfg.Targets)
	r.testCase = testCase
	r.scenarioURN = args[runstats.ScenarioURNKey]
	r.scenarioHash = args[runstats.ScenarioHashKey]
	return r, nil
}

func (g *Gear) startLoad(args map[string]string) {
	g.mu.Lock()
	if g.started.Load() {
		g.mu.Unlock()
		g.log.Warn("load already running", "cmd", ctrl.CmdSimStart)
		return
	}
	r, err := g.newRunFor(args)
	if err != nil {
		g.mu.Unlock()
		g.log.Warn("refusing sim.start", "error", err)
		return
	}
	g.started.Store(true)
	g.startTime = time.Now()
	g.commandsSent = map[string]int{}
	g.current = r
	if d := time.Duration(g.cfg.Duration); d > 0 {
		g.runTimer = time.AfterFunc(d, g.stopLoad)
	}
	g.mu.Unlock()

	g.log.Info("load started", "cmd", ctrl.CmdSimStart, "run_id", r.id, "test_case", r.testCase, "targets", len(g.cfg.Targets))

	for _, t := range g.cfg.Targets {
		g.publishToTarget(t, ctrl.CmdSimStart, g.startArgsFor(t, r))
	}

	g.emitStartedEvent(r)
}

// startArgsFor builds the control-command arguments for one target. sim_source
// reads its spec, seed, rate, mix and defaults from its own scenario
// configuration; sim_load only overrides the seed and rate when provided, and
// records which test case template the target is running for the report and
// audit evidence.
func (g *Gear) startArgsFor(t Target, r *run) map[string]string {
	args := map[string]string{runstats.RunKey: r.id}
	// A target that wants the progress of the run is asked for it; a run that
	// does not ask never gets an interim report.
	if every := g.cfg.progressEvery(); every > 0 {
		args[runstats.ProgressKey] = every.String()
	}
	tc := g.cfg.testCaseIn(t, g.caseOf(r))
	if tc.Seed != 0 {
		args["seed"] = fmt.Sprintf("%d", tc.Seed)
	}
	rate := t.RateTPS
	if rate <= 0 {
		rate = tc.RateTPS
	}
	if rate > 0 {
		args["tps"] = fmt.Sprintf("%f", rate)
	}
	args["shape"] = "constant"
	if tc.Duration != "" {
		args["duration"] = tc.Duration
	}
	if tc.Warmup != "" {
		args["warmup"] = tc.Warmup
	}
	return args
}

func (g *Gear) stopLoad() {
	g.mu.Lock()
	if !g.started.Load() {
		g.mu.Unlock()
		return
	}
	g.started.Store(false)
	if g.runTimer != nil {
		g.runTimer.Stop()
		g.runTimer = nil
	}
	r := g.current
	g.mu.Unlock()

	g.log.Info("load stopped", "cmd", ctrl.CmdSimStop, "run_id", r.id)

	// The sources stop now. finishRun stops the observers and the responders
	// once the sources have reported and the run has drained.
	g.stopTargets(true)
	go g.finishRun(r)
}

// stopTargets sends sim.stop to the source targets, or to every other target.
func (g *Gear) stopTargets(sources bool) {
	for _, t := range g.cfg.Targets {
		if (t.Kind == "source") == sources {
			g.publishToTarget(t, ctrl.CmdSimStop, nil)
		}
	}
}

func (g *Gear) setRate(args map[string]string) {
	tps := 0.0
	if v, ok := args["tps"]; ok {
		if _, err := fmt.Sscanf(v, "%f", &tps); err != nil {
			tps = 0.0
		}
	}

	g.mu.Lock()
	targets := append([]Target(nil), g.cfg.Targets...)
	g.mu.Unlock()

	for _, t := range targets {
		if t.Kind != "source" {
			continue
		}
		rate := tps
		if rate <= 0 {
			tc := g.cfg.testCaseFor(t)
			rate = tc.RateTPS
		}
		cmdArgs := map[string]string{"tps": fmt.Sprintf("%f", rate), "shape": "constant"}
		g.publishToTarget(t, ctrl.CmdSimRate, cmdArgs)
	}

	g.log.Info("load rate updated", "cmd", ctrl.CmdSimRate, "tps", tps, "targets", len(targets))
}

func (g *Gear) resetLoad() {
	g.mu.Lock()
	targets := append([]Target(nil), g.cfg.Targets...)
	g.started.Store(false)
	g.commandsSent = map[string]int{}
	g.mu.Unlock()

	for _, t := range targets {
		g.publishToTarget(t, ctrl.CmdSimReset, nil)
	}

	g.log.Info("load reset", "cmd", ctrl.CmdSimReset)
}

// publishToTarget publishes one control command to one target gear through the
// control plane (flux.ctrl.<gearName>).
func (g *Gear) publishToTarget(t Target, cmdStr string, args map[string]string) {
	if g.ctx == nil {
		return
	}
	cp, ok := g.ctx.ControlPlane().(ctrl.ControlPlane)
	if !ok || cp == nil {
		g.log.Warn("control plane not available", "target", t.GearName, "cmd", cmdStr, "rack", t.Rack)
		return
	}

	cmd := ctrl.Command{
		Cmd:  cmdStr,
		Args: args,
		Src:  g.ctx.GearName(),
	}
	if err := cp.Publish(t.GearName, cmd); err != nil {
		g.log.Warn("failed to publish control command", "target", t.GearName, "cmd", cmdStr, "rack", t.Rack, "error", err)
		return
	}

	g.mu.Lock()
	g.commandsSent[t.GearName]++
	g.mu.Unlock()

	g.log.Debug("published control command", "target", t.GearName, "cmd", cmdStr, "rack", t.Rack)
}

// Process is a no-op: sim_load is an orchestrator, not a message filter.
func (g *Gear) Process(_ context.Context, _ *fluxmsg.FluxMsg) (*fluxmsg.FluxMsg, error) {
	return nil, nil
}

// Drain stops an in-flight run cleanly.
func (g *Gear) Drain(ctx context.Context) error {
	if g.started.Load() {
		g.stopLoad()
	}
	return nil
}

// Stop cleans up. A running test is stopped first.
func (g *Gear) Stop() error {
	if g.started.Load() {
		g.stopLoad()
	}
	if g.done != nil {
		g.doneOnce.Do(func() { close(g.done) })
	}
	if g.reportSub != nil {
		_ = g.reportSub.Unsubscribe()
	}
	return nil
}

func (g *Gear) emitStartedEvent(r *run) {
	evt := AuditEvent{
		Type:         "test.started",
		RunID:        r.id,
		Timestamp:    time.Now().UnixNano(),
		TestCase:     g.caseOf(r),
		ScenarioURN:  r.scenarioURN,
		ScenarioHash: r.scenarioHash,
		Targets:      len(g.cfg.Targets),
		Duration:     time.Duration(g.cfg.Duration).String(),
	}
	g.emitAuditEvent(evt, evt.Type, evt.RunID)
}

func (g *Gear) emitAuditEvent(evt any, typ, runID string) {
	b, err := json.Marshal(evt)
	if err != nil {
		g.log.Error("failed to marshal audit event", "error", err)
		return
	}
	msg := fluxmsg.New()
	if g.idGen != nil {
		if uid, err := g.idGen.NextFluxID(); err == nil {
			msg.FluxID = uid
		}
	}
	if msg.FluxID == uuid.Nil {
		// The trail deduplicates by this id, so every event needs its own.
		msg.FluxID = uuid.New()
	}
	msg.TSInit = time.Now().UnixNano()
	msg.RawPayload = b
	msg.Metadata = map[string]string{
		"flux.source":     "sim_load",
		"sim.load.audit":  "true",
		"sim.load.type":   typ,
		"sim.load.run_id": runID,
	}
	g.recordEvidence(b, msg.FluxID, runID)
	if g.emit != nil {
		g.emit(msg)
	}
}

// recordEvidence publishes one evidence event on the run's subject in the
// Mixer's audit trail, <record_subject>.<run_id>, where the Mixer seals it.
// The event is one JSON object, the shape the trail keeps. A failed publish is
// logged as an error: the run then has no sealed evidence of this event.
func (g *Gear) recordEvidence(body []byte, id uuid.UUID, runID string) {
	if g.cfg == nil || g.cfg.RecordSubject == RecordSubjectNone || g.ctx == nil {
		return
	}
	b := g.ctx.Bus()
	if b == nil {
		g.log.Warn("no bus to publish evidence on", "run_id", runID)
		return
	}
	if g.rack == "" {
		g.log.Error("no Rack name to publish evidence under", "run_id", runID)
		return
	}
	subject := g.cfg.RecordSubject + "." + fluxmsg.SubjectToken(g.rack) + "." + runID
	ctx, cancel := context.WithTimeout(context.Background(), time.Duration(g.cfg.RecordTimeout))
	defer cancel()
	if err := b.PublishRaw(ctx, subject, body, id); err != nil {
		g.log.Error("evidence not written to the audit trail", "subject", subject, "error", err)
	}
}

// SchemaJSON returns the JSON Schema (draft-07) for the sim_load config.
func SchemaJSON() string {
	return `{
  "$schema": "http://json-schema.org/draft-07/schema#",
  "title": "sim_load Configuration",
  "type": "object",
  "required": ["run_id", "targets"],
  "properties": {
    "run_id": {"type": "string", "description": "Run identifier for audit-trail evidence and reports"},
    "duration": {"type": "string", "description": "Ends the run when it passes, as sim.stop does. Empty: the run lasts until sim.stop"},
    "stats_timeout": {"type": "string", "default": "15s", "description": "How long each phase of a stopping run waits for its targets to report before the run closes as incomplete"},
    "drain": {"type": "string", "default": "1s", "description": "How long a run waits after its sources stop, for requests in transit and their replies, before the observers and responders stop"},
    "record_subject": {"type": "string", "default": "flux.record.test", "description": "Prefix of the evidence subject in the audit trail: <prefix>.<rack>.<run_id>. none publishes nothing"},
    "record_timeout": {"type": "string", "default": "5s", "description": "Bounds one publish of evidence to the trail"},
    "progress_interval": {"type": "string", "default": "1s", "description": "How often the targets report a run that is still going, so that it can be followed. A duration of at least 100ms, or none to turn it off"},
    "active_test_case": {"type": "string", "description": "Default test case applied to targets without one"},
    "test_cases": {
      "type": "object",
      "description": "Named load profiles (spec, seed, rate, mix, defaults, templates)",
      "additionalProperties": {
        "type": "object",
        "properties": {
          "spec": {"type": "string", "description": "Spec store reference, e.g. iso8583-v87-ascii:v3.1.2"},
          "seed": {"type": "integer", "description": "Deterministic generation seed"},
          "duration": {"type": "string"},
          "warmup": {"type": "string"},
          "rate_tps": {"type": "number"},
          "mix": {
            "type": "array",
            "items": {"type": "object", "required": ["use", "weight"], "properties": {"use": {"type": "string"}, "weight": {"type": "integer"}}}
          },
          "defaults": {"type": "object", "additionalProperties": {"type": "string"}},
          "templates": {"type": "object", "additionalProperties": {"type": "object", "additionalProperties": {"type": "string"}}},
          "criteria": {
            "type": "object",
            "description": "Thresholds a run of this test case must meet to pass. A run is judged by the active test case's criteria.",
            "additionalProperties": false,
            "properties": {
              "max_error_rate": {"type": "number", "minimum": 0, "maximum": 1, "description": "Most (expired + unmatched + errors) / observed"},
              "min_matched_rate": {"type": "number", "minimum": 0, "maximum": 1, "description": "Least matched / observed"},
              "max_p99_ms": {"type": "number", "exclusiveMinimum": 0, "description": "Most round-trip p99, in milliseconds (an upper bound at most 25% above the true value)"},
              "min_tps_ratio": {"type": "number", "exclusiveMinimum": 0, "description": "Least sent TPS over the requested rate of the sources"},
              "allowed_codes": {"type": "array", "items": {"type": "string"}, "description": "Result codes a reply may carry"}
            }
          }
        }
      }
    },
    "targets": {
      "type": "array",
      "description": "Gear instances to drive, one per entry",
      "items": {
        "type": "object",
        "required": ["name", "gear_name", "kind"],
        "properties": {
          "name": {"type": "string"},
          "gear_name": {"type": "string", "description": "sim_source or sim_responder gear instance name"},
          "rack": {"type": "string", "description": "Rack the gear belongs to (informational)"},
          "kind": {"type": "string", "enum": ["source", "responder", "observer"]},
          "test_case": {"type": "string", "description": "Name of a test case in test_cases"},
          "rate_tps": {"type": "number", "description": "Rate override for this target only"}
        }
      }
    }
  }
}`
}

// busNeeds declares what a sim_load gear does on the bus, so the NATS user of
// its Rack gets exactly that: commands to its targets, the reports of its runs,
// and its evidence under its own Rack's name.
func busNeeds(raw map[string]any) []sdk.BusNeed {
	cfg, err := ParseConfig(raw)
	if err != nil {
		return nil
	}
	cfg.ApplyDefaults()
	need := sdk.BusNeed{Kind: sdk.BusRunControl}
	for _, t := range cfg.Targets {
		need.Targets = append(need.Targets, t.GearName)
	}
	if cfg.RecordSubject != RecordSubjectNone {
		need.Subject = cfg.RecordSubject
	}
	return []sdk.BusNeed{need}
}
