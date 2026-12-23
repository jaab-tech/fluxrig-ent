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

// Package sim_load implements the sim_load enterprise gear: a protocol-agnostic
// load orchestrator for the ISO 8583 simulator.
//
// sim_load does not generate messages and does not know the wire protocol. It
// drives sim_source gears (which understand specs, macros, defaults and traffic
// mixes) and sim_responder gears (which answer) through the control plane, one
// command per target gear, across one or more racks. It emits audit-trail
// evidence events (test.started / test.closing) on its "out" port.
package sim_load

import (
	"encoding/json"
	"fmt"
	"strings"
	"time"

	"github.com/jaab-tech/fluxrig/pkg/runstats"
)

// Duration wraps time.Duration for JSON/duration-string unmarshalling.
type Duration time.Duration

func (d *Duration) UnmarshalJSON(b []byte) error {
	var v interface{}
	if err := json.Unmarshal(b, &v); err != nil {
		return err
	}
	switch value := v.(type) {
	case float64:
		*d = Duration(value)
		return nil
	case string:
		tmp, err := time.ParseDuration(value)
		if err != nil {
			return err
		}
		*d = Duration(tmp)
		return nil
	default:
		return fmt.Errorf("invalid duration")
	}
}

// MixEntry defines one entry in a traffic mix: use is the MTI or use-case name,
// weight its relative share.
type MixEntry struct {
	Use    string `json:"use" mapstructure:"use"`
	Weight int    `json:"weight" mapstructure:"weight"`
}

// TestCase is a reusable load profile: the spec to drive, the seed for
// deterministic generation, the rate shape and the traffic mix. It is the
// template a sim_load plan references for each source target.
type TestCase struct {
	// Spec is the store reference of the protocol spec, e.g.
	// iso8583-v87-ascii:v3.1.2. It is recorded with the run and not sent to
	// the source, which generates from its own scenario configuration.
	Spec string `json:"spec" mapstructure:"spec"`

	// Seed makes generation reproducible across runs.
	Seed int64 `json:"seed" mapstructure:"seed"`

	// Duration is sent with sim.start. sim_source does not apply it yet: the
	// run's own duration ends the run.
	Duration string `json:"duration" mapstructure:"duration"`

	// Warmup is sent with sim.start. sim_source does not apply it yet.
	Warmup string `json:"warmup" mapstructure:"warmup"`

	// RateTPS is the rate the sources run at, sent with sim.start. A target's
	// own rate_tps overrides it. min_tps_ratio is measured against it.
	RateTPS float64 `json:"rate_tps" mapstructure:"rate_tps"`

	// Mix, Defaults and Templates are recorded with the run and not sent to
	// the source yet, which uses its own scenario configuration.
	Mix []MixEntry `json:"mix" mapstructure:"mix"`

	// Defaults: see Mix.
	Defaults map[string]string `json:"defaults" mapstructure:"defaults"`

	// Templates: see Mix.
	Templates map[string]map[string]string `json:"templates" mapstructure:"templates"`

	// Criteria judge a run of this test case. A run is judged by the criteria
	// of the active test case. Without criteria its verdict is not_evaluated.
	Criteria *Criteria `json:"criteria,omitempty" mapstructure:"criteria"`
}

// Criteria are the thresholds a run must meet to pass. Each is optional; an
// unset criterion is not checked.
type Criteria struct {
	// MaxErrorRate bounds (expired + unmatched + errors) / observed, from 0 to 1.
	MaxErrorRate *float64 `json:"max_error_rate,omitempty"`
	// MinMatchedRate is the least share of observed requests whose reply was
	// paired, from 0 to 1. A request still in flight when the run stopped is
	// not paired.
	MinMatchedRate *float64 `json:"min_matched_rate,omitempty"`
	// MaxP99Ms bounds the observers' round-trip p99, in milliseconds. The p99
	// is an upper bound at most 25% above the true value.
	MaxP99Ms *float64 `json:"max_p99_ms,omitempty"`
	// MinTPSRatio is the least share of the requested rate the sources reached:
	// sent per second over the sum of the source targets' rates.
	MinTPSRatio *float64 `json:"min_tps_ratio,omitempty"`
	// AllowedCodes are the result codes a reply may carry. A reply with any
	// other code fails the run.
	AllowedCodes []string `json:"allowed_codes,omitempty"`
}

// empty reports whether no criterion is set.
func (c *Criteria) empty() bool {
	return c == nil || (c.MaxErrorRate == nil && c.MinMatchedRate == nil && c.MaxP99Ms == nil &&
		c.MinTPSRatio == nil && len(c.AllowedCodes) == 0)
}

func (c *Criteria) validate(name string) error {
	if c == nil {
		return nil
	}
	for key, v := range map[string]*float64{"max_error_rate": c.MaxErrorRate, "min_matched_rate": c.MinMatchedRate} {
		if v != nil && (*v < 0 || *v > 1) {
			return fmt.Errorf("test case %s: criteria.%s must be between 0 and 1, got %v", name, key, *v)
		}
	}
	if c.MaxP99Ms != nil && *c.MaxP99Ms <= 0 {
		return fmt.Errorf("test case %s: criteria.max_p99_ms must be positive, got %v", name, *c.MaxP99Ms)
	}
	if c.MinTPSRatio != nil && *c.MinTPSRatio <= 0 {
		return fmt.Errorf("test case %s: criteria.min_tps_ratio must be positive, got %v", name, *c.MinTPSRatio)
	}
	return nil
}

func parseCriteria(raw map[string]any) (*Criteria, error) {
	c := &Criteria{}
	for key, dst := range map[string]**float64{
		"max_error_rate": &c.MaxErrorRate, "min_matched_rate": &c.MinMatchedRate,
		"max_p99_ms": &c.MaxP99Ms, "min_tps_ratio": &c.MinTPSRatio,
	} {
		v, ok := raw[key]
		if !ok {
			continue
		}
		f, ok := asFloat(v)
		if !ok {
			return nil, fmt.Errorf("criteria.%s must be a number", key)
		}
		*dst = &f
	}
	if v, ok := raw["allowed_codes"]; ok {
		list, ok := v.([]any)
		if !ok {
			return nil, fmt.Errorf("criteria.allowed_codes must be a list")
		}
		for _, item := range list {
			code := fmt.Sprint(item)
			c.AllowedCodes = append(c.AllowedCodes, code)
		}
	}
	for key := range raw {
		switch key {
		case "max_error_rate", "min_matched_rate", "max_p99_ms", "min_tps_ratio", "allowed_codes":
		default:
			return nil, fmt.Errorf("criteria.%s is not a criterion", key)
		}
	}
	return c, nil
}

func asFloat(v any) (float64, bool) {
	switch n := v.(type) {
	case float64:
		return n, true
	case float32:
		return float64(n), true
	case int:
		return float64(n), true
	case int64:
		return float64(n), true
	}
	return 0, false
}

// Target names one gear instance in one rack and the test case it should run.
type Target struct {
	// Name is a human-readable label for this target.
	Name string `json:"name" mapstructure:"name"`

	// GearName is the name of the sim_source or sim_responder gear instance,
	// as declared in the scenario for that rack.
	GearName string `json:"gear_name" mapstructure:"gear_name"`

	// Rack names the Rack this gear runs on. It is required: the target's
	// report is accepted only when it arrives under this Rack's name.
	Rack string `json:"rack" mapstructure:"rack"`

	// Kind is "source" (sim_source), "responder" (sim_responder) or
	// "observer" (the engine's observer gear, which measures the round trip).
	Kind string `json:"kind" mapstructure:"kind"`

	// TestCaseRef names a test case in Config.TestCases. When empty, the
	// target uses Config.ActiveTestCase.
	TestCaseRef string `json:"test_case" mapstructure:"test_case"`

	// RateTPS overrides the test case rate for this target only.
	RateTPS float64 `json:"rate_tps" mapstructure:"rate_tps"`
}

// DefaultRecordSubject is the prefix evidence is published under unless the
// configuration names another. It falls under the Mixer's default
// record.subjects (flux.record.>).
const DefaultRecordSubject = "flux.record.test"

// RecordSubjectNone turns publishing to the trail off.
const RecordSubjectNone = "none"

// ProgressNone turns the progress of a run off.
const ProgressNone = "none"

// DefaultProgressInterval is how often a target reports a run that goes on,
// unless the configuration says otherwise.
const DefaultProgressInterval = time.Second

// Config is the configuration of a sim_load gear instance, read from
// GearContext.Config() (map[string]any).
type Config struct {
	// RunID identifies this load run in audit-trail evidence and reports.
	RunID string `json:"run_id" mapstructure:"run_id"`

	// Duration ends the run when it passes, as sim.stop does. Empty means the
	// run lasts until sim.stop.
	Duration Duration `json:"duration" mapstructure:"duration"`

	// StatsTimeout bounds how long a stopped run waits for its targets to
	// report their counters. A target that is silent past it makes the closing
	// event incomplete, and the event names the gap.
	StatsTimeout Duration `json:"stats_timeout" mapstructure:"stats_timeout"`

	// RecordSubject is the prefix of the subject the run's evidence is
	// published on, in the Mixer's audit trail: <prefix>.<rack>.<run_id>. "none"
	// publishes nothing. The subject must fall under the Mixer's
	// record.subjects, or nothing captures it.
	RecordSubject string `json:"record_subject" mapstructure:"record_subject"`

	// RecordTimeout bounds one publish of evidence to the trail.
	RecordTimeout Duration `json:"record_timeout" mapstructure:"record_timeout"`

	// ProgressInterval is how often the targets send the counts of a run that is
	// still going, so Studio can follow it. The run is judged only by the
	// reports that end it. ProgressNone turns it off.
	ProgressInterval Duration `json:"progress_interval" mapstructure:"progress_interval"`
	// progressOff is set when the configuration said "none".
	progressOff bool

	// Drain is how long a run waits, after its sources stop, for requests in
	// transit to reach the observers and responders and for their replies to
	// come back, before those stop too.
	Drain Duration `json:"drain" mapstructure:"drain"`

	// TestCases are the named load profiles (templates of specs, macros,
	// defaults and traffic mixes) this plan can apply.
	TestCases map[string]TestCase `json:"test_cases" mapstructure:"test_cases"`

	// ActiveTestCase names the default test case applied to targets that do
	// not reference one explicitly.
	ActiveTestCase string `json:"active_test_case" mapstructure:"active_test_case"`

	// Targets are the gear instances sim_load drives, one per entry.
	Targets []Target `json:"targets" mapstructure:"targets"`
}

// ApplyDefaults fills unset fields.
func (c *Config) ApplyDefaults() {
	if c.StatsTimeout == 0 {
		c.StatsTimeout = Duration(15 * time.Second)
	}
	if c.RecordSubject == "" {
		c.RecordSubject = DefaultRecordSubject
	}
	if c.RecordTimeout == 0 {
		c.RecordTimeout = Duration(5 * time.Second)
	}
	if c.Drain == 0 {
		c.Drain = Duration(time.Second)
	}
	if c.ProgressInterval == 0 && !c.progressOff {
		c.ProgressInterval = Duration(DefaultProgressInterval)
	}
	if c.TestCases == nil {
		c.TestCases = map[string]TestCase{}
	}
	if c.Targets == nil {
		c.Targets = []Target{}
	}
}

// Validate rejects an unusable configuration.
func (c *Config) Validate() error {
	if c.RunID == "" {
		return fmt.Errorf("run_id is required")
	}
	if time.Duration(c.StatsTimeout) <= 0 {
		return fmt.Errorf("stats_timeout must be positive")
	}
	if time.Duration(c.RecordTimeout) <= 0 {
		return fmt.Errorf("record_timeout must be positive")
	}
	if time.Duration(c.Drain) <= 0 {
		return fmt.Errorf("drain must be positive")
	}
	if !c.progressOff && time.Duration(c.ProgressInterval) < runstats.MinProgressEvery {
		return fmt.Errorf("progress_interval must be at least %s, or %q", runstats.MinProgressEvery, ProgressNone)
	}
	for name, tc := range c.TestCases {
		if err := tc.Criteria.validate(name); err != nil {
			return err
		}
	}
	// The run id becomes the last token of the evidence subject, so it must be
	// one plain token.
	if strings.ContainsAny(c.RunID, ". *>\t\n") {
		return fmt.Errorf("run_id %q must be one subject token: no dots, wildcards or spaces", c.RunID)
	}
	if c.RecordSubject != RecordSubjectNone &&
		(strings.ContainsAny(c.RecordSubject, " *>\t\n") || strings.HasPrefix(c.RecordSubject, ".") || strings.HasSuffix(c.RecordSubject, ".")) {
		return fmt.Errorf("record_subject %q must be a subject prefix without wildcards, or %q", c.RecordSubject, RecordSubjectNone)
	}
	for i, t := range c.Targets {
		if t.GearName == "" {
			return fmt.Errorf("target %d: gear_name is required", i)
		}
		// The Rack is how a report is attributed: the target's report must
		// arrive under this Rack's name.
		if t.Rack == "" {
			return fmt.Errorf("target %d (%s): rack is required: a run report is accepted only from the Rack its target is declared on", i, t.GearName)
		}
		if t.Kind != "source" && t.Kind != "responder" && t.Kind != "observer" {
			return fmt.Errorf("target %d: kind must be source, responder or observer, got %q", i, t.Kind)
		}
		if t.TestCaseRef != "" {
			if _, ok := c.TestCases[t.TestCaseRef]; !ok {
				return fmt.Errorf("target %d: test_case %q is not defined", i, t.TestCaseRef)
			}
		}
	}
	if c.ActiveTestCase != "" {
		if _, ok := c.TestCases[c.ActiveTestCase]; !ok {
			return fmt.Errorf("active_test_case %q is not defined", c.ActiveTestCase)
		}
	}
	return nil
}

// testCaseFor returns the test case applicable to a target, falling back to
// the active test case.
func (c *Config) testCaseFor(t Target) TestCase {
	return c.testCaseIn(t, c.ActiveTestCase)
}

// testCaseIn returns the test case applicable to a target in a run of the test
// case named by name: the one the target names itself, else the run's.
func (c *Config) testCaseIn(t Target, name string) TestCase {
	if t.TestCaseRef != "" {
		if tc, ok := c.TestCases[t.TestCaseRef]; ok {
			return tc
		}
	}
	if name != "" {
		if tc, ok := c.TestCases[name]; ok {
			return tc
		}
	}
	return TestCase{}
}

// progressEvery is the interval of the interim reports, or zero when off.
func (c *Config) progressEvery() time.Duration {
	if c.progressOff {
		return 0
	}
	return time.Duration(c.ProgressInterval)
}

// ParseConfig builds a Config from a GearContext config map.
func ParseConfig(raw map[string]any) (*Config, error) {
	c := &Config{}
	if v, ok := raw["run_id"]; ok {
		c.RunID, _ = v.(string)
	}
	if v, ok := raw["progress_interval"].(string); ok && v == ProgressNone {
		c.progressOff = true
	}
	for key, dst := range map[string]*Duration{
		"progress_interval": &c.ProgressInterval,
		"duration":          &c.Duration,
		"stats_timeout":     &c.StatsTimeout,
		"record_timeout":    &c.RecordTimeout,
		"drain":             &c.Drain,
	} {
		v, ok := raw[key]
		if !ok || (key == "progress_interval" && c.progressOff) {
			continue
		}
		d, err := parseDuration(v)
		if err != nil {
			return nil, fmt.Errorf("%s: %w", key, err)
		}
		*dst = Duration(d)
	}
	if v, ok := raw["record_subject"]; ok {
		c.RecordSubject, _ = v.(string)
	}
	if v, ok := raw["active_test_case"]; ok {
		c.ActiveTestCase, _ = v.(string)
	}

	// Test cases: map of name to case definition.
	if rawCases, ok := raw["test_cases"].(map[string]any); ok {
		c.TestCases = make(map[string]TestCase, len(rawCases))
		for name, rawCase := range rawCases {
			caseMap, ok := rawCase.(map[string]any)
			if !ok {
				continue
			}
			tc := TestCase{}
			if v, ok := caseMap["spec"]; ok {
				tc.Spec, _ = v.(string)
			}
			if v, ok := caseMap["seed"]; ok {
				tc.Seed = toInt64(v)
			}
			if v, ok := caseMap["duration"]; ok {
				tc.Duration, _ = v.(string)
			}
			if v, ok := caseMap["warmup"]; ok {
				tc.Warmup, _ = v.(string)
			}
			if v, ok := caseMap["rate_tps"]; ok {
				tc.RateTPS = toFloat64(v)
			}
			if v, ok := caseMap["mix"].([]any); ok {
				for _, m := range v {
					mm, ok := m.(map[string]any)
					if !ok {
						continue
					}
					entry := MixEntry{}
					if u, ok := mm["use"].(string); ok {
						entry.Use = u
					}
					if w, ok := mm["weight"]; ok {
						entry.Weight = toInt(w)
					}
					if entry.Use != "" && entry.Weight > 0 {
						tc.Mix = append(tc.Mix, entry)
					}
				}
			}
			if v, ok := caseMap["defaults"].(map[string]any); ok {
				tc.Defaults = toStringMap(v)
			}
			if v, ok := caseMap["criteria"]; ok {
				m, ok := v.(map[string]any)
				if !ok {
					return nil, fmt.Errorf("test case %s: criteria must be a map", name)
				}
				crit, err := parseCriteria(m)
				if err != nil {
					return nil, fmt.Errorf("test case %s: %w", name, err)
				}
				tc.Criteria = crit
			}
			if v, ok := caseMap["templates"].(map[string]any); ok {
				tc.Templates = toNestedStringMap(v)
			}
			c.TestCases[name] = tc
		}
	}

	// Targets: list of gear instances to drive.
	if rawTargets, ok := raw["targets"].([]any); ok {
		for _, rawTarget := range rawTargets {
			tm, ok := rawTarget.(map[string]any)
			if !ok {
				continue
			}
			t := Target{}
			if v, ok := tm["name"]; ok {
				t.Name, _ = v.(string)
			}
			if v, ok := tm["gear_name"]; ok {
				t.GearName, _ = v.(string)
			}
			if v, ok := tm["rack"]; ok {
				t.Rack, _ = v.(string)
			}
			if v, ok := tm["kind"]; ok {
				t.Kind, _ = v.(string)
			}
			if v, ok := tm["test_case"]; ok {
				t.TestCaseRef, _ = v.(string)
			}
			if v, ok := tm["rate_tps"]; ok {
				t.RateTPS = toFloat64(v)
			}
			c.Targets = append(c.Targets, t)
		}
	}

	c.ApplyDefaults()
	return c, nil
}

func toInt64(v any) int64 {
	switch x := v.(type) {
	case int64:
		return x
	case int:
		return int64(x)
	case float64:
		return int64(x)
	case string:
		var n int64
		if _, err := fmt.Sscanf(x, "%d", &n); err != nil {
			return 0
		}
		return n
	default:
		return 0
	}
}

func toFloat64(v any) float64 {
	switch x := v.(type) {
	case float64:
		return x
	case float32:
		return float64(x)
	case int:
		return float64(x)
	case int64:
		return float64(x)
	case string:
		var n float64
		if _, err := fmt.Sscanf(x, "%f", &n); err != nil {
			return 0
		}
		return n
	default:
		return 0
	}
}

func toInt(v any) int {
	switch x := v.(type) {
	case int:
		return x
	case int64:
		return int(x)
	case float64:
		return int(x)
	case string:
		var n int
		if _, err := fmt.Sscanf(x, "%d", &n); err != nil {
			return 0
		}
		return n
	default:
		return 0
	}
}

func toStringMap(v any) map[string]string {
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

func toNestedStringMap(v any) map[string]map[string]string {
	out := make(map[string]map[string]string)
	switch m := v.(type) {
	case map[string]any:
		for k, val := range m {
			if inner, ok := val.(map[string]any); ok {
				out[k] = toStringMap(inner)
			} else if inner, ok := val.(map[any]any); ok {
				out[k] = toStringMap(inner)
			}
		}
	case map[any]any:
		for k, val := range m {
			key := fmt.Sprintf("%v", k)
			if inner, ok := val.(map[string]any); ok {
				out[key] = toStringMap(inner)
			} else if inner, ok := val.(map[any]any); ok {
				out[key] = toStringMap(inner)
			}
		}
	}
	return out
}

func parseDuration(v any) (time.Duration, error) {
	switch x := v.(type) {
	case string:
		return time.ParseDuration(x)
	case float64:
		return time.Duration(x), nil
	case int64:
		return time.Duration(x), nil
	default:
		return 0, fmt.Errorf("cannot parse duration from %T", v)
	}
}

// RunReport is the JSON report sim_load writes on stop.
type RunReport struct {
	RunID     string         `json:"run_id"`
	StartedAt int64          `json:"started_at"`
	StoppedAt int64          `json:"stopped_at"`
	Duration  float64        `json:"duration_sec"`
	Verdict   string         `json:"verdict"` // "pass" / "fail"
	Targets   []TargetReport `json:"targets"`
	TestCases int            `json:"test_cases"`
}

// TargetReport describes what sim_load asked one target to do.
type TargetReport struct {
	Name     string  `json:"name"`
	GearName string  `json:"gear_name"`
	Rack     string  `json:"rack"`
	Kind     string  `json:"kind"`
	TestCase string  `json:"test_case"`
	RateTPS  float64 `json:"rate_tps"`
	Commands int     `json:"commands_sent"` // sim.start / sim.stop / sim.rate published
}

// AuditEvent is one audit-trail evidence record emitted by sim_load.
type AuditEvent struct {
	Type      string `json:"type"` // "test.started" / "test.closing"
	RunID     string `json:"run_id"`
	Timestamp int64  `json:"timestamp"`
	// TestCase is the test case the run ran. ScenarioURN and ScenarioHash name
	// the scenario that was active when it started, as name:tag and as the hash
	// of its bytes, when the Mixer said: a verdict names what produced it.
	TestCase     string  `json:"test_case,omitempty"`
	ScenarioURN  string  `json:"scenario_urn,omitempty"`
	ScenarioHash string  `json:"scenario_hash,omitempty"`
	Verdict      string  `json:"verdict,omitempty"`
	Targets      int     `json:"targets,omitempty"`
	Spec         string  `json:"spec,omitempty"`
	RateTPS      float64 `json:"rate_tps,omitempty"`
	Duration     string  `json:"duration,omitempty"`
}
