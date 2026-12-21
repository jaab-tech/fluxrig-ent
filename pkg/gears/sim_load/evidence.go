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
	"fmt"
	"sync"
	"time"

	"github.com/jaab-tech/fluxrig/pkg/fluxmsg"
	"github.com/jaab-tech/fluxrig/pkg/runstats"
)

// Verdicts of a run. A run never reads as passed without a criterion that
// passed it.
const (
	// VerdictNotEvaluated: the active test case has no criteria.
	VerdictNotEvaluated = "not_evaluated"
	// VerdictPass: every criterion was measured and met.
	VerdictPass = "pass"
	// VerdictFail: every criterion was measured and at least one was not met.
	VerdictFail = "fail"
	// VerdictInconclusive: a target did not report, or a criterion could not be
	// measured. There is not enough to judge the system under test.
	VerdictInconclusive = "inconclusive"
)

// Results of one criterion.
const (
	CriterionPass          = "pass"
	CriterionFail          = "fail"
	CriterionNotMeasurable = "not_measurable"
)

// CriterionResult is one criterion as the run was judged by it: the threshold,
// what was measured, and the result. A third party reads why a run passed or
// failed, not only that it did.
type CriterionResult struct {
	Name      string `json:"name"`
	Threshold any    `json:"threshold"`
	Measured  any    `json:"measured,omitempty"`
	Result    string `json:"result"`
	Note      string `json:"note,omitempty"`
}

// Status of a closing event: how complete the counters behind it are.
const (
	StatusComplete       = "complete"         // every target reported
	StatusIncomplete     = "incomplete"       // the stats timeout passed first; Missing names the gaps
	StatusNoControlPlane = "no_control_plane" // no channel to receive counters on
	StatusGearStopped    = "gear_stopped"     // the gear stopped before every target reported
)

// ClosingEvent is the audit evidence written when a run stops. It carries what
// the targets counted, so the trail holds the numbers behind the run, not only
// its start and end.
type ClosingEvent struct {
	Type      string `json:"type"`
	RunID     string `json:"run_id"`
	Timestamp int64  `json:"timestamp"`
	// TestCase is the test case the run ran, which judged it. ScenarioURN and
	// ScenarioHash name the scenario that was active when it started, as
	// name:tag and as the hash of its bytes, so a verdict names what produced
	// it. They are empty when the Mixer did not say.
	TestCase     string `json:"test_case,omitempty"`
	ScenarioURN  string `json:"scenario_urn,omitempty"`
	ScenarioHash string `json:"scenario_hash,omitempty"`
	Verdict      string `json:"verdict"`
	Status       string `json:"status"`
	Targets      int    `json:"targets"`
	Duration     string `json:"duration"`
	// The counts are scoped by role, because two targets can see the same
	// message: an observer and a responder both see every request. Sent comes
	// from the sources, Received and Answered from the responders, Observed
	// and the pairing counts from the observers. Dropped and Errors are each
	// target's own, summed.
	Sent     uint64 `json:"sent"`
	Received uint64 `json:"received"`
	Answered uint64 `json:"answered"`
	Observed uint64 `json:"observed"`
	Dropped  uint64 `json:"dropped"`
	Errors   uint64 `json:"errors"`
	// Codes are the result codes of the replies that came back, as the
	// observers saw them. Without an observer, they are the codes the
	// responders answered with. Never both: they count the same replies.
	Codes map[string]uint64 `json:"codes,omitempty"`
	// The observer's counts: replies paired with their request, replies with
	// no request, requests that timed out, requests still waiting when the
	// run stopped, and requests sent again while waiting.
	Matched    uint64 `json:"matched"`
	Unmatched  uint64 `json:"unmatched"`
	Expired    uint64 `json:"expired"`
	InFlight   uint64 `json:"in_flight"`
	Duplicates uint64 `json:"duplicates"`
	// WindowSec is the longest window of the sources, the time traffic was
	// generated, and SentTPS is the total sent over it: the rate the run
	// achieved, not the rate it asked for. Observers and responders run longer,
	// through the drain, so their windows do not count here.
	WindowSec float64 `json:"window_sec"`
	SentTPS   float64 `json:"sent_tps"`
	// RoundTrip is what the observers measured: a request passing to its
	// reply passing. Service is what the responders measured: a request
	// arriving to its answer leaving. Quantiles are upper bounds within a
	// quarter (see runstats.Histogram).
	RoundTripCount uint64  `json:"round_trip_count"`
	RoundTripP50Ms float64 `json:"round_trip_p50_ms"`
	RoundTripP90Ms float64 `json:"round_trip_p90_ms"`
	RoundTripP99Ms float64 `json:"round_trip_p99_ms"`
	ServiceCount   uint64  `json:"service_count"`
	ServiceP50Ms   float64 `json:"service_p50_ms"`
	ServiceP90Ms   float64 `json:"service_p90_ms"`
	ServiceP99Ms   float64 `json:"service_p99_ms"`
	// Criteria are the active test case's criteria, each with what was
	// measured and its result. Empty when the test case has none.
	Criteria []CriterionResult `json:"criteria,omitempty"`
	Missing  []string          `json:"missing,omitempty"`
	Reports  []runstats.Report `json:"reports"`
}

// run collects the counters of one run, one per target gear.
type run struct {
	id string
	// testCase is the test case this run runs, which judges it. Empty means the
	// one the configuration marks as active.
	testCase string
	// scenarioURN and scenarioHash are what the start said the active scenario was.
	scenarioURN, scenarioHash string
	order                     []string
	expected                  map[string]bool
	sources                   map[string]bool // the targets that generate traffic

	mu      sync.Mutex
	reports map[string]runstats.Report
	arrived chan struct{}
}

func newRun(id string, targets []Target) *run {
	r := &run{
		id:       id,
		expected: map[string]bool{},
		sources:  map[string]bool{},
		reports:  map[string]runstats.Report{},
		arrived:  make(chan struct{}, 1),
	}
	for _, t := range targets {
		if !r.expected[t.GearName] {
			r.expected[t.GearName] = true
			r.order = append(r.order, t.GearName)
		}
		if t.Kind == "source" {
			r.sources[t.GearName] = true
		}
	}
	return r
}

// add keeps one report per target. A report from a gear that is not a target
// of this run, or a second report from the same gear, is ignored.
func (r *run) add(c runstats.Report) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if !r.expected[c.Gear] {
		return
	}
	if _, seen := r.reports[c.Gear]; seen {
		return
	}
	r.reports[c.Gear] = c
	select {
	case r.arrived <- struct{}{}:
	default:
	}
}

// sourcesDone reports whether every source target has reported.
func (r *run) sourcesDone() bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	for name := range r.sources {
		if _, ok := r.reports[name]; !ok {
			return false
		}
	}
	return true
}

func (r *run) complete() bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	return len(r.reports) == len(r.expected)
}

// snapshot returns the reports in target order and the targets that did not
// report.
func (r *run) snapshot() (reports []runstats.Report, missing []string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	for _, name := range r.order {
		if c, ok := r.reports[name]; ok {
			reports = append(reports, c)
		} else {
			missing = append(missing, name)
		}
	}
	return reports, missing
}

// recordReport hands a target's report to the run it belongs to. The Rack in
// the subject must be the Rack the target is declared on: the bus lets a Rack
// publish reports only under its own name, so a report from anywhere else is
// refused, whatever its body says. A report for another run is late, not ours,
// and is not counted either.
func (g *Gear) recordReport(subject string, data []byte) {
	rack, rep, err := runstats.Decode(g.ctx.GearName(), subject, data)
	if err != nil {
		g.log.Warn("refusing a run report", "subject", subject, "error", err)
		return
	}
	var declared string
	found := false
	for _, t := range g.cfg.Targets {
		if t.GearName == rep.Gear {
			declared, found = t.Rack, true
			break
		}
	}
	if !found {
		g.log.Warn("refusing a run report from a gear that is not a target", "gear", rep.Gear, "rack", rack)
		return
	}
	if fluxmsg.SubjectToken(declared) != rack {
		g.log.Warn("refusing a run report from another Rack than the target's",
			"gear", rep.Gear, "from_rack", rack, "declared_rack", declared)
		return
	}
	g.mu.Lock()
	r := g.current
	g.mu.Unlock()
	if r == nil || rep.RunID != r.id {
		g.log.Warn("ignoring a run report for another run", "gear", rep.Gear, "run_id", rep.RunID)
		return
	}
	// The counts so far are for whoever follows the run; the run is judged by
	// the report that ends it, and the first report of a gear would be taken as
	// that one.
	if rep.Interim {
		return
	}
	r.add(rep)
}

// finishRun ends a run in two phases, after sim.stop reached the sources.
//
// The sources stop first, and their reports wait until their generation loop
// has exited, so a source's count is final. Then the run drains: requests in
// transit reach the observers and the responders, and their replies come
// back. Only then do the observers and the responders stop. Stopping every
// target at once would let a source count a request that an observer, already
// stopped, never saw.
//
// Each phase waits at most stats_timeout for its reports; the drain lasts
// drain. A gear that stops cuts both short.
func (g *Gear) finishRun(r *run) {
	if r == nil {
		return
	}
	if !g.hasControlPlane {
		g.stopTargets(false)
		g.emitClosing(r, StatusNoControlPlane)
		return
	}
	status := g.waitFor(r, r.sourcesDone)
	if status != StatusGearStopped {
		drain := time.NewTimer(time.Duration(g.cfg.Drain))
		select {
		case <-drain.C:
		case <-g.done:
			status = StatusGearStopped
		}
		drain.Stop()
	}
	g.stopTargets(false)
	if status != StatusGearStopped {
		if s := g.waitFor(r, r.complete); s != StatusComplete {
			status = s
		}
	}
	if status == StatusComplete && !r.complete() {
		status = StatusIncomplete
	}
	g.emitClosing(r, status)
}

// waitFor waits until done holds, at most stats_timeout, and says why it
// stopped waiting.
func (g *Gear) waitFor(r *run, done func() bool) string {
	timer := time.NewTimer(time.Duration(g.cfg.StatsTimeout))
	defer timer.Stop()
	for !done() {
		select {
		case <-r.arrived:
		case <-timer.C:
			return StatusIncomplete
		case <-g.done:
			return StatusGearStopped
		}
	}
	return StatusComplete
}

func (g *Gear) emitClosing(r *run, status string) {
	reports, missing := r.snapshot()
	evt := ClosingEvent{
		Type:         "test.closing",
		RunID:        r.id,
		Timestamp:    time.Now().UnixNano(),
		TestCase:     g.caseOf(r),
		ScenarioURN:  r.scenarioURN,
		ScenarioHash: r.scenarioHash,
		Status:       status,
		Targets:      len(r.order),
		Duration:     time.Duration(g.cfg.Duration).String(),
		Missing:      missing,
		Reports:      reports,
	}
	var window time.Duration
	var roundTrip, service runstats.Histogram
	replyCodes, answerCodes := map[string]uint64{}, map[string]uint64{}
	for _, c := range reports {
		evt.Dropped += c.Dropped
		evt.Errors += c.Errors
		switch c.Role {
		case runstats.RoleSource:
			evt.Sent += c.Sent
			if w := c.Window(); w > window {
				window = w
			}
		case runstats.RoleResponder:
			evt.Received += c.Received
			evt.Answered += c.Answered
			addCodes(answerCodes, c.Codes)
			if c.Latency != nil {
				service.Merge(*c.Latency)
			}
		case runstats.RoleObserver:
			evt.Observed += c.Received
			evt.Matched += c.Matched
			evt.Unmatched += c.Unmatched
			evt.Expired += c.Expired
			evt.InFlight += c.InFlight
			evt.Duplicates += c.Duplicates
			addCodes(replyCodes, c.Codes)
			if c.Latency != nil {
				roundTrip.Merge(*c.Latency)
			}
		}
	}
	evt.Codes = replyCodes
	if len(replyCodes) == 0 {
		evt.Codes = answerCodes
	}
	evt.WindowSec = window.Seconds()
	if window > 0 {
		evt.SentTPS = float64(evt.Sent) / window.Seconds()
	}
	evt.RoundTripCount = roundTrip.Count
	evt.RoundTripP50Ms = ms(roundTrip.Quantile(0.50))
	evt.RoundTripP90Ms = ms(roundTrip.Quantile(0.90))
	evt.RoundTripP99Ms = ms(roundTrip.Quantile(0.99))
	evt.ServiceCount = service.Count
	evt.ServiceP50Ms = ms(service.Quantile(0.50))
	evt.ServiceP90Ms = ms(service.Quantile(0.90))
	evt.ServiceP99Ms = ms(service.Quantile(0.99))
	evt.Criteria, evt.Verdict = g.judge(evt, r)
	g.emitAuditEvent(evt, evt.Type, evt.RunID)
}

// caseOf is the test case a run runs: the one its start named, or the active
// one of the configuration.
func (g *Gear) caseOf(r *run) string {
	if r != nil && r.testCase != "" {
		return r.testCase
	}
	return g.cfg.ActiveTestCase
}

// judge checks the closing event against the criteria of the run's test case.
// The status comes first: a run where a target did not report is
// inconclusive whatever its numbers say, because they are not all there.
func (g *Gear) judge(evt ClosingEvent, rn *run) ([]CriterionResult, string) {
	name := g.caseOf(rn)
	if name == "" {
		return nil, VerdictNotEvaluated
	}
	crit := g.cfg.TestCases[name].Criteria
	if crit.empty() {
		return nil, VerdictNotEvaluated
	}
	var out []CriterionResult
	ratio := func(name string, threshold *float64, num, den uint64, atMost bool, note string) {
		if threshold == nil {
			return
		}
		r := CriterionResult{Name: name, Threshold: *threshold}
		if den == 0 {
			r.Result, r.Note = CriterionNotMeasurable, note
			out = append(out, r)
			return
		}
		v := float64(num) / float64(den)
		r.Measured = v
		if atMost {
			r.Result = resultOf(v <= *threshold)
		} else {
			r.Result = resultOf(v >= *threshold)
		}
		out = append(out, r)
	}
	ratio("max_error_rate", crit.MaxErrorRate, evt.Expired+evt.Unmatched+evt.Errors, evt.Observed, true,
		"no observer saw the traffic")
	ratio("min_matched_rate", crit.MinMatchedRate, evt.Matched, evt.Observed, false,
		"no observer saw the traffic")

	if crit.MaxP99Ms != nil {
		r := CriterionResult{Name: "max_p99_ms", Threshold: *crit.MaxP99Ms}
		if evt.RoundTripCount == 0 {
			r.Result, r.Note = CriterionNotMeasurable, "no round trip was measured"
		} else {
			r.Measured = evt.RoundTripP99Ms
			r.Result = resultOf(evt.RoundTripP99Ms <= *crit.MaxP99Ms)
		}
		out = append(out, r)
	}
	if crit.MinTPSRatio != nil {
		r := CriterionResult{Name: "min_tps_ratio", Threshold: *crit.MinTPSRatio}
		requested := g.requestedTPS(rn)
		switch {
		case requested <= 0:
			r.Result, r.Note = CriterionNotMeasurable, "no source target names a rate"
		case evt.WindowSec <= 0:
			r.Result, r.Note = CriterionNotMeasurable, "no window was reported"
		default:
			v := evt.SentTPS / requested
			r.Measured = v
			r.Result = resultOf(v >= *crit.MinTPSRatio)
		}
		out = append(out, r)
	}
	if len(crit.AllowedCodes) > 0 {
		r := CriterionResult{Name: "allowed_codes", Threshold: crit.AllowedCodes}
		if len(evt.Codes) == 0 {
			r.Result, r.Note = CriterionNotMeasurable, "no reply carried a result code"
		} else {
			allowed := map[string]bool{}
			for _, c := range crit.AllowedCodes {
				allowed[c] = true
			}
			unexpected := map[string]uint64{}
			for code, n := range evt.Codes {
				if !allowed[code] {
					unexpected[code] = n
				}
			}
			r.Measured = evt.Codes
			r.Result = resultOf(len(unexpected) == 0)
			if len(unexpected) > 0 {
				r.Note = fmt.Sprintf("codes outside the list: %v", unexpected)
			}
		}
		out = append(out, r)
	}

	if evt.Status != StatusComplete {
		return out, VerdictInconclusive
	}
	verdict := VerdictPass
	for _, r := range out {
		switch r.Result {
		case CriterionNotMeasurable:
			return out, VerdictInconclusive
		case CriterionFail:
			verdict = VerdictFail
		}
	}
	return out, verdict
}

// requestedTPS is the rate the run asked of its sources: each source target's
// own rate, or its test case's.
func (g *Gear) requestedTPS(r *run) float64 {
	var total float64
	for _, t := range g.cfg.Targets {
		if t.Kind != "source" {
			continue
		}
		rate := t.RateTPS
		if rate <= 0 {
			rate = g.cfg.testCaseIn(t, g.caseOf(r)).RateTPS
		}
		total += rate
	}
	return total
}

func resultOf(ok bool) string {
	if ok {
		return CriterionPass
	}
	return CriterionFail
}

func ms(d time.Duration) float64 { return float64(d) / float64(time.Millisecond) }

func addCodes(dst, src map[string]uint64) {
	for code, n := range src {
		dst[code] += n
	}
}
